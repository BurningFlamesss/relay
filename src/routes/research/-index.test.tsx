// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ResearchPage } from './index'

const mocks = vi.hoisted(() => {
  const callbacks: { onComplete?: () => void; onCancelled?: () => void } = {}
  return {
    start: vi.fn(), estimate: vi.fn(), cancel: vi.fn(), job: vi.fn(), report: vi.fn(), sources: vi.fn(), evidence: vi.fn(), history: vi.fn(),
    callbacks,
  }
})
vi.mock('#/server/functions/research.tsx', () => ({
  startResearchFn: mocks.start, estimateResearchFn: mocks.estimate, cancelResearchFn: mocks.cancel, getResearchJobFn: mocks.job,
  getResearchReportFn: mocks.report, getResearchSourcesFn: mocks.sources, getResearchEvidenceFn: mocks.evidence, getUserResearchJobsFn: mocks.history,
}))
vi.mock('#/components/ProgressTracker', () => ({ ProgressTracker: () => <div>Progress display</div> }))
vi.mock('#/hooks/useProgressTracker', () => ({ useProgressTracker: (_id: string, options: typeof mocks.callbacks) => {
  mocks.callbacks = options
  return { operations: [], phases: [], clearProgress: vi.fn(), reconnect: vi.fn() }
} }))

const ownedJob = { id: 'owned', question: 'How do we verify research?', depth: 'STANDARD', status: 'PLANNING', currentStage: 'RESEARCH_PLANNING', createdAt: new Date(), sources: [] }

