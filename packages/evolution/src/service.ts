import type { OrcaRepository } from '@orca-genesis/database';
import {
  OrcaError,
  type AgentGenomeRecord,
  type ExperimentRecord,
  type ExperimentRunRecord,
  type GenerationRecord,
  type PromotionGateResult,
  type PromotionRecord,
  type StatisticalMetrics,
} from '@orca-genesis/domain';
import {
  crossoverGenomes,
  mutateGenome,
  type FailureDiagnosisInput,
  type MutationOperator,
} from '@orca-genesis/genome';
import type { RunOrchestrator } from '@orca-genesis/orchestration';
import { generateId, nowIso, redactSecrets } from '@orca-genesis/shared';
import {
  compareSamplesMannWhitney,
  computeBootstrapCI95,
  computeParetoRanks,
  computePassAtK,
  mean,
  selectPopulation,
  stddev,
  type CandidateObjectiveVector,
} from './pareto.js';

export interface PairwiseComparison {
  genome_a_id: string;
  genome_b_id: string;
  wins: number;
  ties: number;
  losses: number;
  p_value: number | null;
}

export interface ExperimentSummary {
  experiment: ExperimentRecord;
  runs: ExperimentRunRecord[];
  candidates: Array<
    CandidateObjectiveVector & {
      pareto_rank: number;
      genome_name: string;
      genome_version: number;
      stats: StatisticalMetrics;
    }
  >;
  pairwise_comparisons: PairwiseComparison[];
  pareto_front_genome_ids: string[];
  generations: GenerationRecord[];
}

export class ExperimentEvolutionService {
  constructor(
    private readonly repo: OrcaRepository,
    private readonly orchestrator: RunOrchestrator,
  ) {}

  /**
   * M11: Starts an experiment by scheduling Task x Genome x Replicates runs.
   */
  async startExperiment(
    experimentId: string,
    opts?: { awaitCompletion?: boolean; genomeIdsOverride?: string[]; generationId?: string },
  ): Promise<{ experiment: ExperimentRecord; runs: ExperimentRunRecord[] }> {
    const exp = this.repo.getExperiment(experimentId);
    if (!exp) {
      throw new OrcaError('NOT_FOUND', `Experiment ${experimentId} not found`, 404);
    }

    const genomeIds = opts?.genomeIdsOverride ?? exp.genome_ids;
    const allTaskIds = Array.from(new Set([...exp.task_ids, ...(exp.validation_task_ids ?? [])]));
    const tasks = allTaskIds.map((id) => {
      const t = this.repo.getTask(id);
      if (!t) throw new OrcaError('NOT_FOUND', `Task ${id} not found`, 404);
      return t;
    });
    const genomes = genomeIds.map((id) => {
      const g = this.repo.getGenome(id);
      if (!g) throw new OrcaError('NOT_FOUND', `Genome ${id} not found`, 404);
      return g;
    });

    this.repo.updateExperimentStatus(exp.id, 'running', nowIso());

    const scheduledRuns: ExperimentRunRecord[] = [];
    const completions: Array<Promise<ExperimentRunRecord>> = [];

    for (const task of tasks) {
      for (const genome of genomes) {
        for (let rep = 1; rep <= exp.replicates; rep++) {
          const { run, completion } = this.orchestrator.enqueueRun({
            task,
            genome,
            experimentId: exp.id,
            generationId: opts?.generationId ?? null,
            replicate: rep,
          });
          scheduledRuns.push(run);
          completions.push(completion);
        }
      }
    }

    const finalize = Promise.all(completions).then((finished) => {
      const anyFailedSystem = finished.every((r) => r.status === 'FAILED');
      this.repo.updateExperimentStatus(exp.id, anyFailedSystem ? 'failed' : 'completed', nowIso());
      return finished;
    });

    if (opts?.awaitCompletion) {
      const finished = await finalize;
      return {
        experiment: this.repo.getExperiment(exp.id)!,
        runs: finished,
      };
    }

    void finalize.catch(() => {
      this.repo.updateExperimentStatus(exp.id, 'failed', nowIso());
    });

    return {
      experiment: this.repo.getExperiment(exp.id)!,
      runs: scheduledRuns,
    };
  }

