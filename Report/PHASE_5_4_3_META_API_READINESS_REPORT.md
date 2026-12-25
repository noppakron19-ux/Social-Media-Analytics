# Phase 5.4.3 — Meta API Readiness Report

## Executive Finding

The server-side Graph client and mapper are present and have defensive request, pagination, and response handling. Static inspection cannot establish that the configured token is a valid Page Access Token, belongs to the target Page, is unexpired, has the necessary permissions, or that the Graph API version and requested fields remain supported. **Readiness for a live Meta request is BLOCKED pending operator-side verification.** No request was made in this phase.

## 1. Files Inspected

Implementation:

- `server/src/meta/graphClient.ts`
- `server/src/sync/syncConfig.ts`
- `server/src/sync/postMapper.ts`
- `server/src/sync/syncService.ts`
- `server/.env.example`

Prior ingestion reports:

- `Report/PHASE_5_1_META_API_READINESS_AUDIT.md`
- `Report/PHASE_5_2_POSTGRESQL_INGESTION_DESIGN.md`

No actual `.env` file was inspected. No source code or configuration was changed.

## 2. Expected Token Type and Handling

**Implementation contract:** a server-side **Facebook Page Access Token** for the configured Page. `loadSyncConfig()` reads the required `META_PAGE_ACCESS_TOKEN` variable, rejects a blank value or whitespace, and rejects a populated `VITE_META_PAGE_ACCESS_TOKEN`. It does not introspect the token or prove its type, Page ownership, expiry, app, or granted scopes.

`graphClient.ts` sends the configured value in the HTTP `Authorization: Bearer …` header. The initial endpoint is constructed without a token query parameter. For `paging.next`, the client rejects a different supplied access token and removes a matching `access_token` parameter before sending the request. Redirects are not followed (`redirect: 'manual'`); 3xx responses are rejected.

| Finding | Classification |
| --- | --- |
| Token variable and request handling are server-side, and the implementation expects a Page Access Token | **PASS** (implementation contract) |
| Actual token is a Page Access Token for `472557406152242` and is valid/unexpired | **UNVERIFIED** |
| Actual token is not exposed through the Frontend, logs, checkpoint, or CLI output | **PASS** by static code inspection |

### Safe operator verification

An authorized operator should use Meta's official **Access Token Debugger** or the token inspection tools available in the Meta Developer dashboard, on their own machine and account. Without sharing the token, verify that it is valid, is a Page token for the intended Page, belongs to the expected app, has not expired (including data-access expiry where shown), and has the required granted permissions. Verify Page access/tasks and app mode/access in the dashboard. If the tool does not clearly establish the Page association, generate or select the Page token for the target Page in Meta's own tooling and compare the Page identity there. Do not paste token values into chat, source code, URLs, screenshots, or logs.

## 3. Endpoint and Requested Fields

The client constructs this endpoint shape:

```text
GET https://graph.facebook.com/{META_GRAPH_API_VERSION}/{TRACKED_FACEBOOK_PAGE_ID}/published_posts
```

The initial request adds `fields` and `limit` query parameters. The requested fields are:

```text
id,message,created_time,permalink_url,full_picture,attachments{media_type,type,media,subattachments{media}},shares,likes.limit(0).summary(true),comments.limit(0).summary(true)
```

The configured page ID must equal the single-page constant `472557406152242`. The client constructs the initial URL from the validated configuration. It validates continuation URLs against HTTPS, `graph.facebook.com`, the exact configured version/Page/`published_posts` path, and rejects ports, credentials, fragments, or mismatched tokens.

| Finding | Classification |
| --- | --- |
| Single target Page is enforced by `syncConfig.ts` | **PASS** |
| Endpoint path and request fields can be identified from source | **PASS** |
| Endpoint and every requested field are supported by the currently selected Meta version and Page | **UNVERIFIED** |

## 4. Permission Requirements and Uncertainties

The source performs a read of published Page posts and requests post content, media/attachment metadata, permalink, shares, and likes/comments summary counts. Based on that usage, **`pages_read_engagement` appears necessary** for the intended Page content and engagement read. This is an implementation-based assessment, not evidence that Meta has granted the permission or that the token can use it.

| Permission / Meta-side fact | Evidence in implementation | Classification |
| --- | --- | --- |
| `pages_read_engagement` | Appears relevant to reading published Page content and engagement summaries requested by the client | **UNVERIFIED** with Meta; must be checked in the app/token dashboard |
| `pages_read_user_content` | No user-generated-content endpoint or field requirement is evident in this request | **WARNING** — no static evidence it is needed for this scope; confirm if scope changes |
| `pages_show_list` | The client receives a configured Page ID and does not call a Page-list endpoint | **WARNING** — not required by the observed request itself; may be involved in an operator's token-acquisition flow |
| `pages_manage_posts` or publish permissions | No post creation, edit, or publish request exists | **PASS** — no implementation evidence of a need |
| App mode, Advanced Access/App Review, Page tasks, and actual permission grants | Not represented or validated by these files | **UNVERIFIED** |

Do not infer granted permissions from a configured token or from the code's successful construction of a request.

## 5. Graph API Version

`META_GRAPH_API_VERSION` is required. `syncConfig.ts` validates only the syntactic pattern `vN.N`; it does not set a runtime default or check a supported-version list. The version is inserted into the initial endpoint path and is required to match the exact path of every continuation URL.

