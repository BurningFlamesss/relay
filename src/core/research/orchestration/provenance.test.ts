import { describe, expect, it, vi } from "vitest"
import {
    DEFAULT_THRESHOLDS,
    allocateSourceBudget,
    createFindingScoper,
    describeSynthesisSelection,
    detectContentKind,
    matchAnchors,
    overstatesCorroboration,
    queryAnchors,
    readCrawlLedger,
    remainingAllocation,
    selectSynthesisEvidence,
    SINGLE_ORIGIN_QUALIFIER,
    thresholdsFor,
} from "./provenance.ts"

vi.hoisted(() => Object.assign(process.env, {
    DATABASE_URL: "postgresql://fixture:fixture@127.0.0.1:5432/fixture", BETTER_AUTH_URL: "http://localhost:3000",
    BETTER_AUTH_SECRET: "fixture-secret-not-for-production-0000", REDIS_CONNECTION_STRING: "redis://127.0.0.1:6379/15",
}))

const sources = (count: number) => Array.from({ length: count }, (_, index) => ({
    id: `src-${index}`, domain: `s${index}.example`, query: "docker build disk usage", queryIntent: "factual",
}))

describe("source budget allocation", () => {
    it("gives each source a page before any source gets a second", () => {
        const { ledger } = allocateSourceBudget(sources(3), 6)
        expect(ledger.assignments.map(a => a.maxDocuments)).toEqual([2, 2, 2])
        expect(ledger.assignments.reduce((sum, a) => sum + a.maxDocuments, 0)).toBe(6)
    })

    it("caps a single source at half the page budget when several sources were selected", () => {
        const { ledger } = allocateSourceBudget(sources(3), 10)
        expect(ledger.perSourceCeiling).toBe(5)
        expect(ledger.assignments.map(a => a.maxDocuments)).toEqual([4, 3, 3])
        expect(Math.max(...ledger.assignments.map(a => a.maxDocuments))).toBeLessThanOrEqual(5)
    })

    it("gives a lone source the whole budget", () => {
        const { ledger } = allocateSourceBudget(sources(1), 4)
        expect(ledger.assignments[0].maxDocuments).toBe(4)
        expect(ledger.perSourceCeiling).toBe(4)
    })

    it("marks sources beyond the budget as budget-limited instead of dropping them silently", () => {
        const { ledger, budgetLimited } = allocateSourceBudget(sources(5), 2)
        expect(ledger.assignments.map(a => a.maxDocuments)).toEqual([1, 1, 0, 0, 0])
        expect(budgetLimited).toEqual(["src-2", "src-3", "src-4"])
        expect(ledger.requestBudget).toBe(5)
    })

    it("records how each source was selected so a category fallback stays visible", () => {
        const withFallback = sources(2).map((source, index) => ({ ...source, selection: index === 1 ? "category-fallback" as const : "category" as const }))
        const { ledger } = allocateSourceBudget(withFallback, 4)
        expect(ledger.assignments.map(a => a.selection)).toEqual(["category", "category-fallback"])
        expect(readCrawlLedger(JSON.parse(JSON.stringify(ledger)))?.assignments[1].selection).toBe("category-fallback")
        expect(allocateSourceBudget(sources(1), 2).ledger.assignments[0].selection).toBe("category")
    })

    it("reserves only what a restart has not already stored, per source and in total", () => {
        const { ledger } = allocateSourceBudget(sources(3), 3)
        expect(remainingAllocation(ledger, "src-1", 0, 0)).toBe(1)
        expect(remainingAllocation(ledger, "src-1", 1, 1)).toBe(0)
        // An unused allocation can still take the last page of the global budget...
        expect(remainingAllocation(ledger, "src-2", 0, 2)).toBe(1)
        // ...but the page budget itself is the hard ceiling on a restart.
        expect(remainingAllocation(ledger, "src-2", 0, 3)).toBe(0)
        expect(remainingAllocation(ledger, "missing", 0, 0)).toBe(0)
        expect(readCrawlLedger(JSON.parse(JSON.stringify(ledger)))).toEqual(ledger)
        expect(readCrawlLedger({ schema: 1, pageBudget: -1, assignments: [] })).toBeNull()
    })
})

describe("content-type detection", () => {
    it("prefers explicit adapter metadata over URL shape", () => {
        expect(detectContentKind({ url: "https://news.ycombinator.com/item?id=1", metadata: { contentKind: "article" } })).toBe("article")
        expect(detectContentKind({ url: "https://news.ycombinator.com/item?id=1", metadata: { type: "comment" } })).toBe("comment")
        expect(detectContentKind({ url: "https://www.reddit.com/r/x/comments/abc/t", metadata: { kind: "t1" } })).toBe("comment")
    })

    it("classifies by URL shape when metadata is absent", () => {
        expect(detectContentKind({ url: "https://github.com/owner/repo/issues/279" })).toBe("issue")
        expect(detectContentKind({ url: "https://stackoverflow.com/questions/123/t" })).toBe("question")
        expect(detectContentKind({ url: "https://stackoverflow.com/a/123" })).toBe("answer")
        expect(detectContentKind({ url: "https://example.com/blog/post" })).toBe("article")
        expect(detectContentKind({ url: "https://arxiv.org/abs/1501.00001", domain: "arxiv.org" })).toBe("publication")
        expect(detectContentKind({ url: "https://example.com/product" })).toBe("unknown")
    })

    it("applies the short-form floor only to short-form kinds", () => {
        expect(thresholdsFor("comment", DEFAULT_THRESHOLDS)).toEqual({ minWords: 30, minChars: 200 })
        expect(thresholdsFor("issue", DEFAULT_THRESHOLDS).minWords).toBe(30)
        expect(thresholdsFor("article", DEFAULT_THRESHOLDS).minWords).toBe(100)
        expect(thresholdsFor("unknown", DEFAULT_THRESHOLDS).minWords).toBe(100)
    })
})

