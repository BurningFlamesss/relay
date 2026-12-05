import { beforeEach, expect, it, vi } from 'vitest'
import { getRecentTransaction } from './transactions'

const mocks = vi.hoisted(() => ({ findMany: vi.fn(), cacheGet: vi.fn(), cacheSet: vi.fn() }))
vi.mock('#/db.ts', () => ({ prisma: { creditTransaction: { findMany: mocks.findMany } } }))
vi.mock('#/lib/cache', () => ({ cacheGet: mocks.cacheGet, cacheSet: mocks.cacheSet }))
beforeEach(() => { vi.clearAllMocks(); mocks.cacheGet.mockResolvedValue(null) })

it('awaits the lazy Prisma query before caching actual transaction rows', async () => {
  const rows = [{ id: 'tx', amount: 5, type: 'COUPON', description: null, createdAt: new Date('2026-12-05') }]
  let executed = false
  mocks.findMany.mockReturnValue({ then: (resolve: (value: typeof rows) => void) => { executed = true; resolve(rows) } })
  mocks.cacheSet.mockImplementation(async (_key, value) => {
    expect(executed).toBe(true)
    expect(JSON.parse(value)).toEqual(JSON.parse(JSON.stringify(rows)))
  })
  await expect(getRecentTransaction('owner')).resolves.toEqual(rows)
  expect(mocks.cacheSet).toHaveBeenCalledWith('transaction:owner', JSON.stringify(rows), 5)
})

it('returns the same date shape from cached rows without another query', async () => {
  mocks.cacheGet.mockResolvedValue(JSON.stringify([{ id: 'tx', amount: 5, type: 'COUPON', description: null, createdAt: '2026-12-05T00:00:00.000Z' }]))
  const result = await getRecentTransaction('owner')
  expect(result[0].createdAt).toEqual(new Date('2026-12-05'))
  expect(mocks.findMany).not.toHaveBeenCalled()
})
