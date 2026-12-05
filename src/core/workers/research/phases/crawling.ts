import { prisma } from "#/db.ts"
import { serverEnv } from "#/env/server.ts"
import { createCrawlerService } from "#/core/crawler/service.ts"
import { publicTargetUrl, domainMatches } from "#/core/crawler/public-url.ts"
import { resolveSourceCrawlTarget } from "#/core/research/source-search.ts"
import { ResearchConstraintsSchema, ResearchPlanSchema } from "#/core/research/orchestration/planner.ts"
import {
    allocateSourceBudget,
    buildDocumentProvenance,
    detectContentKind,
    ledgerFor,
    matchAnchors,
    queryAnchors,
    readCrawlLedger,
    remainingAllocation,
} from "#/core/research/orchestration/provenance.ts"
import { createHash } from "node:crypto"
import { z } from "zod"
import { readPhaseState, ResearchStoppedError, saveResearchPhase, toJson, updateResearchPhase, withActiveResearchJob } from "../phase-tracker.ts"
import type { ResearchPhaseContext } from "../phase-tracker.ts"
import { ResearchFailureError } from "#/core/research/failure.ts"
import type { CrawlLedger } from "#/core/research/orchestration/provenance.ts"

/** Persisted crawl state: the allocation ledger plus the outbound-request counter and rejection log. */
const crawlStateSchema = z.object({
    requestsStarted: z.number().int().nonnegative().default(0),
    rejected: z.array(z.object({ url: z.string(), sourceId: z.string(), reason: z.string(), detail: z.string().default("") })).default([]),
}).partial()

const discoveryOutputSchema = z.object({
    assignments: z.array(z.object({
        sourceId: z.string(), bestQuery: z.string().default(""), queries: z.array(z.string()).default([]),
        selection: z.enum(["category", "category-fallback"]).default("category"),
    })).default([]),
}).partial()

const SKIPPED = {
    completed: "Already collected for this source",
    allocation: (max: number, pages: number) => `Page budget exhausted: allocation ${max} of ${pages} pages`,
    request: "Collection request budget exhausted before this source",
    stored: "Stored documents already cover this source allocation",
} as const

