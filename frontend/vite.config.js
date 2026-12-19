import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';

export default defineConfig({
  base: '/watch/',
  plugins: [react(), tailwind()],
  server: {
    proxy: {
      '/watch/api': { target: 'http://127.0.0.1:3407' },
      '/watch/socket.io': { target: 'http://127.0.0.1:3407', ws: true }
    }
  }
});
