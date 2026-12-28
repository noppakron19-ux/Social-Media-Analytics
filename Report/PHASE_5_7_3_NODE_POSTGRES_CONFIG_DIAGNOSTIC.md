# Phase 5.7.3 — Node.js PostgreSQL Configuration Diagnostic

## Executive Summary

The application explicitly passes `env.pg.host` and `env.pg.port` to `pg.Pool`; source defaults are `localhost` and `5432`. The configuration module loads `server/.env` using a path resolved from the module's own file location, not from the process working directory. Existing process environment variables take precedence because dotenv is called without `override: true` and the code reads `process.env` after loading.

The prior probe reported `ETIMEDOUT`, but its catch output combined client acquisition and the `BEGIN` step. Therefore source and recorded probe output do not prove which stage timed out. It is plausible for `ETIMEDOUT` to happen before a PostgreSQL session is established: the Pool has a 5,000 ms connection/acquisition timeout. No connection or SQL was attempted for this diagnostic.

## Configuration Resolution Flow

1. `server/src/config/env.ts` derives `currentDir` from `fileURLToPath(import.meta.url)` (line 5).
2. It loads `resolve(currentDir, '../../.env')` (line 6). For this module under `server/src/config/`, that resolves to the server-level `.env`; it does not depend on the caller's current working directory.
3. Dotenv's default behavior does not replace environment variables that already exist in `process.env`. The application then reads process environment variables and applies defaults/validation.
4. `server/src/db/pool.ts` passes the resolved config values explicitly as `host`, `port`, `database`, `user`, and `password` to one `pg.Pool` instance (lines 4–10). There is no connection URI in this pool construction.

No contents of `server/.env` were read, and no environment values were displayed.

## Safe Defaults and Overrides

| Setting | Resolution from inspected source |
|---|---|
| Host | `PGHOST` if present in the process environment; otherwise the source default is `localhost`. |
| Port | `PGPORT` if present and valid; otherwise the source default is `5432`. Valid range is 1–65535. |
| Database | `PGDATABASE` if present; otherwise `social_analytics`. |
| User / password | `PGUSER` and `PGPASSWORD` are required; values not inspected or shown. |
| SSL mode | `PGSSLMODE` if provided; otherwise `disable`. Allowed values are `disable`, `require`, and `verify-full`. |
| Pool connection/acquisition timeout | `connectionTimeoutMillis: 5_000`. |
| Pool size | `max: 10`. |
| Idle timeout | `idleTimeoutMillis: 30_000`. |

Only source-defined safe defaults are stated above. Effective host, port, database, user, password, and SSL configuration at the time of the earlier probe are unknown because actual environment values were not inspected.

### Environment Override Finding

**WARNING:** Shell/process environment variables can override values from `server/.env`, including `PGHOST` and `PGPORT`. The pool does not read `PGHOSTADDR` directly in the inspected code; it passes the resolved `PGHOST` value as the explicit `host` option. No application-level alternate host fallback is present.

## Host Address Family

The source-level default is the hostname `localhost`, not a literal `127.0.0.1` or `::1`. The inspected application does not pin an address family or resolve/log the hostname itself. Node.js/OS name resolution and the `pg`/socket connection path determine which address is attempted. Consequently, the actual address family used by the failed probe is **UNVERIFIED**. This diagnostic did not perform DNS lookup or a network connection.

## Probe and Verifier Timeout Handling

- The enhanced verifier sets a safe stage to `pool.connect` before awaiting `pool.connect()` (verify-db.ts around lines 289–292), then changes the stage to `transaction.begin-read-only` before issuing `BEGIN TRANSACTION READ ONLY` (around lines 293–295). If that verifier were run, its safe failure output can distinguish those stages. It was not run in this diagnostic.
- The Phase 5.7.2 ad-hoc probe awaited `pool.connect()`, then awaited `BEGIN`, but its catch reported a combined `connect-or-begin` stage. Its `ETIMEDOUT` result therefore does not identify whether a client was acquired or whether BEGIN completed.
- Because `pg.Pool` is configured with a 5-second connection/acquisition timeout, `ETIMEDOUT` can occur before PostgreSQL accepts a session, including while opening a TCP socket or waiting for a pool client. It can also be reported at another network operation. The observed code alone does not establish the exact cause.

## Plausible Causes Supported by Source Evidence

1. **Effective `PGHOST` or `PGPORT` differed from source defaults.** These are read from `process.env`; dotenv does not overwrite pre-existing process values. The effective values are unknown.
2. **Address-family/name-resolution path for `localhost`.** The source uses a hostname and does not pin IPv4/IPv6; the Node connection could resolve differently from a separate Windows TCP test. This is plausible, not proven.
3. **Connection/acquisition timeout before a session.** Pool timeout is 5,000 ms and the previous probe grouped acquisition and BEGIN failures, so the point of failure is unknown.
4. **The app process and manual connectivity test may have had different environment/configuration contexts.** The code uses process environment precedence, while a manual TCP test only tests a host/port and not the app's database credentials or protocol setup. No credentials or application connection was tested here.

No evidence from this static review supports selecting one cause as definitive.

## Recommended Next Diagnostic Step

Have the operator compare, privately and without sharing values, the Node process's effective host/port with the already-confirmed Docker published endpoint. Then use a diagnostic that reports only an allowlisted stage (`pool.connect`, `transaction.begin-read-only`, or `identity-read`) and a safe error code. If address-family resolution remains a question, perform a local DNS-only lookup of `localhost` and report only whether IPv4 and/or IPv6 results exist; do not attempt alternate hosts or database connections in this phase. Keep credentials and all non-allowlisted environment values out of output.

## Safety Confirmation

- Static source inspection only; no PostgreSQL connection and no SQL were executed.
- No `server/.env` was read.
- No credential, token, connection string, or effective environment value was exposed.
- No configuration, source code, service, or container was changed.
- No sync, Meta API, or Firestore operation occurred.
