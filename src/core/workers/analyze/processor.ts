import { getWorkerConnection, publishProgress } from "#/core/redis.ts"
import { UnrecoverableError, Worker } from "bullmq"
import type { AnalyzeJobData } from "#/core/queues.ts"

// Retain this consumer for already queued jobs. The original opportunity
// pipeline is not restored; never substitute a fabricated report for it.
export async function processAnalyzeJob(): Promise<never> {
    throw new UnrecoverableError(
        "Original opportunity pipeline not available. Restoration of evidence collection, clustering, and credit-safe admission is pending; no analysis was performed."
    )
}

export function createAnalyzeWorker(): Worker<AnalyzeJobData, { report: string }, string> {
    const worker = new Worker<AnalyzeJobData, { report: string }, string>(
        "analyze",
        processAnalyzeJob,
        {
            connection: getWorkerConnection(),
            concurrency: 2,
            lockDuration: 120_000,
        }
    )

    worker.on("failed", async (job, error) => {
        console.error(`[ANALYZE] Job ${job?.id} failed: ${error}`)
        if (!job) return

        await publishProgress({
            type: "FATAL",
            jobId: job.data.jobId,
            error: error.message,
            message: "Original opportunity pipeline not available; restoration pending",
            timestamp: Date.now()
        })
    })
    worker.on("stalled", (id) => console.warn(`[ANALYZE] Job ${id} stalled - will retry`))
    worker.on("error", (error) => console.error("[ANALYZE] Worker error: ", error))

    return worker
}
