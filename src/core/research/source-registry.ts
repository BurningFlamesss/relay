import { prisma } from "#/db.ts"
import type { ResearchSource, SourceCategory, SourceDiscoveryResult, SourceSelection, ResearchConstraints } from "./types.ts"
import type { ResearchSource as StoredSource } from "#/generated/prisma/client.ts"
import { domainMatches } from "#/core/crawler/public-url.ts"
import { z } from "zod"
import { createHash } from "node:crypto"

const SOURCE_CACHE_TTL = 1000 * 60 * 60 * 24
let sourceCache: ResearchSource[] | null = null
let cacheTimestamp = 0

// Hardcoded global sources as fallback
const GLOBAL_SOURCES: ResearchSource[] = [
    {
        id: "src-github",
        name: "GitHub",
        domain: "github.com",
        url: "https://github.com",
        category: "TECHNICAL",
        priority: 10,
        sourceType: "WEB",
        enabled: true,
        crawlPolicy: { maxDepth: 2, maxPages: 100 },
        relevanceScore: undefined,
        authorityScore: undefined,
        freshnessScore: undefined,
    },
    {
        id: "src-reddit",
        name: "Reddit",
        domain: "reddit.com",
        url: "https://reddit.com",
        category: "COMMUNITY",
        priority: 9,
        sourceType: "WEB",
        enabled: true,
        crawlPolicy: { maxDepth: 2, maxPages: 100 },
        relevanceScore: undefined,
        authorityScore: undefined,
        freshnessScore: undefined,
    },
    {
        id: "src-stackoverflow",
        name: "Stack Overflow",
        domain: "stackoverflow.com",
        url: "https://stackoverflow.com",
        category: "TECHNICAL",
        priority: 9,
        sourceType: "WEB",
        enabled: true,
        crawlPolicy: { maxDepth: 2, maxPages: 100 },
        relevanceScore: undefined,
        authorityScore: undefined,
        freshnessScore: undefined,
    },
    {
        id: "src-hackernews",
        name: "Hacker News",
        domain: "news.ycombinator.com",
        url: "https://news.ycombinator.com",
        category: "COMMUNITY",
        priority: 8,
        sourceType: "WEB",
        enabled: true,
        crawlPolicy: { maxDepth: 1, maxPages: 50 },
        relevanceScore: undefined,
        authorityScore: undefined,
        freshnessScore: undefined,
    },
    {
        id: "src-devto",
        name: "DEV Community",
        domain: "dev.to",
        url: "https://dev.to",
        category: "TECHNICAL",
        priority: 7,
        sourceType: "WEB",
        enabled: true,
        crawlPolicy: { maxDepth: 2, maxPages: 100 },
        relevanceScore: undefined,
        authorityScore: undefined,
        freshnessScore: undefined,
    },
    {
        id: "src-medium",
        name: "Medium",
        domain: "medium.com",
        url: "https://medium.com",
        category: "COMMUNITY",
        priority: 6,
        sourceType: "WEB",
        enabled: true,
        crawlPolicy: { maxDepth: 2, maxPages: 100 },
        relevanceScore: undefined,
        authorityScore: undefined,
        freshnessScore: undefined,
    },

    // Lightweight frontends (no anti-bot)
    {
        id: "src-old-reddit",
        name: "Old Reddit",
        domain: "old.reddit.com",
        url: "https://old.reddit.com",
        category: "COMMUNITY",
        priority: 9,
        sourceType: "WEB",
        enabled: true,
        crawlPolicy: { maxDepth: 2, maxPages: 50 },
        relevanceScore: undefined,
        authorityScore: undefined,
        freshnessScore: undefined,
    },
    {
        id: "src-teddit",
        name: "Teddit (Reddit Frontend)",
        domain: "teddit.net",
        url: "https://teddit.net",
        category: "COMMUNITY",
        priority: 9,
        sourceType: "WEB",
        enabled: true,
        crawlPolicy: { maxDepth: 2, maxPages: 50 },
        relevanceScore: undefined,
        authorityScore: undefined,
        freshnessScore: undefined,
    },
    {
        id: "src-hackernews-rss",
        name: "Hacker News RSS",
        domain: "news.ycombinator.com",
        url: "https://news.ycombinator.com/rss",
        category: "TECHNICAL",
        priority: 10,
        sourceType: "RSS",
        enabled: true,
        crawlPolicy: { maxDepth: 1, maxPages: 30 },
        relevanceScore: undefined,
        authorityScore: undefined,
        freshnessScore: undefined,
    },
    {
        id: "src-lobsters",
        name: "Lobste.rs",
        domain: "lobste.rs",
        url: "https://lobste.rs/rss",
        category: "TECHNICAL",
        priority: 8,
        sourceType: "RSS",
        enabled: true,
        crawlPolicy: { maxDepth: 1, maxPages: 25 },
        relevanceScore: undefined,
        authorityScore: undefined,
        freshnessScore: undefined,
    },
    {
        id: "src-devto-rss",
        name: "DEV Community RSS",
        domain: "dev.to",
        url: "https://dev.to/feed",
        category: "TECHNICAL",
        priority: 7,
        sourceType: "RSS",
        enabled: true,
        crawlPolicy: { maxDepth: 1, maxPages: 30 },
        relevanceScore: undefined,
        authorityScore: undefined,
        freshnessScore: undefined,
    },

    // API sources (for enrichment phase)
    {
        id: "src-arxiv",
        name: "ArXiv",
        domain: "arxiv.org",
        url: "https://export.arxiv.org/api/query",
        category: "ACADEMIC",
        priority: 10,
        sourceType: "API",
        enabled: true,
        crawlPolicy: { maxDepth: 1, maxPages: 50 },
        relevanceScore: undefined,
        authorityScore: undefined,
        freshnessScore: undefined,
    },
    {
        id: "src-crossref",
        name: "Crossref",
        domain: "crossref.org",
        url: "https://api.crossref.org",
        category: "ACADEMIC",
        priority: 9,
        sourceType: "API",
        enabled: true,
        crawlPolicy: { maxDepth: 1, maxPages: 50 },
        relevanceScore: undefined,
        authorityScore: undefined,
        freshnessScore: undefined,
    },
    {
        id: "src-openalex",
        name: "OpenAlex",
        domain: "openalex.org",
        url: "https://api.openalex.org",
        category: "ACADEMIC",
        priority: 9,
        sourceType: "API",
        enabled: true,
        crawlPolicy: { maxDepth: 1, maxPages: 50 },
        relevanceScore: undefined,
        authorityScore: undefined,
        freshnessScore: undefined,
    },
    {
        id: "src-semantic-scholar",
        name: "Semantic Scholar",
        domain: "semanticscholar.org",
        url: "https://api.semanticscholar.org",
        category: "ACADEMIC",
        priority: 8,
        sourceType: "API",
        enabled: true,
        crawlPolicy: { maxDepth: 1, maxPages: 50 },
        relevanceScore: undefined,
        authorityScore: undefined,
        freshnessScore: undefined,
    },
    {
        id: "src-crossref-dois",
        name: "Crossref DOIs",
        domain: "crossref.org",
        url: "https://api.crossref.org/works",
        category: "ACADEMIC",
        priority: 8,
        sourceType: "API",
        enabled: true,
        crawlPolicy: { maxDepth: 1, maxPages: 50 },
        relevanceScore: undefined,
        authorityScore: undefined,
        freshnessScore: undefined,
    },
]

