import { createFileRoute } from '@tanstack/react-router'
import { progressStreamResponse } from '#/server/research-stream'

export const Route = createFileRoute('/api/research/stream/$jobId')({
  server: { handlers: {
    GET: ({ request, params }) => progressStreamResponse(request, params.jobId, 'research'),
  } },
})
