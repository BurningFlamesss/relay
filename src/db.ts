import { withAccelerate } from '@prisma/extension-accelerate'
import { PrismaClient } from './generated/prisma/client.js'
import { PrismaPg } from '@prisma/adapter-pg'
import { serverEnv } from './env/server.js';

const adapter = new PrismaPg({
  connectionString: serverEnv.DATABASE_URL,
  connectionTimeoutMillis: 10_000,
  statement_timeout: 30_000,
})

const createPrismaClient = () =>
  new PrismaClient({ adapter }).$extends(withAccelerate())

type ExtendedPrismaClient = ReturnType<typeof createPrismaClient>

declare global {
  var __prisma: ExtendedPrismaClient | undefined
}

export const prisma: ExtendedPrismaClient =
  globalThis.__prisma ?? createPrismaClient()

if (serverEnv.NODE_ENV !== 'production') {
  globalThis.__prisma = prisma
}