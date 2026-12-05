/**
 * End-to-end research verification against a disposable PostgreSQL/Redis target.
 *
 *   npx tsx scripts/verify-research.ts "What do developers report about X?"
 *
 * The loaded DATABASE_URL/REDIS_CONNECTION_STRING are reused only for their host,
 * port and credentials; the database name and logical Redis database are forced
 * onto the isolated test targets so an accidental run cannot touch real work.
 */
import crypto from "node:crypto"
import { spawn } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { config } from "dotenv"
import { expand } from "dotenv-expand"
import { assertDisposableTargets, deriveDisposableTargets, WORKER_TARGET_KEY, readWorkerAnnouncement } from "../src/core/research/verification/targets.ts"
import { verifyResearchSnapshot } from "../src/core/research/verification/integrity.ts"
import type { ResearchSnapshot } from "../src/core/research/verification/integrity.ts"
import { resolveOutcome, VERIFY_EXIT, VERIFY_EXIT_NAME } from "../src/core/research/verification/outcome.ts"

expand(config({ path: ".env.local" }))

const TERMINAL = new Set(["COMPLETED", "FAILED", "CANCELLED"])
const POLL_MS = 2000

function flag(name: string, fallback: string): string {
    const value = process.env[name]
    return value && value !== "" ? value : fallback
}

function isAlive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

function emit(report: Record<string, unknown>, code: number): never {
    console.log(JSON.stringify(report, null, 2))
    stopWorker("hard")
    process.exit(code)
    throw new Error("unreachable")
}

let workerPid: number | undefined

// A detached child is its own process group leader, so the whole tree dies with it.
// Without this an interrupted run leaves a worker consuming the shared queue name
// and silently picking up the next run's jobs.
function stopWorker(signal: "term" | "hard"): void {
    if (!workerPid) return
    try {
        process.kill(-workerPid, signal === "term" ? "SIGTERM" : "SIGKILL")
    } catch {
        // Already exited.
    }
}

process.on("exit", () => stopWorker("hard"))

