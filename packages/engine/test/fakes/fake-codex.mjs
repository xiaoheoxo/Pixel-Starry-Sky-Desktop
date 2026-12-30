import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import readline from 'node:readline'
import agnesHook from '../../assets/agnes-dispatch/hooks/route.cjs'
// 模型目录要用的两种模式（debug models、实测默认提示词）：命中时这个模块不往下执行
import './fake-codex-catalog.mjs'
if (process.env.FAKE_CODEX_ARGV)
  appendFileSync(process.env.FAKE_CODEX_ARGV, JSON.stringify(process.argv.slice(2)) + '\n')
// codex logout：马上退出（账号额度测试用，确认退出登录后关掉只读进程）
if (process.argv[2] === 'logout') process.exit(0)
// 像真的 codex 一样拒绝不认识的参数（测试用 --fake-bad-arg）：stderr 报错后退出
if (process.argv.includes('--fake-bad-arg')) {
  process.stderr.write(
    "\x1b[1m\x1b[31merror:\x1b[0m unexpected argument '--fake-bad-arg' found\n\nUsage: codex app-server [OPTIONS]\n",
  )
  process.exit(2)
}
// 模拟不认得 default_mode_request_user_input 开关的 Codex（以后改名 / 去掉）：带了开关就起不来
if (process.env.FAKE_CODEX_REJECT_ASK && process.argv.includes('features.default_mode_request_user_input=true')) {
  process.stderr.write("error: unknown feature 'default_mode_request_user_input'\n")
  process.exit(2)
}
/** 攒着一起写：FAKE_CODEX_GOAL_GAP=0 时「一轮结束」和「目标接着开的下一轮」在同一个数据块里到 */
let batching = null
let visualizeReady = false
const out = value =>
  batching ? batching.push(JSON.stringify(value)) : process.stdout.write(JSON.stringify(value) + '\n')
const emit = (method, params) => out({ method, params })
const lockedThread = id => {
  const value = process.env.FAKE_CODEX_LOCKED
  // 第一次恢复才报占用，避免用定时器猜测 app-server 的启动耗时。
  if (value === 'once') {
    delete process.env.FAKE_CODEX_LOCKED
    return true
  }
  return !!value && (value === '1' || value === '*' || value.split(',').includes(id))
}
/**
 * FAKE_CODEX_LOCK_DIR：像真 Codex 一样的线程写入锁，跨进程生效。加载线程时写 <dir>/<id>.pid，
 * 别的活着的进程已经写了就报 active writer；进程退出时删掉自己的（真 Codex 退出即放锁）
 */
const lockDir = process.env.FAKE_CODEX_LOCK_DIR
const holdThread = id => {
  if (!lockDir || !id) return true
  const file = join(lockDir, id + '.pid')
  if (existsSync(file)) {
    const pid = Number(readFileSync(file, 'utf8'))
    if (pid !== process.pid) {
      try {
        process.kill(pid, 0)
        return false
      } catch {
        // 写锁的进程已经不在了
      }
    }
  }
  mkdirSync(lockDir, { recursive: true })
  writeFileSync(file, String(process.pid))
  return true
}
process.on('exit', () => {
  if (!lockDir || !existsSync(lockDir)) return
  for (const name of readdirSync(lockDir))
    try {
      if (Number(readFileSync(join(lockDir, name), 'utf8')) === process.pid) rmSync(join(lockDir, name))
    } catch {
      // 别的进程刚删掉
    }
})
/** 测试通过创建这个文件打开「恢复线程失败」开关：thread/resume 报错，thread/start 给新线程 id */
const resumeFails = () =>
  !!process.env.FAKE_CODEX_RESUME_FAIL_FILE && existsSync(process.env.FAKE_CODEX_RESUME_FAIL_FILE)
/**
 * FAKE_CODEX_PROVIDER_LOCK：和真 Codex 0.169 一样线程绑死开它时的 provider，thread/resume 换 provider 报错，
 * thread/fork 可以换（docs/codex-engine.md §15）。要配合 FAKE_CODEX_STATE_DIR，各线程的 provider 记在 providers.json
 */
const providerLock = !!process.env.FAKE_CODEX_PROVIDER_LOCK
const providersFile = process.env.FAKE_CODEX_STATE_DIR ? join(process.env.FAKE_CODEX_STATE_DIR, 'providers.json') : null
function threadProviders() {
  try {
    return JSON.parse(readFileSync(providersFile, 'utf8'))
  } catch {
    return {}
  }
}
function bindProvider(id, provider) {
  if (!providerLock || !providersFile) return
  writeFileSync(providersFile, JSON.stringify({ ...threadProviders(), [id]: provider ?? 'openai' }))
}
/**
 * 线程的轮次（回退 / 分叉测试用）：每个线程记 [{ id, clientId, content }]。
 * FAKE_CODEX_STATE_DIR 指向目录时落盘（threads.json），新进程能读到旧进程的线程；不设则只在本进程内存里。
 */
const stateFile = process.env.FAKE_CODEX_STATE_DIR ? join(process.env.FAKE_CODEX_STATE_DIR, 'threads.json') : null
let threads = {}
function loadThreads() {
  if (!stateFile) return
  try {
    threads = JSON.parse(readFileSync(stateFile, 'utf8'))
  } catch {
    threads = {}
  }
}
/** 临时分叉（ephemeral）出来的线程：只在本进程里，不落盘（真 Codex 不写 rollout） */
const ephemeral = new Set()
/** 输入预测分叉出的线程（不进 threads、不顶替主线程） */
const predictForks = new Set()
function saveThreads() {
  if (!stateFile) return
  mkdirSync(process.env.FAKE_CODEX_STATE_DIR, { recursive: true })
  writeFileSync(
    stateFile,
    JSON.stringify(Object.fromEntries(Object.entries(threads).filter(([id]) => !ephemeral.has(id)))),
  )
}
/**
 * 线程的元数据（thread/list、thread/read 用）：FAKE_CODEX_STATE_DIR/meta.json，
 * { 线程 id: { cwd, source, originator, name, preview, updatedAt, model, modelProvider, gitBranch, historyMode,
 * ephemeral?, parentThreadId?, path?, archived?, createdAt? } }；没有的字段按真 Codex 的形状补默认值。
 * 只读：测试在起进程前写好
 */
function loadMeta() {
  if (!process.env.FAKE_CODEX_STATE_DIR) return {}
  try {
    return JSON.parse(readFileSync(join(process.env.FAKE_CODEX_STATE_DIR, 'meta.json'), 'utf8'))
  } catch {
    return {}
  }
}
const textOf = content =>
  (Array.isArray(content) ? content : [])
    .filter(i => i.type === 'text')
    .map(i => i.text)
    .join('\n')
