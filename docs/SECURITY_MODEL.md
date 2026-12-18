# Security Model

## Controls Implemented in Alpha 0.1
1. **Worktree Isolation**: Every Run executes in its own Git Worktree and branch (`orca/run-*`), protecting main branches and preventing cross-candidate file clobbering.
2. **Path Traversal Protection**: `resolveSafePath` blocks any path escaping the workspace or worktree root.
3. **Command Allowlist & Denylist**: `validateCommandSafety` rejects dangerous binaries/patterns (`sudo`, `rm -rf /`, `curl`, `wget`, `ssh`, `git push`, `printenv`, etc.) and restricts executables to a safe allowlist.
4. **Environment Isolation**: Subprocesses only inherit an explicit safe env allowlist (`PATH`, `HOME`, `USER`, `LANG`, `TMPDIR`, `NODE_ENV`, `CI`, `TERM`).
5. **Secret Redaction**: `redactSecrets` / `redactString` strips API keys, GitHub/Google/OpenAI tokens, Bearer headers, and sensitive JSON keys before writing to SQLite, Traces, Artifacts, or Exports.
6. **Budget Guard**: Enforces 80% warning, 95% stop non-critical, and 100% hard-stop limits.
7. **Human-Governed Promotion**: Genomes cannot escalate tool permissions or self-promote.
