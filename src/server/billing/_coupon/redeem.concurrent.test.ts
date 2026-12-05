import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '#/generated/prisma/client.ts'
import { redeemCoupon } from './redeem'

// Opt-in local PostgreSQL fixture, never a provider or production database.
const databaseUrl = process.env.RELAY_COUPON_TEST_DATABASE_URL
const fixture = vi.hoisted(() => ({ client: undefined as PrismaClient | undefined }))
vi.mock('#/db.ts', () => ({ get prisma() {
  if (!fixture.client) throw new Error('Coupon database fixture not initialized')
  return fixture.client
} }))
vi.mock('#/middleware/auth.middleware.ts', () => ({ getSessionMiddleware: {} }))
vi.mock('#/lib/cache', () => ({ cacheDel: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@tanstack/react-start', () => ({ createServerFn: () => {
  const builder = { middleware: () => builder, inputValidator: () => builder, handler: vi.fn() }
  return builder
} }))

describe.skipIf(!databaseUrl)('coupon concurrent redemption (local PostgreSQL fixture)', () => {
  let client: PrismaClient
  const users: string[] = []
  const coupons: string[] = []

  beforeAll(async () => {
    const target = new URL(databaseUrl!)
    if (!['127.0.0.1', 'localhost'].includes(target.hostname) || target.port !== '55432' || target.pathname !== '/relay') {
      throw new Error('Only the verified disposable relay-audit PostgreSQL target is allowed')
    }
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) })
    fixture.client = client
    await client.$connect()
  })

  afterAll(async () => {
    if (!client) return
    // Delete only records created by this fixture; no reset or schema changes.
    await client.user.deleteMany({ where: { id: { in: users } } })
    await client.coupon.deleteMany({ where: { id: { in: coupons } } })
    await client.$disconnect()
  })

  async function user() {
    const id = `coupon-test-${randomUUID()}`
    await client.user.create({ data: { id, name: 'Coupon fixture', email: `${id}@example.invalid` } })
    users.push(id)
    await client.creditWallet.create({ data: { userId: id, balance: 0, reserved: 0, lifetimeEarned: 0, lifetimeSpent: 0 } })
    return id
  }

  async function coupon(maxUses: number | null, perUserLimit: number) {
    const record = await client.coupon.create({ data: {
      code: `COUPON_TEST_${randomUUID()}`, type: 'FIXED_CREDITS', redemptionType: 'DIRECT_REDEEM',
      creditAmount: 7, maxUses, perUserLimit, applicationCreditPackIds: []
    } })
    coupons.push(record.id)
    return record
  }

  it('enforces a per-user limit under simultaneous requests', async () => {
    const userId = await user()
    const record = await coupon(null, 1)
    const result = await Promise.allSettled([redeemCoupon(userId, record.code), redeemCoupon(userId, record.code)])
    expect(result.filter(item => item.status === 'fulfilled')).toHaveLength(1)
    expect(result.filter(item => item.status === 'rejected')).toHaveLength(1)
    expect(await client.couponUsage.count({ where: { couponId: record.id, userId } })).toBe(1)
    expect(await client.creditTransaction.count({ where: { userId, referenceId: record.id } })).toBe(1)
    expect((await client.creditWallet.findUniqueOrThrow({ where: { userId } })).balance).toBe(7)
    expect((await client.coupon.findUniqueOrThrow({ where: { id: record.id } })).usedCount).toBe(1)
  })

  it('enforces a global limit for simultaneous different users', async () => {
    const owners = await Promise.all([user(), user()])
    const record = await coupon(1, 5)
    const result = await Promise.allSettled(owners.map(owner => redeemCoupon(owner, record.code)))
    expect(result.filter(item => item.status === 'fulfilled')).toHaveLength(1)
    expect(await client.couponUsage.count({ where: { couponId: record.id } })).toBe(1)
    expect(await client.creditTransaction.count({ where: { referenceId: record.id } })).toBe(1)
    const wallets = await client.creditWallet.findMany({ where: { userId: { in: owners } } })
    expect(wallets.reduce((sum, wallet) => sum + wallet.balance, 0)).toBe(7)
    expect((await client.coupon.findUniqueOrThrow({ where: { id: record.id } })).usedCount).toBe(1)
  })
})
