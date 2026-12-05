import { createEnv } from '@t3-oss/env-core'
import { z } from 'zod'

export const serverEnv = createEnv({
    server: {
        DATABASE_URL: z.url(),
        BETTER_AUTH_URL: z.url(),
        BETTER_AUTH_SECRET: z.string().min(32),
        REDIS_CONNECTION_STRING: z.url(),
        REDIS_CACHE_CONNECTION_STRING: z.url().optional(),
        WORKER_TYPE: z.enum(["all", "orchestrator", "scraper", "preprocess", "ai", "scoring", "analyze", "research"]).default("all"),
        WORKER_HEALTH_PORT: z.string().optional(),
        NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
        OPENROUTER_API_KEY: z.string().optional(),
        // Additional OpenRouter keys (comma-separated) used for rotation when a
        // key hits its daily free-tier quota. Combined with OPENROUTER_API_KEY.
        OPENROUTER_API_KEYS: z.string().optional(),
        OPENROUTER_BASE_URL: z.url().default("https://openrouter.ai/api/v1"),
        OPENROUTER_MODEL_PLANNER: z.string().optional(),
        OPENROUTER_MODEL_EXTRACTOR: z.string().optional(),
        OPENROUTER_MODEL_RESEARCHER: z.string().optional(),
        OPENROUTER_MODEL_SYNTHESIZER: z.string().optional(),
        OPENROUTER_MODEL_FALLBACK: z.string().optional(),
        OPENROUTER_MODEL_INTENT: z.string().optional(),
        OPENROUTER_FALLBACK_MODELS: z.string().optional(),
        CRAWL4AI_URL: z.url().default("http://localhost:11235"),
        CRAWL4AI_API_TOKEN: z.string().optional(),
        RESEARCH_MAX_ITERATIONS: z.coerce.number().int().positive().default(3),
        RESEARCH_MAX_SOURCES: z.coerce.number().int().positive().default(30),
        RESEARCH_MAX_PAGES: z.coerce.number().int().positive().default(100),
        RESEARCH_CRAWL_TIMEOUT_MS: z.coerce.number().int().positive().default(60000),
        RESEARCH_AI_TIMEOUT_MS: z.coerce.number().int().positive().default(120000),
        // Per-document evidence extraction makes one LLM call each, so this cap
        // dominates a job's request budget. Default fits one free-tier OpenRouter
        // key (50 requests/day); raise it (e.g. 60) when using paid credit.
        RESEARCH_MAX_EXTRACTION_DOCS: z.coerce.number().int().positive().default(30),
        // Kind-aware relevance floors: short-form contributions are real reported
        // experience and must not inherit the article-length floor.
        RESEARCH_MIN_WORDS_LONG_FORM: z.coerce.number().int().nonnegative().default(100),
        RESEARCH_MIN_WORDS_SHORT_FORM: z.coerce.number().int().nonnegative().default(30),
        RESEARCH_MIN_CHARS: z.coerce.number().int().nonnegative().default(200),
    },

    runtimeEnv: process.env,

    emptyStringAsUndefined: true,

    onValidationError(issues) {
        throw new Error(`Invalid server environment: ${issues.map(issue => issue.path?.join('.')).join(', ')}`)
    },
})
