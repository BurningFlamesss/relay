import { afterEach, expect, it, vi } from "vitest"
import { createAIProvider } from "./provider.ts"

const { env } = vi.hoisted(() => ({ env: {
    OPENROUTER_BASE_URL: "https://provider.invalid", OPENROUTER_API_KEY: "fixture-key-1",
    OPENROUTER_API_KEYS: "", RESEARCH_AI_TIMEOUT_MS: 1000,
} }))
vi.mock("#/env/server.ts", () => ({ serverEnv: env }))

afterEach(() => { env.OPENROUTER_API_KEYS = ""; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it("retires a rejected key and succeeds with the next configured key", async () => {
    env.OPENROUTER_API_KEYS = "fixture-key-1,fixture-key-2"
    const fetch = vi.fn()
        .mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }))
        .mockImplementation(async () => Response.json({ choices: [{ message: { content: "ok" } }] }))
    vi.stubGlobal("fetch", fetch)
    const provider = createAIProvider()
    expect((await provider.complete({ messages: [], model: "fixture" })).content).toBe("ok")
    await provider.complete({ messages: [], model: "fixture" })
    expect(fetch.mock.calls.map(([, options]) => options.headers.Authorization)).toEqual([
        "Bearer fixture-key-1", "Bearer fixture-key-2", "Bearer fixture-key-2",
    ])
})

it.each([401, 429, 503, "network", "quota"])("preserves cancellation after %s without retrying or rotating", async status => {
    vi.useFakeTimers()
    const stopped = new Error("Research cancelled")
    let cancelled = false
    const assertActive = vi.fn(async () => { if (cancelled) throw stopped })
    env.OPENROUTER_API_KEYS = "fixture-key-1,fixture-key-2"
    const fetch = vi.fn(async () => {
        cancelled = true
        if (status === "network") throw new Error("Fixture network failure")
        return new Response(status === "quota" ? "Daily quota exceeded" : "Unavailable", { status: typeof status === "number" ? status : 429 })
    })
    vi.stubGlobal("fetch", fetch)
    const assertion = expect(createAIProvider().complete({ messages: [], assertActive })).rejects.toBe(stopped)
    await Promise.all([assertion, vi.runAllTimersAsync()])
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
})
it.each([
    ["999999", 10000], ["9".repeat(400), 10000], ["invalid", 1000], ["-5", 1000],
    ["2junk", 1000], ["1.5", 1000], ["Infinity", 1000], ["", 1000], ["2", 2000], ["0", 0],
    ["Sat, 05 Dec 2026 00:00:05 GMT", 5000], ["Sun, 06 Dec 2026 00:00:00 GMT", 10000],
    ["Fri, 04 Dec 2026 00:00:00 GMT", 0],
])("bounds and validates provider Retry-After %s", async (header, delay) => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-05T00:00:00Z"))
    const start = Date.now()
    const fetch = vi.fn()
        .mockResolvedValueOnce(new Response("Rate limited", { status: 429, headers: { "Retry-After": header } }))
        .mockImplementation(async () => Response.json({ choices: [{ message: { content: "ok" } }] }))
    vi.stubGlobal("fetch", fetch)
    const request = createAIProvider().complete({ messages: [], assertActive: async () => {} })
    await vi.runAllTimersAsync()
    expect((await request).content).toBe("ok")
    expect(Date.now() - start).toBe(delay)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(JSON.parse(fetch.mock.calls[0][1].body)).not.toHaveProperty("assertActive")
    expect(vi.getTimerCount()).toBe(0)
})

it("does not wait after the last rate-limit attempt", async () => {
    vi.useFakeTimers()
    const fetch = vi.fn(async () => new Response("Rate limited", { status: 429, headers: { "Retry-After": "999999" } }))
    vi.stubGlobal("fetch", fetch)
    const start = Date.now()
    const assertion = expect(createAIProvider().complete({ messages: [] })).rejects.toMatchObject({ code: "MAX_RETRIES" })
    await Promise.all([assertion, vi.runAllTimersAsync()])
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(Date.now() - start).toBe(20000)
    expect(vi.getTimerCount()).toBe(0)
})

