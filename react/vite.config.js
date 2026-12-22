import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Keep this migration preview separate from the live root app.
  base: '/hot-noodles/react/',
  build: { outDir: 'dist', emptyOutDir: true },
})
