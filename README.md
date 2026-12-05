# Relay

Relay is a semi-autonomous research analyst and Problem Discovery Engine: find genuine human problems, validate their evidence, then propose solution hypotheses. It must not invent research to justify generic startup ideas.

## Recovery status

This is an existing application undergoing reliability recovery, not a production-ready implementation of every original requirement.

- **Document research:** ResearchJob → source discovery → documents → grounded evidence → findings → persisted ResearchReport. A separate BullMQ worker runs one bounded pass. Real local PostgreSQL/Redis with controlled source/model fixtures, authenticated HTTP/SSE, and browser report/citation/cancellation checks passed; these are not live-source results.
- **Original opportunity discovery:** AnalysisJob → signals → problem clusters → scored Idea. Models and phase modules remain preserved, but clustering, accounting and several integrations are incomplete. Both legacy analysis consumers now reject work explicitly; simulated historical reports are not presented as verified research.
- Live provider availability, scraping permissions, email delivery and monetary cost controls require separate verification. Fixture tests are not authentic external research.

Read [PRD.md](PRD.md) for intended product requirements, [ARCHITECTURE.md](ARCHITECTURE.md) for actual architecture, [TASKS.md](TASKS.md) for prioritized gaps, [AGENTS.md](AGENTS.md) before coding, and [docs/RECOVERY_AUDIT.md](docs/RECOVERY_AUDIT.md) for measured baseline and recovery results. Older scraping/progress documents are historical notes, not a guarantee of current live support.

## Stack

TypeScript, React 19, TanStack Start/Router/Query, Vite/Nitro, Tailwind/shadcn, Better Auth, Prisma 7/PostgreSQL, BullMQ/Redis, OpenRouter, Crawl4AI and direct API/RSS adapters. The web process does not automatically run workers.

## Local development

Prerequisites: Node 22.12+, npm, Docker and Docker Compose. The Desktop environment advertised Node 24.22.1, but the actual recovery shell/runtime resolved Node 26.13.0 with npm 11.20.0; those are the measured verification versions. Use the committed lockfile, not unbounded package updates.

```sh
npm ci
cp .env.example .env.local
openssl rand -base64 32
```

Put the generated secret in BETTER_AUTH_SECRET privately. Configure DATABASE_URL, REDIS_CONNECTION_STRING, BETTER_AUTH_URL and VITE_APP_URL. Set WORKER_TYPE=all for a single-process local worker. Provider/mail credentials are optional for compilation and controlled tests, but required for the corresponding live workflows. Never commit `.env.local`.

The default Compose database and Redis ports are 5432/6379. Check for other applications first; use a separate Compose project and port override rather than changing or resetting their databases. The recovery audit used project `relay-audit` and loopback ports 55432/56379.

### New, empty development database only

```sh
npm run docker:infra
npm run db:generate
npm run db:deploy
```

`docker:infra` starts PostgreSQL and Redis and waits for health. `db:deploy` applies committed SQL migrations; it does not reset the database. Existing databases need the baseline procedure below instead.

```sh
# Terminal 1
npm run dev

# Terminal 2
npm run workers
```

The web app listens on port 3000. Set WORKER_HEALTH_PORT=3001 for local worker health. `npm run dev:all` starts both processes. `npm run dev:local` combines new-database infrastructure, generation, migration deployment and startup; do not use it blindly against an existing unmanaged database.

### Live providers

Set OPENROUTER_API_KEY (or configured key list) and verify currently available model IDs; old free model names are not guaranteed to exist. Per-role overrides use OPENROUTER_MODEL_PLANNER, EXTRACTOR, RESEARCHER, SYNTHESIZER and FALLBACK. Calls can consume provider credits. Document-research product credit pricing and atomic settlement are not yet an approved, complete feature.

For WEB sources requiring Crawl4AI:

```sh
docker compose --env-file .env.local up -d --build crawl4ai
```

