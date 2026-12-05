// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useProgressTracker } from './useProgressTracker'
import { useAnalysis } from './useAnalysis'

const analysis = vi.hoisted(() => ({ latest: vi.fn(), start: vi.fn() }))
vi.mock('#/server/functions/analyze', () => ({ getLatestJobFn: analysis.latest, startAnalyzeFn: analysis.start }))

class FakeEventSource {
  static instances: FakeEventSource[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  close = vi.fn()
  constructor(public url: string) { FakeEventSource.instances.push(this) }
  message(event: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify(event) }) }
}
const latest = () => FakeEventSource.instances.at(-1)!

beforeEach(() => {
  vi.useFakeTimers()
  FakeEventSource.instances = []
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal('localStorage', window.sessionStorage)
  analysis.latest.mockResolvedValue(undefined)
  analysis.start.mockResolvedValue({ jobId: 'analysis-job' })
  sessionStorage.clear()
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('legacy analysis progress cleanup', () => {
  it('clears delayed reconnects on unmount', async () => {
    const { result, unmount } = renderHook(() => useAnalysis())
    await act(async () => result.current.run({ topic: 'Verify the lifecycle' }))
    act(() => latest().onerror?.())
    expect(vi.getTimerCount()).toBe(1)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
    act(() => vi.runAllTimers())
    expect(FakeEventSource.instances).toHaveLength(1)
  })

  it('bounds reconnects across new EventSource instances', async () => {
    const { result } = renderHook(() => useAnalysis())
    await act(async () => result.current.run({ topic: 'Verify the lifecycle' }))
    for (let index = 0; index < 4; index++) {
      act(() => latest().onerror?.())
      act(() => vi.runAllTimers())
    }
    expect(FakeEventSource.instances).toHaveLength(4)
    expect(result.current.error).toContain('not a job failure')
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['COMPLETED', 'FAILED', 'CANCELLED'])('stops on legacy %s snapshots', async status => {
    const { result } = renderHook(() => useAnalysis())
    await act(async () => result.current.run({ topic: 'Verify the lifecycle' }))
    act(() => latest().message({ type: 'SNAPSHOT', status }))
    expect(result.current.isRunning).toBe(false)
    expect(localStorage.getItem('analysisJobId')).toBeNull()
    act(() => { latest().onerror?.(); vi.runAllTimers() })
    expect(FakeEventSource.instances).toHaveLength(1)
  })
})

describe('progress recovery', () => {
  it.each(['COMPLETED', 'FAILED', 'CANCELLED'])('stops and invokes the right callback for a persisted %s snapshot', status => {
    const options = { onComplete: vi.fn(), onError: vi.fn(), onCancelled: vi.fn() }
    const { result } = renderHook(() => useProgressTracker('job', options))
    const source = latest()
    act(() => source.message({ type: 'SNAPSHOT', status, error: 'Persisted failure' }))
    expect(source.close).toHaveBeenCalled()
    expect(result.current.connected).toBe(false)
    expect(result.current.isComplete).toBe(status === 'COMPLETED')
    expect(result.current.hasError).toBe(status === 'FAILED')
    expect(result.current.isCancelled).toBe(status === 'CANCELLED')
    expect(options.onComplete).toHaveBeenCalledTimes(status === 'COMPLETED' ? 1 : 0)
    expect(options.onError).toHaveBeenCalledTimes(status === 'FAILED' ? 1 : 0)
    expect(options.onCancelled).toHaveBeenCalledTimes(status === 'CANCELLED' ? 1 : 0)
    act(() => { source.onerror?.(); source.message({ type: 'DONE' }); vi.runAllTimers() })
    expect(FakeEventSource.instances).toHaveLength(1)
    expect(options.onComplete).toHaveBeenCalledTimes(status === 'COMPLETED' ? 1 : 0)
  })

  it('does not trust a cached terminal flag and recovers a report callback from SNAPSHOT', () => {
    sessionStorage.setItem('relay-progress-job', JSON.stringify({ isComplete: true, operations: [], phases: [] }))
    const onComplete = vi.fn()
    const { result } = renderHook(() => useProgressTracker('job', { onComplete }))
    expect(FakeEventSource.instances).toHaveLength(1)
    expect(result.current.isComplete).toBe(false)
    act(() => latest().message({ type: 'SNAPSHOT', status: 'COMPLETED' }))
    expect(onComplete).toHaveBeenCalledTimes(1)
  })

  it('cleans reconnect timers on unmount and job change', () => {
    const { rerender, unmount } = renderHook(({ jobId }) => useProgressTracker(jobId), { initialProps: { jobId: 'one' } })
    act(() => latest().onerror?.())
    expect(vi.getTimerCount()).toBe(1)
    rerender({ jobId: 'two' })
    expect(vi.getTimerCount()).toBe(0)
    expect(latest().url).toContain('/two')
    act(() => latest().onerror?.())
    unmount()
    expect(vi.getTimerCount()).toBe(0)
    act(() => vi.runAllTimers())
    expect(FakeEventSource.instances).toHaveLength(2)
  })

  it('bounds reconnects even when each short connection yields a snapshot; manual retry remains available', () => {
    const { result } = renderHook(() => useProgressTracker('job'))
    for (let index = 0; index < 9; index++) {
      act(() => { latest().message({ type: 'SNAPSHOT', status: 'PLANNING' }); latest().onerror?.() })
      act(() => vi.runAllTimers())
    }
    expect(FakeEventSource.instances).toHaveLength(9)
    expect(result.current.connectionError).toContain('Retry')
    expect(result.current.hasError).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    act(() => result.current.reconnect())
    expect(FakeEventSource.instances).toHaveLength(10)
  })

  it('does not count snapshots as work or keep a stale phase for queued jobs', () => {
    const { result } = renderHook(() => useProgressTracker('job'))
    act(() => latest().message({ type: 'PHASE_START', phase: 'RESEARCH_PLANNING' }))
    act(() => {
      for (let index = 0; index < 3; index++) latest().message({ type: 'SNAPSHOT', status: 'QUEUED', phaseState: {} })
    })
    expect(result.current.operations).toHaveLength(1)
    expect(result.current.currentPhase).toBeNull()
    expect(result.current.phases).toEqual([])
    expect(result.current.status).toBe('QUEUED')
  })

  it('restores phase checkpoints and keeps operation history bounded', () => {
    const { result } = renderHook(() => useProgressTracker('job', { maxOperations: 2 }))
    act(() => latest().message({ type: 'SNAPSHOT', status: 'CRAWLING', phaseState: { RESEARCH_PLANNING: { status: 'COMPLETED', summary: 'Plan saved' } } }))
    expect(result.current.phases).toContainEqual(['RESEARCH_PLANNING', expect.objectContaining({ status: 'completed' })])
    act(() => { latest().message({ type: 'PHASE_START', phase: 'RESEARCH_CRAWLING' }); latest().message({ type: 'CRAWL_URL_START', url: 'https://example.com' }) })
    expect(result.current.operations).toHaveLength(2)
  })
})