export async function getSourceRegistry(): Promise<ResearchSource[]> {
    const now = Date.now()
    if (sourceCache && now - cacheTimestamp < SOURCE_CACHE_TTL) {
        console.log(`[SOURCE_REGISTRY] Returning cached sources (${sourceCache.length} sources)`)
        return sourceCache
    }

    console.log(`[SOURCE_REGISTRY] Querying database for seed-global sources...`)
    const sources = await prisma.researchSource.findMany({
        where: {
            enabled: true,
            jobId: "seed-global",
        },
        orderBy: [
            { priority: "desc" },
            { category: "asc" },
        ],
    })

    console.log(`[SOURCE_REGISTRY] Found ${sources.length} sources in database`)

    let finalSources = sources.map(mapPrismaSource)
    
    // Fallback to hardcoded global sources if database is empty
    if (finalSources.length === 0) {
        console.log(`[SOURCE_REGISTRY] Database empty, using hardcoded global sources (${GLOBAL_SOURCES.length} sources)`)
        finalSources = GLOBAL_SOURCES
    }

    sourceCache = finalSources
    cacheTimestamp = now
    return sourceCache
}
export function invalidateSourceCache(): void {
    sourceCache = null
    cacheTimestamp = 0
}

export async function getSourcesByCategory(category: SourceCategory): Promise<ResearchSource[]> {
    const sources = await getSourceRegistry()
    return sources.filter(s => s.category === category)
}

