// node scripts/priority-ui/check.mjs [项目根目录]
// 在独立 Electron 实例里用生产 React 核对实际回调和内容。可从同一个脚本验证另一个工作树。
import { strictEqual } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const home = resolve(here, '../..')
const desktop = join(resolve(process.argv[2] ?? home), 'apps/desktop')
const fromApp = createRequire(join(desktop, 'package.json'))
const { build } = await import(pathToFileURL(fromApp.resolve('vite')).href)
const electron = createRequire(join(home, 'apps/desktop/package.json'))('electron')
const scratch = join(home, 'scratch')
mkdirSync(scratch, { recursive: true })
const temp = mkdtempSync(join(scratch, new Date().toISOString().slice(0, 10) + '-priority-ui-'))
try {
  await build({
    root: desktop,
    configFile: false,
    logLevel: 'error',
    resolve: {
      alias: { '@': join(desktop, 'src/renderer/src'), '@pixelsky/protocol': fromApp.resolve('@pixelsky/protocol') },
      dedupe: ['react', 'react-dom'],
    },
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      outDir: temp,
      emptyOutDir: false,
      lib: { entry: join(here, 'scenarios.jsx'), name: 'priorityUI', formats: ['iife'], fileName: () => 'check.js' },
    },
  })
  writeFileSync(
    join(temp, 'index.html'),
    '<!DOCTYPE html><meta charset="utf-8"><div id="root"></div><script src="check.js"></script>',
  )
  const result = spawnSync(
    electron,
    ['--user-data-dir=' + join(temp, 'profile'), join(here, 'window.cjs'), join(temp, 'index.html')],
    {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
      timeout: 60000,
      windowsHide: true,
      stdio: 'inherit',
    },
  )
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
} finally {
  strictEqual(dirname(realpathSync(temp)), realpathSync(scratch), '测试目录不在 scratch 内')
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
