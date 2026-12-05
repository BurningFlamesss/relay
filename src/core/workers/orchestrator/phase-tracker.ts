import type { PhaseType } from "#/core/types.ts";
import { prisma } from "#/db.ts";
import { Prisma } from "#/generated/prisma/client.ts";
import { z } from "zod";

export async function updatePhase(jobId: string, phase: PhaseType, status: "RUNNING" | "COMPLETED" | "FAILED" | "SKIPPED", options?: { output?: unknown; errorMessage?: string; summary?: string; }): Promise<void> {
    const now = new Date()
    // Serialize dates/optional fields as JSON and validate rather than casting
    // arbitrary unknown data into Prisma's JSON input type.
    const value = options?.output === undefined ? undefined : z.json().parse(JSON.parse(JSON.stringify(options.output)))
    const output = value === null ? Prisma.JsonNull : value

    await prisma.jobPhase.upsert({
        where: {
            jobId_phase: {
                jobId, phase
            }
        },
        create: {
            jobId,
            phase,
            status,
            output,
            errorMessage: options?.errorMessage,
            summary: options?.summary,
            startedAt: status === "RUNNING" ? now : undefined,
            completedAt: status !== "RUNNING" ? now : undefined
        },
        update: {
            status,
            output,
            errorMessage: options?.errorMessage,
            summary: options?.summary,
            completedAt: status !== "RUNNING" ? now : undefined
        }
    })
}

export async function loadCompletedPhases(jobId: string): Promise<Set<PhaseType>> {
    const rows = await prisma.jobPhase.findMany({
        where: {
            jobId,
            status: {
                in: ["COMPLETED", "SKIPPED"]
            }
        },
        select: {
            phase: true
        }
    })

    return new Set(rows.map((row) => row.phase))
}

export async function loadPhaseOutput<T>(jobId: string, phase: PhaseType, schema: z.ZodType<T>): Promise<T> {
    const row = await prisma.jobPhase.findUnique({
        where: {
            jobId_phase: {
                jobId, phase
            }
        },
        select: {
            output: true
        }
    })

    if (!row?.output) {
        throw new Error(`Checkpoint resume failed: phase ${phase} has no saved output for job ${jobId}`)
    }

    return schema.parse(row.output)
}