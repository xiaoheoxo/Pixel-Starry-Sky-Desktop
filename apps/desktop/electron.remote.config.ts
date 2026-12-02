import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { defineConfig } from 'electron-vite'

export default defineConfig({
  main: {
    // ACP 的 clientInfo 报应用版本（packages/engine/src/acp/connection.ts）
    define: {
      __PIXELSKY_VERSION__: JSON.stringify(JSON.parse(readFileSync(join(__dirname, 'package.json'), 'utf8')).version),
    },
    build: {
      outDir: 'out/remote',
      rollupOptions: {
        input: resolve(__dirname, 'src/main/machines/remote-entry.ts'),
        output: { format: 'cjs', entryFileNames: 'helper.cjs', inlineDynamicImports: true },
      },
    },
  },
})
