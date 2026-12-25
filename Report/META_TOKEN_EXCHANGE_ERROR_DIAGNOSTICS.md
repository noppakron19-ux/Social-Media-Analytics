# Meta Token Exchange Error Diagnostics — Implementation Report

**Date:** 2026-12-25  
**Scope:** Added safe Meta OAuth diagnostic fields (`error_subcode`, `fbtrace_id`) to the Token Exchange error path and CLI summary.

## 1. Result

**Status: PASS**

- `error.error_subcode` is now extracted only when it is a safe integer.
- `error.fbtrace_id` is now extracted only when it is a string matching a strict allowlist and bounded length.
- Invalid or missing diagnostic fields are omitted from the summary; they do not cause an error or leak raw values.
- `error.message`, raw responses, App Secret, Access Token, request URL, and query parameters are never emitted.

## 2. Changes

### `server/src/meta/tokenExchange.ts`

| Area | Change |
|---|---|
| Constants | Added `MAX_FBTRACE_ID_LENGTH = 128` and `FBTRACE_ID_PATTERN = /^[A-Za-z0-9+/=_-]+$/`. |
| `TokenExchangeErrorDetails` | Added `metaErrorSubcode?: number \| null` and `metaFbTraceId?: string \| null`. |
| `TokenExchangeError` | Added validated `metaErrorSubcode` and `metaFbTraceId` properties. |
| `TokenExchangeSummary` | Added optional `metaErrorSubcode` and `metaFbTraceId` fields. |
| Safe parsers | Added `safeMetaErrorSubcode()`, `safeFbTraceId()`, and `safeMetaFbTraceId()`. |
| Exchange error path | Reads `error.error_subcode` and `error.fbtrace_id` from the Meta error payload and stores only validated values. |
| `failureSummary()` | Emits `metaErrorSubcode` / `metaFbTraceId` only when validated and present. |

#### Validation rules
- `error_subcode`: accepted only if `typeof value === 'number'` and `Number.isSafeInteger(value)`.
- `fbtrace_id`: accepted only if `typeof value === 'string'`, length is `1..128`, and all characters match `[A-Za-z0-9+/=_-]`.
- Rejected values are silently omitted (not echoed or logged).

### `tests/meta-token-exchange.test.mjs`

Added tests covering:
- Error response **with** valid `error_subcode` and `fbtrace_id` → both appear in the safe summary.
- Error response **without** those fields → keys are omitted from the summary.
- Non-numeric / non-integer / unsafe-integer `error_subcode` values → omitted.
- Empty, whitespace-containing, newline-containing, non-allowlisted, non-string, null, and 129-character `fbtrace_id` values → omitted.
- Maximum allowed 128-character `fbtrace_id` containing all allowed character classes → accepted.
- Raw message and token/secret values are absent from output even when present in the Meta error payload.
- `TokenExchangeError` constructor validation rejects invalid diagnostic fields.

## 3. Safe Error Output Examples

Values below are fictional/test examples, not real Meta responses.

### With valid diagnostics

```json
{"status":"failed","errorCode":"META_TOKEN_EXCHANGE_FAILED","httpStatus":400,"metaErrorCode":1,"metaErrorSubcode":458,"metaFbTraceId":"AbCd_123+/=-xyz"}
```

### Without diagnostics (or when invalid/oversized fields are rejected)

```json
{"status":"failed","errorCode":"META_TOKEN_EXCHANGE_FAILED","httpStatus":400,"metaErrorCode":1}
```

Not emitted in any case:
- `error.message`
- raw response body
- App Secret
- Access Token / short-lived token
- request URL
- request query parameters

## 4. Verification

| Check | Command | Result |
|---|---|---|
| Token exchange unit tests | `node --import tsx --test tests/meta-token-exchange.test.mjs` | **PASS** — 26 tests, 26 passed, 0 failed |
| Server TypeScript check | `npm run server:typecheck` | **PASS** |
| Lint | `npm run lint` | **PASS** |
| Build | `npm run build` | **PASS** (existing Vite config-loader and chunk-size warnings only) |

## 5. Safety Confirmation

- `server/.env` was not modified.
- No real Meta API call was made.
- The real Token Exchange CLI was not run.
- Facebook Sync, Firestore, and PostgreSQL were not run.
- No Sync code was modified.
- No App Secret, Access Token, App ID, token, or raw response was displayed or recorded.

## 6. Limitations

- `fbtrace_id` values outside the 1–128 character allowlist `[A-Za-z0-9+/=_-]` will be omitted. If Meta later changes the trace ID format, the allowlist would need review.
- No live Meta error response was observed in this phase; all tests use mocked `fetch` responses.
