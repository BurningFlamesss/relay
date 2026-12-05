import { serverEnv } from "#/env/server.ts";
import IORedis from "ioredis";
import type { Redis, RedisOptions } from "ioredis";
import type { RawSignal, ProgressEvent } from "./types";

const BASE_OPTIONS: RedisOptions = {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    connectTimeout: 10000,
    retryStrategy: (times) => (times > 10 ? null : Math.min(times * 200, 3000))
}

let _worker: Redis | null = null
let _utility: Redis | null = null
let _pub: Redis | null = null
let _sub: Redis | null = null
const _dedicated: Array<Redis> = []

function make(label: string, blocking = false): Redis {
    const connection = new IORedis(serverEnv.REDIS_CONNECTION_STRING, {
        ...BASE_OPTIONS,
        maxRetriesPerRequest: blocking ? null : 1,
        enableOfflineQueue: true,
        ...(blocking ? {} : { commandTimeout: 10_000 }),
    })
    connection.on("error", (error) => console.error(`[REDIS:${label}`, error.message))
    connection.on("connect", () => console.log(`[REDIS:${label} connected`))
    connection.on("reconnecting", () => console.warn(`[REDIS:${label} reconnecting...`))

    return connection
}

export function createDedicatedConnection(label: string): Redis {
    const connection = make(`dedicated:${label}`, true)
    _dedicated.push(connection)

    return connection
}

export const getWorkerConnection = () => _worker ??= make("worker", true)
export const getUtilityConnection = () => _utility ??= make("utility")
export const getPubConnection = () => _pub ??= make("pub")
export const getSubConnection = () => _sub ??= make("sub")

export const redisKeys = {
    signals: (jobId: string, source: string) => `job:${jobId}:signals:${source}`,
    signalCount: (jobId: string) => `job:${jobId}:signal_count`,
    jobLock: (jobId: string) => `job:${jobId}:lock`,
    aiCache: (key: string) => `ai:cache:${key}`,
    reportCache: (jobId: string) => `report:${jobId}`,
    progressChannel: (jobId: string) => `job:${jobId}:progress`,
    domainExclusions: (userId: string) => `user:${userId}:exclusions`,
    preprocessLock: (jobId: string, index: number) => `job:${jobId}:preprocess:${index}`
}

export async function publishProgress(event: ProgressEvent): Promise<void> {
    await getPubConnection()
        .publish(redisKeys.progressChannel(event.jobId), JSON.stringify(event))
        .catch((error) => {
            console.error("[REDIS] publishProgress failed: ", error.message)
        })
}

export async function bufferSignals(jobId: string, source: string, signals: Array<RawSignal>): Promise<void> {
    if (signals.length === 0) {
        return
    }

    const key = redisKeys.signals(jobId, source)
    const serialized = signals.map((signal) => JSON.stringify(signal))

    await getUtilityConnection()
        .pipeline()
        .rpush(key, ...serialized)
        .incrby(redisKeys.signalCount(jobId), signals.length)
        .expire(key, 7_200)
        .exec()
}

export async function drainSignalBuffer(jobId: string, source: string): Promise<Array<RawSignal>> {
    const key = redisKeys.signals(jobId, source)

    const results = await getUtilityConnection().pipeline().lrange(key, 0, -1).del(key).exec()

    if (!results) {
        return []
    }

    const [lrangeResult] = results as Array<[Error | null, unknown]>
    const [error, items] = lrangeResult

    if (error) {
        console.error(`[REDIS] drainSignalBuffer error for ${key}: `, error.message)
        return []
    }

    return ((items as Array<string>) ?? []).map((raw) => {
        try {
            return JSON.parse(raw)
        } catch (error) {
            return null
        }
    }).filter(signal => signal !== null)
}

export async function getTotalSignalCount(jobId: string): Promise<number> {
    const raw = await getUtilityConnection().get(redisKeys.signalCount(jobId))

    return raw ? parseInt(raw, 10) : 0
}

export async function closeAllConnections(): Promise<void> {
    const _singletons = [_worker, _utility, _pub, _sub].filter((connection) => connection !== null)

    await Promise.all([..._singletons, ..._dedicated].map(connection => connection.quit().catch(() => { })))

    _worker = _utility = _pub = _sub = null
    _dedicated.length = 0
}