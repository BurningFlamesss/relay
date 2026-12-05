import { afterEach, expect, it, vi } from "vitest"
import { ModelRouter } from "./model-router.ts"
import { AIProviderError } from "../ai/provider.ts"
import { withInferenceScope } from "../telemetry/invocation.ts"

const { env, create } = vi.hoisted(() => ({ env: {
    OPENROUTER_BASE_URL: "https://provider.invalid", OPENROUTER_API_KEY: "fixture-key-1",
    OPENROUTER_API_KEYS: "", RESEARCH_AI_TIMEOUT_MS: 1000,
}, create: vi.fn(async (_arg: { data: Record<string, unknown> }) => ({})) }))
vi.mock("#/env/server.ts", () => ({ serverEnv: env }))
vi.mock("#/db.ts", () => ({ prisma: { modelInvocation: { create } } }))

afterEach(() => {
    env.OPENROUTER_API_KEYS = ""
    create.mockClear().mockImplementation(async () => ({}))
    vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals()
})

it.each([false, true])("preserves guard rejection before any model (stream=%s)", async stream => {
    const fetch = vi.fn()
    vi.stubGlobal("fetch", fetch)
    const router = new ModelRouter()
    const stopped = new Error("Research cancelled")
    const request = { messages: [], assertActive: async () => { throw stopped } }
    const result = stream ? router.stream(request, "planner")[Symbol.asyncIterator]().next() : router.complete(request, "planner")
    await expect(result).rejects.toBe(stopped)
    expect(fetch).not.toHaveBeenCalled()
})

it.each([401, 429, 503, 403, 404, "network", "quota"].flatMap(status => [false, true].map(stream => ({ status, stream }))))(
    "stops after one outbound $status failure without fallback (stream=$stream)", async ({ status, stream }) => {
        vi.useFakeTimers()
        env.OPENROUTER_API_KEYS = "fixture-key-1,fixture-key-2"
        let rejectGuard = false
        const stopped = new DOMException("Research stopped", "AbortError")
        const assertActive = async () => {
            if (rejectGuard) { rejectGuard = false; throw stopped }
        }
        const fetch = vi.fn(async () => {
            rejectGuard = true
            if (status === "network") throw new Error("Fixture transport failure")
            return new Response(status === "quota" ? "Daily quota exceeded" : "Unavailable", { status: typeof status === "number" ? status : 429 })
        })
        vi.stubGlobal("fetch", fetch)
        const router = new ModelRouter({ retryDelayMs: 0 })
        vi.spyOn(router.getProvider(), "selectModel").mockReturnValue("first")
        vi.spyOn(router.getProvider(), "getFallbackModels").mockReturnValue(["second"])
        const request = { messages: [], assertActive }
        const result = stream ? router.stream(request, "planner")[Symbol.asyncIterator]().next() : router.complete(request, "planner")
        await Promise.all([expect(result).rejects.toBe(stopped), vi.runAllTimersAsync()])
        expect(fetch).toHaveBeenCalledTimes(1)
        expect(vi.getTimerCount()).toBe(0)
    },
)

it.each([false, true])("checks cancellation during model fallback backoff (stream=%s)", async stream => {
    vi.useFakeTimers()
    let cancelled = false
    const stopped = new Error("Research cancelled during fallback")
    const fetch = vi.fn(async () => new Response("Unavailable model", { status: 404 }))
    vi.stubGlobal("fetch", fetch)
    const router = new ModelRouter({ retryDelayMs: 10000 })
    vi.spyOn(router.getProvider(), "selectModel").mockReturnValue("first")
    vi.spyOn(router.getProvider(), "getFallbackModels").mockReturnValue(["second"])
    const request = { messages: [], assertActive: async () => { if (cancelled) throw stopped } }
    const result = stream ? router.stream(request, "planner")[Symbol.asyncIterator]().next() : router.complete(request, "planner")
    const assertion = expect(result).rejects.toBe(stopped)
    await vi.advanceTimersByTimeAsync(0)
    cancelled = true
    await Promise.all([assertion, vi.advanceTimersByTimeAsync(1000)])
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
})

