import { beforeEach, expect, it, vi } from 'vitest'
import type { PhaseContext } from '../context'
import { runSynthesis } from './synthesis'
import { flushSignalsToDb } from './scraping'
import { runMarketSizing } from './market-sizing'
import { runPreprocessing } from './preprocessing'
import { runClustering } from './clustering'

const mocks = vi.hoisted(() => ({
  candidate: vi.fn(), signals: vi.fn(), upsert: vi.fn(), createMany: vi.fn(), update: vi.fn(),
  enqueueAI: vi.fn(), drain: vi.fn(), phase: vi.fn(), enqueuePreprocess: vi.fn()
}))
vi.mock('#/db.ts', () => ({ prisma: {
  ideaCandidate: { findFirst: mocks.candidate }, idea: { upsert: mocks.upsert },
  signal: { findMany: mocks.signals, createMany: mocks.createMany }, analysisJob: { update: mocks.update }
} }))
vi.mock('#/core/queues.ts', () => ({
  aiQueueEvents: {}, scraperQueueEvents: {}, preprocessQueueEvents: {},
  enqueueAITask: mocks.enqueueAI, enqueueScrapers: vi.fn(), enqueuePreprocessingBatches: mocks.enqueuePreprocess
}))
vi.mock('#/core/redis.ts', () => ({ drainSignalBuffer: mocks.drain, publishProgress: vi.fn() }))
vi.mock('../phase-tracker', () => ({ updatePhase: mocks.phase, loadPhaseOutput: vi.fn() }))
vi.mock('#/core/research/model-router.ts', () => ({ createModelRouter: vi.fn() }))

function context(): PhaseContext {
  // These phases do not access the BullMQ job; all I/O is fixture-controlled.
  return { jobId: 'job', userId: 'owner', isDone: () => false, progress: vi.fn(), phaseDone: vi.fn() } as unknown as PhaseContext
}

beforeEach(() => vi.resetAllMocks())

it('persists the actual composite score and matching breakdown on create and update', async () => {
  const breakdown = { problemScore: 0.9, competitionScore: 0.2, compositeScore: 0.73 }
  mocks.candidate.mockResolvedValue({ id: 'candidate', clusterId: 'cluster', compositeScore: 0.73, competitionScore: 0.2, scoringBreakdown: breakdown })
  mocks.signals.mockResolvedValue([{ quote: 'Actual source text', source: 'REDDIT', intentLabel: 'COMPLAINT' }])
  mocks.enqueueAI.mockResolvedValue({ waitUntilFinished: async () => ({ problemStatement: 'fixture', confidenceLevels: {}, riskFactors: [] }) })
  await runSynthesis(context())
  const write = mocks.upsert.mock.calls[0][0]
  expect(write.create).toMatchObject({ compositeScore: 0.73, scoringBreakdown: breakdown })
  expect(write.update).toMatchObject({ compositeScore: 0.73, scoringBreakdown: breakdown })
  expect(mocks.signals.mock.calls[0][0].where).toEqual({ jobId: 'job', clusterId: 'cluster' })
})

it('preserves discovery intent when buffered signals are persisted', async () => {
  mocks.drain.mockResolvedValue([{ url: 'https://example.com/a', urlHash: 'hash', quote: 'Fixture source text', intentLabel: 'WORKAROUND' }])
  await flushSignalsToDb('job', ['REDDIT'], false)
  expect(mocks.createMany.mock.calls[0][0].data[0]).toMatchObject({ jobId: 'job', source: 'REDDIT', intentLabel: 'WORKAROUND' })
  expect(mocks.createMany.mock.calls[0][0].data[0].publishedAt).toBeUndefined()
})

it('fails the market placeholder instead of claiming measured data exists', async () => {
  await expect(runMarketSizing(context())).rejects.toThrow('No market data was collected')
  expect(mocks.phase).toHaveBeenLastCalledWith('job', 'MARKET_SIZING', 'FAILED', expect.any(Object))
  expect(mocks.phase.mock.calls.some(call => call[2] === 'COMPLETED')).toBe(false)
})

it('selects unprocessed signals by intensity, not by already-known discovery intent', async () => {
  mocks.signals.mockResolvedValue([])
  await runPreprocessing(context(), true)
  expect(mocks.signals.mock.calls[0][0].where).toEqual({ jobId: 'job', intensityScore: null })
})

it.each([{ signals: [] }, { signals: [{ id: 'unclustered', clusterId: null }] }])('fails incomplete clustering before calling AI for $signals', async ({ signals }) => {
  mocks.signals.mockResolvedValue(signals)
  await expect(runClustering(context())).rejects.toThrow('Original problem clustering not available')
  expect(mocks.enqueueAI).not.toHaveBeenCalled()
  expect(mocks.phase).toHaveBeenLastCalledWith('job', 'PROBLEM_CLUSTER_SYNTHESIS', 'FAILED', expect.any(Object))
})

it('does not turn a failed preprocessing batch into completed preprocessing', async () => {
  mocks.signals.mockResolvedValue([{ id: 'signal' }])
  mocks.enqueuePreprocess.mockResolvedValue([{ waitUntilFinished: async () => { throw new Error('write failed') } }])
  await expect(runPreprocessing(context())).rejects.toThrow('write failed')
  expect(mocks.phase.mock.calls.some(call => call[2] === 'COMPLETED')).toBe(false)
})