  /**
   * Aggregates multi-objective metrics (mean, stddev, sample_size, Pareto rank)
   * across all evaluated runs of an experiment.
   */
  getExperimentSummary(experimentId: string): ExperimentSummary {
    const exp = this.repo.getExperiment(experimentId);
    if (!exp) {
      throw new OrcaError('NOT_FOUND', `Experiment ${experimentId} not found`, 404);
    }
    const runs = this.repo.listRuns({ experimentId });
    const generations = this.repo.listGenerations(experimentId);

    const validationTaskSet = new Set(exp.validation_task_ids ?? []);
    const trainTaskSet = new Set(exp.task_ids);

    const byGenome = new Map<string, ExperimentRunRecord[]>();
    for (const r of runs) {
      const list = byGenome.get(r.genome_id) ?? [];
      list.push(r);
      byGenome.set(r.genome_id, list);
    }

    const qualitySamplesByGenome = new Map<string, number[]>();
    const vectors: Array<
      CandidateObjectiveVector & {
        genome_name: string;
        genome_version: number;
        stats: StatisticalMetrics;
      }
    > = [];

    for (const [genomeId, gRuns] of byGenome.entries()) {
      const genome = this.repo.getGenome(genomeId);
      if (!genome) continue;

      // Primary / training evaluations drive Pareto selection (never peeking at holdout validation set)
      const trainRuns =
        validationTaskSet.size > 0
          ? gRuns.filter((r) => trainTaskSet.has(r.task_id) || !validationTaskSet.has(r.task_id))
          : gRuns;
      const valRuns = validationTaskSet.size > 0 ? gRuns.filter((r) => validationTaskSet.has(r.task_id)) : [];

      const evals = trainRuns
        .map((r) => this.repo.getEvaluationByRun(r.id))
        .filter((e): e is NonNullable<typeof e> => e !== null);
      const valEvals = valRuns
        .map((r) => this.repo.getEvaluationByRun(r.id))
        .filter((e): e is NonNullable<typeof e> => e !== null);

      const qualities = evals.map((e) => e.metrics.quality);
      const reliabilities = evals.map((e) => e.metrics.reliability);
      const speedsMs = evals.map((e) => e.metrics.speed_ms);
      const speedScores = evals.map((e) => e.metrics.speed_score);
      const toolEffs = evals.map((e) => e.metrics.tool_efficiency);
      const maints = evals.map((e) => e.metrics.maintainability);
      const hardGates = evals.map((e) => (e.metrics.hard_gate_passed ? 1 : 0));

      qualitySamplesByGenome.set(genome.id, qualities);

      const passCount = hardGates.reduce<number>((a, b) => a + b, 0);
      const kTarget = Math.max(1, Math.min(exp.replicates, evals.length || 1));
      const ci95 = computeBootstrapCI95(qualities);

      const valHardGates = valEvals.map((e) => (e.metrics.hard_gate_passed ? 1 : 0));
      const valQualities = valEvals.map((e) => e.metrics.quality);

      const stats: StatisticalMetrics = {
        pass_at_1: computePassAtK(evals.length, passCount, 1),
        pass_at_k: computePassAtK(evals.length, passCount, kTarget),
        k: kTarget,
        quality_ci95_low: ci95.low,
        quality_ci95_high: ci95.high,
        validation_hard_gate_pass_rate: valEvals.length > 0 ? Number(mean(valHardGates).toFixed(4)) : null,
        validation_avg_quality: valEvals.length > 0 ? Number(mean(valQualities).toFixed(4)) : null,
      };

      vectors.push({
        genome_id: genome.id,
        genome_hash: genome.hash,
        genome_name: genome.name,
        genome_version: genome.version,
        parent_ids: genome.parent_ids,
        topology: genome.config.topology.type,
        sample_size: evals.length,
        avg_quality: Number(mean(qualities).toFixed(4)),
        std_quality: Number(stddev(qualities).toFixed(4)),
        avg_reliability: Number(mean(reliabilities).toFixed(4)),
        avg_speed_ms: Math.round(mean(speedsMs)),
        avg_speed_score: Number(mean(speedScores).toFixed(4)),
        avg_tool_efficiency: Number(mean(toolEffs).toFixed(4)),
        avg_maintainability: Number(mean(maints).toFixed(4)),
        hard_gate_pass_rate: Number(mean(hardGates).toFixed(4)),
        stats,
      });
    }

    const ranks = computeParetoRanks(vectors);
    const candidates = vectors
      .map((v) => ({ ...v, pareto_rank: ranks.get(v.genome_id) ?? 99 }))
      .sort((a, b) => a.pareto_rank - b.pareto_rank || b.avg_quality - a.avg_quality);

    // Pairwise Mann-Whitney U comparisons against baseline (first genome in experiment) or top candidates
    const pairwise: PairwiseComparison[] = [];
    const baselineId = exp.genome_ids[0];
    if (baselineId && qualitySamplesByGenome.has(baselineId)) {
      const baseSamples = qualitySamplesByGenome.get(baselineId)!;
      for (const c of candidates) {
        if (c.genome_id === baselineId) continue;
        const candSamples = qualitySamplesByGenome.get(c.genome_id) ?? [];
        const cmp = compareSamplesMannWhitney(candSamples, baseSamples);
        c.stats.p_value_vs_baseline = cmp.p_value;
        pairwise.push({
          genome_a_id: c.genome_id,
          genome_b_id: baselineId,
          wins: cmp.wins,
          ties: cmp.ties,
          losses: cmp.losses,
          p_value: cmp.p_value,
        });
      }
    }

    return {
      experiment: exp,
      runs,
      candidates,
      pairwise_comparisons: pairwise,
      pareto_front_genome_ids: candidates.filter((c) => c.pareto_rank === 1).map((c) => c.genome_id),
      generations,
    };
  }