export async function getSourcesByDomain(domain: string): Promise<ResearchSource[]> {
    const sources = await getSourceRegistry()
    return sources.filter(s => s.domain === domain)
}

export async function getSourceById(id: string): Promise<ResearchSource | null> {
    const sources = await getSourceRegistry()
    return sources.find(s => s.id === id) ?? null
}

export async function searchSources(
    query: string,
    options: {
        categories?: SourceCategory[]
        maxResults?: number
        minPriority?: number
    } = {}
): Promise<ResearchSource[]> {
    const { categories, maxResults = 20, minPriority = 1 } = options

    let sources = await getSourceRegistry()

    if (categories && categories.length > 0) {
        sources = sources.filter(s => categories.includes(s.category))
    }

    sources = sources.filter(s => s.priority >= minPriority)

    const scored = sources.map(source => ({
        source,
        score: calculateRelevanceScore(source, query),
    }))

    scored.sort((a, b) => b.score - a.score)

    return scored.slice(0, maxResults).map(s => s.source)
}

function calculateRelevanceScore(source: ResearchSource, query: string): number {
    const queryLower = query.toLowerCase()
    const domainLower = source.domain.toLowerCase()
    const nameLower = source.name.toLowerCase()

    let score = source.priority

    if (domainLower.includes(queryLower)) score += 20
    if (nameLower.includes(queryLower)) score += 15

    const queryWords = queryLower.split(/\s+/).filter(w => w.length > 2)
    for (const word of queryWords) {
        if (domainLower.includes(word)) score += 5
        if (nameLower.includes(word)) score += 3
    }

    return score
}

