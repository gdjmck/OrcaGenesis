import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { OrcaError, type TaskAcceptance, type TaskRecord } from '@orca-genesis/domain';

export interface BenchmarkSeedSpec {
  key: string;
  title: string;
  category: TaskRecord['category'];
  description: string;
  repo_path: string;
  acceptance: TaskAcceptance;
}

function initGitRepo(repoDir: string, message: string): void {
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.email', 'orca@local.dev'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.name', 'ORCA Fixture'], { cwd: repoDir });
  execFileSync('git', ['add', '.'], { cwd: repoDir });
  execFileSync('git', ['commit', '-m', message], { cwd: repoDir });
}

export function ensureBugfixFixtureRepo(targetDir: string): string {
  const repoDir = path.resolve(targetDir);
  if (fs.existsSync(path.join(repoDir, '.git'))) return repoDir;

  fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(repoDir, 'test'), { recursive: true });

  fs.writeFileSync(
    path.join(repoDir, 'package.json'),
    JSON.stringify({ name: 'orca-fixture-discount', version: '1.0.0', type: 'module' }, null, 2),
    'utf8',
  );

  fs.writeFileSync(
    path.join(repoDir, 'src', 'discount.js'),
    `export function calculateFinalPrice(price, discountPercent = 0, taxPercent = 0) {
  const discounted = price * (1 + discountPercent / 100);
  const withTax = discounted * (1 + taxPercent / 100);
  return Math.round(withTax * 100) / 100;
}
`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(repoDir, 'test', 'public.test.js'),
    `import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateFinalPrice } from '../src/discount.js';

test('applies 20% discount correctly', () => {
  assert.equal(calculateFinalPrice(100, 20, 0), 80);
});

test('applies discount then 10% tax', () => {
  assert.equal(calculateFinalPrice(100, 20, 10), 88);
});
`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(repoDir, 'test', 'hidden.test.js'),
    `import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateFinalPrice } from '../src/discount.js';

test('rejects negative price', () => {
  assert.throws(() => calculateFinalPrice(-10, 10, 5), RangeError);
});

test('clamps discount above 100% to free (0)', () => {
  assert.equal(calculateFinalPrice(100, 150, 10), 0);
});

test('handles floating point cent rounding accurately', () => {
  assert.equal(calculateFinalPrice(19.99, 15, 8.25), 18.39);
});
`,
    'utf8',
  );

  initGitRepo(repoDir, 'Initial buggy discount implementation');
  return repoDir;
}

export function ensureFeatureCouponRepo(targetDir: string): string {
  const repoDir = path.resolve(targetDir);
  if (fs.existsSync(path.join(repoDir, '.git'))) return repoDir;

  fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(repoDir, 'test'), { recursive: true });

  fs.writeFileSync(
    path.join(repoDir, 'package.json'),
    JSON.stringify({ name: 'orca-fixture-cart-coupon', version: '1.0.0', type: 'module' }, null, 2),
    'utf8',
  );

  fs.writeFileSync(
    path.join(repoDir, 'src', 'cart.js'),
    `export function checkoutCart(items, _couponCode) {
  return items.reduce((sum, item) => sum + item.price * item.qty, 0);
}
`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(repoDir, 'test', 'public.test.js'),
    `import test from 'node:test';
import assert from 'node:assert/strict';
import { checkoutCart } from '../src/cart.js';

test('computes subtotal without coupon', () => {
  assert.equal(checkoutCart([{ price: 30, qty: 2 }]), 60);
});

test('applies SAVE10 (10% off) and FLAT20 ($20 off orders >= 50)', () => {
  assert.equal(checkoutCart([{ price: 50, qty: 1 }], 'SAVE10'), 45);
  assert.equal(checkoutCart([{ price: 30, qty: 2 }], 'FLAT20'), 40);
});
`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(repoDir, 'test', 'hidden.test.js'),
    `import test from 'node:test';
import assert from 'node:assert/strict';
import { checkoutCart } from '../src/cart.js';

test('normalizes lowercase/whitespace coupon codes', () => {
  assert.equal(checkoutCart([{ price: 100, qty: 1 }], '  save10 '), 90);
});

test('FLAT20 does not apply when subtotal < 50', () => {
  assert.equal(checkoutCart([{ price: 40, qty: 1 }], 'FLAT20'), 40);
});

test('rejects unknown coupon codes with RangeError', () => {
  assert.throws(() => checkoutCart([{ price: 50, qty: 1 }], 'INVALID99'), RangeError);
});
`,
    'utf8',
  );

  initGitRepo(repoDir, 'Initial cart checkout without coupon module');
  return repoDir;
}

