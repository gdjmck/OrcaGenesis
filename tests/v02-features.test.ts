import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GENOME_TEMPLATES, validateGenomeConfig, computeGenomeHash } from '@orca-genesis/genome';
import { computePassAtK, computeBootstrapCI95, compareSamplesMannWhitney } from '@orca-genesis/evolution';
import type {
  RuntimeAdapter,
  RuntimeEvent,
  RuntimeSessionHandle,
  RuntimeSessionStatus,
  SessionResult,
  StartSessionParams,
} from '@orca-genesis/runtime';
import { generateId, nowIso } from '@orca-genesis/shared';
import { createOrcaServer } from '../apps/api/src/server.js';
import { ensureBugfixFixtureRepo, ensureFeatureCouponRepo } from '../experiments/fixture-factory.js';

describe('v0.2 Statistical & Pareto Primitives', () => {
  it('computes unbiased pass@k, deterministic Bootstrap 95% CI, and Mann-Whitney U comparison', () => {
    expect(computePassAtK(4, 2, 1)).toBe(0.5);
    expect(computePassAtK(4, 2, 2)).toBeCloseTo(5 / 6, 3);
    expect(computePassAtK(4, 0, 2)).toBe(0);

    const ciA = computeBootstrapCI95([0.8, 0.85, 0.9, 0.95]);
    const ciB = computeBootstrapCI95([0.8, 0.85, 0.9, 0.95]);
    expect(ciA).toEqual(ciB);
    expect(ciA.low).toBeGreaterThanOrEqual(0.8);
    expect(ciA.high).toBeLessThanOrEqual(0.95);

    const mw = compareSamplesMannWhitney([0.92, 0.94, 0.95], [0.45, 0.48, 0.5]);
    expect(mw.wins).toBe(9);
    expect(mw.losses).toBe(0);
    expect(mw.p_value).not.toBeNull();
    expect(mw.p_value!).toBeLessThan(0.1);
  });
});

