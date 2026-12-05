import { beforeEach, describe, expect, it, vi } from 'vitest'
import { drainAndCloseQueues, enqueueAITask, enqueuePreprocessingBatches, enqueueScrapers } from './queues'

const calls = vi.hoisted(() => ({
  queues: new Map<string, { add: ReturnType<typeof vi.fn>; addBulk: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }>(),
}))
vi.mock('./connection', () => ({ connection: {} }))
vi.mock('./redis', () => ({ getUtilityConnection: () => ({}), createDedicatedConnection: () => ({}) }))
vi.mock('bullmq', () => ({
  Queue: class {
    add = vi.fn(async (name, data, opts) => ({ name, data, opts }))
    addBulk = vi.fn(async (jobs) => jobs)
    close = vi.fn(async () => undefined)
    constructor(name: string) { calls.queues.set(name, this) }
  },
  QueueEvents: class { close = vi.fn(async () => undefined) },
  FlowProducer: class { close = vi.fn(async () => undefined) },
}))

describe('queue contracts', () => {
  beforeEach(() => vi.clearAllMocks())

  it('uses valid custom IDs for cached and uncached AI work', async () => {
    await enqueueAITask({ jobId: 'job-1', task: 'QUERY_ARCHITECTURE', payload: {} })
    await enqueueAITask({ jobId: 'job-1', task: 'QUERY_ARCHITECTURE', payload: {}, cacheKey: 'a:b' })
    for (const call of calls.queues.get('analysis-ai')!.add.mock.calls) {
      expect(call[2].jobId).not.toContain(':')
    }
  })

  it('uses content-specific preprocessing IDs so iterations do not reuse old batches', async () => {
    await enqueuePreprocessingBatches('job-1', ['signal-1', 'signal-2'], 1)
    await enqueuePreprocessingBatches('job-1', ['signal-3'], 1)
    const batches = calls.queues.get('analysis-preprocess')!.addBulk.mock.calls.flatMap(([jobs]) => jobs)
    expect(batches[0].data.totalBatches).toBe(2)
    expect(new Set(batches.map(job => job.opts.jobId)).size).toBe(3)
    expect(batches.every(job => !job.opts.jobId.includes(':'))).toBe(true)
  })

  it('does not add an invalid parent dependency to explicitly awaited scraper work', async () => {
    await enqueueScrapers([{ name: 'source', data: {
      jobId: 'job-1', scrapeJobId: 'scrape-1', source: 'HACKER_NEWS', queries: [],
      topicHash: 'topic', userId: 'user-1', iterationNumber: 0, excludedDomainHashes: [],
    } }])
    const [jobs] = calls.queues.get('analysis-scraper')!.addBulk.mock.calls[0]
    expect(jobs[0].opts.parent).toBeUndefined()
    expect(jobs[0].opts.jobId).not.toContain(':')
  })

  it('closes all queues including orchestration, research and dead letter', async () => {
    await drainAndCloseQueues()
    for (const queue of calls.queues.values()) expect(queue.close).toHaveBeenCalledOnce()
  })
})
