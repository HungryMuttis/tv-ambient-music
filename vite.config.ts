import { svelte } from '@sveltejs/vite-plugin-svelte'
import legacy from '@vitejs/plugin-legacy'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  base: './',
  plugins: [
    svelte(),
    legacy({ targets: ['chrome >= 58', 'defaults', 'not dead'] }),
  ],
})
