import { createFileRoute } from '@tanstack/react-router'
import { getResearchEvidence } from '#/server/research'
import { ownedResearchResponse } from '#/server/research-http'

export const Route = createFileRoute('/api/research/$jobId/evidence')({
  server: { handlers: { GET: ({ request, params }) => ownedResearchResponse(request, params, getResearchEvidence) } },
})
