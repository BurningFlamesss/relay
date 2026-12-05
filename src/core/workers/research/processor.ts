import type { ResearchJobData } from "#/core/queues.ts"
import type { Job } from "bullmq"
import { UnrecoverableError } from "bullmq"
import { prisma } from "#/db.ts"
import { publishProgress } from "#/core/redis.ts"
import { assertResearchActive, loadResearchCompletedPhases, ResearchStoppedError, updateResearchPhase, withActiveResearchJob } from "./phase-tracker.ts"
import type { ResearchPhase, ResearchPhaseContext } from "./phase-tracker.ts"
import { classifyResearchFailure } from "./failure.ts"
import { withInferenceScope } from "#/core/telemetry/invocation.ts"
import { runResearchPlanning, runResearchDiscovery, runResearchCrawling, runResearchExtraction, runResearchAnalysis, runResearchSynthesis } from "./phases/index.ts"

const stages = {
    RESEARCH_PLANNING: "PLANNING", RESEARCH_DISCOVERY: "DISCOVERING", RESEARCH_CRAWLING: "CRAWLING",
    RESEARCH_EXTRACTION: "EXTRACTING", RESEARCH_ANALYSIS: "ANALYZING", RESEARCH_SYNTHESIS: "SYNTHESIZING", RESEARCH_CITATION: "SYNTHESIZING",
} as const

export async function processResearchJob(job: Job<ResearchJobData>): Promise<void> {
    const { jobId, userId } = job.data
    const stored = await prisma.researchJob.findFirst({ where: { id: jobId, userId }, include: { report: { select: { id: true } } } })
    if (!stored) throw new Error("Research job not found for owner")
    if (stored.status === "CANCELLED" || stored.status === "FAILED") return
    if (stored.status === "COMPLETED") {
        if (!stored.report) throw new Error("Completed research has no report")
        return
    }
    let completed = await loadResearchCompletedPhases(jobId)
    let current: ResearchPhase | undefined
    const context: ResearchPhaseContext = {
        jobId, userId, job,
        isDone: phase => completed.has(phase),
        assertActive: async () => { await assertResearchActive(jobId, userId) },
        progress: async (phase, message) => {
            current = phase
            await withActiveResearchJob(jobId, userId, tx => tx.researchJob.update({
                where: { id: jobId }, data: { status: stages[phase], currentStage: stages[phase].toLowerCase(), errorMessage: null },
            }))
            await job.updateProgress({ phase, message })
            await publishProgress({ type: "PHASE_START", jobId, phase, message, timestamp: Date.now() })
        },
        phaseDone: async (phase, message) => {
            await publishProgress({ type: "PHASE_COMPLETE", jobId, phase, message, timestamp: Date.now() })
        },
    }
    const checkpoint = async () => {
        await context.assertActive()
        completed = await loadResearchCompletedPhases(jobId)
    }
    // Inference telemetry is attributed by phase, so each phase runs in its own scope.
    const inScope = <T>(phase: ResearchPhase, run: () => Promise<T>) => withInferenceScope({ researchJobId: jobId, phase }, run)
    try {
        await checkpoint()
        const plan = await inScope("RESEARCH_PLANNING", () => runResearchPlanning(context))
        await checkpoint()
        await inScope("RESEARCH_DISCOVERY", () => runResearchDiscovery(context, plan))
        await checkpoint()
        await inScope("RESEARCH_CRAWLING", () => runResearchCrawling(context))
        await checkpoint()
        await inScope("RESEARCH_EXTRACTION", () => runResearchExtraction(context))
        await checkpoint()
        await inScope("RESEARCH_ANALYSIS", () => runResearchAnalysis(context))
        await checkpoint()
        await inScope("RESEARCH_SYNTHESIS", () => runResearchSynthesis(context))
        const finished = await prisma.researchJob.findFirst({ where: { id: jobId, userId, status: "COMPLETED", report: { isNot: null } } })
        if (!finished) throw new Error("Research did not persist a completed report")
        await publishProgress({ type: "DONE", jobId, message: "Research completed (one collection pass)", timestamp: Date.now() })
    } catch (error) {
        if (error instanceof ResearchStoppedError) return
        // This is an attempt failure, not a terminal job failure. BullMQ owns retry exhaustion.
        if (current) {
            try {
                await updateResearchPhase(jobId, current, "FAILED", { errorMessage: error instanceof Error ? error.message : "Research attempt failed" }, userId)
            } catch (stateError) {
                if (stateError instanceof ResearchStoppedError) return
                throw stateError
            }
        }
        // A classified configuration failure repeats identically on every attempt, so
        // retrying it would re-spend provider requests for a result we already know.
        if (classifyResearchFailure(error) === "CONFIGURATION_ERROR") {
            throw Object.assign(new UnrecoverableError(error instanceof Error ? error.message : "Research configuration error"), { cause: error })
        }
        throw error
    }
}