export async function runResearchCrawling(context: ResearchPhaseContext): Promise<void> {
    const { jobId, userId } = context
    await context.assertActive()
    if (context.isDone("RESEARCH_CRAWLING")) return
    await context.progress("RESEARCH_CRAWLING", "Collecting a bounded pass of sources...")
    await updateResearchPhase(jobId, "RESEARCH_CRAWLING", "RUNNING", undefined, userId)
    const job = await prisma.researchJob.findUniqueOrThrow({ where: { id: jobId } })
    const constraints = ResearchConstraintsSchema.parse(job.constraints ?? {})
    const plan = ResearchPlanSchema.parse(job.plan)
    const state = readPhaseState(job.phaseState)
    const selected = await prisma.researchSource.findMany({ where: { jobId, enabled: true }, orderBy: [{ priority: "desc" }, { id: "asc" }], take: job.maxSources })
    if (!selected.length) throw new ResearchFailureError("NO_EVIDENCE", "No sources to crawl")
    const eligible = selected.filter(source =>
        !constraints.excludedDomains?.some(domain => domainMatches(source.domain, domain)) &&
        (!constraints.requiredCategories?.length || constraints.requiredCategories.includes(source.category)))
    if (!eligible.length) throw new ResearchFailureError("CONFIGURATION_ERROR", "Every selected source is excluded by the research constraints", { selected: selected.length })

    const intents = new Map(plan.searchQueries.map(query => [query.query, query.intent]))
    const assigned = new Map(discoveryOutputSchema.parse(state.RESEARCH_DISCOVERY?.output ?? {}).assignments?.map(row => [row.sourceId, row]))
    const inputs = eligible.map(source => {
        const row = assigned.get(source.id)
        // Positional query reuse would attribute a document to a query that never
        // surfaced it; fall back to the first query only when discovery saved none.
        const query = row?.bestQuery || plan.searchQueries[0]?.query || job.question
        return { id: source.id, domain: source.domain, query, queryIntent: intents.get(query) ?? "exploratory", discoveryQueries: row?.queries ?? [], selection: row?.selection ?? "category" }
    })

    const saved = crawlStateSchema.parse(state.RESEARCH_CRAWLING?.output ?? {})
    // Persist the allocation before any I/O so a retry reuses this ledger instead of
    // re-drawing one that could favour a different source order.
    const existingLedger = readCrawlLedger(state.RESEARCH_CRAWLING?.output)
    const reusable = (row: CrawlLedger | null) => row !== null && row.pageBudget === job.maxPages && row.assignments.length === inputs.length
    const ledger: CrawlLedger = existingLedger && reusable(existingLedger) ? existingLedger : allocateSourceBudget(inputs, job.maxPages).ledger
    if (!reusable(existingLedger)) {
        await withActiveResearchJob(jobId, userId, tx => saveResearchPhase(tx, jobId, "RESEARCH_CRAWLING", "RUNNING", {
            output: { ...ledger, requestsStarted: saved.requestsStarted ?? 0, rejected: saved.rejected ?? [] },
        }))
    }
    const crawler = createCrawlerService()
    const rejected: { url: string; sourceId: string; reason: string; detail: string }[] = saved.rejected ?? []
    let requestsStarted = saved.requestsStarted ?? 0
    const storedRows = await prisma.researchDocument.findMany({ where: { jobId }, select: { sourceId: true } })
    const storedBySource = new Map<string, number>()
    for (const row of storedRows) storedBySource.set(row.sourceId ?? "", (storedBySource.get(row.sourceId ?? "") ?? 0) + 1)
    const sourcesWithDocuments = new Set(storedBySource.keys())
    let count = storedRows.length

    for (const source of eligible) {
        await context.assertActive()
        const assignment = ledgerFor(ledger, source.id)
        if (!assignment) {
            await withActiveResearchJob(jobId, userId, tx => tx.researchSource.update({ where: { id: source.id }, data: { crawlStatus: "SKIPPED", crawlError: SKIPPED.request } }))
            continue
        }
        if (source.crawlStatus === "COMPLETED") continue
        const remaining = remainingAllocation(ledger, source.id, storedBySource.get(source.id) ?? 0, count)
        if (remaining <= 0) {
            const reason = assignment.maxDocuments === 0
                ? SKIPPED.allocation(0, ledger.pageBudget)
                : (storedBySource.get(source.id) ?? 0) >= assignment.maxDocuments ? SKIPPED.stored : SKIPPED.allocation(assignment.maxDocuments, ledger.pageBudget)
            await withActiveResearchJob(jobId, userId, tx => tx.researchSource.update({ where: { id: source.id }, data: { crawlStatus: "SKIPPED", crawlError: reason } }))
            continue
        }

        const query = [assignment.query, constraints.region, constraints.language].filter(Boolean).join(" ")
        const anchors = queryAnchors(query)
        const target = resolveSourceCrawlTarget(source, query)
        try {
            publicTargetUrl(target.url, constraints.excludedDomains)
            // Reserve before I/O so a crash or retry cannot re-spend the request budget.
            const room = await withActiveResearchJob(jobId, userId, async tx => {
                const stored = await tx.researchJob.findUniqueOrThrow({ where: { id: jobId }, select: { phaseState: true } })
                const reserved = crawlStateSchema.parse(readPhaseState(stored.phaseState).RESEARCH_CRAWLING?.output ?? {})
                if ((reserved.requestsStarted ?? 0) >= ledger.requestBudget) return 0
                requestsStarted = (reserved.requestsStarted ?? 0) + 1
                await saveResearchPhase(tx, jobId, "RESEARCH_CRAWLING", "RUNNING", { output: { ...ledger, requestsStarted, rejected } })
                return remaining
            })
            if (!room) {
                await withActiveResearchJob(jobId, userId, tx => tx.researchSource.update({ where: { id: source.id }, data: { crawlStatus: "SKIPPED", crawlError: SKIPPED.request } }))
                break
            }
            const results = await crawler.crawlSourceByType(target.url, target.sourceType, {
                assertActive: context.assertActive,
                maxPages: room, timeoutMs: serverEnv.RESEARCH_CRAWL_TIMEOUT_MS,
                extractLinks: false, extractMedia: false, blockedDomains: constraints.excludedDomains, apiParams: target.apiParams,
            })
            await context.assertActive()
            let acceptedCount = 0
            await withActiveResearchJob(jobId, userId, async tx => {
                for (const result of results) {
                    const content = result.markdown ?? result.text ?? ""
                    if (!result.success || !content.trim()) {
                        rejected.push({ url: result.url, sourceId: source.id, reason: "empty-response", detail: result.error ?? "no content" })
                        continue
                    }
                    try {
                        publicTargetUrl(result.url, constraints.excludedDomains)
                    } catch (error) {
                        rejected.push({ url: result.url, sourceId: source.id, reason: "url-rejected", detail: error instanceof Error ? error.message : "failed public-url validation" })
                        continue
                    }
                    if (constraints.language && result.language?.toLowerCase() !== constraints.language.toLowerCase()) {
                        rejected.push({ url: result.url, sourceId: source.id, reason: "language-mismatch", detail: `${result.language ?? "unknown"} != ${constraints.language}` })
                        continue
                    }
                    if (constraints.freshnessDays) {
                        const date = result.publishedAt ? Date.parse(result.publishedAt) : NaN
                        if (!Number.isFinite(date) || date < Date.now() - constraints.freshnessDays * 86400000) {
                            rejected.push({ url: result.url, sourceId: source.id, reason: "outside-freshness-window", detail: result.publishedAt ?? "date unknown" })
                            continue
                        }
                    }
                    const match = matchAnchors(content, result.title, anchors)
                    if (!match.matched) {
                        // Topic only in the title is not evidence about the topic.
                        rejected.push({ url: result.url, sourceId: source.id, reason: "query-anchor-missing", detail: match.titleOnlyAnchors.length ? `title-only: ${match.titleOnlyAnchors.join(",")}` : `anchors: ${anchors.join(",")}` })
                        continue
                    }
                    if (acceptedCount >= room) {
                        rejected.push({ url: result.url, sourceId: source.id, reason: "allocation-full", detail: `above ${room} page allocation` })
                        continue
                    }
                    // URL identity is stable across attempts even if a provider's content changes.
                    const identity = createHash("sha256").update(JSON.stringify([jobId, result.url])).digest("hex")
                    const publishedAt = result.publishedAt && Number.isFinite(Date.parse(result.publishedAt)) ? new Date(result.publishedAt) : null
                    const domain = new URL(result.url).hostname
                    const contentKind = detectContentKind({ url: result.url, domain, metadata: result.metadata, title: result.title })
                    const provenance = buildDocumentProvenance({
                        sourceId: source.id, domain, query: assignment.query, queryIntent: assignment.queryIntent,
                        contentKind, match, requestIndex: requestsStarted, selection: assignment.selection,
                    })
                    await tx.researchDocument.upsert({
                        where: { contentHash: identity }, update: {},
                        create: {
                            id: `doc-${identity}`, jobId, sourceId: source.id, url: result.url, title: result.title,
                            description: result.description, author: result.author, publishedAt,
                            domain, content, markdown: result.markdown,
                            headings: result.headings?.map(h => `${"#".repeat(Math.min(6, Math.max(1, h.level)))} ${h.text}`) ?? [],
                            language: result.language, wordCount: content.split(/\s+/).filter(Boolean).length, contentHash: identity,
                            metadata: toJson({ ...result.metadata, contentKind, provenance, originalContent: content }), status: "PENDING",
                        },
                    })
                    acceptedCount++
                }
                await tx.researchSource.update({
                    where: { id: source.id },
                    data: { crawlStatus: "COMPLETED", crawlError: acceptedCount ? null : `Collected nothing usable: ${[...new Set(rejected.filter(row => row.sourceId === source.id).map(row => row.reason))].join(",") || "no results"}`, crawledAt: new Date(), pagesCrawled: acceptedCount },
                })
            })
            count = await prisma.researchDocument.count({ where: { jobId } })
            storedBySource.set(source.id, await prisma.researchDocument.count({ where: { jobId, sourceId: source.id } }))
            if (acceptedCount) sourcesWithDocuments.add(source.id)
        } catch (error) {
            if (error instanceof ResearchStoppedError) throw error
            await withActiveResearchJob(jobId, userId, tx => tx.researchSource.update({
                where: { id: source.id }, data: { crawlStatus: "FAILED", crawlError: error instanceof Error ? error.message : "Crawl failed", crawledAt: new Date() },
            }))
        }
    }

    // A source left PENDING must not look merely untried: say which budget excluded it.
    const untouched = await prisma.researchSource.findMany({ where: { jobId, crawlStatus: "PENDING" }, select: { id: true, enabled: true } })
    const requestExhausted = requestsStarted >= ledger.requestBudget
    for (const row of untouched) {
        const reason = !row.enabled
            ? "Source disabled by the research constraints"
            : requestExhausted ? SKIPPED.request : SKIPPED.allocation(ledgerFor(ledger, row.id)?.maxDocuments ?? 0, ledger.pageBudget)
        await withActiveResearchJob(jobId, userId, tx => tx.researchSource.update({ where: { id: row.id }, data: { crawlStatus: "SKIPPED", crawlError: reason } }))
    }

    if (!count) {
        const reasons = [...new Set(rejected.map(row => row.reason))]
        const diagnostics = { requestsStarted, requestBudget: ledger.requestBudget, pageBudget: ledger.pageBudget, rejectedReasons: reasons, rejected: rejected.length }
        // Nothing was attempted because every allocation was zero: that is a budget
        // outcome, not a statement that the sources hold no evidence.
        if (!requestsStarted) throw new ResearchFailureError("BUDGET_EXHAUSTED", "Collection produced no usable documents: every source allocation was zero", diagnostics)
        throw new ResearchFailureError("NO_EVIDENCE", `Collection produced no usable documents${reasons.length ? ` (${reasons.join(", ")})` : ""}`, diagnostics)
    }
    await withActiveResearchJob(jobId, userId, async tx => {
        await tx.researchJob.update({ where: { id: jobId }, data: { iterationsDone: 1 } })
        await saveResearchPhase(tx, jobId, "RESEARCH_CRAWLING", "COMPLETED", {
            output: { ...ledger, requestsStarted, rejected },
            summary: `${count} documents collected in one pass from ${sourcesWithDocuments.size}/${eligible.length} sources (${rejected.length} rejected, ${requestsStarted}/${ledger.requestBudget} collection requests)`,
        })
    })
    await context.phaseDone("RESEARCH_CRAWLING", `${count} documents collected in one pass`)
}
