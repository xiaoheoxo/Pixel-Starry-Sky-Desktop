// node scripts/benchmark-history.mjs <A 工作树> <B 工作树> <报告.json> [--smoke]
// 与 packages/engine/test/history-memory.test.ts 使用相同的三条目轮次，固定一次输入供两版共用。
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { cpus, release, totalmem } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { need, root } from './app-interop/deps.mjs'

const MiB = 1024 ** 2
const script = fileURLToPath(import.meta.url)
const round = x => Math.round(x * 1000) / 1000
const hash = data => createHash('sha256').update(data).digest('hex')
const hotCount = 100
const hotWarmup = 10
const timerMs = 5

// Windows 的 pnpm 可能使用相对符号链接。直接联接整个 node_modules 会令其在临时目录内解析到错误的上级。
export function linkDesktopRuntime(app, dir, links) {
  const { dependencies } = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'))
  for (const name of Object.keys(dependencies)) {
    const target = realpathSync(join(app, 'node_modules', name))
    const link = join(dir, 'node_modules', name)
    mkdirSync(dirname(link), { recursive: true })
    symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir')
    links.push(() => unlinkSync(link))
  }
}

export function fixture(file, images, mib) {
  const output = '编译输出 line of build log 0123456789\n'.repeat(500)
  const dataBase64 = Buffer.alloc(15_000, 7).toString('base64')
  const digest = createHash('sha256')
  let bytes = 0,
    turn = 0
  const fd = openSync(file, 'wx')
  try {
    while (bytes < mib * MiB) {
      const items = [
        {
          kind: 'user',
          id: `u${turn}`,
          text: `第 ${turn} 轮`,
          createdAt: turn,
          ...(images
            ? {
                attachments: [
                  {
                    id: `img${turn}`,
                    name: 'shot.png',
                    mediaType: 'image/png',
                    bytes: 15000,
                    width: 100,
                    height: 100,
                    dataBase64,
                  },
                ],
              }
            : {}),
        },
        {
          kind: 'command',
          id: `c${turn}`,
          command: 'pnpm build',
          description: null,
          output: images ? 'ok' : output,
          exitCode: 0,
          status: 'completed',
        },
        { kind: 'assistant', id: `a${turn}`, text: `做完了第 ${turn} 轮`, status: 'completed' },
      ]
      const chunk = Buffer.from(items.map(i => JSON.stringify(i)).join('\n') + '\n')
      digest.update(chunk)
      assert.equal(writeSync(fd, chunk), chunk.length)
      bytes += chunk.length
      turn++
    }
  } finally {
    closeSync(fd)
  }
  return { bytes, items: turn * 3, sha256: digest.digest('hex') }
}

