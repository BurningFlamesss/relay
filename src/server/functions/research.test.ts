import { describe, expect, it, vi } from 'vitest'
import { startResearchFn, getResearchJobFn, getResearchStatusFn } from './research'
import { publicTestStartResearchFn, publicTestGetResearchJobFn, publicTestResearchPollFn } from './public-test-research'
import { testStartResearchFn, testGetResearchJobFn, testResearchPollFn } from './test-research'

const harness = vi.hoisted(() => ({
  handlers: [] as Array<(input: { context: { session: null }; data: unknown }) => unknown>,
  methods: [] as Array<unknown>, middleware: vi.fn(),
}))
vi.mock('@tanstack/react-start', () => ({ createServerFn: (options: unknown) => {
  harness.methods.push(options)
  const builder = {
    middleware: (value: unknown) => { harness.middleware(value); return builder },
    inputValidator: () => builder,
    handler: (fn: typeof harness.handlers[number]) => { harness.handlers.push(fn); return fn },
  }
  return builder
} }))
vi.mock('#/middleware/auth.middleware', () => ({ getSessionMiddleware: 'session-middleware' }))
vi.mock('#/db', () => ({ prisma: {} }))
vi.mock('#/core/queues', () => ({ researchQueue: {} }))

describe('server-function boundaries', () => {
  it('makes creation and cancellation POST-only and includes session middleware', () => {
    expect(harness.methods[1]).toEqual({ method: 'POST' })
    expect(harness.methods[8]).toEqual({ method: 'POST' })
    expect(harness.middleware).toHaveBeenCalledTimes(9)
    expect(harness.middleware).toHaveBeenCalledWith(['session-middleware'])
  })

  it('rejects anonymous callers in every handler before database/queue work', async () => {
    for (const handler of harness.handlers) {
      await expect(Promise.resolve().then(() => handler({ context: { session: null }, data: { jobId: 'private' } }))).rejects.toMatchObject({ status: 401 })
    }
  })

  it('keeps both sets of legacy test names as identical authenticated functions', () => {
    expect(publicTestStartResearchFn).toBe(startResearchFn)
    expect(testStartResearchFn).toBe(startResearchFn)
    expect(publicTestGetResearchJobFn).toBe(getResearchJobFn)
    expect(testGetResearchJobFn).toBe(getResearchJobFn)
    expect(publicTestResearchPollFn).toBe(getResearchStatusFn)
    expect(testResearchPollFn).toBe(getResearchStatusFn)
  })
})
