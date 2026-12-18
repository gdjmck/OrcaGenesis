# Genome Specification (Schema v1.0)

Genomes are validated at runtime with Zod (`packages/genome/src/schema.ts`).

## Immutability & Hashing
- Every edit, clone, mutation, or crossover produces a new immutable record and version number.
- `hash` is `sha256:` over canonical sorted-key JSON of `GenomeConfig`.
- Secrets (API keys, tokens) are rejected by validation and redacted before storage.
- `tools.allowlist` cannot include forbidden capabilities (`secrets_access`, `unrestricted_network`, `modify_runtime`, `modify_evaluator`, `modify_safety_policy`, `sudo_exec`).

## Starter Templates
- `single-engineer` (`single`)
- `planner-executor` (`planner_executor`)
- `coder-reviewer` (`coder_reviewer`)
- `supervisor-team` (`supervisor`)
