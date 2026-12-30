// node scripts/benchmark-residency.mjs <A 工作树> <B 工作树> <scratch 下的报告.json> [--smoke]
// 只测 Node 宿主，分进程、显式 GC。相同的只读输入硬链接给不同 id，不比较操作系统文件缓存或外部引擎。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { linkSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, release, totalmem } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { bundleHost, fixture } from './benchmark-history.mjs'

const script = fileURLToPath(import.meta.url)
const mib = 1024 ** 2
const round = n => Math.round(n * 100) / 100

async function sample(bundle, source, { name, items, sessions, rounds }) {
  const { EngineHost } = await import(pathToFileURL(bundle).href)
  const dataDir = mkdtempSync(join(dirname(bundle), 'host-'))
  const refs = new Set()
  const host = new EngineHost({
    dataDir,
    adapters: {},
    emit: () => {},
    historyReferences: id => (refs.has(id) ? 1 : 0),
    historyBudget: { minIdleMs: 0 },
  })
  function point() {
    globalThis.gc()
    const heapMiB = round(process.memoryUsage().heapUsed / mib)
    return { heapMiB, ...host.memoryStats(), ...host.historyStats?.() }
  }
  const projectId = host.addProject(dataDir).id
  const ids = Array.from({ length: sessions * rounds }, () => {
    const { id } = host.createSession({ projectId })
    linkSync(source, join(dataDir, 'sessions', id, 'items.jsonl'))
    return id
  })
  const open = async id => {
    refs.add(id)
    const start = performance.now()
    await Promise.all([host.prepare(id), host.prepare(id)])
    const count = host.openSession(id).snapshot.items.length
    const ms = round(performance.now() - start)
    assert.equal(count, items)
    refs.delete(id)
    return ms
  }
  const check = id => {
    assert.equal(
      host.item(id, 'c0').output,
      name === 'image' ? 'ok' : '编译输出 line of build log 0123456789\n'.repeat(500),
    )
    if (name === 'image')
      assert.equal(host.item(id, 'u0').attachments[0].dataBase64, Buffer.alloc(15_000, 7).toString('base64'))
  }
  const results = []
  const before = point()
  try {
    for (let r = 0; r < rounds; r++) {
      const opensMs = []
      for (const id of ids.slice(r * sessions, (r + 1) * sessions)) opensMs.push(await open(id))
      const t = performance.now()
      const released = host.trimHistory?.() ?? 0
      const trimMs = round(performance.now() - t)
      const after = point()
      if (host.historyStats) {
        assert(after.releasableBytes <= after.highBytes)
        assert.equal(after.lines, after.items)
      }
      results.push({ opensMs, released, trimMs, after })
    }
    const first = ids[0]
    const reopenMs = await open(first)
    check(first)
    refs.add(first)
    host.releaseIdleProcesses('memory')
    const held = point()
    assert(host.loaded(first))
    refs.delete(first)
    host.releaseIdleProcesses('memory')
    const pressure = point()
    if (host.historyStats) {
      assert.equal(held.runtimes, 1)
      assert.equal(pressure.runtimes, 0)
      assert.equal(pressure.lines, 0)
    }
    check(first)
    const recoveryMs = await open(first)
    check(first)
    return { before, results, reopenMs, held, pressure, recoveryMs, recovered: point() }
  } finally {
    await host.shutdown()
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 })
  }
}

async function run(a, b, output, mode) {
  assert(a && b && output?.endsWith('.json') && (!mode || mode === '--smoke'), '需要两个工作树和一个 .json 报告文件')
  const smoke = mode === '--smoke'
  const dir = mkdtempSync(join(dirname(resolve(output)), 'history-'))
  const report = {
    started: new Date().toISOString(),
    node: process.version,
    os: release(),
    cpu: cpus()[0].model,
    ramMiB: round(totalmem() / mib),
    forceGc: true,
    minIdleMs: 0,
    smoke,
    bundles: {},
    scenarios: {},
  }
  try {
    for (const [key, cwd] of Object.entries({ A: a, B: b }))
      report.bundles[key] = await bundleHost(resolve(cwd), join(dir, key + '.mjs'))
    for (const name of ['sessions', 'command', 'image']) {
      const multi = name === 'sessions'
      const source = join(dir, name + '.jsonl')
      const dataset = {
        name,
        ...fixture(source, name === 'image', smoke ? 1 : multi ? 12 : 300),
        sessions: multi ? 20 : 1,
        rounds: multi ? 3 : 1,
      }
      const rows = []
      report.scenarios[name] = { dataset, rows }
      for (const group of smoke ? ['A', 'B'] : ['noise1', 'noise2', 'A', 'B', 'B', 'A']) {
        const bundle = join(dir, (group === 'B' ? 'B' : 'A') + '.mjs')
        const raw = execFileSync(
          process.execPath,
          ['--expose-gc', script, '--sample', bundle, source, JSON.stringify(dataset)],
          { encoding: 'utf8', timeout: 180_000 },
        )
        const result = JSON.parse(raw)
        rows.push({ group, ...result })
        console.log(
          name,
          group,
          result.results.map(row => row.after.heapMiB),
          result.pressure.heapMiB,
        )
        writeFileSync(output, JSON.stringify(report, null, 2) + '\n')
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}

if (process.argv[2] === '--sample') {
  console.log(JSON.stringify(await sample(process.argv[3], process.argv[4], JSON.parse(process.argv[5]))))
} else await run(...process.argv.slice(2))
