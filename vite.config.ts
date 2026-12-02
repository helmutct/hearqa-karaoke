import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

// Tizen serves the packaged widget over a file://-style scheme. External ES
// modules (<script type="module" src>) are fetched with CORS and fail from an
// opaque file origin — the bundle silently never runs and the screen stays
// black. viteSingleFile INLINES all JS+CSS into index.html, so there is no
// external fetch at all (inline module scripts execute directly). Targeting
// chrome69 down-levels syntax for the Tizen 5.5 webview; globalThis is shimmed
// in index.html.
export default defineConfig({
  // Pinned, not left to Vite's default: the Cognito callback list
  // registers this EXACT origin, and a port that shifts on collision
  // makes local Google sign-in fail with an unhelpful Cognito error.
  server: { port: 5200, strictPort: true },
  base: './',
  define: {
    __HEARQA_PLATFORM__: JSON.stringify('tizen'),
  },
  plugins: [react(), viteSingleFile()],
  build: {
    target: 'chrome69',
    outDir: 'dist',
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});
