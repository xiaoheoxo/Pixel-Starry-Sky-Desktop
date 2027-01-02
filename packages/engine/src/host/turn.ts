// 一轮对话：派发排队消息（pump）、中断、审批应答、上下文诊断与压缩、后台任务、子智能体追踪
import { randomUUID } from 'node:crypto'
import type {
  ApprovalDecision,
  ContextDetailLevel,
  ContextDiagnostic,
  EngineId,
  ExtensionLaunch,
  GoalAction,
  InterruptOptions,
  SessionGoal,
  Item,
  SubagentUsage,
  SendReceipt,
  McpOp,
  McpOpResult,
  PendingMerge,
  TaskOutput,
} from '@pixelsky/protocol'
import {
  GOAL_NO_ENGINE,
  GOAL_NO_PROCESS,
  audioFiles,
  codedError,
  longCacheOn,
  sourceKey,
  viaGateway,
} from '@pixelsky/protocol'
import { ENGINES } from '../registry'
import { GenTimer } from '../genTimer'
import { codexContext } from '../codex/context'
import { queueSettings } from '../queue'
import { visualPreference } from '../visualAnswers'
import type { EngineAdapter, EngineSession } from '../adapter'
import type { HostContext } from './context'
import { mergeContext } from './branch'
import { nextQueued, reconnectedCount } from './queue'
import { NEW_TITLE, titleFrom } from './title'
import { reportedMode } from './plan-return'

export class HostTurn {
  constructor(private readonly ctx: HostContext) {}

