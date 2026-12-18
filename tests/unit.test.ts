import { describe, expect, it } from 'vitest';
import {
  assertRunTransition,
  canTransitionRunStatus,
  type AgentGenomeRecord,
} from '@orca-genesis/domain';
import {
  computeGenomeHash,
  crossoverGenomes,
  diffGenomes,
  GENOME_TEMPLATES,
  mutateGenome,
  validateGenomeConfig,
} from '@orca-genesis/genome';
import { evaluateBudgetStatus, validateTaskCreation } from '@orca-genesis/orchestration';
import { computeParetoRanks, selectPopulation, type CandidateObjectiveVector } from '@orca-genesis/evolution';
import { redactSecrets, redactString, resolveSafePath } from '@orca-genesis/shared';

describe('Unit: Genome Engine (M10)', () => {
  it('produces stable canonical SHA-256 hashes regardless of key order', () => {
    const a = validateGenomeConfig(GENOME_TEMPLATES.single);
    const b = validateGenomeConfig(JSON.parse(JSON.stringify(GENOME_TEMPLATES.single)));
    expect(computeGenomeHash(a)).toBe(computeGenomeHash(b));
  });

  it('mutates Genome within safety bounds and records diff & lineage', () => {
    const baseCfg = validateGenomeConfig(GENOME_TEMPLATES.single);
    const parent: AgentGenomeRecord = {
      id: 'genm_parent',
      name: baseCfg.identity.name,
      version: 1,
      parent_ids: [],
      schema_version: '1.0',
      config: baseCfg,
      hash: computeGenomeHash(baseCfg),
      status: 'active',
      mutation_meta: null,
      created_at: new Date().toISOString(),
    };

    const res = mutateGenome(parent, { operator: 'prompt_refinement' });
    expect(res.hash).not.toBe(parent.hash);
    expect(res.metadata.parent_ids).toEqual(['genm_parent']);
    expect(res.metadata.operator).toBe('prompt_refinement');
    const diffs = diffGenomes(parent.config, res.config);
    expect(diffs.length).toBeGreaterThan(0);
  });

  it('performs compatible crossover and reports topology conflicts', () => {
    const cfgA = validateGenomeConfig(GENOME_TEMPLATES.single);
    const cfgB = validateGenomeConfig(GENOME_TEMPLATES['coder-reviewer']);
    const parentA: AgentGenomeRecord = {
      id: 'genm_a',
      name: cfgA.identity.name,
      version: 1,
      parent_ids: [],
      schema_version: '1.0',
      config: cfgA,
      hash: computeGenomeHash(cfgA),
      status: 'active',
      mutation_meta: null,
      created_at: new Date().toISOString(),
    };
    const parentB: AgentGenomeRecord = {
      id: 'genm_b',
      name: cfgB.identity.name,
      version: 1,
      parent_ids: [],
      schema_version: '1.0',
      config: cfgB,
      hash: computeGenomeHash(cfgB),
      status: 'active',
      mutation_meta: null,
      created_at: new Date().toISOString(),
    };

    const child = crossoverGenomes(parentA, parentB);
    expect(child.metadata.parent_ids).toEqual(['genm_a', 'genm_b']);
    expect(child.metadata.conflict_report?.length).toBeGreaterThan(0);
    expect(child.config.skills).toContain('code-review');
  });
});

describe('Unit: Run State Machine & Budget Guard', () => {
  it('allows valid lifecycle transitions and rejects illegal ones', () => {
    expect(canTransitionRunStatus('QUEUED', 'STARTING')).toBe(true);
    expect(canTransitionRunStatus('RUNNING', 'EVALUATING')).toBe(true);
    expect(canTransitionRunStatus('SUCCEEDED', 'RUNNING')).toBe(false);
    expect(() => assertRunTransition('DRAFT', 'SUCCEEDED')).toThrow(/Invalid run state transition/);
  });

  it('evaluates 80% / 95% / 100% budget guard thresholds', () => {
    expect(evaluateBudgetStatus(50, 100).level).toBe('ok');
    expect(evaluateBudgetStatus(80, 100).level).toBe('warning');
    expect(evaluateBudgetStatus(95, 100).level).toBe('stop_noncritical');
    expect(evaluateBudgetStatus(100, 100).level).toBe('exceeded');
    expect(evaluateBudgetStatus(500, null).level).toBe('ok');
  });

  it('rejects tasks missing required acceptance criteria', () => {
    const res = validateTaskCreation({ title: 'Test', description: 'Desc', repo_path: '/tmp/repo' });
    expect(res.valid).toBe(false);
    expect(res.missingFields.some((f) => f.startsWith('acceptance'))).toBe(true);
  });
});

describe('Unit: Multi-Objective Pareto & Selection (M12)', () => {
  it('ranks non-dominated candidates as Rank 1 and preserves topology diversity', () => {
    const candidates: CandidateObjectiveVector[] = [
      {
        genome_id: 'g_fast',
        genome_hash: 'h1',
        parent_ids: [],
        topology: 'single',
        sample_size: 2,
        avg_quality: 0.85,
        std_quality: 0.01,
        avg_reliability: 1,
        avg_speed_ms: 1000,
        avg_speed_score: 0.98,
        avg_tool_efficiency: 0.95,
        avg_maintainability: 0.8,
        hard_gate_pass_rate: 1,
      },
      {
        genome_id: 'g_quality',
        genome_hash: 'h2',
        parent_ids: [],
        topology: 'coder_reviewer',
        sample_size: 2,
        avg_quality: 0.96,
        std_quality: 0.01,
        avg_reliability: 1,
        avg_speed_ms: 4000,
        avg_speed_score: 0.85,
        avg_tool_efficiency: 0.82,
        avg_maintainability: 0.94,
        hard_gate_pass_rate: 1,
      },
      {
        genome_id: 'g_failed',
        genome_hash: 'h3',
        parent_ids: [],
        topology: 'supervisor',
        sample_size: 2,
        avg_quality: 0.4,
        std_quality: 0.05,
        avg_reliability: 0,
        avg_speed_ms: 5000,
        avg_speed_score: 0.7,
        avg_tool_efficiency: 0.6,
        avg_maintainability: 0.7,
        hard_gate_pass_rate: 0,
      },
    ];

    const ranks = computeParetoRanks(candidates);
    expect(ranks.get('g_fast')).toBe(1);
    expect(ranks.get('g_quality')).toBe(1);
    expect(ranks.get('g_failed')).toBe(2);

    const selected = selectPopulation(candidates, { eliteCount: 2, preserveDiversity: true });
    expect(selected.find((s) => s.genome_id === 'g_fast')?.selected).toBe(true);
    expect(selected.find((s) => s.genome_id === 'g_quality')?.selected).toBe(true);
  });
});

describe('Unit: Redaction & Safe Path', () => {
  it('redacts API keys, tokens, and sensitive object keys', () => {
    const raw = 'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9 key=sk-1234567890abcdef123456';
    const safe = redactString(raw);
    expect(safe).not.toContain('sk-1234567890abcdef123456');
    expect(safe).not.toContain('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9');

    const obj = redactSecrets({ api_key: 'secret-val', nested: { token: 'abc', ok: 'visible' } });
    expect(obj.api_key).toBe('[REDACTED]');
    expect(obj.nested.token).toBe('[REDACTED]');
    expect(obj.nested.ok).toBe('visible');
  });

  it('blocks path traversal escaping root', () => {
    expect(() => resolveSafePath('/tmp/worktree-a', '../../etc/passwd')).toThrow(/Path traversal denied/);
  });
});
