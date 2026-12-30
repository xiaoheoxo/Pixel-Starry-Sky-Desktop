// 引擎系统（主进程）：把 EngineHost 接到 IPC。规格见 docs/engines.md §3、§5
//
// EngineHost 在 @pixelsky/engine 里，不依赖 Electron；这里只做三件事：
// 1. 收到渲染进程的请求就交给 core/engine/ops.ts 的操作表（只接受应用自己页面发来的请求）；
// 2. 把 EngineHost 的事件广播给所有窗口；
// 3. 「添加项目」「导出用量」弹出系统对话框；退出应用前关掉所有引擎进程。
// 同时按原顺序带起依赖引擎的模块：平台额度、SSH 机器、扩展、终端、产物面板的本机操作。
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { app, BrowserWindow, dialog, net, powerMonitor, session, shell, type IpcMainInvokeEvent } from 'electron'
import { accountId } from '../core/args'
import { importMagpieAccounts, magpieAccounts } from './magpie'
import { dataRoot, localRoot } from '../app/data-dir'
import * as ipc from '../ipc/guard'
import { nativeText, windowLocale } from '../app/ui-language'
import { EngineHost } from '@pixelsky/engine'
import {
  ENGINES,
  codexSubagentModels,
  isChatProject,
  type HostEvent,
  type SessionRecord,
  type OpenedSession,
} from '@pixelsky/protocol'
import type { AppContext } from '../app/context'
import { platformCalls, platformCharges, accountCalls, accountSummary } from '../platform/billing'
import { onAccountChange, signedInEmail } from '../account/account'
import { fetchStore, openStore } from '../account/store'
import {
  checkoutCancel,
  checkoutCreate,
  checkoutGet,
  checkoutOpenPayUrl,
  checkoutPending,
  checkoutVerify,
  panelStatus,
  panelVerify,
} from '../account/checkout'
import { closePayWindow, openPayWindow } from '../account/pay-window'
import { logger } from '@pixelsky/engine'
import { initPlatform, platformFallbackRoute, validateQueuedInput } from '../platform/platform'
import { initProviders, refreshModelInfo } from '../providers/providers'
import { initSubagents } from '../subagents/ipc'
import { initVoice } from '../voice/voice'
import { initAi } from '../ai/ipc'
import { Extensions } from '../extensions/ipc'
import { historyEnabled, historyServer } from './history-mcp'
import { threadsServer } from './threads-mcp'
import { turnServer } from './turn-mcp'
import { browserMcpServer } from './browser-mcp'
import { bundledPixelCli } from './pixel-cli'
import { bundledAgnesDispatch } from './agnes-bundle'
import { registerQuotaIpc } from './quota-ipc'
import { spawnTui } from './tui-spawn'
import { initTerminalIpc, localTerminals } from '../terminal/ipc'
import { initMachines } from '../machines/service'
import { machineOf } from '../machines/identity'
import { initImage } from '../image/ipc'
import { initArtifacts } from '../artifacts/ipc'
import { chatName, resolveTerminalTarget, workspaceToolsHost } from '../workspace/resolve'
import { ENGINE_OPS, addProjectPaths, usageCsv, type EngineOpContext } from '../core/engine/ops'
import { listImportCandidates } from '../core/importProjects'
import { opEntries, type InvokeName, type OpTable } from '../core/ops'
import { SearchRegistry } from '../core/search-registry'
import { usageQuery } from '../core/args'
import { npmLatest, scheduleEngineUpdateChecks } from './npm-latest'
import { logHostEvent } from '../core/log/host-events'
import { initProjectImport } from './project-import-ipc'
import { createClaudeGuard } from './claudeGuard'
import { parseProxyRule, SystemProxy } from './systemProxy'
import { createNodeRuntime } from './node-runtime'
import { initSessionStatus } from '../session-status'
import { SessionPages } from './sessionPages'

