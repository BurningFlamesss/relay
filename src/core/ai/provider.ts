import { serverEnv } from "#/env/server.ts"
import { z } from "zod"
import { MAX_OUTBOUND_ATTEMPTS_PER_CALL, readTelemetry, recordModelAttempt, takeOutboundAttempt } from "#/core/telemetry/invocation.ts"
import type { InferenceAttemptContext, ModelAttemptTelemetry } from "#/core/telemetry/invocation.ts"
import type {
    ModelCapabilities,
    ModelRole,
} from "./types.ts"
import {
    getModelCapabilities,
    getModelForRole,
    getFallbackModels,
} from "./types.ts"

const toolCallSchema = z.object({ id: z.string(), type: z.literal("function"), function: z.object({ name: z.string(), arguments: z.string() }) })
const providerResponseSchema = z.object({
    model: z.string().optional(), usage: z.object({ prompt_tokens: z.number(), completion_tokens: z.number(), total_tokens: z.number(), cost: z.number().nullable().optional() }).optional(),
    choices: z.array(z.object({ message: z.object({ content: z.string().nullable().optional(), tool_calls: z.array(toolCallSchema).optional() }).optional(), finish_reason: z.string().nullable().optional() })).optional(),
})

function failedAttempt(error: unknown, model: string, latencyMs: number): ModelAttemptTelemetry {
    const providerError = error instanceof AIProviderError ? error : null
    return {
        model: providerError?.model ?? model,
        latencyMs,
        success: false,
        usageKnown: false,
        costSource: "not_reported",
        errorCode: providerError?.code ?? (error instanceof Error ? error.name || "ERROR" : "UNKNOWN"),
        errorMessage: error instanceof Error ? error.message : "Unknown provider failure",
    }
}
async function readProviderText(response: Response): Promise<string> {
    if (!response.body) throw new Error("Empty provider response")
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let bytes = 0
    try {
        for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            bytes += value.byteLength
            if (bytes > 4 * 1024 * 1024) throw new Error("Provider response exceeds size limit")
            chunks.push(value)
        }
        return Buffer.concat(chunks).toString("utf8")
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
}

export interface AIMessage {
    role: "system" | "user" | "assistant" | "tool"
    content: string
    toolCalls?: AIToolCall[]
    toolCallId?: string
    name?: string
}

export interface AIToolCall {
    id: string
    type: "function"
    function: {
        name: string
        arguments: string
    }
}

export interface AITool {
    type: "function"
    function: {
        name: string
        description: string
        parameters: Record<string, unknown>
    }
}

export interface AIRequest {
    messages: AIMessage[]
    model?: string
    role?: ModelRole
    temperature?: number
    maxTokens?: number
    tools?: AITool[]
    toolChoice?: "auto" | "none" | { type: "function"; function: { name: string } }
    responseFormat?: { type: "json_object" } | { type: "text" }
    stream?: boolean
    task?: string
    metadata?: Record<string, unknown>
    assertActive?: () => Promise<void>
    /** Shared network-attempt budget for one logical call, created by the model router. */
    attempt?: InferenceAttemptContext
    /** Attempts this transport may spend before yielding to the next model in the chain. */
    maxAttempts?: number
}

export interface AIResponse {
    content: string
    model: string
    usage?: {
        promptTokens: number
        completionTokens: number
        totalTokens: number
    }
    toolCalls?: AIToolCall[]
    finishReason: string
    cached: boolean
}

export interface AIStreamChunk {
    content: string
    toolCalls?: AIToolCall[]
    finishReason?: string
}

export interface AIProvider {
    complete: (request: AIRequest) => Promise<AIResponse>
    stream: (request: AIRequest) => AsyncIterable<AIStreamChunk>
    getModelCapabilities: (model: string) => ModelCapabilities
    selectModel: (role: ModelRole, preferredModel?: string) => string
    getFallbackModels: (exclude: string[]) => string[]
}

export class AIProviderError extends Error {
    constructor(
        message: string,
        public readonly code: string,
        public readonly statusCode?: number,
        public readonly retryable: boolean = false,
        public readonly model?: string
    ) {
        super(message)
        this.name = "AIProviderError"
    }
}

