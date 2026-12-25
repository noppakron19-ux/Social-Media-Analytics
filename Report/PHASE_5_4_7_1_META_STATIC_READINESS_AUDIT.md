# Phase 5.4.7.1 — Meta Token & Graph API Static Readiness Audit

## Executive Summary

The PostgreSQL ingestion path is statically configured for the single target Page `472557406152242`. Its Meta client uses a server-side bearer header, validates pagination targets, rejects redirects, and applies bounded retry rules. These implementation safeguards do not establish that the real token is valid or that Meta currently supports the configured API version, endpoint, fields, and permissions.

**Final verdict: BLOCKER for live Meta testing until the previously disclosed token is rotated and an authorized operator verifies the replacement token and current Meta requirements.** The actual `server/.env` was not read. No Meta/Firebase/Firestore/PostgreSQL service was contacted and no sync command was run.

## Files Inspected

- `server/src/sync/syncConfig.ts`
- `server/src/meta/graphClient.ts` (actual Graph client location)
- `server/src/sync/postMapper.ts`
- `server/src/sync/syncService.ts`
- `server/src/sync/runSync.ts`
- `server/src/sync/operatorCli.ts`
- `server/src/app.ts`
- `server/.env.example`
- Root `package.json`
- `tests/phase-5-3-2-meta-graph-client.test.mjs`
- `tests/phase-5-3-8-security-remediation.test.mjs`
- `tests/phase-5-4-2-operator-cli.test.mjs`
- `PHASE_5_4_3_META_API_READINESS_REPORT.md`
- `Report/PHASE_5_1_META_API_READINESS_AUDIT.md`

The requested path `server/src/sync/graphClient.ts` does not exist; the implementation is `server/src/meta/graphClient.ts`. No actual `.env` file was inspected. Source-only inspection did not find a token-shaped literal embedded in the inspected application source. Test files use fixture tokens for mocked requests.

## Findings

| Finding | Status | Evidence and limits |
|---|---|---|
| Required environment variable names and validation | **PASS** | `TRACKED_FACEBOOK_PAGE_ID`, `META_GRAPH_API_VERSION`, `META_PAGE_ACCESS_TOKEN`, and `META_SYNC_CHECKPOINT_PATH` are required. Page ID must equal the configured target; version is syntax-checked as `vN.N`; token must be nonblank and contain no whitespace; checkpoint path must be absolute. Optional bounded controls are page size (default 50, 1–100), max pages (default 5, 1–100), retry count (default 2, 0–5). |
| Safe template completeness | **PASS** | `server/.env.example` documents the required and optional names, leaves sensitive/config-dependent values blank, and distinguishes the new server ingestion config from legacy `scripts/.env`. |
| Target Page consistency | **PASS** | The constant and validation enforce only `472557406152242`; `.env.example` uses the same ID. The real token's association with this Page is **UNVERIFIED**. |
| Token type and transport | **PASS** (implementation contract) | Code expects a server-side Page Access Token under `META_PAGE_ACCESS_TOKEN`, sends it in `Authorization: Bearer …`, and rejects a populated `VITE_META_PAGE_ACCESS_TOKEN`. |
| Actual token validity, Page ownership, expiry, app association, and granted scopes | **BLOCKER** | Static inspection cannot introspect a token. A token was previously disclosed in conversation; rotate/revoke it before any live use, then verify the replacement privately with Meta's official tools. Its current state was not inspected. |
| API version support | **UNVERIFIED / BLOCKER before live request** | The version is required and used in the path, but only syntax is validated. The template is blank; the actual value was intentionally not inspected. No official Meta documentation is present in the repository to establish support. |
| Endpoint and requested field support | **UNVERIFIED** | Source constructs `GET https://graph.facebook.com/{version}/472557406152242/published_posts` with fields shown below. Current availability/permissions for the selected version and Page cannot be confirmed from source. |
| Pagination URL validation | **PASS** | Continuations must be HTTPS on `graph.facebook.com`, with no port, user information, or fragment, and must match the exact configured version, Page ID, and `published_posts` path. A matching `access_token` query value is removed; a different value is rejected. |
| Redirect handling | **PASS** | Fetch uses `redirect: 'manual'`; 3xx responses are rejected and do not trigger a follow-up request. Phase 5.3.8 tests assert one request only and no unexpected redirect host request. |
| Retry behavior | **PASS with limitation** | Network failures and HTTP 5xx, transient Meta errors, and Meta codes 4, 17, 32, and 613 are retried within configured limits using bounded exponential backoff with jitter. Authentication/permission errors are not retried. A bare HTTP 429 without a recognized retryable Meta error payload is not explicitly retried. |
| Secret-safe errors and logs | **PASS by static inspection** | Graph errors are reduced to sanitized message/details; SyncService returns safe error codes and passes the token only to sanitization paths; operator CLI prints allowlisted status/counters/error codes. Graph tests cover token redaction and redirect errors. No raw response body or request URL is logged by these inspected paths. This does not make the previously disclosed token safe; rotate it. |
| Separation from legacy Firestore sync | **PASS** | `server:sync-postgres` runs `server/src/sync/runSync.ts`; the separate root `sync:facebook` command invokes `scripts` legacy sync. The new operator CLI lazily creates the PostgreSQL SyncService and does not import or invoke the legacy script. No public sync route was found in the inspected app path. |

