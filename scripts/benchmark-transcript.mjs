// node scripts/benchmark-transcript.mjs <A 工作树> <B 工作树> <报告.json> [--smoke]
// 固定合成历史，只测 reduce、LiveTranscript 的五处派生与展示切片。无 UI、调度和绘制。
import { deepStrictEqual, ok } from 'node:assert'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { cpus, release } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [before, after, report] = process.argv.slice(2)
ok(before && after && report, '需要传入基线工作树、当前工作树和报告路径')
const smoke = process.argv.includes('--smoke')
const runs = smoke ? 1 : 3,
  samples = smoke ? 4 : 100,
  warmups = smoke ? 1 : 30
// 从 A 的源文件抽取原表达式，输入每次都是新 items，原有 useMemo 均需要重新计算。
function baseline(root) {
  const file = join(root, 'src/renderer/src/features/session/live/LiveTranscript.tsx')
  const original = readFileSync(file, 'utf8')
  function section(start, end) {
    const a = original.indexOf(start)
    const b = original.indexOf(end, a + start.length)
    ok(a >= 0 && b > a, '找不到 A 版表达式 ' + start)
    return original.slice(a, b)
  }
  return `
    import {isSubagentWork,reduce} from '@pixelsky/protocol'
    import {turnStarts} from '@/features/session/live/transcriptWindow'
    import {turnRevisions} from '@/features/coding/ai/turnChangesModel'
    import {repeatedModels} from '@/features/session/turnStatsData'
    import {turnWindow} from '@/features/session/live/currentStep'
    export {reduce}
    const useMemo=fn=>fn()
    const NO_ITEMS=[]
    export function derive(snapshot){
      const subagents='box'
      ${section('const starts = useMemo(() => turnStarts', '// 标签卸载过再挂载')}
      ${section('const revisions = useMemo(() => turnRevisions', 'const replies =')}
      ${section('const shownAll = snapshot?.items', '// 正在压缩时')}
      return {starts,ends,repeats,revisions,last,turn:turnWindow(visible,snapshot.turnId)}
    }`
}

const optimized = `
  import {reduceSession as reduce} from '@/features/engine/itemStream'
  import {transcriptHistory,lastVisible,visibleTurn} from '@/features/session/live/transcriptHistory'
  export {reduce}
  export function derive(snapshot){
    const {items,turnId}=snapshot
    return {...transcriptHistory(items),last:lastVisible(items,true),turn:visibleTurn(items,turnId,true)}
  }`

async function load(folder, base) {
  const root = resolve(folder, 'apps/desktop')
  const require = createRequire(join(root, 'package.json'))
  const { build } = await import(pathToFileURL(require.resolve('vite')).href)
  const entry = resolve(root, 'benchmark-entry.ts').replaceAll('\\', '/')
  const code =
    (base ? baseline(root) : optimized) +
    `
    import {startIndex,initialHidden} from '@/features/session/live/transcriptWindow'
    export function shown(items,starts,size){
      const start=startIndex(starts,initialHidden(starts.length,size))
      return start>0?items.slice(start):items
    }`
  const result = await build({
    root,
    configFile: false,
    logLevel: 'error',
    plugins: [
      {
        name: 'benchmark-entry',
        enforce: 'pre',
        resolveId: id => (id.endsWith('benchmark-entry.ts') ? entry : null),
        load: id => (id.endsWith('benchmark-entry.ts') ? code : null),
      },
    ],
    resolve: { alias: { '@': join(root, 'src/renderer/src') } },
    build: { write: false, minify: false, target: 'esnext', lib: { entry, formats: ['es'] } },
  })
  const bundle = Array.isArray(result) ? result[0] : result
  const output = bundle.output.filter(o => o.type === 'chunk')
  ok(output.length === 1, '基准需要单个内存模块')
  return import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'))
}
function fixture(rounds) {
  const items = []
  const user = id => ({ kind: 'user', id, text: id, createdAt: 1000, turnId: id })
  for (let i = 0; i < rounds; i++)
    items.push(
      user('u' + i),
      { id: 'c' + i, kind: 'command', command: 'pnpm test', output: 'ok', status: 'completed', exitCode: 0 },
      { id: 'a' + i, kind: 'assistant', text: 'done', status: 'completed' },
      { id: 's' + i, kind: 'turn_stats', usage: { durationMs: 10, models: { model: { input: 100, output: 10 } } } },
    )
  items.push(user('current'), { id: 'stream', kind: 'assistant', text: '', status: 'running' })
  return { items, turnId: 'current' }
}
const delta = { type: 'item_delta', itemId: 'stream', field: 'text', delta: '字' }
const units = { A: await load(before, true), B: await load(after, false) }
const ms = (s, e) => Math.round((e - s) * 1e6) / 1e6
const percentile = (list, q) => [...list].sort((a, b) => a - b)[Math.ceil(q * list.length) - 1]
const median = list => percentile(list, 0.5)
const p95 = list => percentile(list, 0.95)

function measure(rounds, size) {
  const state = { A: fixture(rounds), B: fixture(rounds) }
  const raw = { A: [], B: [] }
  const result = {}
  const read = side => {
    const unit = units[side]
    const t0 = performance.now()
    const next = unit.reduce(state[side], delta)
    const t1 = performance.now()
    const view = unit.derive(next)
    const t2 = performance.now()
    const shown = unit.shown(next.items, view.starts, size)
    const t3 = performance.now()
    result[side] = { view, shown }
    state[side] = next
    return [ms(t0, t1), ms(t1, t2), ms(t2, t3)]
  }
  for (let i = -warmups; i < samples; i++) {
    for (const side of i % 2 ? ['A', 'B'] : ['B', 'A']) {
      const elapsed = read(side)
      if (i >= 0) raw[side].push(elapsed)
    }
    if (i === -warmups || i === samples - 1) deepStrictEqual(result.A, result.B)
  }
  const summary = {}
  for (const side of ['A', 'B']) {
    summary[side] = [0, 1, 2].map(n => {
      const values = raw[side].map(row => row[n])
      return { median: median(values), p95: p95(values), max: Math.max(...values) }
    })
  }
  return { shown: result.A.shown.length, summary, raw }
}

const data = {
  cpu: cpus()[0].model,
  platform: process.platform,
  release: release(),
  node: process.version,
  runs,
  samples,
  warmups,
  columnsMs: ['reduce', 'derive', 'slice'],
  scenarios: [],
}
for (const rounds of [100, 1000, 10000])
  for (const size of [20, 50, null]) {
    const trials = Array.from({ length: runs }, () => measure(rounds, size))
    const p = side => median(trials.map(t => t.summary[side][1].p95))
    const summary = {
      items: rounds * 4 + 2,
      size,
      shown: trials[0].shown,
      aP95: p('A'),
      bP95: p('B'),
      reduction: 1 - p('B') / p('A'),
    }
    data.scenarios.push({ ...summary, trials })
    console.log(JSON.stringify(summary))
  }
writeFileSync(report, JSON.stringify(data) + '\n')
