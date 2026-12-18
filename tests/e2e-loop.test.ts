import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createOrcaServer } from '../apps/api/src/server.js';
import { ensureBugfixFixtureRepo } from '../experiments/fixture-factory.js';

describe('E2E: Parallel Worktree Experiment, Evolution, Verification, Promotion & Export', () => {
  it('executes the complete Alpha 0.1 closed loop via Fastify API', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-e2e-'));
    const ctx = await createOrcaServer({
      rootDir: tmpDir,
      dataDir: path.join(tmpDir, 'data'),
      dbPath: path.join(tmpDir, 'data', 'e2e.db'),
      artifactsDir: path.join(tmpDir, 'artifacts'),
      worktreesDir: path.join(tmpDir, 'worktrees'),
      runtime: { codexBinary: 'codex', preferMockAdapter: true },
    });

    try {
      const genomes = ctx.seedDefaultGenomes();
      expect(genomes.length).toBeGreaterThanOrEqual(4);

      const single = genomes.find((g) => g.config.topology.type === 'single')!;
      const coderReviewer = genomes.find((g) => g.config.topology.type === 'coder_reviewer')!;

      const fixtureRepo = ensureBugfixFixtureRepo(path.join(tmpDir, 'fixture-repo'));

      // 1. Create Task via API
      const taskRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/tasks',
        payload: {
          title: 'Fix discount bug',
          description: 'Ensure discount subtracts properly and boundary cases pass hidden tests.',
          repo_path: fixtureRepo,
          acceptance: {
            test_command: 'node --test test/public.test.js',
            hidden_test_command: 'node --test test/hidden.test.js',
            required_checks: ['unit_tests'],
          },
        },
      });
      expect(taskRes.statusCode).toBe(201);
      const task = taskRes.json();

      // 2. Create Experiment comparing 2 distinct Genomes with 2 replicates
      const expRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/experiments',
        payload: {
          name: 'E2E Bug Fix Comparison',
          hypothesis: 'Coder-Reviewer outperforms Single on hidden boundary tests.',
          task_ids: [task.id],
          genome_ids: [single.id, coderReviewer.id],
          replicates: 2,
        },
      });
      expect(expRes.statusCode).toBe(201);
      const exp = expRes.json();

      // 3. Start Experiment and await completion
      const startRes = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/experiments/${exp.id}/start`,
        payload: { await: true },
      });
      expect(startRes.statusCode).toBe(202);
      const started = startRes.json();
      expect(started.runs).toHaveLength(4);

      // Verify isolated worktrees & distinct branches
      const worktrees = new Set(started.runs.map((r: any) => r.worktree_path));
      expect(worktrees.size).toBe(4);

      // Verify no fabricated provider usage
      for (const r of started.runs) {
        expect(r.usage.source).toBe('unknown');
        expect(r.usage.total_tokens).toBeNull();
      }

      // Check experiment summary: Coder-Reviewer passes hard gates (including hidden tests), Single fails hidden tests
      const sumRes = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/experiments/${exp.id}`,
      });
      expect(sumRes.statusCode).toBe(200);
      const summary = sumRes.json();
      const crCandidate = summary.candidates.find((c: any) => c.genome_id === coderReviewer.id);
      const singleCandidate = summary.candidates.find((c: any) => c.genome_id === single.id);
      expect(crCandidate.hard_gate_pass_rate).toBe(1);
      expect(singleCandidate.hard_gate_pass_rate).toBe(0);
      expect(crCandidate.pareto_rank).toBe(1);

      // 4. Evolve next generation
      const evoRes = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/experiments/${exp.id}/evolve`,
        payload: { elite_count: 2, operators: ['prompt_refinement'], include_crossover: false },
      });
      expect(evoRes.statusCode).toBe(201);
      const evolved = evoRes.json();
      expect(evolved.generation.index).toBe(1);
      expect(evolved.offspring.length).toBeGreaterThan(0);

      // 5. Independent verification of mutated Single candidate (now has edge-case prompt refinement!)
      const mutatedSingle = evolved.offspring.find((o: any) => o.parent_ids.includes(single.id));
      expect(mutatedSingle).toBeDefined();

      const verifyRes = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/experiments/${exp.id}/start`,
        payload: { await: true, genome_ids: [mutatedSingle.id] },
      });
      expect(verifyRes.statusCode).toBe(202);
      const verifiedRuns = verifyRes.json().runs;
      expect(verifiedRuns).toHaveLength(2);
      for (const vr of verifiedRuns) {
        expect(vr.status).toBe('SUCCEEDED');
      }

      // 6. Request Promotion & Human Approval
      const promoRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/promotions',
        payload: {
          genome_id: mutatedSingle.id,
          experiment_id: exp.id,
          baseline_genome_id: single.id,
          required_replicates: 2,
        },
      });
      expect(promoRes.statusCode).toBe(201);
      const promo = promoRes.json();
      expect(promo.gate_result.eligible).toBe(true);
      expect(promo.status).toBe('pending_approval');

      const approveRes = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/promotions/${promo.id}/approve`,
        payload: { approved_by: 'test-reviewer' },
      });
      expect(approveRes.statusCode).toBe(200);
      expect(approveRes.json().status).toBe('approved');

      // 7. Export JSON, CSV, and Markdown reports
      for (const format of ['json', 'csv', 'markdown'] as const) {
        const expOut = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/experiments/${exp.id}/export?format=${format}`,
        });
        expect(expOut.statusCode).toBe(200);
        expect(expOut.body.length).toBeGreaterThan(50);
      }
    } finally {
      await ctx.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
