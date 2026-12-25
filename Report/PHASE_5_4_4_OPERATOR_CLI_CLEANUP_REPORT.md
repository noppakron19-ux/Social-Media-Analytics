# Phase 5.4.4 — Operator CLI Cleanup Report

## Files Changed

- `server/src/sync/operatorCli.ts` — added an injectable pool closer and guaranteed a single awaited pool shutdown in `finally`, after the SyncService operation settles.
- `tests/phase-5-4-2-operator-cli.test.mjs` — expanded mock tests for pool lifecycle, ordering, exit codes, and sanitized cleanup failure output.
- `PHASE_5_4_4_OPERATOR_CLI_CLEANUP_REPORT.md` — this report.

`server/src/sync/runSync.ts`, `server/src/db/pool.ts`, SyncService business logic, the legacy Firestore sync, and package scripts were not changed.

## Cleanup Design

The shared PostgreSQL pool is exported as `pool` from `server/src/db/pool.ts`. The CLI's default closer dynamically imports that same module and awaits `pool.end()`.

`runOperatorSyncCli()` first awaits service creation and `SyncService.run()`. Only after the run resolves or throws does its `finally` block call the pool closer, exactly once. This allows SyncService to finish its own transaction rollback/commit, advisory-lock release, and client release before pool shutdown begins. The CLI does not duplicate SyncService cleanup.

The pool closer is injectable in unit tests. A shutdown exception is swallowed as a raw error and represented only by `POOL_SHUTDOWN_FAILED`. If the sync otherwise succeeded but pool shutdown failed, the CLI reports a failed CLI outcome and returns exit code 1. For regular completed outcomes, exit codes remain unchanged: success 0, failed 1, partial 2, already-running 3.

## Test Results

Focused mock test command:

```text
node --experimental-strip-types --test tests/phase-5-4-2-operator-cli.test.mjs
```

Result: **12 passed, 0 failed** (8 top-level cases including nested outcome cases).

Coverage verifies:

- Pool close after success, failure, partial, and already-running outcomes.
- Pool close after an unexpected thrown error.
- Pool close happens exactly once and after `SyncService.run()` has settled.
- Existing status exit codes remain unchanged.
- Raw cleanup errors and secret-like strings are not included in CLI output.
- Pool shutdown failure after a successful sync produces a sanitized failed CLI outcome.

All test dependencies are mocks. The default pool closer is checked statically to call the exported shared pool's `end()`; it is not invoked by tests.

## Validation

- `npm run server:typecheck`: passed.
- `npm run lint`: passed.
- `npm run build`: passed. Vite emitted existing non-fatal config-loader and bundle-size warnings.
- `git diff --check`: passed. Git emitted a line-ending advisory for an existing workspace file, not a whitespace error.

## Safety Confirmation

No actual `.env` file was read. No PostgreSQL connection, Meta request, Firebase/Firestore access, synchronization command, migration, seed, or database write was performed. No dependency was installed and no schema was changed.

**Phase 5.4.4 is complete. No later phase was started.**
