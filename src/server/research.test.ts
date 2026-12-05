import { beforeEach, describe, expect, it, vi } from 'vitest'

import { cancelResearch, getResearchEvidence, getResearchJob, getResearchReport, getResearchSources, getResearchStatus, listResearch, startResearch } from './research'
import { createResearchResponse, ownedResearchResponse, testResearchResponse, listResearchResponse } from './research-http'
import { Route as normalRoute } from '#/routes/api/research/index'
import { Route as legacyRoute } from '#/routes/api/test-research/route'

const mocks = vi.hoisted(() => ({
  job: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
  transaction: vi.fn(), lock: vi.fn(), add: vi.fn(), session: vi.fn(), publish: vi.fn(),
}))
vi.mock('#/db', () => ({ prisma: { researchJob: mocks.job, $transaction: mocks.transaction } }))
vi.mock('#/core/queues', () => ({ researchQueue: { add: mocks.add } }))
vi.mock('#/lib/auth', () => ({ auth: { api: { getSession: mocks.session } } }))
vi.mock('#/core/redis', () => ({ getPubConnection: () => ({ publish: mocks.publish }), redisKeys: { progressChannel: (id: string) => `job:${id}:progress` } }))

const request = { question: 'How can we verify research?', depth: 'QUICK', confirmedWork: true } as const
const tx = { researchJob: mocks.job, $queryRaw: mocks.lock }
const httpRequest = (body: string) => new Request('http://localhost/api/research', { method: 'POST', body, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  vi.resetAllMocks()
  mocks.session.mockResolvedValue({ user: { id: 'owner' } })
  mocks.transaction.mockImplementation(async fn => fn(tx))
  mocks.job.findMany.mockResolvedValue([])
  mocks.job.findFirst.mockResolvedValue(null)
  mocks.job.create.mockImplementation(async ({ data }) => data)
  mocks.job.updateMany.mockResolvedValue({ count: 1 })
  mocks.add.mockResolvedValue({})
  mocks.publish.mockResolvedValue(1)
})

describe('research REST boundaries', () => {
  it.each([normalRoute, legacyRoute])('uses the secured HTTP creation handler even on the legacy URL', async route => {
    mocks.session.mockResolvedValue(null)
    const handlers = route.options.server?.handlers as { POST: (context: { request: Request }) => Promise<Response> }
    expect((await handlers.POST({ request: httpRequest(JSON.stringify(request)) })).status).toBe(401)
    expect(mocks.job.create).not.toHaveBeenCalled()
  })

  it('rejects anonymous creation, listing and legacy any-owner lookup', async () => {
    mocks.session.mockResolvedValue(null)
    expect((await createResearchResponse(httpRequest('{}'))).status).toBe(401)
    expect((await listResearchResponse(new Request('http://localhost/api/research'))).status).toBe(401)
    expect((await testResearchResponse(new Request('http://localhost/api/test-research?jobId=secret'))).status).toBe(401)
    expect(mocks.job.findFirst).not.toHaveBeenCalled()
  })

  it.each(['{bad json', '{}', JSON.stringify({ ...request, confirmedWork: false }), JSON.stringify({ ...request, maxPages: 201 }), JSON.stringify({ ...request, userId: 'victim' })])('returns 400 without dispatch for invalid input %s', async body => {
    expect((await createResearchResponse(httpRequest(body))).status).toBe(400)
    expect(mocks.add).not.toHaveBeenCalled()
  })

  it('reads JSON, returns JSON 202 and derives ownership from session', async () => {
    const response = await createResearchResponse(httpRequest(JSON.stringify(request)))
    expect(response.status).toBe(202)
    expect(response.headers.get('Content-Type')).toContain('application/json')
    expect(await response.json()).toMatchObject({ status: 'QUEUED', reused: false, estimate: { maxSources: 10, maxPages: 20 } })
    expect(mocks.job.create.mock.calls[0][0].data.userId).toBe('owner')
  })

  it.each([getResearchJob, getResearchStatus, getResearchSources, getResearchEvidence, getResearchReport, cancelResearch])('hides cross-owner and missing jobs with 404', async action => {
    const response = await ownedResearchResponse(new Request('http://localhost/api/research/secret'), { jobId: 'secret' }, action)
    expect(response.status).toBe(404)
    expect(mocks.job.findFirst.mock.calls[0][0].where).toEqual({ id: 'secret', userId: 'owner' })
  })

  it('status does not require an omitted userId selection to authorize the owner', async () => {
    mocks.job.findFirst.mockResolvedValue({ id: 'owned', status: 'COMPLETED' })
    const response = await ownedResearchResponse(new Request('http://localhost'), { jobId: 'owned' }, getResearchStatus)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ id: 'owned', status: 'COMPLETED' })
    expect(mocks.job.findFirst.mock.calls[0][0].where).toEqual({ id: 'owned', userId: 'owner' })
  })

  it('returns 404 for cross-owner legacy lookup, scoped lists and 503 for an outage', async () => {
    expect((await testResearchResponse(new Request('http://localhost/api/test-research?jobId=secret'))).status).toBe(404)
    await listResearch('owner')
    expect(mocks.job.findMany.mock.calls[0][0].where).toEqual({ userId: 'owner' })
    mocks.session.mockRejectedValue(new Error('private connection details'))
    const response = await createResearchResponse(httpRequest(JSON.stringify(request)))
    expect(response.status).toBe(503)
    expect(await response.text()).not.toContain('private connection details')
  })
})

