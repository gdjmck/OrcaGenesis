# ORCA Genesis (v0.2)

Local-first **Self-Evolving Multi-Agent Software Engineering & Experiment Platform**.

ORCA Genesis establishes a reproducible **"Design -> Execute -> Measure -> Evolve -> Verify"** engineering loop with immutable Agent Genomes, graph-driven DAG & `Coder <-> Reviewer` feedback loops, holdout-isolated Git Worktree execution, deterministic hard-gate evaluation + blind review, failure-informed reflective Pareto evolution, statistical significance (`pass@k`, 95% Bootstrap CI, Train/Holdout validation), and human-governed Promotion.

## Quick Start

```bash
# 1. Install workspace dependencies
npm install

# 2. Initialize SQLite database, seed starter Genomes, and create benchmark fixture repo
npm run db:init

# 3. Run the automated Alpha 0.1 end-to-end experiment & evolution demo
npm run demo

# 4. Launch API (http://127.0.0.1:4310) + Dashboard UI (http://localhost:5173)
npm run dev
```

## Verification & Tests

```bash
npm run typecheck
npm test
npm run build
```

## Monorepo Layout

- `apps/api` — Fastify REST API + WebSocket live Trace server, Multi-Gen Auto-Evolve, Benchmark Harvester & Patch Apply endpoints
- `apps/web` — React + Vite Dashboard (Pareto Scatter & 5-Axis Radar Charts, Unified Diff & Run A/B Comparator, Genome Diff/Crossover Lab, Benchmark Hub)
- `packages/shared` — Config, structured logger, canonical JSON hashing, secret redaction, safe path guard
- `packages/domain` — Core entities, Run state machine, error codes, unified event envelopes
- `packages/database` — SQLite + Drizzle ORM schema, versioned migrations (`0001`–`0002`), transactional repositories
- `packages/genome` — Genome Schema validation, immutable SHA-256 hash, diff, failure-informed `reflective_mutation`, compatible crossover, 5 starter templates
- `packages/sandbox` — Git Worktree isolation, Holdout Ephemeral Test Isolation, Immutable Test Guard, untracked new-file diffs, `node_modules` warm symlink, safe branch patch application
- `packages/runtime` — Provider-neutral `RuntimeAdapter`, real `CodexRuntimeAdapter`, `ClaudeCodeRuntimeAdapter`, and deterministic `MockCodexAdapter`
- `packages/observability` — Ordered Trace writer (`run_id + sequence`), secret redaction, WebSocket pub/sub, checksummed Artifact store
- `packages/evaluation` — Deterministic hard-gate + integrity-guard test runner, Heuristic & optional CLI LLM Blind Judge
- `packages/orchestration` — Graph-driven DAG & `Coder <-> Reviewer` feedback orchestrator, public-test retry, Budget Guard, scoped Memory retrieval, 4-category Benchmark Suite & Git Commit Harvester
- `packages/evolution` — Multi-objective Pareto ranking, Multi-Gen Auto-Evolve, Train/Holdout validation split, `pass@k` & 95% Bootstrap CI + Mann-Whitney U stats, human-governed Promotion (Approve/Reject), JSON/CSV/Markdown export

## Documentation

- [Architecture & ADRs](docs/ARCHITECTURE.md)
- [Domain Model](docs/DOMAIN_MODEL.md)
- [Runtime Adapter Spec](docs/ADAPTER_SPEC.md)
- [Genome Specification](docs/GENOME_SPEC.md)
- [Evolution Design](docs/EVOLUTION_DESIGN.md)
- [Security Model](docs/SECURITY_MODEL.md)
- [Roadmap](docs/ROADMAP.md)
- [Alpha 0.1 Release Notes](docs/RELEASE_NOTES_v0.1.md)
