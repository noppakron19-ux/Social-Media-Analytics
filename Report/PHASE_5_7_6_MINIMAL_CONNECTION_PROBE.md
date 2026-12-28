# Phase 5.7.6 — Minimal Read-only Connection Probe

## Implementation

Created `server/src/db/probe-readonly.ts` as a separate CLI diagnostic and added root script `server:probe-db-readonly`. The existing `server/src/db/verify-db.ts` was not changed.

The probe reuses the existing application Pool through a lazy import. Its injected `runMinimalReadOnlyProbe()` function is independently testable with a mock Pool and performs this sequence only:

1. Acquire one client.
2. Execute `BEGIN TRANSACTION READ ONLY`.
3. Execute one SELECT for database, schema, `transaction_read_only`, and `version()`.
4. Verify read-only is `on`, database is `social_analytics`, and schema is `public`.
5. Always attempt rollback after a BEGIN attempt, then release the client once and close the pool once.

It does not execute audit queries. It emits only a JSON summary containing status, fixed stage, sanitized error code, verification statuses, PostgreSQL major version when parseable, and cleanup statuses. Raw errors, connection details, usernames, credentials, and environment values are never emitted.

## Files Changed

- `server/src/db/probe-readonly.ts` — new minimal diagnostic entry point and injectable probe function.
- `package.json` — added `server:probe-db-readonly` script.
- `tests/phase-5-7-6-minimal-connection-probe.test.mjs` — mock-only focused lifecycle and failure tests.
- `Report/PHASE_5_7_6_MINIMAL_CONNECTION_PROBE.md` — this report.

## Focused Test Results

Command:

```text
node --import tsx --test tests/phase-5-7-6-minimal-connection-probe.test.mjs
```

Result: **10 tests passed, 0 failed** (8 top-level tests including nested database/schema mismatch cases).

Coverage includes success and exact query order, read-only mismatch, database/schema mismatch, connection failure, BEGIN failure, SELECT failure, rollback failure, and client release/pool shutdown behavior. Tests inject mocks and make no network or database connections.

## Validation

- `npm run server:typecheck` — passed.
- `npm run lint` — passed.
- `npm run build` — passed. Vite emitted existing configuration/chunk-size warnings; build completed successfully.
- `git diff --check` — passed; Git printed line-ending notices for unrelated existing files only.

## Safety Confirmation

- The new diagnostic command was **not executed**.
- No production PostgreSQL connection was attempted during implementation or testing.
- No production SQL, database write, DDL, schema audit, or privilege audit was performed.
- No `server/.env` value was read or printed.
- No Meta API, Firebase, Firestore, sync, checkpoint, or scheduler operation occurred.
- No dependency was installed.

The diagnostic is ready for a separately authorized operator invocation. Phase 5.8 was not started.
