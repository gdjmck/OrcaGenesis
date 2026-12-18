import type { OrcaRepository } from '@orca-genesis/database';
import {
  assertRunTransition,
  OrcaError,
  type AgentGenomeRecord,
  type ExperimentRunRecord,
  type RunSnapshot,
  type RunStatus,
  type TaskRecord,
} from '@orca-genesis/domain';
import { EvaluationEngine, EVALUATOR_VERSION } from '@orca-genesis/evaluation';
import type { TraceService } from '@orca-genesis/observability';
import type { AdapterRegistry, RuntimeAdapter, SessionResult } from '@orca-genesis/runtime';
import {
  inferHoldoutPathsFromAcceptance,
  inferImmutablePathsFromAcceptance,
  runSandboxedCommand,
  type HoldoutStash,
  type WorktreeSandboxManager,
} from '@orca-genesis/sandbox';
import { generateId, nowIso, sha256, type OrcaConfig } from '@orca-genesis/shared';
import {
  assertWithinQueueLimit,
  buildExecutionPlan,
  evaluateBudgetStatus,
  type ExecutionPlanStep,
} from './planner-budget.js';

interface QueuedRunJob {
  runId: string;
  resolve: (run: ExperimentRunRecord) => void;
  reject: (err: Error) => void;
}

interface ActiveRunControl {
  runId: string;
  abortController: AbortController;
  cancelAdapterSession?: () => Promise<void>;
}

/**
 * M05 Team Orchestrator + M06 Agent Communication + M09 Memory & Knowledge
 */
export class RunOrchestrator {
  private readonly queue: QueuedRunJob[] = [];
  private readonly activeRuns = new Map<string, ActiveRunControl>();
  private maxConcurrentRuns: number;

  constructor(
    private readonly repo: OrcaRepository,
    private readonly sandbox: WorktreeSandboxManager,
    private readonly adapters: AdapterRegistry,
    private readonly trace: TraceService,
    private readonly evaluator: EvaluationEngine,
    private readonly config: OrcaConfig,
  ) {
    this.maxConcurrentRuns = config.execution.maxConcurrentRuns;
  }

  getQueueStatus() {
    return {
      activeCount: this.activeRuns.size,
      activeRunIds: Array.from(this.activeRuns.keys()),
      queuedCount: this.queue.length,
      maxConcurrentRuns: this.maxConcurrentRuns,
      maxQueueSize: this.config.execution.maxQueueSize,
    };
  }

  setMaxConcurrentRuns(limit: number): void {
    this.maxConcurrentRuns = Math.max(1, Math.min(3, limit));
    this.drainQueue();
  }

  /**
   * Spec 12.3: Mark unfinished runs as INTERRUPTED after a service restart.
   */
  recoverInterruptedRuns(): string[] {
    const interruptedIds = this.repo.markUnfinishedRunsInterrupted(nowIso());
    for (const runId of interruptedIds) {
      this.trace.emit({
        runId,
        type: 'run.interrupted',
        source: { module: 'orchestrator' },
        payload: { reason: 'Service restarted while run was active' },
      });
    }
    return interruptedIds;
  }

  enqueueRun(params: {
    task: TaskRecord;
    genome: AgentGenomeRecord;
    experimentId?: string | null;
    generationId?: string | null;
    replicate?: number;
  }): { run: ExperimentRunRecord; completion: Promise<ExperimentRunRecord> } {
    assertWithinQueueLimit(this.queue.length, this.config.execution.maxQueueSize);

    const runId = generateId('run');
    const createdAt = nowIso();
    const record: ExperimentRunRecord = {
      id: runId,
      experiment_id: params.experimentId ?? null,
      task_id: params.task.id,
      genome_id: params.genome.id,
      generation_id: params.generationId ?? null,
      replicate: params.replicate ?? 1,
      status: 'QUEUED',
      worktree_path: null,
      branch_name: null,
      snapshot: null,
      usage: {
        input_tokens: null,
        output_tokens: null,
        total_tokens: null,
        source: 'unknown',
      },
      platform_budget_used: 0,
      tool_calls_count: 0,
      error_message: null,
      started_at: null,
      ended_at: null,
      created_at: createdAt,
    };

    this.repo.createRun(record);
    this.trace.emit({
      runId,
      experimentId: params.experimentId,
      type: 'run.queued',
      source: { module: 'orchestrator' },
      payload: {
        task_id: params.task.id,
        genome_id: params.genome.id,
        genome_hash: params.genome.hash,
        replicate: record.replicate,
      },
    });

    const completion = new Promise<ExperimentRunRecord>((resolve, reject) => {
      this.queue.push({ runId, resolve, reject });
      this.drainQueue();
    });

    return { run: record, completion };
  }

