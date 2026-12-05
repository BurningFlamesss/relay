import { AIProviderError, createAIProvider } from "#/core/ai/provider.ts"
import type {AIProvider, AIRequest, AIResponse} from "#/core/ai/provider.ts";
import type { ModelCapabilities, ModelRole } from "#/core/ai/types.ts"
import { MAX_OUTBOUND_ATTEMPTS_PER_CALL, createAttemptContext, currentInferenceScope } from "#/core/telemetry/invocation.ts"
import { ResearchFailureError } from "./failure.ts"
import type { ResearchFailureCode } from "./failure.ts"

export interface ModelRouterConfig {
    maxRetries: number
    retryDelayMs: number
    fallbackEnabled: boolean
}

export class ModelRouter {
    private provider: AIProvider
    private config: ModelRouterConfig
    private invocationLog: Array<{
        timestamp: number
        model: string
        role: ModelRole
        task: string
        success: boolean
        latency: number
        error?: string
    }> = []

    constructor(config: Partial<ModelRouterConfig> = {}) {
        this.provider = createAIProvider()
        this.config = {
            maxRetries: config.maxRetries ?? 3,
            retryDelayMs: config.retryDelayMs ?? 1000,
            fallbackEnabled: config.fallbackEnabled ?? true,
        }
    }

    async complete(request: AIRequest, role: ModelRole): Promise<AIResponse> {
        // One logical request: model fallbacks and transport retries share one attempt budget.
        const attempt = createAttemptContext({ ...currentInferenceScope(), role, task: request.task ?? "complete" })
        const models = this.getModelChain(role, request.model)
        let lastError: Error | null = null
        const guard = { rejected: false }
        const assertActive = request.assertActive && (async () => {
            try { await request.assertActive?.() }
            catch (error) { guard.rejected = true; throw error }
        })

        for (const [index, model] of models.entries()) {
            await assertActive?.()
            attempt.fallbackUsed = index > 0
            const modelRequest = { ...request, model, role, assertActive, attempt, maxAttempts: this.attemptsForModel(attempt, models.length - index) }
            // Unknown/overridden models must be attempted; static capability tables
            // are not a reliable availability gate. Validate the actual response.
            const startTime = Date.now()
            try {
                const response = await this.provider.complete(modelRequest)
                const latency = Date.now() - startTime

                // A 200 response with unparseable JSON is a silent failure: callers
                // would fall back to heuristics. Validate (and lightly repair) here so
                // we can transparently retry with the next model in the chain instead.
                if (request.responseFormat?.type === "json_object") {
                    const json = extractJsonObject(response.content)
                    if (json === null) {
                        throw new Error(`Model ${model} returned invalid JSON`)
                    }
                    response.content = json
                }

                this.logInvocation(model, role, request.task ?? "complete", true, latency)
                return response
            } catch (error) {
                if (guard.rejected) throw error
                await assertActive?.()
                lastError = error instanceof Error ? error : new Error("Unknown provider failure")
                const latency = Date.now() - startTime

                this.logInvocation(model, role, request.task ?? "complete", false, latency, error instanceof Error ? error.message : "Unknown error")

                // The ceiling is a stop condition; trying another model would spend more of it.
                if (this.attemptBudgetSpent(error)) throw this.budgetExhausted(role, error as AIProviderError)
                if (error instanceof AIProviderError && (error.statusCode === 401 || error.code === "QUOTA_EXCEEDED")) break
                // 403/404 can be model-specific availability/permission failures.
                // Non-retryable for this model does not mean non-fallbackable.

                console.warn(`[ROUTER] Model ${model} failed: ${error}. Trying next...`)
                if (index + 1 < models.length) await this.sleep(this.config.retryDelayMs, assertActive)
            }
        }

        throw this.exhausted(role, lastError)
    }

    private attemptBudgetSpent(error: unknown): boolean {
        return error instanceof AIProviderError && error.code === "ATTEMPT_BUDGET_EXHAUSTED"
    }

    /**
     * Split what is left of the attempt budget over the models still to be tried, so the
     * first model cannot spend every attempt and leave a fallback untested.
     */
    private attemptsForModel(attempt: { attempts: number }, modelsLeft: number): number {
        return Math.max(1, Math.floor((MAX_OUTBOUND_ATTEMPTS_PER_CALL - attempt.attempts) / Math.max(1, modelsLeft)))
    }

    private budgetExhausted(role: ModelRole, error: AIProviderError): ResearchFailureError {
        return new ResearchFailureError("BUDGET_EXHAUSTED", `Outbound attempt budget exhausted for role ${role}: ${error.message}`, {
            role,
            attempts: MAX_OUTBOUND_ATTEMPTS_PER_CALL,
        })
    }

