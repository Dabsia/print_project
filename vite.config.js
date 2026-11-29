import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // Send /api to the local backend, so the API is on the same site as the
    // app and the sign-in cookie works. Start it with `npm run dev` in server/.
    proxy: {
      '/api': 'http://127.0.0.1:4000',
    },
  },
})
