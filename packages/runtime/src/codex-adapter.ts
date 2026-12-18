import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import type { AdapterCapabilities, GenomeConfig, ProviderUsageSnapshot } from '@orca-genesis/domain';
import { OrcaError } from '@orca-genesis/domain';
import { generateId, nowIso, redactString } from '@orca-genesis/shared';
import type {
  RuntimeAdapter,
  RuntimeEvent,
  RuntimeSessionHandle,
  RuntimeSessionStatus,
  SessionResult,
  StartSessionParams,
} from './interface.js';

const execFileAsync = promisify(execFile);

interface ActiveCodexSession {
  handle: RuntimeSessionHandle;
  params: StartSessionParams;
  child: ChildProcess | null;
  state: RuntimeSessionStatus['state'];
  toolCallsCount: number;
  events: RuntimeEvent[];
  waiters: Array<() => void>;
  done: boolean;
  resultPromise: Promise<SessionResult>;
  resolveResult: (res: SessionResult) => void;
  cancelled: boolean;
  timedOut: boolean;
}

/**
 * Real Codex CLI Runtime Adapter (Spec M02 & ADR-004).
 * Maps ORCA Genesis Task + Genome to a real `codex` CLI execution inside the isolated worktree.
 * Capabilities are reported honestly based on runtime binary detection.
 */
export class CodexRuntimeAdapter implements RuntimeAdapter {
  public readonly name = 'codex';
  public readonly version = '0.1.0';
  private readonly sessions = new Map<string, ActiveCodexSession>();
  private cachedAvailability: { available: boolean; reason?: string; checkedAt: number } | null = null;

  constructor(private readonly binaryPath = 'codex') {}

  async checkAvailability(): Promise<{ available: boolean; reason?: string }> {
    if (this.cachedAvailability && Date.now() - this.cachedAvailability.checkedAt < 15_000) {
      return { available: this.cachedAvailability.available, reason: this.cachedAvailability.reason };
    }
    try {
      const { stdout } = await execFileAsync(this.binaryPath, ['--version'], { timeout: 5000 });
      const ver = stdout.trim() || 'detected';
      this.cachedAvailability = { available: true, reason: `Codex CLI available (${ver})`, checkedAt: Date.now() };
      return { available: true, reason: this.cachedAvailability.reason };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.cachedAvailability = {
        available: false,
        reason: `Codex CLI binary "${this.binaryPath}" not found or not executable (${msg})`,
        checkedAt: Date.now(),
      };
      return { available: false, reason: this.cachedAvailability.reason };
    }
  }

  async getCapabilities(): Promise<AdapterCapabilities> {
    const avail = await this.checkAvailability();
    return {
      adapter_name: this.name,
      adapter_version: this.version,
      available: avail.available,
      availability_reason: avail.reason,
      streaming: true,
      session_resume: false,
      tool_events: true,
      usage_reporting: false, // Only populated if CLI emits structured usage JSON
      structured_output: true,
      cancellation: true,
    };
  }

  async validateConfig(genome: GenomeConfig): Promise<{ valid: boolean; errors: string[] }> {
    const errors: string[] = [];
    if (genome.model.provider !== 'codex') {
      errors.push(`CodexRuntimeAdapter only supports provider "codex", received "${genome.model.provider}"`);
    }
    if (genome.constraints.timeout_seconds < 10) {
      errors.push('timeout_seconds must be >= 10');
    }
    return { valid: errors.length === 0, errors };
  }

  private pushEvent(session: ActiveCodexSession, kind: RuntimeEvent['kind'], payload: Record<string, unknown>, rawRef?: string) {
    session.events.push({
      kind,
      timestamp: nowIso(),
      payload,
      rawRef,
    });
    for (const notify of session.waiters.splice(0)) {
      notify();
    }
  }