  async pump(id: string): Promise<void> {
    const { ctx } = this
    const m = ctx.m
    const rt = ctx.runtimes.get(id)
    if (
      !rt ||
      m.guard.isLocked(rt.snapshot.record.cwd) ||
      ctx.closing ||
      ctx.changingSessions.has(id) ||
      rt.snapshot.record.tui ||
      rt.snapshot.record.archivedAt ||
      rt.pumping ||
      rt.stopping ||
      rt.inspectingContext ||
      rt.sourceSwitching ||
      rt.snapshot.state !== 'idle'
    )
      return
    // 失败 / 待核对和单独暂停的项不堵住队首，取第一条可执行的消息。
    const item = nextQueued(rt.snapshot)
    if (!item) return
    // 自动重连还没到时间：后面的消息也等着，到时间再来
    if (m.queue.armReconnect(id)) return
    rt.pumping = true
    // 开始派发就不算闲置了：闲置起点等这一轮结束再记（docs/engine-idle-release.md §2）
    rt.idleSince = undefined
    // 重启后还没接回终端就在界面（手机、频道）里发了消息：不再自动接回，免得聊到一半被切走（docs/ui/tui-toggle.md §3.4）
    rt.tuiRestore = false
    let finishPump!: () => void
    rt.pumpFinished = new Promise<void>(resolve => {
      finishPump = resolve
    })
    rt.turn = undefined
    const generation = rt.generation
    const stillCurrent = () =>
      !ctx.closing && ctx.runtimes.get(id) === rt && generation === rt.generation && !rt.snapshot.queuePaused
    m.queue.changeQueue(id, item.id, { status: 'dispatching' })
    m.events.apply(id, { type: 'status', state: 'starting' })
    let preparedExtensions: ExtensionLaunch | undefined
    // 这次带上的合并摘要：没发出去（下面抛错）时放回去，下一次再带
    let merge: PendingMerge | null = null
    try {
      // 自动重连的项（不管等了多久、中间换没换过模型 / 额度来源）一律用会话现在的设置，不用入队时存的那份
      const queued = item.reconnect ? queueSettings(rt.snapshot.record) : item.settings
      const settings = { ...queued, subscription: queued.subscription ?? null }
      // 派发前校验自动重连发什么（queue.ts reconnectPlan）：只发「继续」/ 原样重发 / 原消息没了就不发
      const plan = m.queue.reconnectPlan(id, item)
      if (plan.kind === 'fail') throw new Error(plan.error)
      const resume = plan.kind === 'resume'
      let record = { ...rt.snapshot.record, ...settings }
      const binding =
        !viaGateway(record) && record.subscription?.engine === record.engine
          ? m.accounts.selection(record.subscription)
          : null
      const adapter = ctx.adapters[record.engine]
      if (!adapter) throw new Error('这个引擎暂不支持')
      const info = await (adapter.infoForSession?.(record) ?? adapter.info())
      if (!stillCurrent()) return
      if (item.attachments?.length && !info.caps.imageInput) throw new Error('当前引擎不支持图片输入')
      if (info.status !== 'ready' && !(viaGateway(record) && info.status === 'unauthenticated'))
        throw new Error(info.message ?? `${info.name} 不可用`)
      await ctx.opts.validateInput?.(record)
      if (!stillCurrent()) return
      // 这条消息用的引擎和会话现在的不同（运行中选了别的引擎，或排队时就选了别的）：先切过去，用上面检测过的新引擎
      if (settings.engine && settings.engine !== rt.snapshot.record.engine) {
        await m.handoff.switchEngine(id, settings.engine)
        if (!stillCurrent()) return
        record = { ...rt.snapshot.record, ...settings }
      }
      if (rt.idleTimer) {
        clearTimeout(rt.idleTimer)
        rt.idleTimer = null
      }
      const source = sourceKey(record)
      const audio = !resume && ENGINES[record.engine].caps.audioInput ? audioFiles(item.files) : []
      const maxRetries = m.settings.file.maxRetries
      // 在换引擎之后准备：新引擎的第一条消息就带上按新记录（engineSessions 等）决定的扩展
      const extensions = (preparedExtensions = await ctx.opts.extensions?.(record))
      // 可视化说明和图片规则共用系统提示。Dot 直接转发聊天消息，没有系统提示入口。
      const autoVisuals = record.engine !== 'dot' && m.settings.autoVisuals()
      const refreshVisuals =
        rt.sessionAutoVisuals !== autoVisuals && !rt.snapshot.background && !rt.snapshot.tasks.length
      const launch =
        m.settings.launchKey(record.engine, record.engine === 'dot' ? record.dot?.account : binding?.id) +
        (binding ? '|bound' : '') +
        m.settings.modelLaunchKey(record) +
        // 缓存时长是起进程时的环境变量（platform.ts），改了要换进程
        (record.engine === 'claude' && (record.platform || record.provider) ? `|lc${longCacheOn(record)}` : '') +
        (record.subagent ? JSON.stringify(record.subagent) : '') +
        (extensions?.key ?? '')
      // 额度来源、重试次数或引擎级设置（输出风格、允许提问、压缩触发点、路径、环境变量）变了，
      // 或者这个进程换不到这条消息的模型（oh-my-pi 经网关时只注册了启动时的模型）：换一个进程，--resume 接上原对话
      if (
        rt.session &&
        (rt.sessionSource !== source ||
          rt.sessionMaxRetries !== maxRetries ||
          rt.sessionLaunch !== launch ||
          refreshVisuals ||
          rt.session.restartsForModel?.(record.model ?? null) === true ||
          (audio.length > 0 && rt.session.restartsForAudio?.(record)))
      ) {
        const old = rt.session
        rt.session = null
        await m.sessions.closeForSwitch(id, old, rt.sessionSource !== source ? 'source' : 'restart')
      }
      if (!stillCurrent()) return
      // 执行设置里的引擎就是正在用的这个，nextEngine（还没生效的选择）不带进来
      rt.execution = { ...rt.snapshot.record, ...settings, nextEngine: null }
      if (!rt.session) {
        rt.sessionSource = source
        rt.sessionMaxRetries = maxRetries
        rt.sessionLaunch = launch
        rt.sessionAutoVisuals = autoVisuals
        rt.sessionModelKey = m.settings.modelLaunchKey(record)
        // launchKey 里带着当前账号，和这里取的是同一个：这个进程就用它
        rt.sessionSubscription = binding?.id
        rt.sessionAccount = source === null ? (binding?.id ?? m.accounts.currentId(record.engine)) : null
        // 用量记录要写账号名：原来的账号还没检测过邮箱时先在后台读（docs/ui/feature-gaps-batch3.md §2）
        if (rt.sessionAccount !== null) m.accounts.usageName(record.engine, rt.sessionAccount)
        rt.session = this.createEngineSession(id, adapter, { extensions, maxRetries, autoVisuals, engineId: info.id })
        preparedExtensions = undefined
      } else {
        extensions?.dispose?.()
        preparedExtensions = undefined
        await rt.session.update(rt.execution, true)
      }
      if (!stillCurrent()) return
      const turnId = randomUUID()
      // 断线自动重连（queue.ts reconnect / reconnectPlan）：引擎收到过这条的，只发一句「继续」接着断开前的上下文做，
      // 对话里那条原消息不动（关掉时标它「未送达」）；没收到过的原样重发，沿用原来的条目和时间，不多出一条
      const text = resume ? (ctx.opts.continueText?.() ?? '继续') : item.text
      let prompt = !resume && item.channelPrompt ? item.channelPrompt : text
      // 不能为切换排版结束后台命令。旧进程暂时只给普通问题补一句本轮偏好，后台结束后再更新系统说明。
      if (
        rt.sessionAutoVisuals !== autoVisuals &&
        !resume &&
        !item.origin &&
        !item.channelPrompt &&
        !/^\s*[/$]/.test(text)
      )
        prompt += `\n\n[This reply only] ${visualPreference(autoVisuals)}`
      const files = resume ? undefined : item.files
      const attachments = resume ? undefined : item.attachments
      const userItemId = resume
        ? `${item.id}-reconnect-${randomUUID()}`
        : plan.kind === 'resend'
          ? plan.userItemId
          : item.attempt
            ? `${item.id}-retry-${randomUUID()}`
            : item.id
      // 新引擎没看过的对话整理成交接材料，放在用户消息前面发给它；用户消息条目里仍是用户原文
      // 当前模型能不能看图要问目录（异步），所以先问好再算交接
      const sees = await m.handoff.modelSees(id, record)
      if (!stillCurrent()) return
      // 对话检查点（docs/ui/undo-changes.md §2）：发给引擎之前给工作目录拍快照；「继续」接着原来那一轮，不另拍
      if (!resume) {
        await m.checkpoints.beforeTurn(id, userItemId)
        if (!stillCurrent()) return
      }
      const handoff = m.handoff.plan(
        id,
        record,
        prompt,
        files,
        attachments,
        sees,
        plan.kind === 'resend' ? userItemId : undefined,
      )
      rt.holdCursor = handoff.hold ? turnId : undefined
      rt.activeId = item.id
      rt.turn = {
        turnId,
        autoVisuals,
        startedAt: Date.now(),
        queueId: item.id,
        userItemId,
        resume,
        delivered: resume,
        progressed: false,
        engineRetried: false,
      }
      m.quota.beginTurn(rt, info)
      // 整条发送（正常 / 重试 / 原样重发）先记「引擎还没收到」，收到确认再写 true；「继续」不动
      m.queue.changeQueue(id, item.id, {
        status: 'running',
        attempt: (item.attempt ?? 0) + 1,
        messageUuid: resume ? item.messageUuid : userItemId,
        ...(resume ? {} : { delivered: false }),
        ...(item.reconnect ? { settings } : {}),
      })
      if (handoff.notice) m.events.apply(id, { type: 'item_completed', item: handoff.notice })
      m.events.apply(id, {
        type: 'item_completed',
        item: {
          kind: 'user',
          id: userItemId,
          text,
          ...(!resume && item.origin ? { origin: item.origin } : {}),
          attachments,
          ...(files ? { files } : {}),
          createdAt: plan.kind === 'resend' ? (plan.createdAt ?? Date.now()) : Date.now(),
          mode: 'normal',
          turnId,
          engine: record.engine,
          ...(resume ? { reconnect: item.reconnect!.attempt } : {}),
          ...(resume && item.reconnect!.limited
            ? { limit: { since: item.reconnect!.since, at: item.reconnect!.at } }
            : {}),
        },
      })
      const latest = rt.snapshot.record
      const title =
        !latest.titleEdited && latest.title === NEW_TITLE
          ? titleFrom(item.text || item.files?.[0]?.name || item.attachments?.[0]?.name || NEW_TITLE)
          : latest.title
      m.events.patchRecord(id, { title, updatedAt: Date.now() })
      // 这一轮的设置快照里也带着标题（引擎读 ctx.record() 拿到的是快照），和改名时一样跟上
      if (rt.execution) rt.execution = { ...rt.execution, title }
      if (rt.snapshot.suggestion) m.events.apply(id, { type: 'suggestion', text: null })
      m.events.apply(id, { type: 'status', state: 'running' })
      m.events.apply(id, { type: 'turn_started', turnId, execution: queueSettings(rt.execution) })
      // 合并回来的分支摘要放在这条消息前面（docs/ui/branch-merge.md §5.2），用户消息条目里仍是原文；发出就清掉。
      // 斜杠命令（/compact 等）要原样交给引擎，前面加东西就不认了：摘要不动，留给下一条普通消息（同 handoff 的 hold）
      merge = resume || prompt.trimStart().startsWith('/') ? null : (rt.snapshot.record.pendingMerge ?? null)
      if (merge) m.events.patchRecord(id, { pendingMerge: null })
      const sent = merge ? `${mergeContext(merge)}\n\n${handoff.text}` : handoff.text
      if (!resume) rt.session.newRound?.()
      if (record.engine === 'dot')
        rt.session.send(prompt, turnId, userItemId, attachments, handoff.seed, handoff.attachments, files)
      // 能听音频的引擎：音频不在正文里，文件另交给会话直接发（docs/ui/codex-audio-input.md §1）
      else if (audio.length)
        rt.session.send(sent, turnId, userItemId, attachments, handoff.seed, handoff.attachments, audio)
      else rt.session.send(sent, turnId, userItemId, attachments, handoff.seed, handoff.attachments)
    } catch (err) {
      if (ctx.runtimes.get(id) !== rt) return
      if (merge && !rt.snapshot.record.pendingMerge) m.events.patchRecord(id, { pendingMerge: merge })
      const error = (err as Error).message
      // 设上 activeId 之后、发给引擎之前的同步步骤（写盘等）抛错：这一轮没在跑，清掉 activeId / turn，
      // 不然会话一直不空闲；下面的判断仍按「走到了这一步」算
      const started = rt.activeId === item.id
      if (started) {
        rt.activeId = null
        rt.turn = undefined
      }
      // 引擎没启动起来、消息没发出去：连接问题的也自动重连，到时原样重发
      if (!started && m.queue.reconnect(id, item.id, error, generation)) {
        m.events.apply(id, { type: 'status', state: 'idle' })
        return
      }
      // 用户在派发中点了停止：已经结算成发送失败（queue.ts stopReconnect），这里的报错不改它的原因
      const settled = rt.snapshot.queue.find(q => q.id === item.id)
      if (item.reconnect && !started && settled?.status === 'failed' && !settled.reconnect) {
        m.events.apply(id, { type: 'status', state: 'idle' })
        return
      }
      m.queue.changeQueue(id, item.id, {
        status: 'failed',
        error,
        reconnect: undefined,
        // 这一轮真发出去过才算上；还没发出去（派发前校验失败）就不算
        ...(item.reconnect ? { reconnected: reconnectedCount(item.reconnect, started) } : {}),
      })
      rt.snapshot = { ...rt.snapshot, queuePaused: true }
      m.queue.publishQueue(id)
      m.events.apply(id, { type: 'status', state: 'idle' })
    } finally {
      preparedExtensions?.dispose?.()
      rt.pumping = false
      rt.pumpFinished = null
      finishPump()
      // 派发中会话被删掉（deleteSession 不等 pumpFinished）：不再按 id 改队列，免得从磁盘重建出幽灵运行时
      if (!rt.activeId && ctx.runtimes.get(id) === rt) {
        rt.execution = null
        if (rt.snapshot.queue.find(q => q.id === item.id)?.status === 'dispatching')
          m.queue.changeQueue(id, item.id, { status: 'queued', direct: false })
        if (rt.snapshot.state === 'starting') m.events.apply(id, { type: 'status', state: 'idle' })
      }
    }
  }

