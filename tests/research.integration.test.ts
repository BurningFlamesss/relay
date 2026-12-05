import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AIRequest } from '#/core/ai/provider'
import type { ModelRole } from '#/core/ai/types'
import type { Worker } from 'bullmq'

import { QueueEvents } from 'bullmq'
import { prisma } from '#/db'
import { researchQueue, drainAndCloseQueues } from '#/core/queues'
import { closeAllConnections, createDedicatedConnection, getUtilityConnection } from '#/core/redis'
import { createResearchWorker } from '#/core/workers/research'
import { startResearch, getResearchJob, getResearchReport, cancelResearch } from '#/server/research'

const fixture = vi.hoisted(() => {
  const database = process.env.RELAY_TEST_DATABASE_URL
  const redis = process.env.RELAY_TEST_REDIS_URL
  if (!database || !redis) throw new Error('Set explicit RELAY_TEST_DATABASE_URL and RELAY_TEST_REDIS_URL for isolated integration fixtures')
  const dbUrl = new URL(database)
  const redisUrl = new URL(redis)
  if (!['127.0.0.1', 'localhost'].includes(dbUrl.hostname) || !dbUrl.pathname.startsWith('/relay_test') || !['127.0.0.1', 'localhost'].includes(redisUrl.hostname) || redisUrl.pathname !== '/15') {
    throw new Error('Integration tests require a local relay_test database and isolated Redis database 15')
  }
  process.env.DATABASE_URL = database
  process.env.REDIS_CONNECTION_STRING = redis
  process.env.REDIS_CACHE_CONNECTION_STRING = redis
  process.env.BETTER_AUTH_URL = 'http://localhost:3000'
  process.env.BETTER_AUTH_SECRET = 'local-integration-fixture-secret-not-for-production'
  process.env.WORKER_TYPE = 'research'
  return {
    plannerCalls: 0, extractionCalls: 0, crawlCalls: 0, failExtraction: 0,
    noEvidence: false, fabricate: false,
    beforeSynthesis: undefined as undefined | (() => Promise<void>),
    quotes: [
      'Our team repeatedly loses time because failed background research jobs have no useful diagnostic message.',
      'I have to manually inspect the queue and database every time a research request stops updating in the browser.',
    ],
  }
})

vi.mock('#/core/research/model-router', () => ({
  createModelRouter: () => ({
    complete: async (request: AIRequest, role: ModelRole) => {
      const text = request.messages.map(message => message.content).join('\n')
      let result: unknown
      if (role === 'planner') {
        fixture.plannerCalls++
        result = {
          question: 'Fixture background research reliability', intent: 'Find attributable reliability complaints',
          subQuestions: ['What diagnostic problems do developers report?'],
          searchQueries: [{ query: 'github research queue reliability', intent: 'technical', priority: 10, expectedSourceTypes: ['TECHNICAL'] }],
          sourceCategories: ['TECHNICAL'], preferredSources: ['github.com'], freshnessRequirement: 'any',
          depth: 'QUICK', estimatedSources: 1, estimatedIterations: 1,
        }
      } else if (role === 'extractor') {
        fixture.extractionCalls++
        if (fixture.failExtraction-- > 0) throw new Error('Controlled transient extraction failure')
        const quote = fixture.quotes.find(value => text.includes(value))
        if (!quote) throw new Error('Fixture extractor received unknown source text')
        result = { evidence: fixture.noEvidence ? [] : [{
          claim: 'Developers report difficulty diagnosing stalled background research jobs.',
          supportingText: fixture.fabricate ? 'This quotation is deliberately absent from the source document.' : quote,
          evidenceType: 'DIRECT_QUOTE', relevance: 0.9, confidence: 0.8,
        }] }
      } else if (role === 'synthesizer') {
        await fixture.beforeSynthesis?.()
        const supplied = JSON.parse(request.messages.find(message => message.role === 'user')!.content) as { evidence: Array<{ id: string }> }
        const ids = supplied.evidence.map(evidence => evidence.id)
        if (!ids.length) throw new Error('Fixture synthesis did not receive real evidence identifiers')
        result = {
          title: 'Controlled fixture: research queue diagnostics',
          executiveSummary: 'This controlled fixture demonstrates two attributable developer reports about background research diagnostics. It is test data, not a verified market opportunity.',
          keyFindings: [{ claim: 'The fixture reports describe difficult background-job diagnostics.', explanation: 'Two independent fixture documents describe inspecting queue state and unclear failure messages; no market demand is inferred.', evidenceIds: ids, confidence: 'medium', category: 'reliability' }],
          detailedAnalysis: [{ heading: 'Observed fixture problems', content: 'These fixture reports support investigating queue visibility, not a validated commercial solution.', evidenceIds: ids }],
          disagreements: [], limitations: ['Controlled source and AI fixtures; no live external research.'],
          conclusion: 'The controlled run preserves source text and citations. Any proposed diagnostic tool remains a hypothesis requiring independent real-world validation.',
        }
      } else throw new Error(`Unexpected fixture model role: ${role}`)
      return { content: JSON.stringify(result), model: 'controlled-fixture', finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } }
    },
  }),
}))

