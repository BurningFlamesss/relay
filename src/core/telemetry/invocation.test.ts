import { beforeEach, describe, expect, it, vi } from "vitest"
import {
    MAX_OUTBOUND_ATTEMPTS_PER_CALL,
    createAttemptContext,
    currentInferenceScope,
    readTelemetry,
    recordModelAttempt,
    takeOutboundAttempt,
    withInferenceScope,
} from "./invocation.ts"

const create = vi.hoisted(() => vi.fn(async (_arg: { data: Record<string, unknown> }) => ({})))
vi.mock("#/db.ts", () => ({ prisma: { modelInvocation: { create } } }))

const persistedRows = () => create.mock.calls.map(([arg]) => arg.data)

beforeEach(() => {
    create.mockClear()
    vi.spyOn(console, "warn").mockImplementation(() => {})
})

const ok = { model: "fixture-model", latencyMs: 12, success: true, usageKnown: true, costSource: "not_reported" as const }

describe("logical call attempt budget", () => {
    it("counts every network attempt of one logical call against one ceiling", () => {
        const attempt = createAttemptContext({ role: "extractor", task: "extract" })
        expect([takeOutboundAttempt(attempt), takeOutboundAttempt(attempt), takeOutboundAttempt(attempt), takeOutboundAttempt(attempt)])
            .toEqual([1, 2, 3, null])
        expect(attempt.attempts).toBe(MAX_OUTBOUND_ATTEMPTS_PER_CALL)
    })

    it("keeps separate calls separate", () => {
        const first = createAttemptContext({ role: "planner", task: "plan" })
        const second = createAttemptContext({ role: "planner", task: "plan" })
        takeOutboundAttempt(first)
        takeOutboundAttempt(first)
        expect(takeOutboundAttempt(second)).toBe(1)
        expect(first.logicalCallId).not.toBe(second.logicalCallId)
    })

    it("inherits the job and phase scope it was created in", () => {
        const inherited = withInferenceScope({ researchJobId: "job-1", phase: "RESEARCH_EXTRACTION" }, () => currentInferenceScope())
        expect(inherited).toEqual({ researchJobId: "job-1", phase: "RESEARCH_EXTRACTION" })
        const scoped = withInferenceScope({ researchJobId: "job-1", phase: "RESEARCH_ANALYSIS" }, () => createAttemptContext({ ...currentInferenceScope(), role: "synthesizer", task: "synthesize" }))
        expect(scoped).toMatchObject({ researchJobId: "job-1", phase: "RESEARCH_ANALYSIS", attempts: 0, fallbackUsed: false })
        expect(currentInferenceScope()).toEqual({})
    })

    it("does not leak one job's scope into another", async () => {
        const runs = ["job-a", "job-b"].map(id => withInferenceScope({ researchJobId: id }, async () => {
            await new Promise(resolve => setTimeout(resolve, id === "job-a" ? 5 : 0))
            return currentInferenceScope().researchJobId
        }))
        await expect(Promise.all(runs)).resolves.toEqual(["job-a", "job-b"])
    })
})

describe("attempt persistence", () => {
    it("writes one row per attempt with its logical call identity", async () => {
        const attempt = createAttemptContext({ researchJobId: "job-1", phase: "RESEARCH_SYNTHESIS", role: "synthesizer", task: "synthesize" })
        takeOutboundAttempt(attempt)
        await recordModelAttempt(attempt, { ...ok, totalTokens: 400 })
        expect(create).toHaveBeenCalledWith({ data: expect.objectContaining({ researchJobId: "job-1", jobId: null, phase: "RESEARCH_SYNTHESIS", logicalCallId: attempt.logicalCallId, attempt: 1, role: "synthesizer", task: "synthesize", usageKnown: true, costUsd: null, costSource: "not_reported", fallbackUsed: false }) })
    })

    it("marks a fallback attempt instead of hiding it behind the primary model", async () => {
        const attempt = createAttemptContext({ researchJobId: "job-1", role: "planner", task: "plan" })
        takeOutboundAttempt(attempt)
        attempt.fallbackUsed = true
        await recordModelAttempt(attempt, ok)
        expect(persistedRows()[0]).toMatchObject({ attempt: 1, fallbackUsed: true })
    })

    it("records an unknown cost as unknown rather than free", async () => {
        const attempt = createAttemptContext({ jobId: "analysis-1", role: "planner", task: "plan" })
        takeOutboundAttempt(attempt)
        await recordModelAttempt(attempt, { ...ok, usageKnown: false, costSource: "not_reported", costUsd: null, latencyMs: NaN })
        expect(persistedRows()[0]).toMatchObject({ jobId: "analysis-1", researchJobId: null, usageKnown: false, latencyMs: null, totalTokens: null })
    })

    it("keeps unattributable inference out of the table", async () => {
        const attempt = createAttemptContext({ role: "planner", task: "plan" })
        await recordModelAttempt(attempt, ok)
        expect(create).not.toHaveBeenCalled()
    })

    it("swallows a persistence failure without reaching for another inference", async () => {
        create.mockRejectedValueOnce(new Error("fixture database is down"))
        const attempt = createAttemptContext({ researchJobId: "job-1", role: "planner", task: "plan" })
        takeOutboundAttempt(attempt)
        await expect(recordModelAttempt(attempt, ok)).resolves.toBeUndefined()
        expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("fixture database is down"))
    })
})

describe("provider usage", () => {
    it("separates reported cost from an absent usage block", () => {
        expect(readTelemetry(undefined)).toEqual({ usageKnown: false, costSource: "not_reported" })
        expect(readTelemetry({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })).toEqual({ promptTokens: 10, completionTokens: 5, totalTokens: 15, usageKnown: true, costUsd: null, costSource: "not_reported" })
        expect(readTelemetry({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.0002 })).toMatchObject({ usageKnown: true, costUsd: 0.0002, costSource: "provider_reported" })
        expect(readTelemetry({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: null })).toMatchObject({ usageKnown: true, costUsd: null, costSource: "not_reported" })
    })
})
