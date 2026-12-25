# Meta Token Exchange Environment — Read-Only Audit

**Date:** 2026-12-25  
**Scope:** READ-ONLY audit of `process.env`, `server/.env`, dotenv loading precedence, and the CLI configuration source for the Meta token-exchange tool. No values were displayed.

## 1. Overall Result

**Status: PASS**

- All three token-exchange configuration keys are absent from `process.env` in the audit process and present/non-blank in `server/.env`.
- `dotenv` loads `server/.env` with default precedence (`override` not enabled), so existing `process.env` values would take precedence over the file, while missing keys are filled from the file.
- In the audited process, all three keys became sourced from `server/.env` after dotenv loading.
- The CLI reads the effective values from `process.env` (which includes the values populated from `server/.env`).

## 2. Key Presence Comparison (No Values Shown)

Keys checked: `META_APP_ID`, `META_APP_SECRET`, `META_GRAPH_API_VERSION`.

| Key | In `process.env` before load | Non-blank in `process.env` | In `server/.env` | Non-blank in `server/.env` | Effective source in audit process |
|---|---|---|---|---|---|
| `META_APP_ID` | No | No | Yes | Yes | `server/.env` (dotenv filled missing key) |
| `META_APP_SECRET` | No | No | Yes | Yes | `server/.env` (dotenv filled missing key) |
| `META_GRAPH_API_VERSION` | No | No | Yes | Yes | `server/.env` (dotenv filled missing key) |

After dotenv loading in the audit process, all three keys were present and non-blank.

## 3. dotenv Loading Precedence

### Code path
- `server/src/meta/runTokenExchange.ts` line 7:
  `loadDotEnv({ path: resolve(currentDir, '../../.env'), quiet: true })`
  - No `override: true` is passed.
  - The path resolves to `server/.env`.
- Installed `dotenv` implementation (`node_modules/dotenv/lib/main.js`, `populate()` lines 382–399):
  - If a key already exists on `process.env` (`hasOwnProperty`), it is **not overwritten** when `override` is false.
  - If a key does not exist on `process.env`, the value from the parsed `.env` file is assigned.
  - This applies even when the pre-existing process variable is empty: property existence blocks the `.env` value.

### Effective precedence
1. Pre-existing `process.env` variable (highest priority; takes precedence over `server/.env`).
2. `server/.env` value (used only when the key is absent from `process.env`).
3. Missing/invalid configuration (CLI fails closed with safe error codes).

### Audit observation
- Before loading: none of the three keys existed on `process.env`.
- dotenv load completed without error.
- After loading: all three keys were present and sourced from `server/.env`.

## 4. CLI Configuration Source

- `server/src/meta/runTokenExchange.ts` runs dotenv loading and then calls `runTokenExchangeCli()`.
- `server/src/meta/tokenExchange.ts`:
  - `runTokenExchangeCli()` calls `loadTokenExchangeConfig(options.environment ?? process.env)`.
  - `loadTokenExchangeConfig()` reads only:
    - `META_APP_ID`
    - `META_APP_SECRET`
    - `META_GRAPH_API_VERSION`
- Therefore, in normal CLI execution, the effective config source is the post-dotenv `process.env`:
  - Keys absent from the launching shell are loaded from `server/.env`.
  - Keys already set in the launching shell override `server/.env`.

## 5. Requirement Results

| # | Requirement | Result |
|---|---|---|
| 1 | Inspect `process.env` for the three keys | **PASS** — all three absent in the audit process |
| 2 | Compare presence status only, no real values | **PASS** — only booleans/statuses reported |
| 3 | Check dotenv loading precedence | **PASS** — default non-overriding precedence confirmed |
| 4 | Determine which config source the CLI uses | **PASS** — post-dotenv `process.env`, fed from `server/.env` when shell vars are absent |
| 5 | Do not display Token, Secret, or App ID | **PASS** |
| 6 | Do not modify files | **PASS** — except this newly created report file; `server/.env` and source files untouched |
| 7 | Do not call Meta API | **PASS** |
| 8 | Do not run Token Exchange | **PASS** |
| 9 | Do not run Sync, Firestore, or PostgreSQL | **PASS** |
| 10 | Report PASS/FAIL and config source; write report | **PASS** — this report |

## 6. Scope Limitation

The audit process environment is the environment of the tool-execution shell. It showed no pre-existing values for the three keys. An operator's interactive terminal could have different environment variables; any `META_APP_ID`, `META_APP_SECRET`, or `META_GRAPH_API_VERSION` set there would override `server/.env` because dotenv is loaded without `override: true`.
