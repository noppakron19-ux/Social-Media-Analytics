# Phase 5.5.9 — Ingestion Edge-Case Hardening

**Date:** 2026-12-28  
**Project root:** `C:\Users\thato\OneDrive\Desktop\SocialAnalyze\Social-Media-Analytics`  
**Scope:** Hardening of duplicate-invalid Post mapping and defensive URL validation in the PostgreSQL ingestion persistence path, plus mock-based unit tests and regression checks.  
**Result:** **PASS**

## 1. Summary

Phase 5.5.9 closes three source-level gaps identified by the Phase 5.5.8 ingestion audit:

1. Duplicate invalid `facebook_post_id` occurrences now contribute at most one `failedCount` per unique accepted-shape ID.
2. Mixed valid and invalid occurrences of the same ID are deterministic: a valid occurrence is retained and the invalid duplicate does not suppress or replace it.
3. `PostRepository.normalizePost` independently validates `permalink_url` and `media_url` with the same rules as the mapper, without creating fake URLs or overwriting existing stored URLs with invalid incoming values.

The documented replay `fetched_count` crash-window limitation was **not changed** in this phase and remains a known limitation.

## 2. Source Files Changed

| File | Change |
|---|---|
| `server/src/sync/postMapper.ts` | Exported shared `normalizeOptionalHttpsUrl`; added credential-like query-key rejection; hardened `mapMetaPosts` duplicate-invalid and mixed valid/invalid ID handling. |
| `server/src/sync/postRepository.ts` | `normalizePost` now validates `permalink_url` and `media_url` through `normalizeOptionalHttpsUrl`. |
| `tests/phase-5-3-1-ingestion-foundation.test.mjs` | Added mapper tests for duplicate-invalid, mixed valid/invalid, non-deduplicable malformed IDs, and credential-bearing URLs. |
| `tests/phase-5-3-3-post-repository.test.mjs` | Added repository tests for invalid/malformed/non-HTTPS/userinfo/credential-key URLs, valid HTTPS URL retention, preservation of stored URLs on invalid incoming values, and valid URL updates. |
| `Report/PHASE_5_5_9_INGESTION_EDGE_CASE_HARDENING.md` | This report. |

No other source, schema, contract, frontend, environment, or checkpoint files were modified.

## 3. Exact Behavior Before / After

### 3.1 Duplicate ID Handling in `mapMetaPosts`

#### Before

`mapMetaPosts` counted every invalid occurrence in `failedCount`. Mixed valid/invalid occurrences were not explicitly resolved: invalid occurrences were counted as failures even when a valid occurrence of the same `facebook_post_id` existed. Duplicate valid rows already used latest-valid-wins semantics.

#### After

`mapMetaPosts` processes all occurrences and then resolves failures with this deterministic policy:

| Case | Behavior |
|---|---|
| Duplicate valid ID | Existing policy preserved: latest valid occurrence wins; `duplicateCount` increments once for each additional valid occurrence; `failedCount` does not increase. |
| Duplicate invalid ID | Counted once at the first failing occurrence; later invalid occurrences of the same accepted-shape ID are suppressed from `failures` and `failedCount`. |
| Mixed valid + invalid same ID | The valid Post is preserved (latest valid occurrence still wins among valid duplicates); all invalid occurrences of that ID are suppressed from `failures` and `failedCount`. An invalid duplicate cannot delete or override a valid Post. |
| Missing or malformed ID | Not deduplicated because there is no valid unique ID key; each such occurrence remains a separate `INVALID_FACEBOOK_POST_ID` failure. |

**Deduplicable ID definition:** the ID must be a string, non-blank, already trimmed (`id === id.trim()`), and at most 150 characters. This matches the ID acceptance rule used by `mapMetaPost`. Missing, non-string, blank, whitespace-padded, and over-150-character IDs are treated as non-deduplicable and counted per occurrence.

