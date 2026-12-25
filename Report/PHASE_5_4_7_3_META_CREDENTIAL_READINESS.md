# Phase 5.4.7.3 — Meta Credential Configuration & Permission Readiness

**Audit date:** 2026-12-25  
**Scope:** Static audit of the PostgreSQL ingestion Meta client/configuration plus public official Meta documentation.  
**Overall readiness:** **BLOCKER before live API testing.** The implementation contract is sound in key areas (server-only token, exact Page ID, token redaction, fail-closed errors), but the actual runtime configuration and replacement token are unverified, and the permission/Page-ownership path must be confirmed by an authorized operator.

## Safety and Scope Confirmation

- `server/.env` was **not** read. No credential or token value was inspected, copied, or displayed.
- No Meta Graph API, Firebase, or Firestore call was made. No sync command was run. No PostgreSQL data or schema was changed.
- No source code was modified and no dependency was installed. Live API testing was **not** started.
- Sources were restricted to the inspected source files, prior phase reports for context, and official Meta documentation listed below.

## Environment Configuration Readiness

| Item | Classification | Evidence / review |
|---|---|---|
| Required variable names | **PASS** | `server/src/sync/syncConfig.ts` requires `TRACKED_FACEBOOK_PAGE_ID` (line 49), `META_GRAPH_API_VERSION` (line 54), and `META_PAGE_ACCESS_TOKEN` (line 59). `server/.env.example` documents all three with blank sensitive/config-dependent values. `META_SYNC_CHECKPOINT_PATH` is also required (line 71), and optional bounded controls are documented. |
| Target Page ID is exactly `472557406152242` | **PASS (source contract)**; **UNVERIFIED (runtime value)** | `syncConfig.ts` defines `TARGET_FACEBOOK_PAGE_ID = '472557406152242'` and rejects any different `TRACKED_FACEBOOK_PAGE_ID` (lines 3, 50–51). `server/.env.example` line 11 uses the same ID. The actual ignored `server/.env` was not read, so its runtime value is unverified. |
| Token is read only from server-side environment | **PASS** | `loadSyncConfig()` reads `META_PAGE_ACCESS_TOKEN` from the server environment (default `process.env`, `syncConfig.ts:48–60`). `server/src/config/env.ts` loads only the server-local `.env` path (`../../.env`, line 6). The client sends the token only as `Authorization: Bearer` (`server/src/meta/graphClient.ts:226–229`), never in the URL. A populated `VITE_META_PAGE_ACCESS_TOKEN` is rejected (`syncConfig.ts:64–66`), and no Meta token or Graph version is read by frontend `src/` files. |
| Runtime environment values present | **UNVERIFIED / BLOCKER** | `server/.env` was intentionally not inspected. `server/.env.example` leaves `META_GRAPH_API_VERSION`, `META_PAGE_ACCESS_TOKEN`, and `META_SYNC_CHECKPOINT_PATH` blank. Static audit cannot confirm the runtime variable values or presence. |
| Required companion configuration | **PASS (template/doc)**; **UNVERIFIED (runtime)** | `META_SYNC_CHECKPOINT_PATH` must be an absolute local directory path; optional page size/max pages/retry controls are bounded (`syncConfig.ts:68–74`; `server/.env.example:22–30`). The server also requires PostgreSQL variables and validates `TRACKED_FACEBOOK_PAGE_ID` as digits only in `server/src/config/env.ts:48–51`. |
| Ingestion Page ID enforcement is stricter than API config | **WARNING** | The API server config (`env.ts`) checks only digits, whereas ingestion (`syncConfig.ts`) additionally requires equality with `472557406152242`. An operator could start the API with a different Page ID while ingestion refuses it. Ensure the same exact value is set. |
| Legacy environment namespace confusion | **WARNING** | `scripts/.env.example` uses legacy names and a separate `.env` location. The new ingestion path requires the names above in the ignored `server/.env` (or server process environment), not `scripts/.env` and not any `VITE_*` variable. |

Reference configuration contract (no secrets):

