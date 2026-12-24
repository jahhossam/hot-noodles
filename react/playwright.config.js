import { defineConfig, devices } from '@playwright/test'

const ownerToken = 'owner-local-test-token-0000000001'
const viewerToken = 'viewer-local-test-token-0000000002'
const secondViewerToken = 'viewer-two-local-test-token-0003'

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  timeout: 60_000,
  use: {
    baseURL: 'http://127.0.0.1:4173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop-chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-chromium', use: { ...devices['Pixel 7'] } },
  ],
  webServer: [
    {
      command: 'node src/server.js',
      cwd: '../private-media-local-poc',
      url: 'http://127.0.0.1:4179/health',
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      env: {
        NODE_ENV: 'test',
        PORT: '4179',
        SUPABASE_AUTH_MODE: 'true',
        SUPABASE_AUTH_TEST_STUB: 'true',
        SUPABASE_AUTH_TEST_OWNER_TOKEN: ownerToken,
        SUPABASE_AUTH_TEST_OWNER_ID: 'owner-1',
        SUPABASE_AUTH_TEST_VIEWER_TOKEN: viewerToken,
        SUPABASE_AUTH_TEST_VIEWER_ID: 'member-1',
        SUPABASE_AUTH_TEST_SECOND_VIEWER_TOKEN: secondViewerToken,
        SUPABASE_AUTH_TEST_SECOND_VIEWER_ID: 'member-2',
      },
    },
    {
      command: 'npm run dev -- --host 127.0.0.1 --port 4173 --strictPort',
      url: 'http://127.0.0.1:4173',
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      env: {
        VITE_BASE_PATH: '/',
        VITE_SUPABASE_URL: 'https://uqtrujlkxkvercdcdwml.supabase.co',
        VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_e2e_test_key',
        VITE_PRIVATE_MEDIA_GATEWAY_URL: '/same-origin',
        PRIVATE_MEDIA_GATEWAY_PROXY_TARGET: 'http://127.0.0.1:4179',
      },
    },
  ],
})
