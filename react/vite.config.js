import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const localCreatorLibraryMock = process.env.VITE_CREATOR_LIBRARY_LOCAL_MOCK === 'true'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Use root paths on preview hosts; set VITE_BASE_PATH for GitHub Pages subpaths.
  base: process.env.VITE_BASE_PATH || '/',
  server: localCreatorLibraryMock
    ? {
        // Development-only same-origin proxy: the browser receives the mock's
        // path-scoped HttpOnly cookie and sends it on native video/Range requests.
        proxy: {
          '/api': { target: 'http://127.0.0.1:4179', changeOrigin: false },
          '/media': { target: 'http://127.0.0.1:4179', changeOrigin: false },
        },
      }
    : undefined,
  build: { outDir: 'dist', emptyOutDir: true },
})
