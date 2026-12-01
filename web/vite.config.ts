import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// In dev, the frontend runs on :5173 and proxies /api to the Rust server on :5080, so you get
// hot-reload while hitting the real backend. In prod the Rust server serves the built `dist/`.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.API_TARGET || 'http://localhost:5080',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // Split the rarely-changing vendor libraries (React, Motion) into their own cached chunks so an
    // app-code change doesn't force users to re-download them. Improves warm-load time / TTI.
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom'],
          'vendor-motion': ['motion'],
        },
      },
    },
  },
})
