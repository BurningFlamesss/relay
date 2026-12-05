import { describe, expect, it } from "vitest"
import { assertDisposableTargets, deriveDisposableTargets, readWorkerAnnouncement, workerAnnouncement } from "./targets.ts"

const env = {
    DATABASE_URL: "postgresql://user:super-secret-credential@127.0.0.1:55432/relay",
    REDIS_CONNECTION_STRING: "redis://:redis-secret@127.0.0.1:56379/0",
}

describe("disposable target guard", () => {
    it("rewrites the loaded credentials onto the isolated database and keeps them out of the report", () => {
        const report = assertDisposableTargets(env)
        expect(report.ok).toBe(true)
        expect(report.postgres.target).toBe("relay_test")
        expect(report.redis.target).toBe("db15")
        expect(JSON.stringify(report)).not.toContain("super-secret-credential")
        expect(JSON.stringify(report)).not.toContain("redis-secret")
    })

    it("refuses a non-loopback host and the shared redis database", () => {
        const report = assertDisposableTargets({
            DATABASE_URL: "postgresql://user:pass@db.internal:5432/relay",
            REDIS_CONNECTION_STRING: "redis://redis.internal:6379/0",
        })
        expect(report.ok).toBe(false)
        expect(report.reasons.join(" ")).toMatch(/PostgreSQL host db.internal is not loopback/)
        expect(report.reasons.join(" ")).toMatch(/Redis host redis.internal is not loopback/)
    })

    it("refuses a requested redis database that is not the isolated one", () => {
        const report = assertDisposableTargets({ ...env, RELAY_VERIFY_REDIS_DB: "0" })
        expect(report.ok).toBe(false)
        expect(report.reasons).toContain("Redis logical database 0 is not the isolated test database 15")
    })

    it("refuses a requested database name that is not disposable instead of silently rewriting", () => {
        const report = assertDisposableTargets({ ...env, RELAY_VERIFY_DB_NAME: "relay" })
        expect(report.ok).toBe(false)
        expect(report.reasons).toContain("PostgreSQL database relay is not a disposable relay_test database")
    })

    it("refuses unparseable targets instead of defaulting to something writable", () => {
        const report = assertDisposableTargets({ DATABASE_URL: "not-a-url", REDIS_CONNECTION_STRING: "" })
        expect(report.ok).toBe(false)
        expect(report.reasons).toHaveLength(2)
    })

    it("never rewrites onto a non-disposable name", () => {
        const derived = deriveDisposableTargets({ ...env, RELAY_VERIFY_DB_NAME: "relay" })
        expect(derived.databaseUrl).toBe(env.DATABASE_URL)
    })

    it("round-trips a worker announcement so a mismatched consumer can be refused", () => {
        const report = assertDisposableTargets(env)
        const announced = readWorkerAnnouncement(workerAnnouncement(report, 4242))
        expect(announced).toMatchObject({ fingerprint: report.fingerprint, pid: 4242 })
        expect(readWorkerAnnouncement(null)).toBeNull()
        expect(readWorkerAnnouncement("{")).toBeNull()
    })
})
