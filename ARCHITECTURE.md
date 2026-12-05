# Relay architecture

Verified recovery inventory, 2026-12-05. Requirements: PRD.md. Work status: TASKS.md. Commands and runtime evidence: docs/RECOVERY_AUDIT.md. This describes current behavior, not a completed thirteen-phase product.

## Stack and processes

React 19, TanStack Start/Router/Query, TypeScript, Vite 8/Nitro and Tailwind/shadcn provide the web application. Better Auth stores sessions/accounts in PostgreSQL via Prisma 7's PostgreSQL adapter. BullMQ/ioredis provides queues. OpenRouter supplies AI completions; Crawl4AI and direct API/RSS requests supply source material. Nodemailer supports verification/reset mail. Voice and optional PostHog are peripheral integrations, not verified by research tests.

The lockfile determines resolved versions. Web and workers run separately. `workers/start.ts` loads `.env.local`; Vite loads local environment for the web process. The worker registry defaults to `all` and explicitly starts seven consumers; it has no import-time startup. Readiness checks PostgreSQL, Redis and running workers. SIGTERM/SIGINT drain workers, queues/events, Redis connections and Prisma, with a 30-second shutdown deadline. Worker health binds loopback port 3001 when configured; container orchestration must account for that binding.

Compose defines PostgreSQL, Redis, Crawl4AI, web and worker. Redis uses `noeviction`. Prisma generation precedes image builds; migrations remain an explicit operation. A pgvector image does not implement vector similarity search.

```mermaid
flowchart LR
  UI[React research page] --> SF[Authenticated server functions]
  UI --> HTTP[Authenticated HTTP APIs]
  SF --> Service[Owner-scoped research service]
  HTTP --> Service
  Service --> DB[(PostgreSQL)]
  Service --> Queue[(BullMQ / Redis)]
  Queue --> Worker[Document research worker]
  Worker --> Sources[Public API / RSS / Crawl4AI]
  Worker --> Model[OpenRouter]
  Worker --> DB
  Worker --> Pub[Ephemeral Redis progress]
  Pub --> SSE[Authenticated SSE]
  DB --> SSE
  SSE --> UI
  DB --> Service
  Legacy[Legacy analysis queues] --> Reject[Explicit unavailable failure]
```

## Repository map

| Path                                              | Responsibility                                                                 |
| ------------------------------------------------- | ------------------------------------------------------------------------------ |
| src/routes                                        | Pages and file-based HTTP APIs                                                 |
| src/server/functions                              | Client-callable server functions                                               |
| src/server/research.ts                            | Shared admission, estimates, owned reads and cancellation                      |
| src/server/research-http.ts / research-stream.ts  | JSON errors and reconciled SSE                                                 |
| src/schema / src/middleware / src/lib/auth.ts     | Validation and Better Auth session boundaries                                  |
| src/core/workers/research                         | Actual queued document-research execution                                      |
| src/core/research                                 | Planner, source selection, normalizer, extractor, model router and synthesizer |
| src/core/workers/orchestrator                     | Preserved original opportunity phase modules; consumer is quarantined          |
| src/core/workers/ai, scraper, preprocess, scoring | Original child-worker implementations                                          |
| src/core/ai / crawler                             | Provider and source transport/parsing                                          |
| src/core/queues.ts / redis.ts / connection.ts     | Typed queues, connection pools, buffers and pub/sub                            |
| src/server/billing                                | Wallets, transactions, pricing and coupon redemption                           |
| src/hooks / src/components                        | Browser progress, voice and UI                                                 |
| prisma / src/generated/prisma                     | Schema, migrations and generated client; never hand-edit generated files       |
| tests/research.integration.test.ts                | Real PostgreSQL/BullMQ with controlled provider fixtures                       |

## Current document-research path

### Admission and persistence

Creation is POST, session-derived and strictly validated. Input bounds: question 10–5000 characters, at most 5 iterations, 50 sources and 200 pages; constraint categories have an explicit enum. Confirmation requires `confirmedWork: true`. An optional UUID idempotency key is scoped to its owner. The work estimate discloses that provider spending caps and research credit settlement are absent; it is not a monetary quote.

A PostgreSQL transaction takes an owner-scoped advisory lock, checks idempotency/active duplicates and creates a ResearchJob before enqueueing its UUID. Identical active jobs are reused only for that account and matching limits/constraints. A different account can independently research the same question. Known enqueue failure compensates to FAILED with a 503 response. **There is no transactional outbox:** process death between DB commit and enqueue can strand a QUEUED row.

