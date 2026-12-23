import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  testMatch: 'creator-library-local.spec.js',
  fullyParallel: false,
  reporter: 'list',
  timeout: 45_000,
  use: {
    ...devices['Pixel 7'],
    baseURL: 'http://127.0.0.1:4173',
    launchOptions: { channel: 'chrome' },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command: 'node ../private-media-local-poc/src/server.js',
      url: 'http://127.0.0.1:4179/health',
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      env: { PORT: '4179' },
    },
    {
      command: 'VITE_CREATOR_LIBRARY_LOCAL_MOCK=true VITE_CREATOR_LIBRARY_DEMO_ACTOR=member-1 npm run dev -- --host 127.0.0.1 --port 4173',
      url: 'http://127.0.0.1:4173',
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      env: {
        VITE_BASE_PATH: '/',
        VITE_SUPABASE_URL: 'https://uqtrujlkxkvercdcdwml.supabase.co',
        VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_local_creator_library_test_key',
        VITE_CREATOR_LIBRARY_LOCAL_MOCK: 'true',
        VITE_CREATOR_LIBRARY_DEMO_ACTOR: 'member-1',
        MEDIA_FIXTURE_DIR: '../private-media-local-poc/.normalized-media-fixtures',
      },
    },
  ],
})
