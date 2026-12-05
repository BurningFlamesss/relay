import { afterEach, describe, expect, it, vi } from "vitest"
import { ZodError } from "zod"
import { AIProviderError } from "#/core/ai/provider.ts"
import { ModelRouter } from "#/core/research/model-router.ts"
import { ResearchFailureError } from "#/core/research/failure.ts"
import { classifyResearchFailure, isUnrecoverableResearchFailure } from "./failure.ts"

vi.hoisted(() => Object.assign(process.env, {
    DATABASE_URL: "postgresql://fixture:fixture@127.0.0.1:5432/fixture", BETTER_AUTH_URL: "http://localhost:3000",
    BETTER_AUTH_SECRET: "fixture-secret-not-for-production-0000", REDIS_CONNECTION_STRING: "redis://127.0.0.1:6379/15",
}))

afterEach(() => vi.restoreAllMocks())

describe("research failure classification", () => {
    it("uses the code set where the failure was detected", () => {
        expect(classifyResearchFailure(new ResearchFailureError("NO_EVIDENCE", "nothing admissible"))).toBe("NO_EVIDENCE")
        expect(classifyResearchFailure(new ZodError([]))).toBe("VALIDATION_FAILURE")
        expect(classifyResearchFailure(new Error("something unexpected"))).toBeNull()
    })

    it("separates an operator configuration problem from a provider outage", () => {
        expect(classifyResearchFailure(new AIProviderError("keys rejected", "INVALID_CREDENTIALS", 401, false, "m"))).toBe("CONFIGURATION_ERROR")
        expect(classifyResearchFailure(new AIProviderError("Response body timeout", "TIMEOUT", 408, true, "m"))).toBe("PROVIDER_UNAVAILABLE")
        expect(isUnrecoverableResearchFailure("CONFIGURATION_ERROR")).toBe(true)
        expect(isUnrecoverableResearchFailure("PROVIDER_UNAVAILABLE")).toBe(false)
    })

    it("classifies through a wrapped cause instead of guessing from message text", () => {
        const wrapped = new Error("phase failed")
        wrapped.cause = new AIProviderError("rate limited", "RATE_LIMITED", 429, true, "m")
        expect(classifyResearchFailure(wrapped)).toBe("PROVIDER_UNAVAILABLE")
    })

    it("codes an exhausted model chain from the last attempt", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {})
        const router = new ModelRouter({ fallbackEnabled: false, retryDelayMs: 0 })
        const complete = vi.spyOn(router.getProvider(), "complete")
        complete.mockRejectedValue(new AIProviderError("keys rejected", "INVALID_CREDENTIALS", 401, false, "m"))
        const rejected = await router.complete({ messages: [{ role: "user", content: "x" }] }, "extractor").catch(error => error)
        expect(rejected).toBeInstanceOf(ResearchFailureError)
        expect(rejected).toMatchObject({ code: "CONFIGURATION_ERROR" })
        // A rejected key fails the same way on every attempt, so the chain must stop at once.
        expect(complete).toHaveBeenCalledTimes(1)
        complete.mockClear()
        complete.mockRejectedValue(new AIProviderError("upstream timeout", "TIMEOUT", 504, true, "m"))
        const outage = await router.complete({ messages: [{ role: "user", content: "x" }] }, "extractor").catch(error => error)
        expect(outage).toMatchObject({ code: "PROVIDER_UNAVAILABLE" })
        // A chain without fallbacks holds one model, so a transient failure costs one
        // outbound attempt here. The attempt ceiling is chain length, not maxRetries.
        expect(complete).toHaveBeenCalledTimes(1)
    })
})
