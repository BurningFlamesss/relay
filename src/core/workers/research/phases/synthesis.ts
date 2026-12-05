import { prisma } from "#/db.ts"
import { createResearchSynthesizer, SYNTHESIS_EVIDENCE_LIMIT } from "#/core/research/orchestration/synthesizer.ts"
import { createCitationResolver } from "#/core/research/orchestration/citation-resolver.ts"
import { mapStoredDocument } from "#/core/research/orchestration/normalizer.ts"
import { ResearchPlanSchema } from "#/core/research/orchestration/planner.ts"
import { selectSynthesisEvidence } from "#/core/research/orchestration/provenance.ts"
import { EvidenceCoverageSchema } from "./analysis.ts"
import { ResearchFailureError } from "#/core/research/failure.ts"
import { loadResearchPhaseOutput, saveResearchPhase, toJson, updateResearchPhase, withActiveResearchJob } from "../phase-tracker.ts"
import type { ResearchPhaseContext } from "../phase-tracker.ts"

export async function runResearchSynthesis(context: ResearchPhaseContext): Promise<void> {
    const { jobId, userId } = context
    await context.assertActive()
    if (context.isDone("RESEARCH_SYNTHESIS")) throw new ResearchFailureError("VALIDATION_FAILURE", "Synthesis checkpoint exists without terminal completion", { jobId })
    await context.progress("RESEARCH_SYNTHESIS", "Synthesizing an evidence-grounded report...")
    await updateResearchPhase(jobId, "RESEARCH_SYNTHESIS", "RUNNING", undefined, userId)
    const job = await prisma.researchJob.findUniqueOrThrow({ where: { id: jobId } })
    const storedDocs = await prisma.researchDocument.findMany({ where: { jobId } })
    const storedEvidence = await prisma.evidence.findMany({ where: { jobId }, orderBy: { id: "asc" } })
    if (!storedDocs.length || !storedEvidence.length) throw new ResearchFailureError("NO_EVIDENCE", "Insufficient data for synthesis", { documents: storedDocs.length, evidence: storedEvidence.length })
    const coverage = await loadResearchPhaseOutput(jobId, "RESEARCH_ANALYSIS", EvidenceCoverageSchema)
    const plan = ResearchPlanSchema.parse(job.plan)
    const documents = storedDocs.map(mapStoredDocument)
    const evidence = storedEvidence.map(ev => ({ ...ev, location: ev.location ?? undefined, startOffset: ev.startOffset ?? undefined, endOffset: ev.endOffset ?? undefined, citations: [] }))
    const resolver = createCitationResolver()
    const sourceRefs = await resolver.getSourceReferences(jobId)
    const report = await createResearchSynthesizer().synthesize(plan, documents, evidence, sourceRefs, context.assertActive)
    report.id = `report-${jobId}`
    report.keyFindings = report.keyFindings.map((finding, index) => ({ ...finding, id: `finding-${jobId}-${index}` }))
    report.limitations = [...new Set([...report.limitations, ...coverage.limitations])]
    const domainByDoc = new Map(documents.map(doc => [doc.id, doc.domain]))
    const evidenceSelection = selectSynthesisEvidence(evidence.map(ev => ({ id: ev.id, documentId: ev.documentId, relevance: ev.relevance, domain: domainByDoc.get(ev.documentId) })), SYNTHESIS_EVIDENCE_LIMIT)
    const citations = await resolver.resolveCitations(evidence, documents)
    await withActiveResearchJob(jobId, userId, async tx => {
        // Related outputs and terminal success commit together, after the cancellation lock.
        await tx.citation.deleteMany({ where: { evidence: { jobId } } })
        if (citations.length) await tx.citation.createMany({ data: citations.map(({ documentId: _documentId, ...citation }) => citation) })
        await tx.researchFinding.deleteMany({ where: { jobId } })
        // Attribution is derived per run, so only the persisted columns are written; the
        // report JSON keeps the scoped form the reader shows.
        await tx.researchFinding.createMany({ data: report.keyFindings.map(({ id, claim, explanation, evidenceIds, confidence, category }, order) => ({ id, jobId, order, claim, explanation, evidenceIds, confidence, category: category ?? null })) })
        const data = {
            title: report.title, executiveSummary: report.executiveSummary, keyFindings: toJson(report.keyFindings),
            detailedAnalysis: toJson(report.detailedAnalysis), disagreements: toJson(report.disagreements),
            limitations: report.limitations, conclusion: report.conclusion, sources: toJson(report.sources),
            wordCount: report.wordCount, readingTimeMinutes: report.readingTimeMinutes,
        }
        await tx.researchReport.upsert({ where: { jobId }, create: { id: report.id, jobId, ...data }, update: data })
        await saveResearchPhase(tx, jobId, "RESEARCH_SYNTHESIS", "COMPLETED", { output: { evidenceSelection }, summary: `${report.keyFindings.length} persisted findings, ${report.wordCount} words` })
        await tx.researchJob.update({ where: { id: jobId }, data: { status: "COMPLETED", currentStage: "completed", completedAt: new Date(), iterationsDone: 1, errorMessage: null } })
    })
    await context.phaseDone("RESEARCH_SYNTHESIS", "Report, findings and citations persisted")
}
