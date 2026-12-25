import { defineConfig } from '@playwright/test'
import standalone from './standalone.config'

const port = process.env.VERAFOLIO_WEB_PORT ?? '58221'

export default defineConfig({
  ...standalone,
  testMatch: '**/production*.spec.ts',
  webServer: {
    command: 'pnpm exec vite preview --port ' + port,
    url: 'http://127.0.0.1:' + port + (process.env.VERAFOLIO_BASE ?? '/'),
  },
})