  /**
   * 给会话起一个引擎会话对象，回调把引擎报上来的变化（会话 id、权限、回退已落实…）写回记录。
   * 发消息（pump）和切终端前落实待办（EngineHost.prepareTui）共用
   */
  createEngineSession(
    id: string,
    adapter: EngineAdapter,
    {
      extensions,
      maxRetries,
      autoVisuals = this.ctx.m.settings.autoVisuals(),
      engineId,
    }: { extensions?: ExtensionLaunch; maxRetries?: number | null; autoVisuals?: boolean; engineId: EngineId },
  ): EngineSession {
    const m = this.ctx.m
    const rt = m.sessions.runtime(id)
    return adapter.createSession({
      genTimer: new GenTimer(Date.now, () => rt.liveOutput),
      extensions,
      maxRetries,
      autoVisuals,
      record: () => ({ ...m.sessions.runtime(id).snapshot.record, ...(m.sessions.runtime(id).execution ?? {}) }),
      emit: e => {
        if (this.ctx.runtimes.get(id) !== rt) return
        // 表格只在回答完成后增强，沿用这一轮启动时的选择。独立的可视化围栏始终可显示。
        if (e.type === 'item_completed' && e.item.kind === 'assistant' && e.item.text.includes('|'))
          e = { ...e, item: { ...e.item, visualTables: rt.turn?.autoVisuals ?? autoVisuals } }
        m.events.onEngineEvent(id, e)
      },
      runs: () => rt.snapshot.runs,
      setEngineSessionId: engineSessionId => {
        if (rt.execution) rt.execution.engineSessionId = engineSessionId
        // 当前引擎在 engineSessions 里的 id 一起同步（旧记录没有 engineSessions，等第一轮结束时再建）
        const latest = rt.snapshot.record
        const engine = rt.execution?.engine ?? latest.engine
        const entry = latest.engineSessions?.[engine]
        m.events.patchRecord(id, {
          engineSessionId,
          ...(latest.engineSessions
            ? {
                engineSessions: {
                  ...latest.engineSessions,
                  [engine]: { ...entry, id: engineSessionId, seen: entry?.seen ?? null },
                },
              }
            : {}),
        })
      },
      setPermissionMode: (reported, chosen) => {
        // 计划批准后引擎自己退回的档（Claude 回 default 等）换成进计划前那档，再推回引擎（docs/ui/plan-mode-split.md §7）
        const { permissionMode, planReturn, push } = reportedMode(
          rt.snapshot.record,
          reported,
          chosen === true,
          rt.planApproved,
        )
        rt.planApproved = false
        if (rt.execution) rt.execution.permissionMode = permissionMode
        m.events.patchRecord(id, { permissionMode, planReturn })
        const session = rt.session
        if (push && session)
          void Promise.resolve()
            .then(() => (rt.session === session ? session.update({ permissionMode }) : undefined))
            // 推不过去时引擎照它自己那档继续（最多多问几次），记录已经是用户要的档，下一轮启动时会带上
            .catch(() => undefined)
      },
      setUltracode: ultracode => {
        if (rt.execution) rt.execution.ultracode = ultracode
        m.events.patchRecord(id, { ultracode })
      },
      setFast: fast => {
        if (rt.execution) rt.execution.fast = fast
        m.events.patchRecord(id, { fast })
      },
      setUltrafast: ultrafast => {
        if (rt.execution) rt.execution.ultrafast = ultrafast
        m.events.patchRecord(id, { ultrafast })
      },
      setEffort: effort => {
        if (rt.execution) rt.execution.effort = effort
        m.events.patchRecord(id, { effort })
      },
      clearPendingRewind: () => {
        if (rt.execution) rt.execution.pendingRewind = null
        m.events.patchRecord(id, { pendingRewind: null })
      },
      clearPendingFork: () => {
        if (rt.execution) rt.execution.pendingFork = null
        m.events.patchRecord(id, { pendingFork: null })
      },
      holdGoal: goalHeldAt => {
        if (rt.execution) rt.execution.goalHeldAt = goalHeldAt
        m.events.patchRecord(id, { goalHeldAt })
      },
      lostSeed: (userItemId, sees) =>
        m.handoff.recover(
          id,
          { ...m.sessions.runtime(id).snapshot.record, ...(m.sessions.runtime(id).execution ?? {}) },
          userItemId,
          sees,
        ),
      forgetSeen: () => {
        rt.holdCursor = rt.turn?.turnId
        const latest = m.sessions.runtime(id).snapshot.record
        const engine = rt.execution?.engine ?? latest.engine
        const entry = latest.engineSessions?.[engine]
        m.events.patchRecord(id, {
          engineSessions: {
            ...latest.engineSessions,
            [engine]: { ...entry, id: entry?.id ?? latest.engineSessionId, seen: null },
          },
        })
      },
      reportConfigWarning: text => m.settings.reportConfigWarning(engineId, text),
      reportQuota: patch => m.quota.observe(id, patch),
    })
  }

