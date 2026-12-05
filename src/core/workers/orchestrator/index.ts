import { getWorkerConnection, publishProgress } from "#/core/redis.ts"
import { QUEUE } from "#/core/types.ts"
import type { OrchestratorJobData } from "#/core/types.ts"
import { UnrecoverableError, Worker } from "bullmq"
import type { Job } from "bullmq"
import { dlQueue } from "#/core/queues.ts"
import { prisma } from "#/db.ts"

export async function rejectUnverifiedAnalysis(): Promise<never> {
    throw new UnrecoverableError("Original opportunity pipeline is unavailable until evidence integrity and credit settlement are verified. Existing records are preserved; reserved credits require reconciliation.")
}

export async function recordUnavailableAnalysis(job: Job<OrchestratorJobData> | undefined, error: Error): Promise<void> {
    if (!job) return
    const changed = await prisma.analysisJob.updateMany({
        where: { id: job.data.jobId, userId: job.data.userId, status: { in: ["QUEUED", "RUNNING", "ITERATING"] } },
        data: { status: "FAILED" },
    })
    if (!changed.count) return
    await dlQueue.add("dlq-orchestrator", { originalQueue: QUEUE.ORCHESTRATOR, jobData: job.data, error: error.message }, { jobId: `analysis-unavailable-${job.data.jobId}` })
    await publishProgress({ type: "FATAL", jobId: job.data.jobId, error: error.message, message: "Original opportunity pipeline unavailable; any reserved credits require reconciliation", timestamp: Date.now() })
}

export function createOrchestratorWorker(): Worker {
    const worker = new Worker<OrchestratorJobData>(QUEUE.ORCHESTRATOR, rejectUnverifiedAnalysis, {
        connection: getWorkerConnection(), concurrency: 1,
        lockDuration: 300_000, lockRenewTime: 60_000, maxStalledCount: 2,
    })
    worker.on("failed", (job, error) => {
        console.error(`[ORCHESTRATOR] Job ${job?.id} failed: ${error.message}`)
        void recordUnavailableAnalysis(job, error).catch(failure => console.error("[ORCHESTRATOR] Failure persistence failed", failure))
    })
    worker.on("stalled", id => console.warn(`[ORCHESTRATOR] Job ${id} stalled`))
    worker.on("error", error => console.error("[ORCHESTRATOR] Worker error:", error))
    return worker
}
