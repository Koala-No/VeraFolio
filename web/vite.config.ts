import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import pkg from './package.json' with { type: 'json' }
import { jianguoyunRelay } from './jianguoyunRelay.ts'

const appVersion = pkg.version
const server = {
  host: '127.0.0.1',
  port: Number(process.env.VERAFOLIO_WEB_PORT ?? 5173),
  strictPort: true,
  watch: { ignored: ['**/src-tauri/**'] },
  proxy: { '/api': 'http://127.0.0.1:' + (process.env.VERAFOLIO_API_PORT ?? 8000) },
}

export default defineConfig({
  base: process.env.VERAFOLIO_BASE ?? '/',
  envPrefix: ['VITE_', 'TAURI_ENV_PLATFORM'],
  optimizeDeps: { include: ['wa-sqlite/src/examples/MemoryVFS.js', 'wa-sqlite/dist/wa-sqlite-async.mjs'] },
  plugins: [react(), tailwindcss(), {
    name: 'jianguoyun-local-relay',
    configureServer({middlewares}) {
      middlewares.use(jianguoyunRelay)
    },
  }, {
    name: 'pdfjs-offline-assets',
    apply: 'build',
    generateBundle() {
      // PDF.js resolves character maps and codecs by their original names.
      for (const dir of ['cmaps', 'standard_fonts', 'wasm']) {
        const source = 'node_modules/pdfjs-dist/' + dir
        for (const file of readdirSync(source)) this.emitFile({
          type: 'asset', fileName: 'pdfjs/' + dir + '/' + file, source: readFileSync(source + '/' + file),
        })
      }
    },
  }, {
    name: 'verafolio-offline',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      // Hash final chunks after Vite has rewritten dynamic imports.
      order: 'post',
      handler(_, bundle) {
        const files: Record<string, string> = {}
        function include(path: string, data: string | Uint8Array) {
          // Hosts serve OCR dictionaries either as files or with Content-Encoding: gzip.
          const bodies = path.endsWith('.gz') ? [data, gunzipSync(data)] : [data]
          files['/' + path] = bodies.map(body => 'sha256-' + createHash('sha256').update(body).digest('base64')).join(' ')
        }
        const app = /^assets\/[\w.-]+\.(?:css|m?js|wasm|woff2|traineddata-[\w-]+\.gz)$/
        const pdf = /^pdfjs\/(?:cmaps|standard_fonts|wasm)\/[\w.-]+\.(?:bcmap|ttf|pfb|wasm|js)$/
        for (const name of Object.keys(bundle).sort()) {
          if (name !== 'index.html' && !app.test(name) && !pdf.test(name)) continue
          const file = bundle[name]
          include(name, file.type === 'chunk' ? file.code : file.source)
        }
        if (!files['/index.html']) this.error('Missing offline entry page')
        if (process.env.VERAFOLIO_BASE) {
          const entry = bundle['index.html']
          if (entry.type === 'asset') this.emitFile({ type: 'asset', fileName: '404.html', source: entry.source })
        }
        include('appearance.js', readFileSync('public/appearance.js'))
        for (const dir of ['fonts', 'brand']) for (const file of readdirSync('public/' + dir)) {
          if (/\.(woff2|svg)$/.test(file) || file === 'apple-touch-icon.png')
            include(dir + '/' + file, readFileSync('public/' + dir + '/' + file))
        }
        this.emitFile({ type: 'asset', fileName: 'LICENSE', source: readFileSync('../LICENSE') })
        this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ version: appVersion }) })
        const manifest = JSON.stringify(files)
        const version = createHash('sha256').update(manifest).digest('hex')
        this.emitFile({
          type: 'asset', fileName: 'offline.js',
          source: `const files = ${manifest}\nconst version = "${version}"\nconst appVersion = "${appVersion}"\n` + readFileSync('offline.worker.js', 'utf8'),
        })
      },
    },
  }],
  server,
  preview: server,
})