export function createAIProvider(): AIProvider {
    return new OpenRouterProvider()
}

/**
 * Build the OpenRouter key pool from the (optional) comma-separated
 * OPENROUTER_API_KEYS plus the single OPENROUTER_API_KEY, de-duplicated.
 */
function parseApiKeys(multi?: string, single?: string): string[] {
    const raw = [multi, single]
        .filter((value): value is string => Boolean(value))
        .join(",")
    return [...new Set(raw.split(",").map(key => key.trim()).filter(Boolean))]
}

class OpenRouterProvider implements AIProvider {
    private readonly baseUrl: string
    private readonly apiKeys: string[]
    private readonly exhaustedKeys = new Set<string>()
    private readonly rejectedKeys = new Set<string>()
    private keyIndex = 0
    private readonly defaultTimeout: number
    private readonly requestLog: Array<{
        timestamp: number
        model: string
        tokens: number
        latency: number
        success: boolean
        error?: string
    }> = []

    constructor() {
        this.baseUrl = serverEnv.OPENROUTER_BASE_URL
        this.apiKeys = parseApiKeys(serverEnv.OPENROUTER_API_KEYS, serverEnv.OPENROUTER_API_KEY)
        this.defaultTimeout = serverEnv.RESEARCH_AI_TIMEOUT_MS

        if (this.apiKeys.length === 0) {
            console.warn("[AI] OPENROUTER_API_KEY not configured - AI calls will fail")
        } else if (this.apiKeys.length > 1) {
            console.log(`[AI] Loaded ${this.apiKeys.length} OpenRouter API keys (rotation enabled)`)
        }
    }

    getModelCapabilities(model: string): ModelCapabilities {
        return getModelCapabilities(model)
    }

    selectModel(role: ModelRole, preferredModel?: string): string {
        return getModelForRole(role, preferredModel)
    }

    getFallbackModels(exclude: string[] = []): string[] {
        return getFallbackModels(exclude)
    }

    // Rejected credentials and exhausted quotas must not be retried by fallback models.
    private acquireKey(): string | null {
        const count = this.apiKeys.length
        if (count === 0) return null

        for (let i = 0; i < count; i++) {
            const index = (this.keyIndex + i) % count
            const key = this.apiKeys[index]
            if (!this.exhaustedKeys.has(key) && !this.rejectedKeys.has(key)) {
                this.keyIndex = (index + 1) % count
                return key
            }
        }

        return null
    }

    private hasAvailableKey(): boolean {
        return this.apiKeys.some(key => !this.exhaustedKeys.has(key) && !this.rejectedKeys.has(key))
    }

    async complete(request: AIRequest): Promise<AIResponse> {
        const model = request.model ?? this.selectModel(request.role ?? "researcher")
        const capabilities = this.getModelCapabilities(model)
        const startTime = Date.now()

        const payload = this.buildPayload(request, model, capabilities)
        const { response, dispose } = await this.fetchWithRetry(payload, model, request.assertActive, request.attempt, request.maxAttempts)
        try {
        const data = providerResponseSchema.parse(JSON.parse(await readProviderText(response)))

        const latency = Date.now() - startTime
        const usage = data.usage
        const choice = data.choices?.[0]

        if (!choice) {
            throw new AIProviderError(
                "No response from model",
                "NO_RESPONSE",
                response.status,
                true,
                model
            )
        }

        const result: AIResponse = {
            content: choice.message?.content ?? "",
            model: data.model ?? model,
            usage: usage ? {
                promptTokens: usage.prompt_tokens,
                completionTokens: usage.completion_tokens,
                totalTokens: usage.total_tokens,
            } : undefined,
            toolCalls: choice.message?.tool_calls,
            finishReason: choice.finish_reason ?? "stop",
            cached: false,
        }

        this.logRequest(model, usage?.total_tokens ?? 0, latency, true)
        await this.recordAttempt(request.attempt, { model: result.model, latencyMs: latency, success: true, ...readTelemetry(usage) })
        return result
        } catch (error) {
            if (error instanceof Error && error.name === "AbortError") {
                const timeout = new AIProviderError("Response body timeout", "TIMEOUT", 408, true, model)
                await this.recordAttempt(request.attempt, failedAttempt(timeout, model, Date.now() - startTime))
                throw timeout
            }
            await this.recordAttempt(request.attempt, failedAttempt(error, model, Date.now() - startTime))
            throw error
        } finally { dispose() }
    }

