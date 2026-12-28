# Secure Meta Page Token Acquisition CLI — Preparation Report

**Date:** 2026-12-28  
**Scope:** Tool preparation and mocked tests only. No real Meta API call, real token exchange, or real `.env` write was executed.

## 1. Result

**Status: PASS (tool prepared; awaiting authorization to run live)**

Implemented command:

```text
npm run server:acquire-meta-page-token
```

The CLI will perform this in-memory flow when later authorized:

1. Load `META_APP_ID`, `META_APP_SECRET`, and `META_GRAPH_API_VERSION` from server-side environment.
2. Prompt for a Short-Lived User Access Token through hidden TTY input.
3. Call the existing token-exchange endpoint to obtain a Long-Lived User Access Token in memory.
4. Call `GET /{version}/me/accounts` using the Long-Lived User Access Token in the `Authorization: Bearer` header.
5. Follow `/me/accounts` cursor pagination without using/printing provider `paging.next` URLs with credentials.
6. Locate exactly one entry with Page ID `472557406152242` only.
7. Extract that Page's `access_token`.
8. Atomically replace or append `META_PAGE_ACCESS_TOKEN` in `server/.env`, preserving all other environment variables and line endings.
9. Emit only a strict safe JSON summary.

## 2. Files Added / Changed

| File | Change |
|---|---|
| `server/src/meta/pageTokenAcquisition.ts` | Page-token acquisition workflow, `/me/accounts` paging and matching, safe error handling, and atomic `.env` update. |
| `server/src/meta/runPageTokenAcquisition.ts` | CLI entry point; quietly loads `server/.env`, then runs the acquisition workflow against that env file path. |
| `package.json` | Added script `server:acquire-meta-page-token`: `tsx server/src/meta/runPageTokenAcquisition.ts`. |
| `tests/meta-page-token-acquisition.test.mjs` | Mocked unit tests for workflow, pagination, page matching, atomic env updates, errors, and secret redaction. |
| `Report/META_PAGE_TOKEN_ACQUISITION_CLI.md` | This report. |

No existing Sync code, `server/.env`, `tokenExchange.ts`, or other configuration was modified.

## 3. Behavior and Safety

### Token flow
- Reuses existing `loadTokenExchangeConfig()` and `exchangeShortLivedToken()` from `tokenExchange.ts`.
- Short-Lived User Token is read with hidden/non-echoing TTY input (`readHiddenLine`).
- Long-Lived User Token and Page Access Token remain in memory until the Page token is written to `.env`.
- No token, App Secret, App ID, request URL, query string, or raw Meta response is emitted.

### `/me/accounts` request
- Endpoint: `https://graph.facebook.com/{META_GRAPH_API_VERSION}/me/accounts`
- Query fields: `fields=id,access_token`, `limit=100`, optional `after` cursor.
- Authentication: `Authorization: Bearer <Long-Lived User Token>` header only; token is not placed in the URL.
- Redirects are rejected (`redirect: 'manual'`), request timeout is 15 seconds, and no retries are performed.
- Pagination follows at most 50 pages using validated cursor values; repeated/invalid cursors fail closed.
- Target matching uses only the fixed Page ID constant `TARGET_FACEBOOK_PAGE_ID` (`472557406152242`).
- Exactly one target match is required:
  - 0 matches → `PAGE_NOT_FOUND`
  - 2+ matches → `PAGE_MATCH_NOT_UNIQUE`
  - Missing/invalid target Page token → `PAGE_ACCESS_TOKEN_INVALID`

### Atomic `.env` update
- Writes a uniquely named temporary file in the same directory with exclusive creation (`wx`) and mode `0600`.
- Writes, flushes (`sync`), closes, then atomically renames over `server/.env`.
- On any error, removes the temporary file and leaves the original `.env` untouched.
- Rejects missing files, symlinks/non-regular files, duplicate `META_PAGE_ACCESS_TOKEN` lines, and invalid token values.
- Replaces only the `META_PAGE_ACCESS_TOKEN` line; all other lines, comments, values, and CRLF/LF line endings are preserved byte-for-byte.
- If the key is absent, appends it using the existing file's line-ending style.

### Safe output
Success example:

```json
{"status":"success","pageMatched":true,"pageTokenSaved":true,"envVariable":"META_PAGE_ACCESS_TOKEN"}
```

Failure examples:

```json
{"status":"failed","errorCode":"PAGE_NOT_FOUND"}
```

```json
{"status":"failed","errorCode":"META_ACCOUNTS_REQUEST_FAILED","httpStatus":400,"metaErrorCode":190,"metaErrorSubcode":463,"metaFbTraceId":"TraceAccounts123"}
```

Not emitted in any case:
- Short-Lived User Token, Long-Lived User Token, Page Access Token
- App Secret or App ID
- Request URL, query parameters, or Graph API URL with token
- Raw Meta response body or `error.message`

## 4. CLI Usage (after authorization only)

Ensure server-side app credentials exist in `server/.env` or the process environment:

```dotenv
META_APP_ID=<private app id>
META_APP_SECRET=<private app secret>
META_GRAPH_API_VERSION=v27.0
```

Then run in an interactive terminal from the project root:

```text
npm run server:acquire-meta-page-token
```

At the hidden prompt, paste a valid Short-Lived **User** Access Token for the same Meta app (with permission to access the target Page) and press Enter.

Expected outcomes:
- Exit code `0`: target Page found once; `META_PAGE_ACCESS_TOKEN` atomically saved in `server/.env`.
- Exit code `1`: safe JSON with `errorCode`; `.env` remains unchanged.
- `Ctrl+C` cancels the hidden prompt safely.

Note: `META_PAGE_ACCESS_TOKEN` is written to `server/.env`; any launch-shell `process.env.META_PAGE_ACCESS_TOKEN` override may take precedence for other processes because dotenv does not use `override: true`.

## 5. Tests and Validation

| Check | Command | Result |
|---|---|---|
| New acquisition tests | `node --import tsx --test tests/meta-page-token-acquisition.test.mjs` | **PASS** — 12 passed, 0 failed |
| Existing token-exchange tests | `node --import tsx --test tests/meta-token-exchange.test.mjs` | **PASS** — 26 passed, 0 failed |
| Server TypeScript check | `npm run server:typecheck` | **PASS** |
| Lint | `npm run lint` | **PASS** |
| Build | `npm run build` | **PASS** (existing Vite config-loader and chunk-size warnings only) |

Test coverage includes:
- `META_PAGE_ACCESS_TOKEN` replacement and append behavior.
- Preservation of comments, other env variables, and CRLF.
- Atomic write temp-file cleanup.
- Duplicate target key, missing file, and invalid token failures.
- Successful two-step OAuth exchange + `/me/accounts` call with Bearer header.
- Pagination through cursors.
- Missing target Page, duplicate target Page, invalid Page token.
- Missing config, prompt failure, invalid input before any fetch.
- OAuth and `/me/accounts` Meta error diagnostics.
- Redirect, network, malformed response, and invalid paging failures.
- Output redaction of tokens, App Secret, App ID, URLs, and raw messages.

All tests use mocked `fetch`, fake prompts, and temporary directories. No test touches the repository `server/.env`.

## 6. Limitations

- The live flow was not executed in this phase; `/me/accounts` field/paging behavior is validated only against mocks.
- `/me/accounts` uses a Bearer user token without `appsecret_proof`. If the Meta app requires App Secret proof, the request may be rejected by Meta.
- The Short-Lived User Token must be valid, unexpired, issued for the same app, and authorized to list the target Page.
- Existing `server/.env` must already exist and be a regular file; the writer will not create a new env file or follow symlinks.
- Because the Page token is written only to `server/.env`, a stale `META_PAGE_ACCESS_TOKEN` in the operator shell environment would still override the file for subsequent commands.

## 7. Safety Confirmation

- No real Meta API call was made.
- The real Page Token Acquisition CLI was not run.
- No Token was written to `server/.env` or any repository file.
- No Token Exchange, Facebook Sync, Firestore, or PostgreSQL operation was run.
- No existing Sync code was modified.
- No Token, App Secret, App ID, or request URL with secrets was displayed or recorded.

**Stop condition met. Awaiting explicit authorization before any live run.**
