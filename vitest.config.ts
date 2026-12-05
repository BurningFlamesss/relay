import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '#': fileURLToPath(new URL('./src', import.meta.url)),
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: process.env.RELAY_INTEGRATION_TESTS === '1'
      ? ['tests/**/*.integration.test.ts']
      : ['src/**/*.test.ts', 'src/**/*.test.tsx', 'tests/**/*.test.ts'],
    exclude: process.env.RELAY_INTEGRATION_TESTS === '1'
      ? ['node_modules/**']
      : ['node_modules/**', 'tests/**/*.integration.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
})