  /**
   * M12 Evolution Controller:
   * Evaluates current population via Pareto + Elitism + Diversity,
   * records Generation lineage, and generates mutated/crossover next-gen candidate Genomes.
   */
  evolveExperiment(
    experimentId: string,
    opts?: { eliteCount?: number; operators?: MutationOperator[]; includeCrossover?: boolean },
  ): { generation: GenerationRecord; offspring: AgentGenomeRecord[] } {
    const summary = this.getExperimentSummary(experimentId);
    if (summary.candidates.length === 0) {
      throw new OrcaError(
        'VALIDATION_ERROR',
        'Cannot evolve experiment before at least one evaluated run exists',
        400,
      );
    }

    const population = selectPopulation(summary.candidates, {
      eliteCount: opts?.eliteCount ?? 2,
      preserveDiversity: true,
    });

    const existingGens = this.repo.listGenerations(experimentId);
    const prevGen = existingGens[existingGens.length - 1] ?? null;

    const generation: GenerationRecord = {
      id: generateId('gen'),
      experiment_id: experimentId,
      index: prevGen ? prevGen.index + 1 : 1,
      parent_generation_id: prevGen?.id ?? null,
      population,
      status: 'completed',
      created_at: nowIso(),
    };
    this.repo.createGeneration(generation);

    const selectedParents = population
      .filter((p) => p.selected)
      .map((p) => this.repo.getGenome(p.genome_id))
      .filter((g): g is AgentGenomeRecord => g !== null);

    const operators: MutationOperator[] = opts?.operators ?? ['reflective_mutation', 'strategy_tune'];
    const offspring: AgentGenomeRecord[] = [];
    const validationTaskSet = new Set(summary.experiment.validation_task_ids ?? []);

    for (const parent of selectedParents) {
      // Build holdout-safe failure diagnosis strictly from training runs of this parent
      const parentTrainRuns = summary.runs.filter(
        (r) => r.genome_id === parent.id && !validationTaskSet.has(r.task_id),
      );
      const diagnosisInput = this.extractFailureDiagnosis(parent, parentTrainRuns);

      for (const op of operators) {
        const mutated = mutateGenome(parent, {
          operator: op,
          parameters: op === 'reflective_mutation' ? { diagnosis_input: diagnosisInput } : undefined,
        });
        // Deduplicate by hash so we don't store identical no-op mutations
        const existing = this.repo.getGenomeByHash(mutated.hash);
        if (existing) continue;

        const nextVer = this.repo.getLatestGenomeVersion(parent.name) + 1;
        const child: AgentGenomeRecord = {
          id: generateId('genm'),
          name: parent.name,
          version: nextVer,
          parent_ids: [parent.id],
          schema_version: mutated.config.schema_version,
          config: mutated.config,
          hash: mutated.hash,
          status: 'candidate',
          mutation_meta: mutated.metadata,
          created_at: nowIso(),
        };
        this.repo.createGenome(child);
        offspring.push(child);
      }
    }

    // Optional crossover between top 2 selected parents
    if ((opts?.includeCrossover ?? true) && selectedParents.length >= 2) {
      const crossed = crossoverGenomes(selectedParents[0]!, selectedParents[1]!);
      if (!this.repo.getGenomeByHash(crossed.hash)) {
        const nextVer = this.repo.getLatestGenomeVersion(crossed.config.identity.name) + 1;
        const child: AgentGenomeRecord = {
          id: generateId('genm'),
          name: crossed.config.identity.name,
          version: nextVer,
          parent_ids: [selectedParents[0]!.id, selectedParents[1]!.id],
          schema_version: crossed.config.schema_version,
          config: crossed.config,
          hash: crossed.hash,
          status: 'candidate',
          mutation_meta: crossed.metadata,
          created_at: nowIso(),
        };
        this.repo.createGenome(child);
        offspring.push(child);
      }
    }

    // Attach offspring to experiment's genome list for verification runs
    if (offspring.length > 0) {
      const updatedIds = Array.from(
        new Set([...summary.experiment.genome_ids, ...offspring.map((o) => o.id)]),
      );
      this.repo.updateExperimentGenomes(experimentId, updatedIds, nowIso());
    }

    return { generation, offspring };
  }