export async function initEngine(ctx: AppContext): Promise<void> {
  ctx.providers = initProviders(ctx)
  const subagents = initSubagents(ctx)
  initVoice()
  initAi(ctx)
  initImage(ctx)
  const sessionEnv = await initPlatform(
    id =>
      machineOf(id) === 'local'
        ? (ctx.engine?.executionRecord(id) ?? null)
        : (ctx.machines?.call<SessionRecord | null>(machineOf(id), 'platform:record', [id]).catch(() => null) ?? null),
    () => ctx.engine?.engineConfig().claude.compactModel ?? null,
    record => {
      const machine = machineOf(record.id)
      if (machine === 'local') return ctx.engine?.platformRequestContext(record)
      return async (requestId, model, chargeId, httpStatus) => {
        if (!ctx.machines) throw new Error('SSH_NOT_CONNECTED')
        await ctx.machines.call(machine, 'platform:request', [record.id, requestId, model, chargeId, httpStatus])
      }
    },
    ctx.providers,
    (record, report) => {
      const machine = machineOf(record.id)
      if (machine === 'local') ctx.engine?.compactionRequest(record.id, report)
      else void ctx.machines?.call(machine, 'platform:compaction', [record.id, report]).catch(() => {})
    },
    () => subagents.get(),
    () => ctx.engine?.engineConfig().pixel.contextWindows.platform ?? {},
    () => ctx.engine?.engineConfig().codex.autoReviewModel ?? null,
    () => {
      const codex = ctx.engine?.engineConfig().codex
      return codex ? codexSubagentModels(codex) : []
    },
    // 服务方换了模型（docs/ui/feature-gaps-batch3.md §3）：按本机设置决定提醒 / 停下 / 不管，报给会话所在的宿主
    (record, swap) => {
      const mode = ctx.engine?.modelMetadata().modelSwap ?? 'notice'
      if (mode === 'off') return
      const report = { ...swap, stop: mode === 'stop' }
      const machine = machineOf(record.id)
      if (machine === 'local') ctx.engine?.modelSwap(record.id, report)
      else void ctx.machines?.call(machine, 'platform:modelSwap', [record.id, report]).catch(() => {})
    },
  )
  // 对话历史 MCP 服务：第一次有换过引擎的对话要派发消息时才启动
  const history = historyServer(ctx)
  app.on('will-quit', () => history.close())
  // 查看本机其他会话的 MCP 服务：设置里开了、有会话要派发消息时才启动（docs/ui/import-collab.md 第 5 项③）
  const threads = threadsServer(ctx)
  app.on('will-quit', () => threads.close())
  // 「下一步」框的 MCP 服务（docs/ui/next-step.md）
  const turn = turnServer(ctx)
  app.on('will-quit', () => turn.close())
  // 让 AI 用内置浏览器的 MCP 服务（docs/ui/browser-mcp.md）：引擎设置里开了、有会话要派发消息时才启动
  const browserTools = browserMcpServer(ctx)
  app.on('will-quit', () => browserTools.close())
  const extensions = new Extensions(
    ctx,
    history,
    threads,
    () => Object.values(subagents.get().omp.types).some(t => t.effort === 'pick'),
    turn,
    browserTools,
  )
  // 系统代理补给本机引擎（Claude Code / Codex 只认环境变量）；远程机器的宿主不传
  const proxyLog = logger('proxy')
  const systemProxy = new SystemProxy({
    resolve: url => session.defaultSession.resolveProxy(url),
    dir: app.getPath('userData'),
    log: (message, fields) => proxyLog.info(message, fields),
  })
  if (systemProxy.claudeGuard) await systemProxy.start()
  else void systemProxy.start()
  const guard = createClaudeGuard(async () => {
    const rule = parseProxyRule(await session.defaultSession.resolveProxy('https://api.anthropic.com'))
    return rule?.kind === 'http' ? rule.url : null
  })
  ipc.handle('engine:setClaudeGuard', (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') throw new Error('参数不对')
    return systemProxy.setClaudeGuard(enabled)
  })
  app.on('will-quit', () => systemProxy.stop())
  ipc.handle('engine:systemProxy', async () => {
    await systemProxy.refresh()
    return systemProxy.status()
  })
  ipc.handle('engine:setSystemProxy', (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') throw new Error('参数不对')
    return systemProxy.setEnabled(enabled)
  })
  const h = new EngineHost({
    historyReferences: id => ctx.historyReferences.count(id),
    historyBudget: process.env.PIXELSKY_HISTORY_TRIM === '0' ? false : undefined,
    get claudeGuard() {
      return systemProxy.claudeGuard ? guard : undefined
    },
    systemProxy: engine => systemProxy.forEngine(engine),
    // 没装 Node.js 时一键安装 Codex / Claude Code 先装一份私有的（docs/ui/engine-update.md §7）；net.fetch 走系统代理
    nodeRuntime: createNodeRuntime({
      root: join(localRoot(), 'runtime'),
      fetch: (url, init) => net.fetch(url, init),
    }),
    dataDir: join(dataRoot(), 'engine'),
    // 删对话时它的文件夹里有文件：移到系统回收站
    trash: path => shell.trashItem(path),
    checkpoints: true,
    // 「始终允许」的规则（docs/ui/always-allow-scopes.md）：和频道有关系的会话不用（队友能往里派活）；
    // 频道服务还没就绪时认不出来，也不用
    approvalRules: record => !!ctx.channels && !ctx.channels.touchesSession(record.id),
    pixelCli: bundledPixelCli(),
    agnesDispatchBundle: bundledAgnesDispatch(),
    // 有 SSH 机器时由它合并本机与远端的项目 / 会话再广播
    emit: (e: HostEvent) => {
      logHostEvent(e, id => ctx.engine?.record(id) ?? null)
      for (const listener of ctx.hostListeners) listener(e)
      if (ctx.machines) ctx.machines.hostEvent(e)
      else ctx.events.broadcast('engine:event', e)
    },
    sessionEnv,
    validateInput: record => validateQueuedInput(record, ctx.providers),
    // 订阅额度都用完时改用平台：挑线路和模型（docs/ui/engine-accounts.md §5.2）
    platformRoute: ({ engine, model }) => platformFallbackRoute(engine, model),
    priceRef: (record, model) =>
      // 上下文超过 200K 的自定义模型在 Claude Code 里叫「模型名[1m]」（docs/ui/custom-api.md §10）
      record.provider
        ? ctx.providers?.get(record.provider.id)?.models.find(m => m.id === model.replace(/\[1m\]$/i, ''))?.priceRef
        : null,
    costMultiplier: record => (record.provider ? ctx.providers?.get(record.provider.id)?.costMultiplier : null),
    providerName: record => (record.provider ? ctx.providers?.get(record.provider.id)?.name : null),
    extensions: record => extensions.prepare(record),
    historyTool: historyEnabled,
    platformCharges,
    platformCalls,
    latestVersion: npmLatest,
    fetch: (input, init) => net.fetch(input instanceof URL ? input.href : input, init),
    // 断线自动重连时替用户发的那句，按界面语言
    continueText: () => (windowLocale() === 'en-US' ? 'Continue' : '继续'),
    // 账号额度变了广播给所有窗口（只在本机；docs/ui/account-quota.md §5）
    onQuota: quota => ctx.events.broadcast('quota:changed', quota),
  })
  ctx.engine = h
  ipc.on('engine:retainHistories', (event, ids: unknown) => ctx.historyReferences.replace(event.sender, ids))
  // 自定义接口的模型资料：启动后查一次公开模型目录（docs/magpie-learn.md 第 1 条），别和启动抢网络
  setTimeout(() => refreshModelInfo(ctx), 20_000).unref()
  ipc.handle('engine:magpieAccounts', () => magpieAccounts())
  ipc.handle('engine:magpieImport', async (_event, value: unknown, namesOnly: unknown = []) => {
    if (!Array.isArray(value) || !value.length || !Array.isArray(namesOnly)) return null
    if (![...value, ...namesOnly].every(email => typeof email === 'string')) return null
    return importMagpieAccounts(value, h, namesOnly)
  })
  // 账号文件由本机原生窗口选择，渲染进程只收发账号 id 和结果计数。
  ipc.handle('engine:accountImport', async event => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return null
    const pick = await dialog.showOpenDialog(win, {
      title: windowLocale(win) === 'en-US' ? 'Import ChatGPT accounts' : '导入 ChatGPT 账号',
      filters: [{ name: 'JSON', extensions: ['json'] }],
      properties: ['openFile', 'multiSelections'],
    })
    if (pick.canceled || !pick.filePaths.length) return null
    return h.importCodexAccounts(pick.filePaths)
  })
  ipc.handle('engine:accountExport', async (event, value: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || !Array.isArray(value) || !value.length) return false
    const ids = value.map(accountId)
    const pick = await dialog.showSaveDialog(win, {
      title: windowLocale(win) === 'en-US' ? 'Export ChatGPT accounts' : '导出 ChatGPT 账号',
      defaultPath: 'PixelSky-ChatGPT.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    })
    if (pick.canceled || !pick.filePath) return false
    await h.exportCodexAccounts(ids, pick.filePath)
    return true
  })
  ipc.handle('engine:autoVisuals', () => h.autoVisuals())
  ipc.handle('engine:setAutoVisuals', (_event, enabled: unknown) => h.setAutoVisuals(enabled))
  // 闲置多久关引擎进程（docs/engine-idle-release.md）：只管本机，值的校验在宿主里
  ipc.handle('engine:idleRelease', () => h.idleRelease())
  ipc.handle('engine:setIdleRelease', (_event, minutes: unknown) => h.setIdleRelease(minutes))
  ipc.handle('engine:releaseSessions', (_event, ids: unknown) => {
    if (!Array.isArray(ids) || ids.length > 500 || !ids.every(id => typeof id === 'string'))
      throw new Error('ids 必须是字符串数组')
    return h.releaseSessions(ids as string[])
  })
  ipc.handle('engine:setKeepProcess', (_event, id: unknown, keep: unknown) => {
    if (typeof id !== 'string' || typeof keep !== 'boolean') throw new Error('参数不对')
    return h.setKeepProcess(id, keep)
  })
  // 按通道模型明细与联网公开目录参考（docs/ui/agnes-model-guide-plan.md）
  ipc.handle('modelMetadata:get', () => h.modelMetadata())
  ipc.handle('modelMetadata:setDetail', (_event, patch: unknown) => h.setModelDetail(patch))
  ipc.handle('modelMetadata:setCloudCatalog', (_event, enabled: unknown) => h.setCloudModelCatalog(enabled))
  ipc.handle('modelMetadata:setModelSwap', (_event, mode: unknown) => h.setModelSwap(mode))
  ipc.handle('modelDisplay:references', (_event, values: unknown, force: unknown) => {
    const ids = Array.isArray(values)
      ? [
          ...new Set(
            values
              .slice(0, 2048)
              .filter((id): id is string => typeof id === 'string' && id.length <= 300 && id.length > 0),
          ),
        ]
      : []
    return h.modelDisplayReferences(ids, force === true)
  })
  registerQuotaIpc(h)
  watchSleep(h)
  backfillAfterSignIn(h)
  // 旧版截短的会话标题等启动忙完再补（docs/ui/session-title.md §2）
  setTimeout(
    () => void h.fixTitles().catch((e: unknown) => logger('engine').warn('补旧标题失败', { error: String(e) })),
    5_000,
  ).unref()
  // 引擎有新版本时设置 › 本机引擎提示「更新」（docs/ui/engine-update.md）
  scheduleEngineUpdateChecks(() => h.checkEngineUpdates())
  // 侧栏对话的状态图标：工作文件夹还在不在、对话关联的 PR（docs/ui/sidebar-status-icons.md）
  await initSessionStatus(ctx)
  const machines = await initMachines(ctx, h, sessionEnv)
  extensions.register()
  const shutdownTerminals = await initTerminalIpc(machines, ref => resolveTerminalTarget(ctx, ref))
  // 终端模式在不在干活进会话摘要：托盘、更新、防休眠、Git 守卫、定时任务等都认（docs/ui/tui-toggle.md §5.6）
  localTerminals().watchSessionActivity((id, busy) => h.setTuiBusy(id, busy))

  const pages = new SessionPages()
  ipc.handle('engine:sessionPage', (event, request: unknown) => pages.read(event, request))
  const handle = (channel: ipc.InvokeChannel, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void => {
    ipc.handle(channel, (event, ...args) => {
      // 分批参数只在桌面消费，机器路由和宿主只收到原来的会话 ID。
      const paged = channel === 'engine:openSession' && args[1] === true
      if (paged) args.length = 1
      const result =
        channel.startsWith('engine:') && ctx.machines
          ? ctx.machines.invoke(
              channel,
              args,
              () => fn(event, ...args),
              channel === 'engine:search' ? { owner: owner(event), registry: searches } : undefined,
            )
          : fn(event, ...args)
      return paged ? pages.open(event, result as Promise<OpenedSession>) : result
    })
  }

  handle('account:calls', (_e, query) => accountCalls(query))
  handle('account:summary', (_e, query) => accountSummary(query))
  handle('account:store', () => fetchStore())
  handle('account:openStore', (_e, kind, params) => openStore(kind, params))
  // 软件内付款（docs/ui/in-app-payment.md §6.6）：参数校验、订单号白名单、地址校验都在 main/account/checkout.ts
  handle('account:checkoutCreate', (_e, input) => checkoutCreate(input))
  handle('account:checkoutGet', (_e, orderId) => checkoutGet(orderId))
  handle('account:checkoutVerify', (_e, orderId) => checkoutVerify(orderId))
  handle('account:checkoutCancel', (_e, orderId) => checkoutCancel(orderId))
  handle('account:checkoutPending', () => checkoutPending())
  handle('account:checkoutOpenPayUrl', (_e, orderId) => checkoutOpenPayUrl(orderId))
  // 付款窗口（pay_url 订单在软件里直接显示收银台页，main/account/pay-window.ts）：作为发起请求的窗口的子窗口
  handle('account:checkoutOpenPayWindow', (e, orderId) =>
    openPayWindow(BrowserWindow.fromWebContents(e.sender), orderId),
  )
  handle('account:checkoutClosePayWindow', (_e, orderId) => closePayWindow(orderId))
  handle('account:panelStatus', () => panelStatus())
  handle('account:panelVerify', () => panelVerify())
  // 搜索 / 产物扫描按窗口分桶；窗口关闭时中止它还没跑完的查询
  const searches = new SearchRegistry(),
    scans = new SearchRegistry()
  const observed = new Set<number>()
  const owner = (event: IpcMainInvokeEvent): string => {
    const sender = event.sender,
      key = String(sender.id)
    if (!observed.has(sender.id)) {
      observed.add(sender.id)
      sender.once('destroyed', () => {
        searches.release(key)
        scans.release(key)
        observed.delete(sender.id)
      })
    }
    return key
  }
  const context: Omit<EngineOpContext, 'owner'> = {
    host: h,
    searches,
    scans,
    tools: workspaceToolsHost(ctx),
    restoreFlowTurns: opened => ctx.channels?.restoreFlowTurns(opened) ?? opened,
    copyPath: async (projectId, copyId) => ctx.projectTools?.copyPath(projectId, copyId),
    projectTools: () => ctx.projectTools ?? undefined,
  }
  ipc.handle('engine:approvalRules', () => h.approvalRules())
  ipc.handle('engine:removeApprovalRule', (_e, id) => {
    if (typeof id !== 'string' || !id) throw new Error('参数不对')
    return h.removeApprovalRule(id)
  })
  ipc.handle('engine:handoffCodexToMobile', (_e, sessionId) => {
    if (typeof sessionId !== 'string' || !sessionId || machineOf(sessionId) !== 'local') return 'unsupported'
    return h.handoffCodexToMobile(sessionId)
  })
  // 会话 ⇄ 终端（TUI）（docs/ui/tui-toggle.md §4.1）：只本机，不经 Machines.invoke
  ipc.handle('engine:tuiCheck', (_e, sessionId, takeRestore) => {
    if (typeof sessionId !== 'string' || !sessionId) throw new Error('会话不正确')
    // 重启前在终端里的（§3.4）：对话区显示出来时取走一次，接回终端（补轮次还占着会话，所以排在不能切的原因前面）
    if (takeRestore === true && h.takeTuiRestore(sessionId)) return 'restore'
    // 不能切的原因优先；能切时再给要先知道的（noNode：Pixel 切过去要先下载 Node.js）
    return h.tuiBlock(sessionId) ?? h.tuiHint(sessionId)
  })
  ipc.handle('engine:tuiOpen', async (e, sessionId) => {
    if (typeof sessionId !== 'string' || !sessionId) throw new Error('会话不正确')
    const owner = e.sender.id
    const launch = await h.prepareTui(sessionId)
    const record = h.record(sessionId)
    if (!record) throw new Error('会话不存在')
    const project = h.projects().find(p => p.id === record.projectId)
    const term = await spawnTui(localTerminals(), id => h.clearTui(id), {
      owner,
      cwd: launch.cwd,
      command: launch.command,
      args: launch.args,
      env: launch.env,
      label: ENGINES[record.engine].name,
      sessionId,
      projectId: record.projectId,
      projectName: project?.name ?? (isChatProject(record.projectId) ? chatName() : record.projectId),
    })
    h.setTuiTerminal(sessionId, term.id)
    return { terminalId: term.id, engineSessionId: launch.engineSessionId }
  })
  ipc.handle('engine:tuiClose', async (e, sessionId, opts) => {
    if (typeof sessionId !== 'string' || !sessionId) throw new Error('会话不正确')
    const force = !!(opts && typeof opts === 'object' && (opts as { force?: boolean }).force)
    const record = h.record(sessionId)
    if (!record?.tui) return { added: 0, mismatched: false }
    const owner = e.sender.id
    const terminals = localTerminals()
    const term = record.tui.terminalId ? terminals.get(owner, record.tui.terminalId) : null
    if (term && (term.status === 'running' || term.status === 'starting') && !force) {
      throw Object.assign(new Error('tui.running'), { code: 'tui.running' })
    }
    if (term) {
      try {
        await terminals.change(owner, term.id, false, true)
      } catch {
        /* already gone */
      }
    }
    const sync = await h.syncFromTui(sessionId)
    h.clearTui(sessionId)
    return sync
  })

  for (const [channel, op] of opEntries(ENGINE_OPS))
    handle(channel, (event, ...args) => op({ ...context, owner: owner(event) }, ...args))
  // 手机端（main/mobile/）的调用：同一张操作表、同一层路由，按调用方分桶
  const ops: OpTable<EngineOpContext> = ENGINE_OPS
  ctx.engineCall = async (channel, args, caller) => {
    const op = Object.hasOwn(ops, channel) ? ops[channel as InvokeName] : undefined
    if (!op) throw new Error('UNSUPPORTED: ' + channel)
    const run = () => op({ ...context, owner: caller }, ...args)
    return ctx.machines
      ? ctx.machines.invoke(
          channel,
          args,
          run,
          channel === 'engine:search' ? { owner: caller, registry: searches } : undefined,
        )
      : run()
  }
  initArtifacts(h)
  initProjectImport(ctx, h)
  // 选项目文件夹：可以按住 Ctrl / Shift 一次选几个（docs/ui/multi-root-projects.md §2）
  handle('engine:addProject', async e => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const opts = {
      title: nativeText(win, '选择项目文件夹'),
      properties: ['openDirectory' as const, 'multiSelections' as const],
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths.length) return null
    return h.addProjects(r.filePaths)
  })
  handle('engine:addProjects', (_e, paths: unknown) => addProjectPaths(h, paths))
  // 给项目加附加文件夹时选文件夹（只选，不加成项目；docs/ui/multi-root-projects.md §3.4）
  handle('engine:pickFolders', async e => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const opts = {
      title: nativeText(win, '选择要加进项目的文件夹'),
      properties: ['openDirectory' as const, 'multiSelections' as const],
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return r.canceled || !r.filePaths.length ? null : r.filePaths
  })
  // 「从一个文件夹导入…」：先选上级文件夹，再列出子文件夹给界面勾选
  handle('engine:importCandidates', async e => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const opts = {
      title: nativeText(win, '选择一个包含多个项目的文件夹'),
      properties: ['openDirectory' as const],
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths[0]) return null
    return listImportCandidates(
      r.filePaths[0],
      h.projects().map(p => p.path),
    )
  })
  handle('engine:usageExport', async (e, q) => {
    const query = usageQuery(q)
    const d = new Date(query.now)
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const opts = {
      title: '导出用量记录',
      defaultPath: join(app.getPath('downloads'), `pixelsky-usage-${day}.csv`),
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    }
    const win = BrowserWindow.fromWebContents(e.sender)
    opts.title = nativeText(win, opts.title)
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return false
    await writeFile(r.filePath, await usageCsv(h, query), 'utf8')
    return true
  })

  ctx.lifecycle.onShutdown(shutdownTerminals)
  ctx.lifecycle.onShutdown(() => h.shutdown())
}

