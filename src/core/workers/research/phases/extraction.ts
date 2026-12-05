import { serverEnv } from "#/env/server.ts"
import { prisma } from "#/db.ts"
import { createDocumentNormalizer, mapStoredDocument } from "#/core/research/orchestration/normalizer.ts"
import { createEvidenceExtractor } from "#/core/research/orchestration/evidence-extractor.ts"
import { ResearchPlanSchema } from "#/core/research/orchestration/planner.ts"
import type { RelevanceThresholds } from "#/core/research/orchestration/provenance.ts"
import { ResearchFailureError } from "#/core/research/failure.ts"
import { toJson, updateResearchPhase, withActiveResearchJob } from "../phase-tracker.ts"
import type { ResearchPhaseContext } from "../phase-tracker.ts"

export async function runResearchExtraction(context: ResearchPhaseContext): Promise<void> {
    const { jobId, userId } = context
    await context.assertActive()
    if (context.isDone("RESEARCH_EXTRACTION")) return
    await context.progress("RESEARCH_EXTRACTION", "Normalizing documents and extracting grounded evidence...")
    await updateResearchPhase(jobId, "RESEARCH_EXTRACTION", "RUNNING", undefined, userId)
    const job = await prisma.researchJob.findUniqueOrThrow({ where: { id: jobId } })
    const plan = ResearchPlanSchema.parse(job.plan)
    const thresholds: RelevanceThresholds = {
        short: { minWords: serverEnv.RESEARCH_MIN_WORDS_SHORT_FORM, minChars: serverEnv.RESEARCH_MIN_CHARS },
        long: { minWords: serverEnv.RESEARCH_MIN_WORDS_LONG_FORM, minChars: serverEnv.RESEARCH_MIN_CHARS },
    }
    const normalizer = createDocumentNormalizer({ minWordCount: thresholds.long.minWords, thresholds })
    const extractor = createEvidenceExtractor()
    const completed = await prisma.researchDocument.count({ where: { jobId, status: "COMPLETED" } })
    // The extraction budget is its own ceiling: it bounds model calls, not pages collected.
    const budget = Math.max(0, Math.min(job.maxPages, serverEnv.RESEARCH_MAX_EXTRACTION_DOCS) - completed)
    const pending = await prisma.researchDocument.findMany({
        where: { jobId, status: "PENDING" },
        orderBy: [{ sourceId: "asc" }, { wordCount: "desc" }, { id: "asc" }],
        take: serverEnv.RESEARCH_MAX_PAGES,
    })
    // Longest-first across the whole job lets one verbose domain consume the model budget
    // before another selected source is read at all, so interleave by source instead.
    const queues = new Map<string, typeof pending>()
    for (const row of pending) {
        const key = row.sourceId ?? ""
        const queue = queues.get(key)
        if (queue) queue.push(row)
        else queues.set(key, [row])
    }
    const buckets = [...queues.values()]
    const candidates: typeof pending = []
    let progressed = true
    while (progressed) {
        progressed = false
        for (const queue of buckets) {
            const next = queue.shift()
            if (next) {
                candidates.push(next)
                progressed = true
            }
        }
    }
    const rejected: { documentId: string; kind: string; reason: string; detail: string }[] = []
    let processed = 0
    for (const stored of candidates) {
        if (processed >= budget) break
        await context.assertActive()
        const doc = mapStoredDocument(stored)
        const normalized = normalizer.normalize({
            ...doc, success: true, text: doc.content, headings: [], publishedAt: doc.publishedAt?.toISOString(),
        }, doc.sourceId)
        normalized.id = doc.id
        const validity = normalizer.explainValidity(normalized)
        if (!validity.valid) {
            const detail = `${normalized.wordCount} words/${normalized.content.trim().length} chars against ${validity.threshold.minWords} words/${validity.threshold.minChars} chars`
            rejected.push({ documentId: doc.id, kind: validity.kind, reason: validity.reason ?? "below-kind-floor", detail })
            await withActiveResearchJob(jobId, userId, tx => tx.researchDocument.update({
                where: { id: doc.id },
                data: {
                    status: "FAILED",
                    errorMessage: validity.reason === "empty"
                        ? "Unusable document: no text content"
                        : `Unusable ${validity.kind} document: ${detail}`,
                },
            }))
            continue
        }
        // Provider/schema/grounding failures leave PENDING and preserve prior evidence.
        // No document becomes COMPLETED until its evidence transaction succeeds.
        const extraction = await extractor.extractEvidence(normalized, plan, {}, context.assertActive)
        const evidence = extraction.evidence
        for (const item of extraction.rejected) {
            rejected.push({ documentId: doc.id, kind: validity.kind, reason: `evidence-${item.reasonCode.toLowerCase()}`, detail: `item ${item.index}: ${item.detail}` })
        }
        if (extraction.truncated) rejected.push({ documentId: doc.id, kind: validity.kind, reason: "evidence-truncated", detail: `${extraction.itemCount} items returned, ${evidence.length} kept within the per-document limit` })
        await withActiveResearchJob(jobId, userId, async tx => {
            const current = await tx.researchDocument.findFirst({ where: { id: doc.id, jobId }, select: { status: true } })
            if (!current || current.status === "COMPLETED") return
            await tx.evidence.deleteMany({ where: { jobId, documentId: doc.id } })
            if (evidence.length) await tx.evidence.createMany({ data: evidence.map(({ citations: _citations, ...ev }) => ({ ...ev, jobId })) })
            await tx.researchDocument.update({ where: { id: doc.id }, data: {
                content: normalized.content, markdown: normalized.markdown, headings: normalized.headings,
                wordCount: normalized.wordCount, metadata: toJson(normalized.metadata), status: "COMPLETED", errorMessage: null,
            } })
        })
        processed++
    }
    const evidenceCount = await prisma.evidence.count({ where: { jobId } })
    const diagnostics = { budget, candidates: pending.length, processed, rejected }
    if (!evidenceCount) {
        const reasons = [...new Set(rejected.map(row => `${row.reason}:${row.kind}`))]
        if (!budget) throw new ResearchFailureError("BUDGET_EXHAUSTED", `Extraction document budget of ${Math.min(job.maxPages, serverEnv.RESEARCH_MAX_EXTRACTION_DOCS)} is already spent with no persisted evidence`, diagnostics)
        throw new ResearchFailureError("NO_EVIDENCE", `No grounded evidence extracted within the document budget${reasons.length ? ` (rejected: ${reasons.join(", ")})` : ` after ${processed}/${candidates.length} documents`}`, diagnostics)
    }
    await updateResearchPhase(jobId, "RESEARCH_EXTRACTION", "COMPLETED", {
        output: diagnostics,
        summary: `${evidenceCount} grounded evidence items from ${processed} documents (${rejected.length} rejected${pending.length - candidates.length ? `, ${pending.length - candidates.length} beyond the scan window` : ""})`,
    }, userId)
    await context.phaseDone("RESEARCH_EXTRACTION", `${evidenceCount} grounded evidence items`)
}
