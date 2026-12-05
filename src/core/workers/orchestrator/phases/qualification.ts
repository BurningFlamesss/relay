import { aiQueueEvents, enqueueAITask } from "#/core/queues.ts";
import { AI_CALL_TIMEOUT_MS  } from "#/core/types.ts";
import { UnrecoverableError } from "bullmq";
import type {ClusterLabelingResult} from "#/core/types.ts";
import type { PhaseContext } from "../context";
import { updatePhase } from "../phase-tracker";

export async function runOpportunityQualification(context: PhaseContext, clusterResult: ClusterLabelingResult, isDone: PhaseContext["isDone"]): Promise<void> {
    if (isDone("OPPORTUNITY_QUALIFICATION")) {
        return
    }

    await updatePhase(context.jobId, "OPPORTUNITY_QUALIFICATION", "RUNNING")

    const topClusters = clusterResult.clusters.slice(0, 3)

    // TODO: Spawn scraper jobs for trend data
    // TODO: Call AI

    const whyNowJob = await enqueueAITask({
        jobId: context.jobId,
        task: "WHY_NOW",
        payload: {
            topClusters: topClusters.map(cluster => ({
                label: cluster.label,
                evidenceChain: cluster.evidenceChain
            })),
            instruction: "Identify the recent regulation, platform shift, or technology chnage that makes this problem newly solvable or more acute. Ground every claim in the evidence."
        }
    })

    await whyNowJob.waitUntilFinished(aiQueueEvents, AI_CALL_TIMEOUT_MS)

    // TODO: Persist whyNow to IdeaCandidate

    const errorMessage = "Original opportunity qualification is incomplete; evidence collection and candidate persistence restoration are pending."
    await updatePhase(context.jobId, "OPPORTUNITY_QUALIFICATION", "FAILED", { errorMessage })
    throw new UnrecoverableError(errorMessage)
}

export async function runCompetitiveDeepDive(context: PhaseContext, clusterResult: ClusterLabelingResult, isDone: PhaseContext["isDone"]): Promise<void> {
    if (isDone("COMPETITIVE_DEEP_DIVE")) {
        return
    }

    await updatePhase(context.jobId, "COMPETITIVE_DEEP_DIVE", "RUNNING")

    // TODO: Spawn competitor scraper jobs

    const competitorJob = await enqueueAITask({
        jobId: context.jobId,
        task: "COMPETITOR_ANALYSIS",
        payload: {
            topClusterLabel: clusterResult.clusters[0]?.label ?? "",
            instruction: "Map competitor weaknesses, unbuilt feature requests, and dead competitor lessons. Ground every claim in the evidence."
        }
    })

    await competitorJob.waitUntilFinished(aiQueueEvents, AI_CALL_TIMEOUT_MS)

    // TODO: Persist to IdeaCandidate

    const errorMessage = "Original competitive analysis is incomplete; evidence collection and candidate persistence restoration are pending."
    await updatePhase(context.jobId, "COMPETITIVE_DEEP_DIVE", "FAILED", { errorMessage })
    throw new UnrecoverableError(errorMessage)

}