export interface SnapshotJob {
    id: string
    userId: string
    status: string
    currentStage: string | null
    failureCode?: string | null
    errorMessage?: string | null
    question: string
    maxSources: number
    maxPages: number
    iterationsDone: number
}

export interface SnapshotSource {
    id: string
    name: string
    domain: string
    crawlStatus: string
    pagesCrawled: number
    crawlError?: string | null
}

export interface SnapshotDocument {
    id: string
    url: string
    domain: string
    status: string
    wordCount: number
    content: string
    sourceId?: string | null
    author?: string | null
    errorMessage?: string | null
}

export interface SnapshotEvidence {
    id: string
    documentId: string
    claim: string
    supportingText: string
    startOffset?: number | null
    endOffset?: number | null
    relevance: number
    confidence: number
}

export interface SnapshotFinding {
    id: string
    claim: string
    evidenceIds: string[]
}

export interface SnapshotReport {
    executiveSummary: string
    conclusion: string
    keyFindings: unknown
    detailedAnalysis: unknown
    disagreements: unknown
    limitations: string[]
    sources: unknown
}

export interface ResearchSnapshot {
    job: SnapshotJob
    sources: SnapshotSource[]
    documents: SnapshotDocument[]
    evidence: SnapshotEvidence[]
    findings: SnapshotFinding[]
    report?: SnapshotReport | null
}

export interface CoverageStats {
    sourcesSelected: number
    sourcesAttempted: number
    sourcesWithDocuments: number
    sourcesWithEvidence: number
    sourcesCited: number
    documentsByStatus: Record<string, number>
    evidenceCount: number
    evidenceBearingDocuments: number
    distinctDomains: number
    distinctAuthors: number
    unknownAuthors: number
}

export interface IntegrityResult {
    issues: string[]
    coverage: CoverageStats
}

function evidenceReferenceLists(report: SnapshotReport): string[][] {
    const lists: string[][] = []
    const push = (value: unknown) => {
        if (!Array.isArray(value)) return
        for (const entry of value) {
            if (entry && typeof entry === "object" && Array.isArray((entry as { evidenceIds?: unknown }).evidenceIds)) {
                lists.push((entry as { evidenceIds: unknown[] }).evidenceIds.filter((id): id is string => typeof id === "string"))
            }
            if (entry && typeof entry === "object" && Array.isArray((entry as { subSections?: unknown }).subSections)) {
                push((entry as { subSections: unknown }).subSections)
            }
            if (entry && typeof entry === "object" && Array.isArray((entry as { positions?: unknown }).positions)) {
                push((entry as { positions: unknown }).positions)
            }
        }
    }
    push(report.keyFindings)
    push(report.detailedAnalysis)
    push(report.disagreements)
    return lists
}

function citedEvidenceIds(report: SnapshotReport): Set<string> {
    return new Set(evidenceReferenceLists(report).flat())
}

