# Relay Product Requirements

## Status and scope

Recovery specification, 2026-12-05. Requirements below come from the supplied recovery brief and original README, not from an assumption that they already work. See ARCHITECTURE.md for implemented behavior, TASKS.md for gaps, and docs/RECOVERY_AUDIT.md for measured results.

Relay is a semi-autonomous research analyst and Problem Discovery Engine. Its order of reasoning is **real problem → explanation → validation → possible solution**. It must not invent a startup idea and manufacture evidence afterward.

The repository contains two distinct products-in-progress: an AnalysisJob/Signal/SignalCluster/Idea problem-discovery flow, and a ResearchJob/ResearchDocument/Evidence/ResearchReport question-research flow. The latter does not by itself satisfy the former's opportunity-discovery requirements. Preserve both until a product decision and migration plan establish otherwise.

## Users and needs

- Developers need recurring, attributable pain points and feasible MVP hypotheses.
- Founders need evidence of demand, alternatives, distribution, risk and explicit versus inferred willingness to pay.
- Researchers need original material, source dates, reproducible transformations and honest limitations.
- Opportunity explorers need saved research, transparent costs, comparison and approve/hold/discard decisions.

Primary journeys: investigate a new topic; inspect evidence behind a report; reuse recent research after consent; resume a running job after refresh; recover from provider failure; refine an opportunity with constraints; approve, hold or discard an opportunity.

## Confirmed functional requirements

| ID     | Requirement and acceptance criterion                                                                                                                                                                                                                                                                                 |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-001 | Require authentication and ownership for research creation, status, cancellation, streaming, evidence and reports. Another account cannot discover or change private research by ID.                                                                                                                                 |
| FR-002 | Validate topic, depth/tier, bounded sources/pages/iterations and constraints at every public boundary. Malformed requests return a predictable error, not a worker exception.                                                                                                                                        |
| FR-003 | Preflight checks exact and semantic similarity inside a configurable freshness window. An eligible reusable result is offered at 5 credits; never reuse private content without an explicit sharing policy.                                                                                                          |
| FR-004 | Show a server-derived estimated cost and require confirmation before expensive research. Reserve credits atomically; concurrent requests cannot overspend.                                                                                                                                                           |
| FR-005 | Persist a research record before asynchronous execution, dispatch a stable BullMQ job ID, and distinguish accepted/queued from completed. Dispatch failure must be visible and recoverable.                                                                                                                          |
| FR-006 | Generate diverse queries labeled complaint, workaround, demand, competitor, failure or feature request. Retain the originating query and intent with collected material.                                                                                                                                             |
| FR-007 | Collect sources concurrently within documented limits; preserve existing integrations. Supported source families include Reddit, HN, Capterra, Trustpilot, GitHub/issues, Stack Overflow, developer publications, LinkedIn, Product Hunt and app-store reviews. An adapter's existence is not proof of live support. |
| FR-008 | Retain original content/quote, canonical URL, source identity, publication date when available, author classification, intensity, discovery query and collection metadata. Every reported quote must be traceable to stored material.                                                                                |
| FR-009 | Normalize and filter signals; deduplicate identical URLs/content within the appropriate research scope, without merging independent people reporting the same problem. Missing dates remain unknown.                                                                                                                 |
| FR-010 | Form semantic problem clusters with problem statement, frequency, intensity, personas, failed alternatives/workarounds, evidence and demand indicators. Cluster membership must reference actual signal IDs.                                                                                                         |
| FR-011 | Seek at least three clusters above a configurable quality threshold through bounded iteration. Stop on budget, credits, time, iterations or unavailable sources, and disclose insufficiency instead of manufacturing clusters.                                                                                       |
| FR-012 | Qualify demand, willingness to pay, channels and timing; label explicit evidence separately from inference.                                                                                                                                                                                                          |
| FR-013 | Investigate competitors, complaints, feature gaps, prices and failures with citations. Competitor failure is neither automatically positive nor negative. Run qualification and competitive work concurrently when independent.                                                                                      |
| FR-014 | Market indicators must distinguish measured data, cited third-party estimates and model approximations. Unknown statistics remain unknown; no fabricated community/search/funding numbers.                                                                                                                           |
| FR-015 | Produce separate, deterministic problem, competition difficulty, market and timing scores. Document evidence inputs, normalizations, weights, missing-data handling and limitations; expose a problem-strength/competition-difficulty view.                                                                          |
| FR-016 | Synthesize an opportunity with problem, persona, solution hypothesis, MVP assessment, differentiation, channels, risks and confidence. A solution is explicitly a hypothesis, not a validated business.                                                                                                              |
| FR-017 | Persist the final report before COMPLETED; include evidence, raw signals and original URLs, competitors, score breakdown, graphs where supported, and limitations. No completed research with an absent report.                                                                                                      |
| FR-018 | Offer approve, hold, discard-with-feedback and constrained rerun from iteration onward. Discarded content requires moderation before reuse.                                                                                                                                                                          |
| FR-019 | Expose persistent lifecycle state through authenticated retrieval independently of SSE. Refresh, reconnect and multiple observers must converge on the same completed/failed/cancelled state.                                                                                                                        |
| FR-020 | Cancellation must prevent later completion and stop new expensive phases. Retries must not duplicate charges, evidence or reports.                                                                                                                                                                                   |
| FR-021 | Validate structured AI output, evidence references and source text. Reject fabricated IDs/quotes and disclose unsupported claims; valid JSON alone is insufficient.                                                                                                                                                  |
| FR-022 | Missing credentials, empty collections, timeouts, rate limits and malformed responses produce visible failure/limitations, not fabricated successful research.                                                                                                                                                       |

