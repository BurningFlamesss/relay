/**
 * Query provenance, content-type detection and bounded allocation for document research.
 *
 * Kept free of database and network dependencies so the rules that decide which
 * evidence a report may rest on are unit-testable in isolation.
 */
import { z } from "zod"
import { QUERY_STOPWORDS } from "#/core/research/source-search.ts"

export type ContentKind = "comment" | "answer" | "question" | "issue" | "thread" | "article" | "publication" | "unknown"

export const CONTENT_KINDS: ContentKind[] = ["comment", "answer", "question", "issue", "thread", "article", "publication", "unknown"]
/** Short-form contributions are real reported experience; they must not inherit article-length rules. */
export const SHORT_FORM_KINDS: ContentKind[] = ["comment", "answer", "question", "issue"]

export interface KindThreshold {
    minWords: number
    minChars: number
}

export interface RelevanceThresholds {
    short: KindThreshold
    long: KindThreshold
}

export const DEFAULT_THRESHOLDS: RelevanceThresholds = {
    short: { minWords: 30, minChars: 200 },
    long: { minWords: 100, minChars: 200 },
}

export const PROVENANCE_SCHEMA_VERSION = 1

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/**
 * Classify a collected item by what it is, not by where it came from. Explicit adapter
 * metadata wins; URL shape is the fallback. Unknown stays unknown rather than guessing.
 */
