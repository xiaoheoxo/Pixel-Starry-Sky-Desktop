// node --expose-gc scripts/benchmark-soak.mjs <报告.json> [--smoke]
// 按默认定时器和驻留时长轮转合成会话。与短基准分开，避免把显式 GC 后的存活堆当作系统工作集。
import assert from 'node:assert/strict'
import { linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { bundleHost, fixture } from './benchmark-history.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const [output, mode] = process.argv.slice(2)
assert(output?.endsWith('.json') && (!mode || mode === '--smoke') && globalThis.gc, '需要 --expose-gc 和报告路径')
const smoke = mode === '--smoke'
const duration = smoke ? 3000 : 2 * 60 * 60_000
const interval = smoke ? 80 : 5000
const scratch = join(root, 'scratch')
mkdirSync(scratch, { recursive: true })
const temp = mkdtempSync(join(scratch, new Date().toISOString().slice(0, 10) + '-history-soak-'))
const bundle = join(temp, 'host.mjs')
const refs = new Set()
const rows = []
const report = { node: process.version, started: new Date().toISOString(), duration, interval, smoke, rows }
let host
try {
  report.bundle = await bundleHost(root, bundle)
  const { EngineHost } = await import(pathToFileURL(bundle).href)
  const dataDir = join(temp, 'data')
  host = new EngineHost({ dataDir, adapters: {}, emit: () => {}, historyReferences: id => Number(refs.has(id)) })
  const projectId = host.addProject(temp).id
  const template = [false, true].map(images => {
    const path = join(temp, images ? 'image.jsonl' : 'command.jsonl')
    return { path, ...fixture(path, images, smoke ? 1 : 12) }
  })
  const ids = Array.from({ length: 60 }, (_, i) => {
    const { id } = host.createSession({ projectId })
    const file = template[Number(i % 5 === 4)]
    linkSync(file.path, join(dataDir, 'sessions', id, 'items.jsonl'))
    return { id, items: file.items }
  })
  const start = performance.now()
  const elapsed = () => Math.round(performance.now() - start)
  let n = 0,
    reopenMaxMs = 0,
    last = -Infinity,
    peakHeapMiB = 0
  const point = reason => {
    globalThis.gc()
    const { heapUsed, rss } = process.memoryUsage()
    const stats = host.historyStats()
    assert.equal(stats.items, stats.lines)
    for (const id of refs) assert(host.loaded(id))
    rows.push({
      at: elapsed(),
      reason,
      n,
      reopenMaxMs,
      peakHeapMiB,
      heapMiB: Math.round(heapUsed / 1048576),
      rssMiB: Math.round(rss / 1048576),
      ...stats,
    })
    writeFileSync(output, JSON.stringify(report, null, 2) + '\n')
    last = elapsed()
    peakHeapMiB = reopenMaxMs = 0
  }
  point('start')
  // 先快速浏览 20 个，随后持续打开和回看，保留 3 份窗口引用。
  let pressureAt = duration / 4
  while (elapsed() < duration) {
    const { id, items } = ids[n % ids.length]
    refs.add(id)
    if (refs.size > 3) refs.delete(refs.values().next().value)
    const t = performance.now()
    await Promise.all([host.prepare(id), host.prepare(id)])
    assert.equal(host.openSession(id).snapshot.items.length, items)
    assert.equal(host.item(id, 'c0').output, n % 5 === 4 ? 'ok' : '编译输出 line of build log 0123456789\n'.repeat(500))
    if (n % 5 === 4) assert.equal(host.item(id, 'u0').attachments[0].dataBase64.length, 20000)
    reopenMaxMs = Math.max(reopenMaxMs, Math.round(performance.now() - t))
    peakHeapMiB = Math.max(peakHeapMiB, Math.round(process.memoryUsage().heapUsed / 1048576))
    n++
    if (elapsed() >= pressureAt) {
      point('before-pressure')
      host.releaseIdleProcesses('memory')
      assert.equal(host.memoryStats().runtimes, refs.size)
      point('after-pressure')
      pressureAt += duration / 4
    } else if (n === 20 || elapsed() - last >= 60_000) point('periodic')
    if (n >= 20) await delay(Math.min(interval, Math.max(0, duration - elapsed())))
  }
  point('before-close')
  refs.clear()
  host.releaseIdleProcesses('memory')
  assert.equal(host.memoryStats().runtimes, 0)
  point('released')
  console.log(JSON.stringify(rows.at(-1)))
} finally {
  await host?.shutdown()
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 })
}