## Complete intended pipeline

| Phase                  | Inputs → outputs                                       | Required gate                                   |
| ---------------------- | ------------------------------------------------------ | ----------------------------------------------- |
| 0 Preflight            | Topic/history/wallet → reuse offer, estimate, consent  | Ownership, affordability and confirmation       |
| 1 Query architecture   | Topic/constraints → diverse labeled queries            | Valid intent and bounded query count            |
| 2 Signal collection    | Queries → attributed raw signals                       | Source result/error accounting                  |
| 3 Preprocessing        | Raw signals → deduplicated classified evidence         | Preserve independent recurrence                 |
| 4 Cluster synthesis    | Evidence → semantic problem clusters                   | Existing signal membership and minimum evidence |
| 5 Iteration gate       | Cluster quality/budget → stop or targeted recollection | Finite limits, honest insufficiency             |
| 6 Opportunity analysis | Clusters → demand/channel/timing evidence              | Explicit versus inferred claims                 |
| 7 Competitive analysis | Clusters → cited alternatives and failures             | Parallel with phase 6 where possible            |
| 8 Market sizing        | Collected indicators → qualified estimates             | No invented statistics                          |
| 9 Scoring              | Evidence-derived inputs → four explained scores        | Deterministic normalization/weights             |
| 10 Final synthesis     | Evidence and scores → opportunity hypothesis           | Traceability and uncertainty                    |
| 11 Assembly            | Persisted outputs → inspectable report                 | Report exists before terminal success           |
| 12 User action         | Opportunity → approve/hold/discard/rerun               | Ownership and moderation                        |

## Lifecycle, costs and failure behavior

Intended analysis lifecycle: QUEUED → RUNNING ↔ ITERATING → COMPLETED, FAILED or CANCELLED; refund is an accounting outcome and must not hide the failure reason. Document research currently has QUEUED → PLANNING → DISCOVERING → CRAWLING → EXTRACTING → ANALYZING → SYNTHESIZING → COMPLETED, with FAILED/CANCELLED exits.

Admission, queue acceptance and final completion are different events. A connection loss is not a research failure. A retryable attempt failure is not final failure. Persist terminal state before emitting its notification. Record errors without credentials, provider headers or private payloads.

Pricing must be server-authoritative. Define reservations, final settlement and unused-credit refunds consistently; never charge a cache hit or a rerun implicitly. Provider token/cost accounting is distinct from product credit accounting. Current gaps are tracked, not silently replaced by a newly invented pricing policy.

## Non-functional requirements