ResearchJob records constraints, phaseState and optional requestKey. Global unique questionHash was removed. ResearchSource and ResearchDocument belong to the job; document hashes are job-scoped, preventing content reassignment between owners. Evidence references a document and job. Citation references evidence. ResearchFinding evidence IDs and report JSON require application validation because they are not relational foreign keys.

### Worker phases

The actual `research-orchestrator` worker runs one bounded pass:

1. **Planning:** validate structured planner output, retain the persisted question/depth/constraints and checkpoint the plan.
2. **Discovery:** select existing registry sources with query/category provenance and persist source records.
3. **Crawling:** enforce source/page limits, preserve source text/URL/available dates, deduplicate within the job and record failures/limitations.
4. **Extraction:** structured evidence must quote an exact substring of its stored source. Validate bounded offsets, use stable document-scoped IDs and persist evidence with document extraction state atomically.
5. **Analysis:** deterministic evidence coverage, not an additional speculative model call or proof of market validation.
6. **Synthesis:** validate findings, sections, subsections and disagreement references against the supplied job evidence. Derive source counts from actual stored documents. Commit findings, citations, report, checkpoint and COMPLETED together.

`maxIterations` is a ceiling; adaptive follow-up is not implemented. UI and reports disclose this. Document findings are **not** semantic problem clusters or validated opportunities. Valid quotations/reference IDs do not establish that all generated prose logically follows from its evidence; semantic review remains necessary.

### Retry and cancellation

Phase outputs are PostgreSQL JSON checkpoints, not process memory. Only COMPLETED checkpoints resume; SKIPPED does not mean successful work. Related writes acquire the active job row through a guarded transaction; cancellation and completion serialize on that row. Retryable attempt errors remain active; exhausted/unrecoverable failures attempt to persist FAILED. A database outage during that terminal write is only logged and can leave an active row indefinitely; terminal reconciliation remains P0-009.

Active document phases pass an in-process activity guard into provider/crawler calls. It is checked before each outbound attempt, key rotation and model fallback, and at intervals of at most one second while backing off. Guard errors escape unchanged rather than becoming network retries. Backoff is finite, nonnegative and capped at ten seconds; the final attempt never sleeps. Cancellation prevents later phase persistence/completion but does not abort an already in-flight bounded remote request.

The alternative direct orchestrator in `src/core/research/orchestration/orchestrator.ts` is not the BullMQ consumer or HTTP submission route. It must not be mistaken for a separately verified execution path.

## Original opportunity-discovery path: preserved, unavailable

Original models implement AnalysisJob → Signal → SignalCluster → IdeaCandidate → Idea, plus JobPhase, ScrapeJob, TopicCache, actions and moderation metadata. Phase modules express query generation, scraping, preprocessing, clustering, bounded iteration, qualification/competition, market indicators, scoring and delivery.

Two unsafe entry paths were identified: `analyze` fabricated reports, while `analysis-orchestrator` could complete through an unverified global cache and incomplete phases/accounting. Admission now refuses the simulated path before charging. Both consumers fail explicitly rather than generate purported research. Existing records remain intact; historical simulated Redis reports are returned as unverified/unavailable, not completed research. The original consumer's owner-scoped failure update cannot overwrite an existing terminal state. Reserved legacy credits require reconciliation; no refund is promised or fabricated.

Repairing deterministic preprocessing, job-scoped signal persistence, score propagation and child queue contracts does **not** restore this whole pipeline. Remaining restore blockers include cluster quote/count integrity, AI synthesis placeholder fallback, unsupported qualification/market tasks, and deleting a buffered Redis signal batch before its database commit. Keep these modules preserved until evidence and accounting gates are restored and tested.

## Queue and Redis contracts

Queues: analysis-orchestrator, analysis-scraper, analysis-preprocess, analysis-ai, analysis-scoring, analysis-dead-letter, analyze and research-orchestrator. BASE uses three attempts; CRITICAL uses five, with queue-specific overrides. IDs use delimiter-safe hashes/UUIDs instead of invalid custom colon forms. Child waits use their correct QueueEvents and typed payload/results.

Blocking worker and QueueEvents connections use unlimited request retries as required by BullMQ. Utility/pub/sub connections have bounded retries/timeouts; initial offline queuing permits cold connections. Dedicated subscribers disconnect when their stream closes. TLS verification remains enabled. Redis publication is ephemeral and may fail independently; PostgreSQL must be authoritative.

## Source and AI boundaries

Research routing tries role-specific model chains and configured overrides. Model-specific 403/404 can fall back. A 401 retires only the rejected key; remaining configured keys are tried boundedly, and an unavailable key pool stops model fallback rather than multiplying unauthorized calls. Quota retirement remains per key. HTTP/body/stream deadlines remain active during reads, SSE chunks are buffered correctly, and structured responses are validated. Retry-After seconds/dates are validated and capped at ten seconds. Token usage is not an integrated financial ledger or job spending ceiling.