**Failure selection:** when the same valid-shape ID fails multiple times, the first failing occurrence's index and error code are retained. This makes output ordering and failure codes deterministic.

### 3.2 URL Validation

#### Before

- `postMapper` rejected malformed URLs, non-HTTPS URLs, and URLs with username/password, but did not reject credential-like query keys.
- `postRepository.normalizePost` only checked non-blank strings for `permalink_url` and `media_url`; it did not validate URL syntax. Direct repository callers bypassing the mapper could supply non-HTTPS, userinfo, credential-key, or malformed URL strings.

#### After

- Shared `normalizeOptionalHttpsUrl` is used by both `postMapper` and `PostRepository.normalizePost`.
- A URL is accepted only when all of the following are true:
  - It is a non-blank string parseable by `URL`.
  - Protocol is `https:`.
  - Hostname is present.
  - No username or password is present.
  - No query key matches the credential-like denylist after case-insensitive normalization that removes non-alphanumeric characters.
- Credential-like query keys denied: `access_token`, `authorization`, `client_secret`, `appsecret_proof`, `password`, `secret`, `api_key`, `key`, `oauth_token`, `signature` (including case/punctuation variants such as `Access-Token`).
- Invalid values normalize to `NULL`, never an empty string or fabricated URL.
- Valid HTTPS URLs, including benign query parameters such as `ref`, `stp`, `oh`, remain accepted and normalized by `URL.toString()`.
- The same normalization applies to mapper `permalink_url`, `media_url` derived from `full_picture` or attachments, and repository `permalink_url`/`media_url`.
- During update, incoming invalid values normalize to `NULL`, so the existing SQL `COALESCE(i.permalink_url, p.permalink_url)` and `COALESCE(i.media_url, p.media_url)` expressions preserve stored URLs. No fake URL is generated.
- Valid changed URLs continue to update stored values and both timestamps as before.
- Existing no-op detection, `IS DISTINCT FROM`, Page integrity checks, `ON CONFLICT`, and transaction behavior are unchanged.

## 4. Duplicate ID Policy

| Input pattern | `posts` output | `duplicateCount` | `failedCount` | Failure detail |
|---|---:|---:|---:|---|
| Same valid ID twice, both valid | 1 (latest occurrence) | 1 | 0 | none |
| Same ID twice, both invalid | 0 | 0 | 1 | first failure only |
| Invalid then valid, same ID | 1 (valid occurrence) | 0 | 0 | none |
| Valid then invalid, same ID | 1 (valid occurrence) | 0 | 0 | none |
| Invalid, valid, invalid, valid duplicate, same ID | 1 (latest valid) | 1 | 0 | none |
| Two rows with missing/malformed IDs | 0 | 0 | 2 (one per row) | one failure per occurrence, in input order |

## 5. URL Validation Policy

| Input URL | Result in mapper/repository |
|---|---|
| `https://...` valid host, no credentials | Accepted after standard `URL.toString()` normalization |
| `https://.../path?ref=feed` / benign media query params | Accepted |
| `http://...` | `NULL` |
| `javascript:...` or malformed string | `NULL` |
| `https://user:pass@host/...` | `NULL` |
| `?access_token=...`, `?Access-Token=...`, `?client_secret=...`, `?appsecret_proof=...` | `NULL` |
| Same invalid incoming value on existing Post update | Normalized to `NULL`; stored URL preserved by `COALESCE` |
| Valid changed incoming URL on existing Post update | Stored URL updated; timestamps advanced to run timestamp |

## 6. Tests Added

### Mapper tests (`tests/phase-5-3-1-ingestion-foundation.test.mjs`)

1. `counts duplicate invalid Facebook Post IDs once at the first failing occurrence`
2. `lets a valid occurrence win over invalid duplicates of the same Facebook Post ID`
3. `does not deduplicate failures whose Facebook Post ID is missing or malformed`
4. `rejects userinfo and credential-like query keys in mapper URLs while keeping valid HTTPS URLs`