`server/.env.example` leaves the version blank. `v27.0` appears in legacy configuration/test or prior documentation, but the current server runtime value was not inspected and no official Meta documentation was consulted for this static audit. **Do not assume `v27.0` is currently supported.**

| Finding | Classification |
| --- | --- |
| Version is required and format-validated as `vN.N` | **PASS** |
| Active server value is known from the safe template | **WARNING** — template intentionally leaves it blank; actual `.env` was not inspected |
| Configured version is currently supported by Meta and supports the requested endpoint/fields | **UNVERIFIED / BLOCKER before live request** |

## 6. Pagination and Mapper Compatibility

### Pagination and response handling

- `fetchPosts()` can traverse pages up to `maxPages`; `fetchPage()` fetches one page and returns a validated next continuation.
- `SyncService` uses `fetchPage()` in its bounded loop, with page count and checkpoint handling.
- A continuation URL must use HTTPS and the exact allowed host/path for the configured Page/version. A mismatched token is rejected; a matching query token is stripped. The client does not follow redirects.
- The response parser requires an object with a `data` array, rejects malformed post entries/paging structures, and accepts `paging.next` only as a string or null.
- Network failures and HTTP 5xx are retried within the configured retry count. Meta transient errors and recognized throttling codes (`4`, `17`, `32`, `613`) are retryable. A bare HTTP 429 without a recognized retryable Meta error body is not explicitly retried. There is no explicit request timeout in the inspected client.

### Field-to-mapper expectations

| Requested response field | Mapper use | Compatibility note |
| --- | --- | --- |
| `id` | Required `facebook_post_id`, max 150 characters | Missing/invalid ID is rejected at mapping. |
| `message` | Optional text; missing/blank becomes null | Missing data is supported. |
| `created_time` | Required timezone-aware timestamp, normalized to ISO UTC | Missing/invalid values fail row mapping. |
| `permalink_url` | Optional valid HTTPS URL | Missing/invalid becomes null. |
| `full_picture` | Preferred media URL | Missing/invalid falls back to attachment image data. |
| `attachments{media_type,type,media,subattachments{media}}` | Post type and first available image URL; mapper expects `attachments.data`, attachment `media_type`/`type`, and nested `media.image.src` including subattachments | **WARNING / UNVERIFIED:** exact nested response shape and field availability must be checked against official docs for the selected version and Page. A missing shape degrades to null media or `unknown`/null type, not a fabricated value. |
| `shares` | Reads `shares.count` | Missing/unparseable count becomes null. |
| `likes.limit(0).summary(true)` | Reads `likes.summary.total_count` | Summary availability/permission remains Meta-side unverified; unavailable values become null. |
| `comments.limit(0).summary(true)` | Reads `comments.summary.total_count` | Summary availability/permission remains Meta-side unverified; unavailable values become null. |

The mapper does not require all optional fields. However, it requires a valid ID and timezone-aware `created_time`; invalid required fields cause per-row mapping failure. The requested attachment nesting and engagement summary shape are assumptions in code that have not been verified against a live response or version-specific Meta docs in this phase.

## 7. Readiness Checklist and Blockers

| Item | Classification | Evidence / action |
| --- | --- | --- |
| One Page ID is enforced | **PASS** | `TRACKED_FACEBOOK_PAGE_ID` must equal `472557406152242`. |
| Token is read from server-only configuration and sent as Bearer | **PASS** | No Frontend token variable is accepted. |
| Token is confirmed Page type, correct Page/app, valid, and unexpired | **BLOCKER** | Operator must verify in Meta's official tools; do not disclose the token. |
| `pages_read_engagement` and relevant Page access/tasks are granted | **BLOCKER** | Verify grants and app access in the Meta dashboard. |
| Graph API version is known and currently supported | **BLOCKER** | Safe template is blank; verify selected version and endpoint/field support in current official docs/dashboard. |
| Endpoint path and field list are statically understood | **PASS** | Exact endpoint shape and requested fields are listed above. |
| Nested attachment and summary response shapes match current Meta output | **UNVERIFIED** | Confirm against official version-specific docs; no network call was performed. |
| Continuation URL and redirect protections are present | **PASS** | Exact host/path validation, token stripping/rejection, and redirect refusal. |
| No real Meta/PostgreSQL/Firebase operation occurred | **PASS** | Static inspection only. |

## 8. Recommended Next Steps Before Live Testing

1. Have the authorized operator check the Page Access Token in Meta's official tools for validity, Page association, app association, expiry, granted scopes, and Page tasks. Do not send the token to chat or add it to a `VITE_` variable.
2. Verify the chosen Graph API version is currently supported and confirm `published_posts`, attachment nesting, `full_picture`, and engagement summary field support for the target Page and app access level.
3. Verify the permission/app-review requirements for the exact production/testing account. At minimum, investigate `pages_read_engagement`; do not infer it is granted.
4. Only after these checks, review a sanitized request plan and separately authorize a controlled live test. This audit does not authorize one.

## Operations Not Performed

No Meta Graph API request, PostgreSQL connection, Firebase/Firestore access, synchronization command, or database write was performed. No actual secret `.env` file was inspected. No token or credential value is present in this report. No source code was modified.

**Phase 5.4.3 is complete. Phase 5.5 was not started.**
