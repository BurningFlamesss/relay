import { serverEnv } from "#/env/server.ts"
import { decodeEntities, fetchPublicText, publicTargetUrl, validatePublicUrl } from "./public-url.ts"
import { z } from "zod"

async function readServiceJson(response: Response): Promise<Record<string, unknown>> {
    if (!response.body) throw new Error("Empty service response")
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let bytes = 0
    try {
        for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            bytes += value.byteLength
            if (bytes > 8 * 1024 * 1024) throw new Error("Crawl response exceeds size limit")
            chunks.push(value)
        }
        return z.record(z.string(), z.unknown()).parse(JSON.parse(Buffer.concat(chunks).toString("utf8")))
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
}

export function reconstructAbstract(value: unknown): string {
    if (!value || typeof value !== "object" || Array.isArray(value)) return ""
    const words = new Map<number, string>()
    for (const [word, positions] of Object.entries(value)) {
        if (!Array.isArray(positions)) throw new Error("Invalid abstract positions")
        for (const position of positions) {
            if (!Number.isInteger(position) || position < 0 || position > 100000 || words.has(position)) throw new Error("Invalid abstract offset")
            words.set(position, word)
        }
    }
    const ordered = [...words.entries()].sort((a, b) => a[0] - b[0])
    if (ordered.some(([position], index) => position !== index)) throw new Error("Sparse abstract positions")
    return ordered.map(([, word]) => word).join(" ")
}

// Many public sources (Reddit, Medium, GitHub, …) reject bot-style user agents,
// so RSS/API requests advertise a normal browser UA.
const BROWSER_UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"

export interface CrawlOptions {
    maxDepth?: number
    maxPages?: number
    allowedDomains?: string[]
    blockedDomains?: string[]
    timeoutMs?: number
    concurrency?: number
    extractMedia?: boolean
    extractLinks?: boolean
    waitFor?: string
    jsCode?: string
    screenshot?: boolean
    pdf?: boolean
    sourceType?: "WEB" | "RSS" | "API"
    apiParams?: Record<string, string>
    rssSelector?: string
    assertActive?: () => Promise<void>
}

export interface CrawlResult {
    url: string
    success: boolean
    statusCode?: number
    title?: string
    description?: string
    markdown?: string
    html?: string
    text?: string
    headings?: Array<{ level: number; text: string }>
    links?: Array<{ url: string; text: string; internal: boolean }>
    media?: Array<{ url: string; type: string; alt?: string }>
    metadata?: Record<string, unknown>
    publishedAt?: string
    author?: string
    language?: string
    wordCount?: number
    error?: string
    crawledAt: Date
}

export interface DeepCrawlOptions extends CrawlOptions {
    maxDepth: number
    maxPages: number
    strategy?: "bfs" | "dfs"
    filter?: string
}

export class Crawl4AIError extends Error {
    constructor(
        message: string,
        public readonly code: string,
        public readonly statusCode?: number,
        public readonly retryable: boolean = false,
        public readonly url?: string
    ) {
        super(message)
        this.name = "Crawl4AIError"
    }
}

export interface SearchOptions {
    maxResults?: number
    timeoutMs?: number
    extractLinks?: boolean
    extractMedia?: boolean
}

export class CrawlerService {
    private readonly baseUrl: string
    private readonly apiToken: string
    private readonly defaultTimeout: number
    private healthy: boolean = true
    private lastHealthCheck: number = 0

    constructor() {
        this.baseUrl = serverEnv.CRAWL4AI_URL.replace(/\/$/, "")
        this.apiToken = serverEnv.CRAWL4AI_API_TOKEN ?? ""
        this.defaultTimeout = serverEnv.RESEARCH_CRAWL_TIMEOUT_MS
    }

    private getHeaders(): Record<string, string> {
        const headers: Record<string, string> = {
            "Content-Type": "application/json",
        }
        if (this.apiToken) {
            headers["Authorization"] = `Bearer ${this.apiToken}`
        }
        return headers
    }

