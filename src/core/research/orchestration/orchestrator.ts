import { prisma } from "#/db.ts"
import { runResearchPlanning, runResearchDiscovery, runResearchCrawling, runResearchExtraction, runResearchAnalysis, runResearchSynthesis } from "#/core/workers/research/phases/index.ts"
import { assertResearchActive, loadResearchCompletedPhases, withActiveResearchJob } from "#/core/workers/research/phase-tracker.ts"
import type { ResearchPhase, ResearchPhaseContext } from "#/core/workers/research/phase-tracker.ts"
import type { ResearchQuestion, ResearchReport, ResearchStage } from "#/core/research/types.ts"
import { SynthesisSchema } from "./synthesizer.ts"
import { createFindingScoper } from "./provenance.ts"
import { createCitationResolver } from "./citation-resolver.ts"
import { z } from "zod"

export interface OrchestratorOptions {
    maxIterations: number
    maxSources: number
    maxPages: number
    crawlConcurrency: number
    extractionConcurrency: number
    onProgress?: (stage: ResearchStage, message: string, progress?: number, data?: Record<string, unknown>) => Promise<void>
}
const stages: Record<ResearchPhase, ResearchStage> = {
    RESEARCH_PLANNING: "planning", RESEARCH_DISCOVERY: "discovering", RESEARCH_CRAWLING: "crawling",
    RESEARCH_EXTRACTION: "extracting", RESEARCH_ANALYSIS: "analyzing", RESEARCH_SYNTHESIS: "synthesizing", RESEARCH_CITATION: "synthesizing",
}

// The internal direct entry point shares the same persisted phases as the queue
// worker. Scheduling hints are retained for compatibility; DB budgets always win.
// This avoids an alternative path with global evidence IDs and unguarded completion.
export class ResearchOrchestrator {
    constructor(private jobId: string, private options: Partial<OrchestratorOptions> = {}) {}
    async execute(question: ResearchQuestion): Promise<ResearchReport> {
        const job = await prisma.researchJob.findUniqueOrThrow({ where: { id: this.jobId } })
        if (job.question !== question.question || job.depth !== question.depth) throw new Error("Research request differs from persisted job")
        if (job.status !== "COMPLETED") {
            await assertResearchActive(job.id, job.userId)
            const completed = await loadResearchCompletedPhases(job.id)
            const context: ResearchPhaseContext = {
                jobId: job.id, userId: job.userId, isDone: phase => completed.has(phase),
                assertActive: async () => { await assertResearchActive(job.id, job.userId) },
                progress: async (phase, message) => {
                    const status = z.enum(["PLANNING", "DISCOVERING", "CRAWLING", "EXTRACTING", "ANALYZING", "SYNTHESIZING"]).parse(stages[phase].toUpperCase())
                    await withActiveResearchJob(job.id, job.userId, tx => tx.researchJob.update({ where: { id: job.id }, data: { status, currentStage: stages[phase], errorMessage: null } }))
                    await this.options.onProgress?.(stages[phase], message)
                },
                phaseDone: async (phase, message) => { await this.options.onProgress?.(stages[phase], message) },
            }
            const plan = await runResearchPlanning(context)
            await runResearchDiscovery(context, plan)
            await runResearchCrawling(context)
            await runResearchExtraction(context)
            await runResearchAnalysis(context)
            await runResearchSynthesis(context)
        }
        const report = await prisma.researchReport.findUniqueOrThrow({ where: { jobId: job.id } })
        const findings = await prisma.researchFinding.findMany({ where: { jobId: job.id }, orderBy: { order: "asc" } })
        // Attribution comes from the evidence rows the finding cites, never from the
        // finding text: a rebuilt report must scope a claim exactly as it was scoped live.
        const [evidence, storedDocs] = await Promise.all([
            prisma.evidence.findMany({ where: { jobId: job.id }, select: { id: true, documentId: true, evidenceType: true } }),
            prisma.researchDocument.findMany({ where: { jobId: job.id }, select: { id: true, url: true, domain: true, title: true, metadata: true } }),
        ])
        const scopeFinding = createFindingScoper(evidence, storedDocs.map(doc => ({ ...doc, metadata: doc.metadata as Record<string, unknown> | null })))
        return {
            ...SynthesisSchema.parse(report), id: report.id,
            keyFindings: findings.map(finding => ({ ...finding, ...scopeFinding(finding), confidence: z.enum(["high", "medium", "low"]).parse(finding.confidence), category: finding.category ?? undefined })),
            sources: await createCitationResolver().getSourceReferences(job.id),
            wordCount: report.wordCount, readingTimeMinutes: report.readingTimeMinutes, createdAt: report.createdAt,
        }
    }
}
export function createResearchOrchestrator(jobId: string, options?: Partial<OrchestratorOptions>): ResearchOrchestrator { return new ResearchOrchestrator(jobId, options) }
