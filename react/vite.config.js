import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // Keep this migration preview separate from the live root app.
  base: '/hot-noodles/react/',
  build: { outDir: 'dist', emptyOutDir: true },
})
