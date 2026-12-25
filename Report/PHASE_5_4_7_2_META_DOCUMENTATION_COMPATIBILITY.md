# Phase 5.4.7.2 — Meta Official Documentation Compatibility Review

## Executive Summary

The source constructs the documented `/{page-id}/published_posts` GET path and requests a page size within Meta's documented maximum. Meta's current reference page is explicitly rendered as Graph API v27.0, and the Platform Versioning page calls v27.0 the latest version. However, the Versions changelog currently lists v26.0 at the top and does not list v27.0. The project template leaves `META_GRAPH_API_VERSION` blank and the real `server/.env` was not inspected, so the runtime-selected version is **UNVERIFIED**. Do not infer the local runtime setting from tests or prior discussion.

The most material implementation concern is permissions: Meta's endpoint-specific reference says Page Public Content Access may be required and lists several permissions in error 283; the Page reference distinguishes Page-owned data from public data and gives different access requirements. The exact requirement depends on Page ownership/access and app/token context and cannot be confirmed statically for this Page. Current token grants remain **UNVERIFIED**.

**Readiness verdict: WARNING / BLOCKER before live testing.** The endpoint shape is compatible with the reference page, but resolve the version-list inconsistency, confirm the actual configured version and permission path, and verify all requested field expansions against the selected version before a separately authorized live test. No live request was made.

## Sources Reviewed