    async crawlUrl(url: string, options: CrawlOptions = {}): Promise<CrawlResult> {
        await validatePublicUrl(url, options.blockedDomains)
        // This only validates the initial target. Browser subrequests and redirects
        // are refused by the contained Compose service's own pinning proxy
        // (CRAWL4AI_ALLOW_INTERNAL_URLS=false); an external CRAWL4AI_URL inherits
        // none of that, so this call is the only guard against a private target.
        const payload = this.buildCrawlPayload(url, options)
        const data = await this.fetchWithRetry(payload, "crawl", options.assertActive)
        const item = Array.isArray(data.results) ? data.results[0] : data
        if (!item || typeof item !== "object") throw new Error("Crawl4AI returned no results")
        const result = this.normalizeResult(z.record(z.string(), z.unknown()).parse(item), url)
        await validatePublicUrl(result.url, options.blockedDomains)
        return result
    }

    /**
     * Search and crawl content from multiple sources with fallback mechanisms
     */
    async searchAndCrawl(query: string, options: SearchOptions = {}): Promise<CrawlResult[]> {
        const maxResults = options.maxResults ?? 10
        const results: CrawlResult[] = []

        // Check Crawl4AI health periodically
        await this.ensureCrawl4AIHealthy()

        // Strategy 1: Try Crawl4AI search endpoint if available
        if (this.healthy) {
            try {
                const searchResults = await this.searchViaCrawl4AI(query, maxResults, options)
                results.push(...searchResults)
                if (results.length >= maxResults) {
                    return results.slice(0, maxResults)
                }
            } catch (error) {
                console.warn(`[CRAWLER] Crawl4AI search failed:`, error)
                this.healthy = false
            }
        }

        // Strategy 2: Build direct URLs from known sources and crawl them
        if (results.length < maxResults) {
            const directUrls = this.buildSourceUrls(query)
            const needed = maxResults - results.length
            
            for (const urlBatch of this.chunkArray(directUrls.slice(0, needed + 5), 3)) {
                try {
                    const crawlResults = await Promise.allSettled(
                        urlBatch.map(url => this.crawlUrl(url, {
                            timeoutMs: options.timeoutMs ?? 30000,
                            extractLinks: options.extractLinks,
                            extractMedia: options.extractMedia,
                        }))
                    )

                    for (const result of crawlResults) {
                        if (result.status === "fulfilled" && result.value.success) {
                            results.push(result.value)
                            if (results.length >= maxResults) break
                        }
                    }

                    if (results.length >= maxResults) break
                } catch (error) {
                    console.warn(`[CRAWLER] Direct URL crawl failed:`, error)
                }
            }
        }

        // Strategy 3: Fallback to RSS/API sources if still not enough
        if (results.length < maxResults) {
            const rssResults = await this.crawlFallbackSources(query, maxResults - results.length)
            results.push(...rssResults)
        }

        return results.slice(0, maxResults)
    }

    private async ensureCrawl4AIHealthy(): Promise<void> {
        const now = Date.now()
        if (now - this.lastHealthCheck < 60000) return // Check every minute

        this.lastHealthCheck = now
        const health = await this.checkHealth()
        this.healthy = health.healthy

        if (!this.healthy) {
            console.warn(`[CRAWLER] Crawl4AI unhealthy: ${health.error}`)
        }
    }

    private async searchViaCrawl4AI(query: string, maxResults: number, options: SearchOptions): Promise<CrawlResult[]> {
        try {
            const response = await fetch(`${this.baseUrl}/search`, {
                method: "POST",
                redirect: "error",
                headers: this.getHeaders(),
                body: JSON.stringify({
                    query,
                    max_results: maxResults,
                    timeout: options.timeoutMs ?? 30000,
                }),
                signal: AbortSignal.timeout(options.timeoutMs ?? 30000),
            })

            if (!response.ok) {
                throw new Crawl4AIError(
                    `Search failed: ${response.status}`,
                    "SEARCH_ERROR",
                    response.status,
                    response.status >= 500,
                    query
                )
            }

            const data = await readServiceJson(response)
            if (!Array.isArray(data.results) || !data.results.length) throw new Error("Search returned no results")
            const results = data.results.slice(0, maxResults).map(result => {
                const item = z.record(z.string(), z.unknown()).parse(result)
                return this.normalizeResult(item, typeof item.url === "string" ? item.url : "")
            })
            for (const result of results) await validatePublicUrl(result.url)
            return results
        } catch (error) {
            // If /search endpoint doesn't exist, throw to trigger fallback
            throw error
        }
    }