CRAWL4AI_URL must point at that service. Direct API/RSS adapters do not prove all WEB sources work without it. The Compose service now starts contained: published on `127.0.0.1` only (`CRAWL4AI_BIND_IP`), on its own `crawler-network` rather than alongside PostgreSQL/Redis, with all capabilities dropped, a confined seccomp profile, `no-new-privileges`, a read-only rootfs with tmpfs scratch mounts, a process ceiling, and the image's own egress guard (`CRAWL4AI_ALLOW_INTERNAL_URLS=false`) that stops browser redirects and subresources from reaching private addresses. That is the posture of the locally deployed container, measured live: a real public page renders through it, while a link-local metadata address, container-loopback Redis and a private-network PostgreSQL each return an HTTP 400 SSRF rejection. `npm run verify:crawl` re-checks that posture in a throwaway Compose project without touching a running crawler, and `npm run docker:crawl:rollback` restores the previous privileges if a page stops rendering. Enabling the Chromium renderer sandbox (`CRAWL4AI_CHROMIUM_SANDBOX=true`) requires the rollback override unless the host allows unprivileged user namespaces. Health reports missing providers explicitly; an HTTP listener alone is not readiness.

Email verification is required by Better Auth. Configure the existing mail sender credentials (`USER`, `APP_PASSWORD`) before expecting verification or reset email delivery. Do not turn off verification merely to make a local login appear successful. Controlled tests can provision verified test identities directly in their isolated database; that is not live email verification.

## Existing database: preserve data

The starting repository had **no SQL migration history**. Recovery adds a baseline plus additive repair migrations. Do not run the baseline's CREATE statements against an already populated schema.

1. Back up and identify the database and its existing Prisma migration state.
2. Compare its schema with the baseline SQL and intended changes. Resolve drift deliberately; do not use `migrate reset`, force-reset or schema push on valuable data.
3. Only when the database demonstrably already contains the baseline schema, mark `20261205000000_baseline` applied using `prisma migrate resolve --applied ...` against that explicitly selected database.
4. Review subsequent migration SQL, then use `npm run db:deploy`.

The recovery migration removes a unique question-hash index (allowing independent research), adds nullable research constraints/checkpoint/idempotency fields, and adds existing source enum names. It does not delete user rows. Generated Prisma files should only be updated with `npm run db:generate`.

## Verification

```sh
npm test
npm run typecheck
npm run lint
npm run build
npm run check
```

`npm test` is for controlled unit/contract tests; the PostgreSQL coupon suite is skipped unless explicitly configured. Document integration tests require `RELAY_TEST_DATABASE_URL` (local database name beginning `relay_test`) and `RELAY_TEST_REDIS_URL` (local Redis DB 15). `npm run test:integration` runs seven core lifecycle cases; all ten run — including the three authenticated HTTP/SSE ones — when `RELAY_TEST_APP_URL` points at an isolated app bound to that same disposable database/Redis and `RELAY_TEST_USER_ID`/`RELAY_TEST_PASSWORD` supply the provisioned synthetic identity (`npm run verify:research:provision`). That app must run **without** its own research worker: the suite drives the queue and pauses its worker to prove a queued job stays QUEUED, so any second consumer on DB 15 makes lifecycle tests fail by stealing their jobs.

TypeScript and the production build pass. Full lint/format checks still fail; see the audit for counts and files. No passing unit/build result should be described as a working end-to-end opportunity product.

The diagnostic commands `npm run diagnose` and `npm run verify:research` can contact live services or enqueue work. Read the scripts and configure an isolated environment before running them; they are not substitutes for a test suite and can spend provider credits.

## Containers and shutdown

Compose defines web and worker separately; Prisma generation precedes the web build. Run migrations explicitly before starting application containers. Redis uses `noeviction` because queue state must not be evicted as cache data. Production operations, publishing and deployment are outside this recovery task.

Stop local web/worker processes with Ctrl+C. To stop only your own Compose project's services, run `docker compose --env-file .env.local -p <your-project> -f docker-compose.yml down` with the same file/override arguments used to start it. Do not add `-v`: retained volumes may contain valuable data.

Every Compose command in this repository needs `--env-file .env.local`: `docker-compose.yml` carries no database password of its own and builds the container credentials from `POSTGRES_USER`, `POSTGRES_PASSWORD` and `POSTGRES_DB`. Without that flag Compose stops with `required variable POSTGRES_PASSWORD is missing a value` rather than starting a database with no password.

## Evidence and limitations

Keep original URLs, supporting text and ownership throughout the pipeline. Reject nonexistent evidence references and fabricated quotations. Missing or failed sources are limitations, not proof of no demand. The intended vector reuse, 5-credit offer, semantic clustering, willingness-to-pay analysis, competitive/market validation, transparent score matrix and approve/hold/discard/moderation journey are specified in PRD.md; consult TASKS.md for their actual implementation status.
