import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

// Main, preload and renderer, built to out/. The package is CommonJS, so the preload stays a script a sandboxed window can load.
export default defineConfig({
  main: {},
  preload: {},
  renderer: { plugins: [react()] }
})
