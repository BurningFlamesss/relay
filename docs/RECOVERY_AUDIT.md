# Relay recovery audit

Date: 2026-12-05. Starting commit: `f6470c8` on `main`. Working tree initially clean. No production services, deployments, pushes, resets or existing databases were touched. This report distinguishes static findings, controlled local execution and live provider testing.

## Baseline environment and commands

- Linux x64; Desktop advertised Node 24.22.1, but `node --version`, `npm --version` and the worker executable resolved Node 26.13.0 / npm 11.20.0 during verification. npm-installed dependencies were already present. Lockfile v3 resolves Prisma 7.10.0, BullMQ 5.81.4, Vite 8.2.2, TypeScript 6.0.3 and TanStack Start 1.168.49. No dependency upgrade was necessary.
- `git status --short`, `git ls-files`, `git log -35 --oneline` and targeted history inspected. Original phase-by-phase commits precede `48bcdfa`; the latter contains the alternate document-research implementation. Later test/progress commits do not establish an end-to-end test suite.
- `npm test`: **failed**, no test files found (exit 1).
- `npm run build`: **passed**, including Nitro output. Deprecation warnings for `.inputValidator()` and other build warnings remain. Vite does not enforce TypeScript correctness.
- `npx tsc --noEmit`: **failed**, 192 TypeScript errors after regenerating Prisma. Errors include broken queue generics, field typos, mismatched worker payloads, Prisma JSON/input incompatibilities, source registry enums and incorrect route handling.
- `npm run lint`: **failed**, 187 findings (167 errors, 20 warnings); generated build output is incorrectly linted, alongside genuine source issues.
- `npm run check`: **failed**, widespread pre-existing formatting differences and invalid `test.json` / UTF-16 `test-body.json` parser errors.
- `DATABASE_URL=<isolated local database> npx prisma validate`: **passed**.
- `npm run db:generate` with the local DATABASE_URL: **passed**, generated client 7.10.0; no tracked generated-client diff at baseline.
- `npx tsx workers/start.ts` before configuration: **failed** with names of missing environment variables, no secrets printed.

## Isolated runtime baseline

Existing unrelated containers occupied 5432/6379. Started **only** PostgreSQL and Redis from the existing Compose definition under project `relay-audit`, with `/tmp/relay-audit-compose.yml` overriding bindings to `127.0.0.1:55432` and `127.0.0.1:56379`:

```sh
docker compose -p relay-audit -f docker-compose.yml -f /tmp/relay-audit-compose.yml up -d --wait postgres redis
```

Both became healthy. An ignored `.env.local` was created with those URLs and a randomly generated auth secret; no OpenRouter, mail or Crawl4AI credentials were supplied.

`npx dotenv -e .env.local -- prisma migrate status` reported **no migrations**; only migration_lock.toml was tracked. For this newly created disposable database only, `npx dotenv -e .env.local -- prisma db push` initialized the schema successfully. This was not a reset and is not the migration procedure for an existing deployment.

Started `npm run dev -- --host 127.0.0.1` and `npx tsx workers/start.ts`. Findings:

- Example WORKER_TYPE=orchestrator starts no research, scraper, AI, preprocess or scoring consumers. Workers are also started as an import side effect and then a second guarded call.
- Worker `/health` returned HTTP 200 `status:ok` **while Redis connections were refused**. Socket availability is not readiness.
- Web `/api/health` returned HTTP 200 `status:degraded`; database became `ok` after initialization, OpenRouter remained `missing`, Crawl4AI `error`.
- Unauthenticated `/api/research` returned a **307 HTML authentication redirect**, not a predictable JSON 401 API response.
- Browser navigation to `/research` correctly redirected to signup.
- Local `/api/auth/sign-up/email` created a disposable audit user (HTTP 200) but no session because email verification is required. No mail provider was configured; this is not a verified sign-in success.
- BullMQ reported that Redis `allkeys-lru` is unsafe for queues. Queue keys may be evicted under pressure.
- Installed BullMQ tolerates some old three-segment colon IDs, but generated four-segment uncached AI task IDs are invalid; use delimiter-safe IDs rather than depend on the compatibility exception.

## Baseline reliability findings

There are multiple disconnected pipelines, not a single implemented thirteen-phase system. Research phase names in the database do not prove source/evidence/report persistence. The README overstates vector preflight, collection volume and migration behavior. Migration history is absent, and public test endpoints require security review. Cross-user ownership, queue/database consistency, retries, cancellation, evidence validation and final-state recovery are the critical repair areas.

## Verification boundaries

Live OpenRouter responses, source collection, provider costs, email delivery and Crawl4AI were **not verified**: credentials/services are unavailable. Any forthcoming deterministic provider fixtures are explicitly not live source evidence. A document research test cannot establish that the separate opportunity-clustering pipeline works.

## Post-repair results

### Outcome and major root causes

**A controlled document-research lifecycle is recovered; the full opportunity-discovery engine is not.** The repository has separate ResearchJob and AnalysisJob pipelines plus transitional code. Confusing those paths, fabricated analyze responses, incomplete AI tasks, absent SQL migrations, invalid BullMQ custom IDs, wrong blocking Redis options, unowned/test API boundaries, non-persistent retry state and premature success were material root causes.

Repairs preserve the existing stack and source modules. No dependency upgrades, production changes, commits, pushes or deployment occurred. Historical simulated records are preserved but no longer returned as verified research. Both unsafe legacy analysis consumers reject work explicitly; any existing reserved credits require deliberate reconciliation, not a promised refund.