/**
 * 一轮的 Turn 对象；items 没给时只有一条 userMessage。view：full / summary（第一条用户消息和最后一条回复）/ notLoaded。
 * 形状和真 Codex 0.163.0 一致（实测）：summary 和 full 视图里 userMessage 的字段都是 type、id、clientId、content，
 * clientId 是发送方传的 clientUserMessageId（像素星空发的轮次有，终端里发的是 null）
 */
function turnObject(t, view) {
  const all = t.items ?? [{ type: 'userMessage', id: 'u-' + t.id, clientId: t.clientId ?? null, content: t.content }]
  let items = all
  if (view === 'notLoaded') items = []
  else if (view !== 'full') {
    const user = all.find(i => i.type === 'userMessage')
    const reply = [...all].reverse().find(i => i.type === 'agentMessage')
    items = [user, reply].filter(Boolean)
  }
  return {
    id: t.id,
    rootTurnId: null,
    items,
    itemsView: view === 'full' || view === 'notLoaded' ? view : 'summary',
    status: t.status ?? 'completed',
    error: t.error ?? null,
    startedAt: t.startedAt ?? null,
    completedAt: t.completedAt ?? null,
    durationMs: null,
  }
}
function threadObject(id, meta, list) {
  const first = list?.[0]
  const firstText = first ? textOf((first.items?.find(i => i.type === 'userMessage') ?? first).content) : ''
  return {
    id,
    sessionId: id,
    forkedFromId: meta.forkedFromId ?? null,
    parentThreadId: meta.parentThreadId ?? null,
    preview: meta.preview ?? firstText,
    ephemeral: !!meta.ephemeral,
    historyMode: meta.historyMode ?? 'paginated',
    modelProvider: meta.modelProvider ?? 'fake',
    model: meta.model ?? 'fake-codex',
    reasoningEffort: null,
    createdAt: meta.createdAt ?? meta.updatedAt ?? 0,
    updatedAt: meta.updatedAt ?? 0,
    status: { type: 'notLoaded' },
    path: meta.path ?? null,
    cwd: meta.cwd ?? process.cwd(),
    cliVersion: '0.160.1',
    originator: meta.originator ?? 'codex_cli_rs',
    source: meta.source ?? 'cli',
    gitInfo: meta.gitBranch ? { sha: null, branch: meta.gitBranch, originUrl: null } : null,
    name: meta.name ?? null,
    turns: [],
  }
}
const sourceKind = source => (typeof source === 'string' ? source : source?.subAgent ? 'subAgent' : 'unknown')
/** 记一轮：把 turn-N 的编号接在已有轮次之后，多个进程之间不重号 */
function recordTurn(clientId, content) {
  loadThreads()
  for (const list of Object.values(threads))
    for (const t of list) next = Math.max(next, Number(String(t.id).replace(/^turn-/, '')) || 0)
  const id = 'turn-' + ++next
  ;(threads[thread] ??= []).push({ id, clientId: clientId ?? null, content })
  saveThreads()
  return id
}
const rpcError = (m, message) => out({ id: m.id, error: { code: -32000, message } })
const readEnvFile = name =>
  process.env[name] && existsSync(process.env[name]) ? readFileSync(process.env[name], 'utf8') : ''
let initialized = false,
  thread = 'fake-thread',
  turn = null,
  next = 0,
  total = 0,
  pending = null
let approvalQueue = [],
  approvalIndex = 0
/** 协作模式像真 Codex 一样沿用到下一次 turn/start 带新的；Default 模式要开了开发中开关模型才有 request_user_input */
let collaborationMode = 'default'
/**
 * 目标模式（thread/goal/*，docs/ui/codex-goal.md）：目标是 active、没有进行中的轮次时自己开一轮接着做，
 * 做满 FAKE_CODEX_GOAL_TURNS 轮（默认 2）标完成；每轮 FAKE_CODEX_GOAL_TURN_MS 毫秒（默认 60）。
 * 中断时进行中的目标改成暂停（和真 Codex 一样）。FAKE_CODEX_NO_GOALS：像旧版一样不认识这组方法。
 * FAKE_CODEX_GOAL_FILE：目标存进这个文件，下一个进程接着用（像真 Codex 存在 state 库里）
 */
const goalFile = process.env.FAKE_CODEX_GOAL_FILE
let goal = goalFile && existsSync(goalFile) ? JSON.parse(readFileSync(goalFile, 'utf8')) : null,
  goalTurns = 0
