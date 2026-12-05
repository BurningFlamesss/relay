import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createProgressStream, progressStreamResponse } from './research-stream'
import { Route as researchRoute } from '#/routes/api/research/stream/$jobId/route'
import { Route as analysisRoute } from '#/routes/api/stream/$jobId/route'

const mocks = vi.hoisted(() => ({ research: vi.fn(), analysis: vi.fn(), session: vi.fn(), subscriber: vi.fn() }))
vi.mock('#/db', () => ({ prisma: { researchJob: { findFirst: mocks.research }, analysisJob: { findFirst: mocks.analysis } } }))
vi.mock('#/lib/auth', () => ({ auth: { api: { getSession: mocks.session } } }))
vi.mock('#/core/queues', () => ({ jobChannel: (id: string) => `job:${id}:progress`, researchQueue: {} }))
vi.mock('#/core/connection', () => ({ createSubscriber: mocks.subscriber }))

class Subscriber extends EventEmitter {
  subscribe = vi.fn().mockResolvedValue(1)
  disconnect = vi.fn()
}
let subscriber: Subscriber
const decoder = new TextDecoder()
const decode = (data: Uint8Array | undefined) => JSON.parse(decoder.decode(data).replace(/^data: /, '').trim())

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  mocks.session.mockResolvedValue({ user: { id: 'owner' } })
  mocks.research.mockResolvedValue({ id: 'job', status: 'PLANNING', currentStage: 'RESEARCH_PLANNING' })
  mocks.analysis.mockResolvedValue({ id: 'job', status: 'RUNNING', currentPhase: 'PREFLIGHT' })
  subscriber = new Subscriber()
  mocks.subscriber.mockReturnValue(subscriber)
})
afterEach(() => { vi.useRealTimers() })

describe('stream authorization', () => {
  it.each([researchRoute, analysisRoute])('rejects anonymous requests before allocating Redis', async route => {
    mocks.session.mockResolvedValue(null)
    const handlers = route.options.server?.handlers as { GET: (context: { request: Request; params: { jobId: string } }) => Promise<Response> }
    const response = await handlers.GET({ request: new Request('http://localhost'), params: { jobId: 'job' } })
    expect(response.status).toBe(401)
    expect(mocks.subscriber).not.toHaveBeenCalled()
  })

  it.each(['research', 'analysis'] as const)('rejects cross-owner %s IDs before allocating Redis', async kind => {
    const query = kind === 'research' ? mocks.research : mocks.analysis
    query.mockResolvedValue(null)
    const response = await progressStreamResponse(new Request('http://localhost'), 'private', kind)
    expect(response.status).toBe(404)
    expect(query.mock.calls[0][0].where).toEqual({ id: 'private', userId: 'owner' })
    expect(mocks.subscriber).not.toHaveBeenCalled()
  })

  it('does not use a research job to authorize the legacy analysis stream', async () => {
    mocks.analysis.mockResolvedValue(null)
    expect((await progressStreamResponse(new Request('http://localhost'), 'research-id', 'analysis')).status).toBe(404)
    expect(mocks.research).not.toHaveBeenCalled()
    expect(mocks.subscriber).not.toHaveBeenCalled()
  })
})

