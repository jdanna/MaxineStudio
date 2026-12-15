import { resolve } from 'path'
import { defineConfig } from 'vite'

// The landing page for both emulators (src/both), a static site of its own. Its buttons link to the emulators' sites.
export default defineConfig({
  root: resolve('src/both'),
  base: './',
  build: { outDir: resolve('dist-both'), emptyOutDir: true },
  server: { host: '127.0.0.1', port: 5190 }
})
