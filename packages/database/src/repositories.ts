import { and, desc, eq, gt, inArray, asc } from 'drizzle-orm';
import type {
  AgentGenomeRecord,
  AgentInstanceRecord,
  AgentMessageRecord,
  AgentSessionRecord,
  ArtifactRecord,
  EvaluationRecord,
  ExperimentRecord,
  ExperimentRunRecord,
  GenerationRecord,
  MemoryEntryRecord,
  PromotionRecord,
  RunStatus,
  TaskRecord,
  TraceEventEnvelope,
} from '@orca-genesis/domain';
import { redactSecrets } from '@orca-genesis/shared';
import type { OrcaDb } from './client.js';
import {
  agentGenomes,
  agentInstances,
  agentMessages,
  agentSessions,
  artifacts,
  evaluations,
  experimentRuns,
  experiments,
  generations,
  memoryEntries,
  promotions,
  tasks,
  traces,
} from './schema.js';

export interface PageOptions {
  limit?: number;
  offset?: number;
}

export class OrcaRepository {
  constructor(private readonly db: OrcaDb) {}

  // ---- Genomes ----
  createGenome(record: AgentGenomeRecord): AgentGenomeRecord {
    const safeConfig = redactSecrets(record.config);
    const safeMeta = record.mutation_meta ? redactSecrets(record.mutation_meta) : null;
    this.db
      .insert(agentGenomes)
      .values({
        id: record.id,
        name: record.name,
        version: record.version,
        parent_ids_json: JSON.stringify(record.parent_ids),
        schema_version: record.schema_version,
        config_json: JSON.stringify(safeConfig),
        hash: record.hash,
        status: record.status,
        mutation_meta_json: safeMeta ? JSON.stringify(safeMeta) : null,
        created_at: record.created_at,
      })
      .run();
    return { ...record, config: safeConfig, mutation_meta: safeMeta };
  }

  getGenome(id: string): AgentGenomeRecord | null {
    const row = this.db.select().from(agentGenomes).where(eq(agentGenomes.id, id)).get();
    return row ? this.mapGenome(row) : null;
  }

  getGenomeByHash(hash: string): AgentGenomeRecord | null {
    const row = this.db.select().from(agentGenomes).where(eq(agentGenomes.hash, hash)).get();
    return row ? this.mapGenome(row) : null;
  }

  listGenomes(filter?: { status?: string; name?: string; limit?: number }): AgentGenomeRecord[] {
    const conditions = [];
    if (filter?.status) conditions.push(eq(agentGenomes.status, filter.status));
    if (filter?.name) conditions.push(eq(agentGenomes.name, filter.name));

    const query = this.db
      .select()
      .from(agentGenomes)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(agentGenomes.created_at))
      .limit(filter?.limit ?? 100);