```dotenv
TRACKED_FACEBOOK_PAGE_ID=472557406152242
META_GRAPH_API_VERSION=v27.0
META_PAGE_ACCESS_TOKEN=<replacement Page Access Token — keep private>
META_SYNC_CHECKPOINT_PATH=<absolute path to a private local directory>
```

## Token Security Requirements and Validation

| Requirement | Classification | Evidence / review |
|---|---|---|
| Expected token type and placement | **PASS (contract)**; **UNVERIFIED (actual token)** | Code expects a Facebook **Page Access Token** under `META_PAGE_ACCESS_TOKEN`; direct token use is server-side only. Static code cannot prove that the actual token is a valid Page token, belongs to the intended app/Page, is unexpired, or has the required scopes. |
| Format validation | **PASS (as far as implemented)** | Requires a nonblank value after trimming and rejects any whitespace (`syncConfig.ts:59–62`). It does not validate token length, issuer, type, expiry, scopes, or Page binding. Those checks must be performed privately by the operator in Meta tooling. |
| Secret redaction in client errors | **PASS** | `graphClient.ts` strips raw/URL-encoded token variants from Meta messages, errors, type, and trace IDs (`tokenRedacted`, `sanitizeMetaMessage`, `safeDetails`, lines 64–95). Error details retain only HTTP status, Meta code/subcode, type, and trace ID. Redirects are rejected (`redirect: 'manual'`). Continuation URLs must match the configured version/Page/path, any matching `access_token` query parameter is removed, and a different token is rejected (`graphClient.ts:118–147`). |
| Secret-safe logs and CLI output | **PASS** | Sync failures are reduced to allowlisted codes or `META_API_ERROR_<metaCode>` (`syncService.ts:90–102`). Sync log messages are sanitized for sensitive values, Bearer credentials, credential assignments, URLs, and control characters (`syncLogRepository.ts:70–91`). The operator CLI prints only a strict status/counter/error-code JSON summary and suppresses thrown error text (`operatorCli.ts`). |
| Token persisted in checkpoint | **PASS** | Checkpoint continuation URLs come from the client's validated URL with `access_token` removed (`graphClient.ts:141–146`; `syncService.ts` checkpoint write). No token is placed in the checkpoint payload. |
| Token exposed to frontend | **PASS** | `VITE_META_PAGE_ACCESS_TOKEN` is explicitly rejected; frontend `src/` contains no Meta access-token reads, and root `.env.example` warns never to place Meta Page tokens there. |
| Previously disclosed token rotation | **BLOCKER** | Prior audit records a previously disclosed token. It must be revoked/rotated before any live use. Its current state was not inspected here. |
| `Require App Secret` / `appsecret_proof` compatibility | **UNVERIFIED / WARNING** | Meta's Secure Graph API Calls docs describe optional `appsecret_proof` for server calls and warn that enabling **Require App Secret** requires every applicable call to carry it. This client sends only the Bearer authorization header and does not compute `appsecret_proof`. The operator must check this Dashboard security setting before testing. |

**Token security requirements for the operator:** use a replacement Page Access Token issued for the intended Meta app and Page; keep it only in the ignored server-side environment or secret manager; never send it to the frontend, chat, logs, screenshots, source, or URL query strings; grant only the permissions needed for read-only access; revoke the old token; and verify the replacement in Meta's official token debugging tool before use.

## Missing or Insufficient Permission Handling