  /**
   * 刷新上下文明细。引擎支持 get_context_usage（flags.contextLive）时运行中也能直接取，不占队列；
   * 否则（或会话空闲、进程可能要重新启动时）仍按原流程：空闲、无排队，期间暂停派发。
   */
  async inspectContext(id: string, detail: ContextDetailLevel = 'full'): Promise<ContextDiagnostic> {
    const { ctx } = this
    const rt = ctx.m.sessions.runtime(id)
    const { record, context } = rt.snapshot
    // Codex 只读本地记录，进程已释放、会话重开也能查，不抢队列或重新启动 app-server。
    if (record.engine === 'codex' && !ctx.closing) {
      const home = ctx.adapters.codex?.codexHome?.(record)
      const diagnostic =
        home && record.engineSessionId && context
          ? await codexContext(home, record.engineSessionId, context).catch(() => null)
          : null
      // 读取期间可能已经切换线程、压缩或收到新用量。不能让旧分类盖住新计数。
      if (
        !diagnostic ||
        !context ||
        ctx.runtimes.get(id) !== rt ||
        rt.snapshot.context !== context ||
        rt.snapshot.record.engineSessionId !== record.engineSessionId ||
        ctx.closing
      )
        throw new Error('暂未找到与最近请求对应的 Codex 上下文记录')
      ctx.m.events.apply(id, { type: 'context', context: { ...context, diagnostic, diagnosticStale: false } })
      return diagnostic
    }
    const busy =
      rt.snapshot.state !== 'idle' || rt.snapshot.queue.length || rt.pumping || rt.stopping || rt.inspectingContext
    if (!ctx.closing && busy && rt.snapshot.flags.contextLive && rt.session?.context && !rt.inspectingContext)
      return rt.session.context(detail)
    if (ctx.closing || busy) throw new Error('等待当前任务和排队消息结束后刷新明细')
    if (!rt.session?.context || !(rt.snapshot.flags.contextAvailable || rt.snapshot.flags.contextLive))
      throw new Error('先运行会话，或升级到支持上下文诊断的 Claude Code')
    if (rt.idleTimer) {
      clearTimeout(rt.idleTimer)
      rt.idleTimer = null
    }
    rt.inspectingContext = true
    try {
      return await rt.session.context(detail)
    } finally {
      rt.inspectingContext = false
      // 看上下文明细算一次使用：闲置从现在重新计
      rt.idleSince = undefined
      ctx.m.events.armIdle(id)
      queueMicrotask(() => {
        void this.pump(id)
      })
    }
  }

