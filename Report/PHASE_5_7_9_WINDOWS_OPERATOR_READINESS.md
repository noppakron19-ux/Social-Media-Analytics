# Phase 5.7.9 — Windows Operator Readiness

## Readiness Summary

**Static readiness: PASS.** The probe is exposed as a root npm script and can be invoked from the project root in Windows PowerShell. This phase did not execute it and does not claim that PostgreSQL is reachable from the operator's machine.

## Working Directory and Command

Exact project root:

```powershell
Set-Location -LiteralPath 'C:\Users\thato\OneDrive\Desktop\SocialAnalyze\Social-Media-Analytics'
npm run server:probe-db-readonly
```

The command is defined in the root `package.json` as `tsx server/src/db/probe-readonly.ts`.

## Prerequisites

- Windows PowerShell with Node.js **18 or later**. The installed `tsx` package declares Node `>=18.0.0`; the root package itself has no `engines` field.
- npm available on `PATH`.
- Project dependencies already installed, including the existing local `tsx`, `pg`, and `dotenv` packages. No dependency installation was performed for this audit.
- The operator's existing server configuration must be valid. This report did not inspect `.env` or verify its values.

## Probe Scope and Safety Review

Static inspection confirms the probe:

1. Lazily imports `pool` from `server/src/db/pool.ts`, which uses the same `env` and `pg.Pool` configuration as the application.
2. Acquires one client through `pool.connect()`.
3. Issues `BEGIN TRANSACTION READ ONLY`.
4. Executes one identity SELECT containing `current_database()`, `current_schema()`, `current_setting('transaction_read_only')`, and `version()`.
5. Verifies database `social_analytics`, schema `public`, and `transaction_read_only = 'on'` without issuing follow-up audit queries.
6. Attempts `ROLLBACK`, releases the client once, and closes the pool.
7. Emits a sanitized JSON summary with fixed stages, safe error codes, verification statuses, parsed PostgreSQL major version, and cleanup statuses. It does not emit raw driver messages, credentials, connection strings, usernames, or environment values.

No schema, privilege, category, sync-state, or integrity query is present in this diagnostic.

## Blockers and Limitations

- No static implementation blocker was found for an operator invocation from the project root.
- Runtime connection success is **UNVERIFIED**. Previous execution from the current environment timed out at `pool.connect`; this static audit does not resolve that network discrepancy.
- The command is intentionally not run in this phase. The operator must explicitly run the command in normal Windows PowerShell if they want the next authorized probe.

## Safety Confirmation

- Static inspection only; no probe command, PostgreSQL connection, or SQL was executed.
- No `server/.env` values were read or displayed.
- No source, package script, configuration, Docker, or database changes were made.
- No Meta API, Firestore, sync, checkpoint, or scheduler operation occurred.
- Phase 5.8 was not started.