| Behavior | Classification | Evidence / review |
|---|---|---|
| Permission/auth failures are not silently retried | **PASS** | `graphClient.ts` retries only network errors, HTTP 5xx (if attempts remain), recognized throttling codes (`4`, `17`, `32`, `613`), and explicit `is_transient: true` (`lines 101–105, 232–263`). Authentication/permission errors such as Meta code `190`, `200`, `10`, or `283` are not in the retry set and fail the request. |
| Fail-closed sync behavior | **PASS** | A fetch failure stops pagination, records the sanitized error code, and produces `failed` when no posts were committed (or `partial` when earlier pages committed) in `syncService.ts`. The CLI maps `failed` to exit code 1 and `partial` to exit code 2 (`operatorCli.ts`). |
| Safe error reporting | **PASS** | Errors are reduced to `META_API_ERROR_<metaCode>` (for example `META_API_ERROR_190`, `META_API_ERROR_200`, `META_API_ERROR_283`) rather than raw Meta messages/tokens. The sync log stores the sanitized code/message; the CLI prints only the sanitized summary. |
| Dedicated preflight permission inspection | **WARNING / UNVERIFIED** | The application has no preflight check of token type/scopes/Page association and does not call `debug_token`; permission gaps are discovered only when a Graph request fails. |
| Operator-facing permission guidance | **WARNING** | Error handling distinguishes failures only by generic Meta code; it does not provide specific remediation text for `190` (invalid/expired token), `200`/`10` (permission denied), or `283` (extended permission requirement). The operator must interpret the code using Meta's official references and the Dashboard. |

Meta documentation evidence: Published Posts error table lists `200` (Permissions error), `190` (Invalid OAuth 2.0 Access Token), and `283` (requires extended Page permissions); Error Handling docs describe `10` as permission denied, `200–299` as permission errors, and `190` as expired/invalid token.

## Page-Owned Content Access vs Public Page Content Access

These are different access paths and must not be treated as interchangeable.

| Aspect | Page-owned content access | Public Page content access |
|---|---|---|
| Who/when | App/user has access to the Page through a Page role/task or ownership; Page Access Token is used for Page data. | App needs public data for a Page it does not own/manage (or lacks the required Page permissions). |
| Documented permissions/features | Meta's Page reference says apps granted `pages_read_engagement` and `pages_read_user_content` access Page-owned data; its table also lists `pages_show_list` in the Page-owned permission set. `pages_read_engagement` covers Page-posted content/metadata; `pages_read_user_content` covers user-generated content/tagged content; `pages_show_list` supports listing/identifying managed Pages. | **Page Public Content Access (PPCA)** feature permission, described for Pages Search API and public Page data. Meta says it is available only with business verification and requires successful App Review before live access. Page Public Metadata Access (PPMA) covers public metadata only and is not equivalent to reading posts. |
| Token/task context | Page Access Token; the requesting user must be able to perform the relevant Page task. Endpoint-specific references list Page task requirements (e.g. `CREATE_CONTENT`, `MANAGE`, `MODERATE` for related Page feed reading) and the Published Posts reference says PPCA "may be required." | PPCA is a feature permission, not a substitute for Page-role access; during development before review, PPCA access is limited to a Page whose admin also has an admin/developer/tester role on the app. Once live without the feature, public Page content is not available. |
| Endpoint caveat | Published Posts error `283` lists `pages_read_engagement` and/or `pages_read_user_content` and/or `pages_manage_ads` and/or `pages_manage_metadata`; Page reference says Page-owned data requires both read permissions plus `pages_show_list`. The conditional wording means the exact minimum for this Page/app cannot be proven statically. | PPCA/PPMA approval status, business verification, and app mode are external Dashboard facts. |
| This project | Code targets one Page with a Page Access Token. It does **not** establish that the operator owns/manages the Page or has the required Page task. | Code does not know whether PPCA/PPMA is approved or required. Static source cannot establish whether live access will be treated as Page-owned or public-content access. |

**Project classification:** **UNVERIFIED / BLOCKER** until the operator confirms Page ownership/role/tasks, app association, and the applicable permission/feature path. Do not assume `pages_read_engagement` alone is sufficient. Do not grant `pages_manage_posts` or other write permissions for this read-only test.

## API Version Decision and Evidence

