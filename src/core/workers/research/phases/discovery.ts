import { prisma } from "#/db.ts"
import { createHash } from "node:crypto"
import { discoverSources } from "#/core/research/source-registry.ts"
import { ResearchConstraintsSchema } from "#/core/research/orchestration/planner.ts"
import { ResearchFailureError } from "#/core/research/failure.ts"
import type { ResearchPlan } from "#/core/research/types.ts"
import { saveResearchPhase, toJson, updateResearchPhase, withActiveResearchJob } from "../phase-tracker.ts"
import type { ResearchPhaseContext } from "../phase-tracker.ts"

export async function runResearchDiscovery(context: ResearchPhaseContext, plan: ResearchPlan): Promise<void> {
    const { jobId, userId } = context
    await context.assertActive()
    if (context.isDone("RESEARCH_DISCOVERY")) return
    await context.progress("RESEARCH_DISCOVERY", "Discovering relevant sources...")
    await updateResearchPhase(jobId, "RESEARCH_DISCOVERY", "RUNNING", undefined, userId)
    const job = await prisma.researchJob.findUniqueOrThrow({ where: { id: jobId } })
    const constraints = ResearchConstraintsSchema.parse(job.constraints ?? {})
    const discovery = await discoverSources(plan, { maxSources: job.maxSources, constraints: { ...constraints, preferredSources: constraints.preferredSources ?? plan.preferredSources } })
    if (!discovery.sources.length) throw new ResearchFailureError("CONFIGURATION_ERROR", "No sources satisfy the research constraints", { totalCandidates: discovery.totalCandidates, duplicateCount: discovery.duplicateCount })
    await withActiveResearchJob(jobId, userId, async tx => {
        const provenance = new Map((discovery.queryProvenance ?? []).map(row => [row.registryId, row]))
        const assignments: { sourceId: string; bestQuery: string; queries: string[]; selection: "category" | "category-fallback" }[] = []
        for (const source of discovery.sources) {
            const id = `src-${createHash("sha256").update(JSON.stringify([jobId, source.id])).digest("hex")}`
            const data = {
                name: source.name, domain: source.domain, url: source.url, category: source.category,
                priority: source.priority, sourceType: source.sourceType, enabled: source.enabled,
                ...(source.crawlPolicy && { crawlPolicy: toJson(source.crawlPolicy) }),
                relevanceScore: source.relevanceScore, authorityScore: source.authorityScore, freshnessScore: source.freshnessScore,
            }
            await tx.researchSource.upsert({ where: { id }, create: { id, jobId, ...data }, update: data })
            const row = provenance.get(source.id)
            assignments.push({ sourceId: id, bestQuery: row?.bestQuery ?? "", queries: row?.queries ?? [], selection: row?.selection ?? "category" })
        }
        await saveResearchPhase(tx, jobId, "RESEARCH_DISCOVERY", "COMPLETED", {
            output: { assignments },
            summary: `${discovery.sources.length} sources selected`,
        })
    })
    await context.phaseDone("RESEARCH_DISCOVERY", `${discovery.sources.length} sources selected`)
}
