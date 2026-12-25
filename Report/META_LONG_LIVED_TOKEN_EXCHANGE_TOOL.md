# Meta Short-Lived → Long-Lived User Token Exchange Tool

**Date:** 2026-12-25  
**Scope:** Prepared a secure CLI token-exchange tool and mocked tests only. No real token exchange, Meta API call, Facebook Sync, Firestore, or PostgreSQL operation was executed.

## 1. Result

**Status: PASS (tool prepared; not executed live)**

Implemented command:

```text
npm run server:exchange-meta-token
```

The tool is ready to use once the required server-side Meta app credentials are present. It fails closed when configuration is missing or invalid.

## 2. Environment Variable Verification

Checked actual environment key names without displaying any values:

- `server/.env` contains 17 keys.
- **`META_APP_ID` is currently NOT present** in `server/.env` or the process environment.
- **`META_APP_SECRET` is currently NOT present** in `server/.env` or the process environment.
- `META_GRAPH_API_VERSION` is present and currently set to `v27.0`.
- Source search found no alternate Meta App ID / App Secret variable names. `META_PROBE_REQUIRE_APP_SECRET` exists but is only a read-only-probe attestation flag and is **not** an App Secret; it is not used by this tool.
- No environment value, password, token, or secret was displayed or modified.

Because the two required credential variables are currently absent, running the CLI now would stop before prompting with a safe error such as:

```json
{"status":"failed","errorCode":"META_APP_ID_MISSING"}
```

The exact required names are used directly; no alternate variable names are guessed or substituted.

## 3. Files Added / Changed

| File | Change |
|---|---|
| `server/src/meta/tokenExchange.ts` | Config loading, OAuth exchange client, safe CLI orchestration, allowlisted summary output. |
| `server/src/meta/hiddenInput.ts` | Hidden TTY input reader (raw mode, no echo, backspace support, Ctrl+C handling). |
| `server/src/meta/runTokenExchange.ts` | CLI entry point; quietly loads `server/.env`, runs the exchange CLI. |
| `package.json` | Added script `server:exchange-meta-token`: `tsx server/src/meta/runTokenExchange.ts`. |
| `tests/meta-token-exchange.test.mjs` | Mocked unit tests for config validation, OAuth request, hidden input, error sanitization, redirect/network/response failures. |
| `Report/META_LONG_LIVED_TOKEN_EXCHANGE_TOOL.md` | This report. |

No Sync implementation, schema, database, legacy Firestore script, or existing `.env` values were modified.

## 4. Security Behavior

### Configuration
- Reads server-side environment variables only:
  - `META_APP_ID`
  - `META_APP_SECRET`
  - `META_GRAPH_API_VERSION`
- `server/.env` is loaded quietly by the CLI entry point; existing process-environment values take precedence, consistent with `dotenv` behavior.
- Validates app ID as numeric, app secret as non-empty without whitespace, and Graph API version as `vN.N`.
- Missing or invalid values produce only fixed safe error codes.

### Hidden token input
- Prompts on stderr with raw TTY input and echo disabled.
- Does **not** display the typed/pasted short-lived token.
- Suppresses typed characters, supports backspace, and handles Ctrl+C cancellation.
- Rejects non-TTY/piped input by design (`HIDDEN_INPUT_REQUIRES_TTY`), preventing insecure input paths.

### OAuth request
- Calls only the versioned Meta OAuth endpoint:
  `GET https://graph.facebook.com/<META_GRAPH_API_VERSION>/oauth/access_token`
  with `grant_type=fb_exchange_token`, `client_id`, `client_secret`, and `fb_exchange_token`.
- Uses `redirect: 'manual'` and rejects redirect responses.
- Performs **one** request per run with no automatic retry.
- Uses a 15-second timeout.
- Never prints the request URL (which contains the client secret and short-lived token), raw response, provider error message, access tokens, or app secret.

### Output
Success output contains only status and expiry information:

```json
{"status":"success","expiresInSeconds":5183944,"expiresAt":"2026-02-28T00:00:00.000Z"}
```

Failure output contains only allowlisted safe fields such as:

```json
{"status":"failed","errorCode":"META_TOKEN_EXCHANGE_FAILED","httpStatus":400,"metaErrorCode":190}
```

Possible error codes include:

