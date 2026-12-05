import { getUtilityConnection } from "#/core/redis.ts"
import { WORKER_TARGET_KEY, describeLoadedTargets, workerAnnouncement } from "#/core/research/verification/targets.ts"

// Publishes which PostgreSQL/Redis target this process actually loaded, so a
// verification harness can refuse to queue work for a differently-configured worker.
export function announceWorkerTarget(intervalMs = 30_000): () => Promise<void> {
    const announcement = workerAnnouncement(describeLoadedTargets(process.env))
    let stopped = false
    const ttlSeconds = Math.max(90, (intervalMs * 3) / 1000)
    const refresh = () => {
        if (stopped) return
        return getUtilityConnection().set(WORKER_TARGET_KEY, announcement, "EX", ttlSeconds).catch(error => {
            console.warn(`[WORKERS] Target announcement failed: ${(error as Error).message}`)
        })
    }
    void refresh()
    const timer = setInterval(refresh, intervalMs)
    timer.unref()
    return async () => {
        stopped = true
        clearInterval(timer)
        await getUtilityConnection().del(WORKER_TARGET_KEY).catch(() => {})
    }
}