it("checks cancellation within one second of starting backoff", async () => {
    vi.useFakeTimers()
    let cancelled = false
    const stopped = new Error("Research cancelled during backoff")
    const fetch = vi.fn(async () => new Response("Rate limited", { status: 429, headers: { "Retry-After": "999999" } }))
    vi.stubGlobal("fetch", fetch)
    const assertion = expect(createAIProvider().complete({ messages: [], assertActive: async () => { if (cancelled) throw stopped } })).rejects.toBe(stopped)
    await vi.advanceTimersByTimeAsync(0)
    cancelled = true
    await Promise.all([assertion, vi.advanceTimersByTimeAsync(1000)])
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
})

it("tries each invalid configured key only once, including across requests", async () => {
    env.OPENROUTER_API_KEYS = "fixture-key-1,fixture-key-2,fixture-key-3,fixture-key-4"
    const fetch = vi.fn(async () => new Response("secret fixture provider body", { status: 401 }))
    vi.stubGlobal("fetch", fetch)
    const provider = createAIProvider()
    await expect(provider.complete({ messages: [] })).rejects.toMatchObject({ code: "INVALID_CREDENTIALS", statusCode: 401 })
    await expect(provider.complete({ messages: [] })).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" })
    expect(fetch).toHaveBeenCalledTimes(4)
})

it("preserves quota rotation alongside rejected-key rotation", async () => {
    env.OPENROUTER_API_KEYS = "fixture-key-1,fixture-key-2,fixture-key-3"
    const fetch = vi.fn()
        .mockResolvedValueOnce(new Response("Daily quota exceeded", { status: 429 }))
        .mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }))
        .mockImplementation(async () => Response.json({ choices: [{ message: { content: "ok" } }] }))
    vi.stubGlobal("fetch", fetch)
    const provider = createAIProvider()
    await provider.complete({ messages: [] })
    await provider.complete({ messages: [] })
    expect(fetch.mock.calls.map(([, options]) => options.headers.Authorization)).toEqual([
        "Bearer fixture-key-1", "Bearer fixture-key-2", "Bearer fixture-key-3", "Bearer fixture-key-3",
    ])
})

it("stops once all quotas are exhausted", async () => {
    env.OPENROUTER_API_KEYS = "fixture-key-1,fixture-key-2"
    const fetch = vi.fn(async () => new Response("Daily quota exceeded", { status: 429 }))
    vi.stubGlobal("fetch", fetch)
    await expect(createAIProvider().complete({ messages: [] })).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" })
    expect(fetch).toHaveBeenCalledTimes(2)
})

it("keeps network retries bounded without exposing raw errors", async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const fetch = vi.fn(async () => { throw new Error("secret fixture headers") })
    vi.stubGlobal("fetch", fetch)
    const assertion = expect(createAIProvider().complete({ messages: [] })).rejects.toMatchObject({ code: "NETWORK_ERROR", message: "Provider network error" })
    await Promise.all([assertion, vi.runAllTimersAsync()])
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret fixture")
    expect(vi.getTimerCount()).toBe(0)
})

function stalledBody() {
    vi.stubGlobal("fetch", vi.fn(async (_url: string, options: RequestInit) => new Response(new ReadableStream({
        start(controller) { options.signal?.addEventListener("abort", () => controller.error(new DOMException("Aborted", "AbortError"))) },
    }), { status: 200 })))
}
it("keeps the timeout active after completion headers arrive", async () => {
    vi.useFakeTimers(); stalledBody()
    const request = createAIProvider().complete({ messages: [], model: "fixture" })
    const assertion = expect(request).rejects.toMatchObject({ code: "TIMEOUT" })
    await vi.advanceTimersByTimeAsync(1001)
    await assertion
    expect(vi.getTimerCount()).toBe(0)
})
it("keeps the timeout active while a stream body stalls", async () => {
    vi.useFakeTimers(); stalledBody()
    const stream = createAIProvider().stream({ messages: [], model: "fixture" })[Symbol.asyncIterator]()
    const assertion = expect(stream.next()).rejects.toThrow("Aborted")
    await vi.advanceTimersByTimeAsync(1001)
    await assertion
    expect(vi.getTimerCount()).toBe(0)
})
it("decodes SSE JSON spanning transport chunks and releases the timer", async () => {
    vi.useFakeTimers()
    const encoder = new TextEncoder()
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new ReadableStream({ start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"hel'))
        controller.enqueue(encoder.encode('lo"}}]}\n\ndata: [DONE]\n\n'))
        controller.close()
    } }))))
    const chunks = []
    for await (const chunk of createAIProvider().stream({ messages: [], model: "fixture" })) chunks.push(chunk.content)
    expect(chunks).toEqual(["hello"])
    expect(vi.getTimerCount()).toBe(0)
})
