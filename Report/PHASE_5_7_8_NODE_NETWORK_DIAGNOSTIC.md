# Phase 5.7.8 — Node.js Network Configuration Diagnostic

## Executive Summary

The Node.js diagnostic loaded the application configuration and observed the effective non-secret endpoint as `localhost:5432`, database `social_analytics`, SSL mode `disable`. The configuration module resolved host and port from the server dotenv configuration in this process; it did not use source defaults for those two settings.

Node DNS resolved `localhost` to both IPv6 and IPv4. A TCP-only attempt to each resolved address timed out (`ETIMEDOUT`). No PostgreSQL protocol negotiation or database connection was attempted.

The operator-provided context says Windows TCP `localhost:5432` succeeds and Docker publishes both IPv4 and IPv6. The current Node result conflicts with that context. This points toward a difference in Node/Codex execution network context or a time-sensitive endpoint reachability difference. It does **not** prove which one. Because both address families timed out from Node, an IPv4-versus-IPv6-only mismatch is not supported by this run.

## Effective Non-secret Configuration

| Setting | Diagnostic result | Source |
|---|---|---|
| Host | `localhost` | `server/.env` as loaded by the application configuration in this diagnostic process |
| Port | `5432` | `server/.env` as loaded by the application configuration in this diagnostic process |
| Database | `social_analytics` | Loaded application configuration |
| SSL mode | `disable` | Loaded application configuration |

No username, password, connection string, token, or other secret was output. The config module derives the dotenv path from its source module location (`server/src/config/env.ts` → server-level `.env`); existing process environment variables would take precedence over dotenv values. For this Node process, host/port provenance was classified after comparing pre-import process values with the values loaded by the config module.

## DNS and TCP Results

| Resolved family | TCP to effective port | Result |
|---|---:|---|
| IPv6 | 5432 | **Failure — `ETIMEDOUT`** |
| IPv4 | 5432 | **Failure — `ETIMEDOUT`** |

DNS lookup succeeded for both families. The report omits raw resolved addresses. Each TCP attempt had a 4-second timeout and did not send PostgreSQL protocol data.

## Comparison with Previous Checks

- **Operator-provided prior checks:** Docker Engine and `social-analytics-db` were reported running, PostgreSQL accepting connections, and Windows TCP `localhost:5432` successful; both address families were reported published.
- **Earlier local diagnostic in this workspace:** Docker API access failed with `permission denied`, and that PowerShell TCP test reported failure/no listener. Those observations were from a different diagnostic execution and time and do not confirm current Docker state.
- **This Phase 5.7.8 Node check:** both IPv6 and IPv4 TCP attempts timed out from the Node execution context.

These results conflict and may reflect different host/runtime/network namespaces or changing conditions. Container state and mapping were not queried in this phase.

## Cause Assessment

| Candidate | Assessment |
|---|---|
| Incorrect effective Host/Port | **Not supported by this run** — effective endpoint matches the operator-reported `localhost:5432` and source template intent. This does not prove the container mapping at this moment. |
| IPv4/IPv6 resolution mismatch | **Not supported as sole cause** — both families resolved, and TCP timed out to each. |
| Node.js execution environment network isolation | **Plausible / leading hypothesis** — Node cannot reach either loopback-resolved address while the operator reports Windows TCP succeeds. The same shell/runtime boundary was not independently compared from outside this execution context. |
| Another evidenced cause | **Not established** — no database protocol, application pool, or container inspection was performed. |

## Recommended Next Step

Run the same Node DNS-plus-TCP-only check from the operator's normal Windows PowerShell session using the same app launch context, and report only effective non-secret endpoint, address family, and success/failure. Do not change the endpoint or try alternatives. If Node TCP succeeds there while failing in this execution context, treat execution-environment isolation as the leading cause and use an authorized environment with access to the host-published port for any later read-only probe. If it fails in both contexts, inspect the existing Docker published mapping and listener state through operator tooling before another probe. No PostgreSQL protocol test should be run until TCP reachability is understood.

## Safety Confirmation

- This phase performed Node DNS lookup and TCP-only checks; no PostgreSQL connection or SQL was made.
- The application configuration module loaded settings, but no `server/.env` contents or secret values were printed.
- No alternate hosts or ports were attempted.
- No source/configuration, Docker, or PostgreSQL changes were made.
- No Meta API, Firestore, sync, checkpoint, or scheduler operation occurred.
- Phase 5.8 was not started.
