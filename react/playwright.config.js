import { defineConfig, devices } from '@playwright/test'

const ownerToken = 'owner-local-test-token-0000000001'
const viewerToken = 'viewer-local-test-token-0000000002'
const secondViewerToken = 'viewer-two-local-test-token-0003'
const ownerId = '10000000-0000-4000-8000-000000000001'
const viewerId = '10000000-0000-4000-8000-000000000002'
const secondViewerId = '10000000-0000-4000-8000-000000000003'
const statusId = '10000000-0000-4000-8000-000000000004'
const clipId = '10000000-0000-4000-8000-000000000005'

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
        ACCESS_REPOSITORY: process.env.DATABASE_URL ? 'postgres' : 'memory',
        DATABASE_URL: process.env.DATABASE_URL || '',
        DATABASE_ROLE: 'private_media_gateway',
        STORAGE_ADAPTER: process.env.SUPABASE_STORAGE_SECRET_KEY ? 'supabase' : 'memory',
        SUPABASE_URL: process.env.SUPABASE_URL || '',
        SUPABASE_STORAGE_SECRET_KEY: process.env.SUPABASE_STORAGE_SECRET_KEY || '',
        SUPABASE_STORAGE_BUCKET: process.env.SUPABASE_STORAGE_BUCKET || '',
        PRIVATE_MEDIA_TEST_VIEW_ONCE_OBJECT_KEY: process.env.PRIVATE_MEDIA_TEST_VIEW_ONCE_OBJECT_KEY || '',
        SUPABASE_AUTH_MODE: 'true',
        SUPABASE_AUTH_TEST_STUB: 'true',
        SUPABASE_AUTH_TEST_OWNER_TOKEN: ownerToken,
        SUPABASE_AUTH_TEST_OWNER_ID: ownerId,
        SUPABASE_AUTH_TEST_VIEWER_TOKEN: viewerToken,
        SUPABASE_AUTH_TEST_VIEWER_ID: viewerId,
        SUPABASE_AUTH_TEST_SECOND_VIEWER_TOKEN: secondViewerToken,
        SUPABASE_AUTH_TEST_SECOND_VIEWER_ID: secondViewerId,
        PRIVATE_MEDIA_TEST_CREATOR_ID: ownerId,
        PRIVATE_MEDIA_TEST_MEMBER_ID: viewerId,
        PRIVATE_MEDIA_TEST_SECOND_VIEWER_ID: secondViewerId,
        PRIVATE_MEDIA_TEST_STATUS_ID: statusId,
        PRIVATE_MEDIA_TEST_CLIP_ID: clipId,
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