### Recovered behavior

- Shared owner-scoped admission and read/cancel service; strict input/confirmation validation; predictable JSON errors for APIs and protected test-named helpers.
- Owner-scoped PostgreSQL advisory-lock admission and UUID idempotency; known enqueue failure compensation. The lock query explicitly casts PostgreSQL's void return to text for Prisma's supported result types; real concurrent tests reproduced and verified that correction.
- Persistent planning/phase checkpoints; stable owned documents/evidence; exact supporting-text/offset validation; report/findings/citations/status committed together. Retry resumes completed work without duplicate report/evidence; cancellation wins at the job row lock.
- Truthful source failures, parser contracts, unknown dates/quality, bounded direct public networking and native TLS verification. Provider/crawler/model fallback guards stop new attempts after observed cancellation; waits check at most every second, cap at ten seconds and never follow the last attempt. A rejected API key no longer disables other configured keys. Offline fixtures verify huge/invalid Retry-After, interrupted waits, mixed valid/invalid keys and bounded exhausted pools; actual provider/model availability is still unverified.
- SSE subscribes before its authoritative snapshot, polls PostgreSQL, supports simultaneous observers and cleans up after terminal/abort/cancel/error. Browser restores only an owned job, renders a report and navigates citations to stored evidence. One progress display, queued—not planning—status, and no operation counts from heartbeat snapshots.
- Seven workers start by default; BullMQ blocking connections use the required unlimited request retry option while utility requests stay bounded. Readiness checks dependencies, graceful shutdown closes resources, Redis uses noeviction.
- Deterministic legacy preprocessing and bounded scoring repaired; final composite score propagated. These local repairs do not certify the quarantined opportunity pipeline.
- Coupon redemption serializes wallet/usage/count/transaction updates with bounded transaction retries; transaction pagination awaits database results before caching. Voice command parsing requires auth and rejects invalid structured action/form input instead of emitting executable values. Auth token logs removed and expiry units corrected.

### Database verification

Only the `relay-audit` PostgreSQL container on loopback 55432 was initialized. `relay` was the newly created baseline database; its already-present baseline schema was marked applied before deploying the additive recovery migration. Fresh `relay_migration_verify` and `relay_test` databases successfully ran the full committed migration chain with `prisma migrate deploy`. No reset/drop/truncate was used against pre-existing data.

`20261205000000_baseline` captures the starting schema. `20261205010000_research_recovery` adds G2/HASHNODE enum values and nullable constraints/phaseState/requestKey columns, removes global question-hash uniqueness and adds request-key uniqueness. Client generation used Prisma CLI. Existing deployments must follow README's backup/schema-comparison/baseline procedure; successful migration on a new database is not evidence of compatibility with unknown drift.

### Executed checks

| Check                                                            | Observed result                                                                                                                          |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Unit/contract suite (`npm test`)                                 | 228 passed; 2 real-DB coupon cases skipped by default, then run separately below                                                         |
| TypeScript (`npm run typecheck`)                                 | Passed after recovery; baseline had 192 errors                                                                                           |
| Production build (`npm run build`)                               | Passed; deprecation/bundle warnings remain                                                                                               |
| Real PostgreSQL coupon concurrency                               | 2 passed: per-user and global simultaneous redemption limits; one credit transaction and correct balance                                 |
| Real PostgreSQL + Redis/BullMQ + authenticated HTTP/SSE fixtures | 10 passed; only source/model boundaries mocked                                                                                           |
| Full lint (`npm run lint`)                                       | Failed: 64 errors, 17 warnings; not a passing gate                                                                                       |
| Full format (`npm run check`)                                    | Failed: 245 files have formatting differences. JSON parser errors are resolved; UTF-16 test-body.json was explicitly transcoded to UTF-8 |
| New-database migrations / Prisma generate and validate           | Passed on identified disposable targets                                                                                                  |
| Worker readiness / dependency loss                               | Seven consumers, HTTP 200; a self-expiring 15-second `CLIENT PAUSE ... ALL` on audit Redis caused HTTP 503; recovery returned HTTP 200   |
| Worker graceful shutdown                                         | SIGTERM logged draining and exited 0; restarted after the final provider/crawler guard changes                                           |
| Web health                                                       | HTTP 503 when OpenRouter is missing/Crawl4AI unavailable, even with local database/Redis healthy                                         |
| Diff hygiene                                                     | `git diff --check` passed; `.env.local` ignored; no package-lock upgrade                                                                 |

Remaining lint categories include source response typing/optional-boundary assumptions, import/type-import layout, old voice/billing/UI conditions, shadcn warnings and `seed-docker.js` outside the typed lint project. No rules were disabled to claim a pass, and unrelated UI was not mass-reformatted. Full final gate results must be read together with the remaining blockers below.

### Controlled lifecycle coverage

The ten integration cases use real database writes, BullMQ workers/events and Redis; actual model and crawler boundaries are controlled fixtures. Source text explicitly identifies itself as synthetic and must never be cited as real customer evidence.

