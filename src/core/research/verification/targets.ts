import { createHash } from "node:crypto"

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"])
const TEST_DATABASE = /^relay_test(?:_[a-z0-9]+)*$/
export const TEST_REDIS_DB = 15
export const WORKER_TARGET_KEY = "relay:worker:target"

export interface TargetDescription {
    kind: "postgres" | "redis"
    host: string
    port: string
    target: string
    trusted: boolean
    reasons: string[]
    fingerprint: string
}

function fingerprint(...parts: string[]): string {
    return createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 12)
}

function parse(url: string): URL | null {
    try {
        return new URL(url)
    } catch {
        return null
    }
}

export function describePostgres(url: string): TargetDescription {
    const parsed = parse(url)
    if (!parsed) {
        return { kind: "postgres", host: "-", port: "-", target: "-", trusted: false, reasons: ["DATABASE_URL is not a parseable URL"], fingerprint: "-" }
    }
    const reasons: string[] = []
    const host = parsed.hostname
    const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""))
    if (!LOOPBACK_HOSTS.has(host)) reasons.push(`PostgreSQL host ${host} is not loopback`)
    if (!TEST_DATABASE.test(database)) reasons.push(`PostgreSQL database ${database} is not a disposable relay_test database`)
    return {
        kind: "postgres", host, port: parsed.port || "5432", target: database,
        trusted: reasons.length === 0, reasons, fingerprint: fingerprint("pg", host, parsed.port || "5432", database),
    }
}

export function describeRedis(url: string): TargetDescription {
    const parsed = parse(url)
    if (!parsed) {
        return { kind: "redis", host: "-", port: "-", target: "-", trusted: false, reasons: ["REDIS_CONNECTION_STRING is not a parseable URL"], fingerprint: "-" }
    }
    const reasons: string[] = []
    const host = parsed.hostname
    const database = parsed.pathname.replace(/^\//, "") || "0"
    if (!LOOPBACK_HOSTS.has(host)) reasons.push(`Redis host ${host} is not loopback`)
    if (database !== String(TEST_REDIS_DB)) reasons.push(`Redis logical database ${database} is not the isolated test database ${TEST_REDIS_DB}`)
    return {
        kind: "redis", host, port: parsed.port || "6379", target: `db${database}`,
        trusted: reasons.length === 0, reasons, fingerprint: fingerprint("redis", host, parsed.port || "6379", database),
    }
}

export function deriveDisposableTargets(env: NodeJS.ProcessEnv): { databaseUrl: string; redisUrl: string } {
    const databaseUrl = env.RELAY_VERIFY_DATABASE_URL ?? rewriteDatabase(env.DATABASE_URL ?? "", env.RELAY_VERIFY_DB_NAME ?? "relay_test")
    const redisUrl = rewriteRedisDb(env.RELAY_VERIFY_REDIS_URL ?? env.REDIS_CONNECTION_STRING ?? "", env.RELAY_VERIFY_REDIS_DB ?? String(TEST_REDIS_DB))
    return { databaseUrl, redisUrl }
}

function rewriteDatabase(url: string, database: string): string {
    if (!url || !TEST_DATABASE.test(database)) return url
    try {
        const parsed = new URL(url)
        parsed.pathname = `/${database}`
        return parsed.toString()
    } catch {
        return url
    }
}

function rewriteRedisDb(url: string, database: string): string {
    if (!url || !/^\d+$/.test(database)) return url
    try {
        const parsed = new URL(url)
        parsed.pathname = `/${database}`
        return parsed.toString()
    } catch {
        return url
    }
}

export interface TargetReport {
    ok: boolean
    reasons: string[]
    postgres: TargetDescription
    redis: TargetDescription
    fingerprint: string
}

// Connection strings live only on ResolvedTargets: a report can be logged or
// attached to a failure payload without leaking credentials.
export interface ResolvedTargets extends TargetReport {
    databaseUrl: string
    redisUrl: string
}

function resolve(databaseUrl: string, redisUrl: string): ResolvedTargets {
    const postgres = describePostgres(databaseUrl)
    const redis = describeRedis(redisUrl)
    return {
        ok: postgres.trusted && redis.trusted,
        reasons: [...postgres.reasons, ...redis.reasons],
        databaseUrl,
        redisUrl,
        postgres,
        redis,
        fingerprint: fingerprint(postgres.fingerprint, redis.fingerprint),
    }
}

function stripUrls({ databaseUrl: _databaseUrl, redisUrl: _redisUrl, ...report }: ResolvedTargets): TargetReport {
    return report
}

// The fingerprint describes the target a process actually connected to, so a
// worker pointed at the shared database cannot match a harness using the test one.
export function describeLoadedTargets(env: NodeJS.ProcessEnv): TargetReport {
    return stripUrls(resolve(env.DATABASE_URL ?? "", env.REDIS_CONNECTION_STRING ?? ""))
}

export function assertDisposableTargets(env: NodeJS.ProcessEnv): TargetReport {
    const targets = deriveDisposableTargets(env)
    return stripUrls(resolve(targets.databaseUrl, targets.redisUrl))
}

// Provisioning may name a database inside the loaded server, so only the host is
// checked here; the database name is validated where it is constructed.
export function assertLocalInfrastructure(env: NodeJS.ProcessEnv): TargetReport {
    const loaded = describeLoadedTargets(env)
    const reasons = [...loaded.postgres.reasons, ...loaded.redis.reasons].filter(reason => reason.includes("loopback"))
    return { ...loaded, ok: reasons.length === 0, reasons }
}

export function workerAnnouncement(report: TargetReport, pid = process.pid): string {
    return JSON.stringify({ fingerprint: report.fingerprint, postgres: report.postgres.fingerprint, redis: report.redis.fingerprint, pid, startedAt: new Date().toISOString() })
}

export function readWorkerAnnouncement(value: string | null): { fingerprint?: string; pid?: number } | null {
    if (!value) return null
    try {
        const parsed: unknown = JSON.parse(value)
        if (!parsed || typeof parsed !== "object") return null
        const record = parsed as Record<string, unknown>
        return {
            fingerprint: typeof record.fingerprint === "string" ? record.fingerprint : undefined,
            pid: typeof record.pid === "number" ? record.pid : undefined,
        }
    } catch {
        return null
    }
}
