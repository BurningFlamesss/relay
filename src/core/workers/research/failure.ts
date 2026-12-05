import { ZodError } from "zod"
import { AIProviderError } from "#/core/ai/provider.ts"
import { Crawl4AIError } from "#/core/crawler/service.ts"
import { isResearchFailureCode, ResearchFailureError } from "#/core/research/failure.ts"
import type { ResearchFailureCode } from "#/core/research/failure.ts"

/**
 * Map a thrown failure to a persisted code using typed evidence only. An error we
 * cannot classify stays unclassified: guessing from message text would make exit
 * statuses unreproducible, and an absent code is reported as such by the harness.
 */
export function classifyResearchFailure(error: unknown): ResearchFailureCode | null {
    let current: unknown = error
    for (let depth = 0; depth < 5 && current; depth += 1) {
        if (current instanceof ResearchFailureError) return current.code
        if (current instanceof ZodError) return "VALIDATION_FAILURE"
        if (current instanceof AIProviderError) {
            // Rejected credentials are an operator problem, not a transient outage.
            return current.code === "INVALID_CREDENTIALS" ? "CONFIGURATION_ERROR" : "PROVIDER_UNAVAILABLE"
        }
        if (current instanceof Crawl4AIError) return "PROVIDER_UNAVAILABLE"
        current = (current as Error).cause
    }
    return null
}

/** Non-retryable codes: a second attempt would repeat the same provider spend for nothing. */
export function isUnrecoverableResearchFailure(code: ResearchFailureCode | null): boolean {
    return code === "CONFIGURATION_ERROR"
}

export { isResearchFailureCode }
export type { ResearchFailureCode }