1. Concurrent identical admission dispatches once per owner; bounded 1 source / 2 documents / 2 evidence / 1 finding / 2 citations / 1 report persist, and another owner can independently submit the same topic.
2. A transient extraction failure retries while planning/crawling remain checkpointed and evidence/report do not duplicate.
3. Queued cancellation performs no provider work and persists no report.
4. Cancellation during synthesis wins over completion and prevents report commit.
5. Empty evidence fails honestly.
6. Fabricated quotation fails honestly.
7. Enqueue rejection persists FAILED and surfaces 503.
8. Real anonymous/malformed/unconfirmed/over-limit and foreign-owner HTTP requests return expected 401/400/404 statuses, including stream/report/test helper/cancel.
9. Actual status/source/evidence/report retrieval succeeds; two completed SSE observers plus reconnect receive terminal state and close.
10. Two active SSE observers receive QUEUED then HTTP-cancelled CANCELLED; Redis subscription count returns to zero.

These assert document findings, **not** original SignalCluster/Idea acceptance. No fixture proves calibrated scores, willingness to pay, real source coverage, live AI response quality or integrated research charges.

### Browser verification

Used Qoder's actual in-app browser against the running development app. A synthetic `@example.test` account was created through signup; only that test identity's verification flag was set directly in `relay_test` to allow actual sign-in without a mail provider. This is a controlled authentication fixture, not proof of email delivery or a relaxation of verification policy.

Verified persisted history/report rendering, citation navigation to exact stored support and source URL, depth selection, work confirmation, restoration after refresh, cancellation and terminal controls. Incorrect queue/operation-count/duplicate-display behavior found in this run was repaired and covered by regressions; the repaired report/citation layout was subsequently observed in the browser. Report flow had no observed browser console errors. The final repeat of submission/queued-state rendering was blocked by repeated native-confirmation automation timeouts, including dialog dismissal. An initial read-only database check found no unfinished jobs, but two delayed confirmation submissions subsequently appeared and were consumed by the controlled integration worker. Their stored reports explicitly identify synthetic sources/model output; no live provider was called. A final database check confirmed both COMPLETED with reports and no unfinished browser jobs, and the final report/citation view rendered without console errors. Both stalled scratch tabs were closed. The latest queued wording/heartbeat-count regressions passed unit tests, but the final queued-state browser observation is not claimed as passed. App origin must match BETTER_AUTH_URL/VITE_APP_URL (`localhost` versus `127.0.0.1` mismatch correctly caused CORS rejection before using the configured origin).

### Reproduce controlled integration tests

Use a disposable migrated database whose name begins `relay_test`, and a separate local Redis DB 15. Do not attach live/valuable data or run another research consumer on that test Redis DB. Set connection variables privately; do not paste real credentials into logs or source.

```sh
export RELAY_TEST_DATABASE_URL='<local disposable PostgreSQL URL ending /relay_test>'
export RELAY_TEST_REDIS_URL='redis://127.0.0.1:56379/15'
npm run test:integration
```

That runs seven core cases and skips the three HTTP cases. To run all ten, provision a verified synthetic `@example.test` identity in the same disposable database using the app's signup flow, and supply its ID/password privately. Start the app against the same DB/Redis first:

```sh
DATABASE_URL="$RELAY_TEST_DATABASE_URL" \
REDIS_CONNECTION_STRING="$RELAY_TEST_REDIS_URL" \
REDIS_CACHE_CONNECTION_STRING="$RELAY_TEST_REDIS_URL" \
npm run dev -- --host 127.0.0.1
```

In another terminal, with the same test database variables:

```sh
export RELAY_TEST_APP_URL='http://localhost:3000'
export RELAY_TEST_USER_ID='<synthetic verified test user ID>'
read -rs -p 'Synthetic test password: ' RELAY_TEST_PASSWORD
export RELAY_TEST_PASSWORD
npm run test:integration
unset RELAY_TEST_PASSWORD
```

The coupon concurrency test is separately guarded to the identified local audit target on port 55432/database `relay`; it removes only fixture rows it created:

```sh
RELAY_COUPON_TEST_DATABASE_URL="$DATABASE_URL" \
npx vitest run src/server/billing/_coupon/redeem.concurrent.test.ts
```

Research integration records are retained in the disposable test database for evidence inspection. Do not reset it as part of normal tests.

### Remaining blockers and next priorities

1. **P0-009:** after queue retry exhaustion, a database outage during the fire-and-forget terminal failure write is only logged. The database can remain active indefinitely. Durable retained-queue reconciliation and a real outage test are still needed.
2. **P0-003/P3-001:** DB commit → Redis enqueue is not crash-atomic. Known enqueue errors are compensated, but no outbox/reconciler repairs process death in that gap.
3. **P0-007/P1-005:** no approved research monetary quote, spend cap, integrated credit reservation/settlement or automatic reconciliation of existing reserved analysis credits. Work consent is explicitly not price consent.
4. **P1-001:** full problem-discovery remains unavailable: incomplete AI tasks, cluster quotation/count fidelity, original synthesis placeholder fallback, destructive buffer-before-commit ordering and unsafe cache/accounting paths must be restored and tested before re-enabling consumers.
5. **P0-008/P2-003:** no live credentials/services; Crawl4AI browser egress requires network isolation. Direct SSRF checks do not cover its redirects/subresources. Existing source adapters are preserved, not certified as operational.
6. **P2/P4:** semantic reuse/5-credit offer, adaptive clustering, calibrated scores, opportunity actions/moderation, live mail/voice/payment and full lint/format gates remain incomplete. Structured reference validation does not guarantee semantic entailment of all report prose.

