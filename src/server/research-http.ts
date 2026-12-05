import { ZodError } from 'zod'
import { auth } from '#/lib/auth'
import { ResearchError, requireResearchOwner, startResearch, getResearchJob, listResearch } from './research'

export async function requestOwner(request: Request) {
  return requireResearchOwner(await auth.api.getSession({ headers: request.headers }))
}

export async function researchResponse(action: () => Promise<unknown>, status = 200) {
  try {
    const result = await action()
    return result instanceof Response ? result : Response.json(result, { status, headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    const code = error instanceof ResearchError ? error.status : error instanceof ZodError || error instanceof SyntaxError ? 400 : 503
    const message = error instanceof ResearchError ? error.message : code === 400 ? 'Invalid research request' : 'Research service unavailable'
    return Response.json({ error: message }, { status: code, headers: { 'Cache-Control': 'no-store' } })
  }
}

export const createResearchResponse = (request: Request) => researchResponse(async () => {
  const userId = await requestOwner(request)
  return startResearch(userId, await request.json())
}, 202)

export const listResearchResponse = (request: Request) => researchResponse(async () => listResearch(await requestOwner(request)))

export const testResearchResponse = (request: Request) => researchResponse(async () => {
  const userId = await requestOwner(request)
  return getResearchJob(userId, { jobId: new URL(request.url).searchParams.get('jobId') })
})

export const ownedResearchResponse = (request: Request, params: { jobId: string }, action: (userId: string, input: { jobId: string }) => Promise<unknown>) =>
  researchResponse(async () => action(await requestOwner(request), params))
