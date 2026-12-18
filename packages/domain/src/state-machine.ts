/**
 * Task / Run Lifecycle State Machine (Spec Section 8.1 & 12.3)
 */
export const RUN_STATUSES = [
  'DRAFT',
  'READY',
  'QUEUED',
  'STARTING',
  'RUNNING',
  'EVALUATING',
  'SUCCEEDED',
  'REJECTED',
  'FAILED',
  'CANCELLING',
  'CANCELLED',
  'RETRY_READY',
  'INTERRUPTED',
  'ARCHIVED',
] as const;

export type RunStatus = (typeof RUN_STATUSES)[number];

export const ALLOWED_RUN_TRANSITIONS: Record<RunStatus, readonly RunStatus[]> = {
  DRAFT: ['READY', 'CANCELLED'],
  READY: ['QUEUED', 'CANCELLED'],
  QUEUED: ['STARTING', 'CANCELLED'],
  STARTING: ['RUNNING', 'FAILED', 'CANCELLED', 'INTERRUPTED'],
  RUNNING: ['EVALUATING', 'FAILED', 'CANCELLING', 'INTERRUPTED'],
  EVALUATING: ['SUCCEEDED', 'REJECTED', 'FAILED', 'INTERRUPTED'],
  SUCCEEDED: ['ARCHIVED'],
  REJECTED: ['ARCHIVED', 'RETRY_READY'],
  FAILED: ['RETRY_READY', 'ARCHIVED'],
  CANCELLING: ['CANCELLED', 'FAILED'],
  CANCELLED: ['ARCHIVED'],
  RETRY_READY: ['QUEUED', 'CANCELLED', 'ARCHIVED'],
  INTERRUPTED: ['RETRY_READY', 'ARCHIVED'],
  ARCHIVED: [],
};

export function canTransitionRunStatus(from: RunStatus, to: RunStatus): boolean {
  return ALLOWED_RUN_TRANSITIONS[from].includes(to);
}

export function assertRunTransition(from: RunStatus, to: RunStatus): void {
  if (!canTransitionRunStatus(from, to)) {
    throw new Error(`Invalid run state transition: ${from} -> ${to}`);
  }
}

export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = [
  'SUCCEEDED',
  'REJECTED',
  'FAILED',
  'CANCELLED',
  'INTERRUPTED',
  'ARCHIVED',
];

export const ACTIVE_RUN_STATUSES: readonly RunStatus[] = [
  'QUEUED',
  'STARTING',
  'RUNNING',
  'EVALUATING',
  'CANCELLING',
];

export function isTerminalRunStatus(status: RunStatus): boolean {
  return TERMINAL_RUN_STATUSES.includes(status);
}

export function isActiveRunStatus(status: RunStatus): boolean {
  return ACTIVE_RUN_STATUSES.includes(status);
}

export type GenomeStatus = 'draft' | 'active' | 'candidate' | 'promoted' | 'archived';
export type ExperimentStatus = 'draft' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
export type GenerationStatus = 'pending' | 'evaluating' | 'completed';
export type PromotionStatus = 'pending_approval' | 'approved' | 'rejected';
export type TopologyType =
  | 'single'
  | 'parallel_independent'
  | 'planner_executor'
  | 'coder_reviewer'
  | 'supervisor';
