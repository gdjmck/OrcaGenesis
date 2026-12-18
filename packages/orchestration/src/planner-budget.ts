import {
  OrcaError,
  type GenomeEdgeSpec,
  type GenomeRoleSpec,
  type TaskAcceptance,
  type TaskBudget,
} from '@orca-genesis/domain';

export interface CreateTaskInput {
  title?: string;
  description?: string;
  category?: 'code_understanding' | 'bug_fix' | 'feature' | 'refactor' | 'debugging' | 'code_review';
  repo_path?: string;
  base_ref?: string;
  input_json?: Record<string, unknown>;
  acceptance?: Partial<TaskAcceptance>;
  budget?: Partial<TaskBudget>;
}

export interface ExecutionPlanStep {
  step_id: string;
  role_id: string;
  role: string;
  objective: string;
  expected_artifact: string;
  verification: string;
  depends_on: string[];
  feedback_to_role_id?: string;
  prompt_override?: string;
  model_id_override?: string;
  max_iterations?: number;
}

export interface ExecutionPlan {
  task_title: string;
  topology: string;
  steps: ExecutionPlanStep[];
  estimated_budget_units: number;
}

/**
 * M04 Task Planner:
 * Validates required task fields and refuses to invent critical acceptance criteria.
 */
export function validateTaskCreation(input: CreateTaskInput): {
  valid: boolean;
  missingFields: string[];
} {
  const missing: string[] = [];
  if (!input.title || !input.title.trim()) missing.push('title');
  if (!input.description || !input.description.trim()) missing.push('description');
  if (!input.repo_path || !input.repo_path.trim()) missing.push('repo_path');
  if (
    !input.acceptance ||
    (!input.acceptance.test_command &&
      !input.acceptance.lint_command &&
      !input.acceptance.build_command &&
      !input.acceptance.acceptance_notes)
  ) {
    missing.push('acceptance (must specify at least one check command or acceptance_notes)');
  }
  return { valid: missing.length === 0, missingFields: missing };
}

