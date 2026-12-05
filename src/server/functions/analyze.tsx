import type { Stage } from "#/hooks/useAnalysis.tsx";
import { getSessionMiddleware } from "#/middleware/auth.middleware.ts";
import { AnalyzeSchema } from "#/schema/analyze";
import { redirect } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";

export const startAnalyzeFn = createServerFn({ method: "POST" })
    .middleware([getSessionMiddleware])
    .validator(AnalyzeSchema)
    .handler(async ({ context }): Promise<{ jobId: string }> => {
        if (!context.session) {
            throw redirect({ to: "/authenticate", search: { type: "signup" } })
        }

        // Keep retrieval available, but do not enqueue or charge for the
        // disconnected original pipeline until its restoration is verified.
        throw new Error("Original opportunity pipeline not available. Restoration of evidence collection, clustering, and credit-safe admission is pending; no job was queued or credits charged.")
    })

export const getLatestJobFn = createServerFn()
    .middleware([getSessionMiddleware])
    .handler(async ({ context }) => {

        if (!context.session) {
            throw redirect({ to: "/authenticate", search: { type: "signup" } })
        }

        const { analyzeQueue } = await import("#/core/queues.ts");
        const jobs = await analyzeQueue.getJobs(
            ["active", "completed", "failed", "waiting"],
            0, 10
        )

        const userJobs = jobs
        .filter(job => job.data.userId === context.session?.user.id)
        .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))

        const latest = userJobs[0]

        if (!latest) return

        const state = await latest.getState()
        const progress = latest.progress as {stage?: Stage} | null

        if (state === "completed") {
            return {
                id: latest.data.jobId,
                status: "failed" as const,
                lastStage: "error",
                report: null,
                error: "Legacy simulated output is unverified and cannot be presented as research. The stored record has been preserved."
            }
        }

        if (state === "failed") {
            return {
                id: latest.data.jobId,
                status: "failed" as const,
                lastStage: "error",
                report: null
            }
        }

        return {
            id: latest.data.jobId,
            status: "in_progress" as const,
            lastStage: progress?.stage ?? "processing",
            report: null
        }
    }) 