import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import * as network from "./public-url.ts"
import { CrawlerService, reconstructAbstract } from "./service.ts"

vi.hoisted(() => Object.assign(process.env, {
    DATABASE_URL: "postgresql://fixture:fixture@127.0.0.1:5432/fixture", BETTER_AUTH_URL: "http://localhost:3000",
    BETTER_AUTH_SECRET: "fixture-secret-not-for-production-0000", REDIS_CONNECTION_STRING: "redis://127.0.0.1:6379",
}))
vi.mock("node:dns/promises", () => ({ lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]) }))

beforeEach(() => vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected external request") })))
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it("caps rate-limit backoff and skips sleep after the final attempt", async () => {
    vi.useFakeTimers()
    const fetch = vi.fn(async () => new Response("Limited", { status: 429, headers: { "Retry-After": "999999" } }))
    vi.stubGlobal("fetch", fetch)
    const start = Date.now()
    const assertion = expect(new CrawlerService().crawlUrl("https://example.org/paper")).rejects.toMatchObject({ code: "MAX_RETRIES" })
    await vi.runAllTimersAsync()
    await assertion
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(Date.now() - start).toBe(20000)
    expect(vi.getTimerCount()).toBe(0)
})
it.each([
    ["999999", 10000], ["9".repeat(400), 10000], ["invalid", 2000], ["-5", 2000],
    ["2junk", 2000], ["1.5", 2000], ["Infinity", 2000], ["", 2000], ["2", 2000], ["0", 0],
    ["Sat, 05 Dec 2026 00:00:05 GMT", 5000], ["Sun, 06 Dec 2026 00:00:00 GMT", 10000],
    ["Fri, 04 Dec 2026 00:00:00 GMT", 0],
])("bounds and validates crawler Retry-After %s", async (header, delay) => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-05T00:00:00Z"))
    const start = Date.now()
    const fetch = vi.fn()
        .mockResolvedValueOnce(new Response("Rate limited", { status: 429, headers: { "Retry-After": header } }))
        .mockImplementation(async () => Response.json({ success: true, text: "Grounded source content" }))
    vi.stubGlobal("fetch", fetch)
    const request = new CrawlerService().crawlUrl("https://example.org/paper", { assertActive: async () => {} })
    await vi.runAllTimersAsync()
    expect((await request).success).toBe(true)
    expect(Date.now() - start).toBe(delay)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(JSON.parse(fetch.mock.calls[0][1].body).config).not.toHaveProperty("assertActive")
    expect(vi.getTimerCount()).toBe(0)
})

it.each([429, 503, "network"] as const)("does not retry WEB %s after observed cancellation", async status => {
    vi.useFakeTimers()
    let cancelled = false
    const stopped = new DOMException("Research stopped", "AbortError")
    const fetch = vi.fn(async () => {
        cancelled = true
        if (status === "network") throw new Error("Fixture transport failure")
        return new Response("Unavailable", { status })
    })
    vi.stubGlobal("fetch", fetch)
    const request = new CrawlerService().crawlUrl("https://example.org/paper", { assertActive: async () => { if (cancelled) throw stopped } })
    await Promise.all([expect(request).rejects.toBe(stopped), vi.runAllTimersAsync()])
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
})

it("checks cancellation within one second of crawler backoff", async () => {
    vi.useFakeTimers()
    let cancelled = false
    const stopped = new Error("Research cancelled during crawl backoff")
    const fetch = vi.fn(async () => new Response("Rate limited", { status: 429, headers: { "Retry-After": "999999" } }))
    vi.stubGlobal("fetch", fetch)
    const assertion = expect(new CrawlerService().crawlUrl("https://example.org/paper", {
        assertActive: async () => { if (cancelled) throw stopped },
    })).rejects.toBe(stopped)
    await vi.advanceTimersByTimeAsync(0)
    cancelled = true
    await Promise.all([assertion, vi.advanceTimersByTimeAsync(1000)])
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
})

it.each(["WEB", "RSS", "API"] as const)("guards each direct %s source before network work", async type => {
    const direct = vi.spyOn(network, "fetchPublicText").mockResolvedValue("")
    const stopped = new Error("Research cancelled")
    await expect(new CrawlerService().crawlSourceByType("https://example.org/source", type, {
        assertActive: async () => { throw stopped },
    })).rejects.toBe(stopped)
    expect(direct).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
})

it("does not turn batch cancellation into failed-source results or start later batches", async () => {
    const stopped = new Error("Research cancelled")
    const guard = vi.fn(async () => {}).mockRejectedValueOnce(stopped)
    await expect(new CrawlerService().crawlUrls(["https://example.org/first", "https://example.org/second"], {
        concurrency: 1, assertActive: guard,
    })).rejects.toBe(stopped)
    expect(fetch).not.toHaveBeenCalled()
    expect(guard).toHaveBeenCalledTimes(1)
})

