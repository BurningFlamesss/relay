/**
 * One-time provisioning of the disposable research verification target.
 *
 *   npx tsx scripts/provision-research-verify.ts
 *
 * Creates the relay_test database when absent, applies pending migrations to it,
 * and provisions a reserved-domain synthetic identity through the normal signup
 * path. Nothing here deletes a database, table or row, and no credential is printed.
 */
import { spawnSync } from "node:child_process"
import crypto from "node:crypto"
import { chmodSync, mkdirSync, writeFileSync } from "node:fs"
import { config } from "dotenv"
import { expand } from "dotenv-expand"
import pg from "pg"
import { assertLocalInfrastructure, deriveDisposableTargets, describePostgres } from "../src/core/research/verification/targets.ts"

expand(config({ path: ".env.local" }))

const identityPath = ".verify/research-identity.json"

function fail(reasons: string[]): never {
    console.error(JSON.stringify({ provisioned: false, reasons }, null, 2))
    process.exit(2)
}

async function main(): Promise<void> {
    const loaded = assertLocalInfrastructure(process.env)
    if (!loaded.ok) fail(loaded.reasons)

    const targets = deriveDisposableTargets(process.env)
    const database = describePostgres(targets.databaseUrl)
    if (!database.trusted) fail(database.reasons)
    console.log(`[target] postgres ${database.host}:${database.port}/${database.target} fp=${database.fingerprint}`)
    console.log(`[target] redis    target must be db15 on a loopback host`)

    const maintenanceUrl = new URL(process.env.DATABASE_URL ?? "")
    maintenanceUrl.pathname = `/${process.env.RELAY_VERIFY_MAINTENANCE_DB ?? "postgres"}`
    const client = new pg.Client({ connectionString: maintenanceUrl.toString(), statement_timeout: 15_000 })
    await client.connect()
    const existing = await client.query<{ datname: string }>("select datname from pg_database where datname = $1", [database.target])
    if (existing.rowCount) {
        console.log(`[database] ${database.target} already exists; no schema was dropped`)
    } else {
        // The name already matched the disposable relay_test pattern, so it is a safe identifier.
        await client.query(`CREATE DATABASE "${database.target}"`)
        console.log(`[database] created ${database.target}`)
    }
    await client.end()

    const migrated = spawnSync("npx", ["prisma", "migrate", "deploy"], {
        env: { ...process.env, DATABASE_URL: targets.databaseUrl },
        stdio: ["ignore", "pipe", "pipe"],
    })
    const migrationOutput = `${migrated.stdout}${migrated.stderr}`
    if (migrated.status !== 0) fail([`prisma migrate deploy failed: ${migrationOutput.split("\n").filter(line => /error/i.test(line)).slice(0, 3).join(" ") || "see npx prisma migrate deploy"}`])
    console.log(`[migrations] applied to ${database.target}`)

    process.env.DATABASE_URL = targets.databaseUrl
    process.env.REDIS_CONNECTION_STRING = targets.redisUrl
    process.env.RELAY_VERIFY_DATABASE_URL = targets.databaseUrl
    process.env.RELAY_VERIFY_REDIS_URL = targets.redisUrl
    // Fixture signup must never reach a real mail transport.
    delete process.env.APP_PASSWORD
    delete process.env.USER

    const { prisma } = await import("#/db.ts")
    const label = process.env.RELAY_VERIFY_USER_LABEL ?? "research-verify"
    const email = `${label}@example.test`
    const select = { id: true, email: true, emailVerified: true }
    let identity = await prisma.user.findUnique({ where: { email }, select })
    if (process.env.RELAY_VERIFY_USER_ID) {
        const supplied = await prisma.user.findUnique({ where: { id: process.env.RELAY_VERIFY_USER_ID }, select })
        if (!supplied) fail([`RELAY_VERIFY_USER_ID ${process.env.RELAY_VERIFY_USER_ID} does not exist in ${database.target}`])
        if (!supplied.email.endsWith("@example.test")) fail([`${supplied.id} is not a reserved synthetic identity; refusing to reuse it`])
        identity = supplied
    } else if (!identity) {
        const { auth } = await import("#/lib/auth.ts")
        const password = crypto.randomBytes(24).toString("base64url")
        await auth.api.signUpEmail({ body: { name: "Research Verifier", email, password } })
        identity = await prisma.user.findUnique({ where: { email }, select })
        if (!identity) fail([`Signup left no user row for ${email}`])
        if (!identity.emailVerified) {
            // Mint and consume a token through the same verification endpoint the app
            // uses, instead of flipping a column by hand or sending real mail.
            const { createEmailVerificationToken } = await import("better-auth/api")
            const { secret } = await auth.$context
            const token = await createEmailVerificationToken(secret, identity.email)
            await auth.api.verifyEmail({
                query: { token },
                headers: new Headers({ origin: process.env.BETTER_AUTH_URL ?? "http://localhost:3000" }),
            }).catch(error => console.warn(`[identity] email verification could not complete: ${(error as Error).message}`))
            identity = await prisma.user.findUniqueOrThrow({ where: { id: identity.id }, select })
        }
        mkdirSync(".verify", { recursive: true })
        writeFileSync(identityPath, JSON.stringify({ userId: identity.id, email, password, httpChecks: identity.emailVerified }, null, 2), { mode: 0o600 })
        chmodSync(identityPath, 0o600)
        console.log(`[identity] created ${identity.id} verified=${identity.emailVerified} credentials=${identityPath} (0600, gitignored)`)
    } else {
        console.log(`[identity] existing ${identity.id} verified=${identity.emailVerified}`)
    }
    process.env.RELAY_VERIFY_USER_ID = identity.id

    const redisOk = await (async () => {
        const { default: IORedis } = await import("ioredis")
        const redis = new IORedis(targets.redisUrl, { maxRetriesPerRequest: 1, connectTimeout: 5000, commandTimeout: 5000, lazyConnect: true })
        try {
            await redis.ping()
            return true
        } catch (error) {
            console.warn(`[redis] unreachable: ${(error as Error).message}`)
            return false
        } finally {
            redis.disconnect()
        }
    })()
    if (!redisOk) fail([`Redis ${loaded.redis.host}:${loaded.redis.port} db${new URL(targets.redisUrl).pathname.slice(1) || "0"} is not reachable`])

    await prisma.$disconnect()
    console.log(`[done] RELAY_VERIFY_USER_ID=${identity.id} npx tsx scripts/verify-research.ts "<question>"`)
}

main().catch(async (error) => {
    console.error(`[runtime] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
})
