import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import { openDatabase, OrcaRepository, type DatabaseHandle } from '@orca-genesis/database';
import {
  OrcaError,
  type AgentGenomeRecord,
  type ExperimentRecord,
  type TaskRecord,
} from '@orca-genesis/domain';
import { EvaluationEngine, EVALUATOR_VERSION } from '@orca-genesis/evaluation';
import { ExperimentEvolutionService } from '@orca-genesis/evolution';
import {
  computeGenomeHash,
  crossoverGenomes,
  diffGenomes,
  listGenomeTemplates,
  mutateGenome,
  validateGenomeConfig,
  type MutationOperator,
} from '@orca-genesis/genome';
import { TraceService } from '@orca-genesis/observability';
import {
  ensureBenchmarkFixtureSuite,
  harvestCommitFromRepo,
  RunOrchestrator,
  validateTaskCreation,
  type CreateTaskInput,
} from '@orca-genesis/orchestration';
import { AdapterRegistry } from '@orca-genesis/runtime';
import { WorktreeSandboxManager } from '@orca-genesis/sandbox';
import { generateId, loadConfig, nowIso, type OrcaConfig } from '@orca-genesis/shared';

export interface OrcaAppContext {
  app: FastifyInstance;
  config: OrcaConfig;
  dbHandle: DatabaseHandle;
  repo: OrcaRepository;
  sandbox: WorktreeSandboxManager;
  adapters: AdapterRegistry;
  trace: TraceService;
  evaluator: EvaluationEngine;
  orchestrator: RunOrchestrator;
  evolution: ExperimentEvolutionService;
  seedDefaultGenomes: () => AgentGenomeRecord[];
  close: () => Promise<void>;
}

