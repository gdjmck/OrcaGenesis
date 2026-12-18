import { z } from 'zod';
import { OrcaError, type GenomeConfig } from '@orca-genesis/domain';
import { sha256Canonical } from '@orca-genesis/shared';

export const FORBIDDEN_TOOLS = [
  'secrets_access',
  'unrestricted_network',
  'modify_runtime',
  'modify_evaluator',
  'modify_safety_policy',
  'sudo_exec',
] as const;

export const ALLOWED_SAFE_TOOLS = [
  'read_file',
  'write_file',
  'list_dir',
  'search_code',
  'run_tests',
  'run_lint',
  'run_typecheck',
  'git_diff',
  'git_status',
] as const;

const genomeRoleSchema = z.object({
  id: z.string().min(1).max(64),
  role: z.enum(['planner', 'coder', 'reviewer', 'executor', 'supervisor']),
  prompt_override: z.string().max(8000).optional(),
  model_id_override: z.string().max(128).optional(),
  max_iterations: z.number().int().min(1).max(20).optional(),
});

const genomeEdgeSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  kind: z.enum(['handoff', 'review', 'supervise']),
});

export const genomeConfigSchema = z.object({
  schema_version: z.literal('1.0'),
  identity: z.object({
    name: z.string().min(1).max(120),
    description: z.string().min(1).max(1000),
    tags: z.array(z.string().max(40)).max(20).optional(),
  }),
  model: z.object({
    provider: z.enum(['codex', 'claude', 'mock']),
    model_id: z.string().min(1).max(128),
    reasoning_profile: z.enum(['low', 'default', 'high']),
  }),
  prompt: z.object({
    system_template: z.string().min(1).max(256),
    system_instructions: z.string().max(16000).optional(),
    template_hash: z.string().min(1).max(128),
  }),
  skills: z.array(z.string().max(128)).max(32),
  tools: z.object({
    allowlist: z.array(z.string().min(1).max(64)).min(1).max(32),
    denylist: z.array(z.string().min(1).max(64)).max(32),
  }),
  memory: z.object({
    policy: z.enum(['none', 'run-scoped', 'experiment-scoped']),
    read_scopes: z.array(z.enum(['run', 'experiment'])),
    write_scopes: z.array(z.enum(['run', 'experiment'])),
  }),
  strategy: z.object({
    planning: z.enum(['none', 'implicit', 'explicit']),
    review: z.enum(['none', 'optional', 'required']),
    max_iterations: z.number().int().min(1).max(20),
    retry_on_test_failure: z.boolean().optional(),
  }),
  topology: z.object({
    type: z.enum(['single', 'parallel_independent', 'planner_executor', 'coder_reviewer', 'supervisor']),
    roles: z.array(genomeRoleSchema).max(5),
    edges: z.array(genomeEdgeSchema).max(16),
  }),
  evaluation: z.object({
    required_checks: z.array(z.string().min(1)).min(1),
    judge_profile: z.string().min(1).max(128),
  }),
  constraints: z.object({
    timeout_seconds: z.number().int().min(10).max(7200),
    max_agent_count: z.number().int().min(1).max(5),
    max_tool_calls: z.number().int().min(1).max(500),
    budget_limit: z.number().positive().nullable(),
  }),
});

const SECRET_LEAK_RE = /\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,})\b/;

export function validateGenomeConfig(input: unknown): GenomeConfig {
  const parsed = genomeConfigSchema.safeParse(input);
  if (!parsed.success) {
    throw new OrcaError('VALIDATION_ERROR', 'Invalid Genome configuration', 400, parsed.error.flatten());
  }

  const config = parsed.data;

  // Security Policy Check (Spec 6.3 & 12.2): No forbidden tools in allowlist
  for (const tool of config.tools.allowlist) {
    if ((FORBIDDEN_TOOLS as readonly string[]).includes(tool)) {
      throw new OrcaError(
        'SECURITY_VIOLATION',
        `Forbidden tool "${tool}" cannot be added to Genome allowlist`,
        403,
      );
    }
  }

  // Must always deny critical unsafe capabilities
  for (const mustDeny of ['secrets_access', 'unrestricted_network']) {
    if (!config.tools.denylist.includes(mustDeny)) {
      throw new OrcaError(
        'SECURITY_VIOLATION',
        `Genome denylist must explicitly include "${mustDeny}"`,
        400,
      );
    }
  }

  // Reject secrets inside Genome text
  const raw = JSON.stringify(config);
  if (SECRET_LEAK_RE.test(raw)) {
    throw new OrcaError(
      'SECURITY_VIOLATION',
      'Potential API key or secret detected in Genome configuration; secrets are strictly forbidden',
      400,
    );
  }

  // Topology role count cannot exceed constraints.max_agent_count
  if (config.topology.roles.length > config.constraints.max_agent_count) {
    throw new OrcaError(
      'VALIDATION_ERROR',
      `Topology roles (${config.topology.roles.length}) exceed constraints.max_agent_count (${config.constraints.max_agent_count})`,
      400,
    );
  }

  return config;
}

/**
 * Computes a deterministic SHA-256 hash over normalized GenomeConfig (Spec 6.3).
 */
export function computeGenomeHash(config: GenomeConfig): string {
  return sha256Canonical(config);
}
