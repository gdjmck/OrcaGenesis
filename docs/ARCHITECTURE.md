# ORCA Genesis Architecture (Alpha 0.1)

## Architectural Principles & ADRs

| ADR | Decision | Implementation |
|---|---|---|
| ADR-001 | Modular Monolith | Single monorepo (`apps/api`, `apps/web`, `packages/*`) with strict package boundaries |
| ADR-002 | Local SQLite + File Artifacts | `better-sqlite3` + Drizzle ORM in WAL mode; checksummed local files in `artifacts/` |
| ADR-003 | Git Worktree Isolation | `WorktreeSandboxManager` creates dedicated branch/directory per Run in `worktrees/` |
| ADR-004 | Codex-First, Provider-Neutral Adapter | `RuntimeAdapter` interface + `CodexRuntimeAdapter` (`codex` CLI) + `MockCodexAdapter` |
| ADR-005 | Deterministic Tests First, Blind Judge Auxiliary | Hard-gate test checks run before `HeuristicBlindJudge`; judge never sees candidate identity |
| ADR-006 | Immutable Genome & Run Snapshots | Canonical SHA-256 hash; every Run persists `RunSnapshot` (genome, base commit, evaluator version) |
| ADR-007 | Human-Governed Evolution | Runtime/safety cannot be mutated; Promotion requires explicit human approval |
| ADR-008 | Multi-Objective Pareto Optimization | Non-dominated sorting across Quality, Reliability, Speed, Tool Efficiency, Maintainability |

## Resource Baseline

Designed for Apple Silicon (Mac mini M2 Pro, 16GB RAM): default `maxConcurrentRuns = 2` (configurable 1–3), bounded queue (`maxQueueSize = 50`), and process-tree termination on cancel/timeout.