    /**
     * Build direct URLs for known sources based on query
     */
    private buildSourceUrls(query: string): string[] {
        const encodedQuery = encodeURIComponent(query)
        const urls: string[] = []

        // Reddit
        urls.push(
            `https://www.reddit.com/search/?q=${encodedQuery}&sort=relevance&t=all`,
            `https://old.reddit.com/search?q=${encodedQuery}&sort=relevance`,
        )

        // Hacker News
        urls.push(
            `https://hn.algolia.com/?q=${encodedQuery}&hitsPerPage=20`,
        )

        // Stack Overflow
        urls.push(
            `https://stackoverflow.com/search?q=${encodedQuery}`,
        )

        // Dev.to
        urls.push(
            `https://dev.to/search?q=${encodedQuery}`,
        )

        // GitHub Issues
        urls.push(
            `https://github.com/issues?q=${encodedQuery}+is%3Aissue`,
        )

        // Product Hunt (public discussions)
        urls.push(
            `https://www.producthunt.com/search?q=${encodedQuery}`,
        )

        // G2 Reviews
        urls.push(
            `https://www.g2.com/search?query=${encodedQuery}`,
        )

        // Capterra
        urls.push(
            `https://www.capterra.com/search?q=${encodedQuery}`,
        )

        return urls
    }

    /**
     * Fallback to RSS/API sources when web crawling fails
     */
    private async crawlFallbackSources(query: string, needed: number): Promise<CrawlResult[]> {
        const results: CrawlResult[] = []
        const encodedQuery = encodeURIComponent(query)

        // Try RSS feeds
        const rssFeeds = [
            `https://www.reddit.com/search.rss?q=${encodedQuery}&sort=relevance`,
            `https://hnrss.org/newest?q=${encodedQuery}`,
        ]

        for (const feed of rssFeeds) {
            try {
                const feedResults = await this.crawlRss(feed, { timeoutMs: 15000 })
                const validResults = feedResults.filter(r => r.success)
                results.push(...validResults)

                if (results.length >= needed) break
            } catch (error) {
                console.warn(`[CRAWLER] RSS fallback failed for ${feed}:`, error)
            }
        }

        // Try API sources
        if (results.length < needed) {
            const apiUrls = [
                `https://hn.algolia.com/api/v1/search?query=${encodedQuery}&hitsPerPage=20`,
            ]

            for (const apiUrl of apiUrls) {
                try {
                    const apiResults = await this.crawlApi(apiUrl, { timeoutMs: 15000 })
                    const validResults = apiResults.filter(r => r.success)
                    results.push(...validResults)

                    if (results.length >= needed) break
                } catch (error) {
                    console.warn(`[CRAWLER] API fallback failed for ${apiUrl}:`, error)
                }
            }
        }

        return results.slice(0, needed)
    }

    private chunkArray<T>(array: T[], size: number): T[][] {
        const chunks: T[][] = []
        for (let i = 0; i < array.length; i += size) {
            chunks.push(array.slice(i, i + size))
        }
        return chunks
    }

    async crawlUrls(urls: string[], options: CrawlOptions = {}): Promise<CrawlResult[]> {
        const results: CrawlResult[] = []
        const concurrency = options.concurrency ?? 3
        let stopped: { error: unknown } | undefined
        const assertActive = options.assertActive && (async () => {
            if (stopped) throw stopped.error
            try { await options.assertActive?.() }
            catch (error) { stopped = { error }; throw error }
        })

        for (let i = 0; i < urls.length; i += concurrency) {
            const batch = urls.slice(i, i + concurrency)
            const batchResults = await Promise.allSettled(
                batch.map(url => this.crawlUrl(url, { ...options, assertActive }))
            )
            if (stopped) throw stopped.error

            for (const result of batchResults) {
                if (result.status === "fulfilled") {
                    results.push(result.value)
                } else {
                    console.error(`[CRAWLER] Failed to crawl: ${result.reason}`)
                    results.push({
                        url: batch[results.length] ?? "",
                        success: false,
                        error: result.reason?.message ?? "Unknown error",
                        crawledAt: new Date(),
                    })
                }
            }
        }

        return results
    }