  /**
   * Extracts failure signals from parent training runs while strictly excluding
   * hidden_tests stdout/stderr content so holdout test cases never leak into mutated prompts.
   */
  private extractFailureDiagnosis(
    parent: AgentGenomeRecord,
    runs: ExperimentRunRecord[],
  ): FailureDiagnosisInput {
    const failedChecks = new Set<string>();
    const errorSnippets: string[] = [];
    const judgeWarnings = new Set<string>();
    let totalTools = 0;
    let hardGatePassSum = 0;
    let evalCount = 0;
    let timedOutCount = 0;

    for (const r of runs) {
      totalTools += r.tool_calls_count;
      if (r.error_message && /timeout|timed out/i.test(r.error_message)) {
        timedOutCount += 1;
      }
      const ev = this.repo.getEvaluationByRun(r.id);
      if (!ev) continue;
      evalCount += 1;
      if (ev.metrics.hard_gate_passed) hardGatePassSum += 1;

      for (const chk of ev.checks) {
        if (!chk.passed) {
          failedChecks.add(chk.name);
          // Never pass hidden_tests output into mutator to prevent holdout leakage!
          if (chk.name !== 'hidden_tests' && (chk.stderr || chk.stdout)) {
            errorSnippets.push(`${chk.name}: ${(chk.stderr || chk.stdout).slice(0, 240)}`);
          }
        }
      }
      for (const w of ev.judge?.warnings ?? []) {
        judgeWarnings.add(w);
      }
    }

    return {
      failedChecks: Array.from(failedChecks),
      errorSnippets: errorSnippets.slice(0, 3),
      judgeWarnings: Array.from(judgeWarnings),
      avgToolCalls: runs.length > 0 ? totalTools / runs.length : 0,
      maxToolCalls: parent.config.constraints.max_tool_calls,
      hardGatePassRate: evalCount > 0 ? hardGatePassSum / evalCount : 0,
      timedOutCount,
    };
  }

