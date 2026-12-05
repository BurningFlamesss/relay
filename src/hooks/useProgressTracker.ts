import { useEffect, useRef, useState, useCallback } from 'react'
import type { ProgressEvent, PhaseType, ScrapingSourceType } from '#/core/types'

export interface OperationLog {
  id: string
  type: ProgressEvent['type'] | 'SNAPSHOT' | 'CANCELLED'
  timestamp: number
  message: string
  source?: ScrapingSourceType
  url?: string
  error?: string
  duration?: number
  signalCount?: number
  metadata?: Record<string, unknown>
}

export interface PhaseProgress {
  phase: PhaseType
  status: 'pending' | 'running' | 'completed' | 'failed'
  startedAt?: number
  completedAt?: number
  message?: string
}

export interface ProgressState {
  operations: OperationLog[]
  phases: [PhaseType, PhaseProgress][]
  currentPhase: PhaseType | null
  status: string | null
  signalCount: number
  iteration: number
  isComplete: boolean
  hasError: boolean
  startedAt: number | null
  lastEventAt: number | null
  connected: boolean
  isCancelled: boolean
  connectionError: string | null
}

const STORAGE_KEY_PREFIX = 'relay-progress-'

const INITIAL_STATE: ProgressState = {
  operations: [],
  phases: [],
  currentPhase: null,
  status: null,
  signalCount: 0,
  iteration: 0,
  isComplete: false,
  hasError: false,
  startedAt: null,
  lastEventAt: null,
  connected: false,
  isCancelled: false,
  connectionError: null,
}

export interface UseProgressTrackerOptions {
  /** SSE endpoint. Defaults to `/api/stream/${jobId}` (analysis flow). */
  streamUrl?: string
  onComplete?: () => void
  onError?: (error: string) => void
  onCancelled?: () => void
  /** Maximum number of operations retained (default 200). */
  maxOperations?: number
  /** Persist progress so it survives reloads/navigation (default true). */
  persist?: boolean
}

