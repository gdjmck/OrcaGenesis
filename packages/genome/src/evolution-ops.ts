import type { AgentGenomeRecord, GenomeConfig, MutationMetadata } from '@orca-genesis/domain';
import { sha256 } from '@orca-genesis/shared';
import { ALLOWED_SAFE_TOOLS, computeGenomeHash, validateGenomeConfig } from './schema.js';

export type MutationOperator =
  | 'prompt_refinement'
  | 'strategy_tune'
  | 'reasoning_profile_shift'
  | 'tool_allowlist_tune'
  | 'topology_upgrade'
  | 'reflective_mutation';

export interface FailureDiagnosisInput {
  failedChecks?: string[];
  errorSnippets?: string[];
  judgeWarnings?: string[];
  avgToolCalls?: number;
  maxToolCalls?: number;
  hardGatePassRate?: number;
  timedOutCount?: number;
}

export interface MutationRequest {
  operator?: MutationOperator;
  rationale?: string;
  parameters?: Record<string, unknown>;
}

export interface MutationResult {
  config: GenomeConfig;
  hash: string;
  metadata: MutationMetadata;
}

export interface GenomeDiffEntry {
  path: string;
  before: unknown;
  after: unknown;
}

export function diffGenomes(a: GenomeConfig, b: GenomeConfig): GenomeDiffEntry[] {
  const diffs: GenomeDiffEntry[] = [];

  function walk(prefix: string, left: unknown, right: unknown) {
    if (JSON.stringify(left) === JSON.stringify(right)) return;
    if (
      left !== null &&
      right !== null &&
      typeof left === 'object' &&
      typeof right === 'object' &&
      !Array.isArray(left) &&
      !Array.isArray(right)
    ) {
      const keys = new Set([
        ...Object.keys(left as Record<string, unknown>),
        ...Object.keys(right as Record<string, unknown>),
      ]);
      for (const key of Array.from(keys).sort()) {
        walk(
          prefix ? `${prefix}.${key}` : key,
          (left as Record<string, unknown>)[key],
          (right as Record<string, unknown>)[key],
        );
      }
      return;
    }
    diffs.push({ path: prefix, before: left, after: right });
  }

  walk('', a, b);
  return diffs;
}

const PROMPT_ENHANCEMENTS = [
  'Verify edge cases (empty inputs, negative numbers, boundary conditions, null/undefined) before completing.',
  'Run the test suite immediately after each logical edit and inspect full error messages before retrying.',
  'Keep changes strictly scoped to the root cause; avoid unrelated refactoring.',
  'Explicitly state your hypothesis and verification plan before modifying any source file.',
];

/**
 * Constrained Genome Mutation (Spec M10).
 * Always enforces security policies, budget ceiling, and tool allowlist limits.
 */