  async startSession(params: StartSessionParams): Promise<RuntimeSessionHandle> {
    const avail = await this.checkAvailability();
    if (!avail.available) {
      throw new OrcaError('ADAPTER_UNAVAILABLE', avail.reason ?? 'Codex CLI unavailable', 503);
    }

    const sessionId = generateId('sess');
    const startedAt = nowIso();
    const handle: RuntimeSessionHandle = {
      sessionId,
      externalSessionId: null,
      provider: this.name,
      startedAt,
    };

    let resolveResult!: (res: SessionResult) => void;
    const resultPromise = new Promise<SessionResult>((resolve) => {
      resolveResult = resolve;
    });

    const session: ActiveCodexSession = {
      handle,
      params,
      child: null,
      state: 'starting',
      toolCallsCount: 0,
      events: [],
      waiters: [],
      done: false,
      resultPromise,
      resolveResult,
      cancelled: false,
      timedOut: false,
    };
    this.sessions.set(sessionId, session);

    const promptText = this.buildPrompt(params);
    const args = ['exec', '--json', promptText];
    const effectiveModel = params.modelIdOverride || params.genome.model.model_id;
    if (effectiveModel && effectiveModel !== 'configured-at-runtime') {
      args.unshift('--model', effectiveModel);
    }

    const child = spawn(this.binaryPath, args, {
      cwd: params.worktreePath,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    });
    session.child = child;
    session.state = 'running';

    this.pushEvent(session, 'agent.started', {
      role: params.role,
      role_id: params.roleId,
      iteration: params.iteration ?? 1,
      provider: this.name,
      worktree: params.worktreePath,
    });

    const timeoutTimer = setTimeout(() => {
      session.timedOut = true;
      void this.cancel(sessionId, 'Timeout exceeded');
    }, params.timeoutSeconds * 1000);
    timeoutTimer.unref();

    let stdoutBuffer = '';
    let stderrSummary = '';
    let lastMessage = '';
    const usage: ProviderUsageSnapshot = {
      input_tokens: null,
      output_tokens: null,
      total_tokens: null,
      source: 'unknown',
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuffer += chunk.toString('utf8');
      const lines = stdoutBuffer.split('\n');
      stdoutBuffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>;
          if (typeof parsed.session_id === 'string' && !session.handle.externalSessionId) {
            session.handle.externalSessionId = parsed.session_id;
          }
          const type = String(parsed.type ?? '');
          if (type.includes('tool') && type.includes('start')) {
            session.toolCallsCount += 1;
            this.pushEvent(session, 'agent.tool_call.started', {
              tool: parsed.tool ?? parsed.name ?? 'unknown',
              raw_type: type,
            });
          } else if (type.includes('tool')) {
            this.pushEvent(session, 'agent.tool_call.completed', {
              tool: parsed.tool ?? parsed.name ?? 'unknown',
              status: parsed.status ?? 'completed',
              raw_type: type,
            });
          } else if (parsed.usage && typeof parsed.usage === 'object') {
            const u = parsed.usage as Record<string, unknown>;
            if (typeof u.input_tokens === 'number' || typeof u.output_tokens === 'number') {
              usage.input_tokens = typeof u.input_tokens === 'number' ? u.input_tokens : null;
              usage.output_tokens = typeof u.output_tokens === 'number' ? u.output_tokens : null;
              usage.total_tokens =
                typeof u.total_tokens === 'number'
                  ? u.total_tokens
                  : (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0);
              usage.source = 'provider_reported';
            }
          } else {
            const text = redactString(String(parsed.message ?? parsed.text ?? parsed.content ?? line)).slice(0, 1000);
            lastMessage = text;
            this.pushEvent(session, 'agent.message', { text, raw_type: type });
          }
        } catch {
          const safe = redactString(line).slice(0, 1000);
          lastMessage = safe;
          this.pushEvent(session, 'agent.message', { text: safe });
        }
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrSummary.length < 4096) {
        stderrSummary += redactString(chunk.toString('utf8'));
      }
    });

    child.on('error', (err) => {
      clearTimeout(timeoutTimer);
      session.state = 'failed';
      session.done = true;
      this.pushEvent(session, 'agent.failed', { error: err.message });
      session.resolveResult({
        status: 'failed',
        summary: `Codex process failed: ${err.message}`,
        toolCallsCount: session.toolCallsCount,
        usage,
        errorMessage: err.message,
      });
    });

    child.on('close', (code) => {
      clearTimeout(timeoutTimer);
      session.done = true;
      if (session.cancelled) {
        session.state = 'cancelled';
        this.pushEvent(session, 'agent.failed', { reason: session.timedOut ? 'timed_out' : 'cancelled' });
        session.resolveResult({
          status: session.timedOut ? 'timed_out' : 'cancelled',
          summary: session.timedOut ? 'Codex session timed out' : 'Codex session cancelled',
          toolCallsCount: session.toolCallsCount,
          usage,
        });
      } else if (code === 0) {
        session.state = 'completed';
        const reviewDecision =
          params.role === 'reviewer'
            ? /CHANGES_REQUESTED/i.test(lastMessage)
              ? 'changes_requested'
              : 'approved'
            : undefined;
        this.pushEvent(session, 'agent.completed', {
          exit_code: 0,
          tool_calls: session.toolCallsCount,
          review_decision: reviewDecision,
        });
        session.resolveResult({
          status: 'completed',
          summary: lastMessage || 'Codex session completed successfully',
          toolCallsCount: session.toolCallsCount,
          usage,
          reviewDecision,
        });
      } else {
        session.state = 'failed';
        const errMsg = stderrSummary.trim() || `Codex exited with code ${code}`;
        this.pushEvent(session, 'agent.failed', { exit_code: code, error: errMsg.slice(0, 500) });
        session.resolveResult({
          status: 'failed',
          summary: errMsg.slice(0, 500),
          toolCallsCount: session.toolCallsCount,
          usage,
          errorMessage: errMsg,
        });
      }
    });

    return handle;
  }

  private buildPrompt(params: StartSessionParams): string {
    const parts = [
      `Role: ${params.role}${params.iteration && params.iteration > 1 ? ` (Iteration ${params.iteration})` : ''}`,
      `Task: ${params.taskTitle}`,
      `Description: ${params.taskDescription}`,
    ];
    const instr = params.promptOverride ?? params.genome.prompt.system_instructions;
    if (instr) {
      parts.push(`Instructions: ${instr}`);
    }
    if (params.memoryContext) {
      parts.push(`Prior Experiment Evidence (Read-Only):\n${params.memoryContext}`);
    }
    if (params.upstreamContext) {
      parts.push(`Upstream Team Handoff & Feedback:\n${params.upstreamContext}`);
    }
    if (params.role === 'reviewer') {
      parts.push(
        `Reviewer Protocol: Inspect git diff carefully against edge cases and acceptance criteria. Do NOT modify test files. Conclude with either "REVIEW_VERDICT: APPROVED" or "REVIEW_VERDICT: CHANGES_REQUESTED" followed by concrete defects.`,
      );
    }
    if (params.acceptanceNotes) {
      parts.push(`Acceptance Criteria: ${params.acceptanceNotes}`);
    }
    if (params.testCommand) {
      parts.push(`Verification Command: ${params.testCommand}`);
    }
    return parts.join('\n\n');
  }

  async sendMessage(sessionId: string, message: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session || !session.child?.stdin?.writable) {
      throw new OrcaError('ADAPTER_ERROR', `Cannot send message to session ${sessionId}`, 400);
    }
    session.child.stdin.write(`${message}\n`);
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
    if (!session) {
      throw new OrcaError('NOT_FOUND', `Session ${sessionId} not found`, 404);
    }
    return session.resultPromise;
  }

  async cancel(sessionId: string, _reason?: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session || session.done) return;
    session.cancelled = true;
    const pid = session.child?.pid;
    if (pid) {
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        try {
          session.child?.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
      setTimeout(() => {
        if (session.child && session.child.exitCode === null) {
          try {
            process.kill(-pid, 'SIGKILL');
          } catch {
            // ignore
          }
        }
      }, 1500).unref();
    }
  }

  async getStatus(sessionId: string): Promise<RuntimeSessionStatus> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new OrcaError('NOT_FOUND', `Session ${sessionId} not found`, 404);
    }
    return {
      sessionId,
      state: session.state,
      toolCallsCount: session.toolCallsCount,
    };
  }

  async closeSession(sessionId: string): Promise<void> {
    await this.cancel(sessionId);
    this.sessions.delete(sessionId);
  }
}
