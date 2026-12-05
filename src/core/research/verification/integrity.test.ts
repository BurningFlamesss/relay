import { describe, expect, it } from "vitest"
import { verifyResearchSnapshot } from "./integrity.ts"
import type { ResearchSnapshot } from "./integrity.ts"
import { RESEARCH_FAILURE_CODES, resolveOutcome, VERIFY_EXIT } from "./outcome.ts"

const content = "Docker runs out of space during builds on CI. This is my experience after a month."

function snapshot(overrides: Partial<ResearchSnapshot> = {}): ResearchSnapshot {
    return {
        job: { id: "job-1", userId: "verify-owner", status: "COMPLETED", currentStage: "completed", question: "What do developers report?", maxSources: 3, maxPages: 3, iterationsDone: 1, ...overrides.job },
        sources: overrides.sources ?? [{ id: "src-1", name: "Hacker News", domain: "news.ycombinator.com", crawlStatus: "COMPLETED", pagesCrawled: 1 }],
        documents: overrides.documents ?? [{ id: "doc-1", url: "https://news.ycombinator.com/item?id=1", domain: "news.ycombinator.com", status: "COMPLETED", wordCount: 15, content, sourceId: "src-1" }],
        evidence: overrides.evidence ?? [{ id: "ev-1", documentId: "doc-1", claim: "A developer reports CI disk pressure", supportingText: content.slice(0, 46), startOffset: 0, endOffset: 46, relevance: 0.8, confidence: 0.9 }],
        findings: overrides.findings ?? [{ id: "finding-1", claim: "A developer reports CI disk pressure", evidenceIds: ["ev-1"] }],
        report: overrides.report === undefined ? {
            executiveSummary: "One developer reports CI disk pressure.",
            conclusion: "Evidence is limited to a single account.",
            keyFindings: [{ claim: "A developer reports CI disk pressure", evidenceIds: ["ev-1"] }],
            detailedAnalysis: [{ heading: "Reports", content: "One report.", evidenceIds: ["ev-1"] }],
            disagreements: [],
            limitations: ["Single-origin evidence."],
            sources: [{ id: "src-1", domain: "news.ycombinator.com", documentCount: 1, evidenceCount: 1 }],
        } : overrides.report,
    }
}

describe("research snapshot integrity", () => {
    it("accepts a job whose persisted quotations match their offsets exactly", () => {
        expect(verifyResearchSnapshot(snapshot(), "verify-owner").issues).toEqual([])
    })

    it("rejects a quotation that is not the exact substring at its offsets", () => {
        const bad = snapshot({ evidence: [{ id: "ev-1", documentId: "doc-1", claim: "Claim", supportingText: "Docker runs out of bandwidth", startOffset: 0, endOffset: 26, relevance: 0.8, confidence: 0.9 }] })
        expect(verifyResearchSnapshot(bad, "verify-owner").issues.join(" ")).toMatch(/not the exact substring/)
    })

    it("rejects offsets outside the stored document and missing offsets", () => {
        const outside = snapshot({ evidence: [{ id: "ev-1", documentId: "doc-1", claim: "Claim", supportingText: content.slice(0, 10), startOffset: content.length - 5, endOffset: content.length + 5, relevance: 0.5, confidence: 0.5 }] })
        expect(verifyResearchSnapshot(outside, "verify-owner").issues.join(" ")).toMatch(/offsets outside the document/)
        const missing = snapshot({ evidence: [{ id: "ev-1", documentId: "doc-1", claim: "Claim", supportingText: content.slice(0, 10), relevance: 0.5, confidence: 0.5 }] })
        expect(verifyResearchSnapshot(missing, "verify-owner").issues.join(" ")).toMatch(/missing persisted offsets/)
    })

    it("rejects evidence attached to another job's document and to a non-completed document", () => {
        const foreign = snapshot({ evidence: [{ id: "ev-1", documentId: "doc-other", claim: "Claim", supportingText: content.slice(0, 10), startOffset: 0, endOffset: 10, relevance: 0.5, confidence: 0.5 }] })
        expect(verifyResearchSnapshot(foreign, "verify-owner").issues.join(" ")).toMatch(/document doc-other outside this job/)
        const failedDoc = snapshot({ documents: [{ id: "doc-1", url: "https://x.test/1", domain: "x.test", status: "FAILED", wordCount: 3, content, sourceId: "src-1" }] })
        expect(verifyResearchSnapshot(failedDoc, "verify-owner").issues.join(" ")).toMatch(/attached to a FAILED document/)
    })

    it("rejects a completed job whose report cites unknown evidence or persists no findings", () => {
        const unknown = snapshot({ report: { executiveSummary: "Summary long enough.", conclusion: "Conclusion long enough.", keyFindings: [{ claim: "Invented", evidenceIds: ["ev-missing"] }], detailedAnalysis: [{ heading: "Section", content: "Body", evidenceIds: [] }], disagreements: [], limitations: [], sources: [] } })
        const result = verifyResearchSnapshot(unknown, "verify-owner")
        expect(result.issues.join(" ")).toMatch(/cites unknown evidence ev-missing/)
        expect(result.issues.join(" ")).toMatch(/carries no evidence references/)
        const noFindings = snapshot({ findings: [] })
        expect(verifyResearchSnapshot(noFindings, "verify-owner").issues.join(" ")).toMatch(/without persisted findings/)
    })

    it("reports a completed job that has no report row as an integrity failure", () => {
        expect(verifyResearchSnapshot(snapshot({ report: null }), "verify-owner").issues.join(" ")).toMatch(/COMPLETED without a persisted report/)
    })

    it("separates selected, attempted, evidence-bearing and cited sources", () => {
        const wide = snapshot({
            sources: [
                { id: "src-1", name: "Hacker News", domain: "news.ycombinator.com", crawlStatus: "COMPLETED", pagesCrawled: 1 },
                { id: "src-2", name: "GitHub", domain: "github.com", crawlStatus: "FAILED", pagesCrawled: 0, crawlError: "timeout" },
                { id: "src-3", name: "Reddit", domain: "reddit.com", crawlStatus: "PENDING", pagesCrawled: 0 },
            ],
            documents: [
                { id: "doc-1", url: "https://news.ycombinator.com/item?id=1", domain: "news.ycombinator.com", status: "COMPLETED", wordCount: 15, content, sourceId: "src-1" },
                { id: "doc-2", url: "https://github.com/o/r/issues/1", domain: "github.com", status: "COMPLETED", wordCount: 20, content, sourceId: "src-2" },
            ],
        })
        const { coverage } = verifyResearchSnapshot(wide, "verify-owner")
        expect(coverage).toMatchObject({ sourcesSelected: 3, sourcesAttempted: 2, sourcesWithDocuments: 2, sourcesWithEvidence: 1, sourcesCited: 1, distinctDomains: 1, distinctAuthors: 0, unknownAuthors: 1 })
    })

    it("flags a job owned by someone other than the synthetic verification identity", () => {
        expect(verifyResearchSnapshot(snapshot(), "someone-else").issues.join(" ")).toMatch(/not the expected synthetic identity/)
    })
})

