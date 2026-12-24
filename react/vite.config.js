import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const gatewayProxy = {
  '/api': { target: process.env.PRIVATE_MEDIA_GATEWAY_PROXY_TARGET || 'http://127.0.0.1:4179', changeOrigin: false },
  '/media': { target: process.env.PRIVATE_MEDIA_GATEWAY_PROXY_TARGET || 'http://127.0.0.1:4179', changeOrigin: false },
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Use root paths on preview hosts; set VITE_BASE_PATH for GitHub Pages subpaths.
  base: process.env.VITE_BASE_PATH || '/',
  server: { proxy: gatewayProxy },
  preview: { proxy: gatewayProxy },
  build: { outDir: 'dist', emptyOutDir: true },
})