  async compactContext(id: string): Promise<SendReceipt> {
    const { ctx } = this
    const rt = ctx.m.sessions.runtime(id)
    if (
      ctx.closing ||
      rt.snapshot.state !== 'idle' ||
      rt.snapshot.queue.length ||
      rt.pumping ||
      rt.stopping ||
      rt.inspectingContext
    )
      throw new Error('等待当前任务和排队消息结束后压缩')
    // 空闲超时（armIdle）会关掉引擎进程、rt.session 变空，但 flags.compactAvailable 是上一次会话报上来的，还留着：
    // 这时不要报错，照样把 /compact 当文字入队，队列泵会重新拉起会话再执行（Claude 原生 /compact、Codex / oh-my-pi 都认这条文字）。
    // flags 里从没报过 compactAvailable（会话没开始过、引擎不支持）仍然报错
    if (!rt.snapshot.flags.compactAvailable) throw new Error('当前引擎不支持原生压缩，或会话尚未开始')
    const receipt = await ctx.m.queue.send(id, '/compact')
    if (rt.snapshot.context)
      ctx.m.events.apply(id, {
        type: 'context',
        context: { ...rt.snapshot.context, stale: true, compacting: true, diagnosticStale: true },
      })
    return receipt
  }

  async interrupt(id: string, opts?: InterruptOptions): Promise<void> {
    const m = this.ctx.m
    const rt = m.sessions.runtime(id)
    rt.generation++
    rt.snapshot = { ...rt.snapshot, queuePaused: true }
    m.queue.publishQueue(id)
    if (rt.stopping) return
    rt.stopping = true
    try {
      await rt.session?.interrupt(opts)
    } finally {
      rt.stopping = false
      if (!rt.snapshot.turnId && !rt.pumping) {
        rt.execution = null
        m.events.apply(id, { type: 'status', state: 'idle' })
      }
    }
  }

