import path from 'node:path';

export interface OrcaConfig {
  rootDir: string;
  dataDir: string;
  dbPath: string;
  artifactsDir: string;
  worktreesDir: string;
  apiHost: string;
  apiPort: number;
  execution: {
    maxConcurrentRuns: number;
    maxAgentsPerRun: number;
    maxQueueSize: number;
    defaultTimeoutSeconds: number;
    maxRetries: number;
    stopAfterRepeatedIdenticalFailure: number;
    autoCleanupWorktrees?: boolean;
  };
  evaluation: {
    deterministicChecksRequired: boolean;
    llmJudgeIsSoleGate: boolean;
    blindJudge: boolean;
    independentReplicates: number;
  };
  evolution: {
    initialPopulation: number;
    eliteCount: number;
    mutationRate: number;
    crossoverRate: number;
    preserveDiversity: boolean;
    promotionRequiresHumanApproval: boolean;
  };
  budget: {
    warningThreshold: number;
    stopNoncriticalThreshold: number;
    hardStopThreshold: number;
  };
  runtime: {
    codexBinary: string;
    claudeBinary?: string;
    preferMockAdapter: boolean;
  };
}

export function loadConfig(overrides?: Partial<OrcaConfig>): OrcaConfig {
  const rootDir = overrides?.rootDir ?? process.env.ORCA_ROOT_DIR ?? process.cwd();
  const dataDir = overrides?.dataDir ?? process.env.ORCA_DATA_DIR ?? path.join(rootDir, 'data');
  const dbPath = overrides?.dbPath ?? process.env.ORCA_DB_PATH ?? path.join(dataDir, 'orca-genesis.db');
  const artifactsDir = overrides?.artifactsDir ?? process.env.ORCA_ARTIFACTS_DIR ?? path.join(rootDir, 'artifacts');
  const worktreesDir = overrides?.worktreesDir ?? process.env.ORCA_WORKTREES_DIR ?? path.join(rootDir, 'worktrees');

  return {
    rootDir,
    dataDir,
    dbPath,
    artifactsDir,
    worktreesDir,
    apiHost: overrides?.apiHost ?? process.env.ORCA_API_HOST ?? '127.0.0.1',
    apiPort: overrides?.apiPort ?? Number(process.env.ORCA_API_PORT ?? 4310),
    execution: {
      maxConcurrentRuns: Number(process.env.ORCA_MAX_CONCURRENT_RUNS ?? 2),
      maxAgentsPerRun: Number(process.env.ORCA_MAX_AGENTS_PER_RUN ?? 3),
      maxQueueSize: Number(process.env.ORCA_MAX_QUEUE_SIZE ?? 50),
      defaultTimeoutSeconds: Number(process.env.ORCA_DEFAULT_TIMEOUT_SECONDS ?? 1800),
      maxRetries: Number(process.env.ORCA_MAX_RETRIES ?? 1),
      stopAfterRepeatedIdenticalFailure: 2,
      autoCleanupWorktrees: process.env.ORCA_AUTO_CLEANUP_WORKTREES === 'true',
      ...overrides?.execution,
    },
    evaluation: {
      deterministicChecksRequired: true,
      llmJudgeIsSoleGate: false,
      blindJudge: true,
      independentReplicates: 2,
      ...overrides?.evaluation,
    },
    evolution: {
      initialPopulation: 8,
      eliteCount: 2,
      mutationRate: 0.5,
      crossoverRate: 0.2,
      preserveDiversity: true,
      promotionRequiresHumanApproval: true,
      ...overrides?.evolution,
    },
    budget: {
      warningThreshold: 0.8,
      stopNoncriticalThreshold: 0.95,
      hardStopThreshold: 1.0,
      ...overrides?.budget,
    },
    runtime: {
      codexBinary: process.env.ORCA_CODEX_BIN ?? 'codex',
      claudeBinary: process.env.ORCA_CLAUDE_BIN ?? 'claude',
      preferMockAdapter: process.env.ORCA_USE_MOCK_ADAPTER === 'true',
      ...overrides?.runtime,
    },
  };
}