export function useProgressTracker(
  jobId: string | null,
  options?: UseProgressTrackerOptions
) {
  const maxOperations = options?.maxOperations ?? 200
  const persist = options?.persist ?? true

  const [state, setState] = useState<ProgressState>(INITIAL_STATE)
  const [connectionAttempt, setConnectionAttempt] = useState(0)

  const esRef = useRef<EventSource | null>(null)
  const operationsRef = useRef<OperationLog[]>([])
  const phasesRef = useRef<Map<PhaseType, PhaseProgress>>(new Map())
  const maxSignalRef = useRef(0)
  const optionsRef = useRef(options)
  optionsRef.current = options

  let store: Storage | null = null
  try { store = typeof window !== 'undefined' && persist ? window.sessionStorage : null } catch { /* storage disabled */ }

  // Load persisted state whenever the job changes
  useEffect(() => {
    // Reset in-memory state first so switching jobs never shows stale data
    operationsRef.current = []
    phasesRef.current = new Map()
    maxSignalRef.current = 0
    setState(INITIAL_STATE)

    if (!jobId || !store) return

    const storageKey = STORAGE_KEY_PREFIX + jobId
    try {
      const savedState = store.getItem(storageKey)
      if (!savedState) return
      const parsed = JSON.parse(savedState) as Partial<ProgressState>
      operationsRef.current = (parsed.operations ?? []).filter(operation => operation.type !== 'SNAPSHOT')
      phasesRef.current = new Map(parsed.phases ?? [])
      maxSignalRef.current = parsed.signalCount ?? 0

      setState({
        operations: operationsRef.current,
        phases: parsed.phases ?? [],
        currentPhase: parsed.currentPhase ?? null,
        status: null,
        signalCount: parsed.signalCount ?? 0,
        iteration: parsed.iteration ?? 0,
        // Cached progress is display-only. Always reconnect for authoritative state.
        isComplete: false,
        hasError: false,
        isCancelled: false,
        connectionError: null,
        startedAt: parsed.startedAt ?? null,
        lastEventAt: parsed.lastEventAt ?? null,
        connected: false,
      })
    } catch (e) {
      console.error('Failed to load saved progress:', e)
    }
  }, [jobId, store])

  // Persist state whenever it changes
  useEffect(() => {
    if (!jobId || !store) return
    try {
      store.setItem(
        STORAGE_KEY_PREFIX + jobId,
        JSON.stringify({ ...state, operations: state.operations.slice(0, maxOperations) })
      )
    } catch {
      // localStorage may be full/unavailable - ignore
    }
  }, [jobId, store, state, maxOperations])

  const handleProgressEvent = useCallback((raw: Record<string, unknown>) => {
    const type = typeof raw.type === 'string' ? raw.type as OperationLog['type'] : 'SNAPSHOT'
    const timestamp = typeof raw.timestamp === 'number' ? raw.timestamp : Date.now()
    const message =
      (raw.message as string) ||
      getDefaultMessage(type, raw)

    const operation: OperationLog = {
      id: `${type}-${timestamp}-${Math.random().toString(36).slice(2, 8)}`,
      type,
      timestamp,
      message,
      source: raw.source as ScrapingSourceType | undefined,
      url: typeof raw.url === 'string' ? raw.url : extractUrl(raw.metadata),
      error: raw.error as string | undefined,
      duration: raw.duration as number | undefined,
      signalCount: raw.signalCount as number | undefined,
      metadata: raw.metadata as Record<string, unknown> | undefined,
    }

    if (type !== 'SNAPSHOT') operationsRef.current = [operation, ...operationsRef.current].slice(0, maxOperations)

    // Update phase map from explicit PHASE_* events
    const phase = raw.phase as PhaseType | undefined
    if (phase && (type === 'PHASE_START' || type === 'PHASE_COMPLETE' || type === 'PHASE_FAILED')) {
      const existing = phasesRef.current.get(phase)
      if (type === 'PHASE_START') {
        phasesRef.current.set(phase, {
          phase,
          status: 'running',
          startedAt: timestamp,
          message,
        })
      } else if (type === 'PHASE_COMPLETE') {
        phasesRef.current.set(phase, {
          phase,
          status: 'completed',
          startedAt: existing?.startedAt,
          completedAt: timestamp,
          message,
        })
      } else {
        phasesRef.current.set(phase, {
          phase,
          status: 'failed',
          startedAt: existing?.startedAt,
          completedAt: timestamp,
          message,
        })
      }
    }

    if (raw.type === 'SNAPSHOT' && raw.phaseState && typeof raw.phaseState === 'object') {
      phasesRef.current.clear()
      for (const [name, checkpoint] of Object.entries(raw.phaseState)) {
        if (!checkpoint || typeof checkpoint !== 'object') continue
        const saved = checkpoint as { status?: string; summary?: string }
        if (!['RUNNING', 'COMPLETED', 'FAILED'].includes(saved.status ?? '')) continue
        const savedPhase = name as PhaseType
        phasesRef.current.set(savedPhase, { phase: savedPhase, status: saved.status!.toLowerCase() as PhaseProgress['status'], message: saved.summary })
      }
    }
    const terminalStatus = getTerminalStatus(raw)

    // Signal/source counts are published cumulatively - track the max seen.
    if (typeof raw.signalCount === 'number' && raw.signalCount > maxSignalRef.current) {
      maxSignalRef.current = raw.signalCount
    }

    setState(prev => ({
      operations: operationsRef.current,
      phases: Array.from(phasesRef.current.entries()),
      currentPhase: type === 'SNAPSHOT' ? phase ?? null : phase ?? prev.currentPhase,
      status: typeof raw.status === 'string' ? raw.status : type === 'PHASE_START' ? 'RUNNING' : prev.status,
      signalCount: maxSignalRef.current,
      iteration: typeof raw.iterationsDone === 'number' ? raw.iterationsDone : prev.iteration,
      isComplete: terminalStatus === 'COMPLETED',
      hasError: terminalStatus === 'FAILED',
      isCancelled: terminalStatus === 'CANCELLED',
      connectionError: null,
      startedAt: prev.startedAt ?? timestamp,
      lastEventAt: timestamp,
      connected: !terminalStatus,
    }))

    if (terminalStatus === 'COMPLETED') optionsRef.current?.onComplete?.()
    if (terminalStatus === 'FAILED') optionsRef.current?.onError?.((raw.error as string) || 'Research failed')
    if (terminalStatus === 'CANCELLED') optionsRef.current?.onCancelled?.()
  }, [maxOperations])

  // Connect to the SSE stream
  useEffect(() => {
    if (!jobId) return

    let retryCount = 0
    const maxRetries = 8
    let cancelled = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    const stop = () => {
      cancelled = true
      if (retryTimer) clearTimeout(retryTimer)
      esRef.current?.close()
      esRef.current = null
    }

    const streamUrl = options?.streamUrl ?? `/api/stream/${jobId}`

    const connectSSE = () => {
      if (cancelled) return
      esRef.current?.close()

      const es = new EventSource(streamUrl)
      esRef.current = es

      es.onopen = () => {
        if (!cancelled && esRef.current === es) setState(prev => ({ ...prev, connected: true, connectionError: null }))
      }

      es.onmessage = (e) => {
        if (cancelled || esRef.current !== es) return
        try {
          const parsed = JSON.parse(e.data) as Record<string, unknown>
          if (getTerminalStatus(parsed)) stop()
          handleProgressEvent(parsed)
        } catch (err) {
          console.error('Failed to parse SSE:', err)
        }
      }

      es.onerror = () => {
        if (cancelled || esRef.current !== es) return
        es.close()
        esRef.current = null
        setState(prev => ({ ...prev, connected: false }))

        if (retryCount < maxRetries) {
          retryCount++
          const delay = Math.min(1000 * Math.pow(2, retryCount - 1), 15000)
          retryTimer = setTimeout(connectSSE, delay)
        } else {
          setState(prev => ({ ...prev, connectionError: 'Live updates disconnected. Retry to recover the saved job status.' }))
        }
      }
    }

    connectSSE()

    return stop
  }, [jobId, options?.streamUrl, handleProgressEvent, connectionAttempt])

  const clearProgress = useCallback(() => {
    if (jobId && store) {
      try { store.removeItem(STORAGE_KEY_PREFIX + jobId) } catch { /* storage disabled */ }
    }
    operationsRef.current = []
    phasesRef.current = new Map()
    maxSignalRef.current = 0
    setState(INITIAL_STATE)
  }, [jobId, store])

  return {
    ...state,
    clearProgress,
    reconnect: () => setConnectionAttempt(value => value + 1),
  }
}