### Changed areas and local operation

Created PRD.md, ARCHITECTURE.md, TASKS.md, AGENTS.md, this audit, two SQL migrations, focused tests, shared research HTTP/SSE/service modules and public URL protection. Modified existing research phases/providers/crawler/queues, legacy safety gates, auth/progress/research UI, billing/voice boundaries, setup/env/health/Docker and README. Generated Prisma output changed only through CLI generation; no lockfile dependency upgrade.

For normal local use after private environment setup, follow README: `npm ci`, `npm run docker:infra`, `npm run db:generate`, `npm run db:deploy` only for an appropriate new/managed database, then `npm run dev` and `npm run workers` in separate terminals. Match the configured app origin. Existing unmanaged databases need schema comparison and baseline resolution first. Live providers may incur cost and require separate authorization/credentials.

During this audit the web process used `relay_test`/Redis DB 15 for HTTP/browser fixtures; the all-worker process used disposable `relay`/Redis DB 0. Only own `relay-audit-postgres-1` and `relay-audit-redis-1` containers were started. Existing `scms-*` and other unrelated services were untouched. Local fixture infrastructure/data are preserved; no volume deletion, release or deployment was performed.

### 2026-12-05 provider/infrastructure check (Hack Club AI)

- `relay-audit-postgres-1` (`127.0.0.1:55432`) and `relay-audit-redis-1` (`127.0.0.1:56379`) are healthy and match `.env.local`.
- `npm run dev` serves `http://localhost:3000`; `GET /api/health` returns HTTP 200 `degraded` with database/redis `ok`, OpenRouter `missing`, Crawl4AI `error`.
- `npm run workers` starts all seven worker types; `GET http://127.0.0.1:3001/health` reports `ok`.
- Crawl4AI is not running: no container, no locally built image, and port 11235 is closed.
- Hack Club AI base URL `https://ai.hackclub.com/proxy/v1` is reachable: `GET /proxy/v1/models` returned 505 models and `POST /proxy/v1/chat/completions` returns 401 without credentials. Provider base URL and per-role model overrides are configured in `.env.local`.
- Live verification after the key was saved: the app's own `createAIProvider().complete()` path returned valid JSON from `qwen/qwen3-32b` (28 tokens, ~822 ms). All roles were switched to `qwen/qwen3-32b` because `google/gemma-4-31b-it:free` returned HTTP 429 from the upstream shared pool at test time.
- `GET https://ai.hackclub.com/up` reported `status: "down"` while all subsystem flags were true; the model list and chat endpoints remained usable.
- Remaining infrastructure gap: Crawl4AI is not running, so `/api/health` stays `degraded` even with `openrouter: "configured"`.
- End-to-end `npm run verify:research` completed job `6e67842a-2260-4ea7-910b-9f583a8ee5e5` in 88s: 3 sources, 3 documents, 1 evidence, 1 finding and a report. The evidence quote was found verbatim in the stored document (offset 1160/1504). The worker made six `qwen/qwen3-32b` calls, all successful. Coverage was single-domain (Hacker News); the report records that limitation rather than presenting it as representative.
- `model_invocation` has no rows for the job: AI usage is currently observable only in worker logs (pre-existing persistence gap).
- `npx tsc --noEmit` passes; focused provider/router/intent tests pass (60 tests). Pre-existing ESLint findings in the touched files were not introduced by this check.

### 2026-12-05 Crawl4AI container repair (local audit environment)

- Root cause of the failed image build was Docker DNS, not application code. The host `/etc/resolv.conf` points at systemd-resolved's `127.0.0.53` stub; containers inherited that address, which is loopback inside the container, so `getent hosts` failed and every `apt`/Playwright download returned `EAI_AGAIN` (`deb.debian.org`, `cdn.playwright.dev`, `packages.redis.io`).
- `Dockerfile.crawl4ai` no longer runs `playwright install chromium --with-deps`. The `unclecode/crawl4ai:latest` base image already contains Chromium 1255 and the Playwright system dependencies under `/home/appuser/.cache/ms-playwright`; reinstalling them only made the build depend on external DNS. The image now builds in seconds by verifying that directory.
- `docker-compose.yml` no longer sets `PLAYWRIGHT_BROWSERS_PATH=/ms-playwright` (that path does not exist in the base image) and no longer mounts the stale `crawl4ai-cache` volume. It pins `dns: [1.1.1.1, 8.8.8.8]` so containers do not inherit the loopback stub resolver.
- The base image binds to loopback only when `CRAWL4AI_API_TOKEN` is empty. A random local token (64 hex characters, value not recorded) was written to ignored `.env.local`; `CRAWL4AI_URL` remains `http://localhost:11235`.
- `docker compose up -d --build crawl4ai` produced container `relay-crawl4ai-1`, reported healthy on `0.0.0.0:11235`. `GET /health` returned `{"status":"ok","version":"0.9.6"}`.
- Direct authenticated `POST /crawl` for `https://example.com` returned HTTP 200 in about 33s with 953 characters of markdown, proving container DNS, Chromium and the API path work.
- `GET http://127.0.0.1:3000/api/health` then returned HTTP 200 `healthy` with `api`, `database`, `redis`, `openrouter` and `crawl4ai` all `ok`. This supersedes the earlier "Crawl4AI is not running / health degraded" note above.
- Planner hardening: the plan schema now normalizes common provider-name aliases (`GITHUB`, `DEV_TO`, `STACK_OVERFLOW`, `HACKER_NEWS`, job boards, etc.) and unknown categories to the nearest allowed category instead of rejecting the whole plan and consuming a BullMQ attempt. Added a regression test in `src/core/research/orchestration/evidence-contracts.test.ts`.
- `OPENROUTER_FALLBACK_MODELS` is now configurable so fallbacks stay within the models actually offered by the configured provider; the default OpenRouter-only free models were timing out on Hack Club AI.
- Extraction resilience: the model occasionally truncates a quote with an ellipsis or supplies incorrect offsets, which previously failed the whole document and consumed all five BullMQ attempts. The extractor now ignores model-supplied offsets, derives them from the exact supporting text, and drops only the ungrounded item (logging its document ID and excerpt) instead of discarding valid evidence from the same document. The prompt explicitly forbids ellipses and non-contiguous quotes.
- `npx tsc --noEmit` passes; the focused provider/router/intent/planner/extractor tests pass (78 tests), and ESLint is clean on the touched files.
- End-to-end `npm run verify:research -- "What problems do developers report with Docker build performance?"` completed job `4b427221-a869-4117-bc4a-89c91403dcc6` in 40s: 3 sources, 3 documents (2 too short/invalid), 3 evidence, 3 findings and a report. All three stored quotes matched their normalized documents byte-for-byte at the stored offsets. Coverage was a single Hacker News comment/domain; the report's limitations disclose the single-domain coverage, uncalibrated relevance/confidence, non-guaranteed semantic entailment and the two unextracted documents rather than presenting the result as representative.

