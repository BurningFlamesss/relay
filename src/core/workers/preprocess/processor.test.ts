import { beforeEach, describe, expect, it, vi } from 'vitest'
import { processPreprocessBatch } from './processor'
import { inferBatch } from './infer'

const db = vi.hoisted(() => ({ findMany: vi.fn(), update: vi.fn(), transaction: vi.fn() }))
vi.mock('#/db.ts', () => ({ prisma: { signal: { findMany: db.findMany, update: db.update }, $transaction: db.transaction } }))

beforeEach(() => {
  vi.clearAllMocks()
  db.transaction.mockImplementation((writes: Array<Promise<unknown>>) => Promise.all(writes))
  db.update.mockResolvedValue({})
})

describe('deterministic rule preprocessing', () => {
  it('returns every item across former model batch boundaries without losing priors', async () => {
    const signals = Array.from({ length: 27 }, (_, i) => ({
      quote: i % 2 ? 'completely broken' : 'I would pay for a better tool',
      source: i % 2 ? 'REDDIT' : 'GITHUB_ISSUES'
    }))
    const result = await inferBatch(signals)
    expect(result).toHaveLength(27)
    result.forEach((item, i) => expect(item).toEqual(i % 2
      ? { authorType: 'UNKNOWN', intensityScore: 80, isDemandSignal: false }
      : { authorType: 'DEVELOPER', intensityScore: 40, isDemandSignal: true }))
  })

  it('uses typed, job-scoped writes and preserves discovered intent and rule labels', async () => {
    db.findMany.mockResolvedValue([
      { id: 's1', source: 'GITHUB_ISSUES', quote: 'I would pay for a tool', title: null, authorHandle: null, intentLabel: 'WORKAROUND' },
      { id: 's2', source: 'REDDIT', quote: 'completely broken', title: null, authorHandle: null, intentLabel: null }
    ])
    const result = await processPreprocessBatch({
      data: { jobId: 'owner-job', signalIds: ['s1', 's2', 'foreign'], batchIndex: 0, totalBatches: 1 },
      updateProgress: vi.fn().mockResolvedValue(undefined)
    })
    expect(db.findMany.mock.calls[0][0].where).toEqual({ jobId: 'owner-job', id: { in: ['s1', 's2', 'foreign'] } })
    expect(db.update).toHaveBeenNthCalledWith(1, {
      where: { id: 's1', jobId: 'owner-job' },
      data: { authorType: 'DEVELOPER', intensityScore: 40, isDemandSignal: true, intentLabel: 'WORKAROUND' }
    })
    expect(db.update).toHaveBeenNthCalledWith(2, {
      where: { id: 's2', jobId: 'owner-job' },
      data: { authorType: 'UNKNOWN', intensityScore: 80, isDemandSignal: false, intentLabel: null }
    })
    expect(db.update).toHaveBeenCalledTimes(2)
    expect(result).toEqual({ processed: 2, demandSignalsFound: 1, batchIndex: 0 })
  })

  it('does not write an empty or foreign-only batch', async () => {
    db.findMany.mockResolvedValue([])
    await expect(processPreprocessBatch({ data: { jobId: 'job', signalIds: ['foreign'], batchIndex: 1, totalBatches: 2 }, updateProgress: vi.fn() }))
      .resolves.toEqual({ processed: 0, demandSignalsFound: 0, batchIndex: 1 })
    expect(db.transaction).not.toHaveBeenCalled()
  })
})