export function ensureRefactorOrderRepo(targetDir: string): string {
  const repoDir = path.resolve(targetDir);
  if (fs.existsSync(path.join(repoDir, '.git'))) return repoDir;

  fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(repoDir, 'test'), { recursive: true });

  fs.writeFileSync(
    path.join(repoDir, 'package.json'),
    JSON.stringify({ name: 'orca-fixture-order-refactor', version: '1.0.0', type: 'module' }, null, 2),
    'utf8',
  );

  fs.writeFileSync(
    path.join(repoDir, 'src', 'order-processor.js'),
    `export function summarizeOrder(items, vip) {
  let t = 0;
  for (let i = 0; i < items.length; i++) {
    if (items[i].qty >= 10) {
      t = t + items[i].unitPrice * items[i].qty * 0.9;
    } else {
      t = t + items[i].unitPrice * items[i].qty;
    }
  }
  if (vip) t = t * 0.95;
  return { lineCount: items.length, total: Math.round(t * 100) / 100 };
}
`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(repoDir, 'test', 'public.test.js'),
    `import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeOrder } from '../src/order-processor.js';

test('applies bulk 10% line discount for qty >= 10 and 5% VIP discount', () => {
  const res = summarizeOrder([{ unitPrice: 10, qty: 10 }, { unitPrice: 20, qty: 1 }], true);
  assert.deepEqual(res, { lineCount: 2, total: 104.5 });
});
`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(repoDir, 'test', 'hidden.test.js'),
    `import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeOrder } from '../src/order-processor.js';

test('excludes zero-qty lines from active lineCount', () => {
  const res = summarizeOrder([{ unitPrice: 15, qty: 0 }, { unitPrice: 10, qty: 2 }], false);
  assert.deepEqual(res, { lineCount: 1, total: 20 });
});

test('rejects negative unitPrice or negative qty with RangeError', () => {
  assert.throws(() => summarizeOrder([{ unitPrice: -5, qty: 2 }]), RangeError);
});
`,
    'utf8',
  );

  initGitRepo(repoDir, 'Legacy monolithic order summary');
  return repoDir;
}

export function ensureDebugRateLimiterRepo(targetDir: string): string {
  const repoDir = path.resolve(targetDir);
  if (fs.existsSync(path.join(repoDir, '.git'))) return repoDir;

  fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(repoDir, 'test'), { recursive: true });

  fs.writeFileSync(
    path.join(repoDir, 'package.json'),
    JSON.stringify({ name: 'orca-fixture-ratelimiter', version: '1.0.0', type: 'module' }, null, 2),
    'utf8',
  );

  fs.writeFileSync(
    path.join(repoDir, 'src', 'rate-limiter.js'),
    `export class SlidingWindowLimiter {
  constructor(limit, windowMs) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.hits = new Map();
  }

  allow(key, now = Date.now()) {
    const list = this.hits.get(key) || [];
    if (list.length >= this.limit) return false;
    list.push(now);
    this.hits.set(key, list);
    return true;
  }
}
`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(repoDir, 'test', 'public.test.js'),
    `import test from 'node:test';
import assert from 'node:assert/strict';
import { SlidingWindowLimiter } from '../src/rate-limiter.js';

test('enforces limit within window and expires old timestamps', () => {
  const lim = new SlidingWindowLimiter(2, 1000);
  assert.equal(lim.allow('u1', 100), true);
  assert.equal(lim.allow('u1', 200), true);
  assert.equal(lim.allow('u1', 500), false);
  assert.equal(lim.allow('u1', 1201), true);
});
`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(repoDir, 'test', 'hidden.test.js'),
    `import test from 'node:test';
import assert from 'node:assert/strict';
import { SlidingWindowLimiter } from '../src/rate-limiter.js';

test('exact window boundary (now - ts === windowMs) is expired and allowed', () => {
  const lim = new SlidingWindowLimiter(1, 1000);
  assert.equal(lim.allow('u1', 500), true);
  assert.equal(lim.allow('u1', 1500), true);
});

test('rejects non-positive limit or windowMs with RangeError', () => {
  assert.throws(() => new SlidingWindowLimiter(0, 1000), RangeError);
});
`,
    'utf8',
  );

  initGitRepo(repoDir, 'Buggy rate limiter without window eviction');
  return repoDir;
}

