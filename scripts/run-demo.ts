import fs from 'node:fs';
import path from 'node:path';
import { createOrcaServer } from '../apps/api/src/server.js';
import { ensureBugfixFixtureRepo } from '../experiments/fixture-factory.js';
import { generateId, nowIso } from '@orca-genesis/shared';
import { EVALUATOR_VERSION } from '@orca-genesis/evaluation';

/**
 * Alpha 0.1 End-to-End Demo Script (Spec Section 14.3):
 * 1. Prepare a real Bug Fix repo with public + hidden tests
 * 2. Run 2 distinct Genomes (Single vs Coder-Reviewer) in parallel isolated Git Worktrees
 * 3. Evaluate deterministic tests + hidden tests + blind judge
 * 4. Evolve next generation via Pareto selection + constrained mutation
 * 5. Independently verify mutated candidate on 2 replicates
 * 6. Request & approve Promotion and export JSON/CSV/Markdown reports
 */
async function main() {
  const ctx = await createOrcaServer({
    runtime: { codexBinary: 'codex', preferMockAdapter: true },
  });
  const genomes = ctx.seedDefaultGenomes();
  const single = genomes.find((g) => g.config.topology.type === 'single')!;
  const coderReviewer = genomes.find((g) => g.config.topology.type === 'coder_reviewer')!;

  const fixtureRepo = ensureBugfixFixtureRepo(
    path.join(ctx.config.dataDir, 'fixtures', 'discount-repo'),
  );

  const now = nowIso();
  const task = ctx.repo.createTask({
    id: generateId('task'),
    title: 'Fix discount & tax calculation bug',
    description: 'Fix calculateFinalPrice so discounts subtract properly and edge cases pass hidden tests.',
    category: 'bug_fix',
    input_json: {},
    acceptance: {
      test_command: 'node --test test/public.test.js',
      hidden_test_command: 'node --test test/hidden.test.js',
      required_checks: ['unit_tests'],
    },
    repo_path: fixtureRepo,
    base_ref: 'HEAD',
    budget: {
      timeout_seconds: 120,
      max_agents: 2,
      max_iterations: 5,
      max_tool_calls: 60,
      platform_budget_units: 150,
    },
    status: 'READY',
    created_at: now,
    updated_at: now,
  });

  const exp = ctx.repo.createExperiment({
    id: generateId('exp'),
    name: 'Alpha 0.1 Demo — Single vs Coder-Reviewer & Evolution',
    hypothesis: 'H1/H3: Multi-agent review and prompt/strategy mutation improve hidden-test pass rate.',
    dataset_id: 'alpha-starter-v0.1',
    task_ids: [task.id],
    genome_ids: [single.id, coderReviewer.id],
    replicates: 2,
    evaluator_version: EVALUATOR_VERSION,
    budget: task.budget,
    status: 'draft',
    created_at: now,
    updated_at: now,
  });

  console.log(`\n[1/5] Starting parallel experiment ${exp.id} across 2 genomes x 2 replicates...`);
  const runRes = await ctx.evolution.startExperiment(exp.id, { awaitCompletion: true });
  for (const r of runRes.runs) {
    const ev = ctx.repo.getEvaluationByRun(r.id);
    console.log(
      `  Run ${r.id} | genome=${r.genome_id} | status=${r.status} | hard_gate=${ev?.metrics.hard_gate_passed} | quality=${ev?.metrics.quality}`,
    );
  }

  console.log('\n[2/5] Running Pareto selection & constrained mutation...');
  const evoRes = ctx.evolution.evolveExperiment(exp.id, {
    eliteCount: 2,
    operators: ['prompt_refinement'],
    includeCrossover: false,
  });
  console.log(`  Generation ${evoRes.generation.index} created; offspring=${evoRes.offspring.length}`);

  if (evoRes.offspring.length > 0) {
    console.log('\n[3/5] Running independent verification on evolved candidate(s)...');
    const verifRes = await ctx.evolution.startExperiment(exp.id, {
      awaitCompletion: true,
      genomeIdsOverride: evoRes.offspring.map((o) => o.id),
      generationId: evoRes.generation.id,
    });
    for (const r of verifRes.runs) {
      const ev = ctx.repo.getEvaluationByRun(r.id);
      console.log(
        `  Verify ${r.id} | genome=${r.genome_id} | status=${r.status} | hard_gate=${ev?.metrics.hard_gate_passed} | quality=${ev?.metrics.quality}`,
      );
    }

    console.log('\n[4/5] Evaluating Promotion gate (human-governed)...');
    const candidate = evoRes.offspring[0]!;
    const promo = ctx.evolution.requestPromotion({
      genomeId: candidate.id,
      experimentId: exp.id,
      baselineGenomeId: single.id,
      requiredReplicates: 2,
    });
    console.log(`  Promotion ${promo.id} | eligible=${promo.gate_result.eligible} | status=${promo.status}`);
    if (promo.gate_result.eligible) {
      const approved = ctx.evolution.approvePromotion(promo.id, 'demo-operator', 'Verified on hidden tests');
      console.log(`  Approved by ${approved.approved_by} -> status=${approved.status}`);
    }
  }

  console.log('\n[5/5] Exporting Markdown, CSV, and JSON reports to artifacts/exports/...');
  const exportDir = path.join(ctx.config.artifactsDir, 'exports');
  fs.mkdirSync(exportDir, { recursive: true });
  fs.writeFileSync(path.join(exportDir, `${exp.id}.md`), ctx.evolution.exportExperimentReport(exp.id, 'markdown'));
  fs.writeFileSync(path.join(exportDir, `${exp.id}.csv`), ctx.evolution.exportExperimentReport(exp.id, 'csv'));
  fs.writeFileSync(path.join(exportDir, `${exp.id}.json`), ctx.evolution.exportExperimentReport(exp.id, 'json'));
  console.log(`  Reports saved to ${exportDir}`);

  await ctx.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