describe("verifier outcome classification", () => {
    it("maps each terminal state to a distinct exit code", () => {
        expect(resolveOutcome({ status: "COMPLETED", issues: [] }).code).toBe(VERIFY_EXIT.SUCCESS)
        expect(resolveOutcome({ status: "FAILED", failureCode: "NO_EVIDENCE", issues: [] }).code).toBe(VERIFY_EXIT.NO_EVIDENCE)
        expect(resolveOutcome({ status: "FAILED", failureCode: "VALIDATION_FAILURE", issues: [] }).code).toBe(VERIFY_EXIT.PIPELINE_FAILED)
        expect(resolveOutcome({ status: "FAILED", issues: [] }).code).toBe(VERIFY_EXIT.PIPELINE_FAILED)
        expect(resolveOutcome({ status: "CANCELLED", issues: [] }).code).toBe(VERIFY_EXIT.CANCELLED)
        expect(resolveOutcome({ status: "EXTRACTING", issues: [], timedOut: true }).code).toBe(VERIFY_EXIT.TIMEOUT)
    })

    it("separates exhausted evidence from a broken pipeline for every persisted code", () => {
        const exits = Object.fromEntries(RESEARCH_FAILURE_CODES.map(code => [code, resolveOutcome({ status: "FAILED", failureCode: code, issues: [] }).code]))
        expect(exits).toEqual({
            NO_EVIDENCE: VERIFY_EXIT.NO_EVIDENCE,
            VALIDATION_FAILURE: VERIFY_EXIT.PIPELINE_FAILED,
            BUDGET_EXHAUSTED: VERIFY_EXIT.PIPELINE_FAILED,
            PROVIDER_UNAVAILABLE: VERIFY_EXIT.PIPELINE_FAILED,
            CONFIGURATION_ERROR: VERIFY_EXIT.PIPELINE_FAILED,
        })
        // An out-of-enum code must never be read as prose and turned into exit 3.
        expect(resolveOutcome({ status: "FAILED", failureCode: "NO_EVIDENCE-ish", issues: [] }).code).toBe(VERIFY_EXIT.PIPELINE_FAILED)
    })

    it("treats a contradiction as an integrity failure even when the status looks terminal", () => {
        expect(resolveOutcome({ status: "COMPLETED", issues: ["Evidence ev-1 supporting text is not the exact substring"], }).code).toBe(VERIFY_EXIT.INTEGRITY_FAILURE)
        expect(resolveOutcome({ status: "FAILED", failureCode: "NO_EVIDENCE", issues: ["evidence rows exist"] }).code).toBe(VERIFY_EXIT.INTEGRITY_FAILURE)
    })

    it("distinguishes an all-invalid model response from legitimate empty evidence", () => {
        expect(resolveOutcome({ status: "FAILED", failureCode: "VALIDATION_FAILURE", issues: [] }).reason).toMatch(/VALIDATION_FAILURE/)
        expect(resolveOutcome({ status: "FAILED", failureCode: "NO_EVIDENCE", issues: [] }).code).not.toBe(VERIFY_EXIT.PIPELINE_FAILED)
    })
})