vi.mock('#/core/crawler/service', () => ({
  createCrawlerService: () => ({
    crawlSourceByType: async () => {
      fixture.crawlCalls++
      return [...fixture.quotes, fixture.quotes[0]].map((quote, index) => {
        const content = `${quote}\n\nThis is controlled integration-test source material written to exercise Relay's persistence and evidence association. It is not a quotation collected from an actual person or website. The described difficulty concerns asynchronous research processing, terminal failure state, and report retrieval after a browser refresh. The test must keep the source URL, exact supporting text, and separate document identity available after completion. No customer count, market size, willingness to pay, or commercial confidence is measured by this fixture. This document intentionally contains enough source material to pass the existing minimum length requirement without changing that validation rule. Its author identity and issue number are synthetic, and the test report must describe these limitations rather than presenting the example as actual collected customer research.`
        return {
          url: `https://github.com/relay-fixture/diagnostics/issues/${index + 1}`, success: true,
          title: `Controlled diagnostic report ${index + 1}`, text: content, markdown: content,
          author: `fixture-author-${index + 1}`, publishedAt: '2026-12-01T00:00:00.000Z',
          wordCount: content.split(/\s+/).length, headings: [], links: [], metadata: { fixture: true },
        }
      })
    },
  }),
}))

const appUrl = process.env.RELAY_TEST_APP_URL
let cookie = ''
const http = (path: string, init: RequestInit = {}) => fetch(new URL(path, appUrl), {
  ...init, signal: AbortSignal.timeout(10_000),
  headers: { Cookie: cookie, Origin: new URL(appUrl!).origin, 'Content-Type': 'application/json', ...init.headers },
})
const run = randomUUID()
const owner = process.env.RELAY_TEST_USER_ID ?? `fixture-owner-${run}`
const other = `fixture-other-${run}`
let worker: Worker
let events: QueueEvents
const resources: Array<Worker | QueueEvents> = []
const request = (label: string) => ({
  question: `Fixture ${run}: ${label} background research reliability`, depth: 'QUICK',
  maxSources: 1, maxPages: 2, maxIterations: 1, confirmedWork: true,
  constraints: { preferredSources: ['github.com'], requiredCategories: ['TECHNICAL'] },
})

async function finished(jobId: string) {
  const queued = await researchQueue.getJob(jobId)
  expect(queued).toBeTruthy()
  await queued!.waitUntilFinished(events, 25_000)
  return getResearchJob(owner, { jobId })
}

beforeAll(async () => {
  if (process.env.RELAY_TEST_USER_ID) {
    const existing = await prisma.user.findUniqueOrThrow({ where: { id: owner } })
    if (!existing.email.endsWith('@example.test')) throw new Error('The supplied test identity must use @example.test')
  } else await prisma.user.create({ data: { id: owner, name: 'Controlled fixture owner', email: `${owner}@example.test`, emailVerified: true } })
  await prisma.user.create({ data: { id: other, name: 'Controlled other owner', email: `${other}@example.test`, emailVerified: true } })
  researchQueue.jobsOpts = { ...researchQueue.jobsOpts, attempts: 2, backoff: { type: 'fixed', delay: 20 } }
  await researchQueue.waitUntilReady()
  events = new QueueEvents('research-orchestrator', { connection: createDedicatedConnection('fixture-research-events') })
  resources.push(events)
  await events.waitUntilReady()
  worker = createResearchWorker()
  resources.unshift(worker)
  worker.concurrency = 1
  await worker.waitUntilReady()
  if (appUrl) {
    if (!['localhost', '127.0.0.1'].includes(new URL(appUrl).hostname) || !process.env.RELAY_TEST_USER_ID || !process.env.RELAY_TEST_PASSWORD) throw new Error('HTTP fixtures require a local app and explicit synthetic identity credentials')
    const identity = await prisma.user.findUniqueOrThrow({ where: { id: owner } })
    const response = await http('/api/auth/sign-in/email', { method: 'POST', body: JSON.stringify({ email: identity.email, password: process.env.RELAY_TEST_PASSWORD }) })
    expect(response.status).toBe(200)
    cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    if (!cookie) throw new Error('Controlled fixture sign-in did not establish a session')
  }
})

