# ORCA Genesis v0.1-alpha Release Notes

## Delivered Capabilities
- Immutable Genome Registry & Engine (Zod schema, canonical SHA-256 hash, diff, constrained mutation, compatible crossover, 4 starter templates).
- Git Worktree Sandbox Manager with command allowlist/denylist, env isolation, process-tree kill, and path traversal guards.
- Provider-neutral Runtime Adapter with real `CodexRuntimeAdapter` and deterministic `MockCodexAdapter`.
- Ordered Trace & Artifact Observatory with pre-persistence secret redaction and WebSocket streaming.
- Deterministic Hard-Gate Evaluation Engine + Blind Heuristic Reviewer.
- Multi-objective Pareto Front Evolution Controller, Generation lineage tracking, and Human-Governed Promotion gates.
- Full REST API + WebSocket server (`apps/api`) and 8-view React Dashboard (`apps/web`).

## Known Limitations (Alpha 0.1)
- Single-user local-first SQLite deployment; no multi-tenant auth or remote workers.
- Real `CodexRuntimeAdapter` requires `codex` CLI installed and authenticated locally; falls back to `MockCodexAdapter` when unavailable.
- Provider usage is marked `unknown` unless explicitly emitted by the underlying runtime CLI.
