import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import path from 'path'

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.tsx'],
    // `*.unit.test.ts` under e2e/ is deliberately narrow: the Playwright
    // specs there are `*.spec.ts` and must never be collected by vitest.
    include: ['src/**/*.{test,spec}.{ts,tsx}', 'e2e/**/*.unit.test.ts'],
    testTimeout: 30000,
    deps: {
      inline: ['@tanstack/react-query', 'react', 'react-dom', 'react-router-dom'],
    },
    define: {
      'process.env.NODE_ENV': '"test"',
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      'react': path.resolve(__dirname, './node_modules/react'),
      'react-dom': path.resolve(__dirname, './node_modules/react-dom'),
    },
  },
})