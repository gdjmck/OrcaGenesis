import { sqliteTable, text, integer, real, index } from 'drizzle-orm/sqlite-core';

export const agentGenomes = sqliteTable(
  'agent_genomes',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    version: integer('version').notNull(),
    parent_ids_json: text('parent_ids_json').notNull(),
    schema_version: text('schema_version').notNull(),
    config_json: text('config_json').notNull(),
    hash: text('hash').notNull(),
    status: text('status').notNull(),
    mutation_meta_json: text('mutation_meta_json'),
    created_at: text('created_at').notNull(),
  },
  (table) => [
    index('idx_genomes_hash').on(table.hash),
    index('idx_genomes_name').on(table.name),
    index('idx_genomes_status').on(table.status),
  ],
);

export const tasks = sqliteTable(
  'tasks',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    description: text('description').notNull(),
    category: text('category').notNull(),
    input_json: text('input_json').notNull(),
    acceptance_json: text('acceptance_json').notNull(),
    repo_path: text('repo_path').notNull(),
    base_ref: text('base_ref').notNull(),
    budget_json: text('budget_json').notNull(),
    status: text('status').notNull(),
    created_at: text('created_at').notNull(),
    updated_at: text('updated_at').notNull(),
  },
  (table) => [index('idx_tasks_status').on(table.status)],
);

export const workflows = sqliteTable('workflows', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  topology: text('topology').notNull(),
  graph_json: text('graph_json').notNull(),
  version: integer('version').notNull(),
  created_at: text('created_at').notNull(),
});

export const experiments = sqliteTable(
  'experiments',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    hypothesis: text('hypothesis').notNull(),
    dataset_id: text('dataset_id').notNull(),
    task_ids_json: text('task_ids_json').notNull(),
    validation_task_ids_json: text('validation_task_ids_json').notNull().default('[]'),
    genome_ids_json: text('genome_ids_json').notNull(),
    replicates: integer('replicates').notNull(),
    evaluator_version: text('evaluator_version').notNull(),
    budget_json: text('budget_json').notNull(),
    status: text('status').notNull(),
    created_at: text('created_at').notNull(),
    updated_at: text('updated_at').notNull(),
  },
  (table) => [index('idx_experiments_status').on(table.status)],
);

export const generations = sqliteTable(
  'generations',
  {
    id: text('id').primaryKey(),
    experiment_id: text('experiment_id').notNull(),
    index_num: integer('index_num').notNull(),
    parent_generation_id: text('parent_generation_id'),
    population_json: text('population_json').notNull(),
    status: text('status').notNull(),
    created_at: text('created_at').notNull(),
  },
  (table) => [index('idx_generations_exp').on(table.experiment_id)],
);

export const experimentRuns = sqliteTable(
  'experiment_runs',
  {
    id: text('id').primaryKey(),
    experiment_id: text('experiment_id'),
    task_id: text('task_id').notNull(),
    genome_id: text('genome_id').notNull(),
    generation_id: text('generation_id'),
    replicate: integer('replicate').notNull(),
    status: text('status').notNull(),
    worktree_path: text('worktree_path'),
    branch_name: text('branch_name'),
    snapshot_json: text('snapshot_json'),
    usage_json: text('usage_json').notNull(),
    platform_budget_used: real('platform_budget_used').notNull().default(0),
    tool_calls_count: integer('tool_calls_count').notNull().default(0),
    error_message: text('error_message'),
    started_at: text('started_at'),
    ended_at: text('ended_at'),
    created_at: text('created_at').notNull(),
  },
  (table) => [
    index('idx_runs_exp').on(table.experiment_id),
    index('idx_runs_task').on(table.task_id),
    index('idx_runs_genome').on(table.genome_id),
    index('idx_runs_status').on(table.status),
  ],
);