## Endpoint and Field Mapping

The client requests:

```text
GET https://graph.facebook.com/{META_GRAPH_API_VERSION}/472557406152242/published_posts
fields=id,message,created_time,permalink_url,full_picture,attachments{media_type,type,media,subattachments{media}},shares,likes.limit(0).summary(true),comments.limit(0).summary(true)
```

`postMapper.ts` expects `id` and timezone-aware `created_time` as required values. It maps optional `message`, `permalink_url`, `full_picture`, attachment image data, `shares.count`, and the `likes/comments.summary.total_count` values. Missing or invalid optional values become `null`; invalid required values are row mapping failures. Post type is inferred from attachment type/media type and message evidence.

**UNVERIFIED:** the exact nested attachment shape, summary behavior, and support for every requested field under the configured version and the target Page's access level. The mapper is structurally compatible with the response shape it expects, but mocked tests cannot establish that Meta returns that shape.

## Permissions and Token Assumptions

- **UNVERIFIED:** `pages_read_engagement` appears relevant to the observed published-post and engagement-summary reads, but neither source code nor local reports prove Meta has granted it or that it suffices for the exact version/fields.
- **WARNING:** no observed request lists Pages or publishes/edits posts; `pages_show_list` and `pages_manage_posts` are not evidenced as requirements for this request itself. Token acquisition workflow requirements are separate and unverified.
- **UNVERIFIED:** app mode, review/advanced access, Page tasks, token expiry/data-access expiry, and token-to-Page binding must be checked in Meta's dashboard/tooling.

No official Meta documentation is available in the repository. Therefore version, endpoint, field, and permission support are not marked as verified.

## Recommended Next Steps for Controlled Token Verification

1. Revoke/rotate the token that was previously disclosed. Do not reuse it, paste the replacement into chat, or place it in frontend variables/source.
2. Have the authorized operator inspect the replacement privately using Meta's Access Token Debugger or Developer dashboard. Confirm it is a Page Access Token for `472557406152242`, associated with the intended app, unexpired, and has the required granted permissions and Page access.
3. Consult current official, version-specific Meta documentation for the chosen Graph API version, `published_posts`, each requested field, and the exact permission/app-access requirements. Record the selected version in the server-only environment after that review.
4. Before requesting any live test, separately authorize a narrowly bounded read-only test. Keep the current `maxPages` and page-size limits, capture only sanitized status/field availability, and do not run the sync CLI as part of this audit.

## Operations Not Performed

- No actual `server/.env` was read and no credential value was printed.
- No Meta Graph API, Firebase, Firestore, or PostgreSQL connection was made.
- No sync command, including `npm run server:sync-postgres`, was run.
- No source code, environment file, database data, or schema was changed.
- No dependency was installed.

**Stop condition met: static audit only; no live API testing was started.**