export function buildExecutionPlan(params: {
  taskTitle: string;
  topologyType: string;
  roles: GenomeRoleSpec[];
  edges?: GenomeEdgeSpec[];
  testCommand?: string;
}): ExecutionPlan {
  const verification = params.testCommand ?? 'acceptance_review';
  const effectiveRoles: GenomeRoleSpec[] =
    params.roles.length > 0 ? params.roles : [{ id: 'coder-1', role: 'coder' }];
  const edges = params.edges ?? [];

  const roleIndex = new Map<string, number>();
  effectiveRoles.forEach((r, idx) => roleIndex.set(r.id, idx));

  // Separate forward DAG edges from cyclic feedback edges (where target appears earlier than source)
  const forwardIncoming = new Map<string, string[]>();
  const feedbackTargets = new Map<string, string>();

  for (const edge of edges) {
    const fromIdx = roleIndex.get(edge.from);
    const toIdx = roleIndex.get(edge.to);
    if (fromIdx === undefined || toIdx === undefined || edge.from === edge.to) continue;

    if (toIdx < fromIdx) {
      // Back-edge (e.g. reviewer -> coder handoff/review retry loop)
      feedbackTargets.set(edge.from, edge.to);
    } else {
      const list = forwardIncoming.get(edge.to) ?? [];
      if (!list.includes(edge.from)) list.push(edge.from);
      forwardIncoming.set(edge.to, list);
    }
  }

  // Topological sort over forward edges (preserving declared role order as tie-breaker)
  const inDegree = new Map<string, number>();
  for (const r of effectiveRoles) {
    inDegree.set(r.id, (forwardIncoming.get(r.id) ?? []).length);
  }
  const orderedRoles: GenomeRoleSpec[] = [];
  const remaining = [...effectiveRoles];
  while (remaining.length > 0) {
    const nextIdx = remaining.findIndex((r) => (inDegree.get(r.id) ?? 0) === 0);
    const chosen = remaining.splice(nextIdx >= 0 ? nextIdx : 0, 1)[0]!;
    orderedRoles.push(chosen);
    for (const r of remaining) {
      const inc = forwardIncoming.get(r.id) ?? [];
      if (inc.includes(chosen.id)) {
        inDegree.set(r.id, Math.max(0, (inDegree.get(r.id) ?? 1) - 1));
      }
    }
  }

  const steps: ExecutionPlanStep[] = [];
  let prevRoleId: string | null = null;
  let lastCoderRoleId: string | null = null;

  for (let i = 0; i < orderedRoles.length; i++) {
    const r = orderedRoles[i]!;
    const stepId = `step_${i + 1}_${r.role}`;
    const explicitDeps = forwardIncoming.get(r.id) ?? [];
    const dependsOn = explicitDeps.length > 0 ? explicitDeps : prevRoleId ? [prevRoleId] : [];

    if (r.role === 'coder' || r.role === 'executor') {
      lastCoderRoleId = r.id;
    }

    let feedbackTarget = feedbackTargets.get(r.id);
    if (!feedbackTarget && r.role === 'reviewer' && lastCoderRoleId) {
      feedbackTarget = lastCoderRoleId;
    }

    steps.push({
      step_id: stepId,
      role_id: r.id,
      role: r.role,
      objective:
        r.role === 'planner'
          ? `Analyze "${params.taskTitle}" and produce structured root-cause & step-by-step plan`
          : r.role === 'reviewer'
            ? `Audit git diff and verify boundary/edge cases for "${params.taskTitle}"`
            : r.role === 'supervisor'
              ? `Coordinate execution, synthesize findings, and enforce acceptance criteria for "${params.taskTitle}"`
              : `Implement fix/feature for "${params.taskTitle}" in isolated worktree`,
      expected_artifact: r.role === 'coder' || r.role === 'executor' ? 'git_diff' : 'summary',
      verification,
      depends_on: dependsOn,
      feedback_to_role_id: feedbackTarget,
      prompt_override: r.prompt_override,
      model_id_override: r.model_id_override,
      max_iterations: r.max_iterations,
    });
    prevRoleId = r.id;
  }

  return {
    task_title: params.taskTitle,
    topology: params.topologyType,
    steps,
    estimated_budget_units: orderedRoles.length * 10,
  };
}

/**
 * Budget Guard (Spec Section 8.3)
 */
export interface BudgetCheckResult {
  ratio: number;
  level: 'ok' | 'warning' | 'stop_noncritical' | 'exceeded';
  message?: string;
}

export function evaluateBudgetStatus(
  used: number,
  limit: number | null,
  thresholds = { warning: 0.8, stopNoncritical: 0.95, hardStop: 1.0 },
): BudgetCheckResult {
  if (limit === null || limit <= 0) {
    return { ratio: 0, level: 'ok' };
  }
  const ratio = used / limit;
  if (ratio >= thresholds.hardStop) {
    return { ratio, level: 'exceeded', message: `Budget limit reached (${used}/${limit})` };
  }
  if (ratio >= thresholds.stopNoncritical) {
    return {
      ratio,
      level: 'stop_noncritical',
      message: `Budget at ${(ratio * 100).toFixed(0)}% (>= 95%): blocking non-critical work`,
    };
  }
  if (ratio >= thresholds.warning) {
    return {
      ratio,
      level: 'warning',
      message: `Budget warning at ${(ratio * 100).toFixed(0)}% (>= 80%)`,
    };
  }
  return { ratio, level: 'ok' };
}

export function assertWithinQueueLimit(currentQueued: number, maxQueueSize: number): void {
  if (currentQueued >= maxQueueSize) {
    throw new OrcaError('QUEUE_FULL', `Execution queue is full (limit: ${maxQueueSize})`, 429);
  }
}