async function sample(bundle, input, expected) {
  const { EngineHost } = await import(pathToFileURL(bundle).href)
  const dir = mkdtempSync(join(dirname(bundle), 'sample-'))
  const project = join(dir, 'project'),
    dataDir = join(dir, 'data')
  mkdirSync(project)
  const create = () => new EngineHost({ dataDir, adapters: {}, emit: () => {} })
  const seed = create()
  const { id } = seed.createSession({ projectId: seed.addProject(project).id })
  await seed.shutdown()
  linkSync(input, join(dataDir, 'sessions', id, 'items.jsonl'))
  const host = create()
  const before = process.memoryUsage()
  const cpu = process.cpuUsage()
  const start = performance.now()
  let last = start,
    gap = 0,
    ticks = 0
  const tick = () => {
    const now = performance.now()
    gap = Math.max(gap, now - last)
    last = now
    ticks++
  }
  const timer = setInterval(tick, timerMs)
  try {
    await host.prepare(id)
    const prepared = performance.now()
    const items = host.openSession(id).snapshot.items.length
    const end = performance.now()
    const cost = process.cpuUsage(cpu)
    const after = process.memoryUsage()
    const peak = process.resourceUsage().maxRSS
    // 包含结束前尚未到下一次定时回调的那一段。
    gap = Math.max(gap, end - last)
    clearInterval(timer)
    assert.equal(items, expected)
    const hotUs = []
    for (let i = -hotWarmup; i < hotCount; i++) {
      const t = performance.now()
      await host.prepare(id)
      const count = host.openSession(id).snapshot.items.length
      const us = (performance.now() - t) * 1000
      assert.equal(count, expected)
      if (i >= 0) hotUs.push(round(us))
    }
    return {
      items,
      ticks,
      prepareMs: round(prepared - start),
      openUs: round((end - prepared) * 1000),
      coldMs: round(end - start),
      maxGapMs: round(gap),
      cpuMs: round((cost.user + cost.system) / 1000),
      heapMiB: round((after.heapUsed - before.heapUsed) / MiB),
      rssMiB: round((after.rss - before.rss) / MiB),
      peakRssMiB: round(peak / 1024),
      hotUs,
    }
  } finally {
    clearInterval(timer)
    await host.shutdown()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const n = sorted.length,
    p = fraction => sorted[Math.ceil(fraction * n) - 1]
  return {
    n,
    p50: round((sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2),
    p95: p(0.95),
    ...(n >= 1000 ? { p99: p(0.99) } : {}),
    worst: sorted.at(-1),
  }
}

function summarize(rows) {
  const groups = ['noise1', 'noise2', 'A', 'B']
  const metrics = ['coldMs', 'prepareMs', 'openUs', 'maxGapMs', 'cpuMs', 'heapMiB', 'rssMiB', 'peakRssMiB', 'hotUs']
  return Object.fromEntries(
    metrics.map(key => {
      const [noise1, noise2, A, B] = groups.map(group =>
        stats(rows.filter(x => x.group === group).flatMap(x => x[key])),
      )
      const difference = Object.fromEntries(
        Object.keys(A)
          .filter(k => k !== 'n')
          .map(k => {
            const noise = round(Math.abs(noise1[k] - noise2[k])),
              delta = round(B[k] - A[k])
            return [
              k,
              { noise, delta, percent: A[k] ? round((delta * 100) / A[k]) : null, aboveNoise: Math.abs(delta) > noise },
            ]
          }),
      )
      return [key, { noise1, noise2, A, B, difference }]
    }),
  )
}

export async function bundleHost(cwd, bundle) {
  const esbuild = need('esbuild')
  await esbuild.build({
    absWorkingDir: cwd,
    entryPoints: ['packages/engine/src/host/index.ts'],
    outfile: bundle,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    minify: true,
    banner: {
      js: "import { createRequire as makeRequire } from 'node:module'; const require = makeRequire(import.meta.url);",
    },
  })
  return hash(readFileSync(bundle))
}

async function benchmark(a, b, output, mode) {
  assert(a && b && output?.endsWith('.json') && (!mode || mode === '--smoke'), '需要两个工作树和一个 .json 报告文件')
  const smoke = mode === '--smoke',
    repeats = smoke ? 1 : 10,
    mib = smoke ? 1 : 300
  const esbuild = need('esbuild')
  const date = new Date().toISOString().slice(0, 10)
  const parent = resolve(root, 'scratch', date + '-priority-fixes')
  mkdirSync(parent, { recursive: true })
  const dir = mkdtempSync(join(parent, 'history-'))
  const report = {
    startedAt: new Date().toISOString(),
    scriptSha256: hash(readFileSync(script)),
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      os: release(),
      cpu: cpus()[0].model.trim(),
      logicalCpus: cpus().length,
      ramMiB: round(totalmem() / MiB),
      esbuild: esbuild.version,
      forceGc: false,
    },
    settings: { smoke, repeats, mib, hotWarmup, hotCount, timerMs, adapters: 0, window: 'none', visibility: 'none' },
    versions: {},
    scenarios: {},
  }
  try {
    for (const [version, path] of Object.entries({ A: a, B: b })) {
      const cwd = resolve(path)
      const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
      const bundle = join(dir, version + '.mjs')
      const bundleSha256 = await bundleHost(cwd, bundle)
      const changes = git('diff', '--binary', 'HEAD', '--', 'packages/engine/src', 'packages/protocol/src')
      report.versions[version] = {
        commit: git('rev-parse', 'HEAD'),
        desktop: JSON.parse(readFileSync(join(cwd, 'apps/desktop/package.json'), 'utf8')).version,
        sourceDiff: changes ? hash(changes) : null,
        bundleSha256,
      }
    }
    for (const name of ['command', 'image']) {
      const input = join(dir, name + '.jsonl')
      const dataset = fixture(input, name === 'image', mib)
      const rows = []
      const run = (group, batch) => {
        const version = group === 'B' || group === 'warmB' ? 'B' : 'A'
        const raw = execFileSync(
          process.execPath,
          [script, '--sample', join(dir, version + '.mjs'), input, String(dataset.items)],
          { encoding: 'utf8', timeout: 120000 },
        )
        const { hotUs, ...metrics } = JSON.parse(raw)
        assert.equal(hotUs.length, hotCount)
        rows.push({ group, batch, ...metrics, hotUs })
      }
      run('warmA', 0)
      run('warmB', 0)
      for (const group of ['noise1', 'noise2']) for (let i = 1; i <= repeats; i++) run(group, i)
      for (let i = 1; i <= repeats; i++) for (const group of i % 2 ? ['A', 'B'] : ['B', 'A']) run(group, i)
      const summary = summarize(rows)
      report.scenarios[name] = {
        dataset,
        summary,
        samples: rows.map(({ hotUs, ...r }) => ({ ...r, hotUs: stats(hotUs) })),
      }
      console.log(name, JSON.stringify(summary.coldMs))
    }
    report.finishedAt = new Date().toISOString()
    writeFileSync(output, JSON.stringify(report, null, 2) + '\n')
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}

if (resolve(process.argv[1]) === script) {
  if (process.argv[2] === '--sample') {
    const result = await sample(process.argv[3], process.argv[4], Number(process.argv[5]))
    console.log(JSON.stringify(result))
  } else await benchmark(...process.argv.slice(2))
}
