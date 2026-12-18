export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'INVALID_STATE_TRANSITION'
  | 'BUDGET_EXCEEDED'
  | 'QUEUE_FULL'
  | 'SANDBOX_VIOLATION'
  | 'SECURITY_VIOLATION'
  | 'ADAPTER_ERROR'
  | 'ADAPTER_UNAVAILABLE'
  | 'EVALUATION_ERROR'
  | 'PROMOTION_GATE_FAILED'
  | 'INTERNAL_ERROR';

export class OrcaError extends Error {
  public readonly code: ErrorCode;
  public readonly statusCode: number;
  public readonly details?: unknown;

  constructor(code: ErrorCode, message: string, statusCode = 400, details?: unknown) {
    super(message);
    this.name = 'OrcaError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export interface ApiErrorBody {
  code: ErrorCode;
  message: string;
  details?: unknown;
  request_id: string;
}