beforeEach(() => {
  vi.resetAllMocks()
  // Node 24's experimental global localStorage shadows jsdom's implementation.
  vi.stubGlobal('localStorage', window.sessionStorage)
  localStorage.clear()
  vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
  Element.prototype.scrollIntoView = vi.fn()
  mocks.history.mockResolvedValue([])
  mocks.job.mockResolvedValue(ownedJob)
  mocks.start.mockResolvedValue({ jobId: 'owned', status: 'QUEUED' })
  mocks.estimate.mockResolvedValue({ maxSources: 10, maxPages: 20, maxIterations: 1, approximateProviderCalls: 53, limitation: 'Provider monetary cost and research credit settlement are not implemented.' })
  mocks.report.mockResolvedValue({ title: 'Saved report', keyFindings: [{ claim: 'Finding', evidenceIds: ['ev1'] }] })
  mocks.sources.mockResolvedValue([])
  mocks.evidence.mockResolvedValue([{ id: 'ev1', claim: 'Evidence claim', supportingText: 'Actual source text', relevance: 1, confidence: 1 }])
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('research page lifecycle', () => {
  it('shows history on an empty page and uses the controlled depth plus explicit confirmation', async () => {
    render(<ResearchPage />)
    expect(await screen.findByText('No previous research jobs')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Research Question'), { target: { value: ownedJob.question } })
    fireEvent.change(screen.getByLabelText('Research depth'), { target: { value: 'QUICK' } })
    fireEvent.click(screen.getByText('Start Research'))
    await waitFor(() => expect(mocks.start).toHaveBeenCalledTimes(1))
    expect(mocks.estimate).toHaveBeenCalledWith({ data: { question: ownedJob.question, depth: 'QUICK' } })
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('20 pages'))
    expect(mocks.start.mock.calls[0][0].data).toMatchObject({ depth: 'QUICK', confirmedWork: true, maxPages: 20, maxSources: 10, maxIterations: 1 })
    await waitFor(() => expect(JSON.parse(localStorage.getItem('relay-active-research')!)).toEqual({ jobId: 'owned' }))
  })

  it('renders one progress display and discloses the single-pass limit', async () => {
    localStorage.setItem('relay-active-research', JSON.stringify({ jobId: 'owned' }))
    render(<ResearchPage />)
    await screen.findByText('Cancel Research')
    expect(screen.getAllByText('Progress display')).toHaveLength(1)
    expect(screen.getByText(/Only one research pass is implemented/)).toBeTruthy()
  })

  it('rejects a short question without requesting an estimate', async () => {
    render(<ResearchPage />)
    const input = screen.getByLabelText('Research Question')
    fireEvent.change(input, { target: { value: 'abc' } })
    fireEvent.submit(input.closest('form')!)
    expect(await screen.findByText('Enter a research question between 10 and 5000 characters.')).toBeTruthy()
    expect(mocks.estimate).not.toHaveBeenCalled()
  })

  it('does not launch or persist a job when confirmation is declined', async () => {
    vi.mocked(confirm).mockReturnValue(false)
    render(<ResearchPage />)
    fireEvent.change(screen.getByLabelText('Research Question'), { target: { value: ownedJob.question } })
    fireEvent.click(screen.getByText('Start Research'))
    await waitFor(() => expect(confirm).toHaveBeenCalled())
    expect(mocks.start).not.toHaveBeenCalled()
    expect(localStorage.getItem('relay-active-research')).toBeNull()
  })

  it('waits for the actual cancel mutation before clearing the active pointer', async () => {
    localStorage.setItem('relay-active-research', JSON.stringify({ jobId: 'owned' }))
    let finish!: () => void
    mocks.cancel.mockImplementation(() => new Promise<void>(resolve => { finish = resolve }))
    render(<ResearchPage />)
    fireEvent.click(await screen.findByText('Cancel Research'))
    expect(mocks.cancel).toHaveBeenCalledWith({ data: { jobId: 'owned' } })
    expect(localStorage.getItem('relay-active-research')).not.toBeNull()
    await act(async () => finish())
    expect(localStorage.getItem('relay-active-research')).toBeNull()
    expect(screen.getByText('Start Research')).toBeTruthy()
  })

  it('keeps an active pointer and surfaces a failed cancellation', async () => {
    localStorage.setItem('relay-active-research', JSON.stringify({ jobId: 'owned' }))
    mocks.cancel.mockRejectedValue(new Error('unavailable'))
    render(<ResearchPage />)
    fireEvent.click(await screen.findByText('Cancel Research'))
    expect(await screen.findByText('Cancellation was not confirmed. Refresh the job status or retry.')).toBeTruthy()
    expect(localStorage.getItem('relay-active-research')).not.toBeNull()
  })

  it('loads a report after missed DONE recovery, exposes failure with retry and mounts cited evidence', async () => {
    const supportingText = `${'Synthetic supporting quotation. '.repeat(15)}Concluding source sentence.`
    mocks.evidence.mockResolvedValue([{ id: 'ev1', claim: 'Evidence claim', supportingText, relevance: 1, confidence: 1 }])
    localStorage.setItem('relay-active-research', JSON.stringify({ jobId: 'owned' }))
    mocks.report.mockRejectedValueOnce(new Error('temporarily unavailable'))
    render(<ResearchPage />)
    await screen.findByText('Cancel Research')
    await act(async () => mocks.callbacks.onComplete?.())
    fireEvent.click(await screen.findByText('Retry loading report'))
    expect(await screen.findByText('Saved report')).toBeTruthy()
    for (const fn of [mocks.job, mocks.report, mocks.sources, mocks.evidence]) {
      expect(fn).toHaveBeenCalledWith({ data: { jobId: 'owned' } })
    }
    fireEvent.click(screen.getByText('[1]'))
    expect(await screen.findByText('Evidence claim')).toBeTruthy()
    expect(screen.getByText(supportingText)).toBeTruthy()
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
    expect(localStorage.getItem('relay-active-research')).toBeNull()
  })

  it('never starts a stream or retains a stale pointer for an unowned job', async () => {
    localStorage.setItem('relay-active-research', JSON.stringify({ jobId: 'someone-else' }))
    mocks.job.mockRejectedValue(new Error('Not found'))
    render(<ResearchPage />)
    expect(await screen.findByText('Could not restore research. Select an owned job from History to retry.')).toBeTruthy()
    expect(localStorage.getItem('relay-active-research')).toBeNull()
    expect(screen.queryByText('Progress display')).toBeNull()
  })
})
