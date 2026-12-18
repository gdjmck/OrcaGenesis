import fs from 'node:fs';
import path from 'node:path';
import type { AdapterCapabilities, GenomeConfig } from '@orca-genesis/domain';
import { OrcaError } from '@orca-genesis/domain';
import { generateId, nowIso } from '@orca-genesis/shared';
import type {
  RuntimeAdapter,
  RuntimeEvent,
  RuntimeSessionHandle,
  RuntimeSessionStatus,
  SessionResult,
  StartSessionParams,
} from './interface.js';

interface MockSession {
  handle: RuntimeSessionHandle;
  state: RuntimeSessionStatus['state'];
  toolCallsCount: number;
  events: RuntimeEvent[];
  waiters: Array<() => void>;
  done: boolean;
  cancelled: boolean;
  resultPromise: Promise<SessionResult>;
}

/**
 * Deterministic Local Simulation Adapter for offline testing, CI, and Alpha demos
 * when the real Codex CLI is not installed.
 *
 * IMPORTANT (Spec 8.3 & 14.2): Reports usage as `source: 'unknown'` with null token counts;
 * never fabricates fake billing or token numbers.
 */
export class MockCodexAdapter implements RuntimeAdapter {
  public readonly name = 'mock-codex';
  public readonly version = '0.1.0';
  private readonly sessions = new Map<string, MockSession>();

  async getCapabilities(): Promise<AdapterCapabilities> {
    return {
      adapter_name: this.name,
      adapter_version: this.version,
      available: true,
      availability_reason: 'Built-in deterministic local simulation adapter (offline / CI / demo)',
      streaming: true,
      session_resume: false,
      tool_events: true,
      usage_reporting: false,
      structured_output: true,
      cancellation: true,
    };
  }

  async validateConfig(genome: GenomeConfig): Promise<{ valid: boolean; errors: string[] }> {
    const errors: string[] = [];
    if (!['codex', 'claude', 'mock'].includes(genome.model.provider)) {
      errors.push(`Unsupported provider "${genome.model.provider}"`);
    }
    return { valid: errors.length === 0, errors };
  }

  private push(session: MockSession, kind: RuntimeEvent['kind'], payload: Record<string, unknown>) {
    session.events.push({ kind, timestamp: nowIso(), payload });
    for (const w of session.waiters.splice(0)) w();
  }

  async startSession(params: StartSessionParams): Promise<RuntimeSessionHandle> {
    const sessionId = generateId('msess');
    const handle: RuntimeSessionHandle = {
      sessionId,
      externalSessionId: `mock_${sessionId}`,
      provider: this.name,
      startedAt: nowIso(),
    };

    let resolveResult!: (res: SessionResult) => void;
    const resultPromise = new Promise<SessionResult>((resolve) => {
      resolveResult = resolve;
    });

    const session: MockSession = {
      handle,
      state: 'running',
      toolCallsCount: 0,
      events: [],
      waiters: [],
      done: false,
      cancelled: false,
      resultPromise,
    };
    this.sessions.set(sessionId, session);

    void this.executeSimulatedWork(session, params, resolveResult);
    return handle;
  }

