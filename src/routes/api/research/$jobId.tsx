import { createFileRoute } from '@tanstack/react-router'
import { getResearchJob } from '#/server/research'
import { ownedResearchResponse } from '#/server/research-http'

export const Route = createFileRoute('/api/research/$jobId')({
  server: { handlers: { GET: ({ request, params }) => ownedResearchResponse(request, params, getResearchJob) } },
})