beforeEach(() => {
  fixture.plannerCalls = fixture.extractionCalls = fixture.crawlCalls = fixture.failExtraction = 0
  fixture.noEvidence = fixture.fabricate = false
  fixture.beforeSynthesis = undefined
})

afterAll(async () => {
  for (const resource of resources) await resource.close()
  await drainAndCloseQueues()
  await closeAllConnections()
  await prisma.$disconnect()
})

describe('real PostgreSQL + BullMQ lifecycle with controlled provider fixtures', () => {
  it('serializes duplicate submissions, persists evidence/findings/report and enforces ownership', async () => {
    await worker.pause()
    const input = request('complete')
    const accepted = await Promise.all([startResearch(owner, input), startResearch(owner, input)])
    expect(accepted[0].jobId).toBe(accepted[1].jobId)
    expect(accepted.filter(result => !result.reused)).toHaveLength(1)
    const jobId = accepted[0].jobId
    expect((await researchQueue.getJob(jobId))?.data.filters).toEqual(input.constraints)
    await worker.resume()
    const job = await finished(jobId)
    expect(job.status).toBe('COMPLETED')
    expect(job.sources).toHaveLength(1)
    expect(job.documents).toHaveLength(2)
    expect(job.evidence).toHaveLength(2)
    expect(job.findings).toHaveLength(1)
    expect(job.iterationsDone).toBe(1)
    expect(job.phaseState).toBeTruthy()
    const ids = new Set(job.evidence.map(evidence => evidence.id))
    for (const evidence of job.evidence) {
      expect(job.documents.find(document => document.id === evidence.documentId)?.content).toContain(evidence.supportingText)
      expect(evidence.jobId).toBe(jobId)
    }
    expect(job.findings[0].evidenceIds.every(id => ids.has(id))).toBe(true)
    expect(await prisma.citation.count({ where: { evidence: { jobId } } })).toBe(2)
    expect((await getResearchReport(owner, { jobId })).id).toBe(job.report!.id)
    await expect(getResearchReport(other, { jobId })).rejects.toMatchObject({ status: 404 })
    const foreign = await startResearch(other, input)
    expect(foreign.jobId).not.toBe(jobId)
    const foreignQueued = await researchQueue.getJob(foreign.jobId)
    await foreignQueued!.waitUntilFinished(events, 25_000)
    expect((await getResearchJob(owner, { jobId })).documents.map(document => document.id)).toEqual(job.documents.map(document => document.id))
    expect(await prisma.researchDocument.count({ where: { jobId: foreign.jobId } })).toBe(2)
  })

  it('resumes persisted phase checkpoints after transient extraction failure without duplicated evidence', async () => {
    fixture.failExtraction = 1
    const { jobId } = await startResearch(owner, request('retry'))
    const job = await finished(jobId)
    expect((await researchQueue.getJob(jobId))!.attemptsMade).toBe(2)
    expect(job.evidence).toHaveLength(2)
    expect(job.findings).toHaveLength(1)
    expect(fixture.plannerCalls).toBe(1)
    expect(fixture.crawlCalls).toBe(1)
  })

  it('keeps queued cancellation terminal and performs no provider work', async () => {
    await worker.pause()
    const { jobId } = await startResearch(owner, request('cancel queued'))
    await cancelResearch(owner, { jobId })
    await worker.resume()
    const queued = await researchQueue.getJob(jobId)
    await queued!.waitUntilFinished(events, 25_000).catch(() => undefined)
    expect((await getResearchJob(owner, { jobId })).status).toBe('CANCELLED')
    expect(fixture.plannerCalls).toBe(0)
    expect(await prisma.researchReport.count({ where: { jobId } })).toBe(0)
  })

  it('lets cancellation during synthesis win over final report completion', async () => {
    await worker.pause()
    const { jobId } = await startResearch(owner, request('cancel active'))
    fixture.beforeSynthesis = () => cancelResearch(owner, { jobId }).then(() => undefined)
    await worker.resume()
    const queued = await researchQueue.getJob(jobId)
    await queued!.waitUntilFinished(events, 25_000).catch(() => undefined)
    expect((await getResearchJob(owner, { jobId })).status).toBe('CANCELLED')
    expect(await prisma.researchReport.count({ where: { jobId } })).toBe(0)
  })

  it.each(['empty', 'fabricated'] as const)('fails honestly for %s evidence', async mode => {
    fixture.noEvidence = mode === 'empty'
    fixture.fabricate = mode === 'fabricated'
    const { jobId } = await startResearch(owner, request(mode))
    const queued = await researchQueue.getJob(jobId)
    await expect(queued!.waitUntilFinished(events, 25_000)).rejects.toThrow()
    await vi.waitFor(async () => expect((await getResearchJob(owner, { jobId })).status).toBe('FAILED'))
    expect(await prisma.researchReport.count({ where: { jobId } })).toBe(0)
  })

  it('persists dispatch failure instead of silently losing a queued request', async () => {
    const input = request('dispatch unavailable')
    const add = vi.spyOn(researchQueue, 'add').mockRejectedValueOnce(new Error('Controlled Redis rejection'))
    try { await expect(startResearch(owner, input)).rejects.toMatchObject({ status: 503 }) } finally { add.mockRestore() }
    const stored = await prisma.researchJob.findFirstOrThrow({ where: { userId: owner, question: input.question } })
    expect(stored.status).toBe('FAILED')
    expect(stored.errorMessage).toContain('dispatch failed')
  })
})

