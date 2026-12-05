import crypto from 'node:crypto'
import { prisma } from '#/db'
import { researchQueue } from '#/core/queues'
import { ResearchJobIdSchema, ResearchRequestSchema, estimateResearchWork } from '#/schema/research'
import type { ResearchStatus } from '#/generated/prisma/enums'

export class ResearchError extends Error {
  constructor(public status: 400 | 401 | 404 | 409 | 503, message: string) { super(message) }
}

export const ACTIVE_RESEARCH_STATUSES: ResearchStatus[] = [
  'QUEUED', 'PLANNING', 'DISCOVERING', 'CRAWLING', 'EXTRACTING', 'ANALYZING', 'SYNTHESIZING',
]

export function requireResearchOwner(session: { user: { id: string } } | null | undefined) {
  if (!session?.user.id) throw new ResearchError(401, 'Authentication required')
  return session.user.id
}

const digest = (value: string) => crypto.createHash('sha256').update(value).digest('hex')
const normalizeQuestion = (value: string) => value.toLowerCase().trim().replace(/\s+/g, ' ')

// Object keys and set-like constraint arrays have a stable representation.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return JSON.stringify([...new Set(value)].sort())
  if (value && typeof value === 'object') return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`
  return JSON.stringify(value)
}

export async function startResearch(userId: string, input: unknown) {
  const data = ResearchRequestSchema.parse(input)
  const estimate = estimateResearchWork(data)
  const { maxIterations, maxSources, maxPages } = estimate
  const questionHash = digest(normalizeQuestion(data.question))
  const constraints = JSON.parse(canonical(data.constraints ?? {}))
  const requestKey = data.idempotencyKey ? digest(`${userId}:${data.idempotencyKey}`) : undefined
  const sameRequest = (job: { questionHash: string; depth: string; maxIterations: number; maxSources: number; maxPages: number; constraints: unknown }) =>
    job.questionHash === questionHash && job.depth === data.depth && job.maxIterations === maxIterations && job.maxSources === maxSources && job.maxPages === maxPages && canonical(job.constraints ?? {}) === canonical(constraints)

  const admitted = await prisma.$transaction(async tx => {
    // Owner-scoped lock serializes both active duplicate checks and reuse of an
    // idempotency key with different inputs. No global question uniqueness.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`research-admission:${userId}`}, 0))::text`
    if (requestKey) {
      const existing = await tx.researchJob.findFirst({ where: { userId, requestKey } })
      if (existing) {
        if (!sameRequest(existing)) throw new ResearchError(409, 'Idempotency key was used for a different request')
        return { job: existing, reused: true }
      }
    }
    const active = await tx.researchJob.findMany({
      where: { userId, questionHash, status: { in: ACTIVE_RESEARCH_STATUSES } },
      orderBy: { createdAt: 'asc' },
    })
    const duplicate = active.find(sameRequest)
    if (duplicate) return { job: duplicate, reused: true }
    const job = await tx.researchJob.create({ data: {
      id: crypto.randomUUID(), userId, question: data.question, questionHash, requestKey,
      depth: data.depth, maxIterations, maxSources, maxPages, constraints, status: 'QUEUED',
    } })
    return { job, reused: false }
  })

  if (!admitted.reused) {
    const payload = {
      jobId: admitted.job.id, userId, topic: data.question, topicHash: questionHash,
      tier: ({ QUICK: 'LOW', STANDARD: 'MID', DEEP: 'HIGH' } as const)[data.depth],
      depth: data.depth, maxIterations, maxSources, maxPages, filters: data.constraints,
    }
    try {
      await researchQueue.add(`research-${admitted.job.id}`, payload, { jobId: admitted.job.id, priority: 1 })
    } catch {
      // A Redis acknowledgement can fail after acceptance. Guard against
      // overwriting a worker's terminal state and stop any later queued retry.
      await prisma.researchJob.updateMany({
        where: { id: admitted.job.id, userId, status: { in: ACTIVE_RESEARCH_STATUSES } },
        data: { status: 'FAILED', errorMessage: 'Queue dispatch failed. Please submit a new request.', completedAt: new Date() },
      })
      throw new ResearchError(503, 'Research dispatch failed; no completion was reported')
    }
  }
  return { jobId: admitted.job.id, status: admitted.job.status, reused: admitted.reused, estimate }
}

function ownedWhere(userId: string, input: unknown) {
  return { id: ResearchJobIdSchema.parse(input).jobId, userId }
}
function found<T>(value: T | null): T {
  if (value === null) throw new ResearchError(404, 'Research job not found')
  return value
}

export async function getResearchJob(userId: string, input: unknown) {
  return found(await prisma.researchJob.findFirst({ where: ownedWhere(userId, input), include: {
    sources: true, documents: true, evidence: true, findings: true, report: true,
  } }))
}

export async function getResearchStatus(userId: string, input: unknown) {
  return found(await prisma.researchJob.findFirst({ where: ownedWhere(userId, input), select: {
    id: true, status: true, currentStage: true, phaseState: true, iterationsDone: true,
    errorMessage: true, createdAt: true, updatedAt: true, completedAt: true,
  } }))
}

export async function getResearchSources(userId: string, input: unknown) {
  const job = await prisma.researchJob.findFirst({ where: ownedWhere(userId, input), select: {
    sources: { orderBy: { priority: 'desc' } },
  } as const })
  return found(job).sources
}

export async function getResearchEvidence(userId: string, input: unknown) {
  const job = await prisma.researchJob.findFirst({ where: ownedWhere(userId, input), select: {
    evidence: { orderBy: { relevance: 'desc' }, include: { document: { select: { id: true, url: true, title: true, domain: true } } } },
  } as const })
  return found(job).evidence
}

export async function getResearchReport(userId: string, input: unknown) {
  const job = found(await prisma.researchJob.findFirst({ where: ownedWhere(userId, input), select: { report: true } }))
  if (!job.report) throw new ResearchError(404, 'Research report not available yet')
  return job.report
}

export async function listResearch(userId: string) {
  return prisma.researchJob.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 50, select: {
    id: true, question: true, depth: true, status: true, currentStage: true,
    iterationsDone: true, createdAt: true, completedAt: true,
  } })
}

export async function cancelResearch(userId: string, input: unknown) {
  const where = ownedWhere(userId, input)
  const job = found(await prisma.researchJob.findFirst({ where, select: { status: true } }))
  if (job.status === 'CANCELLED') return { success: true }
  const changed = await prisma.researchJob.updateMany({
    where: { ...where, status: { in: ACTIVE_RESEARCH_STATUSES } },
    data: { status: 'CANCELLED', completedAt: new Date() },
  })
  if (!changed.count) throw new ResearchError(409, 'Research already finished')
  // Cancellation is committed first. Polling reconciles if this ephemeral
  // notification is lost; do not undo cancellation on a publication failure.
  const { getPubConnection, redisKeys } = await import('#/core/redis')
  await getPubConnection().publish(redisKeys.progressChannel(where.id), JSON.stringify({ type: 'CANCELLED', status: 'CANCELLED', stage: 'cancelled', jobId: where.id, message: 'Research cancelled', timestamp: Date.now() })).catch(() => undefined)
  return { success: true }
}
