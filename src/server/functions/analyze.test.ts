import { beforeEach, expect, it, vi } from 'vitest'
import './analyze'

const harness = vi.hoisted(() => ({
  handlers: [] as Array<(args: { context: { session: { user: { id: string } } | null }; data: { topic: string } }) => Promise<unknown>>,
  create: vi.fn(), add: vi.fn(), getJobs: vi.fn(), get: vi.fn()
}))
vi.mock('@tanstack/react-start', () => ({
  createServerFn: (options: unknown) => {
    harness.create(options)
    const builder = {
      middleware: () => builder,
      validator: () => builder,
      handler: (handler: typeof harness.handlers[number]) => { harness.handlers.push(handler); return handler }
    }
    return builder
  }
}))
vi.mock('#/middleware/auth.middleware.ts', () => ({ getSessionMiddleware: {} }))
vi.mock('#/core/queues', () => ({ analyzeQueue: { add: harness.add, getJobs: harness.getJobs } }))
vi.mock('#/core/connection', () => ({ connection: { get: harness.get } }))

beforeEach(() => { harness.add.mockClear(); harness.getJobs.mockReset(); harness.get.mockReset() })

it('uses POST and rejects before queue dispatch', async () => {
  expect(harness.create).toHaveBeenNthCalledWith(1, { method: 'POST' })
  await expect(harness.handlers[0]({ context: { session: { user: { id: 'owner' } } }, data: { topic: 'test' } }))
    .rejects.toThrow('no job was queued or credits charged')
  expect(harness.add).not.toHaveBeenCalled()
})

it('preserves old records without presenting simulated reports as verified research', async () => {
  harness.getJobs.mockResolvedValue([
    { data: { jobId: 'existing', userId: 'owner' }, timestamp: 1, getState: async () => 'completed' },
    { data: { jobId: 'private', userId: 'other' }, timestamp: 2, getState: async () => 'completed' }
  ])
  harness.get.mockResolvedValue(JSON.stringify({ report: 'Persisted evidence-backed report' }))
  await expect(harness.handlers[1]({ context: { session: { user: { id: 'owner' } } }, data: { topic: '' } }))
    .resolves.toMatchObject({ id: 'existing', status: 'failed', report: null, error: expect.stringContaining('unverified') })
  expect(harness.get).not.toHaveBeenCalled()
})
