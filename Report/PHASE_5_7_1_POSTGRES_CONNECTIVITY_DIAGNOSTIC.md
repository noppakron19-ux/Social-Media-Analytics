# Phase 5.7.1 — PostgreSQL Connectivity Diagnostic

## Summary

The app's source defaults to `localhost:5432` (unless process environment overrides it). At diagnostic time, Windows TCP connectivity to `localhost:5432` failed and `netstat` showed no listener on port 5432. Docker commands could not access the Docker API, so container status, health, and published port mapping could not be confirmed.

These observations support that the local endpoint was not reachable at diagnostic time. They do **not** establish the cause of the prior production `ETIMEDOUT`, nor whether the named PostgreSQL container is running. No automatic remediation was attempted.

## Checks

| Check | Result | Evidence / limitation |
|---|---|---|
| Docker daemon / API availability | **INACCESSIBLE** | `docker version` could not retrieve server version; `docker ps` returned permission denied connecting to `npipe:////./pipe/dockerDesktopLinuxEngine`. This is an access failure from this process, not proof that the daemon is stopped. |
| `social-analytics-db` container | **UNVERIFIED** | Docker API permission prevented listing/filtering containers. |
| Published port mapping | **UNVERIFIED** | Container metadata was unavailable due Docker API permission failure. |
| Windows TCP `localhost:5432` | **FAIL** | `Test-NetConnection` reported `TcpTestSucceeded=False`. Its underlying CIM call also reported access unavailable, so the TCP result is the only observed outcome; no database protocol connection was attempted. |
| Process listening on port 5432 | **No listener observed** | `netstat -ano -p tcp` returned no matching `:5432` listener; `Get-NetTCPConnection` also reported no listener. |
| PostgreSQL container health | **UNVERIFIED** | Health status could not be read without Docker API access. |
| App connection endpoint source | **Verified from source** | `server/src/config/env.ts` loads configuration from the server env file and defaults `PGHOST` to `localhost`, `PGPORT` to `5432`; `server/src/db/pool.ts` uses `env.pg.host` and `env.pg.port`. `server/.env.example` documents localhost and 5432. No environment values were read or printed. |

## Likely Cause Assessment

For local connections, the evidence points to there being no reachable TCP listener at `localhost:5432` at the time of this diagnostic. A missing/stopped container, missing port publication, or another host/network issue are possible explanations, but cannot be distinguished because Docker metadata was inaccessible. The prior production timeout cannot be attributed to this local observation without evidence that it used the same endpoint.

## Recommended Next Step

Have the operator resolve Docker Desktop/API permissions using their normal workstation procedure, then independently inspect the existing container's state and published port mapping. Do not restart or change anything as part of this diagnostic. Once metadata is available, compare the published host port to the app's configured endpoint and rerun only the TCP connectivity test. Any subsequent database check must first re-establish the explicit read-only transaction gate from Phase 5.7.

## Safety Confirmation

- No PostgreSQL connection or SQL query was made.
- No credentials, tokens, or environment values were read or displayed.
- No Docker container was started, stopped, or restarted.
- No database sync, Meta API call, or Firestore operation occurred.
- No source code, configuration, or database data was modified.
