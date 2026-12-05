import { createFileRoute } from '@tanstack/react-router'
import { createResearchResponse, listResearchResponse } from '#/server/research-http'

export const Route = createFileRoute('/api/research/')({
  server: { handlers: {
    POST: ({ request }) => createResearchResponse(request),
    GET: ({ request }) => listResearchResponse(request),
  } },
})