  async interruptTurn(id: string, expectedTurnId: string): Promise<boolean> {
    const rt = this.ctx.runtimes.get(id)
    if (!rt || rt.snapshot.turnId !== expectedTurnId || rt.snapshot.state === 'idle') return false
    await this.interrupt(id)
    return true
  }

  answer(id: string, requestId: string, decision: ApprovalDecision): void {
    const rt = this.ctx.runtimes.get(id)
    if (!rt?.session) return
    const request = rt.snapshot.pending.find(p => p.requestId === requestId)
    rt.planApproved = request?.kind === 'plan' && decision.type !== 'deny'
    // 选了我们加的「本项目 / 所有项目」：存规则，交给引擎的换成它认得的决定（approval-rules.ts）
    rt.session.answer(requestId, this.ctx.m.approvalRules.resolve(id, rt, request, decision))
  }

  async approveReview(id: string, itemId: string): Promise<void> {
    const rt = this.ctx.runtimes.get(id)
    // 进程回收、应用重启后 Codex 那边的记录没了：不算失败。界面接着发的消息写明了用户同意，审查子代理看得到
    await rt?.session?.approveReview?.(itemId).catch(() => {})
    // 标记记在宿主：每轮都换转换器，隔了几轮它就找不到这个条目了
    const item = rt?.snapshot.items.findLast(i => i.id === itemId)
    if (
      (item?.kind === 'command' || item?.kind === 'file_change' || item?.kind === 'tool') &&
      item.review?.status === 'denied' &&
      !item.review.overridden
    )
      this.ctx.m.events.apply(id, {
        type: 'item_completed',
        item: { ...item, review: { ...item.review, overridden: true } },
      })
  }

