import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { OrcaError, type TaskAcceptance } from '@orca-genesis/domain';
import { redactString, resolveSafePath, sha256, truncateOutput } from '@orca-genesis/shared';

const execFileAsync = promisify(execFile);

const DEFAULT_ENV_ALLOWLIST = [
  'PATH',
  'HOME',
  'USER',
  'LANG',
  'LC_ALL',
  'TMPDIR',
  'NODE_ENV',
  'CI',
  'TERM',
];

const DEFAULT_COMMAND_DENY_PATTERNS: RegExp[] = [
  /\bsudo\b/i,
  /\brm\s+-rf\s+\/(\s|$)/i,
  /\bmkfs\b/i,
  /\bdd\s+if=/i,
  /\bgit\s+push\b/i,
  /\bgit\s+reset\s+--hard\s+origin/i,
  /\bcurl\b/i,
  /\bwget\b/i,
  /\bnc\b|\bnetcat\b/i,
  /\bssh\b|\bscp\b/i,
  /\bchmod\s+777\b/i,
  /\/etc\/passwd|\/etc\/shadow|~\/\.ssh/i,
  /\bprintenv\b|\benv\s*$/i,
];

const DEFAULT_ALLOWED_BINARIES = new Set([
  'node',
  'npm',
  'npx',
  'pnpm',
  'tsx',
  'vitest',
  'tsc',
  'eslint',
  'prettier',
  'git',
  'python3',
  'pytest',
  'sh',
  'bash',
  'cat',
  'ls',
  'grep',
  'rg',
  'find',
  'echo',
]);

export interface CommandOptions {
  cwd: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  extraAllowedBinaries?: string[];
  extraEnv?: Record<string, string>;
  allowNetworkCommands?: boolean;
  signal?: AbortSignal;
}

export interface CommandResult {
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  cancelled: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

export function validateCommandSafety(command: string, opts?: { extraAllowedBinaries?: string[]; allowNetworkCommands?: boolean }): void {
  const trimmed = command.trim();
  if (!trimmed) {
    throw new OrcaError('SECURITY_VIOLATION', 'Empty command is not allowed', 400);
  }

  for (const pattern of DEFAULT_COMMAND_DENY_PATTERNS) {
    if (opts?.allowNetworkCommands && (pattern.source.includes('curl') || pattern.source.includes('wget'))) {
      continue;
    }
    if (pattern.test(trimmed)) {
      throw new OrcaError(
        'SECURITY_VIOLATION',
        `Command rejected by sandbox security policy: "${trimmed.slice(0, 120)}"`,
        403,
      );
    }
  }

  // Check leading executable against allowlist
  const firstToken = trimmed.split(/\s+/)[0] ?? '';
  const baseBin = path.basename(firstToken);
  const allowed = new Set([...DEFAULT_ALLOWED_BINARIES, ...(opts?.extraAllowedBinaries ?? [])]);
  if (!allowed.has(baseBin)) {
    throw new OrcaError(
      'SECURITY_VIOLATION',
      `Executable "${baseBin}" is not in sandbox allowlist`,
      403,
    );
  }
}

export function buildSafeEnv(extraEnv?: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of DEFAULT_ENV_ALLOWLIST) {
    const val = process.env[key];
    if (val !== undefined) {
      env[key] = val;
    }
  }
  if (extraEnv) {
    for (const [k, v] of Object.entries(extraEnv)) {
      env[k] = v;
    }
  }
  return env;
}

export async function runSandboxedCommand(command: string, options: CommandOptions): Promise<CommandResult> {
  validateCommandSafety(command, {
    extraAllowedBinaries: options.extraAllowedBinaries,
    allowNetworkCommands: options.allowNetworkCommands,
  });

  const timeoutMs = options.timeoutMs ?? 120_000;
  const maxOutputBytes = options.maxOutputBytes ?? 65_536;
  const start = Date.now();

  return new Promise<CommandResult>((resolve) => {
    const child = spawn('/bin/sh', ['-c', command], {
      cwd: options.cwd,
      env: buildSafeEnv(options.extraEnv),
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let cancelled = false;
    let settled = false;

    const killTree = () => {
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGTERM');
        } catch {
          try {
            child.kill('SIGTERM');
          } catch {
            // ignore
          }
        }
        setTimeout(() => {
          if (child.pid && child.exitCode === null) {
            try {
              process.kill(-child.pid, 'SIGKILL');
            } catch {
              // ignore
            }
          }
        }, 1000).unref();
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, timeoutMs);
    timer.unref();

    const onAbort = () => {
      cancelled = true;
      killTree();
    };
    if (options.signal) {
      if (options.signal.aborted) {
        onAbort();
      } else {
        options.signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      if (Buffer.byteLength(stdout) < maxOutputBytes * 2) {
        stdout += chunk.toString('utf8');
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (Buffer.byteLength(stderr) < maxOutputBytes * 2) {
        stderr += chunk.toString('utf8');
      }
    });

    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);

      const safeStdout = truncateOutput(redactString(stdout), maxOutputBytes);
      const safeStderr = truncateOutput(redactString(stderr), maxOutputBytes);

      resolve({
        command,
        exitCode: code,
        timedOut,
        cancelled,
        durationMs: Date.now() - start,
        stdout: safeStdout.text,
        stderr: safeStderr.text,
        truncated: safeStdout.truncated || safeStderr.truncated,
      });
    };

    child.on('error', (err) => {
      stderr += `\nProcess error: ${err.message}`;
      finish(1);
    });
    child.on('close', (code) => finish(code));
  });
}