describe("query anchor matching", () => {
    it("requires the topic in the body, never in the title alone", () => {
        const anchors = queryAnchors("What do developers report about Docker build disk usage in CI?")
        expect(anchors).toContain("docker")
        const titleOnly = matchAnchors("Fair enough, that matches my experience.", "Docker builds are slow", anchors)
        expect(titleOnly.matched).toBe(false)
        expect(titleOnly.titleOnlyAnchors).toContain("docker")
        const inBody = matchAnchors("Our Docker builds fail once the runner runs out of disk.", "CI notes", anchors)
        expect(inBody.matched).toBe(true)
        expect(inBody.bodyHits.docker).toBe(1)
    })

    it("treats a single distinct body anchor as a match and records which one", () => {
        const anchors = queryAnchors("docker compose disk usage")
        const match = matchAnchors("Compose leaves stale volumes behind.", "Notes", anchors)
        expect(match.distinctBodyAnchors).toBe(1)
        expect(match.matched).toBe(true)
        expect(Object.keys(match.bodyHits)).toEqual(["compose"])
    })

    it("does not invent an anchor requirement from a stopword-only query", () => {
        const anchors = queryAnchors("what do users say about the best top issues")
        expect(anchors).toEqual([])
        expect(matchAnchors("anything at all", null, anchors).rule).toBe("no-anchors-derivable")
        expect(matchAnchors("anything at all", null, anchors).matched).toBe(true)
    })

    it("matches whole words only", () => {
        const anchors = queryAnchors("docker build caching")
        expect(matchAnchors("The dockerd build cache is fine.", "x", anchors).bodyHits.docker).toBeUndefined()
    })
})

// Previously collected comments that the 100-word article floor discarded.
const collectedComments = [
    {
        url: "https://news.ycombinator.com/item?id=29144417",
        content: "Fair enough. My Intel Mac gets about a 5x performance penalty doing Webpack builds in Docker versus natively. My coworkers using M1 Macs report similar numbers. What workflows are you seeing M1 Macs getting 6x worse Docker performance than Intel Macs?",
    },
    {
        url: "https://news.ycombinator.com/item?id=22616703",
        content: "Make sure your node_modules directory is mapped to a local volume inside docker (not synced to your Mac). This dramatically improves build performance in Docker for Mac. If using docker compose, try this out <a href=\"https:&#x2F;&#x2F;stackoverflow.com&#x2F;questions&#x2F;29181032&#x2F;add-a-volume-to-docker-but-exclude-a-sub-folder&#x2F;38601156#38601156\" rel=\"nofollow\">https:&#x2F;&#x2F;stackoverflow.com&#x2F;questions&#x2F;29181032&#x2F;add-a-volume-to...</a>",
    },
]

describe("collected comment fixtures", () => {
    it.each(collectedComments.map(comment => [comment.url, comment]))("%s clears the comment floor", (_url, comment) => {
        const kind = detectContentKind({ url: comment.url })
        const threshold = thresholdsFor(kind, DEFAULT_THRESHOLDS)
        const words = comment.content.split(/\s+/).filter(Boolean).length
        expect(kind).toBe("comment")
        expect(words).toBeGreaterThanOrEqual(threshold.minWords)
        expect(comment.content.trim().length).toBeGreaterThanOrEqual(threshold.minChars)
    })

    it("would still fail the article floor, which is why the kind matters", () => {
        for (const comment of collectedComments) {
            const words = comment.content.split(/\s+/).filter(Boolean).length
            expect(words).toBeLessThan(thresholdsFor("article", DEFAULT_THRESHOLDS).minWords)
        }
    })
})

