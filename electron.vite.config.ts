import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { PRODUCTION_CSP, toMetaCspPolicy } from './src/main/csp'

/**
 * Injects the exact PRODUCTION_CSP as a `<meta http-equiv="Content-Security-Policy">`
 * tag into built renderer HTML files (`index.html` and `overlay.html`), because
 * Electron's `onHeadersReceived` hook does not fire for `file://` pages.
 * Runs only for production builds so Vite's React Fast Refresh keeps working in dev.
 */
function injectProductionCspMeta(): {
  name: string
  apply: 'build'
  transformIndexHtml: (html: string) => string
} {
  const metaContent = toMetaCspPolicy(PRODUCTION_CSP)
  return {
    name: 'inject-production-csp-meta',
    apply: 'build' as const,
    transformIndexHtml(html: string): string {
      const metaTag = `<meta http-equiv="Content-Security-Policy" content="${metaContent}" />`
      if (html.includes('http-equiv="Content-Security-Policy"')) {
        return html
      }
      return html.replace('</head>', `    ${metaTag}\n  </head>`)
    }
  }
}

export default defineConfig({
  main: {},
  preload: {
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/preload/index.ts'),
          overlay: resolve('src/preload/overlay.ts')
        }
      },
      isolatedEntries: true,
      externalizeDeps: false
    }
  },
  renderer: {
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src')
      }
    },
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/renderer/index.html'),
          overlay: resolve('src/renderer/overlay.html')
        }
      }
    },
    plugins: [react(), injectProductionCspMeta()]
  }
})