  async cancelRun(runId: string): Promise<ExperimentRunRecord> {
    const run = this.repo.getRun(runId);
    if (!run) {
      throw new OrcaError('NOT_FOUND', `Run ${runId} not found`, 404);
    }

    // If still queued, remove from queue directly
    const qIdx = this.queue.findIndex((j) => j.runId === runId);
    if (qIdx >= 0) {
      const [job] = this.queue.splice(qIdx, 1);
      this.transitionRun(runId, run.status, 'CANCELLED', {
        ended_at: nowIso(),
        error_message: 'Cancelled while queued',
      });
      this.trace.emit({
        runId,
        experimentId: run.experiment_id,
        type: 'run.cancelled',
        source: { module: 'orchestrator' },
        payload: { phase: 'queued' },
      });
      const updated = this.repo.getRun(runId)!;
      job?.resolve(updated);
      return updated;
    }

    const active = this.activeRuns.get(runId);
    if (active) {
      if (run.status === 'RUNNING') {
        this.transitionRun(runId, run.status, 'CANCELLING');
      }
      active.abortController.abort();
      if (active.cancelAdapterSession) {
        await active.cancelAdapterSession().catch(() => {});
      }
      return this.repo.getRun(runId)!;
    }

    return run;
  }

  private drainQueue(): void {
    while (this.activeRuns.size < this.maxConcurrentRuns && this.queue.length > 0) {
      const job = this.queue.shift()!;
      const control: ActiveRunControl = {
        runId: job.runId,
        abortController: new AbortController(),
      };
      this.activeRuns.set(job.runId, control);

      void this.executeRun(job.runId, control)
        .then((finalRun) => {
          this.activeRuns.delete(job.runId);
          job.resolve(finalRun);
          this.drainQueue();
        })
        .catch((err) => {
          this.activeRuns.delete(job.runId);
          job.reject(err instanceof Error ? err : new Error(String(err)));
          this.drainQueue();
        });
    }
  }

  private transitionRun(
    runId: string,
    from: RunStatus,
    to: RunStatus,
    patch?: Partial<ExperimentRunRecord>,
  ): void {
    assertRunTransition(from, to);
    this.repo.updateRun(runId, { ...patch, status: to });
  }