### 2026-12-05 research verification harness containment repair

- `npm run verify:research:provision` creates/validates the disposable target (`relay_test`, Redis DB 15) and a reserved `@example.test` identity through the normal signup + `verifyEmail` path; credentials go to gitignored `.verify/research-identity.json` (0600). No existing test user was reused or modified. Email delivery is not exercised: the verification token is minted and consumed in-process, which is a deliberate deviation from the app's mail path.
- `npm run verify:research` now validates targets before any module that opens a connection (Prisma/queues are dynamically imported), prints credential-free target fingerprints, refuses unsafe or unauthorized targets with exit 2, and maps results to the documented exit codes (0/1/2/3/4/5/6/7) from persisted `ResearchJob.failureCode` rather than report prose.
- Root cause of the earlier intermittent "research job stalls in PLANNING/DISCOVERING" runs was harness contamination, not the pipeline: the spawned worker was started through `npx`, so `SIGTERM` reached only the npm wrapper and every interrupted run left an orphaned worker connected to Redis DB 15. That orphan consumed the next run's queue job while its code and database view were stale, and `startResearch`'s duplicate check then reused the orphan's non-terminal job, so the harness polled a job no live worker owned.
- Reproduced with `/proc/<pid>/environ` inspection (DB name only, no credentials): two orphan workers still pointed at `relay_test`/DB 15 while a fresh run reported `reused=true status=PLANNING`. Redis `CLIENT LIST`/`XLEN` confirmed the new job went `added → waiting → active → progress` and then produced no further events.
- Repaired: the worker is spawned directly as `node --import tsx workers/start.ts` in its own process group, so `kill(-pid, ...)` reaps the tree; every early-exit path (`emit`, process `exit`) hard-kills the group; a live announcer with a different PID is refused before spawning; the announced PID must equal the spawned worker's; leftover non-terminal jobs are cancelled through `cancelResearch` before submission and listed in the JSON summary as `staleJobsCancelled`; each run now uses a fresh UUID idempotency key unless `RELAY_VERIFY_IDEMPOTENCY_KEY` is supplied.
- Verified fixture run (`RELAY_VERIFY_PROVIDER=local`, no provider spending): exit 0 `PASS`, job `ad1966ed-134e-44ce-8d53-36e24586159f` COMPLETED in 2s, no surviving worker, and the measured quality defects are now explicit in `coverage`: `sourcesSelected 3` vs `sourcesAttempted 1`, `distinctDomains 1`, one document `FAILED`, and `modelCalls 0` (telemetry still unpersisted, addressed by the ModelInvocation step).
- Regressions after the change: `npx tsc --noEmit` clean, `npx vitest run` 251 passed / 2 skipped (26 files), ESLint clean on the touched harness/verification files.

### 2026-12-05 P2-006 step 2 — query provenance and separated budgets