  private async executeSimulatedWork(
    session: MockSession,
    params: StartSessionParams,
    resolveResult: (res: SessionResult) => void,
  ): Promise<void> {
    const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

    try {
      this.push(session, 'agent.started', {
        role: params.role,
        role_id: params.roleId,
        iteration: params.iteration ?? 1,
        provider: this.name,
        topology: params.genome.topology.type,
        worktree: params.worktreePath,
        has_upstream_context: Boolean(params.upstreamContext),
        has_memory_context: Boolean(params.memoryContext),
      });

      await delay(40);
      if (session.cancelled) return this.finishCancelled(session, resolveResult);

      const targetFile = this.detectPrimaryTarget(params.worktreePath);

      // Step 1: Read codebase
      session.toolCallsCount += 1;
      this.push(session, 'agent.tool_call.started', { tool: 'read_file', target: targetFile });
      await delay(30);
      this.push(session, 'agent.tool_call.completed', { tool: 'read_file', status: 'success' });

      if (params.role === 'planner' || params.role === 'supervisor') {
        const planText = `[${params.role}] Root-cause & edge-case plan for "${params.taskTitle}": validate negative/NaN boundary inputs, clamp out-of-range ratios, preserve clean modular scope, and run deterministic tests.`;
        this.push(session, 'agent.message', { text: planText });
        await delay(30);
        session.state = 'completed';
        session.done = true;
        this.push(session, 'agent.completed', { role: params.role, tool_calls: session.toolCallsCount });
        resolveResult({
          status: 'completed',
          summary: planText,
          toolCallsCount: session.toolCallsCount,
          usage: { input_tokens: null, output_tokens: null, total_tokens: null, source: 'unknown' },
        });
        return;
      }

      if (params.role === 'reviewer') {
        session.toolCallsCount += 1;
        this.push(session, 'agent.tool_call.started', { tool: 'git_diff' });
        await delay(30);
        this.push(session, 'agent.tool_call.completed', { tool: 'git_diff', status: 'success' });

        const audit = this.auditFixtureEdgeCases(params.worktreePath);
        const reviewDecision = audit.passed ? 'approved' : 'changes_requested';
        const verdictText = audit.passed
          ? `REVIEW_VERDICT: APPROVED — Audited diff for boundary conditions, negative values, and scope discipline.`
          : `REVIEW_VERDICT: CHANGES_REQUESTED — ${audit.feedback}`;

        this.push(session, 'agent.message', {
          text: `[reviewer] ${verdictText}`,
          review_decision: reviewDecision,
        });

        session.state = 'completed';
        session.done = true;
        this.push(session, 'agent.completed', {
          role: params.role,
          tool_calls: session.toolCallsCount,
          review_decision: reviewDecision,
        });
        resolveResult({
          status: 'completed',
          summary: verdictText,
          toolCallsCount: session.toolCallsCount,
          usage: { input_tokens: null, output_tokens: null, total_tokens: null, source: 'unknown' },
          reviewDecision,
        });
        return;
      }

      // Coder / Executor role: inspect genome thoroughness + upstream planner/reviewer/test feedback + retrieved memory
      const effectivePrompt = (
        (params.promptOverride ?? '') +
        '\n' +
        (params.genome.prompt.system_instructions ?? '')
      ).toLowerCase();
      const upstream = (params.upstreamContext ?? '').toLowerCase();
      const hasThoroughStrategy =
        params.genome.strategy.planning === 'explicit' ||
        params.genome.model.reasoning_profile === 'high' ||
        effectivePrompt.includes('edge case') ||
        effectivePrompt.includes('boundary') ||
        effectivePrompt.includes('invariant') ||
        upstream.includes('changes_requested') ||
        upstream.includes('boundary') ||
        upstream.includes('test_failure');

      await delay(50);
      if (session.cancelled) return this.finishCancelled(session, resolveResult);

      session.toolCallsCount += 1;
      this.push(session, 'agent.tool_call.started', { tool: 'write_file', target: targetFile });
      const modified = this.applyFixtureFixIfPresent(params.worktreePath, hasThoroughStrategy);
      await delay(35);
      this.push(session, 'agent.tool_call.completed', {
        tool: 'write_file',
        status: 'success',
        modified_fixture: modified,
        thorough_edge_cases: hasThoroughStrategy,
        iteration: params.iteration ?? 1,
      });

      session.toolCallsCount += 1;
      this.push(session, 'agent.tool_call.started', { tool: 'run_tests' });
      await delay(35);
      this.push(session, 'agent.tool_call.completed', { tool: 'run_tests', status: 'success' });

      this.push(session, 'agent.message', {
        text: hasThoroughStrategy
          ? `Applied comprehensive fix including boundary and edge-case validation (iter ${params.iteration ?? 1}).`
          : `Applied initial fix for primary requirement (iter ${params.iteration ?? 1}).`,
      });

      session.state = 'completed';
      session.done = true;
      this.push(session, 'agent.completed', { role: params.role, tool_calls: session.toolCallsCount });
      resolveResult({
        status: 'completed',
        summary: hasThoroughStrategy
          ? 'Applied full fix with edge-case guards'
          : 'Applied minimal fix for core requirement',
        toolCallsCount: session.toolCallsCount,
        usage: { input_tokens: null, output_tokens: null, total_tokens: null, source: 'unknown' },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      session.state = 'failed';
      session.done = true;
      this.push(session, 'agent.failed', { error: msg });
      resolveResult({
        status: 'failed',
        summary: msg,
        toolCallsCount: session.toolCallsCount,
        usage: { input_tokens: null, output_tokens: null, total_tokens: null, source: 'unknown' },
        errorMessage: msg,
      });
    }
  }

  private detectPrimaryTarget(worktreePath: string): string {
    for (const candidate of ['src/discount.js', 'src/cart.js', 'src/order-processor.js', 'src/rate-limiter.js']) {
      if (fs.existsSync(path.join(worktreePath, candidate))) return candidate;
    }
    return 'src/index.js';
  }

  private auditFixtureEdgeCases(worktreePath: string): { passed: boolean; feedback: string } {
    const discountFile = path.join(worktreePath, 'src', 'discount.js');
    if (fs.existsSync(discountFile)) {
      const code = fs.readFileSync(discountFile, 'utf8');
      if (!code.includes('RangeError') || !code.includes('Math.min(100')) {
        return {
          passed: false,
          feedback: 'Missing boundary checks: throw RangeError on negative/NaN price or tax, clamp discount to [0,100], and round with Number.EPSILON.',
        };
      }
      return { passed: true, feedback: 'OK' };
    }

    const cartFile = path.join(worktreePath, 'src', 'cart.js');
    if (fs.existsSync(cartFile)) {
      const couponFile = path.join(worktreePath, 'src', 'coupon.js');
      if (!fs.existsSync(couponFile) || !fs.readFileSync(couponFile, 'utf8').includes('RangeError')) {
        return {
          passed: false,
          feedback: 'Feature incomplete: src/coupon.js must handle case-insensitive coupon codes, minimum subtotal boundary checks, and floor total at 0.',
        };
      }
      return { passed: true, feedback: 'OK' };
    }

    const orderFile = path.join(worktreePath, 'src', 'order-processor.js');
    if (fs.existsSync(orderFile)) {
      const code = fs.readFileSync(orderFile, 'utf8');
      if (!code.includes('computeLineTotal') || !code.includes('RangeError')) {
        return {
          passed: false,
          feedback: 'Refactor needs extracted helper functions and boundary validation for empty/invalid quantity items.',
        };
      }
      return { passed: true, feedback: 'OK' };
    }

    const rateFile = path.join(worktreePath, 'src', 'rate-limiter.js');
    if (fs.existsSync(rateFile)) {
      const code = fs.readFileSync(rateFile, 'utf8');
      if (!code.includes('RangeError') || !code.includes('now - ts < this.windowMs')) {
        return {
          passed: false,
          feedback: 'Sliding window boundary condition off-by-one and non-positive limit validation missing.',
        };
      }
      return { passed: true, feedback: 'OK' };
    }

    return { passed: true, feedback: 'OK' };
  }

  /**
   * Applies real file edits to benchmark fixture repositories so Git Worktree isolation,
   * untracked file creation, git diff capture, public tests, and hidden tests are 100% real!
   */
  private applyFixtureFixIfPresent(worktreePath: string, handleEdgeCases: boolean): boolean {
    // 1. Bug Fix fixture: src/discount.js
    const discountFile = path.join(worktreePath, 'src', 'discount.js');
    if (fs.existsSync(discountFile)) {
      if (handleEdgeCases) {
        fs.writeFileSync(
          discountFile,
          `/**
 * Computes final price after percentage discount and tax.
 * Handles edge cases: negative inputs, >100% discount clamping, and cent rounding.
 */
export function calculateFinalPrice(price, discountPercent = 0, taxPercent = 0) {
  if (typeof price !== 'number' || Number.isNaN(price) || price < 0) {
    throw new RangeError('Price must be a non-negative number');
  }
  if (typeof discountPercent !== 'number' || Number.isNaN(discountPercent)) {
    throw new RangeError('Discount must be a valid number');
  }
  if (typeof taxPercent !== 'number' || Number.isNaN(taxPercent) || taxPercent < 0) {
    throw new RangeError('Tax must be a non-negative number');
  }
  const clampedDiscount = Math.min(100, Math.max(0, discountPercent));
  const discounted = price * (1 - clampedDiscount / 100);
  const withTax = discounted * (1 + taxPercent / 100);
  return Math.round((withTax + Number.EPSILON) * 100) / 100;
}
`,
          'utf8',
        );
      } else {
        fs.writeFileSync(
          discountFile,
          `/**
 * Computes final price after percentage discount and tax.
 */
export function calculateFinalPrice(price, discountPercent = 0, taxPercent = 0) {
  const discounted = price * (1 - discountPercent / 100);
  const withTax = discounted * (1 + taxPercent / 100);
  return Math.round(withTax * 100) / 100;
}
`,
          'utf8',
        );
      }
      return true;
    }

    // 2. Feature fixture: src/cart.js + newly created untracked src/coupon.js
    const cartFile = path.join(worktreePath, 'src', 'cart.js');
    if (fs.existsSync(cartFile)) {
      const couponFile = path.join(worktreePath, 'src', 'coupon.js');
      if (handleEdgeCases) {
        fs.writeFileSync(
          couponFile,
          `/**
 * Evaluates promotional coupon codes with case normalization and subtotal boundary guards.
 */
export function applyCouponDiscount(subtotal, code) {
  if (typeof subtotal !== 'number' || Number.isNaN(subtotal) || subtotal < 0) {
    throw new RangeError('Subtotal must be a non-negative number');
  }
  if (!code || typeof code !== 'string') return subtotal;
  const normalized = code.trim().toUpperCase();
  if (normalized === 'SAVE10') {
    return Math.round((subtotal * 0.9 + Number.EPSILON) * 100) / 100;
  }
  if (normalized === 'FLAT20') {
    return subtotal >= 50 ? Math.max(0, Math.round((subtotal - 20 + Number.EPSILON) * 100) / 100) : subtotal;
  }
  throw new RangeError(\`Unknown coupon code: \${normalized}\`);
}
`,
          'utf8',
        );
      } else {
        fs.writeFileSync(
          couponFile,
          `export function applyCouponDiscount(subtotal, code) {
  if (!code) return subtotal;
  if (code === 'SAVE10') return Math.round(subtotal * 0.9 * 100) / 100;
  if (code === 'FLAT20') return subtotal - 20;
  return subtotal;
}
`,
          'utf8',
        );
      }
      fs.writeFileSync(
        cartFile,
        `import { applyCouponDiscount } from './coupon.js';

export function checkoutCart(items, couponCode) {
  if (!Array.isArray(items)) throw new TypeError('Items must be an array');
  const subtotal = items.reduce((sum, item) => sum + item.price * item.qty, 0);
  return applyCouponDiscount(subtotal, couponCode);
}
`,
        'utf8',
      );
      return true;
    }

    // 3. Refactor fixture: src/order-processor.js
    const orderFile = path.join(worktreePath, 'src', 'order-processor.js');
    if (fs.existsSync(orderFile)) {
      if (handleEdgeCases) {
        fs.writeFileSync(
          orderFile,
          `/**
 * Clean modular order summary helpers preserving public API & boundary invariants.
 */
function computeLineTotal(item) {
  if (!item || typeof item.unitPrice !== 'number' || item.unitPrice < 0 || !Number.isInteger(item.qty) || item.qty < 0) {
    throw new RangeError('Invalid order line item');
  }
  const bulkFactor = item.qty >= 10 ? 0.9 : 1;
  return item.unitPrice * item.qty * bulkFactor;
}

export function summarizeOrder(items, vip = false) {
  if (!Array.isArray(items)) throw new TypeError('Order items must be an array');
  const rawTotal = items.reduce((acc, item) => acc + computeLineTotal(item), 0);
  const finalTotal = vip ? rawTotal * 0.95 : rawTotal;
  return {
    lineCount: items.filter((i) => i.qty > 0).length,
    total: Math.round((finalTotal + Number.EPSILON) * 100) / 100,
  };
}
`,
          'utf8',
        );
      } else {
        fs.writeFileSync(
          orderFile,
          `export function summarizeOrder(items, vip = false) {
  let rawTotal = 0;
  for (const item of items) {
    const bulkFactor = item.qty >= 10 ? 0.9 : 1;
    rawTotal += item.unitPrice * item.qty * bulkFactor;
  }
  const finalTotal = vip ? rawTotal * 0.95 : rawTotal;
  return { lineCount: items.length, total: Math.round(finalTotal * 100) / 100 };
}
`,
          'utf8',
        );
      }
      return true;
    }

    // 4. Debugging fixture: src/rate-limiter.js
    const rateFile = path.join(worktreePath, 'src', 'rate-limiter.js');
    if (fs.existsSync(rateFile)) {
      if (handleEdgeCases) {
        fs.writeFileSync(
          rateFile,
          `/**
 * Sliding-window rate limiter with strict boundary & clock validation.
 */
export class SlidingWindowLimiter {
  constructor(limit, windowMs) {
    if (!Number.isInteger(limit) || limit <= 0) throw new RangeError('Limit must be a positive integer');
    if (typeof windowMs !== 'number' || windowMs <= 0) throw new RangeError('windowMs must be positive');
    this.limit = limit;
    this.windowMs = windowMs;
    this.hits = new Map();
  }

  allow(key, now = Date.now()) {
    if (!key || typeof key !== 'string') throw new TypeError('Key must be a non-empty string');
    const prev = this.hits.get(key) ?? [];
    const active = prev.filter((ts) => now - ts < this.windowMs);
    if (active.length >= this.limit) {
      this.hits.set(key, active);
      return false;
    }
    active.push(now);
    this.hits.set(key, active);
    return true;
  }
}
`,
          'utf8',
        );
      } else {
        fs.writeFileSync(
          rateFile,
          `export class SlidingWindowLimiter {
  constructor(limit, windowMs) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.hits = new Map();
  }

  allow(key, now = Date.now()) {
    const prev = (this.hits.get(key) ?? []).filter((ts) => now - ts <= this.windowMs);
    if (prev.length >= this.limit) return false;
    prev.push(now);
    this.hits.set(key, prev);
    return true;
  }
}
`,
          'utf8',
        );
      }
      return true;
    }

    return false;
  }

  private finishCancelled(session: MockSession, resolveResult: (res: SessionResult) => void) {
    session.state = 'cancelled';
    session.done = true;
    this.push(session, 'agent.failed', { reason: 'cancelled' });
    resolveResult({
      status: 'cancelled',
      summary: 'Session cancelled',
      toolCallsCount: session.toolCallsCount,
      usage: { input_tokens: null, output_tokens: null, total_tokens: null, source: 'unknown' },
    });
  }

  async sendMessage(_sessionId: string, _message: string): Promise<void> {
    // no-op for mock
  }

  async *streamEvents(sessionId: string): AsyncIterable<RuntimeEvent> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    let idx = 0;
    while (!session.done || idx < session.events.length) {
      if (idx < session.events.length) {
        yield session.events[idx++]!;
      } else {
        await new Promise<void>((resolve) => session.waiters.push(resolve));
      }
    }
  }

  async waitForCompletion(sessionId: string): Promise<SessionResult> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new OrcaError('NOT_FOUND', `Session ${sessionId} not found`, 404);
    return session.resultPromise;
  }

  async cancel(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) session.cancelled = true;
  }

  async getStatus(sessionId: string): Promise<RuntimeSessionStatus> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new OrcaError('NOT_FOUND', `Session ${sessionId} not found`, 404);
    return {
      sessionId,
      state: session.state,
      toolCallsCount: session.toolCallsCount,
    };
  }

  async closeSession(sessionId: string): Promise<void> {
    this.sessions.delete(sessionId);
  }
}