### Repository tests (`tests/phase-5-3-3-post-repository.test.mjs`)

1. `normalizes malformed, non-HTTPS, userinfo, and credential-key URLs to NULL on insert`
2. `keeps valid HTTPS URLs including benign query parameters`
3. `incoming invalid URLs normalize to NULL and preserve existing stored URLs`
4. `updates stored URLs when incoming HTTPS URLs are valid and changed`

Existing duplicate valid, no-op, changed update, NULL preservation, Page integrity, transaction, and batch failure tests remain intact and passing.

## 7. Test Execution and Results

All tests were mock-based: no real PostgreSQL connection, no network access, and no production checkpoint access.

Command:

```text
node --test tests/phase-5-3-1-ingestion-foundation.test.mjs tests/phase-5-3-3-post-repository.test.mjs tests/phase-5-3-4-sync-log-repository.test.mjs tests/phase-5-3-6-sync-service.test.mjs tests/phase-5-3-7-ingestion-integration.test.mjs
```

Result:

| Metric | Result |
|---|---:|
| Top-level tests | 84 |
| Tests including nested subtests | 112 |
| Passed | 112 |
| Failed | 0 |
| Cancelled | 0 |
| Skipped | 0 |
| Duration | 502.2144 ms |

Per-file top-level tests: `phase-5-3-1` 17, `phase-5-3-3` 15, `phase-5-3-4` 9, `phase-5-3-6` 21, `phase-5-3-7` 22.

Regression tests from Phase 5.5.8 (`phase-5-3-1`, `phase-5-3-3`, `phase-5-3-4`, `phase-5-3-6`, `phase-5-3-7`) all passed.

## 8. Typecheck, Lint, Build

| Check | Command | Result |
|---|---|---|
| Server typecheck | `npm run server:typecheck` | PASS (exit code 0) |
| Project lint/typecheck | `npm run lint` | PASS (exit code 0) |
| Production build | `npm run build` | PASS (exit code 0); Vite emitted existing `__dirname` config-loader advisory and >500 kB chunk-size warning only |

## 9. Remaining Limitations

1. **Replay `fetched_count` crash window (unchanged, known limitation):** if a PostgreSQL page transaction commits and the process stops before checkpoint replacement, replay is idempotent for Post rows and does not repeat inserted/updated counts, but `fetched_count` may count the replayed page again. This was intentionally not changed in Phase 5.5.9.
2. **Live PostgreSQL verification:** SQL behavior remains verified structurally with mocked clients only; no real PostgreSQL query, UPDATE/ROLLBACK, or concurrent `ON CONFLICT` test was performed due to phase safety restrictions.
3. **Malformed ID deduplication:** missing, padded, non-string, blank, or over-150-character IDs are counted per occurrence because they cannot be safely used as unique keys. This is the documented deterministic policy.
4. **Repository direct callers and other optional fields:** URL defense-in-depth is now shared at both mapper and repository layers; other optional fields (`message`, counts, `post_type`) retain existing normalization/`COALESCE` behavior unchanged.
5. **No schema or sync-log contract changes:** `posts_facebook_post_id_key` remains required as previously verified; Sync Log counter semantics and finalization are unchanged.

## 10. Safety Confirmation

- No Meta Graph API call was made.
- No Sync command (`server:sync-postgres`, `sync:facebook`, or any Facebook Sync) was run.
- No Token Acquisition or Token Exchange operation was performed.
- No PostgreSQL connection, query, INSERT, UPDATE, DELETE, UPSERT, TRUNCATE, ALTER, or DROP occurred.
- No Firestore access or write occurred.
- No production checkpoint file was read, modified, renamed, deleted, or reset.
- `server/.env`, database schema, Sync Log contract, frontend, and unrelated files were not modified.
- Only the four scoped source/test files listed in Section 2 were changed, and this report was created.
- No Token, App Secret, DB Password, credential, or continuation URL was displayed.

**Stop condition met — Phase 5.5.9 complete; no next phase was started.**
