import type { Worker } from "bullmq";
import type { Server } from "node:http";
import { createOrchestratorWorker } from "./orchestrator";
import { createScraperWorker } from "./scraper";
import { createPreprocessWorker } from "./preprocess";
import { createAIWorker } from "./ai";
import { createScoringWorker } from "./scoring";
import { createAnalyzeWorker } from "./analyze";
import { createResearchWorker } from "./research";
import { serverEnv } from "#/env/server.ts";
import { prisma } from "#/db.ts";
import { drainAndCloseQueues } from "../queues";
import { closeAllConnections, getUtilityConnection } from "../redis";
import { announceWorkerTarget } from "./target-announcement.ts";

const REGISTRY: Record<string, () => Worker> = {
    orchestrator: createOrchestratorWorker,
    scraper: createScraperWorker,
    preprocess: createPreprocessWorker,
    ai: createAIWorker,
    scoring: createScoringWorker,
    analyze: createAnalyzeWorker,
    research: createResearchWorker,
}

let started = false

export async function start(): Promise<void> {
    if (started) return
    started = true
    const type = serverEnv.WORKER_TYPE
    const factories = type === "all" ? Object.entries(REGISTRY) : [[type, REGISTRY[type]] as const]
    const workers = factories.map(([name, factory]) => {
        console.log(`[WORKERS] Starting: ${name}`)
        return factory()
    })
    let healthServer: Server | undefined
    let stopping = false
    const announcer: { stop?: () => Promise<void> } = {}

    async function stop(signal: string): Promise<void> {
        if (stopping) return
        stopping = true
        console.log(`[WORKERS] ${signal}: draining in-flight jobs`)
        healthServer?.close()
        const forced = setTimeout(() => process.exit(1), 30_000)
        try {
            await announcer.stop?.()
            await Promise.all(workers.map(worker => worker.close()))
            await drainAndCloseQueues()
            await closeAllConnections()
            await prisma.$disconnect()
            clearTimeout(forced)
            process.exit(signal === "uncaughtException" || signal === "unhandledRejection" ? 1 : 0)
        } catch (error) {
            console.error("[WORKERS] Shutdown failed", error)
            clearTimeout(forced)
            process.exit(1)
        }
    }

    process.once("SIGTERM", () => void stop("SIGTERM"))
    process.once("SIGINT", () => void stop("SIGINT"))
    process.once("uncaughtException", (error) => {
        console.error("[WORKERS] Uncaught exception", error)
        void stop("uncaughtException")
    })
    process.once("unhandledRejection", (error) => {
        console.error("[WORKERS] Unhandled rejection", error)
        void stop("unhandledRejection")
    })

    await Promise.all(workers.map(worker => worker.waitUntilReady()))
    await prisma.$queryRaw`SELECT 1`
    announcer.stop = announceWorkerTarget()

    if (serverEnv.WORKER_HEALTH_PORT) {
        const { createServer } = await import("node:http")
        healthServer = createServer((req, res) => {
            if (req.url !== "/health" || req.method !== "GET") {
                res.writeHead(404).end()
                return
            }
            void (async () => {
                let ready = !stopping && workers.every(worker => worker.isRunning() && !worker.closing)
                try {
                    const clients = await Promise.all(workers.map(worker => worker.client))
                    ready &&= clients.every(client => client.status === "ready")
                    await Promise.all([getUtilityConnection().ping(), prisma.$queryRaw`SELECT 1`])
                } catch {
                    ready = false
                }
                res.writeHead(ready ? 200 : 503, { "Content-Type": "application/json" })
                res.end(JSON.stringify({ status: ready ? "ok" : "unavailable", type, workers: factories.map(([name]) => name) }))
            })().catch((error) => {
                console.error("[WORKERS] Health check failed", error)
                if (!res.headersSent) res.writeHead(503)
                res.end()
            })
        })
        await new Promise<void>((resolve, reject) => {
            healthServer!.once("error", reject)
            healthServer!.listen(Number(serverEnv.WORKER_HEALTH_PORT), "127.0.0.1", resolve)
        })
    }
    console.log(`[WORKERS] Ready: ${factories.map(([name]) => name).join(", ")}`)
}
