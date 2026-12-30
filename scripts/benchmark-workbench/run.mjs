// Windows。两份工作树先分别装好依赖。
// node scripts/benchmark-workbench/run.mjs <A> <B> <报告.json> [--smoke|--extended|--background|--remount]
// 默认 40,002 条、20 轮。单窗两标签、分屏七标签。先 A/A 估噪声，再 AB、BA、AB。
// --extended 追加深色高 DPI 对照及 B 的短历史、50 轮与 402 条全部展开走查。--background 两边都用 B，A 关闭隐藏合并。
// --remount 模拟可用内存只有 1536 MB，双分屏下保活 4 个隐藏标签，反复卸载和重挂。
// Electron 离屏窗口，测编辑器插字和真实标签点击到下一帧后的任务，不代表物理键盘、显示器或系统输入法延迟。
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { cpus, release } from 'node:os'
import { resolve, join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { bundleHost, linkDesktopRuntime } from '../benchmark-history.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const [a, b, output, flag] = process.argv.slice(2)
assert(
  a &&
    b &&
    output?.endsWith('.json') &&
    [undefined, '--smoke', '--extended', '--background', '--remount'].includes(flag),
  '需要 A、B 两个工作树和报告 .json 路径',
)
assert(process.platform === 'win32', '当前隔离环境适用于 Windows')
const scratch = resolve(here, '../../scratch')
mkdirSync(scratch, { recursive: true })
const temp = mkdtempSync(join(scratch, new Date().toISOString().slice(0, 10) + '-workbench-'))
const report = {
  started: new Date().toISOString(),
  os: release(),
  cpu: cpus()[0].model,
  node: process.version,
  flag,
  versions: {},
  rows: [],
}
const persist = () => writeFileSync(output, JSON.stringify(report, null, 2) + '\n')
const smoke = flag === '--smoke'

// 只改临时构建里的截图入口，并取消引擎适配器。保留生产 renderer、preload 和主进程的 IPC。
async function build(side, tree) {
  const cwd = resolve(tree),
    desktop = join(cwd, 'apps', 'desktop'),
    out = join(temp, side, 'out')
  const electron = createRequire(join(desktop, 'package.json'))('electron')
  const bundle = join(temp, side + '.mjs')
  const digest = await bundleHost(cwd, bundle)
  const { EngineHost } = await import(pathToFileURL(bundle))
  execFileSync(
    process.execPath,
    [join(desktop, 'node_modules/electron-vite/bin/electron-vite.js'), 'build', '--outDir', out],
    { cwd: desktop, stdio: 'pipe', timeout: 180000 },
  )
  const main = join(out, 'main/index.js')
  const original = readFileSync(main, 'utf8')
  const code = original
    .replace('if (captureDir) capture(win, captureDir);', 'if (captureDir) global.runWorkBench(win);')
    .replace('const h = new EngineHost({', 'const h = new EngineHost({ adapters: {},')
  assert(
    code.includes('global.runWorkBench(win)') && code.includes('new EngineHost({ adapters: {},'),
    '截图入口或引擎初始化变化，需更新测试夹具',
  )
  writeFileSync(main, code)
  report.versions[side] = { digest, desktop: JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')).version }
  return { EngineHost, electron, main, desktop }
}

async function sample({ EngineHost, electron, main }, { side, mode, theme, size: num, rep, shape, windowTurns }) {
  const split = shape === 'split',
    count = split ? 7 : 2
  const dest = mkdtempSync(join(temp, 'run-'))
  const data = join(dest, 'user-data'),
    project = join(dest, 'project'),
    sessionTemp = join(dest, 'temp')
  for (const path of [
    data,
    project,
    sessionTemp,
    join(dest, 'AppData'),
    join(dest, 'Local'),
    join(dest, 'Documents'),
    join(dest, 'Downloads'),
  ])
    mkdirSync(path)
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(SystemRoot|SystemDrive|windir|ComSpec|PathExt|OS|Processor_Architecture|Number_Of_Processors|ProgramFiles|ProgramFiles\(x86\)|CommonProgramFiles|ProgramData)$/i.test(
        k,
      ),
    ),
  )
  Object.assign(env, {
    PATH: process.env.SystemRoot + '\\System32;' + process.env.SystemRoot,
    HOME: dest,
    USERPROFILE: dest,
    HOMEDRIVE: dest.slice(0, 2),
    HOMEPATH: dest.slice(2),
    LOCALAPPDATA: join(dest, 'Local'),
    APPDATA: join(dest, 'AppData'),
    USERNAME: 'QA',
    TEMP: sessionTemp,
    TMP: sessionTemp,
    PIXELSKY_USER_DATA: data,
    PIXELSKY_CAPTURE: dest,
    CODEX_HOME: join(dest, '.codex'),
    CLAUDE_CONFIG_DIR: join(dest, '.claude'),
    GIT_CEILING_DIRECTORIES: dest,
    GIT_CONFIG_NOSYSTEM: '1',
    TEST_ROOT: dest,
    ELECTRON_NO_ATTACH_CONSOLE: '1',
  })

  const host = new EngineHost({ dataDir: join(data, 'engine'), adapters: {}, emit: () => {} })
  const projectId = host.addProject(project).id
  const ids = []
  for (let i = 0; i < count; i++) {
    const { id } = host.createSession({ projectId, engine: 'codex' })
    host.renameSession(id, '测试标签 ' + (i + 1))
    ids.push(id)
  }
  await host.shutdown()
  const arr = []
  const turns = (num - 2) / 4
  const user = id => ({ kind: 'user', id, text: '第 ' + id + ' 轮，检查构建与工作的结果', createdAt: 1000, turnId: id })
  const detail = [
    '',
    '\n\n~~~ts\nconst 大小 = 20\n~~~',
    '\n\n|列名|版本|\n|---|---|\n|演示|2|',
    '\n\n列表说明\n\n- 输入校验\n- 历史检查',
    '\n\n**结果** 一切正常。欢迎继续输入。',
  ]
  for (let i = 0; i < turns; i++) {
    arr.push(
      user('u' + i),
      {
        id: 'c' + i,
        kind: 'command',
        command: 'pnpm test',
        output: 'ok',
        status: 'completed',
        exitCode: 0,
        description: null,
      },
      {
        id: 'a' + i,
        kind: 'assistant',
        text: '完成了第 ' + i + ' 轮。' + detail[i % detail.length],
        status: 'completed',
      },
      { id: 's' + i, kind: 'turn_stats', usage: { durationMs: 10, models: { model: { input: 100, output: 10 } } } },
    )
  }
  arr.push(user('current'), { id: 'stream', kind: 'assistant', text: '准备接收', status: 'completed' })
  const jsonl = arr.map(x => JSON.stringify(x)).join('\n') + '\n'
  assert.equal(arr.length, num)
  for (const id of ids) writeFileSync(join(data, 'engine', 'sessions', id, 'items.jsonl'), jsonl)
  const leaf = (tabs, id) => ({ type: 'leaf', id, tabs, active: tabs[0] })
  const layout = {
    v: 1,
    focused: 'left',
    root: split
      ? {
          type: 'split',
          id: 'row',
          dir: 'row',
          children: [leaf(ids.slice(0, 4), 'left'), leaf(ids.slice(4), 'right')],
          sizes: [1, 1],
        }
      : leaf(ids, 'left'),
  }

  const cfg = {
    dest,
    ids,
    layout,
    side,
    mode,
    theme,
    size: num,
    rep,
    shape,
    windowTurns,
    scale: theme === 'dark' ? 1.3 : 1,
    main,
  }
  writeFileSync(join(dest, 'config.json'), JSON.stringify(cfg))
  const result = spawnSync(
    electron,
    [
      join(here, 'window.cjs'),
      '--user-data-dir=' + data,
      '--force-device-scale-factor=' + (theme === 'dark' ? 1.5 : 1),
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-features=CalculateNativeWinOcclusion',
      '--no-proxy-server',
      '--disable-background-networking',
    ],
    { cwd: dest, env, windowsHide: true, timeout: 140000, encoding: 'utf8' },
  )

  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stderr?.slice(-1500) || 'Electron 未完成')
  const row = JSON.parse(readFileSync(join(dest, 'report.json'), 'utf8'))
  rmSync(dest, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 })
  return row
}

