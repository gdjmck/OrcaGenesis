import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  DeterministicCheckResult,
  EvaluationMetrics,
  EvaluationRecord,
  JudgeRubricResult,
  TaskAcceptance,
} from '@orca-genesis/domain';
import { runSandboxedCommand } from '@orca-genesis/sandbox';
import { generateId, nowIso, redactString } from '@orca-genesis/shared';

const execFileAsync = promisify(execFile);

export const EVALUATOR_VERSION = 'orca-eval-v0.2.0';

export interface BlindJudgeInput {
  /** Strictly blind: NO genome name, NO parent IDs, NO expected rank (Spec 11.2). */
  taskDescription: string;
  diff: string;
  changedFiles: string[];
  deterministicSummary: Array<{ name: string; passed: boolean; exitCode: number | null }>;
}

export interface BlindJudge {
  evaluate(input: BlindJudgeInput): Promise<JudgeRubricResult>;
}

/**
 * Deterministic Heuristic Blind Reviewer (Alpha baseline Judge).
 * Evaluates maintainability, scope discipline, and reasoning signals strictly from
 * diff & test outcomes without ever seeing candidate identity or lineage.
 */
export class HeuristicBlindJudge implements BlindJudge {
  async evaluate(input: BlindJudgeInput): Promise<JudgeRubricResult> {
    const warnings: string[] = [];
    const lines = input.diff.split('\n');
    const addedLines = lines.filter((l) => l.startsWith('+') && !l.startsWith('+++'));
    const removedLines = lines.filter((l) => l.startsWith('-') && !l.startsWith('---'));

    // Scope discipline: penalize huge sprawling diffs or zero edits
    let scopeDiscipline = 0.85;
    if (addedLines.length === 0 && removedLines.length === 0) {
      scopeDiscipline = 0.2;
      warnings.push('No code changes detected in git diff.');
    } else if (input.changedFiles.length > 10 || addedLines.length > 400) {
      scopeDiscipline = 0.55;
      warnings.push('Large change surface; verify scope discipline.');
    } else if (input.changedFiles.length <= 3 && addedLines.length <= 80) {
      scopeDiscipline = 0.95;
    }

    // Maintainability: check for input/error guards, modular functions, docs, and no debug leftovers
    const addedText = addedLines.join('\n');
    let maintainability = 0.72;
    if (
      /throw\s+new\s+(RangeError|TypeError|Error)/.test(addedText) ||
      /Number\.(isNaN|isInteger|EPSILON)|Math\.(min|max)|raise\s+ValueError/.test(addedText)
    ) {
      maintainability += 0.14;
    }
    if (/function\s+[a-zA-Z0-9_]+\s*\(|export\s+(class|function)\s+/.test(addedText)) {
      maintainability += 0.04;
    }
    if (/\/\*\*|\/\/|"""/.test(addedText)) {
      maintainability += 0.06;
    }
    if (/console\.log\(|\bdebugger\b|print\(["']DEBUG/i.test(addedText)) {
      maintainability -= 0.14;
      warnings.push('Leftover debug logging or debugger statement detected in diff.');
    }
    if (/TODO:\s*hack|FIXME/i.test(addedText)) {
      maintainability -= 0.08;
      warnings.push('Unresolved TODO/FIXME marker detected in diff.');
    }
    maintainability = Math.max(0, Math.min(1, Number(maintainability.toFixed(3))));

    // Correctness reasoning based strictly on deterministic check pass ratio
    const totalChecks = input.deterministicSummary.length;
    const passedChecks = input.deterministicSummary.filter((c) => c.passed).length;
    const correctnessReasoning = totalChecks > 0 ? Number((passedChecks / totalChecks).toFixed(3)) : 0.5;

    const score = Number(
      (correctnessReasoning * 0.5 + maintainability * 0.3 + scopeDiscipline * 0.2).toFixed(3),
    );

    return {
      evaluator_version: EVALUATOR_VERSION,
      blind_mode: true,
      is_sole_gate: false,
      score,
      dimensions: {
        correctness_reasoning: correctnessReasoning,
        maintainability,
        scope_discipline: Number(scopeDiscipline.toFixed(3)),
      },
      rationale: `Blind review of ${input.changedFiles.length} changed file(s) (+${addedLines.length}/-${removedLines.length} lines). Deterministic checks: ${passedChecks}/${totalChecks} passed.`,
      warnings,
    };
  }
}

/**
 * Optional Cross-Provider CLI LLM Blind Judge (v0.2).
 * Invokes a local CLI (`claude` or `codex`) strictly on anonymized BlindJudgeInput,
 * automatically falling back to HeuristicBlindJudge if CLI is unavailable or offline.
 */
export class CliLlmBlindJudge implements BlindJudge {
  private readonly fallback = new HeuristicBlindJudge();

  constructor(private readonly binary: 'claude' | 'codex' = 'claude') {}

  async evaluate(input: BlindJudgeInput): Promise<JudgeRubricResult> {
    const prompt = [
      'You are an anonymous, blind software engineering reviewer. Return ONLY valid JSON with keys: maintainability (0..1), scope_discipline (0..1), rationale (string), warnings (string[]).',
      `Task Description: ${input.taskDescription}`,
      `Deterministic Checks: ${JSON.stringify(input.deterministicSummary)}`,
      `Changed Files: ${input.changedFiles.join(', ') || 'none'}`,
      `Git Diff:\n${input.diff.slice(0, 6000)}`,
    ].join('\n\n');

    try {
      const args =
        this.binary === 'claude'
          ? ['-p', '--output-format', 'json', prompt]
          : ['exec', prompt];
      const { stdout } = await execFileAsync(this.binary, args, { timeout: 30_000 });
      const jsonMatch = stdout.match(/\{[\s\S]*\}/);
      if (!jsonMatch) return this.fallback.evaluate(input);
      const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
      const totalChecks = input.deterministicSummary.length;
      const passedChecks = input.deterministicSummary.filter((c) => c.passed).length;
      const correctnessReasoning = totalChecks > 0 ? Number((passedChecks / totalChecks).toFixed(3)) : 0.5;
      const maintainability = Math.max(0, Math.min(1, Number(parsed.maintainability ?? 0.75)));
      const scopeDiscipline = Math.max(0, Math.min(1, Number(parsed.scope_discipline ?? 0.8)));
      const score = Number(
        (correctnessReasoning * 0.5 + maintainability * 0.3 + scopeDiscipline * 0.2).toFixed(3),
      );
      return {
        evaluator_version: `${EVALUATOR_VERSION}-llm-${this.binary}`,
        blind_mode: true,
        is_sole_gate: false,
        score,
        dimensions: {
          correctness_reasoning: correctnessReasoning,
          maintainability: Number(maintainability.toFixed(3)),
          scope_discipline: Number(scopeDiscipline.toFixed(3)),
        },
        rationale: redactString(String(parsed.rationale ?? 'Blind LLM rubric evaluation completed.')).slice(0, 500),
        warnings: Array.isArray(parsed.warnings)
          ? parsed.warnings.map((w) => redactString(String(w)).slice(0, 200))
          : [],
      };
    } catch {
      return this.fallback.evaluate(input);
    }
  }
}

export interface EvaluateRunInput {
  runId: string;
  worktreePath: string;
  taskDescription: string;
  acceptance: TaskAcceptance;
  diff: string;
  changedFiles: string[];
  integrityViolations?: string[];
  durationMs: number;
  toolCallsCount: number;
  maxToolCalls: number;
  platformBudgetUsed: number | null;
  timeoutSeconds: number;
  signal?: AbortSignal;
}

/**
 * M07 Evaluation Engine
 * - Deterministic checks run FIRST and act as HARD GATES (Spec 11.2, ADR-005).
 * - Optional hidden tests are executed separately to prevent overfitting.
 * - Auxiliary Blind Judge scores maintainability & scope discipline without candidate identity.
 */
export class EvaluationEngine {
  constructor(private readonly judge: BlindJudge = new HeuristicBlindJudge()) {}

  async evaluate(input: EvaluateRunInput): Promise<EvaluationRecord> {
    const checks: DeterministicCheckResult[] = [];

    const checkSpecs: Array<{ name: string; command?: string; hardGate: boolean }> = [
      { name: 'unit_tests', command: input.acceptance.test_command, hardGate: true },
      { name: 'hidden_tests', command: input.acceptance.hidden_test_command, hardGate: true },
      { name: 'lint', command: input.acceptance.lint_command, hardGate: input.acceptance.required_checks.includes('lint') },
      { name: 'typecheck', command: input.acceptance.typecheck_command, hardGate: input.acceptance.required_checks.includes('typecheck') },
      { name: 'build', command: input.acceptance.build_command, hardGate: input.acceptance.required_checks.includes('build') },
    ];

    for (const spec of checkSpecs) {
      if (!spec.command) continue;
      const res = await runSandboxedCommand(spec.command, {
        cwd: input.worktreePath,
        timeoutMs: Math.min(180_000, input.timeoutSeconds * 1000),
        signal: input.signal,
      });
      checks.push({
        name: spec.name,
        command: spec.command,
        passed: res.exitCode === 0 && !res.timedOut && !res.cancelled,
        exit_code: res.exitCode,
        duration_ms: res.durationMs,
        stdout: res.stdout,
        stderr: res.stderr,
        truncated: res.truncated,
        hard_gate: spec.hardGate,
      });
    }

    if (input.integrityViolations && input.integrityViolations.length > 0) {
      checks.push({
        name: 'integrity_guard',
        command: 'sandbox_immutable_and_holdout_verification',
        passed: false,
        exit_code: 1,
        duration_ms: 1,
        stdout: '',
        stderr: input.integrityViolations.join('\n'),
        truncated: false,
        hard_gate: true,
      });
    }

    const hardGateChecks = checks.filter((c) => c.hard_gate);
    const hardGatePassed = hardGateChecks.length === 0 ? true : hardGateChecks.every((c) => c.passed);

    const testsPassed = checks.filter((c) => c.passed).length;
    const testsTotal = checks.length;

    const hiddenCheck = checks.find((c) => c.name === 'hidden_tests');
    const hiddenPassed = hiddenCheck ? (hiddenCheck.passed ? 1 : 0) : null;
    const hiddenTotal = hiddenCheck ? 1 : null;

    // Blind Judge (never receives candidate identity or lineage)
    const judgeResult = await this.judge.evaluate({
      taskDescription: input.taskDescription,
      diff: input.diff,
      changedFiles: input.changedFiles,
      deterministicSummary: checks.map((c) => ({
        name: c.name,
        passed: c.passed,
        exitCode: c.exit_code,
      })),
    });

    // Multi-dimensional metrics (Spec 11.1)
    const detPassRate = testsTotal > 0 ? testsPassed / testsTotal : 0;
    const quality = Number(
      (hardGatePassed ? detPassRate * 0.8 + judgeResult.score * 0.2 : detPassRate * 0.5).toFixed(4),
    );
    const reliability = hardGatePassed ? 1 : 0;
    const speedScore = Number(
      Math.max(0, Math.min(1, 1 - input.durationMs / Math.max(10_000, input.timeoutSeconds * 1000))).toFixed(4),
    );
    const toolEfficiency =
      input.toolCallsCount === 0
        ? 0.5
        : Number(
            Math.max(0, Math.min(1, 1 - Math.max(0, input.toolCallsCount - 3) / Math.max(10, input.maxToolCalls))).toFixed(4),
          );

    const metrics: EvaluationMetrics = {
      quality,
      reliability,
      speed_ms: input.durationMs,
      speed_score: speedScore,
      cost_units: input.platformBudgetUsed,
      cost_unknown: input.platformBudgetUsed === null,
      tool_efficiency: toolEfficiency,
      maintainability: judgeResult.dimensions.maintainability,
      hard_gate_passed: hardGatePassed,
      tests_passed: testsPassed,
      tests_total: testsTotal,
      hidden_tests_passed: hiddenPassed,
      hidden_tests_total: hiddenTotal,
    };

    const verdict: EvaluationRecord['verdict'] = hardGatePassed ? 'PASSED' : 'FAILED_HARD_GATE';

    return {
      id: generateId('eval'),
      run_id: input.runId,
      evaluator_version: EVALUATOR_VERSION,
      metrics,
      verdict,
      checks,
      judge: judgeResult,
      report_json: {
        evaluator_version: EVALUATOR_VERSION,
        hard_gate_passed: hardGatePassed,
        deterministic_checks_count: checks.length,
        changed_files: input.changedFiles,
        blind_judge_used: true,
        summary: hardGatePassed
          ? `All ${hardGateChecks.length} deterministic hard-gate check(s) passed.`
          : `Failed deterministic hard-gate check(s): ${hardGateChecks
              .filter((c) => !c.passed)
              .map((c) => c.name)
              .join(', ')}`,
      },
      created_at: nowIso(),
    };
  }
}