    async *stream(request: AIRequest): AsyncIterable<AIStreamChunk> {
        const model = request.model ?? this.selectModel(request.role ?? "researcher")
        const capabilities = this.getModelCapabilities(model)
        const startTime = Date.now()

        const payload = this.buildPayload(request, model, capabilities)
        payload.stream = true

        const { response, dispose } = await this.fetchWithRetry(payload, model, request.assertActive, request.attempt, request.maxAttempts)
        let streamError: unknown

        if (!response.body) {
            dispose()
            const noStream = new AIProviderError(
                "No response stream",
                "NO_STREAM",
                response.status,
                true,
                model
            )
            await this.recordAttempt(request.attempt, failedAttempt(noStream, model, Date.now() - startTime))
            throw noStream
        }

        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number; cost?: number | null } | undefined
        let pending = ""
        let bytes = 0
        let finished = false

        try {
            for (;;) {
                const { done, value } = await reader.read()
                if (done) { finished = true; break }

                bytes += value.byteLength
                if (bytes > 4 * 1024 * 1024) throw new AIProviderError("Stream exceeds size limit", "RESPONSE_TOO_LARGE", undefined, false, model)
                pending += decoder.decode(value, { stream: true })
                const lines = pending.split("\n")
                pending = lines.pop() ?? ""

                for (const line of lines) {
                    if (!line.startsWith("data: ")) continue
                    const data = line.slice(6).trim()
                    if (data === "[DONE]") continue

                    try {
                        const parsed = JSON.parse(data)
                        const delta = parsed.choices?.[0]?.delta
                        const finishReason = parsed.choices?.[0]?.finish_reason

                        if (delta?.content) {
                            yield { content: delta.content }
                        }
                        if (delta?.tool_calls) {
                            yield { content: "", toolCalls: delta.tool_calls }
                        }
                        if (finishReason) {
                            yield { content: "", finishReason }
                        }
                        if (typeof parsed.usage?.total_tokens === "number") {
                            usage = parsed.usage
                        }
                    } catch {
                    }
                }
            }
        } catch (error) {
            streamError = error
            throw error
        } finally {
            dispose()
            await reader.cancel().catch(() => {})
            reader.releaseLock()
            const latency = Date.now() - startTime
            this.logRequest(model, usage?.total_tokens ?? 0, latency, finished)
            const telemetry: ModelAttemptTelemetry = streamError
                ? failedAttempt(streamError, model, latency)
                : { model, latencyMs: latency, success: finished, ...readTelemetry(usage) }
            // A consumer that stops reading early leaves the attempt neither failed nor complete.
            if (!finished && !streamError) telemetry.errorCode = "STREAM_INCOMPLETE"
            await this.recordAttempt(request.attempt, telemetry)
        }
    }

    private buildPayload(request: AIRequest, model: string, capabilities: ModelCapabilities): Record<string, unknown> {
        const payload: Record<string, unknown> = {
            model,
            messages: request.messages.map(m => ({
                role: m.role,
                content: m.content,
                ...(m.toolCalls && { tool_calls: m.toolCalls }),
                ...(m.toolCallId && { tool_call_id: m.toolCallId }),
                ...(m.name && { name: m.name }),
            })),
            temperature: request.temperature ?? 0.3,
            max_tokens: request.maxTokens ?? Math.min(capabilities.maxOutputTokens, 8192),
        }

        if (request.tools && request.tools.length > 0 && capabilities.toolCalling) {
            payload.tools = request.tools
            payload.tool_choice = request.toolChoice ?? "auto"
        }

        if (request.responseFormat) {
            if (request.responseFormat.type === "json_object" && capabilities.structuredOutput) {
                payload.response_format = { type: "json_object" }
            }
        }

        if (request.metadata) {
            payload.metadata = request.metadata
        }

        return payload
    }

    private async fetchWithRetry(payload: Record<string, unknown>, model: string, assertActive?: () => Promise<void>, attempt?: InferenceAttemptContext, transportCap = MAX_OUTBOUND_ATTEMPTS_PER_CALL): Promise<{ response: Response; dispose: () => void }> {
        const maxAttempts = Math.max(1, Math.min(Math.trunc(transportCap) || 1, MAX_OUTBOUND_ATTEMPTS_PER_CALL))
        const baseDelay = 1000
        const maxRotations = Math.max(1, this.apiKeys.length)

        let transportAttempts = 0
        let rotations = 0
        let delay = 0
        let budgetExhausted = false
        let lastKeyError: AIProviderError | null = null

        while (transportAttempts < maxAttempts) {
            // Keep guard failures outside transport catches so they cannot become retries.
            await this.sleep(delay, assertActive)
            const apiKey = this.acquireKey()

            if (!apiKey) break
            // Fallback models and key rotations share this budget, so a logical call
            // never costs more than maxAttempts network requests however it is arranged.
            // The transport slice bounds this model's retries; the ceiling bounds the whole
            // logical call, so key rotation and fallback share one count.
            if (attempt && takeOutboundAttempt(attempt) === null) { budgetExhausted = true; break }

            transportAttempts++
            const attemptStartedAt = Date.now()
            let recorded = false
            const recordFailure = async (error: unknown): Promise<void> => {
                if (!attempt || recorded) return
                recorded = true
                await this.recordAttempt(attempt, failedAttempt(error, model, Date.now() - attemptStartedAt))
            }

            const controller = new AbortController()
            const timeoutId = setTimeout(() => controller.abort(), this.defaultTimeout)
            let transferred = false
            try {
                const response = await fetch(`${this.baseUrl}/chat/completions`, {
                    method: "POST",
                    redirect: "error",
                    headers: {
                        "Authorization": `Bearer ${apiKey}`,
                        "Content-Type": "application/json",
                        "HTTP-Referer": "https://relay.local",
                        "X-Title": "Relay Research Analyst",
                    },
                    body: JSON.stringify(payload),
                    signal: controller.signal,
                })

                if (response.status === 401) {
                    this.rejectedKeys.add(apiKey)
                    await response.body?.cancel()
                    lastKeyError = new AIProviderError("OpenRouter credentials rejected", "INVALID_CREDENTIALS", 401, false, model)
                    await recordFailure(lastKeyError)
                    if (rotations < maxRotations) {
                        rotations++
                        transportAttempts--
                        delay = 0
                        continue
                    }
                    break
                }

                if (response.status === 429) {
                    const errorText = await readProviderText(response)

                    // Daily/free-tier quota is tracked per key, so retire this key
                    // and immediately retry with the next one instead of failing.
                    if (/per[- ]day|free-models-per-day|quota|insufficient/i.test(errorText)) {
                        this.exhaustedKeys.add(apiKey)
                        lastKeyError = new AIProviderError(
                            "OpenRouter quota exceeded",
                            "QUOTA_EXCEEDED",
                            429,
                            false,
                            model
                        )
                        await recordFailure(lastKeyError)
                        console.warn(`[AI] Daily quota reached (${this.exhaustedKeys.size}/${this.apiKeys.length} keys exhausted); rotating`)

                        if (rotations < maxRotations) {
                            rotations++
                            transportAttempts-- // not a real attempt - swap keys and try again
                            delay = 0
                            continue
                        }
                        break
                    }

                    await recordFailure(new AIProviderError("OpenRouter rate limited", "RATE_LIMITED", 429, true, model))
                    delay = this.retryDelay(response.headers.get("Retry-After"), baseDelay * Math.pow(2, transportAttempts - 1))
                    if (transportAttempts < maxAttempts) console.warn(`[AI] Rate limited, waiting ${delay}ms before retry ${transportAttempts}/${maxAttempts}`)
                    continue
                }

                if (response.status >= 500) {
                    if (transportAttempts < maxAttempts) {
                        await response.body?.cancel()
                        await recordFailure(new AIProviderError(`OpenRouter upstream unavailable`, "SERVER_ERROR", response.status, true, model))
                        delay = baseDelay * Math.pow(2, transportAttempts - 1)
                        console.warn(`[AI] Server error ${response.status}, retry ${transportAttempts}/${maxAttempts} in ${delay}ms`)
                        continue
                    }
                }

                if (!response.ok) {
                    await response.body?.cancel()
                    const error = new AIProviderError(
                        `OpenRouter error: HTTP ${response.status}`,
                        "API_ERROR",
                        response.status,
                        response.status >= 500 || response.status === 429,
                        model
                    )
                    await recordFailure(error)
                    throw error
                }

                transferred = true
                return { response, dispose: () => { clearTimeout(timeoutId); controller.abort() } }
            } catch (error) {
                if (error instanceof AIProviderError) {
                    await recordFailure(error)
                    throw error
                }

                if (error instanceof DOMException && error.name === "AbortError") {
                    const timeout = new AIProviderError(
                        "Request timeout",
                        "TIMEOUT",
                        408,
                        true,
                        model
                    )
                    await recordFailure(timeout)
                    throw timeout
                }

                if (transportAttempts < maxAttempts) {
                    await recordFailure(error)
                    delay = baseDelay * Math.pow(2, transportAttempts - 1)
                    console.warn(`[AI] Network error, retry ${transportAttempts}/${maxAttempts} in ${delay}ms`)
                    continue
                }

                const networkError = new AIProviderError(
                    "Provider network error",
                    "NETWORK_ERROR",
                    undefined,
                    true,
                    model
                )
                await recordFailure(networkError)
                throw networkError
            } finally {
                if (!transferred) { clearTimeout(timeoutId); controller.abort() }
            }
        }

        // Proven credential state outranks a spent budget: if every key was rejected or
        // drained, that is the actionable diagnosis even when the ceiling stopped us early.
        if (this.apiKeys.length > 0 && !this.hasAvailableKey()) {
            if (lastKeyError) throw lastKeyError
            if (this.rejectedKeys.size) throw new AIProviderError("OpenRouter credentials unavailable", "INVALID_CREDENTIALS", 401, false, model)
            throw new AIProviderError(
                `OpenRouter quota exceeded: all ${this.apiKeys.length} API keys exhausted`,
                "QUOTA_EXCEEDED",
                429,
                false,
                model
            )
        }

        // Reaching the ceiling is the reason we stopped when a budget is being tracked;
        // "max retries" would describe a transport loop that still had attempts in hand.
        if (budgetExhausted || (attempt && attempt.attempts >= MAX_OUTBOUND_ATTEMPTS_PER_CALL)) {
            throw new AIProviderError(
                `Outbound attempt budget exhausted (${MAX_OUTBOUND_ATTEMPTS_PER_CALL} network attempts for this request)`,
                "ATTEMPT_BUDGET_EXHAUSTED",
                undefined,
                false,
                model
            )
        }

        throw new AIProviderError(
            "Max retries exceeded",
            "MAX_RETRIES",
            undefined,
            false,
            model
        )
    }

    private recordAttempt(attempt: InferenceAttemptContext | undefined, telemetry: ModelAttemptTelemetry): Promise<void> {
        return attempt ? recordModelAttempt(attempt, telemetry) : Promise.resolve()
    }

    private retryDelay(retryAfter: string | null, fallback: number): number {
        const value = retryAfter?.trim() ?? ""
        if (/^\d+$/.test(value)) return Math.min(Number(value), 10) * 1000
        const date = /^[A-Za-z]{3,9}, /.test(value) ? Date.parse(value) : NaN
        return Number.isFinite(date) ? Math.min(10000, Math.max(0, date - Date.now())) : fallback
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

    private logRequest(model: string, tokens: number, latency: number, success: boolean, error?: string): void {
        this.requestLog.push({
            timestamp: Date.now(),
            model,
            tokens,
            latency,
            success,
            error,
        })

        if (this.requestLog.length > 1000) {
            this.requestLog.shift()
        }

        console.log(`[AI] ${model} - ${tokens} tokens - ${latency}ms - ${success ? "ok" : "failed"}${error ? ` - ${error}` : ""}`)
    }

    getRequestLog() {
        return [...this.requestLog]
    }
}