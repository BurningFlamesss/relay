import { expect, it, vi } from "vitest"
import { UnrecoverableError } from "bullmq"
import { assertResearchStatusActive, completedResearchPhases, isTerminalResearchFailure, readPhaseState, ResearchStoppedError, toJson } from "./phase-tracker.ts"

vi.hoisted(() => Object.assign(process.env, {
    DATABASE_URL: "postgresql://fixture:fixture@127.0.0.1:5432/fixture", BETTER_AUTH_URL: "http://localhost:3000",
    BETTER_AUTH_SECRET: "fixture-secret-not-for-production-0000", REDIS_CONNECTION_STRING: "redis://127.0.0.1:6379",
}))

it("restores completed phase outputs from JSON, not process memory", () => {
    const saved = JSON.parse(JSON.stringify(toJson({
        RESEARCH_PLANNING: { status: "COMPLETED", output: { question: "Evidence first", optional: undefined }, summary: "plan saved", updatedAt: new Date("2025-01-01") },
        RESEARCH_EXTRACTION: { status: "FAILED", errorMessage: "transient provider failure", updatedAt: "2025-01-01" },
        RESEARCH_ANALYSIS: { status: "SKIPPED", updatedAt: "2025-01-01" },
    })))
    expect(readPhaseState(saved).RESEARCH_PLANNING?.output).toEqual({ question: "Evidence first" })
    expect([...completedResearchPhases(saved)]).toEqual(["RESEARCH_PLANNING"])
    expect([...completedResearchPhases(null)]).toEqual([])
    expect(() => readPhaseState({ RESEARCH_EXTRACTION: { status: "bogus" } })).toThrow()
})
it.each(["CANCELLED", "COMPLETED", "FAILED"])("refuses to restart terminal state %s", status => {
    expect(() => assertResearchStatusActive(status)).toThrow(ResearchStoppedError)
})
it("allows retryable active phases but never marks every failed attempt terminal", () => {
    expect(() => assertResearchStatusActive("EXTRACTING")).not.toThrow()
    expect(isTerminalResearchFailure({ attemptsMade: 1, opts: { attempts: 3 } }, new Error("timeout"))).toBe(false)
    expect(isTerminalResearchFailure({ attemptsMade: 2, opts: { attempts: 3 } }, new Error("timeout"))).toBe(false)
    expect(isTerminalResearchFailure({ attemptsMade: 3, opts: { attempts: 3 } }, new Error("timeout"))).toBe(true)
    expect(isTerminalResearchFailure({ attemptsMade: 1, opts: { attempts: 3 } }, new UnrecoverableError("invalid"))).toBe(true)
})
