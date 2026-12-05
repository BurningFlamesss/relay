import { prisma } from '#/db'
import { createSubscriber } from '#/core/connection'
import { jobChannel } from '#/core/queues'
import { ResearchJobIdSchema } from '#/schema/research'
import { getResearchStatus, ResearchError } from './research'
import { requestOwner, researchResponse } from './research-http'

const terminal = new Set(['COMPLETED', 'FAILED', 'CANCELLED', 'REFUNDED'])
const researchPhases: Record<string, string> = {
  planning: 'RESEARCH_PLANNING', discovering: 'RESEARCH_DISCOVERY',
  crawling: 'RESEARCH_CRAWLING', extracting: 'RESEARCH_EXTRACTION', analyzing: 'RESEARCH_ANALYSIS', synthesizing: 'RESEARCH_SYNTHESIS',
}
type Snapshot = { status: string; currentStage?: string | null; currentPhase?: string; errorMessage?: string | null; [key: string]: unknown }

export function progressStreamResponse(request: Request, jobId: string, kind: 'research' | 'analysis') {
  return researchResponse(async () => {
    const userId = await requestOwner(request)
    ResearchJobIdSchema.parse({ jobId })
    const snapshot = async (): Promise<Snapshot> => {
      if (kind === 'research') return getResearchStatus(userId, { jobId })
      // Never accept a ResearchJob ID here merely because the pub/sub channel
      // naming convention is shared with the old AnalysisJob pipeline.
      const job = await prisma.analysisJob.findFirst({ where: { id: jobId, userId }, select: {
        id: true, status: true, currentPhase: true, iterationsDone: true, completedAt: true, idea: true,
      } })
      if (!job) throw new ResearchError(404, 'Analysis job not found')
      return { ...job, result: job.idea }
    }
    await snapshot() // Authenticate + match the correct owned model before allocating Redis.
    return createProgressStream(request.signal, jobChannel(jobId), snapshot, kind)
  })
}

export async function createProgressStream(signal: AbortSignal, channel: string, snapshot: () => Promise<Snapshot>, kind: 'research' | 'analysis' = 'research') {
  const subscriber = createSubscriber()
  const encoder = new TextEncoder()
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined
  let closed = false
  let timer: ReturnType<typeof setInterval> | undefined
  let reconciling: Promise<void> | undefined

  const cleanup = () => {
    if (closed) return
    closed = true
    if (timer) clearInterval(timer)
    signal.removeEventListener('abort', close)
    subscriber.off('message', onMessage)
    subscriber.off('error', close)
    // This connection is dedicated to one stream. Disconnect immediately,
    // including during pending subscribe/reconnect; do not leak a queued quit.
    subscriber.disconnect()
  }
  const close = () => {
    cleanup()
    try { controller?.close() } catch { /* already cancelled */ }
  }
  const send = (event: Record<string, unknown>) => {
    if (closed || !controller) return
    try { controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)) } catch { close() }
  }
  const reconcile = () => {
    if (closed) return Promise.resolve()
    if (reconciling) return reconciling
    reconciling = (async () => {
      try {
        const job = await snapshot() // Every reconciliation remains ownership-scoped.
        const done = terminal.has(job.status)
        const stage = kind === 'analysis'
          ? job.status === 'COMPLETED' ? 'done' : done ? 'error' : 'processing'
          : done ? job.status.toLowerCase() : job.currentStage?.toLowerCase() ?? job.status.toLowerCase()
        const phase = kind === 'research'
          ? researchPhases[(job.currentStage ?? job.status).toLowerCase()] ?? (job.currentStage?.startsWith('RESEARCH_') ? job.currentStage : undefined)
          : job.currentPhase
        send({ ...job, stage, type: 'SNAPSHOT', phase, error: job.errorMessage, timestamp: Date.now() })
        if (done) close()
      } catch {
        // A transport/read error is not a persisted job failure. Close so the
        // browser reconnects; never synthesize FATAL from a database outage.
        close()
      }
    })().finally(() => { reconciling = undefined })
    return reconciling
  }
  function onMessage(_channel: string, message: string) {
    if (closed) return
    try {
      const event = JSON.parse(message)
      if (!event || typeof event !== 'object') return
      if (['DONE', 'FATAL', 'CANCELLED'].includes(event.type) || ['completed', 'failed', 'cancelled', 'done', 'error'].includes(event.stage)) {
        // PostgreSQL, not an old/duplicate pub/sub notification, decides terminal state.
        void reconcile()
      } else {
        send({ ...event, stage: event.stage ?? event.type ?? 'update' })
      }
    } catch { /* Ignore malformed ephemeral events; the next snapshot recovers. */ }
  }

  signal.addEventListener('abort', close, { once: true })
  subscriber.on('message', onMessage)
  subscriber.on('error', close)
  if (signal.aborted) close()
  try {
    if (!signal.aborted) await subscriber.subscribe(channel)
  } catch {
    cleanup()
    throw new ResearchError(503, 'Progress stream unavailable')
  }

  const stream = new ReadableStream<Uint8Array>({
    start(value) {
      controller = value
      if (closed) { value.close(); return }
      // Subscribe before the initial snapshot to close the DB/pubsub race.
      timer = setInterval(() => { void reconcile() }, 3000)
      void reconcile()
    },
    cancel: cleanup,
  })
  return new Response(stream, { headers: {
    'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive', 'X-Accel-Buffering': 'no',
  } })
}
