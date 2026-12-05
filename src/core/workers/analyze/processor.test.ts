import { expect, it, vi } from 'vitest'
import { UnrecoverableError } from 'bullmq'
import { processAnalyzeJob } from './processor'

const publish = vi.hoisted(() => vi.fn())
vi.mock('#/core/redis.ts', () => ({ getWorkerConnection: vi.fn(), publishProgress: publish }))

it('rejects legacy queued analysis without delays, fabricated reports or retryable failure', async () => {
  await expect(processAnalyzeJob()).rejects.toBeInstanceOf(UnrecoverableError)
  await expect(processAnalyzeJob()).rejects.toThrow('Original opportunity pipeline not available')
  expect(publish).not.toHaveBeenCalled()
})