it("guards deep crawls before the request", async () => {
    const stopped = new Error("Research cancelled")
    await expect(new CrawlerService().crawlSite("https://example.org/source", {
        maxDepth: 1, maxPages: 1, assertActive: async () => { throw stopped },
    })).rejects.toBe(stopped)
    expect(fetch).not.toHaveBeenCalled()
})

describe("source provider contracts (offline fixtures)", () => {
    it("reads Crossref message.items and preserves existing query parameters", async () => {
        const request = vi.spyOn(network, "fetchPublicText").mockResolvedValue(JSON.stringify({ message: { items: [{ title: ["Fixture paper"], DOI: "10.1234/fixture", abstract: "A controlled experiment found lower latency.", "published-print": { "date-parts": [[2025, 5, 6]] } }] } }))
        const result = await new CrawlerService().crawlApi("https://api.crossref.org/works?filter=has-abstract:true", { apiParams: { query: "latency", rows: "25" }, maxPages: 1 })
        expect(result[0]).toMatchObject({ success: true, url: "https://doi.org/10.1234/fixture", text: "A controlled experiment found lower latency.", publishedAt: "2025-5-6" })
        const url = new URL(request.mock.calls[0][0]); expect(url.searchParams.get("filter")).toBe("has-abstract:true"); expect(url.searchParams.get("rows")).toBe("1")
    })
    it("reconstructs OpenAlex abstract positions and keeps unknown dates unknown", async () => {
        vi.spyOn(network, "fetchPublicText").mockResolvedValue(JSON.stringify({ results: [{ id: "https://openalex.org/W1", title: "Fixture", publication_year: 2025, abstract_inverted_index: { world: [1, 3], Hello: [0], new: [2] } }] }))
        const [result] = await new CrawlerService().crawlApi("https://api.openalex.org/works")
        expect(result).toMatchObject({ success: true, text: "Hello world new world", publishedAt: "" })
        expect(() => reconstructAbstract({ wrong: [2] })).toThrow()
    })
    it("handles Atom attributes, entities, alternate links and summaries", async () => {
        vi.spyOn(network, "fetchPublicText").mockResolvedValue(`<feed><entry xml:lang="en"><title type="text">A &amp; B</title><link rel="self" href="https://example.org/api"/><link rel="alternate" href="https://example.org/paper?a=1&amp;b=2"/><summary type="html">&lt;p&gt;Evidence &#38; observation &#x2014; no invention.&lt;/p&gt;</summary><published>2025-01-02</published></entry></feed>`)
        const [result] = await new CrawlerService().crawlRss("https://example.org/feed")
        expect(result).toMatchObject({ success: true, title: "A & B", url: "https://example.org/paper?a=1&b=2", text: "<p>Evidence & observation — no invention.</p>" })
    })
    it("unwraps Crawl4AI results and structured markdown", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: true, results: [{ success: true, url: "https://example.org/paper", markdown: { raw_markdown: "# Evidence\nA grounded source document." } }] })))
        const result = await new CrawlerService().crawlUrl("https://example.org/paper")
        expect(result).toMatchObject({ success: true, markdown: "# Evidence\nA grounded source document." })
    })
    it("does not treat empty API/RSS/WEB responses as successful sources", async () => {
        const request = vi.spyOn(network, "fetchPublicText").mockResolvedValue('{"message":{"items":[]}}')
        expect((await new CrawlerService().crawlApi("https://api.crossref.org/works"))[0].success).toBe(false)
        request.mockResolvedValue("<feed></feed>")
        expect((await new CrawlerService().crawlRss("https://example.org/feed"))[0].success).toBe(false)
        vi.stubGlobal("fetch", vi.fn(async () => Response.json({ results: [{ success: true, markdown: { raw_markdown: "" } }] })))
        expect((await new CrawlerService().crawlUrl("https://example.org/paper")).success).toBe(false)
    })
    it("limits API result documents and rejects excluded output URLs", async () => {
        vi.spyOn(network, "fetchPublicText").mockResolvedValue(JSON.stringify({ items: [1, 2, 3].map(id => ({ title: `Issue ${id}`, html_url: `https://github.com/project/issues/${id}`, body: "A useful source issue body" })) }))
        expect(await new CrawlerService().crawlApi("https://api.github.com/search/issues", { maxPages: 1 })).toHaveLength(1)
        expect((await new CrawlerService().crawlApi("https://api.github.com/search/issues", { blockedDomains: ["github.com"] }))[0].success).toBe(false)
    })
})