export function verifyResearchSnapshot(snapshot: ResearchSnapshot, expectedUserId: string): IntegrityResult {
    const issues: string[] = []
    const { job, sources, documents, evidence, findings, report } = snapshot

    if (job.userId !== expectedUserId) issues.push(`Job owner ${job.userId} is not the expected synthetic identity ${expectedUserId}`)

    const documentsById = new Map(documents.map(doc => [doc.id, doc]))
    const evidenceIds = new Set(evidence.map(ev => ev.id))
    if (evidenceIds.size !== evidence.length) issues.push("Duplicate evidence identifiers exist for this job")

    for (const ev of evidence) {
        const doc = documentsById.get(ev.documentId)
        if (!doc) {
            issues.push(`Evidence ${ev.id} references document ${ev.documentId} outside this job`)
            continue
        }
        if (doc.status !== "COMPLETED") issues.push(`Evidence ${ev.id} is attached to a ${doc.status} document`)
        if (!ev.supportingText.trim()) issues.push(`Evidence ${ev.id} has empty supporting text`)
        const start = ev.startOffset
        const end = ev.endOffset
        if (typeof start !== "number" || typeof end !== "number") {
            issues.push(`Evidence ${ev.id} is missing persisted offsets`)
        } else if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > doc.content.length) {
            issues.push(`Evidence ${ev.id} has offsets outside the document (${start}..${end} of ${doc.content.length})`)
        } else if (doc.content.slice(start, end) !== ev.supportingText) {
            issues.push(`Evidence ${ev.id} supporting text is not the exact substring at its persisted offsets`)
        }
        for (const score of [ev.relevance, ev.confidence]) {
            if (!Number.isFinite(score) || score < 0 || score > 1) issues.push(`Evidence ${ev.id} has an out-of-range score ${score}`)
        }
    }

    const orphanlessEvidence = evidence.filter(ev => evidenceIds.has(ev.id) && documentsById.has(ev.documentId))
    for (const finding of findings) {
        if (!finding.evidenceIds.length) issues.push(`Finding ${finding.id} cites no evidence`)
        for (const id of finding.evidenceIds) if (!evidenceIds.has(id)) issues.push(`Finding ${finding.id} cites unknown evidence ${id}`)
    }

    const sourceIds = new Set(sources.map(source => source.id))
    for (const doc of documents) {
        if (doc.sourceId && !sourceIds.has(doc.sourceId)) issues.push(`Document ${doc.id} references a source outside this job`)
    }

    const byStatus: Record<string, number> = {}
    for (const doc of documents) byStatus[doc.status] = (byStatus[doc.status] ?? 0) + 1

    const evidenceByDocument = new Map<string, number>()
    for (const ev of orphanlessEvidence) evidenceByDocument.set(ev.documentId, (evidenceByDocument.get(ev.documentId) ?? 0) + 1)
    const sourceOf = (documentId: string) => documentsById.get(documentId)?.sourceId
    const evidenceBearingSourceIds = new Set(orphanlessEvidence.map(ev => sourceOf(ev.documentId)).filter((id): id is string => Boolean(id)))
    const cited = new Set<string>()
    if (report) for (const id of citedEvidenceIds(report)) cited.add(id)
    const citedSourceIds = new Set(orphanlessEvidence.filter(ev => cited.has(ev.id)).map(ev => sourceOf(ev.documentId)).filter((id): id is string => Boolean(id)))

    const coverage: CoverageStats = {
        sourcesSelected: sources.length,
        sourcesAttempted: sources.filter(source => source.crawlStatus !== "PENDING").length,
        sourcesWithDocuments: new Set(documents.map(doc => doc.sourceId).filter((id): id is string => Boolean(id))).size,
        sourcesWithEvidence: evidenceBearingSourceIds.size,
        sourcesCited: citedSourceIds.size,
        documentsByStatus: byStatus,
        evidenceCount: evidence.length,
        evidenceBearingDocuments: evidenceByDocument.size,
        distinctDomains: new Set(orphanlessEvidence.map(ev => documentsById.get(ev.documentId)!.domain)).size,
        distinctAuthors: new Set(documents.filter(doc => evidenceByDocument.has(doc.id) && doc.author).map(doc => doc.author as string)).size,
        unknownAuthors: documents.filter(doc => evidenceByDocument.has(doc.id) && !doc.author).length,
    }

    if (job.status === "COMPLETED") {
        if (!report) issues.push("Job is COMPLETED without a persisted report")
        if (!evidence.length) issues.push("Job is COMPLETED without grounded evidence")
        if (!findings.length) issues.push("Job is COMPLETED without persisted findings")
        if (report) {
            for (const list of evidenceReferenceLists(report)) {
                if (!list.length) issues.push("A report claim carries no evidence references")
                for (const id of list) if (!evidenceIds.has(id)) issues.push(`Report cites unknown evidence ${id}`)
            }
            const reportFindingClaims = Array.isArray(report.keyFindings) ? report.keyFindings.length : 0
            if (reportFindingClaims !== findings.length) issues.push(`Report holds ${reportFindingClaims} findings but ${findings.length} finding rows are persisted`)
            if (!cited.size) issues.push("Report cites no evidence")
            const uncitedEvidence = orphanlessEvidence.filter(ev => !cited.has(ev.id))
            if (uncitedEvidence.length === orphanlessEvidence.length && orphanlessEvidence.length) issues.push("Persisted evidence is never cited by the report")
        }
    }

    if (job.status === "FAILED" && !job.failureCode) issues.push("Job FAILED without a persisted failureCode")
    if (job.status === "FAILED" && job.failureCode === "NO_EVIDENCE" && evidence.length) issues.push("Job reports NO_EVIDENCE while evidence rows exist")

    return { issues, coverage }
}

export function summarizeAttempt(snapshot: ResearchSnapshot): Record<string, unknown> {
    return {
        jobId: snapshot.job.id,
        status: snapshot.job.status,
        stage: snapshot.job.currentStage,
        failureCode: snapshot.job.failureCode ?? null,
        errorMessage: snapshot.job.errorMessage ?? null,
        question: snapshot.job.question,
        iterationsDone: snapshot.job.iterationsDone,
    }
}