- `META_APP_ID_MISSING`, `META_APP_ID_INVALID`
- `META_APP_SECRET_MISSING`, `META_APP_SECRET_INVALID`
- `META_GRAPH_API_VERSION_MISSING`, `META_GRAPH_API_VERSION_INVALID`
- `SHORT_LIVED_TOKEN_PROMPT_FAILED`, `SHORT_LIVED_TOKEN_INVALID`
- `META_TOKEN_EXCHANGE_NETWORK_ERROR`
- `META_TOKEN_EXCHANGE_REDIRECT_REJECTED`
- `META_TOKEN_EXCHANGE_FAILED`
- `META_TOKEN_EXCHANGE_INVALID_RESPONSE`
- `TOKEN_EXCHANGE_FAILED`

### No persistence
- The CLI does **not** write the new token to `server/.env` or any other file.
- The new token exists only in memory for the duration of the process and is not printed.
- Because the token is not displayed or saved by this tool, any future secure storage or operator retrieval workflow must be separately designed and explicitly approved.

## 5. How to Use

### Prerequisites

In `server/.env` (or the server process environment), ensure these exact server-side variables exist:

```dotenv
META_APP_ID=<your-meta-app-id>
META_APP_SECRET=<your-meta-app-secret>
META_GRAPH_API_VERSION=v27.0
```

Notes:
- Do not use `VITE_*` variables for server-side app secrets.
- Do not commit or paste secret values into logs/reports.
- These two app credential variables are not currently present; add them only under separate operator authorization.
- `META_GRAPH_API_VERSION=v27.0` is already present.

### Run

Open an interactive terminal in the project root and run:

```text
npm run server:exchange-meta-token
```

When prompted (input is hidden):

```text
Short-lived User Access Token (input hidden):
```

Paste the short-lived **User** access token and press Enter. The tool calls Meta's OAuth token-exchange endpoint once and emits the safe JSON result.

- Exit code `0`: exchange succeeded; output contains `status`, `expiresInSeconds`, `expiresAt`.
- Exit code `1`: failure; output contains fixed safe error fields only.
- Ctrl+C cancels the prompt safely.

## 6. Tests and Validation

### Mocked tests

```text
node --import tsx --test tests/meta-token-exchange.test.mjs
```

Result: **21 passed, 0 failed, 0 skipped**.

Covered:

- Required env presence and validation.
- Exact OAuth endpoint, method, request parameters, single-call/no-retry behavior.
- Hidden TTY input, no echo, backspace, Ctrl+C, non-TTY rejection.
- Success summary contains only status and expiry; no tokens, app ID/secret, URL, or query parameters.
- Missing config fails before prompt/fetch.
- Invalid prompt/token handling without fetch.
- Redirect rejection without following location or leaking URL.
- Meta error response with numeric Meta error code only; no raw provider message.
- Network error sanitization.
- Malformed/incomplete/error HTTP 200/502 responses.
- Secret/token values never appear in CLI output.

All tests use mocked fetch and fake TTY streams; no live Meta request was made.

### Static and build checks

| Command | Result |
|---|---|
| `npm run server:typecheck` | **PASS** |
| `npm run lint` | **PASS** |
| `npm run build` | **PASS** (existing Vite config-loader and large-chunk warnings only) |
| `git diff --check` | **PASS** |

## 7. Limitations

1. The real exchange was **not** executed in this phase. Endpoint integration is validated only against mocks.
2. `META_APP_ID` and `META_APP_SECRET` are currently missing from the environment and must be configured privately under separate approval before use.
3. The tool intentionally does not display or save the long-lived token, so it cannot provide a retrievable token by itself; a secure storage/rotation workflow remains a separate task.
4. Hidden input requires an interactive TTY; piped or non-interactive input is rejected.
5. Meta token exchange requires a valid short-lived **User** access token and correct app credentials; server-side error codes are reported only in sanitized form.

## 8. Safety Confirmation

- No real token exchange was run.
- No Meta Graph API call occurred during implementation or tests.
- No Facebook Sync, legacy Firestore Sync, or Firebase/Firestore call occurred.
- No PostgreSQL connection, query, or data/schema change occurred.
- No `.env` values were modified; no token was written to `.env`.
- No Sync source code was modified.
- No Password, Access Token, App Secret, Token, connection string, or full environment content was displayed or recorded.
- No dependency was installed.
- All tests use local mocks and fake streams.

**Stop condition met. Await explicit authorization before configuring app credentials or running the live token exchange.**