  async stopTask(id: string, taskId: string): Promise<void> {
    const s = this.ctx.runtimes.get(id)?.session
    if (!s) throw new Error('引擎没有在运行')
    if (!s.stopTask) throw new Error('这个引擎没有后台任务')
    await s.stopTask(taskId)
  }

  /** 目标模式（docs/ui/codex-goal.md）：只在引擎进程在跑时直接操作；没在跑时输入框按普通消息发 /goal */
  async goal(id: string, action: GoalAction): Promise<SessionGoal | null> {
    const s = this.ctx.runtimes.get(id)?.session
    if (!s) throw codedError(GOAL_NO_PROCESS)
    if (!s.goal) throw codedError(GOAL_NO_ENGINE)
    return s.goal(action)
  }

  /** 会话里的 MCP 服务器（docs/ui/connectors.md）：进程没在跑时刷新返回空，操作报错 */
  async mcp(id: string, op: McpOp): Promise<McpOpResult> {
    const s = this.ctx.runtimes.get(id)?.session
    if (!s?.mcp) {
      if (op.kind === 'refresh') return { report: null }
      throw new Error(s ? '这个引擎不报告连接器状态' : '会话没在运行，发一条消息后再试')
    }
    return s.mcp(op)
  }

  async taskOutput(id: string, taskId: string): Promise<TaskOutput> {
    const s = this.ctx.runtimes.get(id)?.session
    if (!s) throw new Error('引擎没有在运行')
    if (!s.taskOutput) throw new Error('这个引擎没有后台任务')
    return s.taskOutput(taskId)
  }

  subagentTranscript(id: string, agentId: string): Item[] | Promise<Item[]> {
    const sessions = this.ctx.m.sessions
    const record = sessions.runtime(id).snapshot.record
    const adapter = this.ctx.adapters[record.engine]
    if (!adapter?.subagentTranscript) throw new Error('这个引擎没有智能体追踪')
    if (
      (record.engine === 'codex' || record.engine === 'omp') &&
      !sessions.runtime(id).snapshot.runs.agents.some(agent => agent.id === agentId)
    )
      throw new Error('子智能体不属于当前会话')
    return adapter.subagentTranscript(record, agentId)
  }

  subagentUsage(id: string): Record<string, SubagentUsage> | Promise<Record<string, SubagentUsage>> {
    const { record, runs } = this.ctx.m.sessions.runtime(id).snapshot
    return this.ctx.adapters[record.engine]?.subagentUsage?.(record, runs.agents) ?? {}
  }
}