export function getTerminalStatus(raw: Record<string, unknown>): 'COMPLETED' | 'FAILED' | 'CANCELLED' | null {
  const status = String(raw.status ?? '').toUpperCase()
  if (status === 'COMPLETED' || status === 'FAILED' || status === 'CANCELLED') return status
  if (status === 'REFUNDED') return 'FAILED'
  if (raw.type === 'DONE' || raw.stage === 'completed' || raw.stage === 'done') return 'COMPLETED'
  if (raw.type === 'FATAL' || raw.stage === 'failed' || raw.stage === 'error') return 'FAILED'
  if (raw.type === 'CANCELLED' || raw.stage === 'cancelled') return 'CANCELLED'
  return null
}

function extractUrl(metadata?: unknown): string | undefined {
  if (!metadata || typeof metadata !== 'object') return undefined
  const meta = metadata as Record<string, unknown>
  const candidate = meta.url ?? meta.sourceUrl ?? meta.target
  return typeof candidate === 'string' ? candidate : undefined
}

function getDefaultMessage(type: string, raw: Record<string, unknown>): string {
  const source = raw.source ?? 'source'
  switch (type) {
    case 'PHASE_START':
      return `Starting ${raw.phase ?? 'phase'}...`
    case 'PHASE_COMPLETE':
      return `Completed ${raw.phase ?? 'phase'}`
    case 'PHASE_FAILED':
      return `Failed ${raw.phase ?? 'phase'}`
    case 'SCRAPE_SOURCE_START':
      return `Starting to scrape ${source}...`
    case 'SCRAPE_SOURCE_DONE':
      return `Finished scraping ${source}`
    case 'SCRAPE_SOURCE_FAILED':
      return `Failed to scrape ${source}`
    case 'CRAWL_URL_START':
      return `Crawling ${raw.url ?? 'URL'}...`
    case 'CRAWL_URL_DONE':
      return `Crawled ${raw.url ?? 'URL'} successfully`
    case 'CRAWL_URL_FAILED':
      return `Failed to crawl ${raw.url ?? 'URL'}`
    case 'AI_CALL_START':
      return 'Calling AI model...'
    case 'AI_CALL_DONE':
      return 'AI processing complete'
    case 'ITERATION_START':
      return `Starting iteration ${raw.iterationsDone}...`
    case 'ITERATION_COMPLETE':
      return `Completed iteration ${raw.iterationsDone}`
    case 'SIGNAL_COUNT_UPDATE':
      return `Found ${raw.signalCount ?? 0} signals`
    case 'SOURCE_DISCOVERED':
      return 'Discovered new source'
    case 'EVIDENCE_EXTRACTED':
      return 'Extracted evidence'
    case 'SNAPSHOT':
      return String(raw.message ?? 'Resuming...')
    case 'DONE':
      return 'Research completed successfully'
    case 'FATAL':
      return 'Research failed'
    default:
      return String(raw.message ?? 'Processing...')
  }
}
