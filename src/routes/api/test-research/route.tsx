import { createFileRoute } from '@tanstack/react-router'
import { createResearchResponse, testResearchResponse } from '#/server/research-http'

// Legacy URL retained, with exactly the normal authentication and validation.
export const Route = createFileRoute('/api/test-research')({
  server: { handlers: {
    POST: ({ request }) => createResearchResponse(request),
    GET: ({ request }) => testResearchResponse(request),
  } },
})