it("exhausts invalid keys once, not once per fallback model", async () => {
    env.OPENROUTER_API_KEYS = "fixture-key-1,fixture-key-2,fixture-key-3"
    const fetch = vi.fn(async (_url: string, _options: RequestInit) => new Response("secret fixture body", { status: 401 }))
    vi.stubGlobal("fetch", fetch)
    const router = new ModelRouter({ retryDelayMs: 0 })
    vi.spyOn(router.getProvider(), "selectModel").mockReturnValue("first")
    vi.spyOn(router.getProvider(), "getFallbackModels").mockReturnValue(["second"])
    await expect(router.complete({ messages: [] }, "planner")).rejects.toThrow("credentials rejected")
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(fetch.mock.calls.every(([, options]) => JSON.parse(String(options.body)).model === "first")).toBe(true)
})

it("stops a logical call at three outbound attempts however many keys it has", async () => {
    env.OPENROUTER_API_KEYS = "fixture-key-1,fixture-key-2,fixture-key-3,fixture-key-4"
    const fetch = vi.fn(async () => new Response("secret fixture body", { status: 401 }))
    vi.stubGlobal("fetch", fetch)
    const router = new ModelRouter({ retryDelayMs: 0 })
    vi.spyOn(router.getProvider(), "selectModel").mockReturnValue("first")
    vi.spyOn(router.getProvider(), "getFallbackModels").mockReturnValue(["second"])
    // One key stays unprobed, so this is a spent budget rather than proven bad credentials.
    await expect(router.complete({ messages: [] }, "planner")).rejects.toMatchObject({ code: "BUDGET_EXHAUSTED" })
    expect(fetch).toHaveBeenCalledTimes(3)
})

it("leaves an attempt for each fallback model instead of retrying one to exhaustion", async () => {
    env.OPENROUTER_API_KEYS = "fixture-key-1"
    const fetch = vi.fn(async (_url: string, _options: RequestInit) => new Response("Unavailable model", { status: 503 }))
    vi.stubGlobal("fetch", fetch)
    const router = new ModelRouter({ retryDelayMs: 0 })
    vi.spyOn(router.getProvider(), "selectModel").mockReturnValue("first")
    vi.spyOn(router.getProvider(), "getFallbackModels").mockReturnValue(["second", "third", "fourth"])
    await expect(router.complete({ messages: [] }, "planner")).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" })
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(fetch.mock.calls.map(([, options]) => JSON.parse(String(options.body)).model)).toEqual(["first", "second", "third"])
})

it("persists one attributed row per outbound attempt", async () => {
    env.OPENROUTER_API_KEYS = "fixture-key-1"
    const fetch = vi.fn()
        .mockResolvedValueOnce(new Response("Unavailable model", { status: 503 }))
        .mockResolvedValueOnce(Response.json({ model: "second", choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } }))
    vi.stubGlobal("fetch", fetch)
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const router = new ModelRouter({ retryDelayMs: 0 })
    vi.spyOn(router.getProvider(), "selectModel").mockReturnValue("first")
    vi.spyOn(router.getProvider(), "getFallbackModels").mockReturnValue(["second"])
    const response = await withInferenceScope({ researchJobId: "fixture-job", phase: "RESEARCH_SYNTHESIS" }, () => router.complete({ messages: [], task: "synthesize" }, "synthesizer"))
    const rows = create.mock.calls.map(([arg]) => arg.data)
    expect(response.content).toBe("ok")
    expect(rows.map(row => [row.attempt, row.success, row.fallbackUsed])).toEqual([[1, false, false], [2, true, true]])
    expect(rows[0]).toMatchObject({ researchJobId: "fixture-job", phase: "RESEARCH_SYNTHESIS", role: "synthesizer", task: "synthesize", errorCode: "API_ERROR" })
    expect(rows[1]).toMatchObject({ researchJobId: "fixture-job", totalTokens: 10, usageKnown: true, costSource: "not_reported", logicalCallId: rows[0]?.logicalCallId })
    warn.mockRestore()
})

