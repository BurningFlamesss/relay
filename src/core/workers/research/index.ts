import { getWorkerConnection, publishProgress } from "#/core/redis.ts"
import type { ResearchJobData } from "#/core/queues.ts"
import { cpus } from "node:os"
import { processResearchJob } from "./processor.ts"
import type { Job} from "bullmq";
import { Worker } from "bullmq"
import { dlQueue } from "#/core/queues.ts"
import { prisma } from "#/db.ts"
import { activeResearchStatuses, isTerminalResearchFailure } from "./phase-tracker.ts"
import { classifyResearchFailure } from "./failure.ts"

export async function handleResearchFailure(job: Job<ResearchJobData> | undefined, error: Error): Promise<void> {
    if (!job || !isTerminalResearchFailure(job, error)) return
    const failureCode = classifyResearchFailure(error)
    const result = await prisma.researchJob.updateMany({
        where: { id: job.data.jobId, userId: job.data.userId, status: { in: [...activeResearchStatuses] } },
        data: { status: "FAILED", currentStage: "failed", errorMessage: error.message, failureCode: failureCode ?? undefined, completedAt: new Date() },
    })
    if (!result.count) return // Cancellation/completion wins; no false FATAL or DLQ.
    console.error(`[RESEARCH] Terminal failure ${job.data.jobId}: ${failureCode ?? "UNCLASSIFIED"} - ${error.message}`)
    await dlQueue.add("dlq-research", { originalQueue: "research-orchestrator", jobData: job.data, error: error.message }, { jobId: `research-failed-${job.data.jobId}` })
    await publishProgress({ type: "FATAL", jobId: job.data.jobId, error: error.message, message: "Research failed after retries", timestamp: Date.now() })
}

export function createResearchWorker(): Worker {
    const worker = new Worker<ResearchJobData>("research-orchestrator", processResearchJob, {
        connection: getWorkerConnection(), concurrency: Math.max(1, cpus().length - 1),
        lockDuration: 600_000, lockRenewTime: 120_000, maxStalledCount: 2,
    })
    worker.on("completed", job => console.log(`[RESEARCH] Queue job ${job.id} finished`))
    worker.on("failed", (job, error) => {
        console.error(`[RESEARCH] Attempt ${job?.attemptsMade} failed for ${job?.id}: ${error.message}`)
        void handleResearchFailure(job, error).catch(failure => console.error("[RESEARCH] Terminal failure persistence failed", failure))
    })
    worker.on("stalled", id => console.warn(`[RESEARCH] Job ${id} stalled - will retry`))
    worker.on("error", error => console.error("[RESEARCH] Worker error:", error))
    return worker
}