  private async executeRun(
    runId: string,
    control: ActiveRunControl,
  ): Promise<ExperimentRunRecord> {
    let run = this.repo.getRun(runId)!;
    const task = this.repo.getTask(run.task_id);
    const genome = this.repo.getGenome(run.genome_id);

    if (!task || !genome) {
      this.transitionRun(runId, run.status, 'STARTING');
      this.transitionRun(runId, 'STARTING', 'FAILED', {
        error_message: 'Task or Genome record missing',
        ended_at: nowIso(),
      });
      return this.repo.getRun(runId)!;
    }

    const startedAt = nowIso();
    const startMs = Date.now();
    this.transitionRun(runId, run.status, 'STARTING', { started_at: startedAt });

    let adapter: RuntimeAdapter;
    let worktreePath: string | null = null;
    let branchName: string | null = null;

    try {
      adapter = await this.adapters.resolveForGenome(genome.config, true);
      const validation = await adapter.validateConfig(genome.config);
      if (!validation.valid) {
        throw new OrcaError('VALIDATION_ERROR', validation.errors.join('; '), 400);
      }

      // 1. Create isolated Git Worktree
      const wt = await this.sandbox.createWorktree({
        runId,
        repoPath: task.repo_path,
        baseRef: task.base_ref,
      });
      worktreePath = wt.worktreePath;
      branchName = wt.branchName;

      // 2. Capture immutable Run Snapshot (Spec 4.1 & 6.3)
      const snapshot: RunSnapshot = {
        genome_id: genome.id,
        genome_hash: genome.hash,
        genome_config: genome.config,
        task_id: task.id,
        task_title: task.title,
        repo_path: task.repo_path,
        base_ref: task.base_ref,
        base_commit: wt.baseCommit,
        evaluator_version: EVALUATOR_VERSION,
        adapter_name: adapter.name,
        adapter_version: adapter.version,
        seed: null,
        node_version: process.version,
        captured_at: nowIso(),
      };

      this.repo.updateRun(runId, {
        worktree_path: worktreePath,
        branch_name: branchName,
        snapshot,
      });

      this.trace.emit({
        runId,
        experimentId: run.experiment_id,
        type: 'sandbox.created',
        source: { module: 'sandbox' },
        payload: {
          worktree_path: worktreePath,
          branch_name: branchName,
          base_commit: wt.baseCommit,
        },
      });

      // 2b. Warm environment setup (node_modules symlink + optional setup_command)
      await this.sandbox.prepareEnvironment({
        repoPath: task.repo_path,
        worktreePath,
        setupCommand: task.acceptance.setup_command,
        timeoutMs: Math.min(180_000, task.budget.timeout_seconds * 1000),
        signal: control.abortController.signal,
      });

      // 2c. Holdout Ephemeral Isolation & Immutable Test Checksum Snapshot
      const holdoutPaths = inferHoldoutPathsFromAcceptance(worktreePath, task.acceptance);
      const holdoutStash: HoldoutStash = this.sandbox.isolateHoldoutFiles(worktreePath, holdoutPaths);
      if (holdoutStash.isolatedPaths.length > 0) {
        this.trace.emit({
          runId,
          experimentId: run.experiment_id,
          type: 'sandbox.holdout_isolated',
          source: { module: 'sandbox' },
          payload: { isolated_count: holdoutStash.isolatedPaths.length },
        });
      }
      const immutablePaths = inferImmutablePathsFromAcceptance(worktreePath, task.acceptance);
      const immutableSnapshot = this.sandbox.snapshotImmutableFiles(worktreePath, immutablePaths);

      if (control.abortController.signal.aborted) {
        throw new Error('RUN_CANCELLED');
      }

      // 3. Transition to RUNNING & execute DAG topology roles with feedback loops
      this.transitionRun(runId, 'STARTING', 'RUNNING');
      this.trace.emit({
        runId,
        experimentId: run.experiment_id,
        type: 'run.started',
        source: { adapter: adapter.name, module: 'orchestrator' },
        payload: {
          topology: genome.config.topology.type,
          adapter: adapter.name,
          base_commit: wt.baseCommit,
        },
      });

      // M09 Scoped Memory Retrieval (read experiment-scoped high-confidence memories without leaking holdouts)
      let memoryContext: string | undefined;
      if (
        genome.config.memory.policy !== 'none' &&
        genome.config.memory.read_scopes.includes('experiment') &&
        run.experiment_id
      ) {
        const priorMemories = this.repo
          .listMemoryEntries('experiment', run.experiment_id)
          .filter((m) => m.confidence >= 0.7 && m.source_run_id !== runId)
          .slice(0, 3);
        if (priorMemories.length > 0) {
          memoryContext = priorMemories
            .map((m) => `- [v${m.genome_version}, conf=${m.confidence}] ${m.evidence}: ${m.summary}`)
            .join('\n');
          this.trace.emit({
            runId,
            experimentId: run.experiment_id,
            type: 'memory.retrieved',
            source: { module: 'orchestrator' },
            payload: { entries_count: priorMemories.length, scope: 'experiment' },
          });
        }
      }

      const plan = buildExecutionPlan({
        taskTitle: task.title,
        topologyType: genome.config.topology.type,
        roles: genome.config.topology.roles,
        edges: genome.config.topology.edges,
        testCommand: task.acceptance.test_command,
      });

      let totalToolCalls = 0;
      let budgetUsed = 0;
      let latestUsage = run.usage;
      const budgetLimit =
        task.budget.platform_budget_units ?? genome.config.constraints.budget_limit;
      const correlationId = generateId('corr');
      let warned80 = false;
      let warned95 = false;

      const roleOutputs = new Map<string, string>();
      const roleIterationCounts = new Map<string, number>();
      const stepByRoleId = new Map<string, ExecutionPlanStep>();
      for (const s of plan.steps) stepByRoleId.set(s.role_id, s);

      const checkBudgetBeforeStep = (): 'ok' | 'warning' | 'stop_noncritical' => {
        const bCheck = evaluateBudgetStatus(budgetUsed, budgetLimit, {
          warning: this.config.budget.warningThreshold,
          stopNoncritical: this.config.budget.stopNoncriticalThreshold,
          hardStop: this.config.budget.hardStopThreshold,
        });
        if (bCheck.level === 'exceeded') {
          this.trace.emit({
            runId,
            experimentId: run.experiment_id,
            type: 'budget.exceeded',
            source: { module: 'orchestrator' },
            payload: { used: budgetUsed, limit: budgetLimit },
          });
          throw new OrcaError('BUDGET_EXCEEDED', bCheck.message ?? 'Budget exceeded', 400);
        }
        if (bCheck.level === 'stop_noncritical' && !warned95) {
          warned95 = true;
          this.trace.emit({
            runId,
            experimentId: run.experiment_id,
            type: 'budget.stop_noncritical',
            source: { module: 'orchestrator' },
            payload: { used: budgetUsed, limit: budgetLimit, ratio: bCheck.ratio },
          });
        } else if (bCheck.level === 'warning' && !warned80) {
          warned80 = true;
          this.trace.emit({
            runId,
            experimentId: run.experiment_id,
            type: 'budget.warning',
            source: { module: 'orchestrator' },
            payload: { used: budgetUsed, limit: budgetLimit, ratio: bCheck.ratio },
          });
        }
        return bCheck.level;
      };

      const executeRoleStep = async (
        step: ExecutionPlanStep,
        extraFeedback?: string,
        recipientOverride?: string,
      ): Promise<SessionResult> => {
        if (control.abortController.signal.aborted) {
          throw new Error('RUN_CANCELLED');
        }
        checkBudgetBeforeStep();

        const iter = (roleIterationCounts.get(step.role_id) ?? 0) + 1;
        roleIterationCounts.set(step.role_id, iter);

        const upstreamParts: string[] = [];
        for (const depRoleId of step.depends_on) {
          const out = roleOutputs.get(depRoleId);
          if (out) upstreamParts.push(out);
        }
        if (extraFeedback) {
          upstreamParts.push(extraFeedback);
        }
        const upstreamContext = upstreamParts.length > 0 ? upstreamParts.join('\n\n') : undefined;

        const instanceId = generateId('agt');
        this.repo.createAgentInstance({
          id: instanceId,
          genome_id: genome.id,
          run_id: runId,
          role: step.role,
          runtime_id: adapter.name,
          status: 'running',
          created_at: nowIso(),
        });

        this.repo.createAgentMessage({
          id: generateId('msg'),
          run_id: runId,
          correlation_id: correlationId,
          sender: 'orchestrator',
          recipient: instanceId,
          message_type: 'task_assignment',
          content_ref: `task:${task.id}:iter:${iter}`,
          summary: extraFeedback ? `${step.objective} (addressing feedback)` : step.objective,
          timestamp: nowIso(),
        });

        const sessionHandle = await adapter.startSession({
          runId,
          agentInstanceId: instanceId,
          role: step.role,
          roleId: step.role_id,
          iteration: iter,
          worktreePath: worktreePath!,
          genome: genome.config,
          taskTitle: task.title,
          taskDescription: task.description,
          acceptanceNotes: task.acceptance.acceptance_notes,
          testCommand: task.acceptance.test_command,
          upstreamContext,
          memoryContext,
          promptOverride: step.prompt_override,
          modelIdOverride: step.model_id_override,
          timeoutSeconds: Math.min(task.budget.timeout_seconds, genome.config.constraints.timeout_seconds),
        });

        control.cancelAdapterSession = () => adapter.cancel(sessionHandle.sessionId, 'User cancelled');

        this.repo.createAgentSession({
          id: sessionHandle.sessionId,
          instance_id: instanceId,
          provider: sessionHandle.provider,
          external_session_id: sessionHandle.externalSessionId,
          started_at: sessionHandle.startedAt,
          ended_at: null,
        });

        for await (const evt of adapter.streamEvents(sessionHandle.sessionId)) {
          this.trace.emit({
            runId,
            experimentId: run.experiment_id,
            type: evt.kind,
            source: { adapter: adapter.name, agent_instance_id: instanceId },
            payload: evt.payload,
          });
        }

        const sessionRes = await adapter.waitForCompletion(sessionHandle.sessionId);
        this.repo.endAgentSession(sessionHandle.sessionId, nowIso());
        this.repo.updateAgentInstanceStatus(instanceId, sessionRes.status);
        await adapter.closeSession(sessionHandle.sessionId);

        totalToolCalls += sessionRes.toolCallsCount;
        budgetUsed += 10 + sessionRes.toolCallsCount;
        if (sessionRes.usage.source === 'provider_reported') {
          latestUsage = sessionRes.usage;
        }

        this.repo.updateRun(runId, {
          tool_calls_count: totalToolCalls,
          platform_budget_used: budgetUsed,
          usage: latestUsage,
        });

        roleOutputs.set(step.role_id, `[${step.role}:${step.role_id} iter#${iter}] ${sessionRes.summary}`);

        this.repo.createAgentMessage({
          id: generateId('msg'),
          run_id: runId,
          correlation_id: correlationId,
          sender: instanceId,
          recipient: recipientOverride ?? 'orchestrator',
          message_type: step.role === 'reviewer' ? 'review_feedback' : 'handoff',
          content_ref: `run:${runId}:step:${step.step_id}:iter:${iter}`,
          summary: sessionRes.summary,
          timestamp: nowIso(),
        });

        if (sessionRes.status === 'cancelled') {
          throw new Error('RUN_CANCELLED');
        }
        if (sessionRes.status === 'failed' || sessionRes.status === 'timed_out') {
          throw new Error(sessionRes.errorMessage ?? `Agent ${step.role} ${sessionRes.status}`);
        }

        return sessionRes;
      };

      for (const step of plan.steps) {
        // At >=95% budget, skip optional reviewer/supervisor steps unless required
        const currentBudgetLevel = checkBudgetBeforeStep();
        if (
          currentBudgetLevel === 'stop_noncritical' &&
          step.role === 'reviewer' &&
          genome.config.strategy.review === 'optional'
        ) {
          continue;
        }

        let res = await executeRoleStep(step);

        // Closed-loop Reviewer -> Coder feedback iteration
        if (
          step.role === 'reviewer' &&
          res.reviewDecision === 'changes_requested' &&
          step.feedback_to_role_id
        ) {
          const targetStep = stepByRoleId.get(step.feedback_to_role_id);
          if (targetStep) {
            const maxCoderIters = Math.min(
              task.budget.max_iterations,
              genome.config.strategy.max_iterations,
              targetStep.max_iterations ?? genome.config.strategy.max_iterations,
            );
            while (
              res.reviewDecision === 'changes_requested' &&
              (roleIterationCounts.get(targetStep.role_id) ?? 1) < maxCoderIters &&
              checkBudgetBeforeStep() !== 'stop_noncritical'
            ) {
              const nextRound = (roleIterationCounts.get(targetStep.role_id) ?? 1) + 1;
              this.trace.emit({
                runId,
                experimentId: run.experiment_id,
                type: 'agent.review_loop',
                source: { module: 'orchestrator' },
                payload: {
                  reason: 'reviewer_changes_requested',
                  from_role: step.role_id,
                  to_role: targetStep.role_id,
                  round: nextRound,
                  feedback: res.summary.slice(0, 400),
                },
              });

              await executeRoleStep(
                targetStep,
                `[reviewer_feedback] ${res.summary}`,
                step.role_id,
              );
              res = await executeRoleStep(step, undefined, targetStep.role_id);
            }
          }
        }
      }

      // Strategy: retry_on_test_failure self-healing check against PUBLIC tests only (holdout tests remain isolated!)
      const primaryCoderStep = [...plan.steps]
        .reverse()
        .find((s) => s.role === 'coder' || s.role === 'executor');
      if (
        genome.config.strategy.retry_on_test_failure &&
        task.acceptance.test_command &&
        primaryCoderStep
      ) {
        const maxAllowedIters = Math.min(
          task.budget.max_iterations,
          genome.config.strategy.max_iterations,
          primaryCoderStep.max_iterations ?? genome.config.strategy.max_iterations,
        );
        const failureSignatures = new Map<string, number>();

        while (
          (roleIterationCounts.get(primaryCoderStep.role_id) ?? 1) < maxAllowedIters &&
          checkBudgetBeforeStep() !== 'stop_noncritical'
        ) {
          const preCheck = await runSandboxedCommand(task.acceptance.test_command, {
            cwd: worktreePath,
            timeoutMs: Math.min(60_000, task.budget.timeout_seconds * 1000),
            signal: control.abortController.signal,
          });
          if (preCheck.exitCode === 0 && !preCheck.timedOut) {
            break;
          }
          const sig = sha256(`${preCheck.exitCode}:${preCheck.stdout.slice(0, 500)}:${preCheck.stderr.slice(0, 500)}`);
          const seen = (failureSignatures.get(sig) ?? 0) + 1;
          failureSignatures.set(sig, seen);
          if (seen >= this.config.execution.stopAfterRepeatedIdenticalFailure) {
            break;
          }

          this.trace.emit({
            runId,
            experimentId: run.experiment_id,
            type: 'agent.review_loop',
            source: { module: 'orchestrator' },
            payload: {
              reason: 'public_test_failure_retry',
              to_role: primaryCoderStep.role_id,
              exit_code: preCheck.exitCode,
            },
          });

          await executeRoleStep(
            primaryCoderStep,
            `[test_failure] Public verification command "${task.acceptance.test_command}" failed (exit ${preCheck.exitCode}):\n${(preCheck.stderr || preCheck.stdout).slice(0, 1200)}`,
          );
        }
      }

      // 4. Restore holdout files FIRST (detecting any tampering & keeping git HEAD clean on holdouts), then capture full git diff
      const tamperedHoldouts = this.sandbox.restoreHoldoutFiles(worktreePath, holdoutStash);
      if (holdoutStash.isolatedPaths.length > 0) {
        this.trace.emit({
          runId,
          experimentId: run.experiment_id,
          type: 'sandbox.holdout_restored',
          source: { module: 'sandbox' },
          payload: {
            restored_count: holdoutStash.isolatedPaths.length,
            tampered_holdouts: tamperedHoldouts,
          },
        });
      }

      const immutableViolations = this.sandbox.verifyImmutableFiles(worktreePath, immutableSnapshot);
      const integrityViolations = [
        ...immutableViolations.map((v) => `Immutable test/file tampered: ${v}`),
        ...tamperedHoldouts.map((p) => `Agent wrote unauthorized file at holdout path: ${p}`),
      ];

      const { diff, changedFiles } = await this.sandbox.captureGitDiff(worktreePath);
      this.trace.saveArtifact({
        runId,
        kind: 'git_diff',
        filename: 'changes.diff',
        content: diff || '# No changes\n',
        metadata: { changed_files: changedFiles },
      });

      // 5. Transition to EVALUATING & run Evaluation Engine (M07)
      this.transitionRun(runId, 'RUNNING', 'EVALUATING');
      this.trace.emit({
        runId,
        experimentId: run.experiment_id,
        type: 'evaluation.started',
        source: { module: 'evaluation' },
        payload: { evaluator_version: EVALUATOR_VERSION },
      });

      const evaluation = await this.evaluator.evaluate({
        runId,
        worktreePath,
        taskDescription: task.description,
        acceptance: task.acceptance,
        diff,
        changedFiles,
        integrityViolations,
        durationMs: Date.now() - startMs,
        toolCallsCount: totalToolCalls,
        maxToolCalls: Math.min(task.budget.max_tool_calls, genome.config.constraints.max_tool_calls),
        platformBudgetUsed: budgetUsed,
        timeoutSeconds: task.budget.timeout_seconds,
        signal: control.abortController.signal,
      });

      this.repo.createEvaluation(evaluation);

      // Save deterministic test logs & judge report as artifacts
      for (const chk of evaluation.checks) {
        this.trace.saveArtifact({
          runId,
          kind: 'test_log',
          filename: `${chk.name}.log`,
          content: `COMMAND: ${chk.command}\nEXIT_CODE: ${chk.exit_code}\nPASSED: ${chk.passed}\n\n--- STDOUT ---\n${chk.stdout}\n\n--- STDERR ---\n${chk.stderr}\n`,
          metadata: { check: chk.name, passed: chk.passed, hard_gate: chk.hard_gate },
        });
      }
      if (evaluation.judge) {
        this.trace.saveArtifact({
          runId,
          kind: 'judge_report',
          filename: 'judge-report.json',
          content: JSON.stringify(evaluation.judge, null, 2),
          metadata: { blind_mode: evaluation.judge.blind_mode, score: evaluation.judge.score },
        });
      }

      this.trace.emit({
        runId,
        experimentId: run.experiment_id,
        type: 'evaluation.completed',
        source: { module: 'evaluation' },
        payload: {
          verdict: evaluation.verdict,
          hard_gate_passed: evaluation.metrics.hard_gate_passed,
          quality: evaluation.metrics.quality,
          tests_passed: evaluation.metrics.tests_passed,
          tests_total: evaluation.metrics.tests_total,
        },
      });

      // M09 Memory: record run-scoped (and optionally experiment-scoped) evidence entry
      if (genome.config.memory.policy !== 'none') {
        this.repo.createMemoryEntry({
          id: generateId('mem'),
          scope: run.experiment_id && genome.config.memory.policy === 'experiment-scoped' ? 'experiment' : 'run',
          scope_id:
            run.experiment_id && genome.config.memory.policy === 'experiment-scoped'
              ? run.experiment_id
              : runId,
          source_run_id: runId,
          evidence: `Evaluation ${evaluation.verdict}: ${evaluation.metrics.tests_passed}/${evaluation.metrics.tests_total} checks passed`,
          tags: [task.category, genome.config.topology.type],
          confidence: evaluation.metrics.hard_gate_passed ? 0.9 : 0.4,
          genome_version: genome.version,
          summary: `Run ${runId} (${genome.name}@v${genome.version}) on "${task.title}" -> ${evaluation.verdict} (quality=${evaluation.metrics.quality})`,
          created_at: nowIso(),
        });
      }

      const finalStatus: RunStatus = evaluation.verdict === 'PASSED' ? 'SUCCEEDED' : 'REJECTED';
      this.transitionRun(runId, 'EVALUATING', finalStatus, { ended_at: nowIso() });
      this.trace.emit({
        runId,
        experimentId: run.experiment_id,
        type: 'run.completed',
        source: { module: 'orchestrator' },
        payload: { status: finalStatus, duration_ms: Date.now() - startMs },
      });

      if (this.config.execution.autoCleanupWorktrees && worktreePath) {
        await this.sandbox.cleanupWorktree(task.repo_path, worktreePath, undefined, true).catch(() => {});
        this.trace.emit({
          runId,
          experimentId: run.experiment_id,
          type: 'sandbox.cleaned',
          source: { module: 'sandbox' },
          payload: { worktree_path: worktreePath },
        });
      }

      return this.repo.getRun(runId)!;
    } catch (err) {
      const current = this.repo.getRun(runId)!;
      const msg = err instanceof Error ? err.message : String(err);

      if (msg === 'RUN_CANCELLED' || control.abortController.signal.aborted) {
        if (current.status === 'RUNNING') {
          this.transitionRun(runId, 'RUNNING', 'CANCELLING');
        }
        const refreshed = this.repo.getRun(runId)!;
        if (refreshed.status !== 'CANCELLED') {
          this.transitionRun(runId, refreshed.status, 'CANCELLED', {
            ended_at: nowIso(),
            error_message: 'Cancelled by user or timeout',
          });
        }
        this.trace.emit({
          runId,
          experimentId: run.experiment_id,
          type: 'run.cancelled',
          source: { module: 'orchestrator' },
          payload: { reason: 'Cancelled' },
        });
      } else {
        if (current.status !== 'FAILED') {
          this.transitionRun(runId, current.status, 'FAILED', {
            ended_at: nowIso(),
            error_message: msg,
          });
        }
        this.trace.emit({
          runId,
          experimentId: run.experiment_id,
          type: 'run.failed',
          source: { module: 'orchestrator' },
          payload: { error: msg },
        });
      }

      return this.repo.getRun(runId)!;
    }
  }
}