  /**
   * Multi-Generation Closed-Loop Auto-Evolution Campaign (v0.2).
   * Automatically runs Generation 0 (if needed), then loops Evolve -> Verify Offspring -> Check Plateau.
   */
  async autoEvolveExperiment(
    experimentId: string,
    opts?: {
      generations?: number;
      eliteCount?: number;
      operators?: MutationOperator[];
      includeCrossover?: boolean;
    },
  ): Promise<{
    summary: ExperimentSummary;
    generations_executed: number;
    new_offspring_ids: string[];
    stop_reason: string;
  }> {
    const maxGens = Math.max(1, Math.min(5, opts?.generations ?? 2));
    let currentSummary = this.getExperimentSummary(experimentId);

    if (currentSummary.runs.length === 0) {
      await this.startExperiment(experimentId, { awaitCompletion: true });
      currentSummary = this.getExperimentSummary(experimentId);
    }

    const allOffspringIds: string[] = [];
    let bestScore = Math.max(0, ...currentSummary.candidates.map((c) => c.hard_gate_pass_rate + c.avg_quality));
    let stagnantRounds = 0;
    let executed = 0;
    let stopReason = `Completed ${maxGens} generation(s)`;

    for (let g = 0; g < maxGens; g++) {
      const { generation, offspring } = this.evolveExperiment(experimentId, {
        eliteCount: opts?.eliteCount ?? 2,
        operators: opts?.operators ?? ['reflective_mutation'],
        includeCrossover: opts?.includeCrossover ?? true,
      });
      executed += 1;

      if (offspring.length === 0) {
        stopReason = 'Converged early: no new distinct offspring hashes produced';
        break;
      }

      const childIds = offspring.map((o) => o.id);
      allOffspringIds.push(...childIds);

      await this.startExperiment(experimentId, {
        awaitCompletion: true,
        genomeIdsOverride: childIds,
        generationId: generation.id,
      });

      currentSummary = this.getExperimentSummary(experimentId);
      const nextBest = Math.max(0, ...currentSummary.candidates.map((c) => c.hard_gate_pass_rate + c.avg_quality));
      if (nextBest <= bestScore + 1e-4) {
        stagnantRounds += 1;
        const hasPerfectHardGate = currentSummary.candidates.some((c) => c.hard_gate_pass_rate === 1);
        if (stagnantRounds >= 2 && hasPerfectHardGate) {
          stopReason = 'Converged early: Pareto front plateaued with 100% hard-gate pass rate';
          break;
        }
      } else {
        bestScore = nextBest;
        stagnantRounds = 0;
      }
    }

    return {
      summary: this.getExperimentSummary(experimentId),
      generations_executed: executed,
      new_offspring_ids: allOffspringIds,
      stop_reason: stopReason,
    };
  }