| ID      | Requirement                                                                                                                                                         |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NFR-001 | Reliability: every accepted request has a persistent, observable state and a documented recovery path; queue loss cannot masquerade as success.                     |
| NFR-002 | Integrity: transactions protect related writes; stable IDs and idempotency protect retries; ownership applies throughout the data graph.                            |
| NFR-003 | Security: protect sessions and secrets; validate external URLs against SSRF, preserve TLS verification, bound input and reject unauthorized access.                 |
| NFR-004 | Resource limits: bound queue concurrency, provider calls, crawl pages, elapsed time and iteration count. Numeric SLOs require measured workloads before commitment. |
| NFR-005 | Observability: correlate logs by research/queue/phase/source; expose truthful health/readiness and terminal errors.                                                 |
| NFR-006 | Reproducibility: retain evidence provenance, scoring inputs and model invocation metadata; tests separate fixtures from live integrations.                          |
| NFR-007 | Maintainability: retain the stack and migration history; document limitations and verify changes with relevant tests.                                               |
| NFR-008 | Usability: actionable errors, reconnectable progress and accessible report inspection; no dependency on uninterrupted SSE.                                          |

## Inferred requirements (not settled product decisions)

- I-001: a user's repeated identical active request should return its existing job rather than charge twice; completed reuse depends on freshness and consent.
- I-002: exhausted evidence should return either a clearly qualified partial report or an explicit insufficient-evidence failure; never a confident unsupported opportunity.
- I-003: a database-backed dispatch reconciliation mechanism is preferable to relying on one database write followed by one Redis write.

## Acceptance and release gate

A controlled end-to-end run must authenticate, submit and validate a topic, persist it, dispatch and execute real queue workers, store fixture-derived signals/documents, retain evidence links, form the applicable clusters/findings, persist a report, reach the correct terminal state and retrieve that report through the frontend boundary. Include duplicate submission, cross-user access, no evidence, malformed AI output, retry, cancellation, reconnect and credit concurrency cases. Unit tests and a production bundle alone do not meet this gate. A document-research run is not evidence that opportunity clustering works.

## Recovery implementation boundary (2026-12-05)

Controlled PostgreSQL/BullMQ and authenticated HTTP/SSE tests validate the document-research lifecycle — all ten integration tests now execute, the authenticated HTTP/SSE group included — covering evidence/report persistence, ownership, retries and cancellation. Browser verification covers report/evidence inspection and refresh/cancellation, and now also the disclosures a reader relies on to judge support: per-finding attribution and corroboration counts, the single-origin qualifier, the searched/collected/evidence-bearing/cited source split, the stored query that found each source, and typed failure outcomes that a completed job cannot imitate. Product intent is unchanged: a completed job is not proof of research quality, and the claimed improvement in relevance, evidence breadth and claim accuracy has so far only been demonstrated against controlled fixtures — the live-model comparison that would establish it remains unauthorized, not failed. This is one research pass with a work estimate and explicit consent, not a monetary quote, spend ceiling, adaptive iteration or the full problem-discovery engine. Both unsafe legacy analysis consumers reject work explicitly; source integrations and historical data are preserved. The contained Crawl4AI deployment and the inference-telemetry migration are now applied to the local stack and re-measured, not merely declared: the deployed container renders live public pages while refusing private and link-local targets, and `ModelInvocation` records one bounded attempt row per logical call. FR-003/004/010–018 therefore remain incomplete in whole or part. See TASKS.md rather than treating this specification as an implementation checklist already completed.

## Out of scope for recovery

Architecture replacement, new provider subscriptions, production deployment, destructive database repair, automatic commercial actions, guaranteed business success, fabricated market research, unrestricted crawling and implementing every speculative feature in one pass.

## Open product questions

1. Which UI and data model should be the primary long-term journey: opportunity discovery, document research or both?
2. What are the approved credit prices, quote expiry, refund rules and provider-spend caps for document research?
3. Can previous research be reused across accounts? What consent, redaction and licensing apply?
4. What minimum independent sources and evidence per cluster define publishable quality? Is the existing 0.65 threshold calibrated?
5. Should insufficient evidence fail the job or produce a visibly partial report?
6. What are the source API/terms-of-service permissions, retention policy, moderation ownership and operational SLOs?
