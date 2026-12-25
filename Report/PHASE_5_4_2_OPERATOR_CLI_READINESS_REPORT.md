# Phase 5.4.2 — Operator CLI Readiness Report

## Result

Implemented an explicitly invoked, local operator CLI for the PostgreSQL ingestion service and documented its environment variables. The legacy `sync:facebook` command is unchanged and remains separate.

## Files Changed

- `server/.env.example` — documented the ingestion variables, their required/optional status, configuration source, checkpoint directory requirement, and token handling rules. Secret values remain blank.
- `server/src/sync/operatorCli.ts` — added a testable CLI wrapper that calls the PostgreSQL `SyncService` factory and prints only an allow-listed summary.
- `server/src/sync/runSync.ts` — added the explicit command entry point and assigns the wrapper's exit code to `process.exitCode`.
- `package.json` — added `server:sync-postgres`; kept the legacy `sync:facebook` script unchanged.
- `tests/phase-5-4-2-operator-cli.test.mjs` — added isolated tests using injected service implementations; no external services are used.
- `PHASE_5_4_2_OPERATOR_CLI_READINESS_REPORT.md` — this report.

No actual `.env` file was read or modified.

## CLI Design and Invocation

Run only when an operator explicitly requests ingestion:

```text
npm run server:sync-postgres
```

This invokes `tsx server/src/sync/runSync.ts`, which calls `createDefaultSyncService()` through the CLI wrapper. The service continues to use the existing bounded settings: page size 50, maximum 5 pages, and 2 retry attempts by default. The wrapper does not add an HTTP route or scheduler. The SyncService remains responsible for its advisory-lock and database-client cleanup lifecycle.

The CLI emits one JSON summary containing only status, page/post counters, and (when valid) a safe error code. It omits Sync Log IDs, response bodies, URLs, post text, credentials, and arbitrary error messages. Exit codes are `0` for success, `1` for failed execution, `2` for partial/incomplete work, and `3` when another run already holds the lock.

## Environment Template

`server/.env.example` now documents:

| Variable | Requirement | Purpose / validation |
| --- | --- | --- |
| `TRACKED_FACEBOOK_PAGE_ID` | Required | The configured single tracked Page, `472557406152242`. |
| `META_GRAPH_API_VERSION` | Required | Must match the `vN.N` format. The template does not claim that Meta currently supports a version. |
| `META_PAGE_ACCESS_TOKEN` | Required secret | Blank in the template; set only in the ignored `server/.env` or server process environment. Never use a `VITE_` name. |
| `META_SYNC_CHECKPOINT_PATH` | Required | Absolute private directory path, not a filename. |
| `META_SYNC_PAGE_SIZE` | Optional | Default 50; valid range 1–100. |
| `META_SYNC_MAX_PAGES` | Optional | Default 5; valid range 1–100. |
| `META_SYNC_RETRY_COUNT` | Optional | Default 2; valid range 0–5. |

The comments distinguish the new server configuration from legacy `scripts/.env`. The CLI uses the server process environment; server configuration loads `server/.env` through the existing server config module. The template contains no real token.

## Security Safeguards

- The CLI has no HTTP route, public trigger, or scheduler.
- It does not import or invoke the legacy Firestore sync script.
- The CLI summary is constructed field by field; unknown service result fields and thrown error details are discarded.
- A thrown error is summarized as `OPERATOR_SYNC_FAILED`; no raw error text is printed.
- The new npm script is distinct from `sync:facebook`.
- No database credentials or Meta token are passed as command-line arguments.

## Test and Validation Results

- `node --experimental-strip-types --test tests/phase-5-4-2-operator-cli.test.mjs`: **5 passed, 0 failed**.
- `npm run server:typecheck`: passed.
- `npm run lint`: passed.
- `npm run build`: passed. Existing Vite warnings about the `__dirname` config loader and bundle chunk size remain non-fatal.
- `git diff --check`: passed. Git printed a line-ending advisory for an existing file; no whitespace errors were found.

Tests inject a fake service and writer. They verify service invocation and legacy-script separation, allow-listed success output, redacted thrown errors, non-zero failure exit, and non-zero partial/already-running exits. They make no network or database calls.

## Remaining Blockers

- Meta token validity, token type/expiry, granted permissions, App mode/review, and current Graph API version support remain unverified and must be checked by the system owner.
- PostgreSQL connectivity and Page resolution remain unverified in this phase.
- The CLI entry point is intentionally not run during validation. An operator must configure the real server environment and separately authorize a controlled live run.
- Checkpoint directory privacy still depends on the operator choosing a private absolute path. POSIX permission bits are best-effort on Windows, where ACLs determine access.
- Existing ingestion limitations remain: no exactly-once counter accounting across the database-commit/checkpoint-write crash window, possible stale `running` logs after abrupt termination, and no explicit Meta `Retry-After` support or dedicated request timeout.

## Operations Not Performed

No Meta Graph API, PostgreSQL, Firebase, or Firestore operation occurred. No synchronization command, migration, seed, or database write was run. No real secret `.env` file was inspected or changed, no dependencies were installed, and the API server was not started.

**Phase 5.4.2 is complete. Phase 5.4.3 was not started.**