function stats(values) {
  const sorted = values.sort((a, b) => a - b)
  const at = q => Math.round(sorted[Math.ceil(q * sorted.length) - 1] * 100) / 100
  return { n: sorted.length, p50: at(0.5), p95: at(0.95), worst: at(1) }
}
function summarize() {
  const groups = Map.groupBy(report.rows, row => [row.group, row.shape, row.theme, row.size, row.windowTurns].join('/'))
  report.summary = {}
  for (const [key, rows] of groups) {
    const times = {}
    for (const metric of ['idle', 'stream', 'scroll', 'hot']) {
      if (rows.every(r => r[metric]))
        times[metric] = stats(rows.flatMap(r => r[metric].raw.map(x => (metric === 'hot' ? x.frame : x))))
    }
    const changes = rows.flatMap(r => r.during.changes.filter((_, i) => r.during.mounted[i] === 'kept'))
    const errors = rows.flatMap(r => r.issues)
    report.summary[key] = {
      ...times,
      kept: changes.length,
      hiddenMutations: changes.reduce((a, b) => a + b, 0),
      issues: errors,
    }
  }
}

try {
  const versions = {}
  const deps = []
  try {
    for (const [side, path] of [
      ['A', flag === '--background' ? b : a],
      ['B', b],
    ]) {
      const version = await build(side, path)
      linkDesktopRuntime(version.desktop, join(temp, side), deps)
      versions[side] = version
    }
    async function run(group, rep, shape = 'solo', size = 40002, windowTurns = '20', theme = 'light') {
      const side = group === 'B' ? 'B' : 'A'
      const mode =
        flag === '--remount'
          ? 'remount'
          : smoke
            ? 'smoke'
            : flag === '--background' && side === 'A'
              ? 'background'
              : 'normal'
      const config = { group, rep, shape, size, windowTurns, theme, side, mode }
      console.log('采样', group, rep, shape, size, windowTurns, theme)
      const row = await sample(versions[side], config)
      const checks = {
        composition: row.ime.textOk && row.ime.selected && row.ime.active,
        input: !row.sends && !row.idle.errors.length && !row.stream.errors.length,
        hot: !row.hot?.errors.length,
        kept:
          row.during.mounted.filter(x => x === 'kept').length === (mode === 'remount' ? 4 : shape === 'split' ? 5 : 1),
        stream: row.reveal.results.every(r => r.n === row.pulses.pulses),
        final: row.final.result.every(x => x[1]) && row.final.draft === 1 + 2 * ((smoke ? 12 : 100) + 10),
        initial: Math.abs(row.environment.settled.gap) < 80,
        follow: row.final.result.every(x => Math.abs(x[2]) < 80),
        scroll:
          (mode !== 'remount' || row.scroll.unloaded) &&
          row.scroll.delta > 0 &&
          Math.abs(row.scroll.restore) < 2 &&
          Math.abs(row.scroll.end.gap) < 2,
        modes: !row.mode || (row.mode.chat && row.mode.code && row.rapid.active && row.rapid.text),
      }
      const issues = Object.keys(checks).filter(k => !checks[k])
      report.rows.push({ ...config, ...row, issues })
      summarize()
      persist()
      console.log('流式输入 p95', row.stream.stats.p95, '检查异常', issues)
    }
    if (flag === '--remount') {
      for (const group of ['A', 'B']) await run(group, 1, 'split', 40002, '20', 'dark')
    } else if (smoke) {
      for (const group of ['A', 'B']) await run(group, 1, 'solo', 402)
    } else {
      for (const shape of ['solo', 'split']) {
        for (const [i, group] of ['noise1', 'noise2', 'A', 'B', 'B', 'A', 'A', 'B'].entries())
          await run(group, i + 1, shape)
      }
      if (flag === '--extended') {
        for (const [i, group] of ['A', 'B', 'B', 'A', 'A', 'B'].entries())
          await run(group, i + 1, 'solo', 40002, '20', 'dark')
        await run('B', 1, 'split', 40002, '20', 'dark')
        for (const [size, windowTurns] of [
          [402, '20'],
          [4002, '20'],
          [40002, '50'],
          [402, 'all'],
        ])
          await run('B', 1, 'solo', size, windowTurns)
      }
    }
    report.finished = new Date().toISOString()
    persist()
  } finally {
    for (const unlink of deps) unlink()
  }
} finally {
  assert.equal(dirname(realpathSync(temp)), realpathSync(scratch))
  rmSync(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 })
}