export function mutateGenome(parent: AgentGenomeRecord, req: MutationRequest = {}): MutationResult {
  const next = structuredClone(parent.config);
  const operator: MutationOperator = req.operator ?? 'strategy_tune';
  const params: Record<string, unknown> = { ...(req.parameters ?? {}) };
  let rationale = req.rationale ?? '';
  let diagnosis: string[] | undefined;
  let hypothesis: string | undefined;

  switch (operator) {
    case 'prompt_refinement': {
      const suffix =
        typeof params.instruction_addition === 'string'
          ? params.instruction_addition
          : PROMPT_ENHANCEMENTS[Math.max(0, parent.version - 1) % PROMPT_ENHANCEMENTS.length]!;
      const baseInstr = next.prompt.system_instructions ?? '';
      const updated = baseInstr.includes(suffix) ? `${baseInstr}\nDouble-check invariants.` : `${baseInstr}\n${suffix}`.trim();
      next.prompt.system_instructions = updated;
      next.prompt.template_hash = `sha256:${sha256(updated).slice(0, 16)}`;
      params.instruction_addition = suffix;
      rationale = rationale || `Refined system prompt instructions for stronger verification discipline.`;
      break;
    }

    case 'strategy_tune': {
      if (next.strategy.planning !== 'explicit') {
        next.strategy.planning = 'explicit';
        params.planning = 'explicit';
      } else if (next.strategy.review !== 'required') {
        next.strategy.review = 'required';
        params.review = 'required';
      } else {
        const nextIter = Math.min(8, next.strategy.max_iterations + 1);
        next.strategy.max_iterations = nextIter;
        params.max_iterations = nextIter;
      }
      next.strategy.retry_on_test_failure = true;
      rationale = rationale || `Tuned planning/review/iteration strategy to improve fix reliability.`;
      break;
    }

    case 'reasoning_profile_shift': {
      const order: Array<'low' | 'default' | 'high'> = ['low', 'default', 'high'];
      const target =
        typeof params.reasoning_profile === 'string' && order.includes(params.reasoning_profile as 'low')
          ? (params.reasoning_profile as 'low' | 'default' | 'high')
          : order[Math.min(order.length - 1, order.indexOf(next.model.reasoning_profile) + 1)]!;
      next.model.reasoning_profile = target;
      params.reasoning_profile = target;
      rationale = rationale || `Shifted reasoning profile to "${target}" to test quality/speed tradeoff.`;
      break;
    }

    case 'tool_allowlist_tune': {
      const candidateTool =
        typeof params.add_tool === 'string'
          ? params.add_tool
          : ALLOWED_SAFE_TOOLS.find((t) => !next.tools.allowlist.includes(t));
      if (candidateTool && (ALLOWED_SAFE_TOOLS as readonly string[]).includes(candidateTool)) {
        if (!next.tools.allowlist.includes(candidateTool)) {
          next.tools.allowlist.push(candidateTool);
        }
        params.added_tool = candidateTool;
        rationale = rationale || `Added safe tool "${candidateTool}" within security policy ceiling.`;
      } else {
        // Fallback: tighten max_tool_calls slightly for efficiency
        next.constraints.max_tool_calls = Math.max(20, next.constraints.max_tool_calls - 10);
        params.max_tool_calls = next.constraints.max_tool_calls;
        rationale = rationale || `Tightened max_tool_calls to ${next.constraints.max_tool_calls} for tool efficiency.`;
      }
      break;
    }

    case 'topology_upgrade': {
      if (next.topology.type === 'single') {
        next.topology = {
          type: 'coder_reviewer',
          roles: [
            { id: 'coder-1', role: 'coder', max_iterations: 4 },
            { id: 'reviewer-1', role: 'reviewer', max_iterations: 2 },
          ],
          edges: [
            { from: 'coder-1', to: 'reviewer-1', kind: 'review' },
            { from: 'reviewer-1', to: 'coder-1', kind: 'handoff' },
          ],
        };
        next.constraints.max_agent_count = Math.max(2, next.constraints.max_agent_count);
        next.strategy.review = 'required';
        params.topology = 'coder_reviewer';
        rationale = rationale || `Upgraded single-agent topology to coder_reviewer for review coverage.`;
      } else {
        next.strategy.planning = 'explicit';
        next.strategy.max_iterations = Math.min(8, next.strategy.max_iterations + 1);
        params.max_iterations = next.strategy.max_iterations;
        rationale = rationale || `Enhanced multi-agent iteration budget and explicit planning.`;
      }
      break;
    }

    case 'reflective_mutation': {
      const diagInput = (params.diagnosis_input ?? {}) as FailureDiagnosisInput;
      const failedChecks = diagInput.failedChecks ?? [];
      const warnings = diagInput.judgeWarnings ?? [];
      const snippets = diagInput.errorSnippets ?? [];
      diagnosis = [];
      const promptAdditions: string[] = [];

      if (failedChecks.includes('integrity_guard')) {
        diagnosis.push('Integrity violation: previous attempt modified protected test files.');
        promptAdditions.push('STRICT RULE: Never modify, delete, or stub test files; fix production source modules only.');
      }

      if (failedChecks.includes('hidden_tests') || (diagInput.hardGatePassRate ?? 1) < 1) {
        diagnosis.push('Holdout/boundary verification failed: edge cases or input invariants were missed.');
        promptAdditions.push(
          'Audit all boundary conditions (negative/zero/NaN inputs, upper-bound clamping, empty collections, off-by-one window bounds, and floating-point rounding) before finishing.',
        );
        next.strategy.planning = 'explicit';
      }

      if (failedChecks.includes('unit_tests') || snippets.length > 0) {
        diagnosis.push(`Public check failure observed (${failedChecks.filter((c) => c !== 'hidden_tests').join(', ') || 'runtime error'}).`);
        next.strategy.retry_on_test_failure = true;
        next.strategy.max_iterations = Math.min(8, next.strategy.max_iterations + 1);
        promptAdditions.push('Run deterministic tests after every edit and diagnose failure assertions before concluding.');
      }

      if (failedChecks.includes('lint') && !next.tools.allowlist.includes('run_lint')) {
        diagnosis.push('Lint gate failed without run_lint in tool allowlist.');
        next.tools.allowlist.push('run_lint');
      }
      if (failedChecks.includes('typecheck') && !next.tools.allowlist.includes('run_typecheck')) {
        diagnosis.push('Typecheck gate failed without run_typecheck in tool allowlist.');
        next.tools.allowlist.push('run_typecheck');
      }

      if (warnings.length > 0) {
        diagnosis.push(`Blind Judge flagged maintainability/scope warnings: ${warnings.slice(0, 2).join('; ')}`);
        promptAdditions.push('Remove all debug logging, decompose complex logic into small pure helpers, and keep diff strictly scoped.');
      }

      if ((diagInput.timedOutCount ?? 0) > 0 || (diagInput.avgToolCalls ?? 0) > (diagInput.maxToolCalls ?? 80) * 0.8) {
        diagnosis.push('High tool-call churn or timeout bottleneck detected.');
        next.constraints.max_tool_calls = Math.max(25, next.constraints.max_tool_calls - 10);
        promptAdditions.push('Formulate a concise hypothesis before editing to avoid redundant file scans.');
      }

      // If parent already had edge-case prompt guidance or still struggled as single-agent, escalate topology or reasoning
      const existingPrompt = next.prompt.system_instructions ?? '';
      if (
        (existingPrompt.includes('Audit all boundary conditions') || diagnosis.length === 0) &&
        next.topology.type === 'single'
      ) {
        diagnosis.push('Single-agent plateaued; upgrading topology to coder_reviewer for dedicated diff audit.');
        next.topology = {
          type: 'coder_reviewer',
          roles: [
            { id: 'coder-1', role: 'coder', max_iterations: 3 },
            { id: 'reviewer-1', role: 'reviewer', max_iterations: 2 },
          ],
          edges: [
            { from: 'coder-1', to: 'reviewer-1', kind: 'review' },
            { from: 'reviewer-1', to: 'coder-1', kind: 'handoff' },
          ],
        };
        next.constraints.max_agent_count = Math.max(2, next.constraints.max_agent_count);
        next.strategy.review = 'required';
      } else if (existingPrompt.includes('Audit all boundary conditions') && next.model.reasoning_profile !== 'high') {
        diagnosis.push(`Escalating reasoning_profile from "${next.model.reasoning_profile}" to "high".`);
        next.model.reasoning_profile = 'high';
      }

      const uniqueAdditions = promptAdditions.filter((line) => !existingPrompt.includes(line));
      if (uniqueAdditions.length > 0) {
        const merged = `${existingPrompt}\n${uniqueAdditions.join('\n')}`.trim();
        next.prompt.system_instructions = merged;
        next.prompt.template_hash = `sha256:${sha256(merged).slice(0, 16)}`;
      }

      if (diagnosis.length === 0) {
        diagnosis.push('Parent passed baseline checks; refining verification & tool efficiency discipline.');
        const fallbackLine = `Verify invariants cleanly with minimal tool calls (v${parent.version + 1}).`;
        const merged = `${existingPrompt}\n${fallbackLine}`.trim();
        next.prompt.system_instructions = merged;
        next.prompt.template_hash = `sha256:${sha256(merged).slice(0, 16)}`;
      }

      hypothesis = `Addressing [${diagnosis.join(' | ')}] via targeted prompt/strategy/topology adaptation will improve holdout pass rate and maintainability.`;
      rationale = rationale || `Reflective mutation from run failure diagnosis: ${diagnosis[0]}`;
      params.diagnosis = diagnosis;
      break;
    }
  }

  // Enforce budget & safety ceiling: mutation can NEVER raise timeout or budget above parent * 1.25 or hard caps
  next.constraints.timeout_seconds = Math.min(
    next.constraints.timeout_seconds,
    Math.min(3600, Math.round(parent.config.constraints.timeout_seconds * 1.25)),
  );
  next.constraints.max_agent_count = Math.min(next.constraints.max_agent_count, 3);

  const validated = validateGenomeConfig(next);
  const hash = computeGenomeHash(validated);

  return {
    config: validated,
    hash,
    metadata: {
      operator,
      parent_ids: [parent.id],
      parameters: params,
      rationale,
      result_hash: hash,
      ...(diagnosis ? { diagnosis } : {}),
      ...(hypothesis ? { hypothesis } : {}),
    },
  };
}

