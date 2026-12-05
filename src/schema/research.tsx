import z from 'zod'

export const ResearchInputSchema = z.object({
  question: z.string().trim().min(10).max(5000),
  depth: z.enum(['QUICK', 'STANDARD', 'DEEP']).default('STANDARD'),
  maxIterations: z.number().int().positive().max(5).optional(),
  maxSources: z.number().int().positive().max(50).optional(),
  maxPages: z.number().int().positive().max(200).optional(),
  constraints: z.object({
    freshnessDays: z.number().int().positive().max(36500).optional(),
    requiredCategories: z.array(z.enum(['OFFICIAL', 'DOCUMENTATION', 'ACADEMIC', 'RESEARCH', 'NEWS', 'TECHNICAL', 'COMPANY', 'FINANCIAL', 'COMMUNITY'])).max(50).optional(),
    excludedDomains: z.array(z.string().trim().min(1).max(253)).max(100).optional(),
    preferredSources: z.array(z.string().trim().min(1).max(253)).max(100).optional(),
    language: z.string().trim().min(1).max(100).optional(),
    region: z.string().trim().min(1).max(100).optional(),
  }).strict().optional(),
})

export const ResearchRequestSchema = ResearchInputSchema.extend({
  confirmedWork: z.literal(true, { error: 'Confirm the work estimate before starting research' }),
  idempotencyKey: z.uuid().optional(),
}).strict()

export const ResearchJobIdSchema = z.object({ jobId: z.string().min(1).max(128) })
export type ResearchRequest = z.infer<typeof ResearchInputSchema>
export type ResearchJobId = z.infer<typeof ResearchJobIdSchema>

export const FINANCIAL_LIMITATION = 'Provider monetary cost and research credit settlement are not implemented. This is a work estimate, not a price or spending cap.'

export function estimateResearchWork(input: ResearchRequest) {
  const defaults = {
    QUICK: { maxIterations: 1, maxSources: 10, maxPages: 20 },
    STANDARD: { maxIterations: 3, maxSources: 30, maxPages: 100 },
    DEEP: { maxIterations: 5, maxSources: 50, maxPages: 200 },
  }[input.depth]
  const limits = {
    maxIterations: input.maxIterations ?? defaults.maxIterations,
    maxSources: input.maxSources ?? defaults.maxSources,
    maxPages: input.maxPages ?? defaults.maxPages,
  }
  return {
    ...limits,
    // Planning/discovery/synthesis plus per-page extraction/analysis. Provider
    // fallbacks and retries can multiply calls: this is deliberately not a cap.
    approximateProviderCalls: limits.maxPages * 2 + limits.maxSources + 3,
    limitation: `Only one research pass is implemented; maxIterations is a ceiling, not a promise of iterative follow-up. ${FINANCIAL_LIMITATION}`,
  }
}
