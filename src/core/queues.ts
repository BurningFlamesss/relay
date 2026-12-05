import type { Job,JobsOptions} from "bullmq";
import { FlowProducer, Queue, QueueEvents  } from "bullmq";

import { connection } from "./connection";
import type { Stage } from "#/hooks/useAnalysis.tsx";
import type { ResearchRequest } from "#/schema/research.tsx";
import { createHash, randomUUID } from "node:crypto";
import { createDedicatedConnection, getUtilityConnection } from "./redis";
import { PREPROCESS_BATCH_SIZE, QUEUE        } from "./types";
import type {AIJobData, OrchestratorJobData, PreprocessBatchResult, PreprocessJobData, ScoringJobData, ScraperJobData, ScraperResult} from "./types";

export type AnalyzeJobData = {
    jobId: string;
    userId: string;
    topic: string;
}

export type ResearchJobData = {
    jobId: string;
    userId: string;
    topic: string;
    topicHash: string;
    tier: "LOW" | "MID" | "HIGH";
    maxIterations: number;
    maxSources?: number;
    maxPages?: number;
    filters?: ResearchRequest["constraints"];
    depth?: ResearchRequest["depth"];
}

export type AnalyzeJobProgress = {
    stage: Stage;
    result?: string;
    error?: string;
}

export const analyzeQueue = new Queue<AnalyzeJobData>("analyze", { connection, skipVersionCheck: true })

export const jobChannel = (jobId: string) => `job:${jobId}:progress`

const BASE: JobsOptions = {
    removeOnComplete: {
        count: 500, age: 86_400
    },
    removeOnFail: {
        count: 1000, age: 172_800
    },
    attempts: 3,
    backoff: {
        type: "exponential",
        delay: 2_000
    }
}

const CRITICAL: JobsOptions = {
    ...BASE,
    attempts: 5,
    backoff: {
        type: "exponential",
        delay: 3_000
    },
    priority: 1
}

function makeQueue<TData, TResult = unknown>(name: string, options?: JobsOptions) {
    return new Queue<TData, TResult, string, TData, TResult, string>(name, {
        connection: getUtilityConnection(),
        defaultJobOptions: options ?? BASE
    })
}

// Queues

export const orchestratorQueue = makeQueue<OrchestratorJobData>(QUEUE.ORCHESTRATOR, CRITICAL)
export const scraperQueue = makeQueue<ScraperJobData, ScraperResult>(QUEUE.SCRAPER, {
    ...BASE,
    attempts: 4,
    backoff: { type: "exponential", delay: 1000 }
})
export const preprocessQueue = makeQueue<PreprocessJobData, PreprocessBatchResult>(QUEUE.PREPROCESS, {
    ...BASE,
    backoff: { type: "fixed", delay: 1000 }
})
export const aiQueue = makeQueue<AIJobData>(QUEUE.AI, {
    ...CRITICAL,
    attempts: 4,
    backoff: { type: "exponential", delay: 5000 }
})
export const scoringQueue = makeQueue<ScoringJobData>(QUEUE.SCORING, {
    ...BASE,
    backoff: { type: "fixed", delay: 500 }
})
export const dlQueue = makeQueue<{ originalQueue: string; jobData: unknown; error: string }>(QUEUE.DLQ, {
    removeOnComplete: false,
    removeOnFail: false,
    attempts: 1
})

export const researchQueue = makeQueue<ResearchJobData>("research-orchestrator", CRITICAL)


export const scraperQueueEvents = new QueueEvents(QUEUE.SCRAPER, {
    connection: createDedicatedConnection("qevents:scraper")
})
export const preprocessQueueEvents = new QueueEvents(QUEUE.PREPROCESS, {
    connection: createDedicatedConnection("qevents:preprocess")
})
export const aiQueueEvents = new QueueEvents(QUEUE.AI, {
    connection: createDedicatedConnection("qevents:ai")
})
export const scoringQueueEvents = new QueueEvents(QUEUE.SCORING, {
    connection: createDedicatedConnection("qevents:scoring")
})

export const flowProducer = new FlowProducer({
    connection: createDedicatedConnection("flow-producer")
})

export async function enqueueAnalysis(data: OrchestratorJobData): Promise<Job<OrchestratorJobData>> {
    return orchestratorQueue.add(`analysis:${data.topic.slice(0, 40)}`, data, {
        jobId: data.jobId,
        priority: data.tier === "HIGH" ? 1 : data.tier === "MID" ? 5 : 10
    })
}

export async function enqueueScrapers(jobs: Array<{
    name: string;
    data: ScraperJobData
}>): Promise<Array<Job<ScraperJobData, ScraperResult>>> {
    return scraperQueue.addBulk(jobs.map((job) => ({
        name: job.name,
        data: job.data,
        opts: {
            jobId: `${job.data.jobId}-${job.data.source}-iter${job.data.iterationNumber}`,
            attempts: 4,
            backoff: {
                type: "exponential",
                delay: 1500
            }
        }
    })))
}

export async function enqueuePreprocessingBatches(jobId: string, signalIds: Array<string>, batchSize = PREPROCESS_BATCH_SIZE): Promise<Array<Job<PreprocessJobData, PreprocessBatchResult>>> {
    const batches: Array<Array<string>> = []

    for (let index = 0; index < signalIds.length; index += batchSize) {
        batches.push(signalIds.slice(index, index + batchSize))
    }

    return preprocessQueue.addBulk(batches.map((batch, index) => ({
        name: `process:${jobId}:batch${index}`,
        data: {
            jobId, signalIds: batch, batchIndex: index, totalBatches: batches.length
        },
        opts: {
            jobId: `${jobId}-preprocess-${createHash("sha256").update(batch.join(",")).digest("hex").slice(0, 20)}`
        }
    })))
}

export async function enqueueAITask(data: AIJobData): Promise<Job<AIJobData>> {
    const safeCacheKey = data.cacheKey ? createHash("sha256").update(data.cacheKey).digest("hex") : ""
    const dedupJobId = safeCacheKey ? `ai-cache-${safeCacheKey}` : `ai-${data.jobId}-${data.task}-${randomUUID()}`

    return aiQueue.add(`ai:${data.task}`, data, {
        jobId: dedupJobId
    })
}

export async function enqueueResearch(data: ResearchJobData): Promise<Job<ResearchJobData>> {
    return researchQueue.add(`research:${data.topic.slice(0, 40)}`, data, {
        jobId: data.jobId,
        priority: data.tier === "HIGH" ? 1 : data.tier === "MID" ? 5 : 10
    })
}

export async function drainAndCloseQueues(): Promise<void> {
    await Promise.all([
        analyzeQueue,
        orchestratorQueue,
        researchQueue,
        dlQueue,
        scraperQueue,
        preprocessQueue,
        aiQueue,
        scoringQueue
    ].map((queue) => queue.close()))

    await Promise.all([
        scraperQueueEvents,
        preprocessQueueEvents,
        aiQueueEvents,
        scoringQueueEvents
    ].map((event) => event.close()))

    await flowProducer.close()
}