    return query.all().map((r) => this.mapGenome(r));
  }

  getLatestGenomeVersion(name: string): number {
    const rows = this.db
      .select({ version: agentGenomes.version })
      .from(agentGenomes)
      .where(eq(agentGenomes.name, name))
      .orderBy(desc(agentGenomes.version))
      .limit(1)
      .all();
    return rows[0]?.version ?? 0;
  }

  updateGenomeStatus(id: string, status: AgentGenomeRecord['status']): void {
    this.db.update(agentGenomes).set({ status }).where(eq(agentGenomes.id, id)).run();
  }

  private mapGenome(row: typeof agentGenomes.$inferSelect): AgentGenomeRecord {
    return {
      id: row.id,
      name: row.name,
      version: row.version,
      parent_ids: JSON.parse(row.parent_ids_json),
      schema_version: row.schema_version,
      config: JSON.parse(row.config_json),
      hash: row.hash,
      status: row.status as AgentGenomeRecord['status'],
      mutation_meta: row.mutation_meta_json ? JSON.parse(row.mutation_meta_json) : null,
      created_at: row.created_at,
    };
  }

  // ---- Tasks ----
  createTask(record: TaskRecord): TaskRecord {
    this.db
      .insert(tasks)
      .values({
        id: record.id,
        title: record.title,
        description: record.description,
        category: record.category,
        input_json: JSON.stringify(redactSecrets(record.input_json)),
        acceptance_json: JSON.stringify(record.acceptance),
        repo_path: record.repo_path,
        base_ref: record.base_ref,
        budget_json: JSON.stringify(record.budget),
        status: record.status,
        created_at: record.created_at,
        updated_at: record.updated_at,
      })
      .run();
    return record;
  }

  getTask(id: string): TaskRecord | null {
    const row = this.db.select().from(tasks).where(eq(tasks.id, id)).get();
    return row ? this.mapTask(row) : null;
  }

  listTasks(filter?: { status?: string; limit?: number }): TaskRecord[] {
    const query = this.db
      .select()
      .from(tasks)
      .where(filter?.status ? eq(tasks.status, filter.status) : undefined)
      .orderBy(desc(tasks.created_at))
      .limit(filter?.limit ?? 100);
    return query.all().map((r) => this.mapTask(r));
  }

  updateTaskStatus(id: string, status: RunStatus, updatedAt: string): void {
    this.db.update(tasks).set({ status, updated_at: updatedAt }).where(eq(tasks.id, id)).run();
  }

  private mapTask(row: typeof tasks.$inferSelect): TaskRecord {
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      category: row.category as TaskRecord['category'],
      input_json: JSON.parse(row.input_json),
      acceptance: JSON.parse(row.acceptance_json),
      repo_path: row.repo_path,
      base_ref: row.base_ref,
      budget: JSON.parse(row.budget_json),
      status: row.status as RunStatus,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  // ---- Experiments ----
  createExperiment(record: ExperimentRecord): ExperimentRecord {
    this.db
      .insert(experiments)
      .values({
        id: record.id,
        name: record.name,
        hypothesis: record.hypothesis,
        dataset_id: record.dataset_id,
        task_ids_json: JSON.stringify(record.task_ids),
        validation_task_ids_json: JSON.stringify(record.validation_task_ids ?? []),
        genome_ids_json: JSON.stringify(record.genome_ids),
        replicates: record.replicates,
        evaluator_version: record.evaluator_version,
        budget_json: JSON.stringify(record.budget),
        status: record.status,
        created_at: record.created_at,
        updated_at: record.updated_at,
      })
      .run();
    return record;
  }

  getExperiment(id: string): ExperimentRecord | null {
    const row = this.db.select().from(experiments).where(eq(experiments.id, id)).get();
    return row ? this.mapExperiment(row) : null;
  }

  listExperiments(limit = 100): ExperimentRecord[] {
    return this.db
      .select()
      .from(experiments)
      .orderBy(desc(experiments.created_at))
      .limit(limit)
      .all()
      .map((r) => this.mapExperiment(r));
  }

  updateExperimentStatus(id: string, status: ExperimentRecord['status'], updatedAt: string): void {
    this.db.update(experiments).set({ status, updated_at: updatedAt }).where(eq(experiments.id, id)).run();
  }

  updateExperimentGenomes(id: string, genomeIds: string[], updatedAt: string): void {
    this.db
      .update(experiments)
      .set({ genome_ids_json: JSON.stringify(genomeIds), updated_at: updatedAt })
      .where(eq(experiments.id, id))
      .run();
  }

  private mapExperiment(row: typeof experiments.$inferSelect): ExperimentRecord {
    return {
      id: row.id,
      name: row.name,
      hypothesis: row.hypothesis,
      dataset_id: row.dataset_id,
      task_ids: JSON.parse(row.task_ids_json),
      validation_task_ids: row.validation_task_ids_json ? JSON.parse(row.validation_task_ids_json) : [],
      genome_ids: JSON.parse(row.genome_ids_json),
      replicates: row.replicates,
      evaluator_version: row.evaluator_version,
      budget: JSON.parse(row.budget_json),
      status: row.status as ExperimentRecord['status'],
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  // ---- Runs ----
  createRun(record: ExperimentRunRecord): ExperimentRunRecord {
    this.db
      .insert(experimentRuns)
      .values({
        id: record.id,
        experiment_id: record.experiment_id,
        task_id: record.task_id,
        genome_id: record.genome_id,
        generation_id: record.generation_id,
        replicate: record.replicate,
        status: record.status,
        worktree_path: record.worktree_path,
        branch_name: record.branch_name,
        snapshot_json: record.snapshot ? JSON.stringify(redactSecrets(record.snapshot)) : null,
        usage_json: JSON.stringify(record.usage),
        platform_budget_used: record.platform_budget_used,
        tool_calls_count: record.tool_calls_count,
        error_message: record.error_message ? redactSecrets(record.error_message) : null,
        started_at: record.started_at,
        ended_at: record.ended_at,
        created_at: record.created_at,
      })
      .run();
    return record;
  }

  getRun(id: string): ExperimentRunRecord | null {
    const row = this.db.select().from(experimentRuns).where(eq(experimentRuns.id, id)).get();
    return row ? this.mapRun(row) : null;
  }

  listRuns(filter?: {
    experimentId?: string;
    taskId?: string;
    genomeId?: string;
    status?: RunStatus;
    limit?: number;
  }): ExperimentRunRecord[] {
    const conditions = [];
    if (filter?.experimentId) conditions.push(eq(experimentRuns.experiment_id, filter.experimentId));
    if (filter?.taskId) conditions.push(eq(experimentRuns.task_id, filter.taskId));
    if (filter?.genomeId) conditions.push(eq(experimentRuns.genome_id, filter.genomeId));
    if (filter?.status) conditions.push(eq(experimentRuns.status, filter.status));

    return this.db
      .select()
      .from(experimentRuns)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(experimentRuns.created_at))
      .limit(filter?.limit ?? 200)
      .all()
      .map((r) => this.mapRun(r));
  }

  updateRun(
    id: string,
    patch: Partial<
      Pick<
        ExperimentRunRecord,
        | 'status'
        | 'worktree_path'
        | 'branch_name'
        | 'snapshot'
        | 'usage'
        | 'platform_budget_used'
        | 'tool_calls_count'
        | 'error_message'
        | 'started_at'
        | 'ended_at'
      >
    >,
  ): void {
    const values: Record<string, unknown> = {};
    if (patch.status !== undefined) values.status = patch.status;
    if (patch.worktree_path !== undefined) values.worktree_path = patch.worktree_path;
    if (patch.branch_name !== undefined) values.branch_name = patch.branch_name;
    if (patch.snapshot !== undefined) {
      values.snapshot_json = patch.snapshot ? JSON.stringify(redactSecrets(patch.snapshot)) : null;
    }
    if (patch.usage !== undefined) values.usage_json = JSON.stringify(patch.usage);
    if (patch.platform_budget_used !== undefined) values.platform_budget_used = patch.platform_budget_used;
    if (patch.tool_calls_count !== undefined) values.tool_calls_count = patch.tool_calls_count;
    if (patch.error_message !== undefined) {
      values.error_message = patch.error_message ? redactSecrets(patch.error_message) : null;
    }
    if (patch.started_at !== undefined) values.started_at = patch.started_at;
    if (patch.ended_at !== undefined) values.ended_at = patch.ended_at;

    if (Object.keys(values).length > 0) {
      this.db.update(experimentRuns).set(values).where(eq(experimentRuns.id, id)).run();
    }
  }

  /**
   * Spec 12.3: On service restart, active runs that cannot be resumed
   * must be marked INTERRUPTED rather than pretending success.
   */
  markUnfinishedRunsInterrupted(endedAt: string): string[] {
    const activeStatuses: RunStatus[] = ['QUEUED', 'STARTING', 'RUNNING', 'EVALUATING', 'CANCELLING'];
    const rows = this.db
      .select({ id: experimentRuns.id })
      .from(experimentRuns)
      .where(inArray(experimentRuns.status, activeStatuses))
      .all();

    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    this.db
      .update(experimentRuns)
      .set({
        status: 'INTERRUPTED',
        error_message: 'Service restarted while run was in progress',
        ended_at: endedAt,
      })
      .where(inArray(experimentRuns.id, ids))
      .run();
    return ids;
  }

  private mapRun(row: typeof experimentRuns.$inferSelect): ExperimentRunRecord {
    return {
      id: row.id,
      experiment_id: row.experiment_id,
      task_id: row.task_id,
      genome_id: row.genome_id,
      generation_id: row.generation_id,
      replicate: row.replicate,
      status: row.status as RunStatus,
      worktree_path: row.worktree_path,
      branch_name: row.branch_name,
      snapshot: row.snapshot_json ? JSON.parse(row.snapshot_json) : null,
      usage: JSON.parse(row.usage_json),
      platform_budget_used: row.platform_budget_used,
      tool_calls_count: row.tool_calls_count,
      error_message: row.error_message,
      started_at: row.started_at,
      ended_at: row.ended_at,
      created_at: row.created_at,
    };
  }

  // ---- Agent Instances & Sessions ----
  createAgentInstance(record: AgentInstanceRecord): AgentInstanceRecord {
    this.db.insert(agentInstances).values(record).run();
    return record;
  }

  updateAgentInstanceStatus(id: string, status: string): void {
    this.db.update(agentInstances).set({ status }).where(eq(agentInstances.id, id)).run();
  }

  listAgentInstances(runId: string): AgentInstanceRecord[] {
    return this.db.select().from(agentInstances).where(eq(agentInstances.run_id, runId)).all();
  }

  createAgentSession(record: AgentSessionRecord): AgentSessionRecord {
    this.db.insert(agentSessions).values(record).run();
    return record;
  }

  endAgentSession(id: string, endedAt: string): void {
    this.db.update(agentSessions).set({ ended_at: endedAt }).where(eq(agentSessions.id, id)).run();
  }

  // ---- Traces ----
  appendTrace(event: TraceEventEnvelope): TraceEventEnvelope {
    const safePayload = redactSecrets(event.payload);
    this.db
      .insert(traces)
      .values({
        id: event.event_id,
        run_id: event.run_id,
        experiment_id: event.experiment_id ?? null,
        sequence: event.sequence,
        event_type: event.type,
        source_json: JSON.stringify(event.source),
        timestamp: event.timestamp,
        payload_json: JSON.stringify(safePayload),
      })
      .run();
    return { ...event, payload: safePayload };
  }

  getLastTraceSequence(runId: string): number {
    const row = this.db
      .select({ sequence: traces.sequence })
      .from(traces)
      .where(eq(traces.run_id, runId))
      .orderBy(desc(traces.sequence))
      .limit(1)
      .get();
    return row?.sequence ?? 0;
  }

  listTraces(runId: string, opts?: { afterSequence?: number; limit?: number }): TraceEventEnvelope[] {
    const conditions = [eq(traces.run_id, runId)];
    if (opts?.afterSequence !== undefined) {
      conditions.push(gt(traces.sequence, opts.afterSequence));
    }
    return this.db
      .select()
      .from(traces)
      .where(and(...conditions))
      .orderBy(asc(traces.sequence))
      .limit(opts?.limit ?? 500)
      .all()
      .map((r) => ({
        event_id: r.id,
        run_id: r.run_id,
        experiment_id: r.experiment_id ?? undefined,
        sequence: r.sequence,
        type: r.event_type as TraceEventEnvelope['type'],
        timestamp: r.timestamp,
        source: JSON.parse(r.source_json),
        payload: JSON.parse(r.payload_json),
      }));
  }

  // ---- Evaluations ----
  createEvaluation(record: EvaluationRecord): EvaluationRecord {
    this.db
      .insert(evaluations)
      .values({
        id: record.id,
        run_id: record.run_id,
        evaluator_version: record.evaluator_version,
        metrics_json: JSON.stringify(record.metrics),
        verdict: record.verdict,
        checks_json: JSON.stringify(redactSecrets(record.checks)),
        judge_json: record.judge ? JSON.stringify(redactSecrets(record.judge)) : null,
        report_json: JSON.stringify(redactSecrets(record.report_json)),
        created_at: record.created_at,
      })
      .run();
    return record;
  }

  getEvaluationByRun(runId: string): EvaluationRecord | null {
    const row = this.db
      .select()
      .from(evaluations)
      .where(eq(evaluations.run_id, runId))
      .orderBy(desc(evaluations.created_at))
      .limit(1)
      .get();
    if (!row) return null;
    return {
      id: row.id,
      run_id: row.run_id,
      evaluator_version: row.evaluator_version,
      metrics: JSON.parse(row.metrics_json),
      verdict: row.verdict as EvaluationRecord['verdict'],
      checks: JSON.parse(row.checks_json),
      judge: row.judge_json ? JSON.parse(row.judge_json) : null,
      report_json: JSON.parse(row.report_json),
      created_at: row.created_at,
    };
  }

  // ---- Artifacts ----
  createArtifact(record: ArtifactRecord): ArtifactRecord {
    this.db
      .insert(artifacts)
      .values({
        id: record.id,
        run_id: record.run_id,
        kind: record.kind,
        path: record.path,
        checksum: record.checksum,
        metadata_json: JSON.stringify(redactSecrets(record.metadata_json)),
        created_at: record.created_at,
      })
      .run();
    return record;
  }

  listArtifacts(runId: string): ArtifactRecord[] {
    return this.db
      .select()
      .from(artifacts)
      .where(eq(artifacts.run_id, runId))
      .orderBy(asc(artifacts.created_at))
      .all()
      .map((r) => ({
        id: r.id,
        run_id: r.run_id,
        kind: r.kind as ArtifactRecord['kind'],
        path: r.path,
        checksum: r.checksum,
        metadata_json: JSON.parse(r.metadata_json),
        created_at: r.created_at,
      }));
  }

  // ---- Generations ----
  createGeneration(record: GenerationRecord): GenerationRecord {
    this.db
      .insert(generations)
      .values({
        id: record.id,
        experiment_id: record.experiment_id,
        index_num: record.index,
        parent_generation_id: record.parent_generation_id,
        population_json: JSON.stringify(record.population),
        status: record.status,
        created_at: record.created_at,
      })
      .run();
    return record;
  }

  listGenerations(experimentId: string): GenerationRecord[] {
    return this.db
      .select()
      .from(generations)
      .where(eq(generations.experiment_id, experimentId))
      .orderBy(asc(generations.index_num))
      .all()
      .map((r) => ({
        id: r.id,
        experiment_id: r.experiment_id,
        index: r.index_num,
        parent_generation_id: r.parent_generation_id,
        population: JSON.parse(r.population_json),
        status: r.status as GenerationRecord['status'],
        created_at: r.created_at,
      }));
  }

  // ---- Promotions ----
  createPromotion(record: PromotionRecord): PromotionRecord {
    this.db
      .insert(promotions)
      .values({
        id: record.id,
        genome_id: record.genome_id,
        experiment_id: record.experiment_id,
        baseline_genome_id: record.baseline_genome_id,
        gate_result_json: JSON.stringify(record.gate_result),
        approved_by: record.approved_by,
        status: record.status,
        notes: record.notes,
        created_at: record.created_at,
        decided_at: record.decided_at,
      })
      .run();
    return record;
  }

  getPromotion(id: string): PromotionRecord | null {
    const row = this.db.select().from(promotions).where(eq(promotions.id, id)).get();
    if (!row) return null;
    return this.mapPromotion(row);
  }

  listPromotions(limit = 100): PromotionRecord[] {
    return this.db
      .select()
      .from(promotions)
      .orderBy(desc(promotions.created_at))
      .limit(limit)
      .all()
      .map((r) => this.mapPromotion(r));
  }

  updatePromotionDecision(
    id: string,
    status: PromotionRecord['status'],
    approvedBy: string,
    notes: string | null,
    decidedAt: string,
  ): void {
    this.db
      .update(promotions)
      .set({ status, approved_by: approvedBy, notes, decided_at: decidedAt })
      .where(eq(promotions.id, id))
      .run();
  }

  private mapPromotion(row: typeof promotions.$inferSelect): PromotionRecord {
    return {
      id: row.id,
      genome_id: row.genome_id,
      experiment_id: row.experiment_id,
      baseline_genome_id: row.baseline_genome_id,
      gate_result: JSON.parse(row.gate_result_json),
      approved_by: row.approved_by,
      status: row.status as PromotionRecord['status'],
      notes: row.notes,
      created_at: row.created_at,
      decided_at: row.decided_at,
    };
  }

  // ---- Agent Messages ----
  createAgentMessage(record: AgentMessageRecord): AgentMessageRecord {
    this.db
      .insert(agentMessages)
      .values({
        ...record,
        summary: redactSecrets(record.summary),
      })
      .run();
    return record;
  }

  listAgentMessages(runId: string): AgentMessageRecord[] {
    return this.db
      .select()
      .from(agentMessages)
      .where(eq(agentMessages.run_id, runId))
      .orderBy(asc(agentMessages.timestamp))
      .all()
      .map((r) => ({
        ...r,
        message_type: r.message_type as AgentMessageRecord['message_type'],
      }));
  }

  // ---- Memory Entries ----
  createMemoryEntry(record: MemoryEntryRecord): MemoryEntryRecord {
    this.db
      .insert(memoryEntries)
      .values({
        id: record.id,
        scope: record.scope,
        scope_id: record.scope_id,
        source_run_id: record.source_run_id,
        evidence: redactSecrets(record.evidence),
        tags_json: JSON.stringify(record.tags),
        confidence: record.confidence,
        genome_version: record.genome_version,
        summary: redactSecrets(record.summary),
        created_at: record.created_at,
      })
      .run();
    return record;
  }

  listMemoryEntries(scope: 'run' | 'experiment', scopeId: string): MemoryEntryRecord[] {
    return this.db
      .select()
      .from(memoryEntries)
      .where(and(eq(memoryEntries.scope, scope), eq(memoryEntries.scope_id, scopeId)))
      .orderBy(desc(memoryEntries.created_at))
      .all()
      .map((r) => ({
        id: r.id,
        scope: r.scope as 'run' | 'experiment',
        scope_id: r.scope_id,
        source_run_id: r.source_run_id,
        evidence: r.evidence,
        tags: JSON.parse(r.tags_json),
        confidence: r.confidence,
        genome_version: r.genome_version,
        summary: r.summary,
        created_at: r.created_at,
      }));
  }

  deleteMemoryEntries(scope: 'run' | 'experiment', scopeId: string): void {
    this.db
      .delete(memoryEntries)
      .where(and(eq(memoryEntries.scope, scope), eq(memoryEntries.scope_id, scopeId)))
      .run();
  }
}
