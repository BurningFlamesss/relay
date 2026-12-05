import { createFileRoute } from '@tanstack/react-router'
import { getResearchStatus } from '#/server/research'
import { ownedResearchResponse } from '#/server/research-http'

export const Route = createFileRoute('/api/research/$jobId/status')({
  server: { handlers: { GET: ({ request, params }) => ownedResearchResponse(request, params, getResearchStatus) } },
})