async function main(): Promise<void> {
    const targets = assertDisposableTargets(process.env)
    const urls = deriveDisposableTargets(process.env)
    console.log(`[target] postgres ${targets.postgres.host}:${targets.postgres.port}/${targets.postgres.target} fp=${targets.postgres.fingerprint}`)
    console.log(`[target] redis   ${targets.redis.host}:${targets.redis.port}/${targets.redis.target} fp=${targets.redis.fingerprint}`)
    console.log(`[target] combined fingerprint ${targets.fingerprint}`)
    if (!targets.ok) emit({ verdict: "UNSAFE_TARGET", reasons: targets.reasons }, VERIFY_EXIT.UNSAFE_TARGET)
    process.env.DATABASE_URL = urls.databaseUrl
    process.env.REDIS_CONNECTION_STRING = urls.redisUrl
    process.env.RELAY_VERIFY_DATABASE_URL = urls.databaseUrl
    process.env.RELAY_VERIFY_REDIS_URL = urls.redisUrl

    const provisioned = existsSync(".verify/research-identity.json")
        ? String(JSON.parse(readFileSync(".verify/research-identity.json", "utf8")).userId ?? "")
        : ""
    const ownerId = flag("RELAY_VERIFY_USER_ID", flag("RELAY_TEST_USER_ID", provisioned))
    if (!ownerId) emit({ verdict: "UNSAFE_TARGET", reasons: ["No synthetic identity: run npm run verify:research:provision or set RELAY_VERIFY_USER_ID"] }, VERIFY_EXIT.UNSAFE_TARGET)

    const providerMode = flag("RELAY_VERIFY_PROVIDER", "live")
    if (providerMode === "live" && flag("RELAY_VERIFY_ALLOW_PROVIDER", "") !== "1") {
        emit({ verdict: "UNSAFE_TARGET", reasons: ["Live model calls cost money and are not authorized. Set RELAY_VERIFY_ALLOW_PROVIDER=1 for an authorized run, or RELAY_VERIFY_PROVIDER=local with RELAY_VERIFY_PROVIDER_BASE_URL for a fixture endpoint."] }, VERIFY_EXIT.UNSAFE_TARGET)
    }

    const { default: IORedis } = await import("ioredis")
    const { prisma } = await import("#/db.ts")
    const { getWorkerConnection } = await import("#/core/redis.ts")
    const { startResearch, cancelResearch, ACTIVE_RESEARCH_STATUSES } = await import("#/server/research.ts")

    const identity = await prisma.user.findUnique({ where: { id: ownerId }, select: { id: true, email: true, emailVerified: true } })
    if (!identity) emit({ verdict: "UNSAFE_TARGET", reasons: [`${ownerId} does not exist on ${targets.postgres.target}; run scripts/provision-research-verify.ts`] }, VERIFY_EXIT.UNSAFE_TARGET)
    if (!identity.email.endsWith("@example.test")) emit({ verdict: "UNSAFE_TARGET", reasons: [`${ownerId} is not a reserved synthetic identity (@example.test)`] }, VERIFY_EXIT.UNSAFE_TARGET)

    const externalWorker = flag("RELAY_VERIFY_WORKER", "spawn") === "external"
    let workerChild: ReturnType<typeof spawn> | undefined
    const workerExit: { reason: string | null } = { reason: null }
    const control = new IORedis(urls.redisUrl, { maxRetriesPerRequest: 1, commandTimeout: 5000, connectTimeout: 5000 })

    async function announcedWorker(): Promise<{ fingerprint?: string; pid?: number } | null> {
        return readWorkerAnnouncement(await control.get(WORKER_TARGET_KEY))
    }

    if (externalWorker) {
        const announced = await announcedWorker()
        if (!announced?.fingerprint) emit({ verdict: "UNSAFE_TARGET", reasons: ["No worker announced a target fingerprint in redis db 15. Start one with RELAY_VERIFY_* targets or let the harness spawn it."] }, VERIFY_EXIT.UNSAFE_TARGET)
        if (announced.fingerprint !== targets.fingerprint) emit({ verdict: "UNSAFE_TARGET", reasons: [`Worker consumes ${announced.fingerprint} but the harness targets ${targets.fingerprint}`] }, VERIFY_EXIT.UNSAFE_TARGET)
        console.log(`[worker] external ${announced.fingerprint} pid=${announced.pid ?? "-"}`)
    } else {
        // A live worker on this target would consume this run's queue, and an
        // interrupted earlier run can leave one behind. Refuse instead of racing it.
        const squatter = await announcedWorker()
        if (squatter?.pid && squatter.pid !== process.pid && isAlive(squatter.pid)) {
            emit({ verdict: "RUNTIME", reasons: [`Worker pid ${squatter.pid} is still consuming target ${targets.fingerprint}; stop it before verifying.`] }, VERIFY_EXIT.RUNTIME)
        }
        // A leftover announcement from a crashed worker must not look like a match.
        await control.del(WORKER_TARGET_KEY).catch(() => {})
        workerChild = spawn(process.execPath, ["--import", "tsx", "workers/start.ts"], {
            env: {
                ...process.env, DATABASE_URL: urls.databaseUrl, REDIS_CONNECTION_STRING: urls.redisUrl,
                REDIS_CACHE_CONNECTION_STRING: urls.redisUrl, WORKER_TYPE: "research", WORKER_HEALTH_PORT: "0",
                ...(providerMode === "local" ? {
                    // A fixture endpoint must never receive a real provider credential.
                    OPENROUTER_BASE_URL: flag("RELAY_VERIFY_PROVIDER_BASE_URL", "http://127.0.0.1:8787"),
                    OPENROUTER_API_KEY: "fixture-key", OPENROUTER_API_KEYS: "",
                } : {}),
            },
            detached: true,
            stdio: ["ignore", "pipe", "pipe"],
        })
        workerPid = workerChild.pid
        const prefix = (stream: NodeJS.ReadableStream, label: string) => {
            let buffer = ""
            stream.on("data", chunk => {
                buffer += chunk.toString()
                const lines = buffer.split("\n")
                buffer = lines.pop() ?? ""
                for (const line of lines) if (line.trim()) console.log(`${label} ${line}`)
            })
        }
        prefix(workerChild.stdout!, "[worker]")
        prefix(workerChild.stderr!, "[worker:err]")
        workerChild.on("exit", (code, signal) => {
            workerExit.reason = `code=${code ?? "null"} signal=${signal ?? "null"}`
        })
        const deadline = Date.now() + 30_000
        let announced = await announcedWorker()
        while (!announced?.fingerprint && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 500))
            announced = await announcedWorker()
        }
        if (!announced?.fingerprint) emit({ verdict: "RUNTIME", reasons: ["The spawned worker never announced a target fingerprint."] }, VERIFY_EXIT.RUNTIME)
        if (announced.fingerprint !== targets.fingerprint) emit({ verdict: "UNSAFE_TARGET", reasons: [`Spawned worker announced ${announced.fingerprint}, expected ${targets.fingerprint}`] }, VERIFY_EXIT.UNSAFE_TARGET)
        if (announced.pid && workerPid && announced.pid !== workerPid) {
            emit({ verdict: "RUNTIME", reasons: [`The announced consumer is pid ${announced.pid}, not the spawned worker ${workerPid}; another worker is on this target.`] }, VERIFY_EXIT.RUNTIME)
        }
        console.log(`[worker] dedicated pid=${announced.pid ?? "?"} fingerprint=${announced.fingerprint}`)
    }

    const question = process.argv.slice(2).join(" ").trim() || flag("RELAY_VERIFY_QUESTION", "What do developers report about Docker build disk usage in CI?")
    const depth = flag("RELAY_VERIFY_DEPTH", "QUICK") as "QUICK" | "STANDARD" | "DEEP"
    const maxSources = Number(flag("RELAY_VERIFY_MAX_SOURCES", "3"))
    const maxPages = Number(flag("RELAY_VERIFY_MAX_PAGES", "3"))
    // A leftover non-terminal job would be silently reused by the duplicate check,
    // turning this run into a poll of a job no worker owns any more.
    const stale = await prisma.researchJob.findMany({
        where: { userId: ownerId, status: { in: [...ACTIVE_RESEARCH_STATUSES] } },
        select: { id: true, status: true, updatedAt: true },
    })
    for (const orphan of stale) {
        console.log(`[stale] cancelling ${orphan.id} (${orphan.status}, last write ${orphan.updatedAt.toISOString()})`)
        await cancelResearch(ownerId, { jobId: orphan.id }).catch(error => console.error(`[stale] could not cancel ${orphan.id}: ${(error as Error).message}`))
    }
    const accepted = await startResearch(ownerId, {
        question, depth, confirmedWork: true, maxSources, maxPages,
        idempotencyKey: flag("RELAY_VERIFY_IDEMPOTENCY_KEY", crypto.randomUUID()),
    })
    const jobId = accepted.jobId
    console.log(`[job] ${jobId} status=${accepted.status} reused=${accepted.reused} budget=${JSON.stringify(accepted.estimate)}`)

    const deadlineMs = Number(flag("RELAY_VERIFY_DEADLINE_MS", "300000"))
    const startedAt = Date.now()
    const seen = new Set<string>()
    let timedOut = true
    let status = "QUEUED"
    while (Date.now() - startedAt < deadlineMs) {
        if (workerExit.reason) {
            await cancelResearch(ownerId, { jobId }).catch(() => undefined)
            emit({ verdict: "RUNTIME", reasons: [`The dedicated worker exited (${workerExit.reason}) before the job reached a terminal state.`], jobId }, VERIFY_EXIT.RUNTIME)
        }
        const job = await prisma.researchJob.findUnique({ where: { id: jobId }, select: { status: true, currentStage: true, errorMessage: true } })
        if (!job) emit({ verdict: "RUNTIME", reasons: ["The job record disappeared while polling."] }, VERIFY_EXIT.RUNTIME)
        status = job.status
        const key = `${job.status}|${job.currentStage ?? "-"}`
        if (!seen.has(key)) {
            seen.add(key)
            console.log(`[${Math.round((Date.now() - startedAt) / 1000)}s] ${key}`)
        }
        if (TERMINAL.has(job.status)) {
            timedOut = false
            break
        }
        await new Promise(resolve => setTimeout(resolve, POLL_MS))
    }

    if (timedOut) {
        console.warn(`[timeout] cancelling ${jobId} after ${deadlineMs}ms`)
        await cancelResearch(ownerId, { jobId }).catch(error => console.error(`[timeout] cancellation failed: ${(error as Error).message}`))
        const after = await prisma.researchJob.findUnique({ where: { id: jobId }, select: { status: true } })
        status = after?.status ?? status
    }

    const snapshot: ResearchSnapshot = {
        job: await prisma.researchJob.findUniqueOrThrow({
            where: { id: jobId },
            select: { id: true, userId: true, status: true, currentStage: true, failureCode: true, errorMessage: true, question: true, maxSources: true, maxPages: true, iterationsDone: true },
        }),
        sources: await prisma.researchSource.findMany({ where: { jobId }, select: { id: true, name: true, domain: true, crawlStatus: true, pagesCrawled: true, crawlError: true }, orderBy: { id: "asc" } }),
        documents: await prisma.researchDocument.findMany({ where: { jobId }, select: { id: true, url: true, domain: true, status: true, wordCount: true, content: true, sourceId: true, author: true, errorMessage: true }, orderBy: { id: "asc" } }),
        evidence: await prisma.evidence.findMany({ where: { jobId }, select: { id: true, documentId: true, claim: true, supportingText: true, startOffset: true, endOffset: true, relevance: true, confidence: true }, orderBy: { id: "asc" } }),
        findings: await prisma.researchFinding.findMany({ where: { jobId }, select: { id: true, claim: true, evidenceIds: true }, orderBy: { order: "asc" } }),
        report: await prisma.researchReport.findUnique({ where: { jobId }, select: { executiveSummary: true, conclusion: true, keyFindings: true, detailedAnalysis: true, disagreements: true, limitations: true, sources: true } }),
    }

    const { issues, coverage } = verifyResearchSnapshot(snapshot, ownerId)
    const phaseState = (await prisma.researchJob.findUnique({ where: { id: jobId }, select: { phaseState: true } }))?.phaseState ?? null
    const attempts = await prisma.modelInvocation.findMany({ where: { researchJobId: jobId }, select: { phase: true, attempt: true, success: true, usageKnown: true, totalTokens: true, costUsd: true, errorCode: true }, orderBy: { createdAt: "asc" } })
    const modelCalls = attempts.length
    const maxModelCalls = Number(flag("RELAY_VERIFY_MAX_MODEL_CALLS", "0"))
    const allIssues = [...issues]
    if (maxModelCalls > 0 && modelCalls > maxModelCalls) allIssues.push(`Persisted ${modelCalls} model attempts above the ${maxModelCalls} cap`)
    // A completed job that recorded nothing means the scope or the ceiling is not wired,
    // which is exactly the claim this harness exists to test.
    if (status === "COMPLETED" && modelCalls === 0) allIssues.push("Completed job persisted no model attempt telemetry")
    const outcome = resolveOutcome({ status, failureCode: snapshot.job.failureCode, issues: allIssues, timedOut })

    const summary = {
        verdict: outcome.code === VERIFY_EXIT.SUCCESS ? "PASS" : VERIFY_EXIT_NAME[outcome.code],
        exitCode: outcome.code,
        reason: outcome.reason,
        providerMode,
        worker: externalWorker ? "external" : "spawned",
        target: { postgres: `${targets.postgres.host}:${targets.postgres.port}/${targets.postgres.target}`, redis: `${targets.redis.host}:${targets.redis.port}/${targets.redis.target}`, fingerprint: targets.fingerprint },
        elapsedMs: Date.now() - startedAt,
        job: { id: jobId, status: snapshot.job.status, stage: snapshot.job.currentStage, failureCode: snapshot.job.failureCode ?? null, iterationsDone: snapshot.job.iterationsDone, errorMessage: snapshot.job.errorMessage ?? null },
        coverage,
        modelCalls,
        telemetry: {
            attempts: modelCalls,
            failed: attempts.filter(attempt => !attempt.success).length,
            usageKnown: attempts.filter(attempt => attempt.usageKnown).length,
            totalTokens: attempts.reduce((sum, attempt) => sum + (attempt.totalTokens ?? 0), 0),
            costReportedUsd: attempts.reduce((sum, attempt) => sum + Number(attempt.costUsd ?? 0), 0),
            byPhase: Object.fromEntries([...new Set(attempts.map(attempt => attempt.phase ?? "-"))].map(phase => [phase, attempts.filter(attempt => (attempt.phase ?? "-") === phase).length])),
            errorCodes: Object.fromEntries([...new Set(attempts.flatMap(attempt => attempt.errorCode ? [attempt.errorCode] : []))].map(code => [code, attempts.filter(attempt => attempt.errorCode === code).length])),
        },
        issues: allIssues,
        staleJobsCancelled: stale.map(job => job.id),
        phaseState,
    }
    const outputPath = flag("RELAY_VERIFY_JSON", "")
    if (outputPath) writeFileSync(outputPath, JSON.stringify(summary, null, 2))
    await control.quit().catch(() => {})
    if (workerPid) {
        stopWorker("term")
        const drained = Date.now() + 15_000
        while (isAlive(workerPid) && Date.now() < drained) await new Promise(resolve => setTimeout(resolve, 250))
        stopWorker("hard")
    }
    await getWorkerConnection().quit().catch(() => {})
    await prisma.$disconnect()
    if (outputPath) console.log(`[json] ${outputPath}`)
    console.log(JSON.stringify(summary, null, 2))
    process.exit(outcome.code)
}

main().catch(async (error) => {
    console.error("[runtime]", error instanceof Error ? error.message : error)
    const { prisma } = await import("#/db.ts").catch(() => ({ prisma: null as null | { $disconnect: () => Promise<void> } }))
    await prisma?.$disconnect().catch(() => {})
    process.exit(VERIFY_EXIT.RUNTIME)
})
