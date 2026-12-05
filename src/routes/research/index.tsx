import { createFileRoute, redirect } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { startResearchFn, estimateResearchFn, cancelResearchFn, getResearchJobFn, getResearchReportFn, getResearchSourcesFn, getResearchEvidenceFn, getUserResearchJobsFn } from '#/server/functions/research.tsx'
import { FINANCIAL_LIMITATION } from '#/schema/research'
import { useProgressTracker } from '#/hooks/useProgressTracker'
import { ProgressTracker } from '#/components/ProgressTracker'

export const Route = createFileRoute('/research/')({
  beforeLoad({ context }) {
    if (!context.session) {
      throw redirect({ to: "/authenticate", search: { type: "signup" } })
    }
  },
  component: ResearchPage,
})

type ResearchStage = 'idle' | 'planning' | 'completed' | 'error' | 'cancelled'
type ResearchJob = Awaited<ReturnType<typeof getResearchJobFn>>
type HistoryJob = Awaited<ReturnType<typeof getUserResearchJobsFn>>[number]
const ACTIVE_RESEARCH_KEY = 'relay-active-research'
const isActiveJob = (status: string) => !['COMPLETED', 'FAILED', 'CANCELLED'].includes(status)

const ATTRIBUTION_LABEL: Record<string, string> = {
  FIRST_HAND_REPORT: 'first-hand report',
  THIRD_PARTY_ESTIMATE: 'third-party estimate',
  MIXED: 'mixed origins',
}

// Provenance is stored per document; a source is shown with the query that produced
// its first usable page, which is what the collection budget actually spent.
function provenanceOf(documents: any[] | undefined, sourceId: string) {
  for (const doc of documents ?? []) if (doc.sourceId === sourceId && doc.metadata?.provenance) return doc.metadata.provenance
  return null
}

function flagRow(row: any) {
  if (row.wasCited) return 'cited'
  if (row.wasEvidenceBearing) return 'evidence, not cited'
  if (row.wasCollected) return 'collected, no evidence'
  if (row.wasSearched) return 'searched, nothing usable'
  return null
}