    async crawlRss(url: string, options: CrawlOptions = {}): Promise<CrawlResult[]> {
        console.log(`[CRAWLER] Fetching RSS feed: ${url}`)
        await options.assertActive?.()
        try {
            const xmlText = await fetchPublicText(url, {
                headers: { "User-Agent": BROWSER_UA, Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml" },
                timeoutMs: options.timeoutMs, excludedDomains: options.blockedDomains,
            })
            const items = this.parseRssFeed(xmlText, url).filter(item => {
                try { publicTargetUrl(item.link, options.blockedDomains); return Boolean(item.content.trim()) } catch { return false }
            }).slice(0, options.maxPages ?? 50)
            if (!items.length) throw new Error("RSS source returned no non-empty public documents")
            
            return items.map(item => ({
                url: item.link,
                success: true,
                title: item.title,
                description: item.description,
                text: item.content ?? item.description ?? "",
                markdown: undefined,
                html: undefined,
                headings: [],
                links: [],
                media: [],
                metadata: {
                    sourceType: "RSS",
                    pubDate: item.pubDate,
                    guid: item.guid,
                    categories: item.categories
                },
                publishedAt: item.pubDate,
                author: item.author,
                language: undefined,
                wordCount: item.content?.length ?? item.description?.length ?? 0,
                crawledAt: new Date(),
            }))
        } catch (error) {
            console.error(`[CRAWLER] RSS fetch failed for ${url}:`, error)
            return [{
                url,
                success: false,
                error: error instanceof Error ? error.message : "RSS fetch failed",
                crawledAt: new Date(),
            }]
        }
    }

    private parseRssFeed(xmlText: string, _sourceUrl: string): Array<{
        title: string
        link: string
        description: string
        content: string
        pubDate: string
        author: string
        guid: string
        categories: string[]
    }> {
        const items: Array<{
            title: string
            link: string
            description: string
            content: string
            pubDate: string
            author: string
            guid: string
            categories: string[]
        }> = []

        try {
            // Simple regex-based RSS parsing (for Atom/RSS 2.0)
            const itemRegex = /<item\b[^>]*>([\s\S]*?)<\/item>/gi
            let match

            while ((match = itemRegex.exec(xmlText)) !== null) {
                const itemXml = match[1]
                
                const getTag = (tag: string) => {
                    const regex = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i')
                    const m = itemXml.match(regex)
                    return m ? decodeEntities(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).trim() : ""
                }

                const title = getTag("title")
                const link = getTag("link")
                const description = getTag("description")
                const content = getTag("content:encoded") || getTag("content") || description
                const pubDate = getTag("pubDate") || getTag("dc:date") || getTag("published")
                const author = getTag("author") || getTag("dc:creator")
                const guid = getTag("guid")
                const categories = [...itemXml.matchAll(/<category[^>]*>([^<]+)<\/category>/gi)].map(m => m[1])

                if (title && link) {
                    items.push({ title, link, description, content, pubDate, author, guid, categories })
                }
            }

            // Also try Atom format
            if (items.length === 0) {
                const entryRegex = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi
                while ((match = entryRegex.exec(xmlText)) !== null) {
                    const entryXml = match[1]
                    
                    const getTag = (tag: string) => {
                        const regex = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i')
                        const m = entryXml.match(regex)
                        return m ? decodeEntities(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).trim() : ""
                    }

                    const title = getTag("title")
                    const linkTag = [...entryXml.matchAll(/<link\b[^>]*>/gi)].map(match => match[0]).find(tag => !/rel=/.test(tag) || /rel=["']alternate["']/.test(tag)) ?? ""
                    const linkMatch = linkTag.match(/href=["']([^"']+)["']/i)
                    const link = linkMatch ? decodeEntities(linkMatch[1]) : ""
                    const description = getTag("summary") || getTag("content")
                    const content = getTag("content") || description
                    const pubDate = getTag("updated") || getTag("published")
                    const authorMatch = entryXml.match(/<author>([\s\S]*?)<name>([^<]+)<\/name>[\s\S]*?<\/author>/i)
                    const author = authorMatch ? authorMatch[2] : ""
                    const guid = getTag("id")

                    if (title && link) {
                        items.push({ title, link, description, content, pubDate, author, guid, categories: [] })
                    }
                }
            }
        } catch (error) {
            console.error(`[CRAWLER] RSS parse error:`, error)
        }

        return items
    }

    async crawlApi(url: string, options: CrawlOptions = {}): Promise<CrawlResult[]> {
        console.log(`[CRAWLER] Fetching API: ${url}`)
        
        const fullUrl = new URL(url)
        for (const [key, value] of Object.entries(options.apiParams ?? {})) fullUrl.searchParams.set(key, value)
        for (const key of ["rows", "per-page", "per_page", "hitsPerPage", "pagesize", "limit"]) {
            const value = fullUrl.searchParams.get(key)
            if (value && options.maxPages) fullUrl.searchParams.set(key, String(Math.min(Number(value), options.maxPages)))
        }
        await options.assertActive?.()
        try {
            const data: unknown = JSON.parse(await fetchPublicText(fullUrl.href, {
                headers: { "User-Agent": BROWSER_UA, Accept: "application/json, application/vnd.github+json" },
                timeoutMs: options.timeoutMs, excludedDomains: options.blockedDomains,
            }))
            const items = this.parseApiResponse(data, url).filter(item => {
                try { publicTargetUrl(item.url, options.blockedDomains); return Boolean(item.text.trim()) } catch { return false }
            }).slice(0, options.maxPages ?? 50)
            if (!items.length) throw new Error("API source returned no non-empty public documents")
            
            return items.map(item => ({
                url: item.url,
                success: true,
                title: item.title,
                description: item.description,
                text: item.text,
                markdown: undefined,
                html: undefined,
                headings: [],
                links: [],
                media: [],
                metadata: {
                    sourceType: "API",
                    ...item.metadata
                },
                publishedAt: item.publishedAt,
                author: item.author,
                language: undefined,
                wordCount: item.text?.length ?? 0,
                crawledAt: new Date(),
            }))
        } catch (error) {
            console.error(`[CRAWLER] API fetch failed for ${url}:`, error)
            return [{
                url,
                success: false,
                error: error instanceof Error ? error.message : "API fetch failed",
                crawledAt: new Date(),
            }]
        }
    }

    private parseApiResponse(data: unknown, sourceUrl: string): Array<{
        title: string
        url: string
        description: string
        text: string
        publishedAt: string
        author: string
        metadata: Record<string, unknown>
    }> {
        const items: Array<{
            title: string
            url: string
            description: string
            text: string
            publishedAt: string
            author: string
            metadata: Record<string, unknown>
        }> = []

        try {
            // Handle ArXiv API (Atom format)
            if (sourceUrl.includes("arxiv.org")) {
                // ArXiv returns Atom XML, but we'd parse it here
                // For now, return empty - the RSS handler can handle Atom
            }
            // Handle Crossref API
            else if (sourceUrl.includes("crossref.org")) {
                const works = (data as { message?: { items?: unknown[] } })?.message?.items ?? []
                for (const work of works.slice(0, 50)) {
                    const w = work as Record<string, unknown>
                    const publishedPrint = w["published-print"] as Record<string, unknown> | undefined
                    const created = w.created as Record<string, unknown> | undefined
                    const dateParts = (publishedPrint?.["date-parts"] ?? created?.["date-parts"]) as number[][] | undefined
                    
                    items.push({
                        title: (w.title as string[] | undefined)?.join(" ") ?? "",
                        url: w.DOI ? `https://doi.org/${w.DOI}` : (w.URL as string | undefined) ?? "",
                        description: (w.abstract as string | undefined) ?? (w["container-title"] as string[] | undefined)?.join(" ") ?? "",
                        text: (w.abstract as string | undefined) ?? "",
                        publishedAt: dateParts?.[0]?.length === 3 ? dateParts[0].join("-") : "",
                        author: (w.author as Array<{ given: string; family: string }> | undefined)?.map(a => `${a.given} ${a.family}`).join(", ") ?? "",
                        metadata: { doi: w.DOI, type: w.type, journal: w["container-title"] }
                    })
                }
            }
            // Handle OpenAlex API
            else if (sourceUrl.includes("openalex.org")) {
                const works = (data as { results?: unknown[] })?.results ?? []
                for (const work of works.slice(0, 50)) {
                    const w = work as Record<string, unknown>
                    items.push({
                        title: w.title as string | undefined ?? "",
                        url: w.id as string | undefined ?? "",
                        description: reconstructAbstract(w.abstract_inverted_index),
                        text: reconstructAbstract(w.abstract_inverted_index),
                        publishedAt: typeof w.publication_date === "string" ? w.publication_date : "",
                        author: (w.authorships as Array<{ author: { display_name: string } }> | undefined)?.map(a => a.author.display_name).join(", ") ?? "",
                        metadata: { doi: w.doi, cited_by_count: w.cited_by_count, type: w.type }
                    })
                }
            }
            // Handle Semantic Scholar API
            else if (sourceUrl.includes("semanticscholar.org")) {
                const papers = (data as { data?: unknown[] })?.data ?? (data as { papers?: unknown[] })?.papers ?? []
                for (const paper of papers.slice(0, 50)) {
                    const p = paper as Record<string, unknown>
                    items.push({
                        title: p.title as string | undefined ?? "",
                        url: p.url as string | undefined ?? `https://www.semanticscholar.org/paper/${p.paperId}`,
                        description: p.abstract as string | undefined ?? "",
                        text: p.abstract as string | undefined ?? "",
                        publishedAt: typeof p.publicationDate === "string" ? p.publicationDate : "",
                        author: (p.authors as Array<{ name: string }> | undefined)?.map(a => a.name).join(", ") ?? "",
                        metadata: { paperId: p.paperId, citationCount: p.citationCount, venue: p.venue }
                    })
                }
            }
            // Handle Hacker News (Algolia) API
            else if (sourceUrl.includes("hn.algolia.com")) {
                const hits = ((data as { hits?: unknown[] })?.hits ?? []) as Array<Record<string, unknown>>
                for (const h of hits.slice(0, 50)) {
                    const text = (h.story_text as string | undefined) ?? (h.comment_text as string | undefined) ?? (h.title as string | undefined) ?? ""
                    items.push({
                        title: (h.title as string | undefined) ?? (h.story_title as string | undefined) ?? "",
                        url: (h.url as string | undefined) ?? (h.objectID ? `https://news.ycombinator.com/item?id=${h.objectID}` : ""),
                        description: text.slice(0, 500),
                        text,
                        publishedAt: (h.created_at as string | undefined) ?? "",
                        author: (h.author as string | undefined) ?? "",
                        metadata: { points: h.points, numComments: h.num_comments, objectID: h.objectID },
                    })
                }
            }
            // Handle Stack Exchange API (Stack Overflow, …)
            else if (sourceUrl.includes("stackexchange.com")) {
                const list = ((data as { items?: unknown[] })?.items ?? []) as Array<Record<string, unknown>>
                for (const it of list.slice(0, 50)) {
                    const body = (it.body_markdown as string | undefined) ?? (it.body as string | undefined) ?? ""
                    const owner = it.owner as { display_name?: string } | undefined
                    items.push({
                        title: (it.title as string | undefined) ?? "",
                        url: (it.link as string | undefined) ?? "",
                        description: body.slice(0, 500),
                        text: body,
                        publishedAt: it.creation_date
                            ? new Date((it.creation_date as number) * 1000).toISOString()
                            : "",
                        author: owner?.display_name ?? "",
                        metadata: { score: it.score, isAnswered: it.is_answered, tags: it.tags },
                    })
                }
            }
            // Handle GitHub search API (issues / pull requests)
            else if (sourceUrl.includes("api.github.com")) {
                const list = ((data as { items?: unknown[] })?.items ?? []) as Array<Record<string, unknown>>
                for (const it of list.slice(0, 50)) {
                    const body = (it.body as string | undefined) ?? ""
                    const user = it.user as { login?: string } | undefined
                    items.push({
                        title: (it.title as string | undefined) ?? "",
                        url: (it.html_url as string | undefined) ?? "",
                        description: body.slice(0, 500),
                        text: body,
                        publishedAt: (it.created_at as string | undefined) ?? "",
                        author: user?.login ?? "",
                        metadata: { state: it.state, comments: it.comments, repository: it.repository_url },
                    })
                }
            }
        } catch (error) {
            console.error(`[CRAWLER] API parse error:`, error)
        }

        return items
    }

    async crawlSourceByType(url: string, sourceType: "WEB" | "RSS" | "API", options: CrawlOptions = {}): Promise<CrawlResult[]> {
        switch (sourceType) {
            case "RSS":
                return this.crawlRss(url, options)
            case "API":
                return this.crawlApi(url, options)
            case "WEB":
            default:
                if (Array.isArray(options.apiParams)) {
                    return this.crawlUrls([url], options)
                }
                return [await this.crawlUrl(url, options)]
        }
    }

    async crawlSite(url: string, options: DeepCrawlOptions): Promise<CrawlResult[]> {
        await validatePublicUrl(url, options.blockedDomains)
        const payload = {
            ...this.buildCrawlPayload(url, options),
            crawl: {
                max_depth: options.maxDepth,
                max_pages: options.maxPages,
                strategy: options.strategy ?? "bfs",
                filter: options.filter,
            },
        }

        const data = await this.fetchWithRetry(payload, "crawl", options.assertActive)

        if (!Array.isArray(data.results)) {
            throw new Crawl4AIError(
                "Invalid crawl response format",
                "INVALID_RESPONSE",
                undefined,
                false,
                url
            )
        }

        const results = data.results.slice(0, options.maxPages).map(result => {
            const item = z.record(z.string(), z.unknown()).parse(result)
            return this.normalizeResult(item, url)
        })
        for (const result of results) await validatePublicUrl(result.url, options.blockedDomains)
        if (!results.length) throw new Error("Crawl4AI returned no results")
        return results
    }

    async checkHealth(): Promise<{ healthy: boolean; version?: string; error?: string }> {
        try {
            const response = await fetch(`${this.baseUrl}/health`, {
                method: "GET",
                headers: this.getHeaders(),
                signal: AbortSignal.timeout(5000), redirect: "error",
            })

            if (response.ok) {
                const data = await readServiceJson(response)
                return { healthy: true, version: typeof data.version === "string" ? data.version : undefined }
            }

            return { healthy: false, error: `Health check failed: ${response.status}` }
        } catch (error) {
            return { healthy: false, error: error instanceof Error ? error.message : "Unknown error" }
        }
    }

    private buildCrawlPayload(url: string, options: CrawlOptions): Record<string, unknown> {
        return {
            urls: [url],
            config: {
                timeout: options.timeoutMs ?? this.defaultTimeout,
                wait_for: options.waitFor,
                js_code: options.jsCode,
                screenshot: options.screenshot ?? false,
                pdf: options.pdf ?? false,
                extract_media: options.extractMedia ?? false,
                extract_links: options.extractLinks ?? true,
                word_count_threshold: 10,
                remove_overlay_elements: true,
                remove_forms: true,
                remove_scripts: true,
                remove_styles: true,
                excluded_tags: ["nav", "footer", "aside", "header", "script", "style", "noscript", "iframe"],
                excluded_classes: [
                    "cookie", "banner", "popup", "modal", "overlay", "advertisement",
                    "ads", "sidebar", "navigation", "menu", "header", "footer",
                    "comment", "share", "social", "newsletter", "subscribe"
                ],
                excluded_ids: [
                    "cookie", "banner", "popup", "modal", "overlay",
                    "advertisement", "ads", "sidebar", "navigation"
                ],
            },
        }
    }

    private async fetchWithRetry(payload: Record<string, unknown>, endpoint = "crawl", assertActive?: () => Promise<void>): Promise<Record<string, unknown>> {
        const maxAttempts = 3
        const baseDelay = 2000
        let delay = 0

        for (let i = 1; i <= maxAttempts; i++) {
            // Guard failures are not transport failures and must escape unchanged.
            await this.sleep(delay, assertActive)
            const controller = new AbortController()
            const timeoutId = setTimeout(() => controller.abort(), this.defaultTimeout)
            try {
                const response = await fetch(`${this.baseUrl}/${endpoint}`, {
                    method: "POST",
                    redirect: "error",
                    headers: this.getHeaders(),
                    body: JSON.stringify(payload),
                    signal: controller.signal,
                })

                if (response.status === 429) {
                    await response.body?.cancel()
                    delay = this.retryDelay(response.headers.get("Retry-After"), baseDelay * Math.pow(2, i - 1))
                    if (i < maxAttempts) console.warn(`[CRAWLER] Rate limited, waiting ${delay}ms before retry ${i}/${maxAttempts}`)
                    continue
                }

                if (response.status >= 500) {
                    if (i < maxAttempts) {
                        await response.body?.cancel()
                        delay = baseDelay * Math.pow(2, i - 1)
                        console.warn(`[CRAWLER] Server error ${response.status}, retry ${i}/${maxAttempts} in ${delay}ms`)
                        continue
                    }
                }

                if (!response.ok) {
                    await response.body?.cancel()
                    throw new Crawl4AIError(
                        `Crawl4AI error: HTTP ${response.status}`,
                        "API_ERROR",
                        response.status,
                        response.status >= 500 || response.status === 429,
                        payload.url as string
                    )
                }

                return await readServiceJson(response)
            } catch (error) {
                if (error instanceof Crawl4AIError) throw error

                if (error instanceof DOMException && error.name === "AbortError") {
                    throw new Crawl4AIError(
                        "Crawl timeout",
                        "TIMEOUT",
                        408,
                        true,
                        payload.url as string
                    )
                }

                if (i < maxAttempts) {
                    delay = baseDelay * Math.pow(2, i - 1)
                    console.warn(`[CRAWLER] Network error, retry ${i}/${maxAttempts} in ${delay}ms`)
                    continue
                }

                throw new Crawl4AIError(
                    "Crawler network error",
                    "NETWORK_ERROR",
                    undefined,
                    true,
                    payload.url as string
                )
            } finally { clearTimeout(timeoutId); controller.abort() }
        }

        throw new Crawl4AIError(
            "Max retries exceeded",
            "MAX_RETRIES",
            undefined,
            false,
            payload.url as string
        )
    }

    private normalizeResult(data: Record<string, unknown>, originalUrl: string): CrawlResult {
        const structuredMarkdown = data.markdown && typeof data.markdown === "object" ? z.object({ raw_markdown: z.string().optional(), fit_markdown: z.string().optional() }).parse(data.markdown) : undefined
        const markdown = typeof data.markdown === "string" ? data.markdown : structuredMarkdown?.raw_markdown || structuredMarkdown?.fit_markdown
        const text = typeof data.text === "string" ? data.text : undefined
        const success = data.success !== false && (data.success === true || data.status_code === 200) && Boolean((markdown ?? text ?? "").trim())

        const url = data.url as string | undefined
        const statusCode = data.status_code as number | undefined
        const title = data.title as string | undefined
        const description = data.description as string | undefined
        const html = data.html as string | undefined
        const headings = data.headings as Array<{ level: number; text: string }> | undefined
        const links = data.links as Array<{ url: string; text: string; internal: boolean }> | undefined
        const media = data.media as Array<{ url: string; type: string; alt?: string }> | undefined
        const metadata = data.metadata as Record<string, unknown> | undefined
        const publishedAt = data.published_at as string | undefined
        const author = data.author as string | undefined
        const language = data.language as string | undefined
        const wordCount = data.word_count as number | undefined
        const errorMessage = data.error_message as string | undefined

        return {
            url: url ?? originalUrl,
            success,
            statusCode,
            title,
            description,
            markdown,
            html,
            text,
            headings: headings ?? [],
            links: links ?? [],
            media: media ?? [],
            metadata: metadata ?? {},
            publishedAt,
            author,
            language,
            wordCount,
            error: success ? undefined : (errorMessage ?? "Unknown crawl error"),
            crawledAt: new Date(),
        }
    }

    private retryDelay(retryAfter: string | null, fallback: number): number {
        const value = retryAfter?.trim() ?? ""
        if (/^\d+$/.test(value)) return Math.min(Number(value), 10) * 1000
        const date = /^[A-Za-z]{3,9}, /.test(value) ? Date.parse(value) : NaN
        return Number.isFinite(date) ? Math.min(10000, Math.max(0, date - Date.now())) : fallback
    }

    private async sleep(ms: number, assertActive?: () => Promise<void>): Promise<void> {
        let remaining = Number.isFinite(ms) ? Math.min(10000, Math.max(0, ms)) : 2000
        await assertActive?.()
        while (remaining > 0) {
            const chunk = Math.min(remaining, 1000)
            await new Promise(resolve => setTimeout(resolve, chunk))
            remaining -= chunk
            await assertActive?.()
        }
    }
}

export function createCrawlerService(): CrawlerService {
    return new CrawlerService()
}