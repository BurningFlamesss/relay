import { beforeEach, expect, it, vi } from 'vitest'
import { redeemCoupon } from './redeem'

const mocks = vi.hoisted(() => ({ transaction: vi.fn(), cacheDel: vi.fn(), coupon: vi.fn(), count: vi.fn(), wallet: vi.fn(), usage: vi.fn(), increment: vi.fn(), ledger: vi.fn() }))
vi.mock('#/middleware/auth.middleware.ts', () => ({ getSessionMiddleware: {} }))
vi.mock('@tanstack/react-start', () => ({ createServerFn: () => {
  const builder = { middleware: () => builder, inputValidator: () => builder, handler: vi.fn() }
  return builder
} }))
vi.mock('#/db.ts', () => ({ prisma: { $transaction: mocks.transaction } }))
vi.mock('#/lib/cache', () => ({ cacheDel: mocks.cacheDel }))

const tx = {
  coupon: { findUnique: mocks.coupon, update: mocks.increment },
  couponUsage: { count: mocks.count, create: mocks.usage },
  creditWallet: { upsert: mocks.wallet }, creditTransaction: { create: mocks.ledger }
}
const conflict = () => Object.assign(new Error('serialization conflict'), { code: 'P2034' })
beforeEach(() => {
  vi.resetAllMocks()
  mocks.coupon.mockResolvedValue({ id: 'coupon', code: 'FIXTURE', status: 'ACTIVE', redemptionType: 'DIRECT_REDEEM', creditAmount: 5, maxUses: 1, usedCount: 0, perUserLimit: 1 })
  mocks.count.mockResolvedValue(0)
  mocks.wallet.mockResolvedValue({ balance: 5, reserved: 0 })
  mocks.cacheDel.mockResolvedValue(undefined)
  mocks.transaction.mockImplementation(async (callback, options) => {
    expect(options).toEqual({ isolationLevel: 'Serializable' })
    return callback(tx)
  })
})

it('retries P2034 with serializable checks and invalidates caches only after commit', async () => {
  mocks.transaction.mockRejectedValueOnce(conflict())
  mocks.ledger.mockImplementation(async () => { expect(mocks.cacheDel).not.toHaveBeenCalled() })
  await expect(redeemCoupon('owner', 'FIXTURE')).resolves.toEqual({ success: true, credits: 5 })
  expect(mocks.transaction).toHaveBeenCalledTimes(2)
  expect(mocks.ledger).toHaveBeenCalledTimes(1)
  expect(mocks.cacheDel).toHaveBeenCalledWith('wallet:owner')
  expect(mocks.cacheDel).toHaveBeenCalledWith('transaction:owner')
})

it('bounds retries at three and does not invalidate on rollback', async () => {
  mocks.transaction.mockRejectedValue(conflict())
  await expect(redeemCoupon('owner', 'FIXTURE')).rejects.toMatchObject({ code: 'P2034' })
  expect(mocks.transaction).toHaveBeenCalledTimes(3)
  expect(mocks.cacheDel).not.toHaveBeenCalled()
})

it('does not retry business failures or unrelated transaction errors', async () => {
  mocks.count.mockResolvedValue(1)
  await expect(redeemCoupon('owner', 'FIXTURE')).rejects.toThrow('Redemption limit reached')
  expect(mocks.transaction).toHaveBeenCalledTimes(1)
  expect(mocks.wallet).not.toHaveBeenCalled()
  mocks.transaction.mockClear().mockRejectedValue(new Error('transaction connection failure'))
  await expect(redeemCoupon('owner', 'FIXTURE')).rejects.toThrow('connection failure')
  expect(mocks.transaction).toHaveBeenCalledTimes(1)
})

it('does not fail an already committed redemption if cache invalidation fails', async () => {
  mocks.cacheDel.mockRejectedValue(new Error('cache unavailable'))
  await expect(redeemCoupon('owner', 'FIXTURE')).resolves.toMatchObject({ success: true })
  expect(mocks.transaction).toHaveBeenCalledTimes(1)
})
