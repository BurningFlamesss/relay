/**
 * Research failure taxonomy. Declared apart from the verification harness so the
 * pipeline can persist a code without importing reporting concerns, and the harness
 * can map that code to an exit status without reading report prose.
 */
export const RESEARCH_FAILURE_CODES = [
    "NO_EVIDENCE",
    "VALIDATION_FAILURE",
    "BUDGET_EXHAUSTED",
    "PROVIDER_UNAVAILABLE",
    "CONFIGURATION_ERROR",
] as const

export type ResearchFailureCode = (typeof RESEARCH_FAILURE_CODES)[number]

export function isResearchFailureCode(value: unknown): value is ResearchFailureCode {
    return typeof value === "string" && (RESEARCH_FAILURE_CODES as readonly string[]).includes(value)
}

/**
 * A failure whose code is decided where it is detected. Retries must not turn a
 * classified failure into an unclassifiable string, so phases throw this instead of
 * composing codes out of messages.
 */
export class ResearchFailureError extends Error {
    readonly code: ResearchFailureCode
    readonly diagnostics: Record<string, unknown>

    constructor(code: ResearchFailureCode, message: string, diagnostics: Record<string, unknown> = {}) {
        super(message)
        this.name = "ResearchFailureError"
        this.code = code
        this.diagnostics = diagnostics
    }
}
