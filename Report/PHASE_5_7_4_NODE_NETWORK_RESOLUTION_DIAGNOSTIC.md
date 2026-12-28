# Phase 5.7.4 — Node PostgreSQL Network Resolution Diagnostic

## Results

### 1. Node.js `localhost` DNS resolution

The Node DNS lookup returned:

| Address family | Available |
|---|---|
| IPv4 | **Yes** |
| IPv6 | **Yes** |

No resolved addresses or unrelated network details are included. This lookup did not open a socket to PostgreSQL.

### 2. Diagnostic process environment

These results describe only the Node process launched for this diagnostic, not necessarily the process that runs the server:

| Variable | State | Matches source default if set |
|---|---|---|
| `PGHOST` | **Unset** | Not applicable |
| `PGPORT` | **Unset** | Not applicable |

Because these variables were unset in this diagnostic process, the source defaults would apply here if the application config module were loaded: `localhost` and `5432`. The application configuration was not imported for this check, and `server/.env` was not read.

## Configuration and Precedence

- `server/src/config/env.ts` computes its dotenv path from `import.meta.url`: `resolve(currentDir, '../../.env')`. From the module location this is the server-level `.env`, independent of the working directory.
- The source calls dotenv without `override: true`. Existing process environment values take precedence; missing values can be loaded from the file.
- The source defaults `PGHOST` to `localhost` and `PGPORT` to `5432`. `server/src/db/pool.ts` passes those resolved values explicitly to `pg.Pool`.
- Since this diagnostic process had both variables unset and the file was deliberately not read, the effective endpoint used by the application process remains **UNVERIFIED**. The server process can also have a different inherited environment from this interactive diagnostic process.

## Timeout Interpretation

Both IPv4 and IPv6 answers are available for `localhost`. The source config passes the hostname rather than pinning an address family, so Node's socket/DNS selection can differ from a separate TCP test that may have reached one family. This is a **plausible cause**, not a confirmed cause: no Node TCP connection or PostgreSQL connection was attempted, and this check did not determine which family the earlier application process selected.

Other unresolved possibilities include a different `server/.env` endpoint or a process-level override in the server's launch environment. The current diagnostic process being unset does not establish that the server process was also unset.

## Enhanced Verifier Stage Handling

Static inspection of `server/src/db/verify-db.ts` confirms:

- It initializes its safe stage to `pool.connect` before awaiting `pool.connect()`.
- After a client is acquired, it changes the stage to `transaction.begin-read-only` before issuing `BEGIN TRANSACTION READ ONLY`.
- A failure is reported as a safe stage plus error code, not the raw error message.

Thus, when executed, that verifier distinguishes acquisition from read-only transaction-start failures. It was not executed in this phase.

## Exact Recommended Next Step

Have the operator privately compare the server process's effective `PGHOST`/`PGPORT` with the already verified Docker-published endpoint, accounting for process variables overriding the server-level dotenv file. Do not share the values. If they match and the timeout persists, the next diagnostic should report only the verifier's allowlisted failure stage and safe error code; do not try alternate hosts or credentials. Any subsequent database probe must remain read-only and first confirm `transaction_read_only = on`.

## Safety Confirmation

- Node DNS lookup only; no PostgreSQL connection and no SQL.
- Did not read or display `server/.env`.
- Did not print actual `PGHOST` or `PGPORT` values.
- Did not change source, configuration, services, or containers.
- No sync, Meta API, or Firestore operation occurred.
