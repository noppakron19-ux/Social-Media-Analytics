# Phase 5.3.2 — Meta Graph Client Report

## Files Created or Modified

- Created `server/src/meta/graphClient.ts` — server-side Graph API read client.
- Created `tests/phase-5-3-2-meta-graph-client.test.mjs` — isolated tests using Node's built-in runner and mocked fetch responses.
- Created this report.

No existing Frontend, Firebase, PostgreSQL schema, data, or dependency files were modified.

## API Client Design

`MetaGraphClient` takes the existing validated `SyncConfig` and requests the configured Page's `published_posts` endpoint using the configured Graph API version. The request is GET-only and asks for fields used by the existing mapper: ID, message, created time, permalink, full picture, attachment/media details, shares, and like/comment summary counts. Like and comment summary requests use `limit(0)` to avoid retrieving individual engagement entries.

The Page token is sent in an `Authorization: Bearer` request header. It is not placed in request URLs, returned result objects, errors, or logs. The client does not log response bodies.

Successful results are normalized as `{ posts, pagesFetched, hasMore }`; `posts` is compatible with `mapMetaPosts()`.

## Pagination and URL Validation

- Uses the initial endpoint `https://graph.facebook.com/{version}/{pageId}/published_posts`.
- A `paging.next` continuation is parsed and checked before use.
- Accepted continuation URLs must use HTTPS, the exact `graph.facebook.com` hostname, no non-default port/user info/fragment, and the exact configured version, Page ID, and `published_posts` path.
- A continuation URL's optional `access_token` must match the configured token; it is removed before the URL is requested. The configured token is sent only in the Authorization header.
- No arbitrary URL or redirect target is accepted as a continuation. The configured `maxPages` is enforced; the client does not make another request after the limit and returns `hasMore: true` if the last fetched page advertised another page.
- Checkpoint persistence is not implemented.

## Retry and Error Handling

- Retries rejected fetch/network requests, HTTP 5xx responses, Meta errors marked `is_transient`, and recognized throttle codes `4`, `17`, `32`, and `613`.
- Uses configured retries (retry count is additional attempts) with exponential delay and jitter, capped at 2 seconds.
- Does not retry AbortError, malformed JSON/response structures, authentication/permission errors, or other non-transient Meta errors.
- Errors expose safe status/code/subcode/type/trace metadata where available. They omit response bodies, request URLs, headers, and token values.
- Malformed `data`, `paging`, or `paging.next` shapes fail explicitly rather than becoming an empty success.

## Unit Test Results

Command:

```text
node --experimental-strip-types --test tests/phase-5-3-2-meta-graph-client.test.mjs
```

Result: **21 passed, 0 failed**. Coverage includes successful first and multiple pages, max page limit, continuation URL rejection (scheme/host/path/Page/token), network and 5xx retries, no retry for auth errors, throttling retries, malformed JSON and structures, and token redaction/no logging. All requests use mocked fetch; no external request is made.

## Validation Results

- `npm run server:typecheck` — passed.
- `npm run lint` — passed.
- `npm run build` — passed. Existing Vite configuration and bundle-size warnings remain non-blocking.
- `git diff --check` — passed; an existing line-ending normalization warning for `src/services/apiClient.ts` was reported by Git.

## Security and External-Service Confirmation

The client is under `server/`, has no Frontend import or public route, and does not log the access token or response body. Tests verify the token is absent from the outgoing URL and redacted from an error message.

**No real Meta Graph API call, Firebase/Firestore call, PostgreSQL connection, or PostgreSQL write was performed.** The Page Resolver and existing sync foundation were not invoked. Phase 5.3.3 has not started.