- [Graph API Platform Versioning](https://developers.facebook.com/docs/graph-api/guides/versioning) — says v27.0 is the latest Graph API version and recommends specifying a version.
- [Graph API Versions changelog](https://developers.facebook.com/docs/graph-api/changelog/versions) — currently lists v26.0 at the top (dated July 29, 2026), followed by v25.0 and earlier; v27.0 is absent from that table.
- [Page Published Posts reference](https://developers.facebook.com/docs/graph-api/reference/page/published_posts) — endpoint, feature permission note, response shape, limit and error codes; page identifies itself as v27.0.
- [Page reference](https://developers.facebook.com/docs/graph-api/reference/page/) — access requirements for Page-owned and public Page data.
- [Page Post reference](https://developers.facebook.com/docs/graph-api/reference/page-post/) — Page post properties, attachments and limitations.
- [Story Attachment reference](https://developers.facebook.com/docs/graph-api/reference/story-attachment/) — attachment fields and subattachments edge.

Implementation files inspected:

- `server/src/sync/syncConfig.ts`
- `server/src/meta/graphClient.ts`
- `server/src/sync/postMapper.ts`
- `server/.env.example`
- `tests/phase-5-3-2-meta-graph-client.test.mjs`
- `tests/phase-5-3-8-security-remediation.test.mjs`

No actual `.env` file was read. The source template is blank for `META_GRAPH_API_VERSION` and `META_PAGE_ACCESS_TOKEN`.

## Version and Endpoint Review

| Finding | Status | Review |
|---|---|---|
| Code uses an explicit version in the request path | **PASS** | `graphClient.ts` constructs `https://graph.facebook.com/{version}/{pageId}/published_posts`; `syncConfig.ts` requires a syntactically valid `vN.N` value. This follows Meta's recommendation to specify a version. |
| Current runtime version is known | **UNVERIFIED** | `.env.example` intentionally has no value and the actual `server/.env` was not inspected. Unit-test fixture versions do not prove runtime configuration. |
| v27.0 is documented for this endpoint | **PASS** for documented endpoint path | The supplied endpoint reference is rendered as v27.0 and provides `GET /v27.0/{page-id}/published_posts`. |
| v27.0 is unambiguously the latest supported version | **WARNING** | Platform Versioning says v27.0 is latest, but the Versions changelog's top row is v26.0 and omits v27.0. The sources disagree; verify release/support status with Meta before pinning a runtime value. |
| Endpoint request shape matches reference | **PASS** | Method is GET, host is `graph.facebook.com`, and the path matches the documented Page Published Posts edge. The code supplies `fields` and `limit`; Meta's reference page says the endpoint has no endpoint-specific parameters, while `fields` and edge pagination are standard Graph API request mechanisms. Confirm exact query behavior for the selected version in a controlled request only after authorization. |
| Page size respects endpoint limit | **PASS** | Config allows 1–100 and defaults to 50; Meta documents a maximum `limit` of 100 for this edge. |
| Coverage is complete historical archive | **WARNING** | The reference states the API returns approximately 600 ranked published posts per year. A bounded run also stops at `META_SYNC_MAX_PAGES` (default 5), so it is not proof of complete historical coverage. |

## Requested Fields and Mapper Compatibility

| Requested field / expansion | Official documentation evidence | Mapper behavior | Status |
|---|---|---|---|
| `id` | Page Post reference lists `id` as the post ID. | Requires a nonblank string up to 150 characters; invalid/missing ID becomes a row mapping failure. | **PASS** |
| `message` | Page Post reference lists `message` as the text written in the post. | Optional nonblank text; missing/blank becomes null. | **PASS** |
| `created_time` | Page Post reference documents `created_time` as the time the post was published. | Requires timezone-bearing timestamp, validates calendar/time parts, converts to ISO UTC; invalid/missing fails the row. | **PASS**, subject to live serialization confirmation |
| `permalink_url` | Page Post reference describes it as the permanent static post URL. | Accepts only valid HTTPS URLs without URL credentials; otherwise null. | **PASS** |
| `full_picture` | Page Post reference describes the field as the full-size picture from an attachment. | Uses valid HTTPS URL as preferred media URL. | **PASS** |
| `attachments{media_type,type,media,subattachments{media}}` | Story Attachment reference documents `media_type`, `type`, `media`, and `subattachments`. Page Post reference documents attachments as an edge. | Expects an `attachments.data` array, type/media_type strings, `media.image.src`, and image URLs inside `subattachments.data`. Missing shapes yield null media / unknown or null type. | **WARNING** — the docs support these named fields/edges, but exact nested expansion response and `media.image.src` shape were not fully confirmed from the retrieved documentation. The `media` object reference was inaccessible during this review. |
| `shares` | Page Post reference documents `shares` as a structure with `count`. | Reads `shares.count`; otherwise null. | **PASS** |
| `likes.limit(0).summary(true)` | Page Post reference exposes `likes` as an edge; Published Posts reference describes edge summaries and `total_count`. | Reads `likes.summary.total_count`; otherwise null. | **WARNING** — edge and summary concepts are documented, but this exact nested syntax and availability under the app's access level were not proven by the reference page alone. |
| `comments.limit(0).summary(true)` | Page Post reference exposes `comments` as an edge; Published Posts reference describes edge summaries and `total_count`. | Reads `comments.summary.total_count`; otherwise null. | **WARNING** — same exact-expansion and access caveat as likes. |

The client rejects a missing/non-array `data` property and malformed paging structures. It currently treats absent `paging` as no continuation; that is safe for an empty terminal response but could truncate if Meta ever omits paging unexpectedly while more data exists. This is a **WARNING**, not evidence that Meta does omit it. The mapper's optional fields degrade to null rather than fabricated values; missing required `id` or `created_time` is counted as a row failure.

## Permissions: Page-Owned vs Public Page Content

Meta's docs describe different cases; they should not be collapsed into one assumed permission list:

1. **Page-owned content:** The Page reference says apps with `pages_read_engagement` and `pages_read_user_content` can access data owned by the Page; its table for published/unrestricted Pages lists `pages_read_engagement`, `pages_read_user_content`, and `pages_show_list` for Page-owned data. The Page Post reference says a Page Access Token can read posts posted to/by that Page. The endpoint-specific Published Posts page lists error 283 as requiring one or more of `pages_read_engagement`, `pages_read_user_content`, `pages_manage_ads`, or `pages_manage_metadata`.
2. **Public Page content not owned/managed by the app user:** The Page reference describes Page Public Content Access (PPCA) / Page Public Metadata Access for public data. The Published Posts and Page Post pages note PPCA may be required. The Page Post page separately says publicly shared Page posts require `pages_manage_posts` plus PPCA and an admin requester in the described case.
3. **This project:** It targets one Page and expects a Page Access Token, but static source does not establish the real Page/task ownership context, token grants, app access level, or whether the request will be treated as owned-content or public-content access. **UNVERIFIED** until checked in Meta's dashboard/tooling.

Do not grant extra permissions based solely on this report. Confirm the exact use case, Page task, app mode/review state, token type and granted permissions in Meta's official developer tools. The docs' conditional wording and endpoint error list mean `pages_read_engagement` alone should not be represented as confirmed sufficient.

## Mismatches and Recommended Minimal Actions

| Issue | Status | Smallest recommended action |
|---|---|---|
| Runtime API version isn't established and official pages conflict about latest version | **BLOCKER before live test** | Do not change source yet. Resolve the official version/changelog discrepancy and set the selected supported version in server-only configuration. Keep version syntax validation; optionally add an explicit supported-version allowlist only after version selection is settled. |
| Exact nested attachment/likes/comments expansion behavior is not established by the retrieved references | **WARNING** | Review the selected version's specific field/edge docs, including `StoryAttachmentMedia`; if still ambiguous, use a separately authorized minimal read-only request and inspect only sanitized response shape. Do not change mapper preemptively. |
| Permission needs depend on Page-owned versus public-content access | **BLOCKER before live test** | Operator verifies Page task/ownership, token's Page association and granted scopes, and whether PPCA or other app access is needed. Do not assume `pages_read_engagement` alone is enough. |
| Missing `paging` is treated as terminal pagination | **WARNING** | Consider rejecting a response without `paging` if official response contract for chosen edge/version requires it. Make this small client-only change only if contract verification confirms it. |
| Published Posts result coverage is bounded and ranked | **WARNING** | Keep the current page cap for a trial and describe sync completion as bounded scope; do not claim all historical posts are guaranteed. |

No source change is required solely to match the documented endpoint path or the 100-item maximum. The next safe work is configuration/permission verification and resolving the version mismatch, not a live sync.

## Safety and Scope Confirmation

- Static source review and public official documentation review only.
- No Meta Graph API request, PostgreSQL connection, Firebase/Firestore operation, or sync command was performed.
- No actual `.env`, token, or credential was read or shown.
- No application source was changed and no dependency was installed.
- Live API testing was not started.