- New pure module `src/core/research/orchestration/provenance.ts` owns the rules that decide what evidence a report may rest on: content-kind detection (adapter metadata first, URL shape second, `unknown` stays unknown), kind-aware length floors, query-anchor derivation/matching, and the versioned crawl ledger with restart-safe remaining allocation. `src/core/research/orchestration/provenance.test.ts` covers them (16 tests) without touching the database.
- Request, document and extraction budgets are separate. Crawling persists `{schema:1, pageBudget, requestBudget, perSourceCeiling, assignments[], requestsStarted, rejected[]}` in `phaseState.RESEARCH_CRAWLING.output`; the allocation is written before any I/O and reused on retry, so a crash cannot re-spend it. Round-robin allocation gives every selected source at least one page before any source gets a second, caps one source at `ceil(P/2)` when several were selected, and rolls unused pages over. Sources excluded by budget are marked `SKIPPED` with the reason instead of being left silently `PENDING`; a lone source keeps the whole budget.
- Query provenance replaces the positional `plan.searchQueries[index % length]` guess. `discoverSources` now accumulates every plan query that surfaced a source plus the strongest one (`bestQuery`) and whether the plan's category actually matched the registry (`category` vs `category-fallback`); `phases/discovery.ts` persists that per minted source ID and `phases/crawling.ts` records it on each stored document as `metadata.provenance` (schema 1: query, intent, anchors, bodyAnchorHits, titleOnlyAnchors, anchorRule, contentKind, sourceSelection, requestIndex). Documents keep `metadata.contentKind`, which the normalizer reuses so a retry classifies identically.
- Relevance rule: a document must contain at least one distinctive query term in its body; a title-only match is recorded in `titleOnlyAnchors` and rejected with reason `query-anchor-missing`. A stopword-only query yields `no-anchors-derivable` and is not treated as a requirement. Other rejections are recorded as `empty-response`, `url-rejected`, `language-mismatch`, `outside-freshness-window`, `allocation-full`.
- Planner aliases were pointing at the wrong registry categories (`GITHUB`, `STACK_OVERFLOW`, `DEV_TO` mapped to `COMMUNITY` while the registry files them as `TECHNICAL`), so `searchSources`' category filter silently returned nothing for exactly the providers the plan named. Aliases now match the registry, and a query whose category filter yields nothing retries category-agnostically with the fallback recorded rather than presenting the result as a category match.
- Extraction now interleaves candidates by source (longest-first inside each source) so one verbose domain cannot consume the model budget before another selected source is read, reports its own `budget/candidates/processed/rejected` diagnostics, and fails a document with the kind-specific floor it missed (`Unusable comment document: 41 words/251 chars against 30 words/200 chars`) instead of the old generic "Document too short or empty". Floors come from `RESEARCH_MIN_WORDS_LONG_FORM` (100), `RESEARCH_MIN_WORDS_SHORT_FORM` (30) and `RESEARCH_MIN_CHARS` (200).
- Measured, same disposable target and same fixture provider as the step-1 baseline (`RELAY_VERIFY_PROVIDER=local`, no provider spending): job `eae72252-1a1f-4e1a-8638-a16b14770525` COMPLETED in 4.2s, exit 0, `issues: []`. Coverage moved from `sourcesSelected 3 / sourcesAttempted 1 / distinctDomains 1` to `3 / 3 / 2`, evidence 2 → 3, `documentsByStatus {COMPLETED: 3}`, and the previously invisible Reddit failure is now explicit: `rejected[0] = {reason: "empty-response", detail: "Public fetch rejected HTTP 404 (redirects are disabled)"}` with `crawlStatus COMPLETED, pagesCrawled 0, crawlError "Collected nothing usable: empty-response"`. Stored document kinds were detected as `issue`/`comment`, and one GitHub document shows the anchor rule working as designed (`titleOnlyAnchors: ["exhaustion"]` with body hits on build/cache/docker).
- Regressions: `npx tsc --noEmit` clean, `npx vitest run` 267 passed / 2 skipped (28 files), `npx eslint` clean on all touched files. The alias correction also updated `evidence-contracts.test.ts`, which previously asserted the broken mapping.
- Not yet done in this step: per-source minimum guarantees when `requiredCategories` conflict with the allocation order, and the report-side source lists that consume this provenance (step 4). Live provider execution remains unauthorized, so these are fixture/real-collection results, not paid-provider verification.

### 2026-12-05 P2-006 step 3 — typed extraction results and failure taxonomy

- `EvidenceExtractor.extractEvidence`/`extractEvidenceBatch` return `ExtractionResult` (`evidence`, `rejected[{index, reasonCode, detail}]`, `itemCount`, `truncated`) instead of a bare array. The provider envelope is validated as a list of unknowns and each item is then checked against the evidence contract, so one malformed or ungrounded quote no longer discards the rest of a document; a malformed envelope is reported as `index: -1, reasonCode: SCHEMA_INVALID` rather than a document failure. The same exact span returned twice is deduplicated as `DUPLICATE`, and items cut off by `maxEvidencePerDoc` are surfaced through `truncated` instead of vanishing.
- Failure codes are now decided where the failure is observed, not inferred afterwards. `src/core/research/failure.ts` holds `ResearchFailureError` with the five `prisma/schema.prisma` codes; `phases/{discovery,crawling,extraction,analysis,synthesis}.ts` throw it with structured diagnostics, and `model-router.ts` codes an exhausted chain as `CONFIGURATION_ERROR` when the last attempt proved the credentials were rejected (401/403/`INVALID_CREDENTIALS`) and `PROVIDER_UNAVAILABLE` otherwise.
- Previously nothing in production ever wrote `ResearchJob.failureCode` (only the harness read it), so exit 3 vs 4 was prose-derived. `handleResearchFailure` now persists the code returned by `classifyResearchFailure`, which walks typed instances and the `cause` chain (max 5) and leaves an unclassifiable error unset so the harness reports "without a persisted failureCode" honestly. `processor.ts` converts `CONFIGURATION_ERROR` into a BullMQ `UnrecoverableError` because that retry would repeat identical provider spend for a known result.
- Verified end-to-end against the disposable target (`relay_test`/Redis DB 15, `RELAY_VERIFY_PROVIDER=local`, no provider spending): job `419b30ff-af74-43aa-97d1-ef7fe1e7cb39` with `RESEARCH_MIN_WORDS_LONG_FORM=99999 RESEARCH_MIN_WORDS_SHORT_FORM=99999` persisted `FAILED` + `failureCode NO_EVIDENCE`, exhausted all five BullMQ attempts and exited 3. Across those attempts the worker logged exactly 3 collection fetches, i.e. the persisted crawl ledger prevented re-crawling on retry. Job `50497cc7-db9e-4bd3-9b80-2a7d63b9e422` against a local HTTP 401 stub (`RELAY_VERIFY_PROVIDER_BASE_URL=http://127.0.0.1:8799`) persisted `CONFIGURATION_ERROR`, went terminal after attempt 1 rather than 5, and exited 4. Both stubs were local loopback processes and were stopped afterwards.
- Regressions: `npx tsc --noEmit` clean; `npx vitest run` 275 passed / 2 skipped (29 files), including the new `src/core/workers/research/failure.test.ts` (4) and the per-code exit table in `src/core/research/verification/integrity.test.ts` (12); `npx eslint` clean on every touched file. No orphan worker remained on the disposable target after the runs (the pre-existing `tsx watch workers/start.ts` dev processes on the main database were left untouched).
- Limits of this step's evidence: the `NO_EVIDENCE` run reached the "no admissible documents" branch (documents were marked `FAILED` by the length floor, so extraction saw `0/0 documents`), not the "documents stored but nothing grounded" branch; `BUDGET_EXHAUSTED` and `VALIDATION_FAILURE` are verified through the classifier and outcome table only, not end-to-end. Observation for step 5: with `fallbackEnabled: false` the router chain contains one model, so outbound attempts equal chain length, and the current `slice(0, maxRetries + 1)` ceiling yields 4 attempts, above the 3 the approved plan requires. Live provider execution remains unauthorized, so no paid call was made to obtain these results.