describe('admission and cancellation', () => {
  it('persists full budgets/constraints and dispatches them unchanged', async () => {
    const constraints = { freshnessDays: 90, excludedDomains: ['example.com'], language: 'en' }
    await startResearch('owner', { ...request, maxPages: 42, maxSources: 19, maxIterations: 2, constraints })
    expect(mocks.job.create.mock.calls[0][0].data).toMatchObject({ maxPages: 42, maxSources: 19, maxIterations: 2, constraints })
    expect(mocks.add.mock.calls[0][1]).toMatchObject({ userId: 'owner', depth: 'QUICK', tier: 'LOW', maxPages: 42, maxSources: 19, maxIterations: 2, filters: constraints })
    expect(mocks.add.mock.calls[0][2].jobId).not.toContain(':')
  })

  it('serializes concurrent normalized active duplicates and only dispatches once', async () => {
    const jobs: Record<string, unknown>[] = []
    let pending = Promise.resolve()
    mocks.transaction.mockImplementation(fn => {
      const result = pending.then(() => fn(tx))
      pending = result.then(() => undefined)
      return result
    })
    mocks.job.findMany.mockImplementation(async ({ where }) => jobs.filter(job => job.userId === where.userId && job.questionHash === where.questionHash))
    mocks.job.create.mockImplementation(async ({ data }) => { jobs.push(data); return data })
    const [a, b] = await Promise.all([
      startResearch('owner', request),
      startResearch('owner', { ...request, question: '  HOW can we   verify research?  ' }),
    ])
    expect(a.jobId).toBe(b.jobId)
    expect(b.reused).toBe(true)
    expect(mocks.add).toHaveBeenCalledTimes(1)
    expect(mocks.lock).toHaveBeenCalledTimes(2)
    const other = await startResearch('different-owner', request)
    expect(other.jobId).not.toBe(a.jobId)
    expect(mocks.add).toHaveBeenCalledTimes(2)
  })

  it('scopes idempotency keys and rejects reuse with different inputs', async () => {
    const input = { ...request, idempotencyKey: 'bd29c913-1900-4d43-bf11-5d2d8ea6c836' }
    await startResearch('owner', input)
    const data = mocks.job.create.mock.calls[0][0].data
    mocks.job.findFirst.mockResolvedValue({ ...data, status: 'COMPLETED' })
    const reused = await startResearch('owner', input)
    expect(reused.reused).toBe(true)
    expect(mocks.add).toHaveBeenCalledTimes(1)
    await expect(startResearch('owner', { ...input, maxPages: 50 })).rejects.toMatchObject({ status: 409 })
    expect(mocks.job.findFirst.mock.calls.at(-1)?.[0].where).toEqual({ userId: 'owner', requestKey: data.requestKey })
  })

  it('compensates failed dispatch instead of stranding a QUEUED record', async () => {
    mocks.add.mockRejectedValue(new Error('Redis unavailable'))
    const response = await createResearchResponse(httpRequest(JSON.stringify(request)))
    expect(response.status).toBe(503)
    expect(mocks.job.updateMany.mock.calls[0][0]).toMatchObject({ where: { userId: 'owner', status: { in: expect.arrayContaining(['QUEUED']) } }, data: { status: 'FAILED', errorMessage: expect.stringContaining('dispatch failed') } })
  })

  it('guards terminal cancellation races and publishes committed cancellation', async () => {
    mocks.job.findFirst.mockResolvedValue({ status: 'PLANNING' })
    mocks.job.updateMany.mockResolvedValueOnce({ count: 0 })
    await expect(cancelResearch('owner', { jobId: 'job' })).rejects.toMatchObject({ status: 409 })
    expect(mocks.publish).not.toHaveBeenCalled()
    await expect(cancelResearch('owner', { jobId: 'job' })).resolves.toEqual({ success: true })
    expect(JSON.parse(mocks.publish.mock.calls[0][1]).status).toBe('CANCELLED')
    const update = mocks.job.updateMany.mock.calls[1][0]
    expect(update.where.status.in).not.toContain('COMPLETED')
    expect(update.where.status.in).not.toContain('CANCELLED')
  })
})
