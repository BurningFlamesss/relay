import { z } from "zod"
import type { PhaseType } from "#/core/types.ts"
import type { ResearchJobData } from "#/core/queues.ts"
import type { Prisma } from "#/generated/prisma/client.ts"
import { UnrecoverableError } from "bullmq"
import type { Job } from "bullmq"
import { prisma } from "#/db.ts"

export type ResearchTransaction = Parameters<Parameters<typeof prisma.$transaction>[0]>[0]
export type ResearchPhase = Extract<PhaseType, `RESEARCH_${string}`>
export interface ResearchPhaseContext {
    jobId: string
    userId: string
    job?: Job<ResearchJobData>
    isDone: (phase: ResearchPhase) => boolean
    assertActive: () => Promise<void>
    progress: (phase: ResearchPhase, message: string) => Promise<void>
    phaseDone: (phase: ResearchPhase, message: string) => Promise<void>
}

const checkpointSchema = z.object({
    status: z.enum(["RUNNING", "COMPLETED", "FAILED", "SKIPPED"]),
    output: z.json().optional(),
    errorMessage: z.string().optional(),
    summary: z.string().optional(),
    updatedAt: z.string(),
})
const phaseStateSchema = z.record(z.string(), checkpointSchema)
export type PhaseState = Partial<z.infer<typeof phaseStateSchema>>

// Convert Dates/optional properties to actual JSON, never cast application objects to Prisma JSON.
export function toJson(value: unknown): Prisma.InputJsonValue {
    const json = z.json().parse(JSON.parse(JSON.stringify(value)))
    if (json === null) throw new Error("Expected a non-null JSON value")
    return json
}
export function readPhaseState(value: unknown): PhaseState {
    return value == null ? {} : phaseStateSchema.parse(value)
}
export class ResearchStoppedError extends Error {}
export const activeResearchStatuses = ["QUEUED", "PLANNING", "DISCOVERING", "CRAWLING", "EXTRACTING", "ANALYZING", "SYNTHESIZING"] as const

export function assertResearchStatusActive(status: string): void {
    if (status === "CANCELLED" || status === "COMPLETED" || status === "FAILED") throw new ResearchStoppedError(`Research job is ${status}`)
    if (!activeResearchStatuses.some(active => active === status)) throw new Error("Unknown research status")
}
export function isTerminalResearchFailure(job: Pick<Job<ResearchJobData>, "attemptsMade" | "opts">, error: Error): boolean {
    return error instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? 1) || error.message === "job stalled more than allowable limit"
}

export async function assertResearchActive(jobId: string, userId: string) {
    const job = await prisma.researchJob.findFirst({ where: { id: jobId, userId } })
    if (!job) throw new Error("Research job not found for owner")
    assertResearchStatusActive(job.status)
    return job
}

// Acquire the job row lock before related writes. Cancellation and completion must
// serialize on this row; checking status outside the transaction is insufficient.
export async function withActiveResearchJob<T>(jobId: string, userId: string, write: (tx: ResearchTransaction) => Promise<T>): Promise<T> {
    return prisma.$transaction(async tx => {
        const locked = await tx.researchJob.updateMany({
            where: { id: jobId, userId, status: { in: [...activeResearchStatuses] } },
            data: { updatedAt: new Date() },
        })
        if (locked.count !== 1) throw new ResearchStoppedError("Research job is no longer active")
        return write(tx)
    })
}

export async function saveResearchPhase(tx: ResearchTransaction, jobId: string, phase: ResearchPhase, status: z.infer<typeof checkpointSchema>["status"], options?: { output?: unknown; errorMessage?: string; summary?: string }) {
    const job = await tx.researchJob.findUniqueOrThrow({ where: { id: jobId }, select: { phaseState: true } })
    const state = readPhaseState(job.phaseState)
    state[phase] = checkpointSchema.parse({ output: state[phase]?.output, status, ...options, updatedAt: new Date().toISOString() })
    await tx.researchJob.update({ where: { id: jobId }, data: { phaseState: toJson(state) } })
}

export async function updateResearchPhase(jobId: string, phase: ResearchPhase, status: z.infer<typeof checkpointSchema>["status"], options?: { output?: unknown; errorMessage?: string; summary?: string }, userId?: string): Promise<void> {
    const job = await prisma.researchJob.findUniqueOrThrow({ where: { id: jobId }, select: { userId: true } })
    await withActiveResearchJob(jobId, userId ?? job.userId, tx => saveResearchPhase(tx, jobId, phase, status, options))
}

export async function loadResearchCompletedPhases(jobId: string): Promise<Set<ResearchPhase>> {
    const job = await prisma.researchJob.findUniqueOrThrow({ where: { id: jobId }, select: { phaseState: true } })
    return completedResearchPhases(job.phaseState)
}

export function completedResearchPhases(value: unknown): Set<ResearchPhase> {
    const state = readPhaseState(value)
    const phases: ResearchPhase[] = ["RESEARCH_PLANNING", "RESEARCH_DISCOVERY", "RESEARCH_CRAWLING", "RESEARCH_EXTRACTION", "RESEARCH_ANALYSIS", "RESEARCH_SYNTHESIS", "RESEARCH_CITATION"]
    // SKIPPED is not completion: empty/failed work must be re-evaluated on retry.
    return new Set(phases.filter(phase => state[phase]?.status === "COMPLETED"))
}

export async function loadResearchPhaseOutput<T>(jobId: string, phase: ResearchPhase, schema: z.ZodType<T>): Promise<T> {
    const job = await prisma.researchJob.findUniqueOrThrow({ where: { id: jobId }, select: { phaseState: true } })
    const saved = readPhaseState(job.phaseState)[phase]
    if (saved?.status !== "COMPLETED" || saved.output === undefined) throw new Error(`Missing completed checkpoint: ${phase}`)
    return schema.parse(saved.output)
}