### 2026-12-05 P2-006 step 4 — claim attribution, single-origin scope and source coverage

- Findings are scoped by the pipeline, not by the model. `createFindingScoper` (in `src/core/research/orchestration/provenance.ts`) derives `attribution` (`FIRST_HAND_REPORT` only when the cited evidence is a quote/paraphrase/opinion from a short-form document; `THIRD_PARTY_ESTIMATE` when it is statistical/citation or the document kind is unknown, so an unclassified page can never upgrade a claim) and `corroboration` (distinct documents/domains) from the evidence rows the finding cites. Both the live synthesizer and `orchestration/orchestrator.ts`'s report-rebuild path use the same function, so a claim is scoped identically whoever reads it.
- Single-origin language is corrected additively: when generalising wording ("developers report", "many ... say") rests on one document/domain, `overstatesCorroboration` marks `scopeWarning: SINGLE_ORIGIN`, appends the fixed sentence `SINGLE_ORIGIN_QUALIFIER`, and the report gains a limitation naming how many findings needed it. Model prose is qualified rather than deleted, and `research_finding` rows now write only their persisted columns (the scoped form lives in the report JSON).
- The `evidence.slice(0, 50)` cap is replaced by `selectSynthesisEvidence`: groups by document, orders groups by strongest relevance then document ID, and takes one item per group per round, so a bounded synthesis still represents every evidence-bearing document it can. `describeSynthesisSelection` turns that into an explicit limitation ("read 50 of 60 items, covering 3 of 3 documents; 10 items were not supplied from ..."), the same selection object is persisted in `phaseState.RESEARCH_SYNTHESIS.output.evidenceSelection`, and the synthesis phase's old "Only 50 of N evidence items were supplied" prose is gone.
- `report.sources` now separates the four things a "source list" used to conflate: `wasSearched`, `wasCollected` (a COMPLETED document exists), `wasEvidenceBearing`, `wasCited` (referenced by a finding, section or disagreement position). `src/routes/research/index.tsx` renders those groups, shows per-finding attribution/corroboration/single-origin badges, and displays each source's stored query provenance (`query`, `contentKind`, and a `category fallback` disclosure) from `document.metadata.provenance`.
- Measured on the disposable target with the fixture provider (`RELAY_VERIFY_PROVIDER=local`, no provider spending): job `8332428e-399c-4469-9263-3e27386462e3` COMPLETED in 6.1s, exit 0, `issues: []`. Persisted report: 1 finding attributed `FIRST_HAND_REPORT` with `corroboration {documents: 2, domains: 2}` and no scope warning; 3 sources — github.com and news.ycombinator.com `searched/collected/bearing/cited`, reddit.com `searched` only (`docs 0, ev 0`) instead of the previous silent appearance in a single "Sources (3)" list; `evidenceSelection {limit 50, supplied 2, omitted [], documentsCovered 2/2}`.
- Regressions: `npx tsc --noEmit` clean; `npx vitest run` 290 passed / 2 skipped (29 files), including 10 new rule/contract tests (`provenance.test.ts` 26, `evidence-contracts.test.ts` 24); `npx eslint` clean on all touched files.
- Limits: the fixture provider returns fixed synthesis prose, so the single-origin qualifier path is proven by unit tests rather than by this run's wording; the plural-origin pattern is deliberately narrow to keep the rewrite safe. Semantic entailment of generated prose is still not verified (unchanged limitation), and live provider execution remains unauthorized.

### 2026-12-05 P2-006 step 5 — per-attempt inference telemetry and the outbound budget