it("adds no inference call when attempt telemetry cannot be persisted", async () => {
    env.OPENROUTER_API_KEYS = "fixture-key-1"
    create.mockRejectedValue(new Error("fixture database is down"))
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const fetch = vi.fn(async () => Response.json({ model: "first", choices: [{ message: { content: "ok" } }] }))
    vi.stubGlobal("fetch", fetch)
    const router = new ModelRouter({ retryDelayMs: 0 })
    vi.spyOn(router.getProvider(), "selectModel").mockReturnValue("first")
    const response = await withInferenceScope({ researchJobId: "fixture-job" }, () => router.complete({ messages: [] }, "planner"))
    expect(response.content).toBe("ok")
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("fixture database is down"))
})

it("continues on the same model when a second key is valid", async () => {
    env.OPENROUTER_API_KEYS = "fixture-key-1,fixture-key-2"
    const fetch = vi.fn()
        .mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }))
        .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "ok" } }] }))
    vi.stubGlobal("fetch", fetch)
    const router = new ModelRouter({ retryDelayMs: 0 })
    vi.spyOn(router.getProvider(), "selectModel").mockReturnValue("first")
    vi.spyOn(router.getProvider(), "getFallbackModels").mockReturnValue(["second"])
    expect((await router.complete({ messages: [] }, "planner")).content).toBe("ok")
    expect(fetch.mock.calls.map(([, options]) => JSON.parse(options.body).model)).toEqual(["first", "first"])
})
it.each([401, 429])("still permits model fallback with usable keys after HTTP %i retirement", async status => {
    env.OPENROUTER_API_KEYS = "fixture-key-1,fixture-key-2"
    const fetch = vi.fn()
        .mockResolvedValueOnce(new Response(status === 401 ? "Unauthorized" : "Daily quota exceeded", { status }))
        .mockResolvedValueOnce(new Response("Unavailable model", { status: 404 }))
        .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "ok" } }] }))
    vi.stubGlobal("fetch", fetch)
    const router = new ModelRouter({ retryDelayMs: 0 })
    vi.spyOn(router.getProvider(), "selectModel").mockReturnValue("first")
    vi.spyOn(router.getProvider(), "getFallbackModels").mockReturnValue(["second"])
    expect((await router.complete({ messages: [] }, "planner")).content).toBe("ok")
    expect(fetch.mock.calls.map(([, options]) => [JSON.parse(options.body).model, options.headers.Authorization])).toEqual([
        ["first", "Bearer fixture-key-1"], ["first", "Bearer fixture-key-2"], ["second", "Bearer fixture-key-2"],
    ])
})

it.each([403, 404])("falls back after model-specific HTTP %i", async status => {
    const router = new ModelRouter({ retryDelayMs: 0 })
    const provider = router.getProvider()
    vi.spyOn(provider, "selectModel").mockReturnValue("first")
    vi.spyOn(provider, "getFallbackModels").mockReturnValue(["second"])
    const complete = vi.spyOn(provider, "complete")
        .mockRejectedValueOnce(new AIProviderError("Model unavailable", "API_ERROR", status, false, "first"))
        .mockResolvedValueOnce({ content: '{"ok":true}', model: "second", cached: false, finishReason: "stop" })
    expect((await router.complete({ messages: [], responseFormat: { type: "json_object" } }, "planner")).model).toBe("second")
    expect(complete.mock.calls.map(([request]) => request.model)).toEqual(["first", "second"])
})
it("attempts unregistered environment model overrides instead of skipping them", async () => {
    vi.stubEnv("OPENROUTER_MODEL_PLANNER", "configured/paid-model")
    const router = new ModelRouter({ retryDelayMs: 0 })
    const complete = vi.spyOn(router.getProvider(), "complete").mockResolvedValue({ content: '{"ok":true}', model: "configured/paid-model", cached: false, finishReason: "stop" })
    await router.complete({ messages: [], responseFormat: { type: "json_object" } }, "planner")
    expect(complete.mock.calls[0][0].model).toBe("configured/paid-model")
})
it("does not multiply calls for invalid account credentials", async () => {
    const router = new ModelRouter({ retryDelayMs: 0 })
    const complete = vi.spyOn(router.getProvider(), "complete").mockRejectedValue(new AIProviderError("Unauthorized", "API_ERROR", 401, false))
    await expect(router.complete({ messages: [] }, "planner")).rejects.toThrow()
    expect(complete).toHaveBeenCalledTimes(1)
})
