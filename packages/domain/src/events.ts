/**
 * Unified Trace & WebSocket Event Envelope (Spec Section 9.1)
 */
export const EVENT_TYPES = [
  'run.queued',
  'run.started',
  'run.completed',
  'run.failed',
  'run.cancelled',
  'run.interrupted',
  'agent.started',
  'agent.message',
  'agent.tool_call.started',
  'agent.tool_call.completed',
  'agent.completed',
  'agent.failed',
  'agent.review_loop',
  'memory.retrieved',
  'sandbox.created',
  'sandbox.holdout_isolated',
  'sandbox.holdout_restored',
  'sandbox.command',
  'sandbox.cleaned',
  'evaluation.started',
  'evaluation.check.completed',
  'evaluation.completed',
  'budget.warning',
  'budget.stop_noncritical',
  'budget.exceeded',
  'evolution.generation.created',
  'promotion.requested',
  'promotion.approved',
  'promotion.rejected',
] as const;

export type TraceEventType = (typeof EVENT_TYPES)[number];

export interface TraceEventSource {
  adapter?: string;
  agent_instance_id?: string;
  module?: string;
}

export interface TraceEventEnvelope {
  event_id: string;
  run_id: string;
  experiment_id?: string;
  sequence: number;
  type: TraceEventType;
  timestamp: string;
  source: TraceEventSource;
  payload: Record<string, unknown>;
}
