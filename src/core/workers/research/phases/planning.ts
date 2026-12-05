import { prisma } from "#/db.ts"
import { createResearchPlanner, ResearchConstraintsSchema, ResearchPlanSchema } from "#/core/research/orchestration/planner.ts"
import type { ResearchPlan } from "#/core/research/types.ts"
import { loadResearchPhaseOutput, saveResearchPhase, toJson, updateResearchPhase, withActiveResearchJob } from "../phase-tracker.ts"
import type { ResearchPhaseContext } from "../phase-tracker.ts"

export async function runResearchPlanning(context: ResearchPhaseContext): Promise<ResearchPlan> {
    const { jobId, userId } = context
    await context.assertActive()
    if (context.isDone("RESEARCH_PLANNING")) return loadResearchPhaseOutput(jobId, "RESEARCH_PLANNING", ResearchPlanSchema)
    await context.progress("RESEARCH_PLANNING", "Generating research plan...")
    await updateResearchPhase(jobId, "RESEARCH_PLANNING", "RUNNING", undefined, userId)
    const job = await prisma.researchJob.findUniqueOrThrow({ where: { id: jobId } })
    const plan = await createResearchPlanner().createPlan({
        question: job.question, depth: job.depth, maxSources: job.maxSources, maxPages: job.maxPages,
        maxIterations: job.maxIterations, constraints: ResearchConstraintsSchema.parse(job.constraints ?? {}),
    }, context.assertActive)
    await withActiveResearchJob(jobId, userId, async tx => {
        await tx.researchJob.update({ where: { id: jobId }, data: { plan: toJson(plan) } })
        await saveResearchPhase(tx, jobId, "RESEARCH_PLANNING", "COMPLETED", { output: plan, summary: `${plan.searchQueries.length} queries ready` })
    })
    await context.phaseDone("RESEARCH_PLANNING", `${plan.searchQueries.length} queries ready`)
    return plan
}
