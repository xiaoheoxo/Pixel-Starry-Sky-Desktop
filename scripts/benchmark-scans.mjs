// node scripts/benchmark-scans.mjs <A 工作树> <B 工作树> <报告.json>
// T5 为独立 Node 进程内的消息调度探针，审批/停止由 Worker 模拟。T6 按 readSync 实际返回的字节统计。
// 只读两个工作树内的代码，用全新临时目录生成日志、工作区和约 300 MiB 的会话（与 benchmark-history 同构）。
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { createHash } from 'node:crypto'
import { cpus, release, totalmem } from 'node:os'

import fs, { appendFileSync, writeFileSync, mkdirSync, mkdtempSync, linkSync, rmSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { Worker } from 'node:worker_threads'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { strict as assert } from 'node:assert'

const here = fileURLToPath(import.meta.url),
  root = dirname(dirname(here))
const args = process.argv.slice(2)
const childRun = args[0] === '--sample'
const round = n => Math.round(n * 1000) / 1000
function tempDir() {
  assert(args.length === 3 && args[2].endsWith('.json'), '需要两个工作树和一个 .json 报告文件')
  const scratch = dirname(resolve(args[2]))
  mkdirSync(scratch, { recursive: true })
  return mkdtempSync(join(scratch, new Date().toISOString().slice(0, 10) + '-scans-'))
}
const esbuild = createRequire(join(root, 'packages/extension-cli/package.json'))('esbuild')
const dir = childRun ? args[1] : tempDir()
function fixture(file) {
  const output = '编译输出 line of build log 0123456789\n'.repeat(500)
  const digest = createHash('sha256')
  let bytes = 0,
    turn = 0
  const fd = fs.openSync(file, 'wx')
  try {
    while (bytes < 300 * 1024 ** 2) {
      const chunk = Buffer.from(
        [
          { kind: 'user', id: 'u' + turn, text: '第 ' + turn + ' 轮', createdAt: turn },
          {
            kind: 'command',
            id: 'c' + turn,
            command: 'pnpm build',
            description: null,
            output,
            exitCode: 0,
            status: 'completed',
          },
          { kind: 'assistant', id: 'a' + turn, text: '做完了第 ' + turn + ' 轮', status: 'completed' },
        ]
          .map(item => JSON.stringify(item))
          .join('\n') + '\n',
      )
      digest.update(chunk)
      assert.equal(fs.writeSync(fd, chunk), chunk.length)
      bytes += chunk.length
      turn++
    }
  } finally {
    fs.closeSync(fd)
  }
  return { bytes, items: turn * 3, sha256: digest.digest('hex') }
}
const data = join(dir, 'history.jsonl'),
  source = join(dir, 'sample.jsonl')
const thread = '01a14092-744d-7183-a67e-8a03c58f3578',
  child = '01a14092-744d-7183-a67e-8a03c58f3579'
const parent =
  JSON.stringify({
    type: 'event_msg',
    payload: {
      type: 'item_completed',
      item: { type: 'SubAgentActivity', kind: 'started', id: 's1', agent_thread_id: child, model: 'gpt-x' },
    },
  }) + '\n'
const row =
  JSON.stringify({
    timestamp: '2026-12-01T00:00:00.000Z',
    type: 'response_item',
    payload: { type: 'function_call_output', output: 'x'.repeat(8018) },
  }) + '\n'
const counts = { input_tokens: 100, output_tokens: 5, cached_input_tokens: 10, cache_write_input_tokens: 5 }
const token =
  JSON.stringify({
    timestamp: '2026-12-01T00:00:02.000Z',
    type: 'event_msg',
    payload: { type: 'token_count', info: { total_token_usage: counts, last_token_usage: counts } },
  }) + '\n'
function stats(v) {
  const a = [...v].sort((a, b) => a - b),
    n = a.length
  const p = q => a[Math.ceil(q * n) - 1]
  return { n, p50: p(0.5), p95: p(0.95), ...(n >= 1000 ? { p99: p(0.99) } : {}), max: a.at(-1) }
}
function setup(label) {
  const home = mkdtempSync(join(dir, label + '-'))
  const childDir = join(home, 'sessions', '2026', '12', '27')
  mkdirSync(childDir, { recursive: true })
  const file = join(childDir, 'rollout-' + child + '.jsonl')
  writeFileSync(join(childDir, 'rollout-' + thread + '.jsonl'), parent)
  fs.copyFileSync(source, file)
  return { file, home }
}
async function benchmark(label, mode, expected) {
  let bytes = 0
  const read = fs.readSync
  fs.readSync = (...args) => {
    const n = read(...args)
    bytes += n
    return n
  }
  syncBuiltinESMExports()
  const api = await import(pathToFileURL(join(dir, label + '.mjs')).href)
  const scan = api.loadCodexSubagentUsageAsync ?? api.loadCodexSubagentUsage
  if (mode === 'T6') {
    const rows = []
    for (let i = 0; i < 11; i++) {
      const { file, home } = setup(label)
      const run = async () => {
        const b = bytes,
          t = performance.now()
        const usage = (await scan(home, thread))[child]
        const duration = performance.now() - t
        assert.equal(usage.input, 85)
        assert.equal(usage.last.ms, 2000)
        return { ms: round(duration), bytes: bytes - b }
      }
      const cold = await run(),
        hit = await run()
      appendFileSync(file, '{}\n')
      const append = await run()
      rows.push({ cold, hit, append })
      rmSync(home, { force: true, recursive: true })
    }
    assert.equal(rows[0].cold.bytes, Buffer.byteLength(parent) + fs.statSync(source).size)
    return { warmup: rows.shift(), rows, stats: api.codexScanStats?.() }
  }
  const { EngineHost } = await import(pathToFileURL(join(dir, label + 'host.mjs')).href)
  const { home } = setup(label)
  const ref = { projectId: 'test' },
    root = join(home, 'root'),
    extra = join(home, 'extra'),
    dataDir = join(home, 'data')
  mkdirSync(root)
  mkdirSync(extra)
  writeFileSync(join(root, 'ok.ts'), 'ok:\n')
  writeFileSync(join(extra, 'trap.ts'), 'ok:\n' + 'a'.repeat(150))
  const files = new api.WorkspaceFiles(ref => ({
    ref,
    path: root,
    name: 'root',
    folders: [{ path: extra, name: 'extra' }],
  }))
  const create = () => new EngineHost({ dataDir, adapters: {}, emit: () => {} })
  const seed = create()
  const { id } = seed.createSession({ projectId: seed.addProject(root).id })
  await seed.shutdown()
  linkSync(data, join(dataDir, 'sessions', id, 'items.jsonl'))
  const host = create()
  const worker = new Worker(
    "const {parentPort}=require('node:worker_threads');let i=0;parentPort.postMessage(null);setInterval(()=>parentPort.postMessage({kind:i++%2?'stop':'approve',time:performance.now()}),12)",
    { eval: true },
  )
  await new Promise(r => worker.once('message', r))
  const latency = { stop: [], approve: [] },
    gaps = []
  worker.on('message', m => latency[m.kind].push(round(performance.now() - m.time)))
  const controller = new AbortController()
  const start = performance.now()
  let last = start,
    request = 0,
    cancelTime = 0
  const tick = () => {
    const now = performance.now()
    gaps.push(round(Math.max(0, now - last - 5)))
    last = now
  }
  const timer = setInterval(tick, 5)
  const cancelTimer =
    mode === 'cancel'
      ? setTimeout(() => {
          cancelTime = performance.now() - start
          controller.abort()
        }, 250)
      : null
  const query = { regex: true, text: '(\\w+\\s?)+:' }
  const grep = files.grep(ref, query, controller.signal).then(result => {
    request = performance.now() - start
    return result
  })
  const history = host
    .prepare(id)
    .then(() => ({ count: host.openSession(id).snapshot.items.length, ms: round(performance.now() - start) }))
  const logs = Promise.all([scan(home, thread), scan(home, thread)]).then(([x, y]) => {
    assert.deepEqual(x, y)
    assert.equal(x[child].input, 85)
    return round(performance.now() - start)
  })
  const [result, opened, logMs] = await Promise.all([grep, history, logs])
  assert.equal(opened.count, Number(expected))
  await delay(90)
  clearInterval(timer)
  if (cancelTimer) clearTimeout(cancelTimer)
  await worker.terminate()
  const summary = {
    label,
    mode,
    matched: result.matches.length,
    partial: result.partial,
    truncated: result.truncated,
    cancelled: !!result.cancelled,
    searchMs: round(request),
    cancelAtMs: round(cancelTime),
    deliveredBeforeAbort: cancelTime > 0 && request < cancelTime,
    cancelToResultMs: cancelTime && request >= cancelTime ? round(request - cancelTime) : null,
    opened,
    logMs,
    gaps,
    latency,
    stats: api.codexScanStats?.(),
    grep: api.grepStats?.(),
  }
  await host.shutdown()
  rmSync(home, { force: true, recursive: true, maxRetries: 5 })
  return summary
}

async function main() {
  const [a, b, output] = args.map(arg => resolve(arg))
  const history = fixture(data)
  writeFileSync(source, row.repeat(Math.floor((65 * 1024 ** 2 - token.length) / row.length)) + token)
  for (const [label, cwd] of [
    ['A', a],
    ['B', b],
  ]) {
    const opts = {
      absWorkingDir: cwd,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      minify: true,
      banner: {
        js: "import { createRequire as makeRequire } from 'node:module';const require=makeRequire(import.meta.url);",
      },
    }
    await esbuild.build({
      ...opts,
      entryPoints: ['packages/engine/src/host/index.ts'],
      outfile: join(dir, label + 'host.mjs'),
    })
    await esbuild.build({
      ...opts,
      stdin: {
        contents:
          "export * from './packages/engine/src/codex/runs'; export * from './apps/desktop/src/main/core/workspace-grep';export { WorkspaceFiles } from './apps/desktop/src/main/core/workspace-files'",
        resolveDir: cwd,
      },
      outfile: join(dir, label + '.mjs'),
    })
  }
  const report = {
    node: process.version,
    esbuild: esbuild.version,
    platform: process.platform,
    os: release(),
    cpu: cpus()[0]?.model,
    totalmem: totalmem(),
    parentBytes: Buffer.byteLength(parent),
    childBytes: fs.statSync(source).size,
    history,
    T6: {},
    T5: [],
  }
  const sample = (label, mode) =>
    JSON.parse(
      execFileSync(process.execPath, [here, '--sample', dir, label, mode, String(history.items)], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30000,
        env: { ...process.env, GIT_CEILING_DIRECTORIES: dir },
      }),
    )
  for (const label of ['A', 'B']) {
    const rows = (report.T6[label] = sample(label, 'T6'))
    rows.ms = Object.fromEntries(['cold', 'hit', 'append'].map(k => [k, stats(rows.rows.map(r => r[k].ms))]))
    console.log(label, rows.rows[0], rows.ms)
    writeFileSync(output, JSON.stringify(report))
  }
  for (const mode of ['timeout', 'timeout', 'timeout', 'timeout', 'cancel', 'cancel', 'cancel']) {
    for (const label of ['A', 'B']) {
      const row = sample(label, mode)
      report.T5.push(row)
      console.log(mode, label, row.searchMs, row.opened, row.logMs, stats(row.gaps), row.matched, row.cancelToResultMs)
      writeFileSync(output, JSON.stringify(report))
    }
  }
  report.summary = {}
  for (const label of ['A', 'B']) {
    const rows = report.T5.filter(r => r.label === label)
    report.summary[label] = {
      gaps: stats(rows.flatMap(r => r.gaps)),
      approve: stats(rows.flatMap(r => r.latency.approve)),
      stop: stats(rows.flatMap(r => r.latency.stop)),
    }
  }
  writeFileSync(output, JSON.stringify(report))
  console.log(report.summary)
}

if (childRun) console.log(JSON.stringify(await benchmark(...args.slice(2))))
else
  try {
    await main()
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
