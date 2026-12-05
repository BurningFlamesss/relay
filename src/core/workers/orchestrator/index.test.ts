import { beforeEach, expect, it, vi } from 'vitest'
import { UnrecoverableError } from 'bullmq'
import type { Job } from 'bullmq'
import type { OrchestratorJobData } from '#/core/types'
import { recordUnavailableAnalysis, rejectUnverifiedAnalysis } from './index'

const fixture = vi.hoisted(() => ({ update: vi.fn(), add: vi.fn(), publish: vi.fn() }))
vi.mock('#/db.ts', () => ({ prisma: { analysisJob: { updateMany: fixture.update } } }))
vi.mock('#/core/queues.ts', () => ({ dlQueue: { add: fixture.add } }))
vi.mock('#/core/redis.ts', () => ({ getWorkerConnection: vi.fn(), publishProgress: fixture.publish }))

beforeEach(() => { vi.clearAllMocks(); fixture.update.mockResolvedValue({ count: 1 }) })
const job = { data: { jobId: 'job', userId: 'owner' } } as Job<OrchestratorJobData>

it('rejects legacy queued work before cached or incomplete phases can produce success', async () => {
  await expect(rejectUnverifiedAnalysis()).rejects.toBeInstanceOf(UnrecoverableError)
  expect(fixture.update).not.toHaveBeenCalled()
  expect(fixture.publish).not.toHaveBeenCalled()
})

it('records a scoped failure without promising an unimplemented refund', async () => {
  await recordUnavailableAnalysis(job, new Error('unavailable'))
  expect(fixture.update).toHaveBeenCalledWith({ where: { id: 'job', userId: 'owner', status: { in: ['QUEUED', 'RUNNING', 'ITERATING'] } }, data: { status: 'FAILED' } })
  expect(fixture.add.mock.calls[0][2].jobId).toBe('analysis-unavailable-job')
  expect(fixture.publish.mock.calls[0][0].message).toContain('require reconciliation')
  expect(fixture.publish.mock.calls[0][0].message).not.toContain('will be refunded')
})

it('does not overwrite cancellation or completion or publish a false fatal event', async () => {
  fixture.update.mockResolvedValue({ count: 0 })
  await recordUnavailableAnalysis(job, new Error('unavailable'))
  expect(fixture.add).not.toHaveBeenCalled()
  expect(fixture.publish).not.toHaveBeenCalled()
})