| Official Meta source (accessed 2026-12-25) | What it says | Conclusion |
|---|---|---|
| [Graph API Changelog](https://developers.facebook.com/docs/graph-api/changelog) | States the latest Graph API version is **v27.0**; available-versions table lists **v27.0 introduced November 4, 2026**, followed by v26.0 (July 29, 2026) and v25.0. | Current latest is v27.0. |
| [Graph API and Marketing API v27.0 Changelog](https://developers.facebook.com/documentation/development/graph-api/changelog/version27.0) | States **v27.0 released November 4, 2026**, available until TBD. | Confirms v27.0 exists and is a current release. |
| [Platform Versioning](https://developers.facebook.com/docs/graph-api/guides/versioning) | States "The latest Graph API version is `v27.0`" and recommends always specifying a version. | Confirms v27.0 as latest. |
| [Page Published Posts reference](https://developers.facebook.com/docs/graph-api/reference/page/published_posts), [Page reference](https://developers.facebook.com/docs/graph-api/reference/page/), [Page Post reference](https://developers.facebook.com/docs/graph-api/reference/page-post/), [Debug Token reference](https://developers.facebook.com/docs/graph-api/reference/debug_token) | Pages render Graph API Version **v27.0** and document the `GET /v27.0/{page-id}/published_posts` endpoint shape. | Endpoint and permission references are available under v27.0. |
| [Graph API Versions page](https://developers.facebook.com/docs/graph-api/changelog/versions) | Still lists v26.0 at the top and does not list v27.0. | Stale/inconsistent secondary list; does not override the Changelog, v27.0 release changelog, Platform Versioning page, and v27.0 endpoint references. |

**Decision:** The version discrepancy is **resolved** in favor of **v27.0** as the current latest supported Graph API version. The older `/changelog/versions` table is stale relative to the current official Changelog and v27.0 release notes.

**Runtime status:** **UNVERIFIED / BLOCKER until configured.** `META_GRAPH_API_VERSION` in `server/.env.example` is blank and the actual `server/.env` was not inspected. The source only validates the `vN.N` syntax; it does not prove that the configured runtime value is supported. For the controlled test, use `v27.0` only after operator confirmation (the syntax `v27.0` passes the existing validation).

## Operator Checklist — Meta Developer Dashboard and Private Tools

All items below must be completed by the authorized operator using Meta's Dashboard/tools; none were performed during this static audit.

### 1. Credential rotation and generation

- [ ] Revoke/rotate the previously disclosed Page Access Token and any duplicate copies.
- [ ] Generate a replacement **Page Access Token** for the intended Meta app and Page `472557406152242` using the official Facebook Login/Page token flow. Do not use an app secret, user token, or system-user token unless the operator confirms it is a Page Access Token appropriate for this endpoint.
- [ ] Keep the replacement token private; never paste it into chat, source control, frontend variables, screenshots, or logs.

### 2. Private token verification

- [ ] Open Meta's official Access Token Debugger/tool (or call `GET /debug_token` per official docs) with an app developer/app token from the same app.
- [ ] Confirm `is_valid` is true and the token type is **PAGE**.
- [ ] Confirm `app_id`/application matches the intended Meta app.
- [ ] Confirm the token is associated with Page `472557406152242` (inspect the debug output's Page/profile identifier and granular targets).
- [ ] Confirm expiry/issued/data-access timing; long-lived Page tokens may have no fixed expiration date but can still be invalidated, so record the debug result and recheck before use.
- [ ] Confirm granted scopes/granular scopes include the read permissions required for the chosen access path, with no unnecessary write permissions.

### 3. Permissions and features in Meta App Dashboard

- [ ] **App Review → Permissions and Features:** verify status of `pages_read_engagement`, `pages_read_user_content`, and `pages_show_list`; confirm whether each has Standard or Advanced access and whether App Review approval is required for the app's mode/use.
- [ ] Confirm app mode (Development/Test vs Live), app type, and whether app users outside app roles will be involved.
- [ ] If the Page is not owned/managed by the app user, check whether **Page Public Content Access (PPCA)** is required and approved. Remember PPCA requires App Review and business verification; PPMA is metadata-only and not a substitute for post content.
- [ ] **Settings → Basic / Advanced:** verify Business Verification, Data Use Checkup status (if applicable), app roles, and whether **Require App Secret** is enabled.
- [ ] If **Require App Secret** is enabled, confirm how `appsecret_proof` will be supplied; this client does not currently add it.
- [ ] **Business Settings / Page settings:** confirm the operator has an appropriate Page role/task for reading Page content and that the app is associated with the Page/business as required. Do not assume Page ownership; record the actual ownership/access path.
- [ ] Confirm only read-only permissions are requested; do not grant publish/manage permissions for this test.

### 4. Server-side configuration placement

- [ ] Set the replacement values only in the ignored `server/.env` or server process environment (not `scripts/.env`, not any `VITE_*` variable).
- [ ] Confirm `server/.env` is ignored by Git (`.gitignore` includes `/server/.env` and `.env*`) and is not world-readable.
- [ ] Ensure `VITE_META_PAGE_ACCESS_TOKEN` is absent or blank.
- [ ] Set `META_SYNC_CHECKPOINT_PATH` to a private absolute directory outside source control.

## Remaining Blockers and Classifications

| ID | Classification | Item | Closure required |
|---|---|---|---|
| B-01 | **BLOCKER** | Previously disclosed token has not been rotated/revoked in this audit. | Operator revokes old token and provisions a new Page token privately. |
| B-02 | **BLOCKER** | Runtime `server/.env` values are unknown because the file was intentionally not read. | Operator confirms exact values for all required variables on the server. |
| B-03 | **BLOCKER** | Permission/ownership path is unverified (Page-owned content vs PPCA/public content; app mode/review; Page tasks). | Operator completes Dashboard and token-debugger checklist. |
| B-04 | **BLOCKER** | Runtime Graph version is unverified until configured; template is blank. | Operator confirms/sets `META_GRAPH_API_VERSION=v27.0` after confirming current docs. |
| W-01 | **WARNING** | No preflight token/permission introspection; missing permissions surface only as generic `META_API_ERROR_<code>`. | Operator verifies permissions beforehand; interpret errors using Meta references. |
| W-02 | **UNVERIFIED** | `Require App Secret` / `appsecret_proof` compatibility is not established; client does not send `appsecret_proof`. | Operator checks Dashboard security setting and tests only after confirming compatibility. |
| W-03 | **WARNING** | The `/docs/graph-api/changelog/versions` page still lists v26.0, while current Changelog/versioning/v27.0 references list v27.0. | Treat v27.0 as current per current official sources; retain this evidence in any later version change. |
| W-04 | **UNVERIFIED** | Exact live response shape for all requested fields/expansions (attachments, likes/comments summaries) is not proven by static inspection. | Confirm under v27.0 with a separately authorized, bounded read-only request. |
| W-05 | **WARNING** | A full ingestion CLI run is read-only toward Meta (GET) but writes PostgreSQL sync logs/posts and local checkpoint data. | Obtain separate authorization for any application/DB-side effects; do not run a broad sync as a credential check. |

## Exact Next Steps for Controlled Read-Only Testing

1. **Rotate first:** Operator revokes the previously disclosed token and generates a replacement Page Access Token for Page `472557406152242` in the intended Meta app. Keep it private.
2. **Verify the replacement privately:** Use Meta's Access Token Debugger / `debug_token` with a valid token from the same app. Record only non-secret facts: valid, type `PAGE`, app ID correct, Page ID `472557406152242`, required scopes present, no write scopes needed, expiry/timing noted.
3. **Confirm the permission path:** In Meta App Dashboard, confirm `pages_read_engagement`, `pages_read_user_content`, and `pages_show_list` availability/access, PPCA status if applicable, app mode, business verification, Page role/tasks, and the `Require App Secret` setting. Stop if the Page is not owned/managed and PPCA is not approved.
4. **Configure only server-side values:** In the ignored `server/.env` (never in this report or source), set:
   - `TRACKED_FACEBOOK_PAGE_ID=472557406152242`
   - `META_GRAPH_API_VERSION=v27.0`
   - `META_PAGE_ACCESS_TOKEN=<replacement token, private>`
   - `META_SYNC_CHECKPOINT_PATH=<absolute private directory>`
   - For the narrowest bounded run, optionally set `META_SYNC_MAX_PAGES=1`, `META_SYNC_PAGE_SIZE=1`, and `META_SYNC_RETRY_COUNT=0` (all within the validated ranges). Ensure `VITE_META_PAGE_ACCESS_TOKEN` is unset/blank.
5. **Obtain separate live-test authorization.** Do not start a live request until the authorized operator approves the test.
6. **Minimal read-only check:** Once authorized, make one direct server-side `GET` to the documented endpoint under `v27.0`:

   ```text
   GET https://graph.facebook.com/v27.0/472557406152242/published_posts?fields=id,created_time&limit=1
   ```

   Send the Page token only in the `Authorization: Bearer` header. Do not print the token or raw response body; record only HTTP status, `ok`/error code, and sanitized metadata. If Meta returns `190`, `200`, `283`, or `10`, stop and recheck token validity/permissions; do not grant extra permissions just to make the test pass.
7. **If and only if step 6 succeeds and is separately authorized:** run one bounded application ingestion check that writes only the intended test records/sync log (remember the CLI writes to PostgreSQL and the checkpoint directory). Capture only the CLI's sanitized JSON summary (status, counts, allowlisted error code). Do not run an unbounded sync or any write/publish endpoint.
8. **Record results without secrets:** Store the version (`v27.0` if adopted), permission-path decision (Page-owned vs PPCA), sanitized status/error code, and timestamp. Rotate the token immediately if it is ever exposed.

## Sources Reviewed

### Implementation files (static inspection only)

- `server/src/sync/syncConfig.ts`
- `server/src/meta/graphClient.ts`
- `server/src/sync/syncService.ts`
- `server/src/sync/syncLogRepository.ts`
- `server/src/sync/operatorCli.ts`
- `server/src/sync/runSync.ts`
- `server/src/config/env.ts`
- `server/.env.example` (template only)
- `.env.example`
- `.gitignore`
- `package.json`
- Relevant test evidence: `tests/phase-5-3-2-meta-graph-client.test.mjs`, `tests/phase-5-3-8-security-remediation.test.mjs`
- Prior context reports: `PHASE_5_4_7_1_META_STATIC_READINESS_AUDIT.md`, `PHASE_5_4_7_2_META_DOCUMENTATION_COMPATIBILITY.md`

### Official Meta documentation

- [Graph API Changelog](https://developers.facebook.com/docs/graph-api/changelog)
- [Graph API and Marketing API v27.0 Changelog](https://developers.facebook.com/documentation/development/graph-api/changelog/version27.0)
- [Platform Versioning](https://developers.facebook.com/docs/graph-api/guides/versioning)
- [Graph API Versions page](https://developers.facebook.com/docs/graph-api/changelog/versions) (observed as stale relative to current release sources)
- [Page Published Posts reference](https://developers.facebook.com/docs/graph-api/reference/page/published_posts)
- [Page reference](https://developers.facebook.com/docs/graph-api/reference/page/)
- [Page Feed reference](https://developers.facebook.com/docs/graph-api/reference/page/feed/)
- [Page Post reference](https://developers.facebook.com/docs/graph-api/reference/page-post/)
- [Page Public Content Access](https://developers.facebook.com/docs/features-reference/page-public-content-access)
- [Debug Token reference](https://developers.facebook.com/docs/graph-api/reference/debug_token)
- [Access Tokens: Debugging and Error Handling](https://developers.facebook.com/docs/facebook-login/access-tokens/debugging-and-error-handling)
- [Access Tokens for Meta Technologies](https://developers.facebook.com/docs/facebook-login/guides/access-tokens)
- [Long-lived access tokens](https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived)
- [Graph API Error Handling](https://developers.facebook.com/docs/graph-api/guides/error-handling)
- [Secure Graph API Calls](https://developers.facebook.com/docs/graph-api/guides/secure-requests)
- [Access Levels](https://developers.facebook.com/docs/graph-api/overview/access-levels)
- [Pages API Overview](https://developers.facebook.com/docs/pages-api/overview)
- [Permissions Reference for Meta Technologies APIs](https://developers.facebook.com/docs/permissions/reference)

**Stop condition met: static audit only; no live API testing was started.**
