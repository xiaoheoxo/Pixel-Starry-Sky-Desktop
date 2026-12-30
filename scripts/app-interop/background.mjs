// apps/app/tool/background_traffic.dart 启动的本机电脑。只用临时配对、公钥和合成记录。
// 真实网关、分页、协议和压缩；模拟引擎和中转。按手机端收发的 WebSocket 消息内容计字节。
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { need, root } from './deps.mjs'

const seconds = Number(process.argv[2])
const merged = process.argv.includes('--merged')
const phones = ['live', 'unwatch', 'release', 'app']
const devices = phones.map((id, i) => ({ id, publicKey: process.argv[i + 3], access: 'act' }))
if (![20, 300].includes(seconds) || devices.some(d => !d.publicKey))
  throw new Error('请由 background_traffic.dart 启动')

// 和 run.mjs 用同一组依赖，只在内存里打包。
const bundle = await need('esbuild').build({
  stdin: {
    resolveDir: root,
    contents: `
      export { MobileGateway } from './apps/desktop/src/main/mobile/gateway.ts'
      export { sessionTail, tailOptions } from './apps/desktop/src/main/core/engine/tail.ts'
      export { generateKeypair, toBase64Url } from './packages/link/src/index.ts'
      export { reduce } from './packages/protocol/src/reduce.ts'
    `,
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  alias: { '@pixelsky/engine': root + '/scripts/app-interop/engine.mjs' },
  banner: {
    js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(import.meta.url)})`,
  },
  write: false,
})
const { MobileGateway, sessionTail, tailOptions, generateKeypair, toBase64Url, reduce } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64')
)

const items = []
for (let turn = 1; turn <= 200; turn++) {
  items.push({ kind: 'user', id: 'u' + turn, createdAt: 1800000000000 + turn, text: `核对第 ${turn} 组测试结果。` })
  for (let i = 1; i <= 3; i++) {
    const id = `t${turn}-${i}`
    items.push({
      kind: 'tool',
      id,
      tool: 'read',
      name: 'Read',
      title: `reports/${id}.log`,
      status: 'completed',
      output: Array.from({ length: 20 }, (_, n) => `${id} case ${n} passed in ${(turn * n + i) % 73} ms`).join('\n'),
    })
  }
  items.push({
    kind: 'assistant',
    id: 'a' + turn,
    text: `第 ${turn} 组共 60 项通过。`,
    status: turn < 200 ? 'completed' : 'running',
  })
}
const record = {
  id: 's',
  title: '核对测试',
  projectId: 'p',
  engine: 'codex',
  updatedAt: 1800000000000,
  archivedAt: null,
}
let snapshot = { record, state: 'running', items, pending: [], queue: [] }
let seq = items.length
const other = ['fail', 'done'].map(id => ({ record: { ...record, id }, state: 'running' }))
const sessions = () => [{ record, state: snapshot.state }, ...other]

const sockets = new Map()
const key = generateKeypair()
const counters = () => Object.fromEntries(phones.map(id => [id, { up: 0, down: 0, ticks: 0, tails: 0, lists: 0 }]))
let traffic = counters()
const gateway = new MobileGateway({
  store: { device: id => devices.find(d => d.id === id), devices, keypair: () => key, touch() {} },
  desktopName: () => '合成电脑',
  changed() {},
  codec: {
    deflate: bytes => new Uint8Array(deflateRawSync(bytes)),
    inflate: (bytes, maxOutputLength) => new Uint8Array(inflateRawSync(bytes, { maxOutputLength })),
  },
  send(phone, frame) {
    traffic[phone].down += frame.length
    sockets.get(phone).send(frame)
  },
  async call(method, args, owner) {
    const count = traffic[owner.slice('mobile:'.length)]
    if (method === 'engine:sessions') {
      count.lists++
      return sessions()
    }
    if (method === 'engine:projects') return [{ id: 'p', name: '合成项目' }]
    if (method === 'engine:openSessionTail' && args[0] === 's') {
      count.tails++
      return sessionTail({ snapshot, seq }, tailOptions(args[1]))
    }
    throw new Error('MOBILE_UNSUPPORTED')
  },
})

const { WebSocketServer } = need('ws')
const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
server.on('connection', (ws, request) => {
  const protocols = (request.headers['sec-websocket-protocol'] ?? '').split(',').map(s => s.trim())
  const id = phones.find(name => protocols.includes('bearer.' + name))
  if (!id || sockets.has(id)) return ws.close()
  sockets.set(id, ws)
  ws.on('message', frame => {
    traffic[id].up += frame.length
    gateway.receive(id, frame)
  })
  ws.send('{"type":"desktop_online"}')
  const tick = setInterval(() => {
    const text = '{"type":"tick"}'
    traffic[id].ticks += Buffer.byteLength(text)
    ws.send(text)
  }, 20000)
  ws.on('close', () => {
    clearInterval(tick)
    sockets.delete(id)
    gateway.phoneLeft(id)
  })
})
await once(server, 'listening')
const report = result => console.log(JSON.stringify(result))
report({ port: server.address().port, key: toBase64Url(key.publicKey) })

function emit(event) {
  snapshot = reduce(snapshot, event)
  gateway.hostEvent('engine:event', [{ kind: 'session', sessionId: 's', seq: ++seq, event }])
}

async function stream() {
  const start = performance.now()
  const steps = seconds * 5
  let deltas = 0
  // 每 200 ms 一组 4 段，让网关自己打包。当前会话中途等审批 4 秒，其余两条会话分别出错、完成。
  for (let i = 1; i <= steps; i++) {
    await delay(Math.max(0, start + i * 200 - performance.now()))
    if (i === steps / 4) {
      emit({
        type: 'approval_request',
        request: { requestId: 'r1', kind: 'command', title: '核对结果', command: 'node --version' },
      })
      emit({ type: 'status', state: 'waiting' })
    } else if (i === steps / 4 + 20) {
      emit({ type: 'approval_resolved', requestId: 'r1' })
      emit({ type: 'status', state: 'running' })
    } else if (i === steps / 2 || i === (steps * 3) / 4) {
      const failed = i === steps / 2
      const s = other[failed ? 0 : 1]
      s.state = 'idle'
      s.record.lastOutcome = failed ? 'failed' : 'completed'
    }
    if ([steps / 4, steps / 4 + 20, steps / 2, (steps * 3) / 4].includes(i)) {
      gateway.hostEvent('engine:event', [{ kind: 'sessions', sessions: sessions() }])
    }
    if (snapshot.state === 'waiting') continue
    // 同一块输出里的增量由 host/events.ts 合并，不同块可以分别送入网关。
    const chunks = Array.from({ length: 4 }, () => `第 ${++deltas} 项通过。`)
    for (const delta of merged ? [chunks.join('')] : chunks) {
      emit({ type: 'item_delta', itemId: 'a200', field: 'text', delta })
    }
  }
  emit({ type: 'item_completed', item: { ...snapshot.items.at(-1), status: 'completed' } })
  return { elapsedMs: performance.now() - start, merged, seq, deltas }
}

try {
  for await (const command of createInterface({ input: process.stdin })) {
    if (command === 'stream') report(await stream())
    else if (command === 'measure') {
      report(traffic)
      traffic = counters()
    } else if (command === 'finish') {
      emit({ type: 'status', state: 'idle' })
      report({ seq })
    } else throw new Error('未知测量指令')
  }
} finally {
  gateway.close()
  for (const ws of sockets.values()) ws.terminate()
  server.close()
}
