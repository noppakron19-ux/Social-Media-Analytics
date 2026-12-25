# Phase 5.4.6 — Read-only Verification Failure Diagnosis

## Root Cause

The failure occurs before PostgreSQL authentication or any SQL statement: `pool.connect()` fails with Node/PostgreSQL error code **`ENOTFOUND`**. A safe in-process config check found that the effective `PGHOST` loaded by the server configuration is **not classified as `localhost`, `127.0.0.1`, or `::1`**. The parent process did not have `PGHOST` set, so the effective value came from the server configuration loaded by `server/src/config/env.ts`.

This explains why `Test-NetConnection localhost -Port 5432` can pass while the application still fails: that command tests `localhost`, but the application pool is currently using a different, unresolvable host value. The actual host value was not printed or included here. The reported Backend startup is not proof of a successful PostgreSQL connection because `pg.Pool` connects lazily on the first query.

## Evidence from Source and Safe Diagnostics

1. `server/src/config/env.ts` loads dotenv from `server/.env` using `resolve(currentDir, '../../.env')`, then sets `env.pg.host` from `process.env.PGHOST` or falls back to `localhost`. It trims the value but does not validate that it is a resolvable hostname or reject a port embedded in the host value.
2. `server/src/db/pool.ts` passes `env.pg.host` directly to `new Pool()` and sets a 5-second connection timeout. Creating the pool does not establish a connection immediately.
3. A one-off diagnostic using the existing pool returned safe code `ENOTFOUND` at connection setup. No SQL stage was reached.
4. A separate check that did not print the host value reported: no inherited `PGHOST` in the process, and effective host class `other` (not a loopback host).
5. The repository's `server:verify-db` command was not run during this diagnosis. No actual `.env` contents were opened or printed.

## `verify-db.ts` Error Handling and Transaction Behavior

- The verifier runs `SELECT 1`, a parameterized target-Page SELECT, and a Categories SELECT. These statements are read-only.
- A single broad `catch` discards the original exception and always prints `Read-only database verification failed. Check server/.env and local PostgreSQL availability.` It therefore hides the failing operation and the safe database/OS error code.
- It does **not** run `BEGIN TRANSACTION READ ONLY` and does **not** issue `ROLLBACK`. It uses `pool.query()` for each SELECT; PostgreSQL's implicit statement transactions end individually. This is read-only in current behavior, but it does not provide the explicit read-only transaction requested in later audit instructions.
- `finally` calls `pool.end()`. If that cleanup itself rejects, it is not caught by the current `finally` block.
- On a successful run, it prints the matching Page row (including its name) and every Category row. That is not a secret leak, but count/status-only output would disclose less data for a verifier.

## Findings

| Finding | Classification | Explanation |
| --- | --- | --- |
| Effective configured host is not a local loopback host and connection returns `ENOTFOUND` | **BLOCKER** | The application is not targeting the host tested by `Test-NetConnection localhost`. The effective value came from `server/.env` under the current process environment. |
| Generic catch hides the failing stage and safe error code | **WARNING** | The displayed message cannot distinguish DNS, authentication, missing database, missing table, or insufficient privilege. In this case, separate safe diagnostics identified connection-time `ENOTFOUND`. |
| No explicit read-only transaction / rollback in `verify-db.ts` | **WARNING** | Current SQL is SELECT-only, but the verifier does not use the requested explicit `BEGIN READ ONLY` transaction boundary. |
| Backend startup proves PostgreSQL connectivity | **BLOCKER (incorrect assumption)** | Pool construction is lazy; the API can start before a query attempts a database connection. |
| PostgreSQL database credentials are valid | **UNVERIFIED** | Authentication was not reached because hostname resolution failed first. |
| Database/schema/tables exist and Page/Categories can be queried | **UNVERIFIED** | No SQL was executed in the diagnostic attempt. |

## Narrowest Recommended Fix

1. Correct the effective `PGHOST` value in the **server environment source** (`server/.env` or the process environment used to launch `npm run server:verify-db`) to `localhost` or `127.0.0.1`. Keep the port only in `PGPORT` (`5432`). Do not print the host or credentials in logs. Since the current process had no inherited `PGHOST`, check that the edit was made in `server/.env`, not only in the root `.env` or another shell/application configuration.
2. In a later narrowly scoped code change, make the verifier report a fixed operation label and safe error code only, for example `stage: pool.connect` plus `code: ENOTFOUND`. Never log `error.message`, a connection string, or config values.
3. Optionally use one checked-out client for `BEGIN TRANSACTION READ ONLY`, run the existing SELECTs, then `ROLLBACK` in `finally` if the transaction began. Catch rollback/pool cleanup errors and report only fixed codes. Consider returning Page status and Category count instead of all names/rows.
4. After the host configuration is corrected, the operator can rerun the read-only verifier. If the error changes to an SQLSTATE, diagnose that stage separately; do not infer credentials are wrong from this `ENOTFOUND` result.

## Safety Confirmation

No source file was modified. No actual `.env` contents or secret values were inspected or printed. The diagnostic did not establish a PostgreSQL connection, did not reach `BEGIN`, and executed no SQL. No Meta/Firebase call, sync, or database write occurred.