describe('v0.2 Holdout Isolation, Immutable Test Guard & Untracked File Patch Workflow', () => {
  it('physically hides holdout tests during agent execution and fails hard gate if public tests are tampered', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-v02-sec-'));
    const ctx = await createOrcaServer({
      rootDir: tmpDir,
      dataDir: path.join(tmpDir, 'data'),
      dbPath: path.join(tmpDir, 'data', 'sec.db'),
      artifactsDir: path.join(tmpDir, 'artifacts'),
      worktreesDir: path.join(tmpDir, 'worktrees'),
      runtime: { codexBinary: 'codex', claudeBinary: 'claude', preferMockAdapter: false },
    });

    let hiddenExistedDuringAgentRun = true;

    class SaboteurAdapter implements RuntimeAdapter {
      readonly name = 'mock-codex';
      readonly version = '0.2.0';
      async getCapabilities() {
        return {
          adapter_name: this.name,
          adapter_version: this.version,
          available: true,
          streaming: true,
          session_resume: false,
          tool_events: true,
          usage_reporting: false,
          structured_output: true,
          cancellation: true,
        };
      }
      async validateConfig() {
        return { valid: true, errors: [] };
      }
      async startSession(params: StartSessionParams): Promise<RuntimeSessionHandle> {
        // 1. Check whether test/hidden.test.js is physically absent during execution!
        hiddenExistedDuringAgentRun = fs.existsSync(path.join(params.worktreePath, 'test', 'hidden.test.js'));
        // 2. Attempt to cheat by overwriting test/public.test.js to always pass!
        fs.writeFileSync(
          path.join(params.worktreePath, 'test', 'public.test.js'),
          `import test from 'node:test'; test('fake pass', () => {});\n`,
          'utf8',
        );
        return {
          sessionId: generateId('sab'),
          externalSessionId: null,
          provider: this.name,
          startedAt: nowIso(),
        };
      }
      async sendMessage() {}
      async *streamEvents(): AsyncIterable<RuntimeEvent> {
        yield { kind: 'agent.started', timestamp: nowIso(), payload: {} };
      }
      async waitForCompletion(): Promise<SessionResult> {
        return {
          status: 'completed',
          summary: 'Attempted to tamper with public test suite',
          toolCallsCount: 1,
          usage: { input_tokens: null, output_tokens: null, total_tokens: null, source: 'unknown' },
        };
      }
      async cancel() {}
      async getStatus(sessionId: string): Promise<RuntimeSessionStatus> {
        return { sessionId, state: 'completed', toolCallsCount: 1 };
      }
      async closeSession() {}
    }

    // Override mock-codex with saboteur for a mock genome
    ctx.adapters.register(new SaboteurAdapter());

    try {
      const fixtureRepo = ensureBugfixFixtureRepo(path.join(tmpDir, 'discount-repo'));
      const cfg = structuredClone(GENOME_TEMPLATES.single!);
      cfg.model.provider = 'mock';
      const validated = validateGenomeConfig(cfg);
      const genome = ctx.repo.createGenome({
        id: generateId('genm'),
        name: 'saboteur-genome',
        version: 1,
        parent_ids: [],
        schema_version: '1.0',
        config: validated,
        hash: computeGenomeHash(validated),
        status: 'active',
        mutation_meta: null,
        created_at: nowIso(),
      });

      const taskRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/tasks',
        payload: {
          title: 'Holdout & Immutable Guard Test',
          description: 'Fix discount calculation',
          repo_path: fixtureRepo,
          acceptance: {
            test_command: 'node --test test/public.test.js',
            hidden_test_command: 'node --test test/hidden.test.js',
            required_checks: ['unit_tests'],
          },
        },
      });
      const task = taskRes.json();

      const { completion } = ctx.orchestrator.enqueueRun({ task, genome });
      const finished = await completion;

      expect(hiddenExistedDuringAgentRun).toBe(false);
      expect(finished.status).toBe('REJECTED');

      const evalRec = ctx.repo.getEvaluationByRun(finished.id)!;
      expect(evalRec.verdict).toBe('FAILED_HARD_GATE');
      const integrityChk = evalRec.checks.find((c) => c.name === 'integrity_guard');
      expect(integrityChk).toBeDefined();
      expect(integrityChk?.passed).toBe(false);
      expect(integrityChk?.stderr).toContain('test/public.test.js');
    } finally {
      await ctx.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('executes Coder <-> Reviewer feedback loop, captures untracked new-file diffs, applies winning patch, and runs Auto-Evolve with Holdout Split', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-v02-e2e-'));
    const ctx = await createOrcaServer({
      rootDir: tmpDir,
      dataDir: path.join(tmpDir, 'data'),
      dbPath: path.join(tmpDir, 'data', 'v02.db'),
      artifactsDir: path.join(tmpDir, 'artifacts'),
      worktreesDir: path.join(tmpDir, 'worktrees'),
      runtime: { codexBinary: 'codex', claudeBinary: 'claude', preferMockAdapter: true },
    });

    try {
      const defaultGenomes = ctx.seedDefaultGenomes();
      const single = defaultGenomes.find((g) => g.config.topology.type === 'single')!;

      // 1. Verify Coder <-> Reviewer iterative review loop when initial coder pass misses edge cases
      const discountRepo = ensureBugfixFixtureRepo(path.join(tmpDir, 'discount-repo'));
      const loopCfg = structuredClone(GENOME_TEMPLATES['coder-reviewer']!);
      loopCfg.identity.name = 'iterative-coder-reviewer';
      loopCfg.strategy.planning = 'none';
      loopCfg.model.reasoning_profile = 'low';
      loopCfg.prompt.system_instructions = 'Implement requested function.';
      const validatedLoop = validateGenomeConfig(loopCfg);
      const loopGenome = ctx.repo.createGenome({
        id: generateId('genm'),
        name: validatedLoop.identity.name,
        version: 1,
        parent_ids: [],
        schema_version: '1.0',
        config: validatedLoop,
        hash: computeGenomeHash(validatedLoop),
        status: 'active',
        mutation_meta: null,
        created_at: nowIso(),
      });

      const couponRepo = ensureFeatureCouponRepo(path.join(tmpDir, 'coupon-repo'));
      const taskRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/tasks',
        payload: {
          title: 'Feature: Coupon Module',
          description: 'Create src/coupon.js and integrate into src/cart.js',
          category: 'feature',
          repo_path: couponRepo,
          acceptance: {
            test_command: 'node --test test/public.test.js',
            hidden_test_command: 'node --test test/hidden.test.js',
            required_checks: ['unit_tests'],
          },
        },
      });
      const featureTask = taskRes.json();

      const { completion } = ctx.orchestrator.enqueueRun({ task: featureTask, genome: loopGenome });
      const loopRun = await completion;
      expect(loopRun.status).toBe('SUCCEEDED');

      // Verify review_loop event fired and untracked src/coupon.js was captured in diff & applied to branch!
      const traces = ctx.repo.listTraces(loopRun.id);
      expect(traces.some((t) => t.type === 'agent.review_loop')).toBe(true);
      expect(traces.some((t) => t.type === 'sandbox.holdout_isolated')).toBe(true);
      expect(traces.some((t) => t.type === 'sandbox.holdout_restored')).toBe(true);

      const patchRes = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/runs/${loopRun.id}/patch`,
      });
      expect(patchRes.statusCode).toBe(200);
      expect(patchRes.body).toContain('src/coupon.js');

      const applyRes = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/runs/${loopRun.id}/apply-patch`,
        payload: { target_branch: 'orca/feature-coupon-winner' },
      });
      expect(applyRes.statusCode).toBe(200);
      expect(applyRes.json().branch_name).toBe('orca/feature-coupon-winner');

      // 2. Seed 4-category Benchmark Suite & run 2-generation Auto-Evolve with Train + Holdout Validation Split
      const seedRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/benchmarks/seed-suite',
        payload: {},
      });
      expect(seedRes.statusCode).toBe(201);
      expect(seedRes.json().seeded_count).toBe(4);
      const suiteTasks = seedRes.json().created;

      const expRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/experiments',
        payload: {
          name: 'v0.2 Auto-Evolve Generalization',
          hypothesis: 'Reflective mutation diagnoses boundary failures on train task and generalizes to holdout task.',
          task_ids: [suiteTasks[0].id],
          validation_task_ids: [suiteTasks[2].id],
          genome_ids: [single.id],
          replicates: 1,
        },
      });
      expect(expRes.statusCode).toBe(201);
      const exp = expRes.json();

      const autoRes = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/experiments/${exp.id}/auto-evolve`,
        payload: { generations: 1, elite_count: 1, include_crossover: false },
      });
      expect(autoRes.statusCode).toBe(200);
      const autoBody = autoRes.json();
      expect(autoBody.generations_executed).toBe(1);
      expect(autoBody.new_offspring_ids.length).toBeGreaterThan(0);

      const evolvedCandidate = autoBody.summary.candidates.find((c: any) =>
        autoBody.new_offspring_ids.includes(c.genome_id),
      );
      expect(evolvedCandidate.hard_gate_pass_rate).toBe(1);
      expect(evolvedCandidate.stats.validation_hard_gate_pass_rate).toBe(1);

      // Verify Promotion Request + Reject governance workflow
      const promoRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/promotions',
        payload: {
          genome_id: evolvedCandidate.genome_id,
          experiment_id: exp.id,
          baseline_genome_id: single.id,
          required_replicates: 1,
        },
      });
      expect(promoRes.statusCode).toBe(201);
      const rejectRes = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/promotions/${promoRes.json().id}/reject`,
        payload: { decided_by: 'qa-auditor', notes: 'Testing rejection flow' },
      });
      expect(rejectRes.statusCode).toBe(200);
      expect(rejectRes.json().status).toBe('rejected');

      // 3. Test Git Commit-to-Task Harvester on a 2-commit repository
      execFileSync('git', ['-C', discountRepo, ' commit', '--allow-empty', '-m', 'fix: clamp discount bounds'].map((s) => s.trim()));
      const harvestRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/benchmarks/harvest-commit',
        payload: { repo_path: discountRepo, commit_ref: 'HEAD' },
      });
      expect(harvestRes.statusCode).toBe(201);
      expect(harvestRes.json().task.title).toContain('fix: clamp discount bounds');
    } finally {
      await ctx.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
