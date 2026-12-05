import { createFileRoute } from '@tanstack/react-router'
import { getResearchSources } from '#/server/research'
import { ownedResearchResponse } from '#/server/research-http'

export const Route = createFileRoute('/api/research/$jobId/sources')({
  server: { handlers: { GET: ({ request, params }) => ownedResearchResponse(request, params, getResearchSources) } },
})
