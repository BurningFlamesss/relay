import { afterEach, expect, it, vi } from 'vitest'
import { betterAuth } from 'better-auth'
import { sendEmails } from '#/features/sendEmail'
import './auth'

vi.mock('better-auth', () => ({ betterAuth: vi.fn(() => ({})) }))
vi.mock('better-auth/adapters/prisma', () => ({ prismaAdapter: vi.fn() }))
vi.mock('better-auth/tanstack-start', () => ({ tanstackStartCookies: vi.fn() }))
vi.mock('#/env/server', () => ({ serverEnv: { BETTER_AUTH_URL: 'http://localhost' } }))
vi.mock('#/db', () => ({ prisma: {} }))
vi.mock('#/features/sendEmail', () => ({ sendEmails: vi.fn().mockResolvedValue(undefined) }))

afterEach(() => vi.restoreAllMocks())

it('keeps email verification required, expires tokens in seconds and never logs credentials', async () => {
  const options = vi.mocked(betterAuth).mock.calls[0][0]
  expect(options.emailAndPassword?.requireEmailVerification).toBe(true)
  expect(options.emailAndPassword?.resetPasswordTokenExpiresIn).toBe(20 * 60)
  expect(options.emailVerification?.expiresIn).toBe(20 * 60)
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
  const table = vi.spyOn(console, 'table').mockImplementation(() => undefined)
  const secret = { user: { id: 'user', email: 'user@example.com', name: 'Test', emailVerified: false, createdAt: new Date(), updatedAt: new Date() }, token: 'secret-token', url: 'https://example.com/verify?token=secret-token' }
  await options.emailAndPassword?.sendResetPassword?.(secret, new Request('http://localhost'))
  await options.emailVerification?.sendVerificationEmail?.(secret, new Request('http://localhost'))
  expect(sendEmails).toHaveBeenCalledTimes(2)
  expect(log).not.toHaveBeenCalled()
  expect(table).not.toHaveBeenCalled()
})
