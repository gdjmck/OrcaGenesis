import type Database from 'better-sqlite3';

interface Migration {
  version: number;
  name: string;
  sql: string;
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: '0001_initial_alpha_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS _schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_genomes (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        version INTEGER NOT NULL,
        parent_ids_json TEXT NOT NULL,
        schema_version TEXT NOT NULL,
        config_json TEXT NOT NULL,
        hash TEXT NOT NULL,
        status TEXT NOT NULL,
        mutation_meta_json TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_genomes_hash ON agent_genomes(hash);
      CREATE INDEX IF NOT EXISTS idx_genomes_name ON agent_genomes(name);
      CREATE INDEX IF NOT EXISTS idx_genomes_status ON agent_genomes(status);

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        category TEXT NOT NULL,
        input_json TEXT NOT NULL,
        acceptance_json TEXT NOT NULL,
        repo_path TEXT NOT NULL,
        base_ref TEXT NOT NULL,
        budget_json TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);

      CREATE TABLE IF NOT EXISTS workflows (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        topology TEXT NOT NULL,
        graph_json TEXT NOT NULL,
        version INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS experiments (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        hypothesis TEXT NOT NULL,
        dataset_id TEXT NOT NULL,
        task_ids_json TEXT NOT NULL,
        genome_ids_json TEXT NOT NULL,
        replicates INTEGER NOT NULL,
        evaluator_version TEXT NOT NULL,
        budget_json TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_experiments_status ON experiments(status);

      CREATE TABLE IF NOT EXISTS generations (
        id TEXT PRIMARY KEY,
        experiment_id TEXT NOT NULL,
        index_num INTEGER NOT NULL,
        parent_generation_id TEXT,
        population_json TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_generations_exp ON generations(experiment_id);

      CREATE TABLE IF NOT EXISTS experiment_runs (
        id TEXT PRIMARY KEY,
        experiment_id TEXT,
        task_id TEXT NOT NULL,
        genome_id TEXT NOT NULL,
        generation_id TEXT,
        replicate INTEGER NOT NULL,
        status TEXT NOT NULL,
        worktree_path TEXT,
        branch_name TEXT,
        snapshot_json TEXT,
        usage_json TEXT NOT NULL,
        platform_budget_used REAL NOT NULL DEFAULT 0,
        tool_calls_count INTEGER NOT NULL DEFAULT 0,
        error_message TEXT,
        started_at TEXT,
        ended_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_runs_exp ON experiment_runs(experiment_id);
      CREATE INDEX IF NOT EXISTS idx_runs_task ON experiment_runs(task_id);
      CREATE INDEX IF NOT EXISTS idx_runs_genome ON experiment_runs(genome_id);
      CREATE INDEX IF NOT EXISTS idx_runs_status ON experiment_runs(status);

      CREATE TABLE IF NOT EXISTS agent_instances (
        id TEXT PRIMARY KEY,
        genome_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        role TEXT NOT NULL,
        runtime_id TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_instances_run ON agent_instances(run_id);

      CREATE TABLE IF NOT EXISTS agent_sessions (
        id TEXT PRIMARY KEY,
        instance_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        external_session_id TEXT,
        started_at TEXT NOT NULL,
        ended_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_instance ON agent_sessions(instance_id);

      CREATE TABLE IF NOT EXISTS evaluations (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        evaluator_version TEXT NOT NULL,
        metrics_json TEXT NOT NULL,
        verdict TEXT NOT NULL,
        checks_json TEXT NOT NULL,
        judge_json TEXT,
        report_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_evaluations_run ON evaluations(run_id);

      CREATE TABLE IF NOT EXISTS traces (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        experiment_id TEXT,
        sequence INTEGER NOT NULL,
        event_type TEXT NOT NULL,
        source_json TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_traces_run_seq ON traces(run_id, sequence);

      CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        path TEXT NOT NULL,
        checksum TEXT NOT NULL,
        metadata_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_artifacts_run ON artifacts(run_id);

      CREATE TABLE IF NOT EXISTS promotions (
        id TEXT PRIMARY KEY,
        genome_id TEXT NOT NULL,
        experiment_id TEXT,
        baseline_genome_id TEXT,
        gate_result_json TEXT NOT NULL,
        approved_by TEXT,
        status TEXT NOT NULL,
        notes TEXT,
        created_at TEXT NOT NULL,
        decided_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_promotions_genome ON promotions(genome_id);

      CREATE TABLE IF NOT EXISTS agent_messages (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        correlation_id TEXT NOT NULL,
        sender TEXT NOT NULL,
        recipient TEXT NOT NULL,
        message_type TEXT NOT NULL,
        content_ref TEXT NOT NULL,
        summary TEXT NOT NULL,
        timestamp TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_run ON agent_messages(run_id);

      CREATE TABLE IF NOT EXISTS memory_entries (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        source_run_id TEXT NOT NULL,
        evidence TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        confidence REAL NOT NULL,
        genome_version INTEGER NOT NULL,
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memory_scope ON memory_entries(scope, scope_id);
    `,
  },
  {
    version: 2,
    name: '0002_v02_experiment_validation_split',
    sql: `
      ALTER TABLE experiments ADD COLUMN validation_task_ids_json TEXT NOT NULL DEFAULT '[]';
    `,
  },
];

export function runMigrations(sqlite: Database.Database): { applied: string[] } {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS _schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = sqlite
    .prepare('SELECT version FROM _schema_migrations')
    .all() as Array<{ version: number }>;
  const appliedSet = new Set(appliedRows.map((r) => r.version));

  const newlyApplied: string[] = [];

  for (const migration of MIGRATIONS) {
    if (appliedSet.has(migration.version)) continue;

    const tx = sqlite.transaction(() => {
      sqlite.exec(migration.sql);
      sqlite
        .prepare('INSERT INTO _schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
        .run(migration.version, migration.name, new Date().toISOString());
    });
    tx();
    newlyApplied.push(migration.name);
  }

  return { applied: newlyApplied };
}
