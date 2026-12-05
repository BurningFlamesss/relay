import { aiQueueEvents, enqueueAITask } from "#/core/queues.ts";
import { AI_CALL_TIMEOUT_MS  } from "#/core/types.ts";
import type {ClusterLabelingResult} from "#/core/types.ts";
import { prisma } from "#/db.ts";
import type { PhaseContext } from "../context";
import { loadPhaseOutput, updatePhase } from "../phase-tracker";
import { ClusteringSchema } from "../../ai/tasks/cluster-labelling";
import { UnrecoverableError } from "bullmq";

export async function runClustering(context: PhaseContext): Promise<ClusterLabelingResult> {
    const { jobId, isDone } = context

    if (isDone("PROBLEM_CLUSTER_SYNTHESIS")) {
        return loadPhaseOutput(jobId, "PROBLEM_CLUSTER_SYNTHESIS", ClusteringSchema)
    }

    await context.progress("PROBLEM_CLUSTER_SYNTHESIS", "Clustering and labelling problems...")
    await updatePhase(jobId, "PROBLEM_CLUSTER_SYNTHESIS", "RUNNING")

    await prisma.analysisJob.update({
        where: {
            id: jobId
        },
        data: {
            currentPhase: "PROBLEM_CLUSTER_SYNTHESIS"
        }
    })

    const signals = await prisma.signal.findMany({
        where: {
            jobId
        },
        select: {
            id: true,
            quote: true,
            source: true,
            authorType: true,
            intentLabel: true,
            intensityScore: true,
            isDemandSignal: true,
            publishedAt: true,
            url: true,
            clusterId: true
        }
    })

    // TODO: Restore semantic clustering, persisted clusters and real signal
    // membership. AI labels alone must not invent the missing cluster rows.
    if (signals.length === 0 || signals.some(signal => signal.clusterId === null)) {
        const errorMessage = "Original problem clustering not available; persisted evidence clusters and signal membership restoration are pending."
        await updatePhase(jobId, "PROBLEM_CLUSTER_SYNTHESIS", "FAILED", { errorMessage })
        throw new UnrecoverableError(errorMessage)
    }

    const aiJob = await enqueueAITask({
        jobId,
        task: "CLUSTER_LABELING",
        payload: {
            signals, topN: 5
        }
    })

    const result = ClusteringSchema.parse(await aiJob.waitUntilFinished(aiQueueEvents, AI_CALL_TIMEOUT_MS))
    const existingClusterIds = new Set(signals.map(signal => signal.clusterId))
    if (result.clusters.length === 0 || result.clusters.some(cluster => !existingClusterIds.has(cluster.clusterId))) {
        throw new UnrecoverableError(`Clustering returned missing or unknown evidence clusters for job ${jobId}`)
    }

    await prisma.$transaction(async (transaction) => {
        await Promise.all(result.clusters.map(async (cluster) => {
            const isTop = cluster.clusterId === result.clusters[0].clusterId
            const existing = await transaction.ideaCandidate.findFirst({
                where: { jobId, clusterId: cluster.clusterId },
                select: { id: true }
            })
            const candidateId = existing?.id ?? `candidate-${cluster.clusterId}`

            return Promise.all([
                transaction.signalCluster.update({
                    where: {
                        id: cluster.clusterId,
                        jobId
                    },
                    data: {
                        label: cluster.label,
                        personaSketches: cluster.personaSketches,
                        failedWorkarounds: cluster.failedWorkarounds,
                        evidenceChain: cluster.evidenceChain,
                        demandSignalCount: cluster.demandSignalCount,
                        compositeScore: cluster.compositeScore
                    }
                }),
                transaction.ideaCandidate.upsert({
                    where: {
                        id: candidateId,
                        jobId
                    },
                    create: {
                        id: candidateId,
                        jobId,
                        clusterId: cluster.clusterId,
                        problemLabel: cluster.label,
                        problemSummary: "",
                        targetPersona: cluster.personaSketches[0]?.description,
                        status: isTop ? "ACTIVE" : "STASHED",
                        stashedByUserId: isTop ? undefined : context.userId,
                        stashedAt: isTop ? undefined : new Date()
                    },
                    update: {
                        problemLabel: cluster.label,
                        status: isTop ? "ACTIVE" : "STASHED"
                    }
                })
            ])
        }))
    })

    await updatePhase(jobId, "PROBLEM_CLUSTER_SYNTHESIS", "COMPLETED", {
        output: result,
        summary: `Labelled ${result.clusters.length} clusters`
    })

    await context.phaseDone("PROBLEM_CLUSTER_SYNTHESIS", `${result.clusters.length} clusters`)

    return result
}