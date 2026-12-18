import type {
  ExperimentStatus,
  GenerationStatus,
  GenomeStatus,
  PromotionStatus,
  RunStatus,
  TopologyType,
} from './state-machine.js';

export interface GenomeRoleSpec {
  id: string;
  role: 'planner' | 'coder' | 'reviewer' | 'executor' | 'supervisor';
  prompt_override?: string;
  model_id_override?: string;
  max_iterations?: number;
}

export interface GenomeEdgeSpec {
  from: string;
  to: string;
  kind: 'handoff' | 'review' | 'supervise';
}

export interface GenomeConfig {
  schema_version: '1.0';
  identity: {
    name: string;
    description: string;
    tags?: string[];
  };
  model: {
    provider: 'codex' | 'claude' | 'mock';
    model_id: string;
    reasoning_profile: 'low' | 'default' | 'high';
  };
  prompt: {
    system_template: string;
    system_instructions?: string;
    template_hash: string;
  };
  skills: string[];
  tools: {
    allowlist: string[];
    denylist: string[];
  };
  memory: {
    policy: 'none' | 'run-scoped' | 'experiment-scoped';
    read_scopes: Array<'run' | 'experiment'>;
    write_scopes: Array<'run' | 'experiment'>;
  };
  strategy: {
    planning: 'none' | 'implicit' | 'explicit';
    review: 'none' | 'optional' | 'required';
    max_iterations: number;
    retry_on_test_failure?: boolean;
  };
  topology: {
    type: TopologyType;
    roles: GenomeRoleSpec[];
    edges: GenomeEdgeSpec[];
  };
  evaluation: {
    required_checks: string[];
    judge_profile: string;
  };
  constraints: {
    timeout_seconds: number;
    max_agent_count: number;
    max_tool_calls: number;
    budget_limit: number | null;
  };
}

export interface MutationMetadata {
  operator: string;
  parent_ids: string[];
  parameters: Record<string, unknown>;
  rationale: string;
  result_hash: string;
  conflict_report?: string[];
  diagnosis?: string[];
  hypothesis?: string;
}

export interface AgentGenomeRecord {
  id: string;
  name: string;
  version: number;
  parent_ids: string[];
  schema_version: string;
  config: GenomeConfig;
  hash: string;
  status: GenomeStatus;
  mutation_meta: MutationMetadata | null;
  created_at: string;
}

export interface TaskBudget {
  timeout_seconds: number;
  max_agents: number;
  max_iterations: number;
  max_tool_calls: number;
  platform_budget_units: number | null;
}

export interface TaskAcceptance {
  test_command?: string;
  lint_command?: string;
  typecheck_command?: string;
  build_command?: string;
  hidden_test_command?: string;
  setup_command?: string;
  holdout_paths?: string[];
  immutable_paths?: string[];
  required_checks: string[];
  acceptance_notes?: string;
}

export interface TaskRecord {
  id: string;
  title: string;
  description: string;
  category: 'code_understanding' | 'bug_fix' | 'feature' | 'refactor' | 'debugging' | 'code_review';
  input_json: Record<string, unknown>;
  acceptance: TaskAcceptance;
  repo_path: string;
  base_ref: string;
  budget: TaskBudget;
  status: RunStatus;
  created_at: string;
  updated_at: string;
}

export interface ProviderUsageSnapshot {
  input_tokens: number | null;
  output_tokens: number | null;
  total_tokens: number | null;
  source: 'provider_reported' | 'unknown';
  subscription_note?: string | null;
}

export interface RunSnapshot {
  genome_id: string;
  genome_hash: string;
  genome_config: GenomeConfig;
  task_id: string;
  task_title: string;
  repo_path: string;
  base_ref: string;
  base_commit: string | null;
  evaluator_version: string;
  adapter_name: string;
  adapter_version: string;
  seed: number | null;
  node_version: string;
  captured_at: string;
}

export interface ExperimentRunRecord {
  id: string;
  experiment_id: string | null;
  task_id: string;
  genome_id: string;
  generation_id: string | null;
  replicate: number;
  status: RunStatus;
  worktree_path: string | null;
  branch_name: string | null;
  snapshot: RunSnapshot | null;
  usage: ProviderUsageSnapshot;
  platform_budget_used: number;
  tool_calls_count: number;
  error_message: string | null;
  started_at: string | null;
  ended_at: string | null;
  created_at: string;
}

export interface DeterministicCheckResult {
  name: string;
  command: string;
  passed: boolean;
  exit_code: number | null;
  duration_ms: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  hard_gate: boolean;
}