/**
 * 旧的云端记录按时间补录实扣（docs/ui/usage.md §11.2）：登录状态下启动后 30 秒跑一次，
 * 之后每换一次登录账号再跑一次；失败只记日志，下次启动再试
 */
function backfillAfterSignIn(h: EngineHost): void {
  const log = logger('usage')
  let done: string | null = null
  let timer: NodeJS.Timeout | null = null
  const run = () => {
    timer = null
    const account = signedInEmail()
    if (!account || account === done) return
    done = account
    h.backfillPlatformCosts(account, AbortSignal.timeout(120_000)).then(
      turns => turns > 0 && log.info('旧记录已按时间补录实扣', { turns }),
      (e: unknown) => {
        done = null
        log.warn('旧记录补录实扣失败', { error: String((e as Error)?.message ?? e) })
      },
    )
  }
  const schedule = () => {
    if (!timer && signedInEmail() && signedInEmail() !== done) {
      timer = setTimeout(run, 30_000)
      timer.unref()
    }
  }
  onAccountChange(schedule)
  schedule()
}

/**
 * 待机 / 唤醒（docs/ui/claude-login-recovery.md §1）：记日志，唤醒时告诉宿主待机了多久——Claude 读不到登录到期时间（macOS）时，
 * 待机够久后下一次后台读取前先刷新登录
 */
function watchSleep(host: EngineHost): void {
  const log = logger('app')
  let since: number | null = null
  powerMonitor.on('suspend', () => {
    since = Date.now()
    log.info('待机')
  })
  powerMonitor.on('resume', () => {
    const sleptMs = since === null ? 0 : Date.now() - since
    since = null
    log.info('唤醒', { sleptMin: Math.round(sleptMs / 60_000) })
    host.resumed(sleptMs)
  })
}
