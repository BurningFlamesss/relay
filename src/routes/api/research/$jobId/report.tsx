import { createFileRoute } from '@tanstack/react-router'
import { getResearchReport } from '#/server/research'
import { ownedResearchResponse } from '#/server/research-http'

export const Route = createFileRoute('/api/research/$jobId/report')({
  server: { handlers: { GET: ({ request, params }) => ownedResearchResponse(request, params, getResearchReport) } },
})
