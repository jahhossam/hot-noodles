import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Use root paths on preview hosts; set VITE_BASE_PATH for GitHub Pages subpaths.
  base: process.env.VITE_BASE_PATH || '/',
  build: { outDir: 'dist', emptyOutDir: true },
})