Existing source integrations remain present. Direct contracts include HN, Stack Exchange, GitHub, Reddit RSS, DEV/Atom, Crossref and OpenAlex; other sources use registry/search/Crawl4AI behavior. Source existence is not proof of live access or API/terms compliance. Google Play coverage must not be inferred from Apple App Store support.

Direct API/RSS networking validates public HTTP(S) URLs and all DNS answers, pins the selected address, rejects redirects and compression, preserves TLS verification, and bounds DNS/request time and response bytes. Private/special networks, embedded credentials and disallowed ports are rejected. This protection does **not** contain Crawl4AI browser redirects, JavaScript requests or subresources: isolate that service's network egress before enabling untrusted live crawling. Source errors/empty results are explicit, not successful collection. Unknown dates/authority/freshness remain unknown.

## Frontend, authorization and SSE

The research page uses authenticated production functions, controlled depth selection, a work-confirmation prompt, owned history, cancellation, report retry and citation-to-evidence navigation. History items are keyboard-operable buttons. Progress renders once; queued snapshots do not claim planning or add operations. One-pass and financial limitations are visible before admission.

HTTP boundaries return JSON 401/400/404/409/503 rather than auth redirects. Test-named helpers share the same service/auth rules. SSE authorizes before allocating Redis, subscribes before its first snapshot, then reconciles PostgreSQL every three seconds. Terminal pub/sub notifications trigger a fresh database read. Multiple observers and reconnects converge without replay. Cancellation/abort/error removes timers/listeners/subscribers.

The active job pointer is only a localStorage hint and must pass an owned database lookup. Progress uses sessionStorage for display history, not terminal authority. The browser always reconnects for saved state; transient disconnection does not mark a job failed. Auth tokens are not logged; verification/reset expiry uses seconds. Actual mail delivery remains unverified.

## Database and accounting

Baseline SQL plus additive recovery SQL can initialize a new empty database with migrate deploy. Previously unmanaged databases require backup, schema comparison and deliberate baseline resolution, as described in README; never replay baseline CREATE statements blindly. Recovery applied migrations only to identified disposable local databases, preserving existing services/data.

Wallets track balance, reserved, lifetimeEarned and lifetimeSpent; transactions record references and resulting balances. Coupon redemption is serializable with bounded conflict retries, atomic wallet/usage/count/transaction writes and postcommit cache invalidation. Database concurrency tests validate coupon limits, **not** complete research accounting. Research admission has no approved integrated credit reservation/settlement, and semantic 5-credit reuse is not implemented.

## Original deterministic scoring

These preserved formulas are heuristics, not calibrated market evidence. Let σk(x) = 1/(1+exp(-k*x)); norm(x,m) clamps x/m to [0,1]. Final dimensions are clamped and output rounded to three decimals.

- Problem = .30 σ.05(frequency) + .35 norm(intensity,100) + .20 recency + .15 σ.2(demand count). Missing cluster gives 0; recency averages exp(-max(ageDays,0)/180), missing date .3, no signals 0.
- Competition opportunity = .40 min(gaps/10,1) + .35 min(mean competitor weakness count/5,1) + .25 min(dead competitor count/3,1).
- Market = .35 σ.000008(community members) + .30 σ.02(job postings) + .35 funding. Funding sums exp(-max(ageDays,0)/365) × clamped(amount/10,000,000), capped at 1; absent funding .3, missing date skipped, falsy amount .5.
- Timing = .55 trend + .45 min(why-now text length/200,1). Trend: rising 1, stable .5, declining .1, unknown .3.
- Composite = .40 problem + .25 competition opportunity + .20 market + .15 timing. Iteration threshold remains .65, uncalibrated. The chart's competition **difficulty** is 1 − opportunity, with quadrant splits at .5.

Sigmoid(0)=.5 and fallback priors confer nonzero values without positive evidence. Text length is not timing validation. Do not present these defaults as measured demand, market size or confidence.

## Remaining architectural work

PRD specifies a thirteen-phase problem-first engine; that remains intended design. Outbox/reconciliation, provider-spend budgets, semantic preflight, adaptive iteration, calibrated cluster quality, full opportunity accounting, moderation and a unified primary product journey are proposals or incomplete requirements, not existing components. Console correlation and health checks are not a complete tracing/metrics system. Full lint/format gates and live provider verification remain outstanding; see TASKS.md and the audit.