export interface WorktreeInfo {
  runId: string;
  repoPath: string;
  baseRef: string;
  baseCommit: string;
  branchName: string;
  worktreePath: string;
}

export interface HoldoutFileEntry {
  relativePath: string;
  content: Buffer;
  mode: number;
}

export interface HoldoutStash {
  entries: HoldoutFileEntry[];
  isolatedPaths: string[];
}

export type ImmutableSnapshot = Map<string, string>;

export function inferHoldoutPathsFromAcceptance(
  worktreePath: string,
  acceptance: Pick<TaskAcceptance, 'hidden_test_command' | 'holdout_paths'>,
): string[] {
  const candidates = new Set<string>(acceptance.holdout_paths ?? []);
  if (acceptance.hidden_test_command) {
    const tokens = acceptance.hidden_test_command
      .split(/\s+/)
      .map((t) => t.replace(/^['"]|['"]$/g, '').trim())
      .filter(Boolean);
    for (const tok of tokens) {
      if (tok.startsWith('-') || tok.includes('..') || path.isAbsolute(tok)) continue;
      if (/\.(test|spec|hidden)\.[a-z0-9]+$/i.test(tok) || /^(test|tests|__tests__)\//i.test(tok)) {
        try {
          const full = resolveSafePath(worktreePath, tok);
          if (fs.existsSync(full) && fs.statSync(full).isFile()) {
            candidates.add(tok);
          }
        } catch {
          // ignore unsafe path token
        }
      }
    }
  }
  return Array.from(candidates);
}

export function inferImmutablePathsFromAcceptance(
  worktreePath: string,
  acceptance: Pick<TaskAcceptance, 'test_command' | 'immutable_paths'>,
): string[] {
  const candidates = new Set<string>(acceptance.immutable_paths ?? []);
  if (acceptance.test_command) {
    const tokens = acceptance.test_command
      .split(/\s+/)
      .map((t) => t.replace(/^['"]|['"]$/g, '').trim())
      .filter(Boolean);
    for (const tok of tokens) {
      if (tok.startsWith('-') || tok.includes('..') || path.isAbsolute(tok)) continue;
      if (/\.(test|spec)\.[a-z0-9]+$/i.test(tok)) {
        try {
          const full = resolveSafePath(worktreePath, tok);
          if (fs.existsSync(full) && fs.statSync(full).isFile()) {
            candidates.add(tok);
          }
        } catch {
          // ignore
        }
      }
    }
  }
  return Array.from(candidates);
}

export class WorktreeSandboxManager {
  constructor(private readonly worktreesRoot: string) {
    fs.mkdirSync(this.worktreesRoot, { recursive: true });
  }

  async getBaseCommit(repoPath: string, baseRef = 'HEAD'): Promise<string> {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, 'rev-parse', baseRef]);
    return stdout.trim();
  }

  async createWorktree(params: {
    runId: string;
    repoPath: string;
    baseRef?: string;
  }): Promise<WorktreeInfo> {
    const repoPath = path.resolve(params.repoPath);
    if (!fs.existsSync(path.join(repoPath, '.git'))) {
      throw new OrcaError(
        'SANDBOX_VIOLATION',
        `Target repository "${repoPath}" is not a valid Git repository`,
        400,
      );
    }

    const baseRef = params.baseRef ?? 'HEAD';
    const baseCommit = await this.getBaseCommit(repoPath, baseRef);
    const safeRunSlug = params.runId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const branchName = `orca/run-${safeRunSlug}`;
    const worktreePath = resolveSafePath(this.worktreesRoot, safeRunSlug);

    if (fs.existsSync(worktreePath)) {
      await this.cleanupWorktree(repoPath, worktreePath, branchName, true);
    }

    await execFileAsync('git', [
      '-C',
      repoPath,
      'worktree',
      'add',
      '-b',
      branchName,
      worktreePath,
      baseCommit,
    ]);

    return {
      runId: params.runId,
      repoPath,
      baseRef,
      baseCommit,
      branchName,
      worktreePath,
    };
  }

  async prepareEnvironment(params: {
    repoPath: string;
    worktreePath: string;
    setupCommand?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<{ symlinkedNodeModules: boolean; setupResult?: CommandResult }> {
    let symlinkedNodeModules = false;
    const repoNodeModules = path.join(params.repoPath, 'node_modules');
    const wtNodeModules = path.join(params.worktreePath, 'node_modules');
    if (fs.existsSync(repoNodeModules) && !fs.existsSync(wtNodeModules)) {
      try {
        fs.symlinkSync(repoNodeModules, wtNodeModules, 'dir');
        symlinkedNodeModules = true;
      } catch {
        // non-fatal
      }
    }

    let setupResult: CommandResult | undefined;
    if (params.setupCommand?.trim()) {
      setupResult = await runSandboxedCommand(params.setupCommand, {
        cwd: params.worktreePath,
        timeoutMs: params.timeoutMs ?? 120_000,
        signal: params.signal,
      });
      if (setupResult.exitCode !== 0) {
        throw new OrcaError(
          'SANDBOX_VIOLATION',
          `Worktree setup_command failed (exit ${setupResult.exitCode}): ${setupResult.stderr || setupResult.stdout}`,
          400,
        );
      }
    }

    return { symlinkedNodeModules, setupResult };
  }

  /**
   * Physically removes holdout/hidden test files from the worktree prior to Agent execution
   * so real CLI agents cannot inspect or overfit to hidden tests (Holdout Ephemeral Injection).
   */
  isolateHoldoutFiles(worktreePath: string, relativePaths: string[]): HoldoutStash {
    const entries: HoldoutFileEntry[] = [];
    const isolatedPaths: string[] = [];
    for (const rel of relativePaths) {
      const full = resolveSafePath(worktreePath, rel);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        const stat = fs.statSync(full);
        const content = fs.readFileSync(full);
        entries.push({ relativePath: rel, content, mode: stat.mode });
        isolatedPaths.push(rel);
        fs.unlinkSync(full);
      }
    }
    return { entries, isolatedPaths };
  }

  /**
   * Restores stashed holdout files into the worktree exclusively for the deterministic EVALUATING phase,
   * overwriting any illegitimate file an agent might have created at a holdout path.
   */
  restoreHoldoutFiles(worktreePath: string, stash: HoldoutStash): string[] {
    const tamperedHoldouts: string[] = [];
    for (const entry of stash.entries) {
      const full = resolveSafePath(worktreePath, entry.relativePath);
      if (fs.existsSync(full)) {
        tamperedHoldouts.push(entry.relativePath);
      }
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, entry.content, { mode: entry.mode });
    }
    return tamperedHoldouts;
  }

  snapshotImmutableFiles(worktreePath: string, relativePaths: string[]): ImmutableSnapshot {
    const snap: ImmutableSnapshot = new Map();
    for (const rel of relativePaths) {
      const full = resolveSafePath(worktreePath, rel);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        snap.set(rel, sha256(fs.readFileSync(full, 'utf8')));
      }
    }
    return snap;
  }

  verifyImmutableFiles(worktreePath: string, snapshot: ImmutableSnapshot): string[] {
    const violations: string[] = [];
    for (const [rel, expectedHash] of snapshot.entries()) {
      const full = resolveSafePath(worktreePath, rel);
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
        violations.push(`${rel} (deleted)`);
        continue;
      }
      const actualHash = sha256(fs.readFileSync(full, 'utf8'));
      if (actualHash !== expectedHash) {
        violations.push(`${rel} (modified)`);
      }
    }
    return violations;
  }

  async captureGitDiff(
    worktreePath: string,
    opts?: { excludePaths?: string[] },
  ): Promise<{ diff: string; changedFiles: string[] }> {
    const excluded = new Set(opts?.excludePaths ?? []);
    const statusRes = await execFileAsync('git', ['-C', worktreePath, 'status', '--porcelain', '-uall']);
    const lines = statusRes.stdout
      .split('\n')
      .map((l) => l.replace(/\r$/, ''))
      .filter((l) => l.trim().length > 0);

    const changedFiles: string[] = [];
    const untrackedFiles: string[] = [];

    for (const line of lines) {
      const code = line.slice(0, 2);
      const rawFile = line.slice(3).trim().replace(/^"(.*)"$/, '$1');
      const file = rawFile.includes(' -> ') ? rawFile.split(' -> ').pop()!.trim() : rawFile;
      if (!file || file === 'node_modules' || file.startsWith('node_modules/') || excluded.has(file)) {
        continue;
      }
      changedFiles.push(file);
      if (code === '??') {
        untrackedFiles.push(file);
      }
    }

    const diffArgs = ['-C', worktreePath, 'diff', 'HEAD'];
    if (excluded.size > 0) {
      diffArgs.push('--', '.', ...Array.from(excluded).map((p) => `:(exclude)${p}`));
    }
    const diffRes = await execFileAsync('git', diffArgs);
    const diffChunks: string[] = [];
    if (diffRes.stdout.trim()) {
      diffChunks.push(diffRes.stdout.trimEnd());
    }

    // Also include unified diff chunks for newly created untracked files!
    for (const rel of untrackedFiles) {
      const full = resolveSafePath(worktreePath, rel);
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
      let patchOut = '';
      try {
        const res = await execFileAsync('git', [
          '-C',
          worktreePath,
          'diff',
          '--no-index',
          '--src-prefix=a/',
          '--dst-prefix=b/',
          '--',
          '/dev/null',
          rel,
        ]);
        patchOut = res.stdout;
      } catch (err: any) {
        // git diff --no-index exits with code 1 when file has content
        if (typeof err?.stdout === 'string') {
          patchOut = err.stdout;
        }
      }
      if (patchOut.trim()) {
        diffChunks.push(patchOut.trimEnd());
      }
    }

    const combined = diffChunks.length > 0 ? `${diffChunks.join('\n')}\n` : '';
    return {
      diff: redactString(combined),
      changedFiles,
    };
  }

  /**
   * Exports or applies a unified diff patch to a target branch in repoPath without clobbering uncommitted work.
   */
  async applyPatchToBranch(params: {
    repoPath: string;
    baseCommit: string;
    targetBranch: string;
    patchContent: string;
  }): Promise<{ branchName: string; commitHash: string }> {
    const repoPath = path.resolve(params.repoPath);
    const safeBranch = params.targetBranch.replace(/[^a-zA-Z0-9/_-]/g, '-');
    const tmpWt = resolveSafePath(this.worktreesRoot, `_apply_${Date.now()}`);
    const patchFile = path.join(this.worktreesRoot, `_patch_${Date.now()}.patch`);

    fs.writeFileSync(patchFile, params.patchContent, 'utf8');
    try {
      await execFileAsync('git', ['-C', repoPath, 'branch', '-D', safeBranch]).catch(() => {});
      await execFileAsync('git', [
        '-C',
        repoPath,
        'worktree',
        'add',
        '-b',
        safeBranch,
        tmpWt,
        params.baseCommit,
      ]);
      await execFileAsync('git', ['-C', tmpWt, 'apply', '--index', patchFile]);
      await execFileAsync('git', [
        '-C',
        tmpWt,
        '-c',
        'user.name=ORCA Genesis',
        '-c',
        'user.email=orca@local',
        'commit',
        '-m',
        `Apply ORCA Genesis winning patch (${safeBranch})`,
      ]);
      const rev = await execFileAsync('git', ['-C', tmpWt, 'rev-parse', 'HEAD']);
      return { branchName: safeBranch, commitHash: rev.stdout.trim() };
    } finally {
      fs.rmSync(patchFile, { force: true });
      await this.cleanupWorktree(repoPath, tmpWt, undefined, true).catch(() => {});
    }
  }

  pruneAllWorktrees(keepPaths: Set<string> = new Set()): string[] {
    if (!fs.existsSync(this.worktreesRoot)) return [];
    const removed: string[] = [];
    for (const entry of fs.readdirSync(this.worktreesRoot)) {
      const full = path.join(this.worktreesRoot, entry);
      if (keepPaths.has(full)) continue;
      if (fs.statSync(full).isDirectory()) {
        fs.rmSync(full, { recursive: true, force: true });
        removed.push(full);
      }
    }
    return removed;
  }

  async cleanupWorktree(
    repoPath: string,
    worktreePath: string,
    branchName?: string,
    force = false,
  ): Promise<void> {
    const safePath = resolveSafePath(this.worktreesRoot, path.relative(this.worktreesRoot, worktreePath));
    try {
      const args = ['-C', repoPath, 'worktree', 'remove'];
      if (force) args.push('--force');
      args.push(safePath);
      await execFileAsync('git', args);
    } catch {
      if (force && fs.existsSync(safePath)) {
        fs.rmSync(safePath, { recursive: true, force: true });
        await execFileAsync('git', ['-C', repoPath, 'worktree', 'prune']).catch(() => {});
      }
    }

    if (branchName) {
      await execFileAsync('git', ['-C', repoPath, 'branch', '-D', branchName]).catch(() => {});
    }
  }

  readFileInWorktree(worktreePath: string, relativePath: string): string {
    const target = resolveSafePath(worktreePath, relativePath);
    return fs.readFileSync(target, 'utf8');
  }

  writeFileInWorktree(worktreePath: string, relativePath: string, content: string): void {
    const target = resolveSafePath(worktreePath, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
  }
}