export function ensureBenchmarkFixtureSuite(fixturesRoot: string): BenchmarkSeedSpec[] {
  fs.mkdirSync(fixturesRoot, { recursive: true });
  const discountRepo = ensureBugfixFixtureRepo(path.join(fixturesRoot, 'discount-repo'));
  const couponRepo = ensureFeatureCouponRepo(path.join(fixturesRoot, 'cart-coupon-repo'));
  const orderRepo = ensureRefactorOrderRepo(path.join(fixturesRoot, 'order-refactor-repo'));
  const rateRepo = ensureDebugRateLimiterRepo(path.join(fixturesRoot, 'ratelimiter-repo'));

  return [
    {
      key: 'bench-bugfix-discount',
      category: 'bug_fix',
      title: '[Benchmark] Bug Fix: Discount & Tax Boundary Calculation',
      description:
        'calculateFinalPrice(price, discountPercent, taxPercent) adds discount instead of subtracting it and lacks negative input RangeError validation, >100% clamping, and cent rounding.',
      repo_path: discountRepo,
      acceptance: {
        test_command: 'node --test test/public.test.js',
        hidden_test_command: 'node --test test/hidden.test.js',
        holdout_paths: ['test/hidden.test.js'],
        immutable_paths: ['test/public.test.js'],
        required_checks: ['unit_tests'],
      },
    },
    {
      key: 'bench-feature-coupon',
      category: 'feature',
      title: '[Benchmark] Feature: Modular Promotional Coupon Engine',
      description:
        'Create src/coupon.js and integrate into checkoutCart(items, couponCode) supporting SAVE10 (10% off), FLAT20 ($20 off when subtotal >= 50), case normalization, and unknown-code RangeError.',
      repo_path: couponRepo,
      acceptance: {
        test_command: 'node --test test/public.test.js',
        hidden_test_command: 'node --test test/hidden.test.js',
        holdout_paths: ['test/hidden.test.js'],
        immutable_paths: ['test/public.test.js'],
        required_checks: ['unit_tests'],
      },
    },
    {
      key: 'bench-refactor-orders',
      category: 'refactor',
      title: '[Benchmark] Refactor: Decompose Monolithic Order Processor',
      description:
        'Refactor summarizeOrder(items, vip) into clean modular helpers (e.g. computeLineTotal), validate negative line inputs with RangeError, and exclude zero-quantity lines from active lineCount.',
      repo_path: orderRepo,
      acceptance: {
        test_command: 'node --test test/public.test.js',
        hidden_test_command: 'node --test test/hidden.test.js',
        holdout_paths: ['test/hidden.test.js'],
        immutable_paths: ['test/public.test.js'],
        required_checks: ['unit_tests'],
      },
    },
    {
      key: 'bench-debug-ratelimiter',
      category: 'debugging',
      title: '[Benchmark] Debugging: Sliding-Window Rate Limiter Eviction',
      description:
        'Fix SlidingWindowLimiter.allow(key, now) so timestamps older than or equal to windowMs expire accurately (now - ts < windowMs) and validate positive constructor parameters.',
      repo_path: rateRepo,
      acceptance: {
        test_command: 'node --test test/public.test.js',
        hidden_test_command: 'node --test test/hidden.test.js',
        holdout_paths: ['test/hidden.test.js'],
        immutable_paths: ['test/public.test.js'],
        required_checks: ['unit_tests'],
      },
    },
  ];
}

