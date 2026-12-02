import { svelte } from '@sveltejs/vite-plugin-svelte'
import legacy from '@vitejs/plugin-legacy'
import basicSsl from '@vitejs/plugin-basic-ssl'
import { defineConfig } from 'vite'

// Set VITE_HTTPS=1 to serve the dev server over HTTPS with a self-signed cert.
// The phone needs a secure context for the microphone-based local-network
// assist (getUserMedia is unavailable on a plain http:// LAN address), so use
// this for same-Wi-Fi phone testing: `npm run dev:host:https`.
const useHttps = (process.env.VITE_HTTPS ?? '').trim() === '1'

// https://vite.dev/config/
export default defineConfig({
  base: './',
  plugins: [
    svelte(),
    legacy({ targets: ['chrome >= 58', 'defaults', 'not dead'] }),
    ...(useHttps ? [basicSsl()] : []),
  ],
})
