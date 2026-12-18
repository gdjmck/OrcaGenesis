import type { AdapterCapabilities, GenomeConfig, ProviderUsageSnapshot } from '@orca-genesis/domain';

export interface StartSessionParams {
  runId: string;
  agentInstanceId: string;
  role: string;
  roleId?: string;
  iteration?: number;
  worktreePath: string;
  genome: GenomeConfig;
  taskTitle: string;
  taskDescription: string;
  acceptanceNotes?: string;
  testCommand?: string;
  upstreamContext?: string;
  memoryContext?: string;
  promptOverride?: string;
  modelIdOverride?: string;
  timeoutSeconds: number;
}

export interface RuntimeSessionHandle {
  sessionId: string;
  externalSessionId: string | null;
  provider: string;
  startedAt: string;
}

export type RuntimeEventKind =
  | 'agent.started'
  | 'agent.message'
  | 'agent.tool_call.started'
  | 'agent.tool_call.completed'
  | 'agent.completed'
  | 'agent.failed';

export interface RuntimeEvent {
  kind: RuntimeEventKind;
  timestamp: string;
  payload: Record<string, unknown>;
  rawRef?: string;
}

export interface SessionResult {
  status: 'completed' | 'failed' | 'cancelled' | 'timed_out';
  summary: string;
  toolCallsCount: number;
  usage: ProviderUsageSnapshot;
  reviewDecision?: 'approved' | 'changes_requested';
  errorMessage?: string;
}

export interface RuntimeSessionStatus {
  sessionId: string;
  state: 'starting' | 'running' | 'completed' | 'failed' | 'cancelled';
  toolCallsCount: number;
}

export interface RuntimeAdapter {
  readonly name: string;
  readonly version: string;

  getCapabilities(): Promise<AdapterCapabilities>;
  validateConfig(genome: GenomeConfig): Promise<{ valid: boolean; errors: string[] }>;
  startSession(params: StartSessionParams): Promise<RuntimeSessionHandle>;
  sendMessage(sessionId: string, message: string): Promise<void>;
  streamEvents(sessionId: string): AsyncIterable<RuntimeEvent>;
  waitForCompletion(sessionId: string): Promise<SessionResult>;
  cancel(sessionId: string, reason?: string): Promise<void>;
  getStatus(sessionId: string): Promise<RuntimeSessionStatus>;
  closeSession(sessionId: string): Promise<void>;
}