    /**
     * An exhausted model chain is a provider failure unless the last attempt proved
     * otherwise (rejected credentials are operator configuration). The code is set
     * here, where the evidence exists, instead of being guessed from the message later.
     */
    private exhausted(role: ModelRole, lastError?: Error | null): ResearchFailureError {
        const code: ResearchFailureCode = lastError instanceof AIProviderError
            && (lastError.statusCode === 401 || lastError.statusCode === 403 || lastError.code === "INVALID_CREDENTIALS")
            ? "CONFIGURATION_ERROR"
            : "PROVIDER_UNAVAILABLE"
        return new ResearchFailureError(code, `All models failed for role ${role}. Last error: ${lastError?.message}`, {
            role,
            lastErrorCode: lastError instanceof AIProviderError ? lastError.code : undefined,
            lastErrorStatus: lastError instanceof AIProviderError ? lastError.statusCode : undefined,
        })
    }

    async *stream(request: AIRequest, role: ModelRole): AsyncIterable<{ content: string }> {
        const attempt = createAttemptContext({ ...currentInferenceScope(), role, task: request.task ?? "stream" })
        const models = this.getModelChain(role, request.model)
        let lastError: Error | null = null
        const guard = { rejected: false }
        const assertActive = request.assertActive && (async () => {
            try { await request.assertActive?.() }
            catch (error) { guard.rejected = true; throw error }
        })

        for (const [index, model] of models.entries()) {
            await assertActive?.()
            attempt.fallbackUsed = index > 0
            const modelRequest = { ...request, model, role, stream: true, assertActive, attempt, maxAttempts: this.attemptsForModel(attempt, models.length - index) }
            const startTime = Date.now()
            let hasOutput = false
            try {

                for await (const chunk of this.provider.stream(modelRequest)) {
                    hasOutput = true
                    yield chunk
                }

                const latency = Date.now() - startTime
                this.logInvocation(model, role, request.task ?? "stream", true, latency)
                return
            } catch (error) {
                if (guard.rejected) throw error
                await assertActive?.()
                lastError = error instanceof Error ? error : new Error("Unknown provider failure")
                const latency = Date.now() - startTime

                this.logInvocation(model, role, request.task ?? "stream", false, latency, error instanceof Error ? error.message : "Unknown error")

                if (hasOutput) throw lastError // Never concatenate a second model onto partial output.
                if (this.attemptBudgetSpent(error)) throw this.budgetExhausted(role, error as AIProviderError)
                if (error instanceof AIProviderError && (error.statusCode === 401 || error.code === "QUOTA_EXCEEDED")) break
                console.warn(`[ROUTER] Model ${model} stream failed: ${error}. Trying next...`)
                if (index + 1 < models.length) await this.sleep(this.config.retryDelayMs, assertActive)
            }
        }

        throw this.exhausted(role, lastError)
    }

    private getModelChain(role: ModelRole, preferredModel?: string): string[] {
        const chain: string[] = []

        if (preferredModel) {
            chain.push(preferredModel)
        }

        const primary = this.provider.selectModel(role)
        if (primary && !chain.includes(primary)) {
            chain.push(primary)
        }

        if (this.config.fallbackEnabled) {
            const fallbacks = this.provider.getFallbackModels(chain)
            chain.push(...fallbacks)
        }

        // Each model needs at least one attempt, so a chain longer than the attempt
        // budget could never be walked; keep both bounds on the same number.
        return [...new Set(chain)].slice(0, Math.max(1, Math.min(this.config.maxRetries + 1, MAX_OUTBOUND_ATTEMPTS_PER_CALL)))
    }

    private logInvocation(
        model: string,
        role: ModelRole,
        task: string,
        success: boolean,
        latency: number,
        error?: string
    ): void {
        this.invocationLog.push({
            timestamp: Date.now(),
            model,
            role,
            task,
            success,
            latency,
            error,
        })

        if (this.invocationLog.length > 500) {
            this.invocationLog.shift()
        }
    }

    private async sleep(ms: number, assertActive?: () => Promise<void>): Promise<void> {
        let remaining = Number.isFinite(ms) ? Math.min(10000, Math.max(0, ms)) : 1000
        await assertActive?.()
        while (remaining > 0) {
            const chunk = Math.min(remaining, 1000)
            await new Promise(resolve => setTimeout(resolve, chunk))
            remaining -= chunk
            await assertActive?.()
        }
    }

    getInvocationLog() {
        return [...this.invocationLog]
    }

    getProvider(): AIProvider {
        return this.provider
    }
}

export function createModelRouter(config?: Partial<ModelRouterConfig>): ModelRouter {
    return new ModelRouter(config)
}

export function getModelCapabilities(model: string): ModelCapabilities {
    const provider = createAIProvider()
    return provider.getModelCapabilities(model)
}

/**
 * Recover a JSON object from a model response, tolerating markdown code fences
 * and surrounding prose. Returns the extracted JSON string when it parses, or
 * null when no valid JSON object can be recovered.
 */
export function extractJsonObject(content: string): string | null {
    if (!content) return null
    const trimmed = content.trim()
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
    const candidate = (fenced ? fenced[1] : trimmed).trim()
    const start = candidate.indexOf("{")
    const end = candidate.lastIndexOf("}")
    if (start === -1 || end === -1 || end <= start) return null
    const slice = candidate.slice(start, end + 1)
    try {
        JSON.parse(slice)
        return slice
    } catch {
        return null
    }
}