export function ResearchPage() {
  const [stage, setStage] = useState<ResearchStage>('idle')
  const [jobId, setJobId] = useState<string | null>(null)
  const [job, setJob] = useState<ResearchJob | null>(null)
  const [report, setReport] = useState<any>(null)
  const [sources, setSources] = useState<any[]>([])
  const [evidence, setEvidence] = useState<any[]>([])
  const [error, setError] = useState<string | null>(null)
  const [resultError, setResultError] = useState<string | null>(null)
  const [history, setHistory] = useState<HistoryJob[]>([])
  const [activeTab, setActiveTab] = useState<'report' | 'sources' | 'evidence' | 'history' | 'progress'>('history')
  const [question, setQuestion] = useState('')
  const [depth, setDepth] = useState<'QUICK' | 'STANDARD' | 'DEEP'>('STANDARD')
  const [isLoading, setIsLoading] = useState(false)
  const [citation, setCitation] = useState<string | null>(null)
  const selectedJobRef = useRef<string | null>(null)
  const canStart = stage !== 'planning'

  const clearPersistedResearch = () => {
    try { localStorage.removeItem(ACTIVE_RESEARCH_KEY) } catch { /* storage disabled */ }
  }
  const persistResearch = (id: string) => {
    try { localStorage.setItem(ACTIVE_RESEARCH_KEY, JSON.stringify({ jobId: id })) } catch { /* storage disabled */ }
  }

  const progress = useProgressTracker(jobId, {
    streamUrl: jobId ? `/api/research/stream/${jobId}` : undefined,
    onComplete: () => {
      setStage('completed')
      clearPersistedResearch()
      if (jobId) void loadResult(jobId)
      void loadHistory()
    },
    onError: (err) => { setError(err); setStage('error'); clearPersistedResearch(); void loadHistory() },
    onCancelled: () => { setStage('cancelled'); clearPersistedResearch(); void loadHistory() },
  })

  useEffect(() => { void loadHistory(); void loadPersistedResearch() }, [])
  useEffect(() => {
    if (activeTab === 'evidence' && citation) {
      document.getElementById(`evidence-${citation}`)?.scrollIntoView({ block: 'center' })
      setCitation(null)
    }
  }, [activeTab, citation])

  const loadHistory = async () => {
    try { setHistory(await getUserResearchJobsFn()) }
    catch { setError('Could not load research history. Use Refresh history to retry.') }
  }

  const loadResult = async (id: string) => {
    setResultError(null)
    try {
      const [jobData, reportData, sourcesData, evidenceData] = await Promise.all([
        getResearchJobFn({ data: { jobId: id } }),
        getResearchReportFn({ data: { jobId: id } }),
        getResearchSourcesFn({ data: { jobId: id } }),
        getResearchEvidenceFn({ data: { jobId: id } }),
      ])
      if (selectedJobRef.current !== id) return
      setJob(jobData); setReport(reportData); setSources(sourcesData); setEvidence(evidenceData)
      setActiveTab('report')
    } catch {
      if (selectedJobRef.current === id) setResultError('Could not load the saved report. Your job has not been restarted.')
    }
  }

  const selectJob = async (id: string) => {
    selectedJobRef.current = id
    setJobId(null); setJob(null); setStage('idle')
    setReport(null); setSources([]); setEvidence([]); setResultError(null); setError(null)
    const ownedJob = await getResearchJobFn({ data: { jobId: id } })
    if (selectedJobRef.current !== id) return
    setJob(ownedJob); setJobId(id); setQuestion(ownedJob.question); setDepth(ownedJob.depth)
    if (isActiveJob(ownedJob.status)) {
      setStage('planning'); setActiveTab('progress'); persistResearch(id)
    } else {
      clearPersistedResearch()
      setStage(ownedJob.status === 'COMPLETED' ? 'completed' : ownedJob.status === 'CANCELLED' ? 'cancelled' : 'error')
      if (ownedJob.status === 'COMPLETED') await loadResult(id)
      else if (ownedJob.status === 'FAILED') setError(ownedJob.errorMessage ?? 'Research failed')
    }
  }

  const loadPersistedResearch = async () => {
    try {
      const saved = localStorage.getItem(ACTIVE_RESEARCH_KEY)
      if (saved) await selectJob(JSON.parse(saved).jobId)
    } catch {
      clearPersistedResearch()
      setError('Could not restore research. Select an owned job from History to retry.')
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const questionText = question.trim()
    if (isLoading) return
    if (questionText.length < 10 || questionText.length > 5000) {
      setError('Enter a research question between 10 and 5000 characters.')
      return
    }
    setIsLoading(true); setError(null)
    try {
      const estimate = await estimateResearchFn({ data: { question: questionText, depth } })
      if (!confirm(`Start one research pass with up to ${estimate.maxSources} sources and ${estimate.maxPages} pages? Iterative follow-up is not implemented. Approximately ${estimate.approximateProviderCalls} provider calls before retries/fallbacks (not a call cap).\n\n${estimate.limitation}`)) return
      const result = await startResearchFn({ data: {
        question: questionText, depth, maxSources: estimate.maxSources, maxPages: estimate.maxPages,
        maxIterations: estimate.maxIterations, confirmedWork: true, idempotencyKey: crypto.randomUUID(),
      } })
      // Admission proves this ID belongs to this session; no speculative pointer.
      if (isActiveJob(result.status)) persistResearch(result.jobId)
      await selectJob(result.jobId)
      void loadHistory()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start research. Please try again.')
    } finally { setIsLoading(false) }
  }

  const handleHistoryClick = async (selectedJob: HistoryJob) => {
    try { await selectJob(selectedJob.id) }
    catch { setError('Could not load this research. Retry from History.') }
  }

  const handleCancel = async () => {
    if (!jobId || isLoading || !confirm('Are you sure you want to cancel this research?')) return
    setIsLoading(true)
    try {
      await cancelResearchFn({ data: { jobId } })
      setStage('cancelled')
      clearPersistedResearch()
      progress.reconnect()
      void loadHistory()
    } catch { setError('Cancellation was not confirmed. Refresh the job status or retry.'); progress.reconnect() }
    finally { setIsLoading(false) }
  }

  const renderReport = () => {
    if (!report) return <div className="p-4 text-center text-gray-500">No report available</div>

    return (
      <div className="p-6 space-y-6 max-w-4xl">
        <h1 className="text-3xl font-bold">{report.title}</h1>
        <p className="text-sm text-amber-800">{FINANCIAL_LIMITATION}</p>
        
        <section>
          <h2 className="text-xl font-semibold mb-2">Executive Summary</h2>
          <p className="whitespace-pre-wrap">{report.executiveSummary}</p>
        </section>

        <section>
          <h2 className="text-xl font-semibold mb-2">Key Findings</h2>
          <div className="space-y-4">
            {report.keyFindings?.map((finding: any, i: number) => (
              <div key={i} className="border-l-4 border-blue-500 pl-4 py-2">
                <p className="font-medium">{finding.claim}</p>
                <p className="text-sm text-gray-600 mt-1">{finding.explanation}</p>
                <div className="flex gap-2 mt-2 flex-wrap items-center">
                  <span className={`px-2 py-1 text-xs rounded ${
                    finding.confidence === 'high' ? 'bg-green-100 text-green-800' :
                    finding.confidence === 'medium' ? 'bg-yellow-100 text-yellow-800' :
                    'bg-red-100 text-red-800'
                  }`}>
                    {finding.confidence} confidence
                  </span>
                  {finding.attribution && (
                    <span className="px-2 py-1 text-xs rounded bg-purple-100 text-purple-800" title="Derived from the cited evidence, not from the model's own wording">
                      {ATTRIBUTION_LABEL[finding.attribution]}
                    </span>
                  )}
                  {finding.corroboration && (
                    <span className="px-2 py-1 text-xs rounded bg-gray-100 text-gray-700">
                      {finding.corroboration.documents} document{finding.corroboration.documents === 1 ? '' : 's'} · {finding.corroboration.domains} domain{finding.corroboration.domains === 1 ? '' : 's'}
                    </span>
                  )}
                  {finding.scopeWarning === 'SINGLE_ORIGIN' && (
                    <span className="px-2 py-1 text-xs rounded bg-amber-100 text-amber-800">one source; not a pattern</span>
                  )}
                  {finding.evidenceIds?.map((eid: string, j: number) => (
                    <a key={j} href={`#evidence-${eid}`} onClick={(event) => { event.preventDefault(); setActiveTab('evidence'); setCitation(eid) }} className="text-xs text-blue-600 hover:underline">
                      [{j + 1}]
                    </a>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>

        <section>
          <h2 className="text-xl font-semibold mb-2">Detailed Analysis</h2>
          <div className="space-y-6">
            {report.detailedAnalysis?.map((section: any, i: number) => (
              <div key={i}>
                <h3 className="text-lg font-medium mb-2">{section.heading}</h3>
                <p className="whitespace-pre-wrap">{section.content}</p>
                {section.subSections?.map((sub: any, j: number) => (
                  <div key={j} className="ml-4 mt-4">
                    <h4 className="font-medium">{sub.heading}</h4>
                    <p className="whitespace-pre-wrap">{sub.content}</p>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </section>

        {report.disagreements?.length > 0 && (
          <section>
            <h2 className="text-xl font-semibold mb-2">Conflicting Evidence</h2>
            <div className="space-y-4">
              {report.disagreements.map((d: any, i: number) => (
                <div key={i} className="border border-orange-300 rounded-lg p-4 bg-orange-50">
                  <h4 className="font-medium text-orange-800">{d.topic}</h4>
                  {d.positions?.map((pos: any, j: number) => (
                    <div key={j} className="mt-2">
                      <p className="font-medium">Position {j + 1}: {pos.claim}</p>
                      <p className="text-sm text-gray-600">Sources: {pos.sourceCount} | Confidence: {pos.confidence}</p>
                    </div>
                  ))}
                  {d.resolution && <p className="mt-2 text-sm text-orange-700">Resolution: {d.resolution}</p>}
                </div>
              ))}
            </div>
          </section>
        )}

        {report.limitations?.length > 0 && (
          <section>
            <h2 className="text-xl font-semibold mb-2">Limitations</h2>
            <ul className="list-disc list-inside space-y-1">
              {report.limitations.map((l: string, i: number) => (
                <li key={i}>{l}</li>
              ))}
            </ul>
          </section>
        )}

        <section>
          <h2 className="text-xl font-semibold mb-2">Conclusion</h2>
          <p className="whitespace-pre-wrap">{report.conclusion}</p>
        </section>

        <section>
          <h2 className="text-xl font-semibold mb-2">Sources ({report.sources?.length || 0})</h2>
          {report.sources?.some((src: any) => src.wasSearched !== undefined) && (
            <p className="text-sm text-gray-600 mb-2">
              {report.sources.filter((src: any) => src.wasCollected).length} of {report.sources.length} returned a usable page ·{' '}
              {report.sources.filter((src: any) => src.wasEvidenceBearing).length} produced evidence ·{' '}
              {report.sources.filter((src: any) => src.wasCited).length} are cited above. Searched without collecting is not coverage.
            </p>
          )}
          <div className="space-y-2">
            {report.sources?.map((src: any, i: number) => (
              <div key={i} className="border rounded p-3">
                <a href={src.url} target="_blank" rel="noopener noreferrer" className="font-medium hover:underline">
                  {src.name} ({src.domain})
                </a>
                <div className="text-sm text-gray-600 mt-1">
                  Category: {src.category} | Documents: {src.documentCount} | Evidence: {src.evidenceCount}
                  {flagRow(src) && <span className="ml-1 px-2 py-0.5 text-xs rounded bg-gray-100 text-gray-700">{flagRow(src)}</span>}
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    )
  }

  const renderSources = () => {
    if (!job?.sources.length && !sources.length) {
      return <div className="p-4 text-center text-gray-500">No sources yet</div>
    }

    const displaySources = sources.length ? sources : job?.sources ?? []
    return (
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr className="text-left border-b">
              <th className="p-2">Source</th>
              <th className="p-2">Domain</th>
              <th className="p-2">Category</th>
              <th className="p-2">Found via</th>
              <th className="p-2">Priority</th>
              <th className="p-2">Status</th>
            </tr>
          </thead>
          <tbody>
            {displaySources.map((src: any, i: number) => {
              const prov = provenanceOf(job?.documents, src.id)
              return (
              <tr key={i} className="border-b">
                <td className="p-2">
                  <a href={src.url} target="_blank" rel="noopener noreferrer" className="hover:underline">
                    {src.name}
                  </a>
                </td>
                <td className="p-2">{src.domain}</td>
                <td className="p-2">{src.category}</td>
                <td className="p-2 text-xs text-gray-600">
                  {prov ? (
                    <span title={prov.sourceSelection === 'category-fallback' ? 'The plan named a category the registry does not file this source under, so it was matched category-agnostically.' : undefined}>
                      “{prov.query}” · {prov.contentKind}
                      {prov.sourceSelection === 'category-fallback' && ' · category fallback'}
                    </span>
                  ) : 'no stored query provenance'}
                </td>
                <td className="p-2">{src.priority}</td>
                <td className="p-2">{src.crawlStatus || 'pending'}</td>
              </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    )
  }

  const renderEvidence = () => {
    if (!evidence.length) {
      return <div className="p-4 text-center text-gray-500">No evidence extracted yet</div>
    }

    return (
      <div className="space-y-4 max-h-[600px] overflow-y-auto">
        {evidence.map((ev: any, i: number) => (
          <div key={ev.id || i} id={`evidence-${ev.id}`} className="border rounded p-4">
            <div className="flex gap-2 mb-2">
              <span className={`px-2 py-1 text-xs rounded ${
                ev.evidenceType === 'DIRECT_QUOTE' ? 'bg-blue-100 text-blue-800' :
                ev.evidenceType === 'STATISTICAL' ? 'bg-green-100 text-green-800' :
                'bg-gray-100 text-gray-800'
              }`}>
                {ev.evidenceType}
              </span>
              <span className="px-2 py-1 text-xs rounded bg-gray-100">
                Relevance: {(ev.relevance * 100).toFixed(0)}%
              </span>
              <span className="px-2 py-1 text-xs rounded bg-gray-100">
                Confidence: {(ev.confidence * 100).toFixed(0)}%
              </span>
            </div>
            <p className="font-medium mb-1">{ev.claim}</p>
            <blockquote className="text-sm text-gray-600 mb-2 whitespace-pre-wrap">{ev.supportingText}</blockquote>
            <div className="text-xs text-gray-500">
              Source: {ev.document?.title || ev.document?.domain || 'Unknown'} ({ev.document?.url})
            </div>
          </div>
        ))}
      </div>
    )
  }

  const renderHistory = () => {
    if (!history.length) {
      return <div className="p-4 text-center text-gray-500">No previous research jobs</div>
    }

    return (
      <div className="space-y-2">
        {history.map((j: any) => (
          <button type="button" key={j.id} className="w-full text-left border rounded p-4 hover:bg-gray-50 cursor-pointer" onClick={() => handleHistoryClick(j)}>
            <span className="block font-medium">{j.question.slice(0, 100)}...</span>
            <span className="flex gap-4 text-sm text-gray-600 mt-1">
              <span>Status: {j.status}</span>
              <span>Stage: {j.currentStage || 'N/A'}</span>
              <span>Iterations: {j.iterationsDone}</span>
              <span>{new Date(j.createdAt).toLocaleDateString()}</span>
            </span>
          </button>
        ))}
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <header className="bg-white border-b">
        <div className="max-w-6xl mx-auto px-4 py-4">
          <h1 className="text-2xl font-bold">Relay Research</h1>
          <p className="text-gray-600">AI-powered research analyst with source-grounded citations</p>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 py-8">
        <section className="mb-8">
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="research-question" className="block text-sm font-medium mb-2">Research Question</label>
              <textarea
                id="research-question"
                value={question}
                onChange={event => setQuestion(event.target.value)}
                minLength={10}
                maxLength={5000}
                required
                placeholder="What are the current best approaches for building retrieval-augmented generation systems?"
                rows={3}
                className="w-full p-3 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                disabled={isLoading || !canStart}
              />
            </div>

            <div className="flex gap-4">
              <select
                aria-label="Research depth"
                value={depth}
                onChange={event => setDepth(event.target.value as typeof depth)}
                className="px-4 py-2 border rounded-lg"
                disabled={isLoading || !canStart}
              >
                <option value="QUICK">Quick (up to 10 sources, 20 pages)</option>
                <option value="STANDARD">Standard (up to 30 sources, 100 pages)</option>
                <option value="DEEP">Deep (up to 50 sources, 200 pages)</option>
              </select>

              {canStart ? (
                <button
                  type="submit"
                  disabled={isLoading}
                  className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isLoading ? 'Starting...' : 'Start Research'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleCancel}
                  disabled={isLoading}
                  className="px-6 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700"
                >
                  Cancel Research
                </button>
              )}
            </div>
            <p className="text-sm text-amber-800">Only one research pass is implemented; iterative follow-up is unavailable. {FINANCIAL_LIMITATION} You will review the work estimate before confirming.</p>
          </form>

          {error && (
            <div className="mt-4 p-4 bg-red-50 border border-red-200 rounded-lg text-red-800">
              {error}
            </div>
          )}
        </section>

        {resultError && <div role="alert" className="mb-4 p-4 border rounded">{resultError} <button className="underline" onClick={() => jobId && loadResult(jobId)}>Retry loading report</button></div>}
        {progress.connectionError && <div role="alert" className="mb-4 p-4 border rounded">{progress.connectionError} <button className="underline" onClick={progress.reconnect}>Reconnect</button></div>}
        <button type="button" className="mb-4 underline" onClick={loadHistory}>Refresh history</button>

        {(
          <section>
            <div className="border-b mb-4">
              <nav className="flex gap-4" role="tablist">
                {[
                  { key: 'progress', label: 'Progress', show: jobId !== null },
                  { key: 'report', label: 'Report', show: true },
                  { key: 'sources', label: 'Sources', show: true },
                  { key: 'evidence', label: 'Evidence', show: true },
                  { key: 'history', label: 'History', show: true },
                ].filter(tab => tab.show).map(tab => (
                  <button
                    key={tab.key}
                    role="tab"
                    aria-selected={activeTab === tab.key}
                    onClick={() => setActiveTab(tab.key as any)}
                    className={`py-2 px-4 border-b-2 font-medium ${
                      activeTab === tab.key 
                        ? 'border-blue-600 text-blue-600' 
                        : 'border-transparent text-gray-500 hover:text-gray-700'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </nav>
            </div>

            <div className="bg-white rounded-lg shadow p-6">
              {activeTab === 'progress' && jobId && (
                <ProgressTracker
                  operations={progress.operations}
                  phases={progress.phases}
                  currentPhase={progress.currentPhase}
                  signalCount={progress.signalCount}
                  iteration={progress.iteration}
                  isComplete={progress.isComplete}
                  hasError={progress.hasError}
                  isCancelled={progress.isCancelled}
                  isQueued={(progress.status ?? job?.status) === 'QUEUED'}
                  pipeline="research"
                  startedAt={progress.startedAt}
                  connected={progress.connected}
                  lastEventAt={progress.lastEventAt}
                  onClear={progress.clearProgress}
                />
              )}
              {activeTab === 'report' && renderReport()}
              {activeTab === 'sources' && renderSources()}
              {activeTab === 'evidence' && renderEvidence()}
              {activeTab === 'history' && renderHistory()}
            </div>
          </section>
        )}
      </main>
    </div>
  )
}