const saveGoal = () => goalFile && writeFileSync(goalFile, JSON.stringify(goal))
const emitGoal = () => {
  saveGoal()
  emit('thread/goal/updated', { threadId: thread, turnId: turn?.id ?? null, goal })
}
function continueGoal() {
  if (!goal || goal.status !== 'active' || turn) return
  const id = 'goal-turn-' + ++next
  turn = { id, item: 'goal-msg-' + next, text: '继续目标：' + goal.objective, timer: null, slow: false }
  emit('turn/started', { threadId: thread, turn: { id, status: 'inProgress' } })
  const current = turn
  current.timer = setTimeout(
    () => {
      if (turn !== current) return
      goalTurns++
      goal.tokensUsed += 110
      if (goalTurns >= Number(process.env.FAKE_CODEX_GOAL_TURNS || 2)) {
        goal.status = 'complete'
        emitGoal()
      }
      finish()
    },
    Number(process.env.FAKE_CODEX_GOAL_TURN_MS || 60),
  )
}
const defaultModeAsk = process.argv.includes('features.default_mode_request_user_input=true')
/** thread/start、thread/resume 报的实际模型 / 推理强度 / 协作模式（FAKE_CODEX_RESUME_COLLAB 是 JSON，只有 resume 报）；不设就不报，和真 Codex 没配置时一样 */
const threadReport = resume => ({
  ...(process.env.FAKE_CODEX_THREAD_MODEL ? { model: process.env.FAKE_CODEX_THREAD_MODEL } : {}),
  ...(process.env.FAKE_CODEX_THREAD_EFFORT ? { reasoningEffort: process.env.FAKE_CODEX_THREAD_EFFORT } : {}),
  ...(resume && process.env.FAKE_CODEX_RESUME_COLLAB
    ? { collaborationMode: JSON.parse(process.env.FAKE_CODEX_RESUME_COLLAB) }
    : {}),
})
/** FAKE_CODEX_RATE_UPDATE：账号额度的滚动更新（account/rateLimits/updated，params.rateLimits 是这个 JSON，不带 threadId）；线程启动后、每轮开始时、每轮结束后（会话已空闲）各发一条 */
const rateUpdate = idle => {
  const json = (idle && process.env.FAKE_CODEX_RATE_UPDATE_IDLE) || process.env.FAKE_CODEX_RATE_UPDATE
  if (json) emit('account/rateLimits/updated', { rateLimits: JSON.parse(json) })
}
function nextApproval() {
  const request = approvalQueue[approvalIndex++]
  if (!request) return finish()
  out({
    id: 'approval-' + approvalIndex,
    method: request.method,
    params: { threadId: thread, turnId: turn.id, ...request.params },
  })
}
const models = [
  {
    id: 'fake-codex',
    model: 'fake-codex',
    displayName: 'Fake Codex',
    supportedReasoningEfforts: ['low', 'high', 'ultra', 'persistent', 'future-effort'].map(reasoningEffort => ({
      reasoningEffort,
    })),
    defaultReasoningEffort: 'high',
    inputModalities: ['text', 'image'],
    isDefault: true,
    serviceTiers: [
      { id: 'priority', name: 'Fast', description: '2x speed, increased usage' },
      ...(process.env.FAKE_CODEX_ULTRAFAST ? [{ id: 'ultrafast', name: 'Ultrafast', description: '8x usage' }] : []),
    ],
  },
  {
    id: 'fake-plain',
    model: 'fake-plain',
    displayName: 'Fake Plain',
    supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
    defaultReasoningEffort: 'high',
    inputModalities: ['text'],
    isDefault: false,
  },
]
let children = 0
let dispatchTurn = null
/** 子智能体线程的累计用量（和真 Codex 0.169 一样单独报，不在主线程里） */
function childUsage(threadId, input, output) {
  emit('thread/tokenUsage/updated', {
    threadId,
    turnId: 'child-turn',
    tokenUsage: {
      total: {
        inputTokens: input,
        cachedInputTokens: 0,
        cacheWriteInputTokens: 0,
        outputTokens: output,
        totalTokens: input + output,
      },
      last: { inputTokens: input, cachedInputTokens: 0, outputTokens: output, totalTokens: input + output },
    },
  })
}
function finish(status = 'completed') {
  if (!turn) return
  const together = process.env.FAKE_CODEX_GOAL_GAP === '0' && goal?.status === 'active' && !batching
  if (together) batching = []
  const current = turn
  turn = null
  clearTimeout(current.timer)
  // FAKE_CODEX_CHILD：这一轮派一个子智能体（线程 child-<轮次>），一轮里报一次用量，一轮结束后再报一次
  const child = process.env.FAKE_CODEX_CHILD ? `child-${++children}` : null
  if (child) {
    emit('item/completed', {
      threadId: thread,
      turnId: current.id,
      item: {
        type: 'collabAgentToolCall',
        id: `spawn-${child}`,
        tool: 'spawn_agent',
        status: 'completed',
        receiverThreadIds: [child],
        model: 'gpt-sub',
        prompt: 'look',
        agentsStates: {},
      },
    })
    // 子线程恢复时补报的历史：还没动静，不算
    childUsage(child, 9000, 900)
    emit('item/completed', {
      threadId: child,
      turnId: 'child-turn',
      item: { type: 'agentMessage', id: `msg-${child}`, text: 'sub' },
    })
    childUsage(child, 10000, 1100)
  }
  emit('item/completed', {
    threadId: thread,
    turnId: current.id,
    item: { type: 'agentMessage', id: current.item, text: current.text },
  })
  if (process.env.FAKE_CODEX_REPEATED_USAGE) {
    total += 100
    const last = { inputTokens: 100, cachedInputTokens: 50, outputTokens: 10, totalTokens: 110 }
    const tokenUsage = { total: last, last }
    emit('thread/tokenUsage/updated', { threadId: thread, turnId: current.id, tokenUsage })
    emit('thread/tokenUsage/updated', { threadId: thread, turnId: current.id, tokenUsage })
  }
  total += 100
  emit('thread/tokenUsage/updated', {
    threadId: thread,
    turnId: current.id,
    tokenUsage: {
      total: {
        inputTokens: total,
        cachedInputTokens: total / 2,
        cacheWriteInputTokens: 0,
        outputTokens: total / 10,
        totalTokens: total * 1.1,
      },
      last: { inputTokens: 100, cachedInputTokens: 50, outputTokens: 10, totalTokens: 110 },
      modelContextWindow: 128000,
    },
  })
  emit('turn/completed', { threadId: thread, turn: { id: current.id, status, error: null } })
  if (child) setTimeout(() => childUsage(child, 10500, 1200), 20)
  if (together) {
    continueGoal()
    const lines = batching
    batching = null
    process.stdout.write(lines.join('\n') + '\n')
  } else if (goal?.status === 'active') setTimeout(continueGoal, 10)
  // 一轮结束之后（会话已空闲）再来一条账号额度更新；FAKE_CODEX_RATE_UPDATE_IDLE 给了就发它
  rateUpdate(true)
}
function response(message, result) {
  out({ id: message.id, result })
}
readline.createInterface({ input: process.stdin }).on('line', line => {
  let m
  try {
    m = JSON.parse(line)
  } catch {
    return
  }
  if (process.env.FAKE_CODEX_LOG) appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify(m) + '\n')
  if (m.result && String(m.id).startsWith('approval-')) {
    if (m.result.decision === 'decline' || m.result.decision === 'cancel') finish('interrupted')
    else nextApproval()
    return
  }
  if (m.result && m.id === 'ask') {
    pending = null
    finish('completed')
    return
  }
  if (m.result && m.id === 'approve') {
    pending = null
    finish(m.result.decision === 'decline' ? 'interrupted' : 'completed')
    return
  }
  const p = m.params ?? {}
  if (m.method === 'initialize') {
    initialized = true
    response(m, { userAgent: 'fake codex 0.160.1' })
    return
  }
  if (m.method === 'initialized') return
  if (!initialized) {
    out({ id: m.id, error: { code: -32000, message: 'Not initialized' } })
    return
  }
  switch (m.method) {
    case 'account/rateLimits/read':
      // FAKE_CODEX_RATE_LIMITS：回包的 JSON（账号额度，docs/ui/account-quota.md）；FAKE_CODEX_RATE_LIMITS_ERROR 回错误；都不设回 fixtures 里的样本
      if (process.env.FAKE_CODEX_RATE_LIMITS_ERROR) rpcError(m, process.env.FAKE_CODEX_RATE_LIMITS_ERROR)
      else
        response(
          m,
          process.env.FAKE_CODEX_RATE_LIMITS
            ? JSON.parse(process.env.FAKE_CODEX_RATE_LIMITS)
            : JSON.parse(readFileSync(new URL('../fixtures/codex-rate-limits.json', import.meta.url), 'utf8')),
        )
      break
    case 'account/read':
      // FAKE_CODEX_ACCOUNT_ERROR：读账号报错（连 ChatGPT 超时）
      if (process.env.FAKE_CODEX_ACCOUNT_ERROR) {
        rpcError(m, process.env.FAKE_CODEX_ACCOUNT_ERROR)
        break
      }
      response(
        m,
        process.env.FAKE_CODEX_ACCOUNT
          ? JSON.parse(process.env.FAKE_CODEX_ACCOUNT)
          : { account: { type: 'apiKey' }, requiresOpenaiAuth: true },
      )
      break
    case 'hooks/list':
      response(m, {
        data: [
          {
            hooks: process.env.FAKE_AGNES_DISPATCH_TRUSTED
              ? [
                  {
                    source: 'plugin',
                    pluginId: 'pixelsky-agnes-dispatch@pixelsky-agnes-builtin',
                    eventName: 'preToolUse',
                    matcher: '^(collaboration[.:]?)?(spawn_agent|Agent)$',
                    enabled: true,
                    trustStatus: 'trusted',
                  },
                ]
              : [],
          },
        ],
      })
      break
    case 'model/list':
      response(m, { data: models, nextCursor: null })
      break
    case 'config/read':
      response(m, {
        config: {
          ...(process.env.FAKE_CODEX_NO_MODEL ? {} : { model: 'fake-codex' }),
          model_provider: process.env.FAKE_CODEX_PROVIDER ?? 'fake',
          developer_instructions: p.cwd ? process.env.FAKE_CODEX_PROJECT_INSTRUCTIONS : undefined,
          windows: { sandbox: 'elevated' },
          ...(process.env.FAKE_CODEX_ADVISOR
            ? {
                web_search: process.env.FAKE_CODEX_ADVISOR === 'tools-unsafe' ? 'live' : 'disabled',
                mcp_servers:
                  process.env.FAKE_CODEX_ADVISOR === 'mcp'
                    ? {
                        'test-connector': {
                          enabled: !process.argv.includes('mcp_servers.test-connector.enabled=false'),
                        },
                      }
                    : {},
                features: Object.fromEntries(
                  process.argv.flatMap(arg => {
                    const feature = /^features\.(\w+)=false$/.exec(arg)
                    return feature ? [[feature[1], false]] : []
                  }),
                ),
              }
            : {}),
          ...(process.env.FAKE_CODEX_REVIEWER ? { approvals_reviewer: process.env.FAKE_CODEX_REVIEWER } : {}),
        },
        // includeLayers 时：命令行 -c 在 sessionFlags 层；FAKE_CODEX_USER_ASK 模拟用户 config.toml 里也开了同一个功能
        ...(p.includeLayers
          ? {
              layers: [
                {
                  name: { type: 'sessionFlags' },
                  config: defaultModeAsk ? { features: { default_mode_request_user_input: true } } : {},
                },
                {
                  name: { type: 'user', file: 'config.toml' },
                  config: process.env.FAKE_CODEX_USER_ASK
                    ? { features: { default_mode_request_user_input: true } }
                    : {},
                },
              ],
            }
          : {}),
      })
      break
    case 'configRequirements/read':
      response(m, { requirements: null })
      break
    case 'skills/list': {
      const visualize = process.env.FAKE_CODEX_VISUALIZE
      const delayed = visualize === 'delayed' && !visualizeReady
      response(m, {
        data: [
          {
            cwd: process.cwd(),
            skills: [
              { name: 'probe-skill', description: 'Original skill', path: process.cwd() + '/SKILL.md', enabled: true },
              ...(visualize && !delayed
                ? [
                    {
                      name: 'visualize:visualize',
                      path: process.cwd() + '/visualize/SKILL.md',
                      enabled: visualize !== 'disabled',
                    },
                  ]
                : []),
            ],
          },
        ],
      })
      if (delayed)
        setTimeout(() => {
          visualizeReady = true
          emit('skills/changed', {})
        }, 60)
      break
    }
    case 'thread/start':
    case 'thread/resume':
      if (p.ephemeral && process.env.FAKE_CODEX_PREDICTION_THREAD === 'reject') {
        rpcError(m, 'unknown field ephemeral')
        break
      }
      // FAKE_CODEX_ROUTING_FAIL_FILE：文件里的数字是还要报几次路由超时，新进程也接着数
      if (m.method === 'thread/start' && Number(readEnvFile('FAKE_CODEX_ROUTING_FAIL_FILE')) > 0) {
        writeFileSync(
          process.env.FAKE_CODEX_ROUTING_FAIL_FILE,
          String(Number(readEnvFile('FAKE_CODEX_ROUTING_FAIL_FILE')) - 1),
        )
        rpcError(m, 'workspace routing discovery timed out')
        break
      }
      // FAKE_CODEX_LOCKED：另一个进程正写着这个线程（终端里的 codex）。逗号分隔的线程 id；'1' 或 '*' 是所有线程
      if (m.method === 'thread/resume' && (lockedThread(p.threadId) || !holdThread(p.threadId))) {
        out({ id: m.id, error: { code: -32000, message: 'thread ' + p.threadId + ' already has an active writer' } })
        break
      }
      if (m.method === 'thread/resume' && resumeFails()) {
        out({ id: m.id, error: { code: -32000, message: 'thread not found: ' + p.threadId } })
        break
      }
      if (m.method === 'thread/resume' && providerLock) {
        const bound = threadProviders()[p.threadId]
        if (bound && p.modelProvider && bound !== p.modelProvider) {
          rpcError(
            m,
            `failed to load configuration: Cannot change this thread's model provider from \`${bound}\` to \`${p.modelProvider}\` on resume.`,
          )
          break
        }
      }
      loadThreads()
      if (m.method === 'thread/resume' && stateFile && !threads[p.threadId]) {
        rpcError(m, 'thread not found: ' + p.threadId)
        break
      }
      if (m.method === 'thread/start' && stateFile) {
        // 开了落盘时每个新线程一个新 id，测试能分清「接着原线程」和「开了新线程」
        const n = Object.keys(threads).length
        thread = process.env.FAKE_CODEX_UUID_THREADS ? randomUUID() : n ? 'fake-thread-' + (n + 1) : 'fake-thread'
        threads[thread] = []
        saveThreads()
        bindProvider(thread, p.modelProvider)
      } else thread = p.threadId ?? (resumeFails() ? 'fake-thread-new' : 'fake-thread')
      if (m.method === 'thread/start') holdThread(thread)
      response(m, {
        thread: {
          id: thread,
          turns: [],
          ...(p.ephemeral &&
          (process.env.FAKE_CODEX_PREDICTION_THREAD === 'confirmed' ||
            (process.env.FAKE_CODEX_ADVISOR && process.env.FAKE_CODEX_ADVISOR !== 'missing'))
            ? { ephemeral: true }
            : {}),
        },
        ...threadReport(m.method === 'thread/resume'),
        ...(process.env.FAKE_CODEX_ADVISOR
          ? {
              approvalPolicy: p.approvalPolicy,
              activePermissionProfile: {
                id: process.env.FAKE_CODEX_ADVISOR === 'wrong-profile' ? ':read-only' : p.permissions,
              },
              sandbox: { type: 'readOnly', networkAccess: process.env.FAKE_CODEX_ADVISOR === 'network' },
              modelProvider: process.env.FAKE_CODEX_ADVISOR === 'wrong-provider' ? 'other' : p.modelProvider,
            }
          : {}),
      })
      // 和真 Codex 一样：接上线程时把目标现状推一遍（thread goal resume snapshot）
      if (m.method === 'thread/resume' && goal) emitGoal()
      rateUpdate()
      break
    case 'thread/fork': {
      // 输入预测（docs/ui/codex-input-prediction.md）：和真 Codex 0.167 一样，预测模式不能带配置覆盖，
      // 分叉出的线程不顶替主线程；FAKE_CODEX_NO_PREDICTION 模拟不认这个参数（像素星空应退回普通分叉）
      if (
        p.experimentalPredictionMode ||
        (p.ephemeral && p.approvalPolicy === 'never' && process.env.FAKE_CODEX_PREDICT_LOG)
      ) {
        if (p.experimentalPredictionMode && process.env.FAKE_CODEX_NO_PREDICTION) {
          rpcError(m, 'unknown field `experimentalPredictionMode`')
          break
        }
        if (p.experimentalPredictionMode && (p.model || p.sandbox || p.approvalPolicy || p.cwd)) {
          rpcError(m, '`experimentalPredictionMode` cannot be combined with configuration overrides')
          break
        }
        const fork = 'fake-predict-' + ++next
        predictForks.add(fork)
        if (process.env.FAKE_CODEX_PREDICT_LOG)
          appendFileSync(process.env.FAKE_CODEX_PREDICT_LOG, JSON.stringify({ fork: p }) + '\n')
        response(m, { thread: { id: fork, turns: [] }, model: 'fake-codex' })
        break
      }
      loadThreads()
      const source = threads[p.threadId]
      const at = p.lastTurnId ? source?.findIndex(t => t.id === p.lastTurnId) : source ? source.length - 1 : -1
      // 线程找不到（FAKE_CODEX_RESUME_FAIL_FILE）时分叉也找不到
      if (!source || at < 0 || (resumeFails() && !p.ephemeral)) {
        rpcError(m, 'cannot fork: ' + p.threadId + ' @ ' + p.lastTurnId)
        break
      }
      // 真 Codex 0.166：临时分叉不带 excludeTurns 会被拒绝
      if (p.ephemeral && !p.excludeTurns) {
        rpcError(m, 'ephemeral paginated thread/fork requires excludeTurns: true')
        break
      }
      thread = process.env.FAKE_CODEX_UUID_THREADS ? randomUUID() : 'fake-fork-' + (Object.keys(threads).length + 1)
      if (p.ephemeral) ephemeral.add(thread)
      threads[thread] = source.slice(0, at + 1)
      saveThreads()
      if (!p.ephemeral) bindProvider(thread, p.modelProvider)
      response(m, { thread: { id: thread, turns: [] }, model: 'fake-codex' })
      break
    }
    case 'thread/revert': {
      loadThreads()
      const list = threads[p.threadId]
      const at = list ? list.findIndex(t => t.id === p.beforeTurnId) : -1
      if (at < 0) {
        rpcError(m, 'turn not found: ' + p.beforeTurnId)
        break
      }
      threads[p.threadId] = list.slice(0, at)
      saveThreads()
      response(m, { thread: { id: p.threadId, turns: [] } })
      break
    }
    case 'thread/turns/list': {
      loadThreads()
      const list = threads[p.threadId]
      if (!list) {
        if (loadMeta()[p.threadId]) {
          response(m, { data: [], nextCursor: null, backwardsCursor: null })
          break
        }
        out({ id: m.id, error: { code: -32600, message: 'thread not loaded: ' + p.threadId } })
        break
      }
      // 真 Codex：sortDirection 默认 desc、itemsView 默认 summary、游标不透明（这里是已翻过的轮数）。
      // 没传 limit 时按 FAKE_CODEX_PAGE 或一页读完
      const size = Number(p.limit) || Number(process.env.FAKE_CODEX_PAGE) || list.length || 1
      const start = Number(p.cursor) || 0
      const ordered = p.sortDirection === 'asc' ? list : [...list].reverse()
      const page = ordered.slice(start, start + size)
      response(m, {
        data: page.map(t => turnObject(t, p.itemsView)),
        nextCursor: start + size < list.length ? String(start + size) : null,
        backwardsCursor: null,
      })
      break
    }
    case 'thread/list': {
      const meta = loadMeta()
      loadThreads()
      const providers = Array.isArray(p.modelProviders) ? p.modelProviders : ['fake']
      const kinds = Array.isArray(p.sourceKinds) && p.sourceKinds.length ? p.sourceKinds : ['cli', 'vscode']
      const cwds = p.cwd == null ? null : Array.isArray(p.cwd) ? p.cwd : [p.cwd]
      const rows = Object.entries(meta)
        .filter(([, t]) => !providers.length || providers.includes(t.modelProvider ?? 'fake'))
        .filter(([, t]) => kinds.includes(sourceKind(t.source ?? 'cli')))
        .filter(([, t]) => !!t.archived === (p.archived === true))
        .filter(([, t]) => !cwds || cwds.includes(t.cwd))
        .sort((a, b) => (b[1].updatedAt ?? 0) - (a[1].updatedAt ?? 0) || (a[0] < b[0] ? -1 : 1))
      if (p.sortDirection === 'asc') rows.reverse()
      const size = Number(p.limit) || rows.length || 1
      const start = Number(p.cursor) || 0
      response(m, {
        data: rows.slice(start, start + size).map(([id, t]) => threadObject(id, t, threads[id])),
        nextCursor: start + size < rows.length ? String(start + size) : null,
        backwardsCursor: null,
      })
      break
    }
    case 'thread/read': {
      const meta = loadMeta()
      loadThreads()
      if (!meta[p.threadId] && !threads[p.threadId]) {
        out({ id: m.id, error: { code: -32600, message: 'thread not loaded: ' + p.threadId } })
        break
      }
      const list = threads[p.threadId]
      const thread = threadObject(p.threadId, meta[p.threadId] ?? {}, list)
      if (p.includeTurns) thread.turns = (list ?? []).map(t => turnObject(t, 'full'))
      if (providerLock && threadProviders()[p.threadId]) thread.modelProvider = threadProviders()[p.threadId]
      response(m, { thread })
      break
    }
    case 'thread/approveGuardianDeniedAction':
      response(m, {})
      break
    case 'turn/start': {
      if (process.env.FAKE_CODEX_ADVISOR && (!p.permissions || p.sandboxPolicy)) {
        rpcError(
          m,
          'Invalid request: readOnly.access is no longer supported; use permissionProfile for restricted reads',
        )
        break
      }
      if (predictForks.has(p.threadId)) {
        // 预测这一轮：回一句（FAKE_CODEX_PREDICTION，可以是空的），FAKE_CODEX_PREDICT_MS 之后结束
        const fork = p.threadId,
          pid = 'predict-turn-' + ++next
        if (process.env.FAKE_CODEX_PREDICT_LOG)
          appendFileSync(process.env.FAKE_CODEX_PREDICT_LOG, JSON.stringify({ turn: p }) + '\n')
        response(m, { turn: { id: pid, status: 'inProgress' } })
        emit('turn/started', { threadId: fork, turn: { id: pid, status: 'inProgress' } })
        setTimeout(
          () => {
            if (!predictForks.has(fork)) return
            const text = process.env.FAKE_CODEX_PREDICTION ?? '下一步：跑一遍测试'
            emit('item/completed', {
              threadId: fork,
              turnId: pid,
              item: { type: 'agentMessage', id: 'pm-' + pid, text },
            })
            emit('turn/completed', { threadId: fork, turn: { id: pid, status: 'completed', error: null } })
          },
          Number(process.env.FAKE_CODEX_PREDICT_MS ?? 30),
        )
        break
      }
      // 测试创建这个文件让下一次 turn/start 被拒绝（一次性）：模拟 Codex 回错，这一轮没开成
      if (process.env.FAKE_CODEX_TURN_FAIL_FILE && existsSync(process.env.FAKE_CODEX_TURN_FAIL_FILE)) {
        rmSync(process.env.FAKE_CODEX_TURN_FAIL_FILE)
        rpcError(m, 'turn rejected')
        break
      }
      const id = recordTurn(p.clientUserMessageId, p.input),
        text = p.input
          .filter(i => i.type === 'text')
          .map(i => i.text)
          .join('\n')
      if (text.includes('延迟')) {
        // turn/start 的响应晚到：期间不推送任何通知，模拟开轮途中就点了停止
        turn = { id, item: 'msg-' + next, text: '收到：' + text, timer: null, slow: false }
        setTimeout(() => {
          emit('turn/started', { threadId: thread, turn: { id, status: 'inProgress' } })
          response(m, { turn: { id, status: 'inProgress' } })
        }, 400)
        break
      }
      if (process.env.FAKE_AGNES_DISPATCH_TRUSTED && text === 'test native delegation') {
        turn = { id, item: 'msg-' + next, text: '', timer: null, slow: false }
        emit('turn/started', { threadId: thread, turn: { id, status: 'inProgress' } })
        response(m, { turn: { id, status: 'inProgress' } })
        const input = { fork_turns: 'none', model: 'fake-codex', message: 'Review the tiny parser only' }
        agnesHook
          .beforeDispatch(
            {
              hook_event_name: 'PreToolUse',
              tool_name: 'spawn_agent',
              session_id: thread,
              turn_id: id,
              tool_input: input,
            },
            process.env,
          )
          .then(result => {
            if (!turn || turn.id !== id) return
            const hook = result.hookSpecificOutput
            const accepted = hook?.permissionDecision === 'allow' ? hook.updatedInput : input
            const child = 'native-dispatch-' + id
            emit('item/started', {
              threadId: thread,
              turnId: id,
              item: {
                id: 'spawn-' + id,
                type: 'subAgentActivity',
                kind: 'started',
                agentThreadId: child,
                model: accepted.model,
              },
            })
            emit('item/started', {
              threadId: child,
              turnId: id,
              item: {
                id: 'child-task-' + id,
                type: 'userMessage',
                content: [{ type: 'text', text: accepted.message }],
              },
            })
            turn.text = 'dispatch decision: ' + accepted.model
            finish('completed')
          })
          .catch(() => finish('failed'))
        break
      }
      // 缓停：收到 turn/interrupt 后约 1 秒才回 interrupted，且不会自己结束
      turn = { id, item: 'msg-' + next, text: '收到：' + text, timer: null, slow: text.includes('缓停') }
      emit('turn/started', { threadId: thread, turn: { id, status: 'inProgress' } })
      if (process.env.FAKE_CODEX_ACROSS_TURNS) {
        const item = { type: 'subAgentActivity', agentThreadId: 'child-a', agentPath: '/root/a' }
        if (!dispatchTurn) {
          dispatchTurn = id
          emit('item/completed', { threadId: thread, turnId: id, item: { ...item, kind: 'started', id: 'spawn-a' } })
        } else {
          emit('item/completed', {
            threadId: 'child-a',
            turnId: 'child-turn',
            item: { type: 'commandExecution', id: 'cmd' },
          })
          // 完成事件带派发那轮的 id，主线程已经在跑下一轮
          emit('item/completed', {
            threadId: thread,
            turnId: dispatchTurn,
            item: { ...item, kind: 'completed', id: 'done-a' },
          })
        }
      }
      if (process.env.FAKE_CODEX_IMAGE_PATH) {
        const item = { type: 'imageView', id: 'view-image-' + next, path: process.env.FAKE_CODEX_IMAGE_PATH }
        emit('item/started', { threadId: thread, turnId: id, item })
        emit('item/completed', { threadId: thread, turnId: id, item })
      }
      emit('item/started', {
        threadId: thread,
        turnId: id,
        item: { type: 'userMessage', id: 'u-' + next, clientId: p.clientUserMessageId, content: p.input },
      })
      if (text.includes('换模型')) {
        // 被换了模型，接着断线重连一次，然后照常回复
        emit('model/rerouted', {
          threadId: thread,
          turnId: id,
          fromModel: 'fake-codex',
          toModel: 'fake-codex-safe',
          reason: 'highRiskCyberActivity',
        })
        emit('error', {
          threadId: thread,
          turnId: id,
          willRetry: true,
          error: {
            message: 'Reconnecting... 1/5',
            additionalDetails: 'stream disconnected before completion: error decoding response body',
            codexErrorInfo: null,
          },
        })
      }
      emit('item/started', { threadId: thread, turnId: id, item: { type: 'agentMessage', id: turn.item, text: '' } })
      emit('item/agentMessage/delta', { threadId: thread, turnId: id, itemId: turn.item, delta: turn.text })
      response(m, { turn: { id, status: 'inProgress' } })
      rateUpdate()
      if (text.includes('拦下')) {
        // 自动审核：和真 Codex 0.166.0 的事件顺序一样（docs/ui/codex-auto-review.md）
        const item = { type: 'commandExecution', id: 'review-cmd', command: 'rm -rf cache', status: 'inProgress' }
        const base = { threadId: thread, turnId: id, reviewId: 'r1', targetItemId: item.id, startedAtMs: 1 }
        const action = { type: 'command', source: 'unifiedExec', command: item.command, cwd: 'x' }
        emit('item/started', { threadId: thread, turnId: id, item })
        emit('item/autoApprovalReview/started', {
          ...base,
          action,
          review: { status: 'inProgress', riskLevel: null, userAuthorization: null, rationale: null },
        })
        emit('guardianWarning', { threadId: thread, message: 'Automatic approval review denied (risk: high)' })
        emit('item/autoApprovalReview/completed', {
          ...base,
          action,
          completedAtMs: 2,
          decisionSource: 'agent',
          review: { status: 'denied', riskLevel: 'high', userAuthorization: 'low', rationale: '会删掉缓存' },
        })
        emit('item/completed', { threadId: thread, turnId: id, item: { ...item, status: 'declined' } })
        if (text.includes('连续')) {
          // 连续被拒：先警告，再按 interrupted 结束（不是用户停的）
          emit('guardianWarning', {
            threadId: thread,
            message:
              'Automatic approval review rejected too many approval requests for this turn; interrupting the turn.',
          })
          const current = turn
          turn = null
          emit('turn/completed', { threadId: thread, turn: { id: current.id, status: 'interrupted', error: null } })
          return
        }
      }
      if (text.includes('警告')) {
        // 用户 config.toml 引起的警告（每轮都发）和一条真正的警告；不带线程和轮次，和真 Codex 一样
        emit('warning', {
          message:
            'Codex is ignoring 2 unrecognized configuration settings. Check for typos or deprecated settings.\n' +
            '  user (C:\\Users\\x\\.codex\\config.toml): `disable_response_storage` is ignored.',
        })
        emit('warning', {
          message:
            'Under-development features enabled: local_thread_store_compaction. To suppress this warning, set `suppress_unstable_features_warning = true`.',
        })
        emit('warning', { message: 'Model metadata for `fake-model` not found.' })
      }
      if (process.env.FAKE_CODEX_ASK_WARNING) {
        // 开关带来的警告，和真 Codex 一样只在功能真开着时才报；换行开头、旧版 Codex 不认得开关等写法见各取值
        const kind = process.env.FAKE_CODEX_ASK_WARNING,
          tail = ' Under-development features are incomplete and may behave unpredictably.'
        if (kind === 'ignored') {
          if (defaultModeAsk)
            emit('warning', {
              message:
                'Codex is ignoring 1 unrecognized configuration setting. Check for typos or deprecated settings.\n' +
                '  session-flags: `features.default_mode_request_user_input` is ignored.',
            })
        } else if (kind === 'ignored-mixed') {
          if (defaultModeAsk)
            emit('warning', {
              message:
                'Codex is ignoring 2 unrecognized configuration settings. Check for typos or deprecated settings.\n' +
                '  session-flags: `features.default_mode_request_user_input` is ignored.\n' +
                '  user (config.toml): `disable_response_storage` is ignored.',
            })
        } else if (defaultModeAsk || process.env.FAKE_CODEX_USER_ASK)
          emit('warning', {
            message:
              (kind === 'features-newline' ? '\n' : '') +
              'Under-development features enabled: default_mode_request_user_input.' +
              tail,
          })
      }
      if (text.includes('崩溃')) {
        process.exit(3)
        return
      }
      if (text.includes('被拦截')) {
        // Cloudflare 拦下：Codex 会一口气重连 5 次再失败；像素星空应在第一次就让它停手（turn/interrupt）
        const html =
          '<html><head></head><body>blocked</body></html>, url: https://chatgpt.com/backend-api/codex/responses, cf-ray: abc123-HKG'
        const err = n => ({
          message: `Reconnecting... ${n}/5`,
          additionalDetails: `unexpected status 403 Forbidden: ${html}`,
          codexErrorInfo: { responseStreamConnectionFailed: { httpStatusCode: 403 } },
        })
        emit('error', { threadId: thread, turnId: id, willRetry: true, error: err(1) })
        const current = turn
        setTimeout(() => {
          if (turn !== current) return
          for (let n = 2; n <= 5; n++) emit('error', { threadId: thread, turnId: id, willRetry: true, error: err(n) })
          turn = null
          emit('turn/completed', {
            threadId: thread,
            turn: { id: current.id, status: 'failed', error: { message: `unexpected status 403 Forbidden: ${html}` } },
          })
        }, 300)
        return
      }
      if (text.includes('额度用完')) {
        const current = turn
        turn = null
        emit('turn/completed', {
          threadId: thread,
          turn: {
            id: current.id,
            status: 'failed',
            error: { message: "You've hit your usage limit.", codexErrorInfo: 'usageLimitExceeded' },
          },
        })
        return
      }
      if (text.includes('重连')) {
        const err = n => ({
          message: `Reconnecting... ${n}/2`,
          additionalDetails:
            'stream disconnected before completion: error sending request for url (https://api.example.test/v1/responses)',
          codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 502 } },
        })
        emit('error', { threadId: thread, turnId: id, willRetry: true, error: err(1) })
        emit('error', { threadId: thread, turnId: id, willRetry: true, error: err(2) })
        const current = turn
        turn = null
        emit('turn/completed', {
          threadId: thread,
          turn: {
            id: current.id,
            status: 'failed',
            error: {
              message: 'exceeded retry limit, last status: 502 Bad Gateway',
              additionalDetails: 'upstream connect error',
              codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 502 } },
            },
          },
        })
        return
      }
      if (p.collaborationMode?.mode) collaborationMode = p.collaborationMode.mode
      if (text.includes('提问') && (collaborationMode === 'plan' || defaultModeAsk)) {
        // 计划协作模式下模型才有 request_user_input；开了 default_mode_request_user_input 时 Default 模式也有
        pending = 'ask'
        out({
          id: 'ask',
          method: 'item/tool/requestUserInput',
          params: {
            threadId: thread,
            turnId: id,
            itemId: 'ask-1',
            questions: [
              {
                id: 'scope',
                header: '范围',
                question: '先做哪一批？',
                isOther: true,
                options: [
                  { label: '只做收尾（推荐）', description: '行为问题单列' },
                  { label: '先补测试', description: '确认后修复' },
                ],
              },
            ],
          },
        })
        return
      }
      if (text.includes('连续审批')) {
        approvalQueue = [
          { method: 'item/commandExecution/requestApproval', params: { command: 'echo first' } },
          {
            method: 'item/commandExecution/requestApproval',
            params: { command: 'npm test', threadId: 'fake-sub-thread', turnId: 'sub-turn' },
          },
          { method: 'item/fileChange/requestApproval', params: { changes: [] } },
          { method: 'item/permissions/requestApproval', params: { permissions: { network: { enabled: true } } } },
          {
            method: 'item/tool/requestUserInput',
            params: {
              questions: [{ id: 'choice', question: 'Choose a name', header: '', options: [], isOther: true }],
            },
          },
          {
            method: 'mcpServer/elicitation/request',
            params: { serverName: 'test', requestedSchema: { type: 'object' } },
          },
        ]
        approvalIndex = 0
        nextApproval()
        return
      }
      if (text.includes('子智能体审批')) {
        // 子智能体在自己的线程和轮次里请求审批
        pending = 'approve'
        out({
          id: 'approve',
          method: 'item/commandExecution/requestApproval',
          params: { threadId: 'fake-sub-thread', turnId: 'sub-turn-1', itemId: 'sub-cmd', command: 'npm test' },
        })
        return
      }
      if (text.includes('审批')) {
        pending = 'approve'
        out({
          id: 'approve',
          method: 'item/commandExecution/requestApproval',
          params: {
            threadId: thread,
            turnId: id,
            itemId: 'cmd-1',
            command: 'echo test',
            reason: 'Test approval',
            ...(process.env.FAKE_CODEX_DECISIONS
              ? { availableDecisions: JSON.parse(process.env.FAKE_CODEX_DECISIONS) }
              : {}),
          },
        })
        return
      }
      if (!turn.slow) turn.timer = setTimeout(() => finish(), text.includes('慢') ? 1800 : 50)
      break
    }
    case 'turn/steer':
      if (!turn || turn.id !== p.expectedTurnId) {
        out({ id: m.id, error: { code: -32000, message: 'turn mismatch' } })
        break
      }
      emit('item/started', {
        threadId: thread,
        turnId: turn.id,
        item: { type: 'userMessage', id: 'steer-' + next, clientId: p.clientUserMessageId, content: p.input },
      })
      turn.text +=
        ' ' +
        p.input
          .filter(i => i.type === 'text')
          .map(i => i.text)
          .join(' ')
      response(m, { turnId: turn.id })
      break
    case 'turn/interrupt': {
      if (predictForks.has(p.threadId)) {
        // 停掉预测：不再回那一句
        predictForks.delete(p.threadId)
        if (process.env.FAKE_CODEX_PREDICT_LOG)
          appendFileSync(process.env.FAKE_CODEX_PREDICT_LOG, JSON.stringify({ interrupt: p.threadId }) + '\n')
        response(m, {})
        break
      }
      response(m, {})
      if (goal?.status === 'active') {
        goal.status = 'paused'
        emitGoal()
      }
      const current = turn
      if (current?.slow) setTimeout(() => turn === current && finish('interrupted'), 1000)
      else finish('interrupted')
      break
    }
    case 'thread/goal/get':
    case 'thread/goal/set':
    case 'thread/goal/clear': {
      if (process.env.FAKE_CODEX_NO_GOALS) {
        out({ id: m.id, error: { code: -32600, message: 'Invalid request: unknown variant `' + m.method + '`' } })
        break
      }
      if (m.method === 'thread/goal/get') {
        response(m, { goal })
        break
      }
      if (m.method === 'thread/goal/clear') {
        const cleared = !!goal
        goal = null
        saveGoal()
        response(m, { cleared })
        if (cleared) emit('thread/goal/cleared', { threadId: thread })
        break
      }
      const now = Math.floor(Date.now() / 1000)
      if (p.objective) {
        goal = {
          threadId: thread,
          objective: p.objective,
          status: p.status ?? 'active',
          tokensUsed: 0,
          tokenBudget: p.tokenBudget ?? null,
          timeUsedSeconds: 0,
          createdAt: now,
          updatedAt: now,
        }
        goalTurns = 0
      } else if (goal) {
        if (p.status) goal.status = p.status
        goal.updatedAt = now
      } else {
        rpcError(m, 'no goal')
        break
      }
      response(m, { goal })
      emitGoal()
      if (goal.status === 'active' && !turn) setTimeout(continueGoal, 10)
      break
    }
    case 'thread/inject_items':
      // FAKE_CODEX_INJECT_FAIL：模拟旧版 Codex 没有这个方法，接力退回文字交接
      // FAKE_CODEX_INJECT_DELAY：过这么多毫秒才回应（测注入期间停止）
      if (process.env.FAKE_CODEX_INJECT_FAIL) out({ id: m.id, error: { code: -32601, message: 'Unknown method' } })
      else if (process.env.FAKE_CODEX_INJECT_DELAY)
        setTimeout(() => response(m, {}), Number(process.env.FAKE_CODEX_INJECT_DELAY))
      else response(m, {})
      break
    case 'thread/compact/start': {
      const start = () => {
        turn = { id: 'compact-' + ++next, item: 'compact-item-' + next, text: 'Compacted', timer: null }
        emit('turn/started', { threadId: thread, turn: { id: turn.id, status: 'inProgress' } })
        emit('item/started', { threadId: thread, turnId: turn.id, item: { type: 'contextCompaction', id: turn.item } })
      }
      // FAKE_CODEX_COMPACT_DELAY：先回应，过这么多毫秒才开始（turn/started 晚到）
      const delay = Number(process.env.FAKE_CODEX_COMPACT_DELAY) || 0
      if (delay) {
        response(m, {})
        setTimeout(() => {
          start()
          setTimeout(() => finish(), 50)
        }, delay)
      } else {
        start()
        response(m, {})
        setTimeout(() => finish(), 50)
      }
      break
    }
    case 'thread/archive':
      response(m, {})
      break
    case 'thread/unsubscribe':
      predictForks.delete(p.threadId)
      response(m, { status: 'unsubscribed' })
      break
    default:
      out({ id: m.id, error: { code: -32601, message: 'Unknown method ' + m.method } })
  }
})
// FAKE_CODEX_EXIT_DELAY_MS：关了 stdin 以后过一会儿才退（真 Codex 收尾、暂停目标时会慢）
process.stdin.on('end', () => {
  const delay = Number(process.env.FAKE_CODEX_EXIT_DELAY_MS) || 0
  if (delay) setTimeout(() => process.exit(0), delay)
  else process.exit(0)
})