describe("claim attribution and corroboration", () => {
    const documents = [
        { id: "doc-comment", url: "https://news.ycombinator.com/item?id=1", domain: "news.ycombinator.com", metadata: { contentKind: "comment" } },
        { id: "doc-article", url: "https://dev.to/author/post", domain: "dev.to", metadata: { contentKind: "article" } },
    ]
    const scoper = createFindingScoper([
        { id: "ev-quote", documentId: "doc-comment", evidenceType: "DIRECT_QUOTE" },
        { id: "ev-stat", documentId: "doc-article", evidenceType: "STATISTICAL" },
    ], documents)

    it("separates a person's own report from a third party's statement", () => {
        expect(scoper({ claim: "Builds are slower on Macs", explanation: "A developer measured a 5x penalty.", evidenceIds: ["ev-quote"] }).attribution).toBe("FIRST_HAND_REPORT")
        expect(scoper({ claim: "Builds are slower on Macs", explanation: "A blog post reports a 5x penalty.", evidenceIds: ["ev-stat"] }).attribution).toBe("THIRD_PARTY_ESTIMATE")
        expect(scoper({ claim: "Builds are slower on Macs", explanation: "Reports and measurements agree.", evidenceIds: ["ev-quote", "ev-stat"] }).attribution).toBe("MIXED")
    })

    it("does not upgrade an unclassified document into first-hand evidence", () => {
        const unknown = createFindingScoper([{ id: "ev-x", documentId: "doc-x", evidenceType: "PARAPHRASE" }], [{ id: "doc-x", url: "https://example.org/page", domain: "example.org" }])
        expect(unknown({ claim: "Something was reported", explanation: "A page describes it.", evidenceIds: ["ev-x"] }).attribution).toBe("THIRD_PARTY_ESTIMATE")
    })

    it("counts the documents and domains a finding actually cites", () => {
        const scope = scoper({ claim: "Builds are slower", explanation: "One comment and one post agree.", evidenceIds: ["ev-quote", "ev-stat"] })
        expect(scope.corroboration).toEqual({ documents: 2, domains: 2 })
        expect(scope.scopeWarning).toBeUndefined()
    })

    it("flags generalising language that a single source cannot carry", () => {
        expect(overstatesCorroboration(collectedComments[0].content, { documents: 1, domains: 1 })).toBe(true)
        expect(overstatesCorroboration(collectedComments[0].content, { documents: 2, domains: 2 })).toBe(false)
        expect(overstatesCorroboration("One developer measured a 5x penalty on Intel Macs.", { documents: 1, domains: 1 })).toBe(false)
    })

    it("states the single origin instead of deleting the finding", () => {
        const scope = scoper({ claim: "Developers report slow builds", explanation: "Many developers say Docker is slow on laptops.", evidenceIds: ["ev-quote"] })
        expect(scope.scopeWarning).toBe("SINGLE_ORIGIN")
        expect(scope.explanation).toContain(SINGLE_ORIGIN_QUALIFIER)
        expect(scope.explanation).toContain("Many developers say Docker is slow on laptops.")
    })
})

describe("bounded synthesis evidence selection", () => {
    const rows = (documents: number, perDocument: number) => Array.from({ length: documents * perDocument }, (_, index) => ({
        id: `ev-${String(index).padStart(3, "0")}`,
        documentId: `doc-${Math.floor(index / perDocument)}`,
        relevance: 0.9 - (index % perDocument) * 0.1,
        domain: `d${Math.floor(index / perDocument)}.example`,
    }))

    it("represents every evidence-bearing document before deepening any", () => {
        const selection = selectSynthesisEvidence(rows(4, 5), 6)
        expect(selection.supplied).toHaveLength(6)
        expect(selection.documentsCovered).toBe(4)
        // Strongest item per document first, then the next round in document order.
        for (const id of ["ev-000", "ev-005", "ev-010", "ev-015", "ev-001", "ev-006"]) expect(selection.supplied).toContain(id)
        expect(selection.supplied).not.toContain("ev-011")
        expect(selection.omitted).toHaveLength(14)
    })

    it("supplies everything when the corpus is under the cap", () => {
        const selection = selectSynthesisEvidence(rows(2, 3), 50)
        expect(selection.omitted).toEqual([])
        expect(selection).toMatchObject({ documentsTotal: 2, documentsCovered: 2, omittedDomains: [] })
        expect(describeSynthesisSelection(selection, 6)).toContain("read 6 of 6 persisted evidence items")
    })

    it("keeps every collected document represented while the cap binds", () => {
        const selection = selectSynthesisEvidence(rows(3, 20), 50)
        expect(selection.omitted).toHaveLength(10)
        expect(selection).toMatchObject({ documentsTotal: 3, documentsCovered: 3 })
        expect(selection.omittedDomains).toEqual(["d0.example", "d1.example", "d2.example"])
        expect(describeSynthesisSelection(selection, 60)).toContain("50 of 60 persisted evidence items, covering 3 of 3 evidence-bearing documents")
    })

    it("states which documents the cap could not represent at all", () => {
        const many = Array.from({ length: 60 }, (_, index) => ({
            id: `ev-${String(index).padStart(3, "0")}`, documentId: `doc-${String(index).padStart(2, "0")}`, relevance: 0.5, domain: `s${Math.floor(index / 10)}.example`,
        }))
        const selection = selectSynthesisEvidence(many, 50)
        expect(selection).toMatchObject({ documentsTotal: 60, documentsCovered: 50, omittedDomains: ["s5.example"] })
        expect(describeSynthesisSelection(selection, 60)).toContain("covering 50 of 60 evidence-bearing documents")
    })

    it("is deterministic for the same evidence", () => {
        const input = rows(5, 12)
        expect(selectSynthesisEvidence(input, 40).supplied).toEqual(selectSynthesisEvidence(input.reverse(), 40).supplied)
    })
})
