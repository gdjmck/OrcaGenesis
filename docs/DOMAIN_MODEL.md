# Domain Model

Core entities persisted in SQLite (`packages/database/src/schema.ts`):

1. `AgentGenome` (`agent_genomes`) — Immutable versioned configuration with `hash`, `parent_ids`, and `mutation_meta`.
2. `AgentInstance` (`agent_instances`) — Role execution instance within a Run.
3. `AgentSession` (`agent_sessions`) — External runtime provider session mapping.
4. `Task` (`tasks`) — Engineering task with explicit `acceptance` criteria and `budget`.
5. `Workflow` (`workflows`) — Reusable collaboration graph templates.
6. `Experiment` (`experiments`) — Research hypothesis, task set, genome set, replicates, evaluator version.
7. `ExperimentRun` (`experiment_runs`) — Single reproducible execution with immutable `RunSnapshot`, `usage` (marked `unknown` when unavailable), and `platform_budget_used`.
8. `Evaluation` (`evaluations`) — Deterministic checks, hard-gate verdict, multi-objective metrics, and blind judge rubric.
9. `Trace` (`traces`) — Append-only ordered event stream (`run_id + sequence`), redacted before persistence.
10. `Generation` (`generations`) — Evolutionary generation population, Pareto ranks, and selection/elimination reasons.
11. `Artifact` (`artifacts`) — Checksummed files (`git_diff`, `test_log`, `judge_report`, `export_report`).
12. `Promotion` (`promotions`) — Automated verification gate summary + human approval audit trail.
13. `AgentMessage` (`agent_messages`) — Structured inter-agent handoffs referencing artifacts.
14. `MemoryEntry` (`memory_entries`) — Run-scoped or experiment-scoped evidence records.

## Run State Machine

`DRAFT -> READY -> QUEUED -> STARTING -> RUNNING -> EVALUATING -> SUCCEEDED | REJECTED | FAILED`
Cancellation: `RUNNING -> CANCELLING -> CANCELLED`. Service restart recovery: active runs transition to `INTERRUPTED`.