export interface JudgeRubricResult {
  evaluator_version: string;
  blind_mode: boolean;
  is_sole_gate: false;
  score: number; // 0..1
  dimensions: {
    correctness_reasoning: number;
    maintainability: number;
    scope_discipline: number;
  };
  rationale: string;
  warnings: string[];
}

export interface EvaluationMetrics {
  quality: number; // 0..1 (deterministic test pass rate & coverage)
  reliability: number; // 0..1
  speed_ms: number;
  speed_score: number; // 0..1 normalized
  cost_units: number | null; // null if unknown
  cost_unknown: boolean;
  tool_efficiency: number; // 0..1
  maintainability: number; // 0..1
  hard_gate_passed: boolean;
  tests_passed: number;
  tests_total: number;
  hidden_tests_passed: number | null;
  hidden_tests_total: number | null;
}

export interface EvaluationRecord {
  id: string;
  run_id: string;
  evaluator_version: string;
  metrics: EvaluationMetrics;
  verdict: 'PASSED' | 'FAILED_HARD_GATE' | 'ERROR';
  checks: DeterministicCheckResult[];
  judge: JudgeRubricResult | null;
  report_json: Record<string, unknown>;
  created_at: string;
}

export interface ExperimentRecord {
  id: string;
  name: string;
  hypothesis: string;
  dataset_id: string;
  task_ids: string[];
  validation_task_ids?: string[];
  genome_ids: string[];
  replicates: number;
  evaluator_version: string;
  budget: TaskBudget;
  status: ExperimentStatus;
  created_at: string;
  updated_at: string;
}

export interface GenerationCandidateSummary {
  genome_id: string;
  genome_hash: string;
  parent_ids: string[];
  avg_quality: number;
  avg_reliability: number;
  avg_speed_ms: number;
  avg_tool_efficiency: number;
  avg_maintainability: number;
  hard_gate_pass_rate: number;
  pareto_rank: number;
  selected: boolean;
  selection_reason: string;
}

export interface GenerationRecord {
  id: string;
  experiment_id: string;
  index: number;
  parent_generation_id: string | null;
  population: GenerationCandidateSummary[];
  status: GenerationStatus;
  created_at: string;
}

export interface ArtifactRecord {
  id: string;
  run_id: string;
  kind: 'git_diff' | 'test_log' | 'build_log' | 'judge_report' | 'export_report' | 'patch' | 'summary';
  path: string;
  checksum: string;
  metadata_json: Record<string, unknown>;
  created_at: string;
}

export interface StatisticalMetrics {
  pass_at_1: number;
  pass_at_k: number;
  k: number;
  quality_ci95_low: number;
  quality_ci95_high: number;
  validation_hard_gate_pass_rate: number | null;
  validation_avg_quality: number | null;
  p_value_vs_baseline?: number | null;
}

export interface PromotionGateResult {
  independent_replicates_run: number;
  required_replicates: number;
  hard_gate_pass_rate: number;
  validation_pass_rate?: number | null;
  quality_delta_vs_baseline: number;
  safety_checks_passed: boolean;
  eligible: boolean;
  reasons: string[];
}

export interface PromotionRecord {
  id: string;
  genome_id: string;
  experiment_id: string | null;
  baseline_genome_id: string | null;
  gate_result: PromotionGateResult;
  approved_by: string | null;
  status: PromotionStatus;
  notes: string | null;
  created_at: string;
  decided_at: string | null;
}

export interface AgentInstanceRecord {
  id: string;
  genome_id: string;
  run_id: string;
  role: string;
  runtime_id: string;
  status: string;
  created_at: string;
}

export interface AgentSessionRecord {
  id: string;
  instance_id: string;
  provider: string;
  external_session_id: string | null;
  started_at: string;
  ended_at: string | null;
}

export interface AgentMessageRecord {
  id: string;
  run_id: string;
  correlation_id: string;
  sender: string;
  recipient: string;
  message_type: 'task_assignment' | 'status' | 'handoff' | 'review_feedback' | 'artifact_ready' | 'escalation';
  content_ref: string;
  summary: string;
  timestamp: string;
}

export interface MemoryEntryRecord {
  id: string;
  scope: 'run' | 'experiment';
  scope_id: string;
  source_run_id: string;
  evidence: string;
  tags: string[];
  confidence: number;
  genome_version: number;
  summary: string;
  created_at: string;
}

export interface AdapterCapabilities {
  adapter_name: string;
  adapter_version: string;
  available: boolean;
  availability_reason?: string;
  streaming: boolean;
  session_resume: boolean;
  tool_events: boolean;
  usage_reporting: boolean;
  structured_output: boolean;
  cancellation: boolean;
}