export async function createOrcaServer(overrides?: Partial<OrcaConfig>): Promise<OrcaAppContext> {
  const config = loadConfig(overrides);
  const dbHandle = openDatabase(config.dbPath);
  const repo = new OrcaRepository(dbHandle.db);
  const sandbox = new WorktreeSandboxManager(config.worktreesDir);
  const adapters = new AdapterRegistry(
    config.runtime.preferMockAdapter,
    config.runtime.codexBinary,
    config.runtime.claudeBinary ?? 'claude',
  );
  const trace = new TraceService(repo, config.artifactsDir);
  const evaluator = new EvaluationEngine();
  const orchestrator = new RunOrchestrator(repo, sandbox, adapters, trace, evaluator, config);
  const evolution = new ExperimentEvolutionService(repo, orchestrator);

  // Spec 12.3: Startup recovery for unfinished runs
  orchestrator.recoverInterruptedRuns();

  const seedDefaultGenomes = (): AgentGenomeRecord[] => {
    const existing = repo.listGenomes({ limit: 1 });
    if (existing.length > 0) return repo.listGenomes({ limit: 20 });

    const created: AgentGenomeRecord[] = [];
    for (const tpl of listGenomeTemplates()) {
      const validated = validateGenomeConfig(tpl.config);
      const hash = computeGenomeHash(validated);
      const rec: AgentGenomeRecord = {
        id: generateId('genm'),
        name: validated.identity.name,
        version: 1,
        parent_ids: [],
        schema_version: validated.schema_version,
        config: validated,
        hash,
        status: 'active',
        mutation_meta: null,
        created_at: nowIso(),
      };
      repo.createGenome(rec);
      created.push(rec);
    }
    return created;
  };

  const app = Fastify({
    logger: false,
    genReqId: () => generateId('req'),
  });

  await app.register(cors, { origin: true });
  await app.register(websocket);

  // Unified Error Handler (Spec Section 9)
  app.setErrorHandler((err, request, reply) => {
    if (err instanceof OrcaError) {
      return reply.status(err.statusCode).send({
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
        request_id: request.id,
      });
    }
    const message = err instanceof Error ? err.message : 'Internal server error';
    return reply.status(500).send({
      code: 'INTERNAL_ERROR',
      message,
      request_id: request.id,
    });
  });

  // ---- Health & System ----
  app.get('/api/health', async () => {
    const capabilities = await adapters.listCapabilities();
    return {
      status: 'ok',
      version: '0.2.0',
      timestamp: nowIso(),
      queue: orchestrator.getQueueStatus(),
      providers: capabilities,
    };
  });

  app.get('/api/v1/providers/capabilities', async () => {
    return { providers: await adapters.listCapabilities() };
  });

  app.get('/api/v1/settings', async () => {
    return {
      execution: {
        ...config.execution,
        maxConcurrentRuns: orchestrator.getQueueStatus().maxConcurrentRuns,
      },
      evaluation: config.evaluation,
      evolution: config.evolution,
      budget: config.budget,
      paths: {
        dbPath: config.dbPath,
        artifactsDir: config.artifactsDir,
        worktreesDir: config.worktreesDir,
      },
    };
  });

  app.patch('/api/v1/settings', async (request) => {
    const body = (request.body ?? {}) as {
      maxConcurrentRuns?: number;
      autoCleanupWorktrees?: boolean;
    };
    if (typeof body.maxConcurrentRuns === 'number') {
      orchestrator.setMaxConcurrentRuns(body.maxConcurrentRuns);
    }
    if (typeof body.autoCleanupWorktrees === 'boolean') {
      config.execution.autoCleanupWorktrees = body.autoCleanupWorktrees;
    }
    return {
      queue: orchestrator.getQueueStatus(),
      execution: config.execution,
    };
  });

  app.post('/api/v1/sandbox/prune', async () => {
    const activeIds = new Set(orchestrator.getQueueStatus().activeRunIds);
    const keepPaths = new Set<string>();
    for (const runId of activeIds) {
      const r = repo.getRun(runId);
      if (r?.worktree_path) keepPaths.add(r.worktree_path);
    }
    const removed = sandbox.pruneAllWorktrees(keepPaths);
    return { pruned_count: removed.length, paths: removed };
  });

  // ---- Genomes (M01 / M10) ----
  app.get('/api/v1/genomes/templates', async () => {
    return { templates: listGenomeTemplates() };
  });

  app.get('/api/v1/genomes', async (request) => {
    const q = request.query as { status?: string; name?: string; limit?: string };
    const items = repo.listGenomes({
      status: q.status,
      name: q.name,
      limit: q.limit ? Number(q.limit) : 100,
    });
    return { items, total: items.length };
  });

  app.post('/api/v1/genomes', async (request, reply) => {
    const body = (request.body ?? {}) as {
      config?: unknown;
      status?: AgentGenomeRecord['status'];
      parent_ids?: string[];
    };
    const validated = validateGenomeConfig(body.config ?? body);
    const hash = computeGenomeHash(validated);
    const nextVersion = repo.getLatestGenomeVersion(validated.identity.name) + 1;

    const record: AgentGenomeRecord = {
      id: generateId('genm'),
      name: validated.identity.name,
      version: nextVersion,
      parent_ids: body.parent_ids ?? [],
      schema_version: validated.schema_version,
      config: validated,
      hash,
      status: body.status ?? 'active',
      mutation_meta: null,
      created_at: nowIso(),
    };

    repo.createGenome(record);
    return reply.status(201).send(record);
  });

  app.get('/api/v1/genomes/:id', async (request) => {
    const { id } = request.params as { id: string };
    const genome = repo.getGenome(id);
    if (!genome) throw new OrcaError('NOT_FOUND', `Genome ${id} not found`, 404);
    return genome;
  });

  app.get('/api/v1/genomes/:id/diff/:otherId', async (request) => {
    const { id, otherId } = request.params as { id: string; otherId: string };
    const a = repo.getGenome(id);
    const b = repo.getGenome(otherId);
    if (!a || !b) throw new OrcaError('NOT_FOUND', 'One or both genomes not found', 404);
    return { from: a.id, to: b.id, diffs: diffGenomes(a.config, b.config) };
  });

  app.post('/api/v1/genomes/:id/clone', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parent = repo.getGenome(id);
    if (!parent) throw new OrcaError('NOT_FOUND', `Genome ${id} not found`, 404);

    const body = (request.body ?? {}) as { name?: string; overrides?: Partial<AgentGenomeRecord['config']> };
    const clonedConfig = structuredClone(parent.config);
    if (body.name) clonedConfig.identity.name = body.name;
    if (body.overrides) {
      Object.assign(clonedConfig, body.overrides);
    }

    const validated = validateGenomeConfig(clonedConfig);
    const hash = computeGenomeHash(validated);
    const nextVersion = repo.getLatestGenomeVersion(validated.identity.name) + 1;

    const child: AgentGenomeRecord = {
      id: generateId('genm'),
      name: validated.identity.name,
      version: nextVersion,
      parent_ids: [parent.id],
      schema_version: validated.schema_version,
      config: validated,
      hash,
      status: 'active',
      mutation_meta: {
        operator: 'clone',
        parent_ids: [parent.id],
        parameters: body.overrides ?? {},
        rationale: `Cloned from ${parent.name}@v${parent.version}`,
        result_hash: hash,
      },
      created_at: nowIso(),
    };
    repo.createGenome(child);
    return reply.status(201).send(child);
  });

  app.post('/api/v1/genomes/:id/mutate', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parent = repo.getGenome(id);
    if (!parent) throw new OrcaError('NOT_FOUND', `Genome ${id} not found`, 404);

    const body = (request.body ?? {}) as {
      operator?: MutationOperator;
      rationale?: string;
      parameters?: Record<string, unknown>;
    };
    const mutated = mutateGenome(parent, body);
    const nextVersion = repo.getLatestGenomeVersion(parent.name) + 1;

    const child: AgentGenomeRecord = {
      id: generateId('genm'),
      name: parent.name,
      version: nextVersion,
      parent_ids: [parent.id],
      schema_version: mutated.config.schema_version,
      config: mutated.config,
      hash: mutated.hash,
      status: 'candidate',
      mutation_meta: mutated.metadata,
      created_at: nowIso(),
    };
    repo.createGenome(child);
    return reply.status(201).send(child);
  });

  app.post('/api/v1/genomes/crossover', async (request, reply) => {
    const body = (request.body ?? {}) as { parent_a_id?: string; parent_b_id?: string };
    if (!body.parent_a_id || !body.parent_b_id) {
      throw new OrcaError('VALIDATION_ERROR', 'parent_a_id and parent_b_id are required', 400);
    }
    const a = repo.getGenome(body.parent_a_id);
    const b = repo.getGenome(body.parent_b_id);
    if (!a || !b) throw new OrcaError('NOT_FOUND', 'Parent genome not found', 404);

    const crossed = crossoverGenomes(a, b);
    const nextVersion = repo.getLatestGenomeVersion(crossed.config.identity.name) + 1;
    const child: AgentGenomeRecord = {
      id: generateId('genm'),
      name: crossed.config.identity.name,
      version: nextVersion,
      parent_ids: [a.id, b.id],
      schema_version: crossed.config.schema_version,
      config: crossed.config,
      hash: crossed.hash,
      status: 'candidate',
      mutation_meta: crossed.metadata,
      created_at: nowIso(),
    };
    repo.createGenome(child);
    return reply.status(201).send(child);
  });

  // ---- Tasks (M04) ----
  app.get('/api/v1/tasks', async (request) => {
    const q = request.query as { status?: string; limit?: string };
    const items = repo.listTasks({ status: q.status, limit: q.limit ? Number(q.limit) : 100 });
    return { items, total: items.length };
  });

  app.post('/api/v1/tasks', async (request, reply) => {
    const body = (request.body ?? {}) as CreateTaskInput;
    const check = validateTaskCreation(body);
    if (!check.valid) {
      throw new OrcaError(
        'VALIDATION_ERROR',
        `Task missing required fields: ${check.missingFields.join(', ')}`,
        400,
        { missing_fields: check.missingFields },
      );
    }

    const now = nowIso();
    const record: TaskRecord = {
      id: generateId('task'),
      title: body.title!.trim(),
      description: body.description!.trim(),
      category: body.category ?? 'bug_fix',
      input_json: body.input_json ?? {},
      acceptance: {
        test_command: body.acceptance?.test_command,
        lint_command: body.acceptance?.lint_command,
        typecheck_command: body.acceptance?.typecheck_command,
        build_command: body.acceptance?.build_command,
        hidden_test_command: body.acceptance?.hidden_test_command,
        setup_command: body.acceptance?.setup_command,
        holdout_paths: body.acceptance?.holdout_paths,
        immutable_paths: body.acceptance?.immutable_paths,
        required_checks: body.acceptance?.required_checks ?? ['unit_tests'],
        acceptance_notes: body.acceptance?.acceptance_notes,
      },
      repo_path: body.repo_path!,
      base_ref: body.base_ref ?? 'HEAD',
      budget: {
        timeout_seconds: body.budget?.timeout_seconds ?? config.execution.defaultTimeoutSeconds,
        max_agents: body.budget?.max_agents ?? config.execution.maxAgentsPerRun,
        max_iterations: body.budget?.max_iterations ?? 5,
        max_tool_calls: body.budget?.max_tool_calls ?? 80,
        platform_budget_units: body.budget?.platform_budget_units ?? 150,
      },
      status: 'READY',
      created_at: now,
      updated_at: now,
    };

    repo.createTask(record);
    return reply.status(201).send(record);
  });

  app.get('/api/v1/tasks/:id', async (request) => {
    const { id } = request.params as { id: string };
    const task = repo.getTask(id);
    if (!task) throw new OrcaError('NOT_FOUND', `Task ${id} not found`, 404);
    const runs = repo.listRuns({ taskId: id });
    return { ...task, runs };
  });

  app.post('/api/v1/tasks/:id/execute', async (request, reply) => {
    const { id } = request.params as { id: string };
    const task = repo.getTask(id);
    if (!task) throw new OrcaError('NOT_FOUND', `Task ${id} not found`, 404);

    const body = (request.body ?? {}) as { genome_id?: string; genome_ids?: string[] };
    const genomeIds = body.genome_ids ?? (body.genome_id ? [body.genome_id] : []);
    if (genomeIds.length === 0) {
      const defaults = repo.listGenomes({ limit: 1 });
      if (defaults[0]) genomeIds.push(defaults[0].id);
    }
    if (genomeIds.length === 0) {
      throw new OrcaError('VALIDATION_ERROR', 'No genome_id specified and no genomes exist', 400);
    }

    const runs = genomeIds.map((gid) => {
      const genome = repo.getGenome(gid);
      if (!genome) throw new OrcaError('NOT_FOUND', `Genome ${gid} not found`, 404);
      const { run } = orchestrator.enqueueRun({ task, genome });
      return run;
    });

    repo.updateTaskStatus(task.id, 'QUEUED', nowIso());
    return reply.status(202).send({ task_id: task.id, runs });
  });

  // ---- Runs & Traces (M05 / M08) ----
  app.get('/api/v1/runs', async (request) => {
    const q = request.query as { experiment_id?: string; task_id?: string; genome_id?: string; limit?: string };
    const items = repo.listRuns({
      experimentId: q.experiment_id,
      taskId: q.task_id,
      genomeId: q.genome_id,
      limit: q.limit ? Number(q.limit) : 100,
    });
    return { items, total: items.length };
  });

  app.get('/api/v1/runs/:id', async (request) => {
    const { id } = request.params as { id: string };
    const run = repo.getRun(id);
    if (!run) throw new OrcaError('NOT_FOUND', `Run ${id} not found`, 404);
    const evaluation = repo.getEvaluationByRun(id);
    const instances = repo.listAgentInstances(id);
    const messages = repo.listAgentMessages(id);
    const artifacts = repo.listArtifacts(id);
    return { ...run, evaluation, instances, messages, artifacts };
  });

  app.post('/api/v1/runs/:id/cancel', async (request) => {
    const { id } = request.params as { id: string };
    const updated = await orchestrator.cancelRun(id);
    return updated;
  });

  app.get('/api/v1/runs/:id/events', async (request) => {
    const { id } = request.params as { id: string };
    const q = request.query as { after_sequence?: string; limit?: string };
    const items = repo.listTraces(id, {
      afterSequence: q.after_sequence ? Number(q.after_sequence) : undefined,
      limit: q.limit ? Number(q.limit) : 500,
    });
    return { run_id: id, items, total: items.length };
  });

  app.get('/api/v1/runs/:id/artifacts', async (request) => {
    const { id } = request.params as { id: string };
    const items = repo.listArtifacts(id);
    return { run_id: id, items, total: items.length };
  });

  app.get('/api/v1/runs/:id/artifacts/:artifactId/content', async (request) => {
    const { id, artifactId } = request.params as { id: string; artifactId: string };
    const items = repo.listArtifacts(id);
    const art = items.find((a) => a.id === artifactId);
    if (!art) throw new OrcaError('NOT_FOUND', `Artifact ${artifactId} not found`, 404);
    const content = fs.existsSync(art.path) ? fs.readFileSync(art.path, 'utf8') : '';
    return { artifact: art, content };
  });

  app.get('/api/v1/runs/:id/patch', async (request, reply) => {
    const { id } = request.params as { id: string };
    const run = repo.getRun(id);
    if (!run) throw new OrcaError('NOT_FOUND', `Run ${id} not found`, 404);
    const diffArt = repo.listArtifacts(id).find((a) => a.kind === 'git_diff');
    if (!diffArt || !fs.existsSync(diffArt.path)) {
      throw new OrcaError('NOT_FOUND', `No git_diff artifact found for run ${id}`, 404);
    }
    const patch = fs.readFileSync(diffArt.path, 'utf8');
    reply.header('Content-Type', 'text/x-patch; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="${id}.patch"`);
    return reply.send(patch);
  });

  app.post('/api/v1/runs/:id/apply-patch', async (request) => {
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { target_branch?: string };
    const run = repo.getRun(id);
    if (!run) throw new OrcaError('NOT_FOUND', `Run ${id} not found`, 404);
    const task = repo.getTask(run.task_id);
    if (!task) throw new OrcaError('NOT_FOUND', `Task ${run.task_id} not found`, 404);

    const diffArt = repo.listArtifacts(id).find((a) => a.kind === 'git_diff');
    if (!diffArt || !fs.existsSync(diffArt.path)) {
      throw new OrcaError('NOT_FOUND', `No git_diff artifact found for run ${id}`, 404);
    }
    const patchContent = fs.readFileSync(diffArt.path, 'utf8');
    if (!patchContent.trim() || patchContent.startsWith('# No changes')) {
      throw new OrcaError('VALIDATION_ERROR', `Run ${id} has no code changes to apply`, 400);
    }

    const baseCommit =
      run.snapshot?.base_commit ?? (await sandbox.getBaseCommit(task.repo_path, task.base_ref));
    const targetBranch = body.target_branch?.trim() || `orca/winner-${id}`;
    const applied = await sandbox.applyPatchToBranch({
      repoPath: task.repo_path,
      baseCommit,
      targetBranch,
      patchContent,
    });
    return {
      run_id: id,
      repo_path: task.repo_path,
      branch_name: applied.branchName,
      commit_hash: applied.commitHash,
    };
  });

  // ---- Experiments & Evolution (M11 / M12) ----
  app.get('/api/v1/experiments', async () => {
    const items = repo.listExperiments();
    return { items, total: items.length };
  });

  app.post('/api/v1/experiments', async (request, reply) => {
    const body = (request.body ?? {}) as {
      name?: string;
      hypothesis?: string;
      dataset_id?: string;
      task_ids?: string[];
      validation_task_ids?: string[];
      genome_ids?: string[];
      replicates?: number;
      budget?: Partial<ExperimentRecord['budget']>;
    };

    if (!body.name || !body.hypothesis || !body.task_ids?.length || !body.genome_ids?.length) {
      throw new OrcaError(
        'VALIDATION_ERROR',
        'Experiment requires name, hypothesis, task_ids (non-empty), and genome_ids (non-empty)',
        400,
      );
    }

    const now = nowIso();
    const record: ExperimentRecord = {
      id: generateId('exp'),
      name: body.name,
      hypothesis: body.hypothesis,
      dataset_id: body.dataset_id ?? 'orca-benchmark-v0.2',
      task_ids: body.task_ids,
      validation_task_ids: body.validation_task_ids ?? [],
      genome_ids: body.genome_ids,
      replicates: Math.max(1, Math.min(5, body.replicates ?? 1)),
      evaluator_version: EVALUATOR_VERSION,
      budget: {
        timeout_seconds: body.budget?.timeout_seconds ?? config.execution.defaultTimeoutSeconds,
        max_agents: body.budget?.max_agents ?? config.execution.maxAgentsPerRun,
        max_iterations: body.budget?.max_iterations ?? 5,
        max_tool_calls: body.budget?.max_tool_calls ?? 80,
        platform_budget_units: body.budget?.platform_budget_units ?? 300,
      },
      status: 'draft',
      created_at: now,
      updated_at: now,
    };

    repo.createExperiment(record);
    return reply.status(201).send(record);
  });

  app.get('/api/v1/experiments/:id', async (request) => {
    const { id } = request.params as { id: string };
    return evolution.getExperimentSummary(id);
  });

  app.post('/api/v1/experiments/:id/start', async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { await?: boolean; genome_ids?: string[] };
    const res = await evolution.startExperiment(id, {
      awaitCompletion: Boolean(body.await),
      genomeIdsOverride: body.genome_ids,
    });
    return reply.status(202).send(res);
  });

  app.post('/api/v1/experiments/:id/evolve', async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as {
      elite_count?: number;
      operators?: MutationOperator[];
      include_crossover?: boolean;
    };
    const res = evolution.evolveExperiment(id, {
      eliteCount: body.elite_count,
      operators: body.operators,
      includeCrossover: body.include_crossover,
    });
    return reply.status(201).send(res);
  });

  app.post('/api/v1/experiments/:id/auto-evolve', async (request) => {
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as {
      generations?: number;
      elite_count?: number;
      operators?: MutationOperator[];
      include_crossover?: boolean;
    };
    return evolution.autoEvolveExperiment(id, {
      generations: body.generations,
      eliteCount: body.elite_count,
      operators: body.operators,
      includeCrossover: body.include_crossover,
    });
  });

  app.get('/api/v1/experiments/:id/export', async (request, reply) => {
    const { id } = request.params as { id: string };
    const q = request.query as { format?: 'json' | 'csv' | 'markdown' };
    const format = q.format ?? 'json';
    const content = evolution.exportExperimentReport(id, format);
    if (format === 'csv') {
      reply.header('Content-Type', 'text/csv; charset=utf-8');
    } else if (format === 'markdown') {
      reply.header('Content-Type', 'text/markdown; charset=utf-8');
    } else {
      reply.header('Content-Type', 'application/json; charset=utf-8');
    }
    return reply.send(content);
  });

  // ---- Promotions (Human-Governed Evolution) ----
  app.get('/api/v1/promotions', async () => {
    const items = repo.listPromotions();
    return { items, total: items.length };
  });

  app.post('/api/v1/promotions', async (request, reply) => {
    const body = (request.body ?? {}) as {
      genome_id?: string;
      experiment_id?: string;
      baseline_genome_id?: string;
      required_replicates?: number;
    };
    if (!body.genome_id || !body.experiment_id) {
      throw new OrcaError('VALIDATION_ERROR', 'genome_id and experiment_id are required', 400);
    }
    const promo = evolution.requestPromotion({
      genomeId: body.genome_id,
      experimentId: body.experiment_id,
      baselineGenomeId: body.baseline_genome_id,
      requiredReplicates: body.required_replicates,
    });
    return reply.status(201).send(promo);
  });

  app.post('/api/v1/promotions/:id/approve', async (request) => {
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { approved_by?: string; notes?: string };
    const approvedBy = body.approved_by?.trim() || 'local-operator';
    return evolution.approvePromotion(id, approvedBy, body.notes);
  });

  app.post('/api/v1/promotions/:id/reject', async (request) => {
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { decided_by?: string; notes?: string };
    const decidedBy = body.decided_by?.trim() || 'local-operator';
    return evolution.rejectPromotion(id, decidedBy, body.notes);
  });

  // ---- Benchmark Suite & Git Commit Harvester (v0.2) ----
  app.get('/api/v1/benchmarks/suite', async () => {
    const specs = ensureBenchmarkFixtureSuite(path.join(config.dataDir, 'fixtures'));
    return { dataset_id: 'orca-benchmark-v0.2', items: specs, total: specs.length };
  });

  app.post('/api/v1/benchmarks/seed-suite', async (_request, reply) => {
    const specs = ensureBenchmarkFixtureSuite(path.join(config.dataDir, 'fixtures'));
    const existingTitles = new Set(repo.listTasks({ limit: 500 }).map((t) => t.title));
    const created: TaskRecord[] = [];
    const now = nowIso();

    for (const s of specs) {
      if (existingTitles.has(s.title)) continue;
      const rec: TaskRecord = {
        id: generateId('task'),
        title: s.title,
        description: s.description,
        category: s.category,
        input_json: { benchmark_key: s.key },
        acceptance: s.acceptance,
        repo_path: s.repo_path,
        base_ref: 'HEAD',
        budget: {
          timeout_seconds: config.execution.defaultTimeoutSeconds,
          max_agents: config.execution.maxAgentsPerRun,
          max_iterations: 5,
          max_tool_calls: 80,
          platform_budget_units: 160,
        },
        status: 'READY',
        created_at: now,
        updated_at: now,
      };
      repo.createTask(rec);
      created.push(rec);
    }

    return reply.status(201).send({
      seeded_count: created.length,
      total_suite_tasks: specs.length,
      created,
    });
  });

  app.post('/api/v1/benchmarks/harvest-commit', async (request, reply) => {
    const body = (request.body ?? {}) as {
      repo_path?: string;
      commit_ref?: string;
      test_command?: string;
      category?: TaskRecord['category'];
    };
    if (!body.repo_path?.trim()) {
      throw new OrcaError('VALIDATION_ERROR', 'repo_path is required to harvest a commit', 400);
    }
    const harvested = harvestCommitFromRepo({
      repoPath: body.repo_path,
      commitRef: body.commit_ref,
      testCommand: body.test_command,
      category: body.category,
    });
    const now = nowIso();
    const rec: TaskRecord = {
      id: generateId('task'),
      title: harvested.title,
      description: harvested.description,
      category: harvested.category,
      input_json: harvested.metadata,
      acceptance: {
        test_command: harvested.test_command,
        required_checks: ['unit_tests'],
      },
      repo_path: harvested.repo_path,
      base_ref: harvested.base_ref,
      budget: {
        timeout_seconds: config.execution.defaultTimeoutSeconds,
        max_agents: config.execution.maxAgentsPerRun,
        max_iterations: 5,
        max_tool_calls: 80,
        platform_budget_units: 160,
      },
      status: 'READY',
      created_at: now,
      updated_at: now,
    };
    repo.createTask(rec);
    return reply.status(201).send({ task: rec, harvested });
  });

  // ---- WebSocket Real-time Events (Spec Section 9.1) ----
  app.get('/ws', { websocket: true }, (socket, request) => {
    const q = request.query as { channel?: string };
    const channel = q.channel ?? 'all';

    let unsub: () => void;
    if (channel.startsWith('run:')) {
      unsub = trace.subscribeRun(channel.slice(4), (evt) => {
        if (socket.readyState === 1) socket.send(JSON.stringify(evt));
      });
    } else if (channel.startsWith('experiment:')) {
      unsub = trace.subscribeExperiment(channel.slice(11), (evt) => {
        if (socket.readyState === 1) socket.send(JSON.stringify(evt));
      });
    } else {
      unsub = trace.subscribeAll((evt) => {
        if (socket.readyState === 1) socket.send(JSON.stringify(evt));
      });
    }

    socket.on('close', () => unsub());
  });

  return {
    app,
    config,
    dbHandle,
    repo,
    sandbox,
    adapters,
    trace,
    evaluator,
    orchestrator,
    evolution,
    seedDefaultGenomes,
    close: async () => {
      await app.close();
      dbHandle.close();
    },
  };
}
