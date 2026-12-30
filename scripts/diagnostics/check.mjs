// node scripts/diagnostics/check.mjs <报告.json> [--smoke]
// 正式配置隔离构建。每组独立 Electron、用户目录和合成历史，空闲与 100 增量/秒各 10 分钟。
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { cpus, release } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { bundleHost, fixture, linkDesktopRuntime } from '../benchmark-history.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')
const app = join(root, 'apps/desktop')
const electron = createRequire(join(app, 'package.json'))('electron')
const [output, mode] = process.argv.slice(2)
assert(output?.endsWith('.json') && (!mode || mode === '--smoke'), '需要 .json 报告路径')
const smoke = mode === '--smoke'
const scratch = join(root, 'scratch')
mkdirSync(scratch, { recursive: true })
const temp = mkdtempSync(join(scratch, new Date().toISOString().slice(0, 10) + '-diagnostics-'))
const out = join(temp, 'out')
const deps = []
try {
  linkDesktopRuntime(app, temp, deps)
  const bundle = join(temp, 'host.mjs')
  const digest = await bundleHost(root, bundle)
  const { EngineHost } = await import(pathToFileURL(bundle).href)
  execFileSync(
    process.execPath,
    [join(app, 'node_modules/electron-vite/bin/electron-vite.js'), 'build', '--outDir', out],
    { cwd: app, stdio: 'pipe', timeout: 180000 },
  )
  const report = { started: new Date().toISOString(), digest, smoke, os: release(), cpu: cpus()[0].model, rows: [] }
  for (const setting of ['off', 'normal', 'profile']) {
    const home = join(temp, setting)
    const profile = join(home, 'profile')
    const dataDir = join(profile, 'engine')
    const project = join(home, 'example')
    mkdirSync(project, { recursive: true })
    for (const dir of ['AppData/Roaming', 'AppData/Local', 'Downloads', 'Desktop', 'Documents'])
      mkdirSync(join(home, dir), { recursive: true })
    const seed = new EngineHost({ dataDir, adapters: {}, emit: () => {} })
    const { id } = seed.createSession({ projectId: seed.addProject(project).id })
    seed.renameSession(id, 'Synthetic')
    await seed.shutdown()
    const source = join(dataDir, 'sessions', id, 'items.jsonl')
    const dataset = fixture(source, false, smoke ? 1 : 24)
    const result = join(home, 'result.json')
    const config = { setting, id, out, result, duration: smoke ? 3000 : 600000, smoke }
    const child = spawnSync(
      electron,
      ['--user-data-dir=' + profile, join(here, 'window.cjs'), JSON.stringify(config)],
      {
        cwd: app,
        windowsHide: true,
        stdio: 'inherit',
        timeout: config.duration * 2 + 120000,
        env: {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          APPDATA: home,
          LOCALAPPDATA: home,
          CODEX_HOME: join(home, '.codex'),
          CLAUDE_CONFIG_DIR: join(home, '.claude'),
          PIXELSKY_USER_DATA: profile,
          ELECTRON_RUN_AS_NODE: undefined,
          ELECTRON_RENDERER_URL: undefined,
          PIXELSKY_DEMO: undefined,
          PIXELSKY_DEBUG_PORT: undefined,
          PIXELSKY_CAPTURE: undefined,
          PIXELSKY_UPDATE_FEED: undefined,
        },
      },
    )
    if (child.error) throw child.error
    assert.equal(child.status, 0, setting)
    const row = JSON.parse(readFileSync(result, 'utf8'))
    assert.equal(row.scenarios.length, 2)
    report.rows.push({ setting, dataset, ...row })
    writeFileSync(output, JSON.stringify(report, null, 2) + '\n')
    console.log(
      setting,
      row.scenarios.map(s => [s.scenario, s.cpuPercent, s.frames, s.input]),
    )
  }
} finally {
  for (const unlink of deps) unlink()
  assert.equal(dirname(realpathSync(temp)), realpathSync(scratch))
  rmSync(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 })
}
