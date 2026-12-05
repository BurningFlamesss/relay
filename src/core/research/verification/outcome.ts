import { RESEARCH_FAILURE_CODES, isResearchFailureCode } from "../failure.ts"
import type { ResearchFailureCode } from "../failure.ts"

export { RESEARCH_FAILURE_CODES, isResearchFailureCode }
export type { ResearchFailureCode }

export const VERIFY_EXIT = {
    SUCCESS: 0,
    RUNTIME: 1,
    UNSAFE_TARGET: 2,
    NO_EVIDENCE: 3,
    PIPELINE_FAILED: 4,
    CANCELLED: 5,
    TIMEOUT: 6,
    INTEGRITY_FAILURE: 7,
} as const

export type VerifyExitCode = (typeof VERIFY_EXIT)[keyof typeof VERIFY_EXIT]

export const VERIFY_EXIT_NAME: Record<number, string> = Object.fromEntries(
    Object.entries(VERIFY_EXIT).map(([name, code]) => [code, name]),
)

export interface OutcomeInput {
    status: string
    failureCode?: string | null
    issues: string[]
    timedOut?: boolean
}

export interface Outcome {
    code: VerifyExitCode
    reason: string
}

export function resolveOutcome({ status, failureCode, issues, timedOut }: OutcomeInput): Outcome {
    if (status === "CANCELLED") return { code: VERIFY_EXIT.CANCELLED, reason: "Research was cancelled" }
    if (issues.length) return { code: VERIFY_EXIT.INTEGRITY_FAILURE, reason: issues[0] }
    if (status === "COMPLETED") return { code: VERIFY_EXIT.SUCCESS, reason: "Completed with a structurally valid report" }
    if (status === "FAILED") {
        if (failureCode === "NO_EVIDENCE") return { code: VERIFY_EXIT.NO_EVIDENCE, reason: "Collected sources contained no admissible evidence" }
        if (isResearchFailureCode(failureCode)) return { code: VERIFY_EXIT.PIPELINE_FAILED, reason: `Pipeline failed with ${failureCode}` }
        return { code: VERIFY_EXIT.PIPELINE_FAILED, reason: failureCode ? `Pipeline failed with unknown code ${failureCode}` : "Pipeline failed without a persisted failureCode" }
    }
    if (timedOut) return { code: VERIFY_EXIT.TIMEOUT, reason: `Job was still ${status} when the deadline elapsed` }
    return { code: VERIFY_EXIT.TIMEOUT, reason: `Job ended in non-terminal status ${status}` }
}