  /**
   * M12 Promotion Gate Evaluation (Spec 2.3 & 12.2):
   * Requires independent replicates, 100% hard-gate pass rate, and non-negative quality delta vs baseline.
   * Always creates a `pending_approval` record — human approval is mandatory.
   */
  requestPromotion(params: {
    genomeId: string;
    experimentId: string;
    baselineGenomeId?: string;
    requiredReplicates?: number;
  }): PromotionRecord {
    const summary = this.getExperimentSummary(params.experimentId);
    const candidate = summary.candidates.find((c) => c.genome_id === params.genomeId);
    if (!candidate) {
      throw new OrcaError('NOT_FOUND', `No evaluated runs found for genome ${params.genomeId} in experiment ${params.experimentId}`, 404);
    }

    const baseline = params.baselineGenomeId
      ? summary.candidates.find((c) => c.genome_id === params.baselineGenomeId)
      : undefined;

    const requiredReplicates = params.requiredReplicates ?? 2;
    const qualityDelta = baseline
      ? Number((candidate.avg_quality - baseline.avg_quality).toFixed(4))
      : candidate.avg_quality;

    const reasons: string[] = [];
    if (candidate.sample_size < requiredReplicates) {
      reasons.push(`Insufficient independent replicates: ${candidate.sample_size}/${requiredReplicates}`);
    }
    if (candidate.hard_gate_pass_rate < 1.0) {
      reasons.push(`Hard-gate pass rate is ${(candidate.hard_gate_pass_rate * 100).toFixed(0)}% (requires 100%)`);
    }
    if (
      candidate.stats.validation_hard_gate_pass_rate !== null &&
      candidate.stats.validation_hard_gate_pass_rate < 1.0
    ) {
      reasons.push(
        `Holdout validation hard-gate pass rate is ${(candidate.stats.validation_hard_gate_pass_rate * 100).toFixed(0)}% (requires 100% to prevent overfitting)`,
      );
    }
    if (baseline && qualityDelta < 0) {
      reasons.push(`Quality regressed vs baseline (${qualityDelta})`);
    }
    const eligible = reasons.length === 0;
    if (eligible) {
      reasons.push(
        `All automated promotion gates passed (pass@1=${(candidate.stats.pass_at_1 * 100).toFixed(0)}%, 95% CI [${candidate.stats.quality_ci95_low.toFixed(3)}, ${candidate.stats.quality_ci95_high.toFixed(3)}]); awaiting human approval.`,
      );
    }

    const gateResult: PromotionGateResult = {
      independent_replicates_run: candidate.sample_size,
      required_replicates: requiredReplicates,
      hard_gate_pass_rate: candidate.hard_gate_pass_rate,
      validation_pass_rate: candidate.stats.validation_hard_gate_pass_rate,
      quality_delta_vs_baseline: qualityDelta,
      safety_checks_passed: true,
      eligible,
      reasons,
    };

    const record: PromotionRecord = {
      id: generateId('promo'),
      genome_id: params.genomeId,
      experiment_id: params.experimentId,
      baseline_genome_id: params.baselineGenomeId ?? null,
      gate_result: gateResult,
      approved_by: null,
      status: 'pending_approval',
      notes: null,
      created_at: nowIso(),
      decided_at: null,
    };

    return this.repo.createPromotion(record);
  }

  approvePromotion(promotionId: string, approvedBy: string, notes?: string): PromotionRecord {
    const promo = this.repo.getPromotion(promotionId);
    if (!promo) {
      throw new OrcaError('NOT_FOUND', `Promotion ${promotionId} not found`, 404);
    }
    if (!promo.gate_result.eligible) {
      throw new OrcaError(
        'PROMOTION_GATE_FAILED',
        `Cannot approve promotion ${promotionId}: automated gates failed (${promo.gate_result.reasons.join('; ')})`,
        400,
      );
    }
    const decidedAt = nowIso();
    this.repo.updatePromotionDecision(promotionId, 'approved', approvedBy, notes ?? null, decidedAt);
    this.repo.updateGenomeStatus(promo.genome_id, 'promoted');
    return this.repo.getPromotion(promotionId)!;
  }

  rejectPromotion(promotionId: string, decidedBy: string, notes?: string): PromotionRecord {
    const promo = this.repo.getPromotion(promotionId);
    if (!promo) {
      throw new OrcaError('NOT_FOUND', `Promotion ${promotionId} not found`, 404);
    }
    const decidedAt = nowIso();
    this.repo.updatePromotionDecision(promotionId, 'rejected', decidedBy, notes ?? 'Rejected by operator', decidedAt);
    return this.repo.getPromotion(promotionId)!;
  }

