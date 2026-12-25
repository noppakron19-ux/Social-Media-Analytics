# Phase 5.4.7.4.1 — Isolated Meta Read-only Probe Preparation

**Date:** 2026-12-25  
**Status:** **Prepared — NOT EXECUTED.** The diagnostic entry point and tests are in place, but no live Meta Graph API request was made.  
**Target:** `GET https://graph.facebook.com/v27.0/472557406152242/published_posts?fields=id,created_time&limit=1`

## Scope and Safety Confirmation

- `server/.env` was **not** read. No credential or token value was inspected, copied, or displayed.
- No Meta Graph API, Firebase, or Firestore call was made. No PostgreSQL connection, query, schema change, or data change occurred.
- `npm run server:sync-postgres`, `npm run server:probe-meta-readonly`, and any live sync/probe command were **not** executed.
- No dependency was installed.
- Existing ingestion behavior, `SyncService`, `PostRepository`, `SyncLogRepository`, and `CheckpointStore` were not modified.
- The only tests run used mocked HTTP responses (`fetchImpl`); they did not perform network requests.

## Files Changed

| File | Change | Purpose |
|---|---|---|
| `server/src/meta/graphClient.ts` | Modified (backward-compatible) | Added exported probe constants (`READ_ONLY_PROBE_FIELDS`, `READ_ONLY_PROBE_LIMIT`), `GraphClientConfig`, `GraphReadOnlyProbeResult`, and `MetaGraphClient.fetchReadOnlyProbePage()`. Internal `requestPage()` now returns the HTTP status and accepts a bounded retry limit. Existing `fetchPosts()`/`fetchPage()` defaults remain unchanged. |
| `server/src/meta/readOnlyProbe.ts` | Created | Server-side probe config loader, Require App Secret fail-closed gate, one-request runner, safe allowlisted output, and exit-code handling. |
| `server/src/meta/runReadOnlyProbe.ts` | Created | Separate operator-invoked entry point. Loads only `server/.env` via quiet `dotenv`, then calls the probe runner. |
| `server/.env.example` | Modified | Documents the probe-specific `META_PROBE_REQUIRE_APP_SECRET` prerequisite with a blank value. No secret added. |
| `package.json` | Modified | Added `"server:probe-meta-readonly": "tsx server/src/meta/runReadOnlyProbe.ts"`. Existing scripts remain intact. |
| `tests/phase-5-4-7-4-1-read-only-probe.test.mjs` | Created | Mocked-HTTP tests for request shape, single-request behavior, sanitization, prerequisite blocking, config validation, static dependency checks, and command wiring. |
| `Report/PHASE_5_4_7_4_1_READ_ONLY_PROBE_PREPARATION.md` | Created | This preparation report. |

## Probe Design and Security Controls

### Request contract

The probe uses the existing secure `MetaGraphClient` and its new fixed diagnostic method:

- **Method:** `GET`
- **Host:** `graph.facebook.com` (HTTPS only)
- **Version:** must equal `v27.0`
- **Page ID:** must equal `472557406152242`
- **Path:** `/{page-id}/published_posts`
- **Query:** exactly `fields=id,created_time` and `limit=1`
- **Body:** none
- **Authentication:** `Authorization: Bearer <META_PAGE_ACCESS_TOKEN>` only; no token in the URL query and no `appsecret_proof` parameter/header.

### Exactly one request, no pagination

- `fetchReadOnlyProbePage()` builds one fixed URL and calls `requestPage(url, signal, 0)`.
- A retry limit of `0` is enforced inside the diagnostic method, even if a caller supplies a client with a higher configured `retryCount`.
- The returned `paging.next` value is ignored: it is not followed, returned to the caller, or printed.
- The probe never calls `fetchPosts()` or `fetchPage()`, so it cannot enter the ingestion pagination loop.

### No database or persistence path

- The probe imports only the server-side config constant (`TARGET_FACEBOOK_PAGE_ID`) and the Graph client module.
- It does **not** import or call `SyncService`, `PostRepository`, `SyncLogRepository`, `CheckpointStore`, PostgreSQL/pg, Firebase/Firestore, or the ingestion CLI.
- It writes no checkpoint, database record, or response payload file. The only output is one sanitized JSON line on stdout.
- It does not require `META_SYNC_CHECKPOINT_PATH` or PostgreSQL environment variables.

### Configuration and secret handling

Required server-side variables for the probe:

```dotenv
TRACKED_FACEBOOK_PAGE_ID=472557406152242
META_GRAPH_API_VERSION=v27.0
META_PAGE_ACCESS_TOKEN=<private replacement Page Access Token>
META_PROBE_REQUIRE_APP_SECRET=false
```

The entry point loads `server/.env` with `quiet: true`; the runner also accepts only server-side process environment values. Frontend/framework variables are rejected if `VITE_META_PAGE_ACCESS_TOKEN` is populated.

The loader rejects, before creating a client:

- Any Page ID other than `472557406152242`
- Any version other than `v27.0` (including syntactically valid but unsupported versions)
- Missing, blank, or whitespace-containing `META_PAGE_ACCESS_TOKEN`
- A populated `VITE_META_PAGE_ACCESS_TOKEN`
- `META_PROBE_REQUIRE_APP_SECRET=true`
- Missing or unrecognized `META_PROBE_REQUIRE_APP_SECRET` (fail closed as unconfirmed)

### Require App Secret prerequisite

This client still does **not** support `appsecret_proof`. Therefore the probe requires an explicit operator attestation that Meta App Dashboard's **Require App Secret** setting is disabled:

- Set `META_PROBE_REQUIRE_APP_SECRET=true` if Require App Secret is enabled: the probe stops with `APP_SECRET_PROOF_REQUIRED` and makes **zero** HTTP requests.
- Leave it blank/unset/invalid: the probe stops with `APP_SECRET_SETTING_UNCONFIRMED` and makes **zero** HTTP requests.
- Set it to `false` **only after** verifying Require App Secret is disabled: the probe may proceed, subject to all other preconditions.

If Require App Secret is enabled, do not run the probe. Adding `appsecret_proof` support would be a separate implementation task and is outside this phase.

### Sanitized output

The probe emits exactly one JSON line with allowlisted fields only:

- `status`: `success` or `failed`
- `httpStatus`: HTTP status number, or `null` if no HTTP response was received
- `metaErrorCode`: included only when Meta returned an integer error code
- `returnedCount`: number of records in the response `data` array
- `requiredFieldsPresent`: `true` only when at least one record was returned and every record has a non-empty string `id` and `created_time`; otherwise `false`
- Fixed safe `errorCode` on failures without a Meta error code (configuration/prerequisite/graph-request failure)

It never prints the token, `Authorization` header, raw response body/JSON, post `message`, post field values, continuation URL, `paging.next`, trace ID, raw Meta error message, or stack trace. `GraphClientError` details are reduced to the HTTP status and integer Meta error code only; all unexpected errors are replaced with fixed safe codes.

Example success output:

```json
{"status":"success","httpStatus":200,"returnedCount":1,"requiredFieldsPresent":true}
```

Example Meta error output:

```json
{"status":"failed","httpStatus":400,"returnedCount":0,"requiredFieldsPresent":false,"metaErrorCode":190}
```

Example prerequisite block:

```json
{"status":"failed","httpStatus":null,"returnedCount":0,"requiredFieldsPresent":false,"errorCode":"APP_SECRET_PROOF_REQUIRED"}
```

Exit code is `0` only when the HTTP request and response parsing succeeded. A successful HTTP response with zero records or missing required fields still returns exit code `0` and reports `returnedCount`/`requiredFieldsPresent` for interpretation. All failures, prerequisite blocks, and invalid configurations return exit code `1`.

## Test Results

Command executed:

```text
node --import tsx --test tests/phase-5-4-7-4-1-read-only-probe.test.mjs tests/phase-5-3-2-meta-graph-client.test.mjs tests/phase-5-3-8-security-remediation.test.mjs
```

Result: **47 tests passed, 0 failed** (24 new probe tests + existing Graph client/security tests).

Command executed:

```text
npm run server:typecheck
```

Result: **PASS** (no TypeScript errors).

Covered behavior:

- Exactly one `GET` request; no retry even when mocked with a client configured for retries and a retryable throttling/5xx response
- Correct Page ID, `v27.0`, `/published_posts`, `fields=id,created_time`, and `limit=1`
- Bearer-only authentication, HTTPS `graph.facebook.com`, no token in query, no `appsecret_proof`
- `paging.next` is not followed
- No database/ingestion/Firebase/file-writing dependency in probe modules or entry point
- Token, post content, post IDs, trace IDs, raw error text, and continuation URLs never appear in output
- Missing required fields and zero-record responses report safe booleans/counts; malformed results fail safely
- Require App Secret enabled/missing/invalid blocks before client creation and request
- Invalid Page ID/version/token/VITE configuration blocks before request
- Separate package command and server-only `.env` loading are wired correctly

## Operator Instructions (Not Executed)

1. **Confirm Meta app setting:** In the Meta App Dashboard, verify whether **Require App Secret** is enabled. Do not run the probe if it is enabled; record the prerequisite instead.
2. **Confirm prior credential blockers:** Ensure the previously disclosed token has been revoked/rotated and the replacement Page Access Token is valid for Page `472557406152242`, app association, scopes, and expiry using Meta's private tooling. This probe does not replace those checks.
3. **Configure only server-side values:** In the ignored `server/.env` (or server process environment), set `TRACKED_FACEBOOK_PAGE_ID=472557406152242`, `META_GRAPH_API_VERSION=v27.0`, `META_PAGE_ACCESS_TOKEN=<replacement token>`, and—only if Require App Secret is verified disabled—`META_PROBE_REQUIRE_APP_SECRET=false`. Ensure `VITE_META_PAGE_ACCESS_TOKEN` is unset/blank.
4. **Obtain separate live-test authorization:** Do not execute the probe until the authorized operator approves the single live request.
5. **Run only the isolated command after authorization:**

   ```text
   npm run server:probe-meta-readonly
   ```

   Do not substitute `npm run server:sync-postgres` for credential testing.
6. **Inspect only the sanitized JSON line:** Record `status`, `httpStatus`, `metaErrorCode` (if present), `returnedCount`, and `requiredFieldsPresent`. Do not capture raw traffic, token values, or response payloads.
7. **If blocked/failing:** If output reports `APP_SECRET_PROOF_REQUIRED`, `APP_SECRET_SETTING_UNCONFIRMED`, `190`, `200`, `283`, or another failure, stop and review credentials/permissions. Do not broaden permissions or modify ingestion behavior to force success. Rotate the token immediately if it is ever exposed.

## Remaining Limitations / Unverified Items

- The probe relies on the operator's explicit `META_PROBE_REQUIRE_APP_SECRET` attestation; it does not inspect Meta Dashboard settings.
- Actual token validity, type, app association, Page binding, granted scopes, Page ownership path, and PPCA/PPMA status remain unverified until the authorized operator performs private checks.
- The client still lacks `appsecret_proof` support, so live testing is blocked whenever Require App Secret is enabled.
- No live Graph API behavior, real response shape, or permission result has been verified by this phase.