export const agentInstances = sqliteTable(
  'agent_instances',
  {
    id: text('id').primaryKey(),
    genome_id: text('genome_id').notNull(),
    run_id: text('run_id').notNull(),
    role: text('role').notNull(),
    runtime_id: text('runtime_id').notNull(),
    status: text('status').notNull(),
    created_at: text('created_at').notNull(),
  },
  (table) => [index('idx_instances_run').on(table.run_id)],
);

export const agentSessions = sqliteTable(
  'agent_sessions',
  {
    id: text('id').primaryKey(),
    instance_id: text('instance_id').notNull(),
    provider: text('provider').notNull(),
    external_session_id: text('external_session_id'),
    started_at: text('started_at').notNull(),
    ended_at: text('ended_at'),
  },
  (table) => [index('idx_sessions_instance').on(table.instance_id)],
);

export const evaluations = sqliteTable(
  'evaluations',
  {
    id: text('id').primaryKey(),
    run_id: text('run_id').notNull(),
    evaluator_version: text('evaluator_version').notNull(),
    metrics_json: text('metrics_json').notNull(),
    verdict: text('verdict').notNull(),
    checks_json: text('checks_json').notNull(),
    judge_json: text('judge_json'),
    report_json: text('report_json').notNull(),
    created_at: text('created_at').notNull(),
  },
  (table) => [index('idx_evaluations_run').on(table.run_id)],
);

export const traces = sqliteTable(
  'traces',
  {
    id: text('id').primaryKey(),
    run_id: text('run_id').notNull(),
    experiment_id: text('experiment_id'),
    sequence: integer('sequence').notNull(),
    event_type: text('event_type').notNull(),
    source_json: text('source_json').notNull(),
    timestamp: text('timestamp').notNull(),
    payload_json: text('payload_json').notNull(),
  },
  (table) => [index('idx_traces_run_seq').on(table.run_id, table.sequence)],
);

export const artifacts = sqliteTable(
  'artifacts',
  {
    id: text('id').primaryKey(),
    run_id: text('run_id').notNull(),
    kind: text('kind').notNull(),
    path: text('path').notNull(),
    checksum: text('checksum').notNull(),
    metadata_json: text('metadata_json').notNull(),
    created_at: text('created_at').notNull(),
  },
  (table) => [index('idx_artifacts_run').on(table.run_id)],
);

export const promotions = sqliteTable(
  'promotions',
  {
    id: text('id').primaryKey(),
    genome_id: text('genome_id').notNull(),
    experiment_id: text('experiment_id'),
    baseline_genome_id: text('baseline_genome_id'),
    gate_result_json: text('gate_result_json').notNull(),
    approved_by: text('approved_by'),
    status: text('status').notNull(),
    notes: text('notes'),
    created_at: text('created_at').notNull(),
    decided_at: text('decided_at'),
  },
  (table) => [index('idx_promotions_genome').on(table.genome_id)],
);

export const agentMessages = sqliteTable(
  'agent_messages',
  {
    id: text('id').primaryKey(),
    run_id: text('run_id').notNull(),
    correlation_id: text('correlation_id').notNull(),
    sender: text('sender').notNull(),
    recipient: text('recipient').notNull(),
    message_type: text('message_type').notNull(),
    content_ref: text('content_ref').notNull(),
    summary: text('summary').notNull(),
    timestamp: text('timestamp').notNull(),
  },
  (table) => [index('idx_messages_run').on(table.run_id)],
);

export const memoryEntries = sqliteTable(
  'memory_entries',
  {
    id: text('id').primaryKey(),
    scope: text('scope').notNull(),
    scope_id: text('scope_id').notNull(),
    source_run_id: text('source_run_id').notNull(),
    evidence: text('evidence').notNull(),
    tags_json: text('tags_json').notNull(),
    confidence: real('confidence').notNull(),
    genome_version: integer('genome_version').notNull(),
    summary: text('summary').notNull(),
    created_at: text('created_at').notNull(),
  },
  (table) => [index('idx_memory_scope').on(table.scope, table.scope_id)],
);
