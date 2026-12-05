import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

beforeEach(() => {
  vi.resetModules()
  vi.stubEnv('DATABASE_URL', 'postgresql://fixture:fixture@127.0.0.1:55432/relay_test')
  vi.stubEnv('BETTER_AUTH_URL', 'http://localhost:3000')
  vi.stubEnv('BETTER_AUTH_SECRET', 'fixture-only-secret-not-for-use-outside-tests')
  vi.stubEnv('REDIS_CONNECTION_STRING', 'redis://127.0.0.1:56379/15')
  vi.stubEnv('WORKER_TYPE', undefined)
})
afterEach(() => vi.unstubAllEnvs())

describe('server environment', () => {
  it('defaults to all consumers and permits fixture tests without paid credentials', async () => {
    const { serverEnv } = await import('./server')
    expect(serverEnv.WORKER_TYPE).toBe('all')
    expect(serverEnv.RESEARCH_MAX_PAGES).toBeGreaterThan(0)
  })

  it('reports the missing variable name without disclosing values or exiting the host', async () => {
    vi.stubEnv('DATABASE_URL', undefined)
    await expect(import('./server')).rejects.toThrow('DATABASE_URL')
  })

  it('rejects unsupported worker names before silently starting no consumers', async () => {
    vi.stubEnv('WORKER_TYPE', 'typo')
    await expect(import('./server')).rejects.toThrow('WORKER_TYPE')
  })

  it('rejects a short authentication secret', async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'short')
    await expect(import('./server')).rejects.toThrow('BETTER_AUTH_SECRET')
  })
})