describe.skipIf(!appUrl)('real authenticated HTTP and SSE against the isolated fixture app', () => {
  it('rejects anonymous, malformed, unconfirmed and cross-owner requests', async () => {
    expect((await http('/api/research', { headers: { Cookie: '' } })).status).toBe(401)
    for (const body of ['{bad json', JSON.stringify({ ...request('unconfirmed'), confirmedWork: false }), JSON.stringify({ ...request('invalid'), maxPages: 201 })]) {
      expect((await http('/api/research', { method: 'POST', body })).status).toBe(400)
    }
    const foreign = await prisma.researchJob.findFirstOrThrow({ where: { userId: other } })
    for (const path of [`/api/research/${foreign.id}`, `/api/research/${foreign.id}/report`, `/api/research/stream/${foreign.id}`, `/api/test-research?jobId=${foreign.id}`]) {
      expect((await http(path)).status).toBe(404)
    }
    expect((await http(`/api/research/${foreign.id}/cancel`, { method: 'POST' })).status).toBe(404)
  })

  it('retrieves persisted output and terminal snapshots for multiple observers and reconnect', async () => {
    const saved = await prisma.researchJob.findFirstOrThrow({ where: { userId: owner, question: request('complete').question, status: 'COMPLETED' } })
    for (const endpoint of ['', '/status', '/sources', '/evidence', '/report']) {
      const response = await http(`/api/research/${saved.id}${endpoint}`)
      expect(response.status).toBe(200)
      expect(response.headers.get('Content-Type')).toContain('application/json')
      expect(await response.json()).toBeTruthy()
    }
    const observe = async () => {
      const response = await http(`/api/research/stream/${saved.id}`)
      expect(response.status).toBe(200)
      expect(response.headers.get('Content-Type')).toContain('text/event-stream')
      expect(await response.text()).toContain('"status":"COMPLETED"')
    }
    await Promise.all([observe(), observe()])
    await observe()
  })

  it('reconciles cancellation for two active streams and releases their Redis subscriptions', async () => {
    await worker.pause()
    try {
      const accepted = await http('/api/research', { method: 'POST', body: JSON.stringify(request('http observers')) })
      expect(accepted.status).toBe(202)
      const { jobId } = await accepted.json() as { jobId: string }
      const readers = await Promise.all([1, 2].map(async () => {
        const response = await http(`/api/research/stream/${jobId}`)
        expect(response.status).toBe(200)
        const reader = response.body!.getReader()
        const initial = await reader.read()
        expect(new TextDecoder().decode(initial.value)).toContain('"status":"QUEUED"')
        return reader
      }))
      expect((await http(`/api/research/${jobId}/cancel`, { method: 'POST' })).status).toBe(200)
      for (const reader of readers) {
        let body = ''
        for (;;) {
          const next = await reader.read()
          if (next.done) break
          body += new TextDecoder().decode(next.value)
        }
        expect(body).toContain('"status":"CANCELLED"')
      }
      await vi.waitFor(async () => expect(await getUtilityConnection().pubsub('NUMSUB', `job:${jobId}:progress`)).toEqual([`job:${jobId}:progress`, 0]))
      expect((await getResearchJob(owner, { jobId })).status).toBe('CANCELLED')
    } finally { await worker.resume() }
  })
})
