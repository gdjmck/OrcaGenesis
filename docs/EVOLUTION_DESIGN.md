# Evolution & Evaluation Design

## Evaluation Pipeline (M07)
1. **Deterministic Hard Gates**: Public unit tests, optional hidden validation tests, lint/typecheck/build commands execute inside the isolated worktree via `runSandboxedCommand`.
2. **Auxiliary Blind Judge**: Receives only task description, `git diff`, changed files, and deterministic check pass/fail summary — never candidate name, parent IDs, or expected rank.

## Multi-Objective Pareto Selection (M12)
- Objectives: `Quality`, `Reliability`, `Speed`, `Tool Efficiency`, `Maintainability`.
- Hard-gate pass rate strictly dominates hard-gate failure.
- Non-dominated sorting assigns Pareto Ranks (Rank 1 = Pareto Front).
- Selection retains Pareto elites + preserves topology diversity.

## Promotion Governance
- Requires independent replicates (`>= requiredReplicates`), 100% hard-gate pass rate, and non-negative quality delta vs baseline.
- Always creates a `pending_approval` record; final promotion requires explicit human approval (`POST /api/v1/promotions/:id/approve`).
