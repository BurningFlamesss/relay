import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { ParseIntentResult } from './intent'
import type { VoiceCommandContext } from '#/types/voice'
import { parseIntent } from './intent'

const fixture = vi.hoisted(() => ({ post: vi.fn() }))
const { env } = vi.hoisted(() => ({
  env: {
    OPENROUTER_API_KEY: '',
    OPENROUTER_BASE_URL: 'https://provider.invalid/v1',
    OPENROUTER_MODEL_INTENT: 'fixture/intent-model',
  },
}))
vi.mock('axios', () => ({ default: { post: fixture.post } }))
vi.mock('#/env/server.ts', () => ({ serverEnv: env }))
vi.mock('#/middleware/auth.middleware', () => ({ getSessionMiddleware: {} }))
vi.mock('@tanstack/react-start', () => ({ createServerFn: () => {
  const builder = { middleware: () => builder, inputValidator: () => builder, handler: (handler: unknown) => handler }
  return builder
} }))

const invoke = parseIntent as unknown as (input: {
  data: { transcript: string; context: VoiceCommandContext }
  context: { session: null | { user: { id: string } } }
}) => Promise<ParseIntentResult>

beforeEach(() => {
  fixture.post.mockReset()
  vi.stubEnv('OPENROUTER_API_KEY', 'controlled-fixture-not-a-provider-key')
})

async function command(raw: unknown, context: VoiceCommandContext) {
  fixture.post.mockResolvedValue({ data: { choices: [{ message: { content: JSON.stringify([raw]) } }] } })
  return invoke({ data: { transcript: 'Controlled voice fixture', context }, context: { session: { user: { id: 'fixture' } } } })
}

describe('voice command boundaries with controlled provider responses', () => {
  it('rejects unauthenticated calls before contacting a provider', async () => {
    await expect(invoke({ data: { transcript: 'fixture', context: {} }, context: { session: null } })).rejects.toThrow('Authentication required')
    expect(fixture.post).not.toHaveBeenCalled()
  })

  it('uses the configured provider base URL and intent model', async () => {
    await command({ type: 'unknown', confidence: 0 }, {})
    expect(fixture.post).toHaveBeenCalledWith(
      'https://provider.invalid/v1/chat/completions',
      expect.objectContaining({ model: 'fixture/intent-model' }),
      expect.anything(),
    )
  })

  it('uses Zod 4 shape to reject missing required action values', async () => {
    const result = await command({ type: 'action', action: 'choose', payload: {}, confidence: 0.9 }, { actions: { choose: z.object({ count: z.number().int() }) } })
    expect(result.commands[0].type).toBe('unknown')
  })

  it('rejects invalid action values rather than emitting an executable command', async () => {
    const result = await command({ type: 'action', action: 'choose', payload: { count: 'not a number' }, confidence: 0.9 }, { actions: { choose: z.object({ count: z.number().int() }) } })
    expect(result.commands[0].type).toBe('unknown')
  })

  it('understands serialized object schemas and preserves validated values', async () => {
    const result = await command({ type: 'form_fill', target: 'research', payload: { question: 'Source evidence only', depth: 'QUICK' }, confidence: 0.9 }, {
      forms: { research: z.toJSONSchema(z.object({ question: z.string(), depth: z.enum(['QUICK', 'DEEP']) })) },
    })
    expect(result.commands[0]).toMatchObject({ type: 'form_fill', payload: { question: 'Source evidence only', depth: 'QUICK' } })
  })

  it('rejects invalid enums in serialized object schemas', async () => {
    const result = await command({ type: 'form_fill', target: 'research', payload: { depth: 'invented' }, confidence: 0.9 }, {
      forms: { research: z.toJSONSchema(z.object({ depth: z.enum(['QUICK', 'DEEP']) })) },
    })
    expect(result.commands[0].type).toBe('unknown')
  })
})
