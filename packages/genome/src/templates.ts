import type { GenomeConfig } from '@orca-genesis/domain';
import { sha256 } from '@orca-genesis/shared';

function promptHash(text: string): string {
  return `sha256:${sha256(text).slice(0, 16)}`;
}

export const GENOME_TEMPLATES: Record<string, GenomeConfig> = {
  single: {
    schema_version: '1.0',
    identity: {
      name: 'single-engineer',
      description: 'Single focused engineering agent for direct bug fixes and feature tasks.',
      tags: ['baseline', 'single'],
    },
    model: {
      provider: 'codex',
      model_id: 'configured-at-runtime',
      reasoning_profile: 'default',
    },
    prompt: {
      system_template: 'prompts/single-engineer.md',
      system_instructions:
        'Analyze the failing tests and codebase carefully. Apply minimal, well-tested edits and verify with the test suite.',
      template_hash: promptHash('single-engineer-v1'),
    },
    skills: ['code-reading', 'test-driven-fix'],
    tools: {
      allowlist: ['read_file', 'write_file', 'search_code', 'run_tests', 'git_diff'],
      denylist: ['secrets_access', 'unrestricted_network'],
    },
    memory: {
      policy: 'run-scoped',
      read_scopes: ['run'],
      write_scopes: ['run'],
    },
    strategy: {
      planning: 'implicit',
      review: 'none',
      max_iterations: 4,
      retry_on_test_failure: true,
    },
    topology: {
      type: 'single',
      roles: [{ id: 'coder-1', role: 'coder', max_iterations: 4 }],
      edges: [],
    },
    evaluation: {
      required_checks: ['unit_tests'],
      judge_profile: 'engineering-quality-v1',
    },
    constraints: {
      timeout_seconds: 900,
      max_agent_count: 1,
      max_tool_calls: 60,
      budget_limit: 100,
    },
  },

  'planner-executor': {
    schema_version: '1.0',
    identity: {
      name: 'planner-executor',
      description: 'Two-stage Planner -> Executor team that produces an explicit plan before editing code.',
      tags: ['multi-agent', 'planner-executor'],
    },
    model: {
      provider: 'codex',
      model_id: 'configured-at-runtime',
      reasoning_profile: 'default',
    },
    prompt: {
      system_template: 'prompts/planner-executor.md',
      system_instructions:
        'First produce a concise root-cause analysis and step-by-step fix plan. Then execute the plan cleanly and verify all tests pass.',
      template_hash: promptHash('planner-executor-v1'),
    },
    skills: ['root-cause-analysis', 'structured-planning', 'test-driven-fix'],
    tools: {
      allowlist: ['read_file', 'write_file', 'search_code', 'run_tests', 'run_typecheck', 'git_diff'],
      denylist: ['secrets_access', 'unrestricted_network'],
    },
    memory: {
      policy: 'run-scoped',
      read_scopes: ['run', 'experiment'],
      write_scopes: ['run'],
    },
    strategy: {
      planning: 'explicit',
      review: 'optional',
      max_iterations: 5,
      retry_on_test_failure: true,
    },
    topology: {
      type: 'planner_executor',
      roles: [
        { id: 'planner-1', role: 'planner', max_iterations: 2 },
        { id: 'executor-1', role: 'executor', max_iterations: 4 },
      ],
      edges: [{ from: 'planner-1', to: 'executor-1', kind: 'handoff' }],
    },
    evaluation: {
      required_checks: ['unit_tests'],
      judge_profile: 'engineering-quality-v1',
    },
    constraints: {
      timeout_seconds: 1200,
      max_agent_count: 2,
      max_tool_calls: 80,
      budget_limit: 140,
    },
  },

  'coder-reviewer': {
    schema_version: '1.0',
    identity: {
      name: 'coder-reviewer',
      description: 'Coder implements the fix while Reviewer audits diff, edge cases, and test coverage.',
      tags: ['multi-agent', 'coder-reviewer', 'high-quality'],
    },
    model: {
      provider: 'codex',
      model_id: 'configured-at-runtime',
      reasoning_profile: 'high',
    },
    prompt: {
      system_template: 'prompts/coder-reviewer.md',
      system_instructions:
        'Implement a minimal, accurate fix. Then review the diff for boundary conditions, regressions, and hidden edge cases before finalizing.',
      template_hash: promptHash('coder-reviewer-v1'),
    },
    skills: ['test-driven-fix', 'edge-case-audit', 'code-review'],
    tools: {
      allowlist: ['read_file', 'write_file', 'search_code', 'run_tests', 'run_lint', 'git_diff', 'git_status'],
      denylist: ['secrets_access', 'unrestricted_network'],
    },
    memory: {
      policy: 'experiment-scoped',
      read_scopes: ['run', 'experiment'],
      write_scopes: ['run'],
    },
    strategy: {
      planning: 'explicit',
      review: 'required',
      max_iterations: 6,
      retry_on_test_failure: true,
    },
    topology: {
      type: 'coder_reviewer',
      roles: [
        { id: 'coder-1', role: 'coder', max_iterations: 4 },
        { id: 'reviewer-1', role: 'reviewer', max_iterations: 2 },
      ],
      edges: [
        { from: 'coder-1', to: 'reviewer-1', kind: 'review' },
        { from: 'reviewer-1', to: 'coder-1', kind: 'handoff' },
      ],
    },
    evaluation: {
      required_checks: ['unit_tests'],
      judge_profile: 'engineering-quality-v1',
    },
    constraints: {
      timeout_seconds: 1500,
      max_agent_count: 2,
      max_tool_calls: 90,
      budget_limit: 160,
    },
  },

  supervisor: {
    schema_version: '1.0',
    identity: {
      name: 'supervisor-team',
      description: 'Supervisor coordinates a Coder and Reviewer with strict escalation and verification.',
      tags: ['multi-agent', 'supervisor'],
    },
    model: {
      provider: 'codex',
      model_id: 'configured-at-runtime',
      reasoning_profile: 'high',
    },
    prompt: {
      system_template: 'prompts/supervisor-team.md',
      system_instructions:
        'Coordinate task breakdown, assign implementation, require review verification, and ensure all acceptance criteria pass.',
      template_hash: promptHash('supervisor-team-v1'),
    },
    skills: ['structured-planning', 'test-driven-fix', 'code-review', 'escalation-handling'],
    tools: {
      allowlist: ['read_file', 'write_file', 'search_code', 'run_tests', 'run_lint', 'run_typecheck', 'git_diff'],
      denylist: ['secrets_access', 'unrestricted_network'],
    },
    memory: {
      policy: 'experiment-scoped',
      read_scopes: ['run', 'experiment'],
      write_scopes: ['run'],
    },
    strategy: {
      planning: 'explicit',
      review: 'required',
      max_iterations: 6,
      retry_on_test_failure: true,
    },
    topology: {
      type: 'supervisor',
      roles: [
        { id: 'supervisor-1', role: 'supervisor', max_iterations: 2 },
        { id: 'coder-1', role: 'coder', max_iterations: 4 },
        { id: 'reviewer-1', role: 'reviewer', max_iterations: 2 },
      ],
      edges: [
        { from: 'supervisor-1', to: 'coder-1', kind: 'supervise' },
        { from: 'coder-1', to: 'reviewer-1', kind: 'review' },
        { from: 'reviewer-1', to: 'supervisor-1', kind: 'handoff' },
      ],
    },
    evaluation: {
      required_checks: ['unit_tests'],
      judge_profile: 'engineering-quality-v1',
    },
    constraints: {
      timeout_seconds: 1800,
      max_agent_count: 3,
      max_tool_calls: 100,
      budget_limit: 200,
    },
  },

  'parallel-independent': {
    schema_version: '1.0',
    identity: {
      name: 'parallel-independent',
      description: 'Dual independent coders propose competing fixes synthesized and audited by a Supervisor.',
      tags: ['multi-agent', 'parallel', 'ensemble'],
    },
    model: {
      provider: 'codex',
      model_id: 'configured-at-runtime',
      reasoning_profile: 'high',
    },
    prompt: {
      system_template: 'prompts/parallel-independent.md',
      system_instructions:
        'Explore edge cases thoroughly, compare candidate implementation strategies, and verify all acceptance checks.',
      template_hash: promptHash('parallel-independent-v1'),
    },
    skills: ['code-reading', 'test-driven-fix', 'edge-case-audit'],
    tools: {
      allowlist: ['read_file', 'write_file', 'search_code', 'run_tests', 'git_diff'],
      denylist: ['secrets_access', 'unrestricted_network'],
    },
    memory: {
      policy: 'experiment-scoped',
      read_scopes: ['run', 'experiment'],
      write_scopes: ['run'],
    },
    strategy: {
      planning: 'explicit',
      review: 'required',
      max_iterations: 5,
      retry_on_test_failure: true,
    },
    topology: {
      type: 'parallel_independent',
      roles: [
        { id: 'coder-a', role: 'coder', max_iterations: 2 },
        { id: 'reviewer-audit', role: 'reviewer', max_iterations: 2 },
        { id: 'supervisor-merge', role: 'supervisor', max_iterations: 1 },
      ],
      edges: [
        { from: 'coder-a', to: 'reviewer-audit', kind: 'review' },
        { from: 'reviewer-audit', to: 'coder-a', kind: 'handoff' },
        { from: 'reviewer-audit', to: 'supervisor-merge', kind: 'handoff' },
      ],
    },
    evaluation: {
      required_checks: ['unit_tests'],
      judge_profile: 'engineering-quality-v1',
    },
    constraints: {
      timeout_seconds: 1500,
      max_agent_count: 3,
      max_tool_calls: 90,
      budget_limit: 180,
    },
  },
};

export function listGenomeTemplates(): Array<{ key: string; config: GenomeConfig }> {
  return Object.entries(GENOME_TEMPLATES).map(([key, config]) => ({
    key,
    config: structuredClone(config),
  }));
}
