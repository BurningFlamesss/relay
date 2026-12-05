import { createServerFn } from '@tanstack/react-start'
import { getSessionMiddleware } from '#/middleware/auth.middleware'
import { ResearchInputSchema, ResearchJobIdSchema, ResearchRequestSchema, estimateResearchWork } from '#/schema/research'
import * as research from '#/server/research'

export const estimateResearchFn = createServerFn()
  .middleware([getSessionMiddleware])
  .inputValidator(ResearchInputSchema)
  .handler(({ data, context }) => {
    research.requireResearchOwner(context.session)
    return estimateResearchWork(data)
  })

export const startResearchFn = createServerFn({ method: 'POST' })
  .middleware([getSessionMiddleware])
  .inputValidator(ResearchRequestSchema)
  .handler(({ data, context }) => research.startResearch(research.requireResearchOwner(context.session), data))

export const getResearchJobFn = createServerFn()
  .middleware([getSessionMiddleware])
  .inputValidator(ResearchJobIdSchema)
  .handler(({ data, context }) => research.getResearchJob(research.requireResearchOwner(context.session), data))

export const getResearchStatusFn = createServerFn()
  .middleware([getSessionMiddleware])
  .inputValidator(ResearchJobIdSchema)
  .handler(({ data, context }) => research.getResearchStatus(research.requireResearchOwner(context.session), data))

export const getResearchSourcesFn = createServerFn()
  .middleware([getSessionMiddleware])
  .inputValidator(ResearchJobIdSchema)
  .handler(({ data, context }) => research.getResearchSources(research.requireResearchOwner(context.session), data))

export const getResearchEvidenceFn = createServerFn()
  .middleware([getSessionMiddleware])
  .inputValidator(ResearchJobIdSchema)
  .handler(({ data, context }) => research.getResearchEvidence(research.requireResearchOwner(context.session), data))

export const getResearchReportFn = createServerFn()
  .middleware([getSessionMiddleware])
  .inputValidator(ResearchJobIdSchema)
  .handler(({ data, context }) => research.getResearchReport(research.requireResearchOwner(context.session), data))

export const getUserResearchJobsFn = createServerFn()
  .middleware([getSessionMiddleware])
  .handler(({ context }) => research.listResearch(research.requireResearchOwner(context.session)))

export const cancelResearchFn = createServerFn({ method: 'POST' })
  .middleware([getSessionMiddleware])
  .inputValidator(ResearchJobIdSchema)
  .handler(({ data, context }) => research.cancelResearch(research.requireResearchOwner(context.session), data))
