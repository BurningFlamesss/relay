import type { PreprocessBatchResult, PreprocessJobData } from "#/core/types.ts"
import { prisma } from "#/db.ts"
import type { Job } from "bullmq"
import { applyRules } from "./rules"

export async function processPreprocessBatch(job: Pick<Job<PreprocessJobData>, "data" | "updateProgress">): Promise<PreprocessBatchResult> {
    const { jobId, signalIds, batchIndex, totalBatches } = job.data

    await job.updateProgress({
        message: `Rule-based preprocessing batch ${batchIndex + 1}/${totalBatches} (${signalIds.length} signals)`
    })

    const signals = await prisma.signal.findMany({
        where: { jobId, id: { in: signalIds } },
        select: {
            id: true,
            quote: true,
            authorHandle: true,
            source: true,
            title: true,
            intentLabel: true
        }
    })

    // Confidence is a rule heuristic, not a reason to discard source/handle
    // priors or replace an intensity with an unimplemented model's output.
    const classified = signals.map((signal) => {
        const { authorType, intensityScore, isDemandSignal } = applyRules(signal)
        return {
            id: signal.id,
            authorType,
            intensityScore,
            isDemandSignal,
            intentLabel: signal.intentLabel
        }
    })

    if (classified.length > 0) {
        await prisma.$transaction(classified.map(({ id, ...data }) =>
            prisma.signal.update({ where: { id, jobId }, data })
        ))
    }

    const demandSignalsFound = classified.filter((signal) => signal.isDemandSignal).length
    await job.updateProgress({
        message: `Batch ${batchIndex + 1} done (rules only) - ${demandSignalsFound} demand signals`
    })

    return { processed: classified.length, demandSignalsFound, batchIndex }
}
