/**
 * Per-attempt inference telemetry.
 *
 * A logical call is one model-router request. Its transport retries and model
 * fallbacks share MAX_OUTBOUND_ATTEMPTS_PER_CALL network attempts, and every one of
 * those attempts is persisted as a row so the cost of a completed job is auditable
 * instead of inferred from a passing pipeline.
 */
import { randomUUID } from "node:crypto"
import { AsyncLocalStorage } from "node:async_hooks"

export const MAX_OUTBOUND_ATTEMPTS_PER_CALL = 3

export interface InferenceScope {
    researchJobId?: string
    jobId?: string
    phase?: string
}

export interface InferenceAttemptContext extends InferenceScope {
    logicalCallId: string
    role: string
    task: string
    attempts: number
    fallbackUsed: boolean
}

const scopeStorage = new AsyncLocalStorage<InferenceScope>()

export function currentInferenceScope(): InferenceScope {
    return scopeStorage.getStore() ?? {}
}

export function withInferenceScope<T>(scope: InferenceScope, run: () => T): T {
    return scopeStorage.run({ ...currentInferenceScope(), ...scope }, run)
}

export function createAttemptContext(meta: InferenceScope & { role: string; task: string }): InferenceAttemptContext {
    return { ...meta, logicalCallId: randomUUID(), attempts: 0, fallbackUsed: false }
}

/** Spend one network attempt; null means the shared budget for this logical call is gone. */
export function takeOutboundAttempt(context: InferenceAttemptContext, ceiling = MAX_OUTBOUND_ATTEMPTS_PER_CALL): number | null {
    if (context.attempts >= ceiling) return null
    context.attempts++
    return context.attempts
}

export interface ModelAttemptTelemetry {
    model: string
    latencyMs: number
    success: boolean
    promptTokens?: number | null
    completionTokens?: number | null
    totalTokens?: number | null
    usageKnown: boolean
    costUsd?: number | null
    costSource: "provider_reported" | "not_reported"
    errorCode?: string | null
    errorMessage?: string | null
}

// Rows without any job identifier describe nothing, so unscoped inference (helpers,
// non-research callers) is left out rather than written as anonymous noise.
export async function recordModelAttempt(context: InferenceAttemptContext, telemetry: ModelAttemptTelemetry): Promise<void> {
    if (!context.researchJobId && !context.jobId) return
    try {
        const { prisma } = await import("#/db.ts")
        await prisma.modelInvocation.create({
            data: {
                researchJobId: context.researchJobId ?? null,
                jobId: context.jobId ?? null,
                phase: context.phase ?? null,
                logicalCallId: context.logicalCallId,
                attempt: context.attempts,
                role: context.role,
                task: context.task,
                model: telemetry.model,
                latencyMs: Number.isFinite(telemetry.latencyMs) ? Math.max(0, Math.round(telemetry.latencyMs)) : null,
                promptTokens: telemetry.promptTokens ?? null,
                completionTokens: telemetry.completionTokens ?? null,
                totalTokens: telemetry.totalTokens ?? null,
                usageKnown: telemetry.usageKnown,
                costUsd: telemetry.costUsd ?? null,
                costSource: telemetry.costSource,
                success: telemetry.success,
                errorCode: telemetry.errorCode ?? null,
                errorMessage: telemetry.errorMessage ?? null,
                fallbackUsed: context.fallbackUsed,
            },
        })
    } catch (error) {
        // Telemetry must never change research behaviour or add another inference call.
        console.warn(`[telemetry] Model attempt not persisted: ${error instanceof Error ? error.message : "unknown error"}`)
    }
}

export interface ProviderUsage {
    prompt_tokens: number
    completion_tokens: number
    total_tokens: number
    cost?: number | null
}

/** A missing usage block is unknown, never zero: a null cost must not read as a free call. */
export function readTelemetry(usage: ProviderUsage | undefined): Pick<ModelAttemptTelemetry, "promptTokens" | "completionTokens" | "totalTokens" | "usageKnown" | "costUsd" | "costSource"> {
    if (!usage) return { usageKnown: false, costSource: "not_reported" }
    return {
        promptTokens: usage.prompt_tokens,
        completionTokens: usage.completion_tokens,
        totalTokens: usage.total_tokens,
        usageKnown: true,
        costUsd: usage.cost ?? null,
        costSource: usage.cost == null ? "not_reported" : "provider_reported",
    }
}