export async function discoverSources(
    plan: { searchQueries: Array<{ query: string; expectedSourceTypes: SourceCategory[] }> },
    options: { maxSources?: number; minAuthorityScore?: number; constraints?: ResearchConstraints } = {}
): Promise<SourceDiscoveryResult> {
    const { maxSources = 30, minAuthorityScore = 0 } = options

    const allCandidates: Array<{ source: ResearchSource; score: number; matchedQuery: string; selection: SourceSelection }> = []

    for (const searchQuery of plan.searchQueries) {
        let matches = await searchSources(searchQuery.query, {
            categories: searchQuery.expectedSourceTypes,
            maxResults: 50,
        })
        let selection: SourceSelection = "category"
        if (!matches.length && searchQuery.expectedSourceTypes.length) {
            // The registry may file a named provider under a different category than the
            // plan asked for. Returning nothing there would drop the source silently, so
            // fall back to keyword relevance and record that this query bypassed the filter.
            matches = await searchSources(searchQuery.query, { maxResults: 50 })
            selection = "category-fallback"
        }

        for (const source of matches) {
            const score = calculateRelevanceScore(source, searchQuery.query)
            allCandidates.push({ source, score, matchedQuery: searchQuery.query, selection })
        }
    }

    const uniqueSources = new Map<string, { source: ResearchSource; score: number; bestQuery: string; selection: SourceSelection; queries: string[] }>()

    for (const candidate of allCandidates) {
        const existing = uniqueSources.get(candidate.source.id)
        if (!existing) {
            uniqueSources.set(candidate.source.id, { source: candidate.source, score: candidate.score, bestQuery: candidate.matchedQuery, selection: candidate.selection, queries: [candidate.matchedQuery] })
            continue
        }
        // Every query that surfaced the source stays in provenance; only the strongest
        // one drives collection. Dropping the others would understate source coverage.
        if (!existing.queries.includes(candidate.matchedQuery)) existing.queries.push(candidate.matchedQuery)
        if (candidate.score > existing.score) {
            existing.score = candidate.score
            existing.bestQuery = candidate.matchedQuery
            existing.selection = candidate.selection
        }
    }

    let filtered = Array.from(uniqueSources.values())
        .filter(item => item.source.authorityScore === undefined || item.source.authorityScore >= minAuthorityScore)
        .sort((a, b) => b.score - a.score)

    const totalCandidates = filtered.length
    const duplicateCount = allCandidates.length - uniqueSources.size

    const constraints = options.constraints
    filtered = filtered.filter(({ source }) =>
        !constraints?.excludedDomains?.some(domain => domainMatches(source.domain, domain)) &&
        (!constraints?.requiredCategories?.length || constraints.requiredCategories.includes(source.category)))
    if (constraints?.preferredSources?.length) {
        const preferred = constraints.preferredSources
        const matches = (source: ResearchSource) => preferred.some(value => value === source.id || value === source.name || domainMatches(source.domain, value))
        filtered.sort((a, b) => Number(matches(b.source)) - Number(matches(a.source)) || b.score - a.score)
    }
    filtered = filtered.slice(0, maxSources)

    return {
        sources: filtered.map(f => f.source),
        totalCandidates,
        filteredCount: filtered.length,
        duplicateCount,
        queryProvenance: filtered.map(f => ({ registryId: f.source.id, domain: f.source.domain, bestQuery: f.bestQuery, queries: f.queries, selection: f.selection })),
    }
}

export function mapPrismaSource(source: StoredSource): ResearchSource {
    return {
        id: source.id,
        name: source.name,
        domain: source.domain,
        url: source.url,
        category: source.category,
        priority: source.priority,
        sourceType: source.sourceType,
        enabled: source.enabled,
        crawlPolicy: source.crawlPolicy == null ? undefined : z.object({
            maxDepth: z.number().int().nonnegative(), maxPages: z.number().int().positive(),
            allowedPaths: z.array(z.string()).optional(), blockedPaths: z.array(z.string()).optional(),
            allowedDomains: z.array(z.string()).optional(), blockedDomains: z.array(z.string()).optional(),
            waitFor: z.string().optional(), respectRobotsTxt: z.boolean().optional(), rateLimitMs: z.number().nonnegative().optional(),
        }).parse(source.crawlPolicy),
        relevanceScore: source.relevanceScore ?? undefined,
        authorityScore: source.authorityScore ?? undefined,
        freshnessScore: source.freshnessScore ?? undefined,
    }
}

export function generateContentHash(content: string, url?: string): string {
    return createHash("sha256").update(content + (url ?? "")).digest("hex").slice(0, 32)
}

export function generateUrlHash(url: string): string {
    try {
        const normalized = new URL(url).href
        return createHash("sha256").update(normalized).digest("hex").slice(0, 32)
    } catch {
        return createHash("sha256").update(url).digest("hex").slice(0, 32)
    }
}

export function extractDomain(url: string): string {
    try {
        return new URL(url).hostname.replace(/^www\./, "")
    } catch {
        return url
    }
}

export function normalizeUrl(url: string): string {
    try {
        const u = new URL(url)
        u.hash = ""
        return u.href
    } catch {
        return url
    }
}

export function isSameContent(hash1: string, hash2: string): boolean {
    return hash1 === hash2
}