- `ModelInvocation` was altered additively, not recreated: `promptTokens`/`completionTokens`/`totalTokens`/`latencyMs` became nullable (an attempt that dies before a body has no token count), and `researchJobId` (kept separate from the analysis pipeline's `jobId`), `phase`, `logicalCallId`, `attempt`, `usageKnown`, `costUsd`/`costSource`, `errorCode` and `fallbackUsed` were added, with `@@unique([logicalCallId, attempt])` plus a `researchJobId` index. Migration `prisma/migrations/20261205030000_model_invocation_telemetry/migration.sql` was hand-written (no `DROP`, no backfill) and applied only to the disposable target: `npx dotenv -e .env.local -- npx tsx scripts/provision-research-verify.ts` reported `relay_test already exists; no schema was dropped` and `[migrations] applied to relay_test`; `_prisma_migrations` now lists all four migrations and `model_invocation` gained the 9 columns and both indexes. Nothing was applied to the main development database.
- Context propagation is explicit. `src/core/telemetry/invocation.ts` holds `withInferenceScope({ researchJobId, phase })`, which `workers/research/processor.ts` wraps around each of the six phase calls, and `createAttemptContext`, which `ModelRouter` opens once per logical request; the provider thread passes that context on the request rather than guessing it from global state. Concurrency was tested rather than assumed: two simultaneous scopes resolve to their own job IDs.
- The ceiling is one number: `MAX_OUTBOUND_ATTEMPTS_PER_CALL = 3`, spent by `takeOutboundAttempt` across transport retries, OpenRouter key rotation and model fallbacks. `getModelChain` now slices to `min(maxRetries + 1, 3)` and hands each model `floor(remaining / modelsLeft)` attempts, so neither the first model nor a large key pool can turn one logical call into 4+ requests. When the budget runs out the provider raises `ATTEMPT_BUDGET_EXHAUSTED`, the router converts it to `ResearchFailureError("BUDGET_EXHAUSTED")` instead of walking further models, and the persisted `failureCode` drives exit 4 through the step-2 outcome table.
- Exactly one row per outbound attempt is written: failures from inside `fetchWithRetry` (401 `INVALID_CREDENTIALS`, quota 429 `QUOTA_EXCEEDED`, rate 429 `RATE_LIMITED`, retryable 5xx `SERVER_ERROR`, other `API_ERROR`, `TIMEOUT`, `NETWORK_ERROR`) and the outcome from `complete`/`stream`. A 200 without a `usage` block records `usageKnown = false` with null tokens/cost rather than zeros; cost is only `provider_reported` when the provider actually returns it. Rows are skipped only when no job identifier exists at all (non-research helpers), so no anonymous noise is written. Telemetry writes are awaited inside the existing attempt, use a lazy `#/db.ts` import, and swallow-and-warn on failure; `model-router.test.ts` asserts that a rejecting insert leaves the fetch count at 1 and the response intact.
- Measured on the disposable target with the fixture provider (no provider spending): job `fadd3db5-a81b-4148-9a1a-7430f127ea60` COMPLETED in 2.1s, exit 0, `issues: []`, `telemetry {attempts: 3, failed: 0, usageKnown: 3, totalTokens: 450, costReportedUsd: 0, byPhase: {RESEARCH_PLANNING: 1, RESEARCH_EXTRACTION: 1, RESEARCH_SYNTHESIS: 1}}` with 3 distinct `logicalCallId`s, `attempt = 1` each, `fallbackUsed = false` and 0 unattributed rows. Against a contained loopback 429 endpoint (`RELAY_VERIFY_PROVIDER_BASE_URL=http://127.0.0.1:8798`, stopped afterwards), job `44a89f70-c49a-4bd4-977f-aa13aaecdb41` persisted exactly 15 rows = 5 BullMQ job attempts x 3 attempts per logical call, all `errorCode RATE_LIMITED` with `usageKnown = false`, and terminated `FAILED` + `failureCode BUDGET_EXHAUSTED` with exit 4 — the first end-to-end demonstration of that code, previously only unit-verified.
- `scripts/verify-research.ts` now counts `modelInvocation` by `researchJobId` (the old `jobId` filter matched nothing because no row was ever written), prints the `telemetry` block above, and adds the issue "Completed job persisted no model attempt telemetry" so a silently unwired scope fails the run instead of passing with `modelCalls 0`.
- Regressions: `npx tsc --noEmit` clean; `npx vitest run` 304 passed / 2 skipped (30 files), including the new `src/core/telemetry/invocation.test.ts` (10) and 5 new ceiling/telemetry cases in `model-router.test.ts`. One pre-existing expectation changed on purpose: "exhausts invalid keys once, not once per fallback model" asserted 4 outbound fetches and now asserts 3; with a 4-key pool the fourth key is never probed, so the run is reported as `BUDGET_EXHAUSTED` rather than as proven bad credentials. `npx eslint` clean on all touched files.
- Limits: cost is only what the provider reports — Relay still computes no price estimate, so `costUsd` is null and `costSource = not_reported` for every fixture row, and a paid run must be checked for whether OpenRouter returns `usage.cost` at all. The ceiling is per logical call; queue-level retries multiply it (15 requests above), and only `RELAY_VERIFY_MAX_MODEL_CALLS` bounds a whole run. Rows are written outside the job transaction, so a cancelled job may show an attempt that its rolled-back phase never checkpointed; the count is a spend record, not a progress record. Live provider execution remains unauthorized.