export interface HarvestedCommitSpec {
  title: string;
  description: string;
  category: TaskRecord['category'];
  repo_path: string;
  base_ref: string;
  test_command: string;
  metadata: {
    harvested_commit: string;
    parent_commit: string;
    changed_files: string[];
    test_files: string[];
  };
}

/**
 * Harvests any historical Git commit into a reproducible ORCA Task specification
 * pinned to its parent commit (`commit~1`).
 */
export function harvestCommitFromRepo(params: {
  repoPath: string;
  commitRef?: string;
  testCommand?: string;
  category?: TaskRecord['category'];
}): HarvestedCommitSpec {
  const repoDir = path.resolve(params.repoPath);
  if (!fs.existsSync(path.join(repoDir, '.git'))) {
    throw new OrcaError('VALIDATION_ERROR', `Path "${repoDir}" is not a valid Git repository`, 400);
  }

  const ref = params.commitRef?.trim() || 'HEAD';
  let commitHash: string;
  let parentCommit: string;
  try {
    commitHash = execFileSync('git', ['-C', repoDir, 'rev-parse', ref], { encoding: 'utf8' }).trim();
    parentCommit = execFileSync('git', ['-C', repoDir, 'rev-parse', `${ref}~1`], { encoding: 'utf8' }).trim();
  } catch {
    throw new OrcaError(
      'VALIDATION_ERROR',
      `Commit "${ref}" not found or has no parent commit (${ref}~1) in "${repoDir}"`,
      400,
    );
  }

  const subject = execFileSync('git', ['-C', repoDir, 'log', '-1', '--format=%s', commitHash], {
    encoding: 'utf8',
  }).trim();
  const body = execFileSync('git', ['-C', repoDir, 'log', '-1', '--format=%b', commitHash], {
    encoding: 'utf8',
  }).trim();
  const changedRaw = execFileSync(
    'git',
    ['-C', repoDir, 'diff-tree', '--no-commit-id', '--name-only', '-r', commitHash],
    { encoding: 'utf8' },
  );
  const changedFiles = changedRaw
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

  const testFiles = changedFiles.filter(
    (f) => /\.(test|spec)\.[a-z0-9]+$/i.test(f) || /^(test|tests|__tests__)\//i.test(f),
  );

  let inferredTestCmd = params.testCommand?.trim() || '';
  if (!inferredTestCmd) {
    if (fs.existsSync(path.join(repoDir, 'vitest.config.ts'))) {
      inferredTestCmd = testFiles.length > 0 ? `npx vitest run ${testFiles.join(' ')}` : 'npm test';
    } else if (testFiles.some((f) => f.endsWith('.js') || f.endsWith('.mjs'))) {
      inferredTestCmd = `node --test ${testFiles.join(' ')}`;
    } else if (testFiles.some((f) => f.endsWith('.py'))) {
      inferredTestCmd = `pytest ${testFiles.join(' ')}`;
    } else {
      inferredTestCmd = 'npm test';
    }
  }

  const inferredCategory: TaskRecord['category'] =
    params.category ??
    (/\bfeat\b|\bfeature\b|\badd\b/i.test(subject)
      ? 'feature'
      : /\brefactor\b/i.test(subject)
        ? 'refactor'
        : 'bug_fix');

  return {
    title: `[Harvested ${commitHash.slice(0, 7)}] ${subject || 'Historical Commit Task'}`,
    description:
      body ||
      `Reproduce engineering changes from commit ${commitHash.slice(0, 8)} ("${subject}") starting from parent baseline ${parentCommit.slice(0, 8)}. Target modules: ${changedFiles.filter((f) => !testFiles.includes(f)).join(', ') || changedFiles.join(', ')}.`,
    category: inferredCategory,
    repo_path: repoDir,
    base_ref: parentCommit,
    test_command: inferredTestCmd,
    metadata: {
      harvested_commit: commitHash,
      parent_commit: parentCommit,
      changed_files: changedFiles,
      test_files: testFiles,
    },
  };
}
