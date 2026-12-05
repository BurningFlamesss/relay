import { afterEach, describe, expect, it, vi } from "vitest"
import { ModelRouter } from "../model-router.ts"
import { EvidenceExtractor } from "./evidence-extractor.ts"
import { ResearchSynthesizer } from "./synthesizer.ts"
import { ResearchPlanner } from "./planner.ts"
import type { ResearchDocument, ResearchPlan, Evidence } from "../types.ts"

vi.hoisted(() => Object.assign(process.env, {
    DATABASE_URL: "postgresql://fixture:fixture@127.0.0.1:5432/fixture", BETTER_AUTH_URL: "http://localhost:3000",
    BETTER_AUTH_SECRET: "fixture-secret-not-for-production-0000", REDIS_CONNECTION_STRING: "redis://127.0.0.1:6379",
}))

const content = "Researchers observed lower latency in the controlled experiment. The study does not establish long term reliability."
const document: ResearchDocument = { id: "doc-job-a", sourceId: "source-a", url: "https://example.org/study", domain: "example.org", content, headings: [], wordCount: 18, contentHash: "job-scoped", metadata: {}, status: "COMPLETED", crawledAt: new Date() }
const plan: ResearchPlan = { question: "What did the controlled experiment establish?", intent: "factual inquiry", subQuestions: ["What was observed?"], searchQueries: [{ query: "controlled experiment", intent: "factual", priority: 5, expectedSourceTypes: ["RESEARCH"] }], sourceCategories: ["RESEARCH"], preferredSources: [], freshnessRequirement: "any", depth: "QUICK", estimatedSources: 2, estimatedIterations: 1 }
const extracted = { claim: "Latency was lower in the experiment", supportingText: "Researchers observed lower latency in the controlled experiment.", evidenceType: "DIRECT_QUOTE" as const, relevance: 0.8, confidence: 0.7 }
const evidence: Evidence = { id: "doc-job-a-ev-0", documentId: document.id, ...extracted, citations: [] }
function model(value: unknown) {
    const router = new ModelRouter({ fallbackEnabled: false, retryDelayMs: 0 })
    vi.spyOn(router.getProvider(), "complete").mockResolvedValue({ content: JSON.stringify(value), model: "fixture", finishReason: "stop", cached: false })
    return router
}
function synthesis() {
    return { title: "Controlled experiment", executiveSummary: "The controlled experiment observed lower latency but does not establish long term reliability.", keyFindings: [{ claim: extracted.claim, explanation: "The supplied experiment reports a reduction in latency.", evidenceIds: [evidence.id], confidence: "medium" }], detailedAnalysis: [{ heading: "Latency", content: "Observed lower latency", evidenceIds: [evidence.id], subSections: [{ heading: "Scope", content: "Controlled experiment only", evidenceIds: [evidence.id] }] }], disagreements: [], limitations: ["Single experiment"], conclusion: "The experiment supports lower latency only within its controlled conditions, not long term reliability." }
}
afterEach(() => vi.restoreAllMocks())
describe("provider evidence grounding contracts", () => {
    it("passes activity guards through planning, extraction and synthesis", async () => {
        const router = model({})
        const stopped = new Error("Research cancelled")
        const assertActive = async () => { throw stopped }
        await expect(new ResearchPlanner(router).createPlan({ question: plan.question, depth: "QUICK" }, assertActive)).rejects.toBe(stopped)
        await expect(new EvidenceExtractor(router).extractEvidence(document, plan, {}, assertActive)).rejects.toBe(stopped)
        await expect(new ResearchSynthesizer(router).synthesize(plan, [document], [evidence], [], assertActive)).rejects.toBe(stopped)
        expect(router.getProvider().complete).not.toHaveBeenCalled()
    })
    it("drops fabricated support instead of manufacturing fallback quotes", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
        const result = await new EvidenceExtractor(model({ evidence: [{ ...extracted, supportingText: "Invented customers paid millions for this product." }] })).extractEvidence(document, plan)
        expect(result.evidence).toEqual([])
        expect(result.rejected).toEqual([{ index: 0, reasonCode: "SUPPORT_NOT_IN_TEXT", detail: expect.stringContaining("do not match the normalized document") }])
        expect(result.itemCount).toBe(1)
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("Dropped ungrounded item"))
    })
    it("keeps grounded items when a sibling quote is invalid", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {})
        const fabricated = { ...extracted, claim: "Fabricated customers paid millions", supportingText: "Invented customers paid millions for this product." }
        const result = await new EvidenceExtractor(model({ evidence: [fabricated, extracted] })).extractEvidence(document, plan)
        expect(result.evidence).toHaveLength(1)
        expect(result.evidence[0].supportingText).toBe(extracted.supportingText)
        expect(result.rejected.map(row => row.reasonCode)).toEqual(["SUPPORT_NOT_IN_TEXT"])
    })
    it("validates each item separately so one malformed item cannot discard the batch", async () => {
        const result = await new EvidenceExtractor(model({ evidence: [{ claim: "too short" }, extracted] })).extractEvidence(document, plan)
        expect(result.evidence).toHaveLength(1)
        expect(result.rejected[0]).toMatchObject({ index: 0, reasonCode: "SCHEMA_INVALID" })
    })
    it("reports a malformed envelope instead of failing the document", async () => {
        expect(await new EvidenceExtractor(model({ evidence: "not a list" })).extractEvidence(document, plan)).toMatchObject({
            evidence: [], itemCount: 0, rejected: [{ index: -1, reasonCode: "SCHEMA_INVALID" }],
        })
    })
    it("counts the same grounded span reported twice as one item", async () => {
        const result = await new EvidenceExtractor(model({ evidence: [extracted, extracted] })).extractEvidence(document, plan)
        expect(result.evidence).toHaveLength(1)
        expect(result.rejected[0]).toMatchObject({ index: 1, reasonCode: "DUPLICATE" })
    })
    it.each([{ startOffset: 0.5 }, { endOffset: 10000 }, { startOffset: 1, endOffset: 62 }])("ignores unreliable model offsets %j", async offsets => {
        const [ev] = (await new EvidenceExtractor(model({ evidence: [{ ...extracted, ...offsets }] })).extractEvidence(document, plan)).evidence
        expect(ev.startOffset).toBe(0)
        expect(ev.endOffset).toBe(extracted.supportingText.length)
    })
    it("derives exact bounded offsets and stable document-scoped IDs", async () => {
        const extractor = new EvidenceExtractor(model({ evidence: [extracted] }))
        const first = (await extractor.extractEvidence(document, plan)).evidence
        expect(first).toEqual((await extractor.extractEvidence(document, plan)).evidence)
        expect(first[0].startOffset).toBe(0)
        expect(document.content.slice(first[0].startOffset, first[0].endOffset)).toBe(extracted.supportingText)
        const other = (await extractor.extractEvidence({ ...document, id: "doc-job-b" }, plan)).evidence
        expect(other[0].id).not.toBe(first[0].id)
    })
    it("keeps empty extraction explicit", async () => {
        const result = await new EvidenceExtractor(model({ evidence: [] })).extractEvidence(document, plan)
        expect(result.evidence).toEqual([])
        expect(result).toMatchObject({ itemCount: 0, rejected: [], truncated: false })
    })
    it("marks evidence trimmed by the per-document limit", async () => {
        const spans = [content, content.slice(0, 34), content.slice(63)]
        const many = spans.map((supportingText, index) => ({ ...extracted, claim: `Claim number ${index} about the experiment`, supportingText }))
        const result = await new EvidenceExtractor(model({ evidence: many })).extractEvidence(document, plan, { maxEvidencePerDoc: 2 })
        expect(result.evidence).toHaveLength(2)
        expect(result.truncated).toBe(true)
        expect(result.itemCount).toBe(3)
    })
    it.each(["finding", "section", "subsection", "disagreement"])("rejects unknown %s IDs", async where => {
        const draft = synthesis()
        if (where === "finding") draft.keyFindings[0].evidenceIds = ["other-job-evidence"]
        if (where === "section") draft.detailedAnalysis[0].evidenceIds = ["other-job-evidence"]
        if (where === "subsection") draft.detailedAnalysis[0].subSections[0].evidenceIds = ["other-job-evidence"]
        const value = where === "disagreement" ? { ...draft, disagreements: [{ topic: "Latency", positions: [{ claim: "Faster", evidenceIds: [evidence.id], sourceCount: 1, confidence: "low" }, { claim: "Slower", evidenceIds: ["unknown"], sourceCount: 1, confidence: "low" }] }] } : draft
        await expect(new ResearchSynthesizer(model(value)).synthesize(plan, [document], [evidence], [])).rejects.toThrow(/unknown|unsupported/)
    })
    it("rejects unsupported empty references", async () => {
        const draft = synthesis(); draft.keyFindings[0].evidenceIds = []
        await expect(new ResearchSynthesizer(model(draft)).synthesize(plan, [document], [evidence], [])).rejects.toThrow()
    })
    it("produces stable findings and never invents constant source quality", async () => {
        const synthesizer = new ResearchSynthesizer(model(synthesis()))
        const sources = [{ id: "source-a", name: "Study", url: document.url, domain: document.domain, category: "RESEARCH" as const }]
        const first = await synthesizer.synthesize(plan, [document], [evidence], sources)
        const retry = await synthesizer.synthesize(plan, [document], [evidence], sources)
        expect(first.keyFindings).toEqual(retry.keyFindings)
        expect(first.sources[0]).toMatchObject({ authorityScore: null, freshnessScore: null, relevanceScore: 0.8 })
    })
    it("normalizes provider-name source categories instead of failing the plan", async () => {
        const router = model({
            ...plan,
            searchQueries: [{ query: "docker build slow", intent: "technical", priority: 5, expectedSourceTypes: ["GITHUB", "dev-to", "stack overflow", "MYSTERY_SOURCE"] }],
            sourceCategories: ["github", "STACK_OVERFLOW", "UNKNOWN"],
        })
        const result = await new ResearchPlanner(router).createPlan({ question: plan.question, depth: "QUICK" })
        // Aliases must land on the category the source registry files each provider
        // under, or the registry's category filter would drop the source it names.
        expect(result.searchQueries[0].expectedSourceTypes).toEqual(["TECHNICAL", "TECHNICAL", "TECHNICAL", "COMMUNITY"])
        expect(result.sourceCategories).toEqual(["TECHNICAL", "COMMUNITY"])
    })
    it("rejects malformed plans; retains DB question, depth and bounded estimates", async () => {
        await expect(new ResearchPlanner(model({ searchQueries: [] })).createPlan({ question: plan.question, depth: "QUICK" })).rejects.toThrow()
        const router = model({ ...plan, question: "wrong", depth: "DEEP", estimatedSources: 50, estimatedIterations: 5 })
        const request = { question: plan.question, depth: "QUICK" as const, maxSources: 1, maxPages: 2, maxIterations: 3, constraints: { excludedDomains: ["excluded.example"], region: "Europe" } }
        const result = await new ResearchPlanner(router).createPlan(request)
        expect(result).toMatchObject({ question: plan.question, depth: "QUICK", estimatedSources: 1, estimatedIterations: 1 })
        expect(vi.mocked(router.getProvider().complete).mock.calls[0][0].messages[1].content).toContain("excluded.example")
    })
    it("derives attribution and corroboration instead of trusting the model's framing", async () => {
        const comment = { ...document, metadata: { contentKind: "comment" } }
        const report = await new ResearchSynthesizer(model(synthesis())).synthesize(plan, [comment], [evidence], [])
        expect(report.keyFindings[0]).toMatchObject({ attribution: "FIRST_HAND_REPORT", corroboration: { documents: 1, domains: 1 }, scopeWarning: undefined })
        const unclassified = await new ResearchSynthesizer(model(synthesis())).synthesize(plan, [document], [evidence], [])
        expect(unclassified.keyFindings[0].attribution).toBe("THIRD_PARTY_ESTIMATE")
    })
    it("qualifies a single-source finding that claims a pattern", async () => {
        const draft = synthesis()
        draft.keyFindings[0].claim = "Developers report slow Docker builds"
        draft.keyFindings[0].explanation = "Many developers say builds are slow on laptops."
        const report = await new ResearchSynthesizer(model(draft)).synthesize(plan, [document], [evidence], [])
        expect(report.keyFindings[0].scopeWarning).toBe("SINGLE_ORIGIN")
        expect(report.keyFindings[0].explanation).toContain("single report rather than a pattern across sources")
        expect(report.limitations.join(" ")).toContain("wording implied a pattern")
    })
    it("separates searched, collected, evidence-bearing and cited sources", async () => {
        const sources = [
            { id: "source-a", name: "Study", url: document.url, domain: document.domain, category: "RESEARCH" as const },
            { id: "source-b", name: "Collected but empty", url: "https://other.example/thread", domain: "other.example", category: "COMMUNITY" as const },
            { id: "source-c", name: "Never collected", url: "https://third.example/thread", domain: "third.example", category: "COMMUNITY" as const },
        ]
        const collected: ResearchDocument = { ...document, id: "doc-b", sourceId: "source-b", url: "https://other.example/thread", domain: "other.example" }
        const report = await new ResearchSynthesizer(model(synthesis())).synthesize(plan, [document, collected], [evidence], sources)
        expect(report.sources.map(row => [row.id, row.wasSearched, row.wasCollected, row.wasEvidenceBearing, row.wasCited]))
            .toEqual([["source-a", true, true, true, true], ["source-b", true, true, false, false], ["source-c", true, false, false, false]])
    })
    it("supplies evidence by document coverage and discloses the cap", async () => {
        const docs: ResearchDocument[] = Array.from({ length: 3 }, (_, index) => ({ ...document, id: `doc-${index}`, sourceId: `source-${index}`, domain: `d${index}.example`, url: `https://d${index}.example/post` }))
        const many: Evidence[] = docs.flatMap((doc, d) => Array.from({ length: 20 }, (_, i) => ({ ...evidence, id: `doc-${d}-ev-${i}`, documentId: doc.id })))
        const draft = synthesis()
        draft.keyFindings[0].evidenceIds = ["doc-0-ev-0"]
        draft.detailedAnalysis[0].evidenceIds = ["doc-0-ev-0"]
        draft.detailedAnalysis[0].subSections = [{ heading: "Scope", content: "One experiment's conditions", evidenceIds: ["doc-0-ev-0"] }]
        const report = await new ResearchSynthesizer(model(draft)).synthesize(plan, docs, many, [])
        expect(report.limitations.join(" ")).toContain("50 of 60 persisted evidence items, covering 3 of 3 evidence-bearing documents")
        expect(report.keyFindings[0].corroboration).toEqual({ documents: 1, domains: 1 })
    })
})