describe('stream snapshots and cleanup', () => {
  it('does not claim that planning started while queued', async () => {
    mocks.research.mockResolvedValue({ status: 'QUEUED', currentStage: null })
    const response = await progressStreamResponse(new Request('http://localhost'), 'job', 'research')
    const reader = response.body!.getReader()
    const event = decode((await reader.read()).value)
    expect(event.status).toBe('QUEUED')
    expect(event.phase).toBeUndefined()
    await reader.cancel()
  })

  it.each(['COMPLETED', 'FAILED', 'CANCELLED'])('sends persisted %s snapshot and closes without waiting for pub/sub', async status => {
    mocks.research.mockResolvedValue({ status, currentStage: 'RESEARCH_SYNTHESIS', errorMessage: status === 'FAILED' ? 'No evidence' : null })
    const response = await progressStreamResponse(new Request('http://localhost'), 'job', 'research')
    const reader = response.body!.getReader()
    const event = decode((await reader.read()).value)
    expect(event).toMatchObject({ status, stage: status.toLowerCase(), type: 'SNAPSHOT' })
    expect((await reader.read()).done).toBe(true)
    expect(subscriber.disconnect).toHaveBeenCalledTimes(1)
    expect(subscriber.listenerCount('message')).toBe(0)
    expect(subscriber.listenerCount('error')).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('subscribes before the authoritative snapshot and polls through lost DONE', async () => {
    const sequence: string[] = []
    subscriber.subscribe.mockImplementation(async () => { sequence.push('subscribe'); return 1 })
    const snapshot = vi.fn().mockImplementation(async () => { sequence.push('snapshot'); return { status: 'PLANNING' } })
    const response = await createProgressStream(new AbortController().signal, 'job:job:progress', snapshot)
    const reader = response.body!.getReader()
    expect(decode((await reader.read()).value).status).toBe('PLANNING')
    expect(sequence).toEqual(['subscribe', 'snapshot'])
    snapshot.mockResolvedValue({ status: 'COMPLETED' })
    await vi.advanceTimersByTimeAsync(3000)
    expect(decode((await reader.read()).value).status).toBe('COMPLETED')
    expect((await reader.read()).done).toBe(true)
    expect(subscriber.disconnect).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['abort', 'cancel', 'error'] as const)('cleans listeners, timers and subscriber on %s', async action => {
    const abort = new AbortController()
    const response = await progressStreamResponse(new Request('http://localhost', { signal: abort.signal }), 'job', 'research')
    const reader = response.body!.getReader()
    await reader.read()
    if (action === 'abort') abort.abort()
    if (action === 'cancel') await reader.cancel()
    if (action === 'error') subscriber.emit('error', new Error('disconnect'))
    expect(subscriber.disconnect).toHaveBeenCalledTimes(1)
    expect(subscriber.listenerCount('message')).toBe(0)
    expect(subscriber.listenerCount('error')).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    expect((await reader.read()).done).toBe(true)
  })

  it('returns 503 and cleans up failed subscription', async () => {
    subscriber.subscribe.mockRejectedValue(new Error('offline'))
    const response = await progressStreamResponse(new Request('http://localhost'), 'job', 'research')
    expect(response.status).toBe(503)
    expect(subscriber.disconnect).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rechecks ownership and authoritative status after a terminal notification', async () => {
    const response = await progressStreamResponse(new Request('http://localhost'), 'job', 'research')
    const reader = response.body!.getReader()
    await reader.read()
    mocks.research.mockResolvedValue({ status: 'CANCELLED' })
    subscriber.emit('message', 'job:job:progress', JSON.stringify({ type: 'DONE' }))
    expect(decode((await reader.read()).value).status).toBe('CANCELLED')
    expect(mocks.research.mock.calls.every(([query]) => query.where.userId === 'owner')).toBe(true)
    expect((await reader.read()).done).toBe(true)
  })

  it('closes when an owned job disappears during reconciliation', async () => {
    const response = await progressStreamResponse(new Request('http://localhost'), 'job', 'research')
    const reader = response.body!.getReader()
    await reader.read()
    mocks.research.mockResolvedValue(null)
    await vi.advanceTimersByTimeAsync(3000)
    expect((await reader.read()).done).toBe(true)
    expect(subscriber.disconnect).toHaveBeenCalledTimes(1)
  })

  it('reconciles legacy terminal snapshots without exposing a research model', async () => {
    mocks.analysis.mockResolvedValue({ status: 'COMPLETED', idea: { title: 'Owned idea' } })
    const response = await progressStreamResponse(new Request('http://localhost'), 'job', 'analysis')
    const reader = response.body!.getReader()
    expect(decode((await reader.read()).value)).toMatchObject({ stage: 'done', result: { title: 'Owned idea' } })
    expect((await reader.read()).done).toBe(true)
    expect(mocks.research).not.toHaveBeenCalled()
  })
})
