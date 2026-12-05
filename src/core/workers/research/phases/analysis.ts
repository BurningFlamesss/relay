import { z } from "zod"
import { prisma } from "#/db.ts"
import { ResearchConstraintsSchema, ResearchPlanSchema } from "#/core/research/orchestration/planner.ts"
import { validateEvidenceSupport } from "#/core/research/orchestration/evidence-extractor.ts"
import { ResearchFailureError } from "#/core/research/failure.ts"
import { updateResearchPhase } from "../phase-tracker.ts"
import type { ResearchPhaseContext } from "../phase-tracker.ts"

export const EvidenceCoverageSchema = z.object({
    evidenceCount: z.number().int().positive(), documentCount: z.number().int().positive(), domainCount: z.number().int().positive(),
    coveredSubQuestions: z.array(z.string()), weakSubQuestions: z.array(z.string()), limitations: z.array(z.string()),
})

export async function runResearchAnalysis(context: ResearchPhaseContext): Promise<void> {
    const { jobId, userId } = context
    await context.assertActive()
    if (context.isDone("RESEARCH_ANALYSIS")) return
    await context.progress("RESEARCH_ANALYSIS", "Checking evidence integrity and coverage (no model call)...")
    await updateResearchPhase(jobId, "RESEARCH_ANALYSIS", "RUNNING", undefined, userId)
    const job = await prisma.researchJob.findUniqueOrThrow({ where: { id: jobId }, include: {
        evidence: { include: { document: true } }, sources: true, documents: { select: { status: true } },
    } })
    const plan = ResearchPlanSchema.parse(job.plan)
    const constraints = ResearchConstraintsSchema.parse(job.constraints ?? {})
    for (const ev of job.evidence) {
        if (ev.document.jobId !== jobId || ev.document.status !== "COMPLETED") throw new ResearchFailureError("VALIDATION_FAILURE", "Evidence document ownership/state mismatch", { evidenceId: ev.id, documentId: ev.documentId, documentStatus: ev.document.status })
        validateEvidenceSupport(ev.document.content, ev)
        if (![ev.relevance, ev.confidence].every(score => Number.isFinite(score) && score >= 0 && score <= 1)) throw new ResearchFailureError("VALIDATION_FAILURE", "Invalid evidence scores", { evidenceId: ev.id, relevance: ev.relevance, confidence: ev.confidence })
    }
    if (!job.evidence.length) throw new ResearchFailureError("NO_EVIDENCE", "Analysis found no persisted evidence for this job", { documents: job.documents.length })
    if (!job.evidence.some(ev => ev.relevance > 0 && ev.confidence > 0)) throw new ResearchFailureError("NO_EVIDENCE", "Insufficient supported evidence: every item scored zero relevance or confidence", { evidenceCount: job.evidence.length })
    const coveredSubQuestions = plan.subQuestions.filter(question => {
        const terms = question.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []
        return terms.length > 0 && job.evidence.some(ev => {
            const text = `${ev.claim} ${ev.supportingText}`.toLowerCase()
            return terms.filter(term => text.includes(term)).length >= Math.min(2, terms.length)
        })
    })
    const weakSubQuestions = plan.subQuestions.filter(q => !coveredSubQuestions.includes(q))
    const domainCount = new Set(job.evidence.map(ev => ev.document.domain)).size
    const limitations = [
        "Research used one bounded collection pass (iterationsDone=1); no iterative gap-filling was performed.",
        "Coverage is a deterministic lexical overlap heuristic, not validation that each sub-question is answered. Relevance/confidence are uncalibrated model assessments.",
        "Citation membership and exact support text are validated; semantic entailment of generated prose is not guaranteed.",
        "Crawl4AI browser DNS, redirects and subresource egress require service/network isolation; application URL checks alone cannot enforce them.",
    ]
    if (domainCount < 2) limitations.push("Evidence comes from only one domain; independent corroboration is missing.")
    if (weakSubQuestions.length) limitations.push(`Weak/uncovered sub-questions: ${weakSubQuestions.join("; ")}`)
    const failed = job.sources.filter(source => source.crawlStatus === "FAILED")
    if (failed.length) limitations.push(`${failed.length} sources failed or returned no admissible content: ${failed.map(source => source.domain).join(", ")}`)
    const unprocessed = job.documents.filter(doc => doc.status !== "COMPLETED").length
    if (unprocessed) limitations.push(`${unprocessed} documents were invalid or not extracted within the configured budget.`)
    if (constraints.region) limitations.push(`Region ${constraints.region} was used in search queries; geographic provenance is not verified.`)
    if (constraints.language || constraints.freshnessDays) limitations.push("Documents with unknown required language/date were excluded; source coverage may be reduced.")
    const output = EvidenceCoverageSchema.parse({ evidenceCount: job.evidence.length, documentCount: new Set(job.evidence.map(ev => ev.documentId)).size, domainCount, coveredSubQuestions, weakSubQuestions, limitations })
    await updateResearchPhase(jobId, "RESEARCH_ANALYSIS", "COMPLETED", { output, summary: `${output.evidenceCount} validated evidence items from ${domainCount} domains` }, userId)
    await context.phaseDone("RESEARCH_ANALYSIS", "Evidence integrity and coverage checked")
}