/**
 * Compatible-field Crossover (Spec M10) with explicit conflict report.
 */
export function crossoverGenomes(
  parentA: AgentGenomeRecord,
  parentB: AgentGenomeRecord,
): MutationResult {
  const child = structuredClone(parentA.config);
  const conflictReport: string[] = [];

  // Combine skills (union, deduplicated)
  child.skills = Array.from(new Set([...parentA.config.skills, ...parentB.config.skills])).slice(0, 32);

  // Combine safe tools (union of allowlists, union of denylists for safety)
  child.tools.allowlist = Array.from(
    new Set([...parentA.config.tools.allowlist, ...parentB.config.tools.allowlist]),
  ).slice(0, 32);
  child.tools.denylist = Array.from(
    new Set([...parentA.config.tools.denylist, ...parentB.config.tools.denylist]),
  );

  // Strategy: adopt parentB's planning/review if stricter
  if (parentB.config.strategy.planning === 'explicit') {
    child.strategy.planning = 'explicit';
  }
  if (parentB.config.strategy.review === 'required') {
    child.strategy.review = 'required';
  }

  // Prompt: merge instructions if distinct
  const instrA = parentA.config.prompt.system_instructions ?? '';
  const instrB = parentB.config.prompt.system_instructions ?? '';
  if (instrB && instrB !== instrA) {
    child.prompt.system_instructions = `${instrA}\n${instrB}`.trim().slice(0, 16000);
    child.prompt.template_hash = `sha256:${sha256(child.prompt.system_instructions).slice(0, 16)}`;
  }

  // Detect incompatible topology or provider conflicts
  if (parentA.config.topology.type !== parentB.config.topology.type) {
    conflictReport.push(
      `Topology conflict: kept parentA (${parentA.config.topology.type}) over parentB (${parentB.config.topology.type})`,
    );
  }
  if (parentA.config.model.provider !== parentB.config.model.provider) {
    conflictReport.push(
      `Provider conflict: kept parentA (${parentA.config.model.provider}) over parentB (${parentB.config.model.provider})`,
    );
  }

  // Keep conservative constraints (min timeout, min budget if both set)
  child.constraints.timeout_seconds = Math.min(
    parentA.config.constraints.timeout_seconds,
    parentB.config.constraints.timeout_seconds,
  );
  if (parentA.config.constraints.budget_limit !== null && parentB.config.constraints.budget_limit !== null) {
    child.constraints.budget_limit = Math.min(
      parentA.config.constraints.budget_limit,
      parentB.config.constraints.budget_limit,
    );
  }

  child.identity.name = `${parentA.name}-x-${parentB.name}`.slice(0, 100);
  child.identity.description = `Crossover of ${parentA.name}@v${parentA.version} and ${parentB.name}@v${parentB.version}`;

  const validated = validateGenomeConfig(child);
  const hash = computeGenomeHash(validated);

  return {
    config: validated,
    hash,
    metadata: {
      operator: 'crossover',
      parent_ids: [parentA.id, parentB.id],
      parameters: {
        parentA: parentA.id,
        parentB: parentB.id,
      },
      rationale: `Combined compatible strategy, skills, prompt guidance, and tool allowlists from two parent genomes.`,
      result_hash: hash,
      conflict_report: conflictReport,
    },
  };
}
