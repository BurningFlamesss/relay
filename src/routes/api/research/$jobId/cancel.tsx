import { createFileRoute } from '@tanstack/react-router'
import { cancelResearch } from '#/server/research'
import { ownedResearchResponse } from '#/server/research-http'

export const Route = createFileRoute('/api/research/$jobId/cancel')({
  server: { handlers: { POST: ({ request, params }) => ownedResearchResponse(request, params, cancelResearch) } },
})