  /**
   * M11 Export: JSON, CSV, or Markdown report (redacted before export).
   */
  exportExperimentReport(experimentId: string, format: 'json' | 'csv' | 'markdown'): string {
    const summary = redactSecrets(this.getExperimentSummary(experimentId));

    if (format === 'json') {
      return JSON.stringify(summary, null, 2);
    }

    if (format === 'csv') {
      const header = [
        'genome_id',
        'genome_name',
        'version',
        'topology',
        'sample_size',
        'hard_gate_pass_rate',
        'pass_at_1',
        'pass_at_k',
        'avg_quality',
        'std_quality',
        'ci95_low',
        'ci95_high',
        'validation_pass_rate',
        'avg_reliability',
        'avg_speed_ms',
        'avg_tool_efficiency',
        'avg_maintainability',
        'pareto_rank',
      ].join(',');
      const rows = summary.candidates.map((c) =>
        [
          c.genome_id,
          `"${c.genome_name.replace(/"/g, '""')}"`,
          c.genome_version,
          c.topology,
          c.sample_size,
          c.hard_gate_pass_rate,
          c.stats.pass_at_1,
          c.stats.pass_at_k,
          c.avg_quality,
          c.std_quality,
          c.stats.quality_ci95_low,
          c.stats.quality_ci95_high,
          c.stats.validation_hard_gate_pass_rate ?? '',
          c.avg_reliability,
          c.avg_speed_ms,
          c.avg_tool_efficiency,
          c.avg_maintainability,
          c.pareto_rank,
        ].join(','),
      );
      return [header, ...rows].join('\n') + '\n';
    }

    // Markdown report
    const lines: string[] = [
      `# ORCA Genesis Experiment Report: ${summary.experiment.name}`,
      '',
      `- **Experiment ID**: \`${summary.experiment.id}\``,
      `- **Hypothesis**: ${summary.experiment.hypothesis}`,
      `- **Status**: ${summary.experiment.status}`,
      `- **Evaluator Version**: \`${summary.experiment.evaluator_version}\``,
      `- **Replicates**: ${summary.experiment.replicates}`,
      `- **Total Runs**: ${summary.runs.length}`,
      `- **Pareto Front Genomes (Rank 1)**: ${summary.pareto_front_genome_ids.map((id) => `\`${id}\``).join(', ') || 'None'}`,
      '',
      '## Candidate Comparison (Multi-Objective & Statistical Confidence)',
      '',
      '| Genome | Version | Topology | N | Hard Gate | pass@1 | Quality (mean ± sd) | 95% CI | Val Pass | Speed (ms) | Tool Eff. | Maint. | Pareto Rank |',
      '|---|---:|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|',
      ...summary.candidates.map(
        (c) =>
          `| ${c.genome_name} (\`${c.genome_id}\`) | v${c.genome_version} | ${c.topology} | ${c.sample_size} | ${(c.hard_gate_pass_rate * 100).toFixed(0)}% | ${(c.stats.pass_at_1 * 100).toFixed(0)}% | ${c.avg_quality.toFixed(3)} ± ${c.std_quality.toFixed(3)} | [${c.stats.quality_ci95_low.toFixed(3)}, ${c.stats.quality_ci95_high.toFixed(3)}] | ${c.stats.validation_hard_gate_pass_rate !== null ? `${(c.stats.validation_hard_gate_pass_rate * 100).toFixed(0)}%` : '—'} | ${c.avg_speed_ms} | ${c.avg_tool_efficiency.toFixed(3)} | ${c.avg_maintainability.toFixed(3)} | ${c.pareto_rank} |`,
      ),
      '',
      '## Evolution Lineage',
      '',
      ...(summary.generations.length === 0
        ? ['_No evolution generations recorded yet._']
        : summary.generations.flatMap((g) => [
            `### Generation ${g.index} (\`${g.id}\`)`,
            ...g.population.map(
              (p) => `- \`${p.genome_id}\` (Rank ${p.pareto_rank}, ${p.selected ? 'SELECTED' : 'ELIMINATED'}): ${p.selection_reason}`,
            ),
            '',
          ])),
      '## Methodology & Limitations',
      '- Deterministic checks act as hard gates; Blind Judge is auxiliary only and never sees candidate identity.',
      '- Pareto Front preserves tradeoffs across Quality, Reliability, Speed, Tool Efficiency, and Maintainability.',
      '- Provider token/credit usage is reported as `unknown` unless explicitly returned by the Runtime Adapter.',
    ];
    return lines.join('\n') + '\n';
  }
}
