# Runtime Adapter Specification

All agent providers implement `RuntimeAdapter` (`packages/runtime/src/interface.ts`):
- `getCapabilities()` — Honest runtime capability declaration (`available`, `streaming`, `session_resume`, `tool_events`, `usage_reporting`, `structured_output`, `cancellation`).
- `validateConfig(genome)` — Validates compatibility before spawning.
- `startSession(params)` / `sendMessage(sessionId, msg)` / `streamEvents(sessionId)` / `waitForCompletion(sessionId)` / `cancel(sessionId)` / `getStatus(sessionId)` / `closeSession(sessionId)`.

## CodexRuntimeAdapter
- Probes `codex --version` and declares `available: false` if missing.
- Executes `codex exec --json` inside the isolated Git Worktree.
- Parses NDJSON events into unified Trace events and terminates the process group on cancel/timeout.
- Only sets `usage.source = 'provider_reported'` if the CLI actually emits structured token usage; otherwise marks `unknown`.

## MockCodexAdapter
- Deterministic offline/CI adapter used when `provider === 'mock'` or when `codex` CLI is unavailable and fallback is enabled.
- Never fabricates token/billing usage (`source: 'unknown'`).