export function detectContentKind(input: {
    url?: string
    domain?: string
    metadata?: Record<string, unknown> | null
    title?: string | null
}): ContentKind {
    const declared = String(input.metadata?.contentKind ?? "").toLowerCase()
    if ((CONTENT_KINDS as string[]).includes(declared)) return declared as ContentKind

    const kind = String(input.metadata?.kind ?? "").toLowerCase()
    if (kind === "t1" || kind === "comment") return "comment"
    if (kind === "t3" || kind === "link" || kind === "post") return "thread"
    const type = String(input.metadata?.type ?? "").toLowerCase()
    if (type === "comment" || type === "issue_comment") return "comment"
    if (type === "issue" || type === "pullrequest") return "issue"
    if (type === "story" || type === "question") return "question"
    if (type === "answer") return "answer"
    if (type === "article" || type === "blog_post") return "article"

    let path = String(input.url ?? "").toLowerCase()
    let host = (input.domain ?? "").toLowerCase()
    try {
        const parsed = new URL(String(input.url ?? ""))
        path = parsed.pathname.toLowerCase()
        if (!host) host = parsed.hostname.toLowerCase()
    } catch {
        // Relative or malformed URLs are still classified by their path shape.
    }

    if (/\/issues\/\d+/.test(path) || /\/pull\/\d+/.test(path)) return "issue"
    if (host.includes("stackoverflow.com") || host.includes("stackexchange.com")) {
        if (/\/a\/\d+/.test(path)) return "answer"
        if (/\/questions\/\d+/.test(path)) return "question"
    }
    if (/\/comments?\//.test(path) || /\/-\/[a-z0-9]+\/?$/.test(path)) return "comment"
    if (/\/discussions?\/\d+/.test(path)) return "thread"
    if (host.includes("news.ycombinator.com")) return /^\/item$/.test(path) ? "comment" : "thread"
    if (/\/questions\/\d+/.test(path)) return "question"
    if (/arxiv\.org|doi\.org|semanticscholar\.org|openalex\.org|crossref/.test(host + path)) return "publication"
    if (/\/(blog|articles?|posts?)\//.test(path) || host.includes("medium.com") || host.includes("dev.to")) return "article"
    return "unknown"
}

export function thresholdsFor(kind: ContentKind, configured: RelevanceThresholds = DEFAULT_THRESHOLDS): KindThreshold {
    return (SHORT_FORM_KINDS as string[]).includes(kind) ? configured.short : configured.long
}

/** Distinctive topic terms of the query that must actually appear in collected text. */
export function queryAnchors(query: string, limit = 8): string[] {
    const tokens = query
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(token => token.length >= 4 && !QUERY_STOPWORDS.has(token))
    return [...new Set(tokens)].sort().slice(0, limit)
}

export interface AnchorMatch {
    anchors: string[]
    bodyHits: Record<string, number>
    distinctBodyAnchors: number
    titleOnlyAnchors: string[]
    /** A title match never qualifies on its own: the topic must appear in the body. */
    matched: boolean
    rule: "anchor-required" | "no-anchors-derivable"
}

export function matchAnchors(body: string, title: string | null | undefined, anchors: string[]): AnchorMatch {
    const haystack = body.toLowerCase()
    const titleText = String(title ?? "").toLowerCase()
    const bodyHits: Record<string, number> = {}
    const titleOnlyAnchors: string[] = []
    for (const anchor of anchors) {
        const pattern = new RegExp(`(^|[^a-z0-9])${escapeRegExp(anchor)}([^a-z0-9]|$)`, "g")
        const count = haystack.match(pattern)?.length ?? 0
        if (count > 0) bodyHits[anchor] = count
        else if (titleText.includes(anchor)) titleOnlyAnchors.push(anchor)
    }
    const distinctBodyAnchors = Object.keys(bodyHits).length
    return {
        anchors,
        bodyHits,
        distinctBodyAnchors,
        titleOnlyAnchors,
        matched: anchors.length === 0 || distinctBodyAnchors >= 1,
        rule: anchors.length === 0 ? "no-anchors-derivable" : "anchor-required",
    }
}

export interface SourceAssignment {
    sourceId: string
    domain: string
    query: string
    queryIntent: string
    /** Search queries whose source selection scored this source, for report provenance. */
    discoveryQueries: string[]
    /** Whether the plan's source category actually matched the registry entry. */
    selection: "category" | "category-fallback"
    maxDocuments: number
}

const assignmentSchema = z.object({
    sourceId: z.string().min(1),
    domain: z.string().min(1),
    query: z.string(),
    queryIntent: z.string(),
    discoveryQueries: z.array(z.string()).default([]),
    selection: z.enum(["category", "category-fallback"]).default("category"),
    maxDocuments: z.number().int().nonnegative(),
})

export const crawlLedgerSchema = z.object({
    schema: z.literal(PROVENANCE_SCHEMA_VERSION),
    pageBudget: z.number().int().nonnegative(),
    requestBudget: z.number().int().nonnegative(),
    perSourceCeiling: z.number().int().nonnegative(),
    assignments: z.array(assignmentSchema).min(1),
})
export type CrawlLedger = z.infer<typeof crawlLedgerSchema>

export interface AllocationInput {
    id: string
    domain: string
    query: string
    queryIntent: string
    discoveryQueries?: string[]
    selection?: "category" | "category-fallback"
}

/**
 * Give every selected source at least one page before any source gets a second, cap a
 * source at ceil(P/2) so one domain cannot monopolise a multi-source pass, and let an
 * unused allocation roll over to the others. When P < S the remainder is reported as
 * budget-limited instead of being silently dropped.
 */
export function allocateSourceBudget(sources: AllocationInput[], pageBudget: number): { ledger: CrawlLedger; budgetLimited: string[] } {
    const total = sources.length
    const pages = Math.max(0, Math.floor(pageBudget))
    const ceiling = total > 1 ? Math.ceil(pages / 2) : pages
    const allocation = new Map<string, number>(sources.map(source => [source.id, 0]))
    let pool = pages
    for (let round = 0; pool > 0; round += 1) {
        let progressed = false
        for (const source of sources) {
            if (pool === 0) break
            if ((allocation.get(source.id) ?? 0) >= ceiling) continue
            allocation.set(source.id, (allocation.get(source.id) ?? 0) + 1)
            pool -= 1
            progressed = true
        }
        // Every source is already at the ceiling, so the remainder rolls over to none.
        if (!progressed) break
    }
    const ledger: CrawlLedger = {
        schema: PROVENANCE_SCHEMA_VERSION,
        pageBudget: pages,
        requestBudget: total,
        perSourceCeiling: ceiling,
        assignments: sources.map(source => ({
            sourceId: source.id,
            domain: source.domain,
            query: source.query,
            queryIntent: source.queryIntent,
            discoveryQueries: source.discoveryQueries ?? [],
            selection: source.selection ?? "category",
            maxDocuments: allocation.get(source.id) ?? 0,
        })),
    }
    return { ledger, budgetLimited: ledger.assignments.filter(a => a.maxDocuments === 0).map(a => a.sourceId) }
}

export function readCrawlLedger(value: unknown): CrawlLedger | null {
    if (!value) return null
    const parsed = crawlLedgerSchema.safeParse(value)
    return parsed.success ? parsed.data : null
}

export function ledgerFor(ledger: CrawlLedger, sourceId: string): SourceAssignment | undefined {
    return ledger.assignments.find(assignment => assignment.sourceId === sourceId)
}

/** Documents already stored for a source, so a retry cannot re-spend its allocation. */
export function remainingAllocation(ledger: CrawlLedger, sourceId: string, storedForSource: number, storedTotal: number): number {
    const assignment = ledgerFor(ledger, sourceId)
    if (!assignment) return 0
    const pageRoom = ledger.pageBudget - storedTotal
    if (pageRoom <= 0) return 0
    return Math.max(0, Math.min(assignment.maxDocuments - storedForSource, pageRoom))
}

export const documentProvenanceSchema = z.object({
    schema: z.literal(PROVENANCE_SCHEMA_VERSION),
    sourceId: z.string(),
    domain: z.string(),
    query: z.string(),
    queryIntent: z.string(),
    contentKind: z.enum(CONTENT_KINDS as [ContentKind, ...ContentKind[]]),
    anchors: z.array(z.string()),
    bodyAnchorHits: z.record(z.string(), z.number().int().nonnegative()),
    titleOnlyAnchors: z.array(z.string()),
    anchorRule: z.enum(["anchor-required", "no-anchors-derivable"]),
    sourceSelection: z.enum(["category", "category-fallback"]).default("category"),
    requestIndex: z.number().int().nonnegative(),
})
export type DocumentProvenance = z.infer<typeof documentProvenanceSchema>

export function buildDocumentProvenance(input: {
    sourceId: string
    domain: string
    query: string
    queryIntent: string
    contentKind: ContentKind
    match: AnchorMatch
    requestIndex: number
    selection?: "category" | "category-fallback"
}): DocumentProvenance {
    return {
        schema: PROVENANCE_SCHEMA_VERSION,
        sourceId: input.sourceId,
        domain: input.domain,
        query: input.query,
        queryIntent: input.queryIntent,
        contentKind: input.contentKind,
        anchors: input.match.anchors,
        bodyAnchorHits: input.match.bodyHits,
        titleOnlyAnchors: input.match.titleOnlyAnchors,
        anchorRule: input.match.rule,
        sourceSelection: input.selection ?? "category",
        requestIndex: input.requestIndex,
    }
}

/**
 * Who a statement ultimately rests on. Derived from the evidence actually
 * referenced, never from the model's self-assessment: a quote from an article is
 * a third party's statement, while a quote from a comment/issue is the person's
 * own report. `unknown` content kind is treated as third-party so an unclassified
 * document cannot silently upgrade a claim to first-hand.
 */
export type EvidenceAttribution = "FIRST_HAND_REPORT" | "THIRD_PARTY_ESTIMATE" | "MIXED"

const FIRST_HAND_TYPES = ["DIRECT_QUOTE", "PARAPHRASE", "OPINION"]

export function attributeEvidence(items: Array<{ evidenceType: string; contentKind?: ContentKind }>): EvidenceAttribution {
    if (!items.length) return "THIRD_PARTY_ESTIMATE"
    const firstHand = items.filter(item => FIRST_HAND_TYPES.includes(item.evidenceType) && item.contentKind !== undefined && SHORT_FORM_KINDS.includes(item.contentKind)).length
    const thirdParty = items.length - firstHand
    if (firstHand && thirdParty) return "MIXED"
    return thirdParty ? "THIRD_PARTY_ESTIMATE" : "FIRST_HAND_REPORT"
}

export interface Corroboration {
    documents: number
    domains: number
}

export function corroborate(rows: Array<{ documentId: string; domain: string }>): Corroboration {
    return { documents: new Set(rows.map(row => row.documentId)).size, domains: new Set(rows.map(row => row.domain)).size }
}

// Generalising language that a single document cannot carry. Detection stays
// deliberately narrow: rewriting model prose is only safe when the claim plainly
// states a pattern that the referenced evidence cannot show.
const PLURAL_ORIGIN = /\b(?:developers?|users?|people|respondents?|customers?|companies|teams?|practitioners?|coworkers?|co-workers?|colleagues?|peers?|others)\b[^.]{0,48}\b(?:report|say|say they|complain|struggle|ask|mention|prefer|avoid|recommend)\b|\b(?:many|most|several|multiple|numerous|widespread|commonly|generally|consistently|across sources)\b/i

/** True when a finding generalises beyond what its referenced documents show. */
export function overstatesCorroboration(text: string, corroboration: Corroboration): boolean {
    return corroboration.documents < 2 && corroboration.domains < 2 && PLURAL_ORIGIN.test(text)
}

export const SINGLE_ORIGIN_QUALIFIER = "This rests on one source, so it is a single report rather than a pattern across sources."

export interface ScopeEvidenceRow { id: string; documentId: string; evidenceType: string }
export interface ScopeDocumentRow { id: string; url: string; domain: string; title?: string | null; metadata?: Record<string, unknown> | null }
export interface FindingScope {
    attribution: EvidenceAttribution
    corroboration: Corroboration
    scopeWarning?: "SINGLE_ORIGIN"
    explanation: string
}

/**
 * The single rule for what a finding may claim. Both the synthesizer and the report
 * rebuild path use it, so a claim is never scoped differently depending on who read it.
 */
export function createFindingScoper(evidence: ScopeEvidenceRow[], documents: ScopeDocumentRow[]) {
    const evidenceById = new Map(evidence.map(row => [row.id, row]))
    const docsById = new Map(documents.map(row => [row.id, row]))
    return function scopeFinding(finding: { claim: string; explanation: string; evidenceIds: string[] }): FindingScope {
        const rows = finding.evidenceIds.flatMap(id => { const ev = evidenceById.get(id); return ev ? [ev] : [] })
        const corroboration = corroborate(rows.map(ev => ({ documentId: ev.documentId, domain: docsById.get(ev.documentId)?.domain ?? "" })))
        const attribution = attributeEvidence(rows.map(ev => {
            const doc = docsById.get(ev.documentId)
            return { evidenceType: ev.evidenceType, contentKind: doc ? detectContentKind({ url: doc.url, domain: doc.domain, title: doc.title, metadata: doc.metadata }) : undefined }
        }))
        const overstated = overstatesCorroboration(`${finding.claim} ${finding.explanation}`, corroboration)
        return {
            attribution,
            corroboration,
            scopeWarning: overstated ? "SINGLE_ORIGIN" : undefined,
            explanation: overstated ? `${finding.explanation} ${SINGLE_ORIGIN_QUALIFIER}` : finding.explanation,
        }
    }
}

export interface SynthesisSelection {
    limit: number
    /** Evidence IDs handed to synthesis, ordered by document then ID. */
    supplied: string[]
    omitted: string[]
    documentsTotal: number
    documentsCovered: number
    omittedDomains: string[]
}

/**
 * A flat `slice(0, 50)` lets the first documents in ID order consume the whole
 * budget, so a corpus can be dropped without anything saying which part. Round-robin
 * one item per evidence-bearing document (strongest document first) instead, then fill
 * the remaining slots, so the cap always leaves every collected voice represented.
 */
export function selectSynthesisEvidence(rows: Array<{ id: string; documentId: string; relevance: number; domain?: string }>, limit = 50): SynthesisSelection {
    const byDocument = new Map<string, Array<{ id: string; relevance: number; domain?: string }>>()
    for (const row of rows) {
        const bucket = byDocument.get(row.documentId)
        if (bucket) bucket.push(row)
        else byDocument.set(row.documentId, [row])
    }
    const groups = [...byDocument.entries()]
        .map(([documentId, items]) => ({
            documentId,
            items: items.sort((a, b) => b.relevance - a.relevance || (a.id < b.id ? -1 : 1)),
            strength: Math.max(...items.map(item => item.relevance)),
        }))
        .sort((a, b) => b.strength - a.strength || (a.documentId < b.documentId ? -1 : 1))

    const supplied: string[] = []
    const cursors = groups.map(() => 0)
    while (supplied.length < limit) {
        let advanced = false
        for (const [index, group] of groups.entries()) {
            if (cursors[index] >= group.items.length) continue
            supplied.push(group.items[cursors[index]].id)
            cursors[index] += 1
            advanced = true
            if (supplied.length === limit) break
        }
        if (!advanced) break
    }
    const chosen = new Set(supplied)
    const omitted = rows.filter(row => !chosen.has(row.id))
    const covered = new Set(rows.filter(row => chosen.has(row.id)).map(row => row.documentId))
    return {
        limit,
        supplied: supplied.sort((a, b) => (a < b ? -1 : 1)),
        omitted: omitted.map(row => row.id).sort(),
        documentsTotal: groups.length,
        documentsCovered: covered.size,
        omittedDomains: [...new Set(omitted.flatMap(row => row.domain ? [row.domain] : []))].sort(),
    }
}

export function describeSynthesisSelection(selection: SynthesisSelection, total: number): string {
    const coverage = `${selection.documentsCovered} of ${selection.documentsTotal} evidence-bearing documents`
    if (!selection.omitted.length) return `Final synthesis read ${selection.supplied.length} of ${total} persisted evidence items, covering ${coverage}.`
    const domains = selection.omittedDomains.length ? ` from ${selection.omittedDomains.join(", ")}` : ""
    return `Final synthesis read ${selection.supplied.length} of ${total} persisted evidence items, covering ${coverage}; ${selection.omitted.length} item${selection.omitted.length === 1 ? " was" : "s were"} not supplied${domains}.`
}
