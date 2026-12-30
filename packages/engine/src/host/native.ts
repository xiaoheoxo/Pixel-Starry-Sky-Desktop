// 接着引擎自己留下的会话（终端里的 Claude Code……）：列出、导入、加载更早的、补上终端里新聊的（docs/ui/claude-resume.md）
import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import {
  CHAT_PROJECT_ID,
  EFFORTS,
  normalizeSessionTitle,
  officialPrice,
  type Effort,
  type EngineId,
  type EngineSessionState,
  type ImportedSession,
  type Item,
  type NativeAction,
  type NativeActionResult,
  type NativeImportResult,
  type CodexSessionImportResult,
  type CodexSessionAssignments,
  type NativeSessionDetail,
  type NativeSessionSummary,
  type SessionRecord,
  type SessionSettings,
} from '@pixelsky/protocol'
import type { EngineAdapter } from '../adapter'
import type { NativeSessionList, NativeListedSession, NativeRead, NewerTurns, SettingsChange } from '../native/types'
import { NATIVE_TEXT } from '../native/text'
import { matchCwd } from '../native/paths'
import { ENGINES } from '../registry'
import { UUID } from '../claude/transcript'
import { hasHandoffContent } from '../handoff'
import type { HostContext } from './context'
import { lastItemId } from './handoff'

/** 默认显示最近这么多轮；加载更早的、补上每次也是这么多 */
const TURNS = 50
/** 文件超过这么大才发导入进度 */
const PROGRESS_BYTES = 50 * 1024 * 1024
const ACTIONS: readonly NativeAction[] = ['earlier', 'sync', 'copy', 'check']

type NoticeItem = Extract<Item, { kind: 'notice' }>

/** 终端里改的模型、强度里，和会话现在不一样的那些。值来自引擎的记录文件：不认识的强度、太长的模型名不收 */
export function tuiSettingsPatch(
  record: Pick<SessionRecord, 'model' | 'effort'>,
  changed: SettingsChange | undefined,
): { model?: string; effort?: Effort } {
  const model = changed?.model?.trim()
  const effort = EFFORTS.find(e => e === changed?.effort)
  return {
    ...(model && model.length <= 200 && model !== record.model && { model }),
    ...(effort && effort !== record.effort && { effort }),
  }
}

/** 终端模式里多久看一眼终端里改的模型、强度（docs/ui/tui-toggle.md §13.1）：Claude 只读记录文件新追加的部分，Codex 一次 thread/read */
const TUI_SETTINGS_EVERY = 5000

export class HostNative {
  /** 终端模式里在看设置的会话：切过去时会话的模型、强度（终端里改回来时跟着回到它） */
  private readonly tuiWatches = new Map<
    string,
    {
      timer: ReturnType<typeof setInterval>
      model: string | null
      effort: Effort | null
      busy: boolean
      /** 上次发出去的上下文计数（§13.2），没变不再发 */
      context?: string
    }
  >()
  private codexImport: Promise<CodexSessionImportResult> | null = null
  /** 每个项目 + 引擎最近一次的列表：第二步（尾部）共用这次的读取预算，导入时也从这里查会话开在哪个子文件夹 */
  private readonly lists = new Map<string, NativeSessionList>()
  /** 正在导入的任务，cancelNativeImport 按 token 找到它 */
  private readonly imports = new Map<string, AbortController>()

  constructor(private readonly ctx: HostContext) {}

  private adapter(
    engine: EngineId,
  ): EngineAdapter & Required<Pick<EngineAdapter, 'nativeSessions' | 'readNativeSession'>> {
    const adapter = this.ctx.adapters[engine]
    if (!adapter?.nativeSessions || !adapter.readNativeSession) throw new Error(NATIVE_TEXT.unsupported)
    return adapter as ReturnType<HostNative['adapter']>
  }

  private project(projectId: string): { id: string; path: string } {
    const project = this.ctx.m.projects.find(projectId)
    if (!project) throw new Error('项目不存在')
    return project
  }

  /**
   * 谁占着这些原生会话：把每条记录里所有可能指向原生会话的 id 收起来（任何引擎），一个 id 对应多条记录时
   * 按「当前在用 > engineSessions > 导入 > 分叉待启动」选，同级取 updatedAt 最新的，再按记录 id，结果是确定的
   */
  private owners(registration = false): Map<string, string> {
    const best = new Map<string, { rank: number; at: number; owner: string }>()
    for (const rec of this.ctx.records.values()) {
      const claims: [string | null | undefined, number][] = registration
        ? [
            // 回退了还没发消息的也算占着（线程还是这一条）：不算的话再读一次会多登记一份；补读在 refreshCodexRegistration 里跳过
            [rec.engine === 'codex' ? rec.engineSessionId : null, 0],
            [rec.engine !== 'codex' ? rec.engineSessions?.codex?.id : null, 1],
          ]
        : [
            // Claude 在 engineSessionId 为 null 时用对话自己的 id
            [rec.engineSessionId, 0],
            [rec.id, rec.engineSessionId == null && rec.engine === 'claude' ? 0 : 1],
            [rec.imported?.sessionId, 2],
            [rec.pendingFork?.from, 3],
          ]
      for (const entry of registration ? [] : (Object.values(rec.engineSessions ?? {}) as EngineSessionState[])) {
        claims.push([entry.id, 1], [entry.pendingFork?.from, 3])
      }
      for (const [id, rank] of claims) {
        if (!id) continue
        const old = best.get(id)
        if (
          !old ||
          rank < old.rank ||
          (rank === old.rank && (rec.updatedAt > old.at || (rec.updatedAt === old.at && rec.id < old.owner)))
        )
          best.set(id, { rank, at: rec.updatedAt, owner: rec.id })
      }
    }
    return new Map([...best].map(([id, b]) => [id, b.owner]))
  }

  /** 列出这个项目里引擎自己留下的会话（第一步：只读头部，马上返回）；subfolders：项目子文件夹里开的也列出来（默认 true，传 false 才只列项目主目录） */
  async nativeSessions(
    projectId: string,
    engine: EngineId,
    opts: { subfolders?: boolean } = {},
  ): Promise<NativeSessionSummary[]> {
    const project = this.project(projectId)
    const adapter = this.adapter(engine)
    // 聊天：列不在任何项目下面的会话（codex-resume.md §12），只有 Codex 支持
    const chat = project.id === CHAT_PROJECT_ID
    if (chat && engine !== 'codex') return []
    const list = await adapter.nativeSessions(
      project.path,
      chat ? { outside: this.ctx.m.projects.projects().map(p => p.path) } : { subfolders: opts.subfolders !== false },
    )
    this.lists.set(`${projectId}\n${engine}`, list)
    const live = adapter.nativeLive?.(list.sessions)
    const owners = this.owners()
    const folders = chat ? await Promise.all(list.sessions.map(s => existingDir(s.cwd))) : []
    return list.sessions.map((s, i) => ({
      id: s.id,
      ...(chat ? { folder: folders[i] } : {}),
      title: s.title,
      firstPrompt: s.firstPrompt,
      lastPrompt: s.lastPrompt,
      branch: s.branch,
      subdir: s.subdir,
      updatedAt: s.updatedAt,
      size: s.size,
      model: s.model,
      source: s.source,
      ownerId: owners.get(s.id) ?? owners.get(s.file) ?? null,
      live: live?.get(s.id) ?? null,
    }))
  }

  /** 第二步：读这几个会话的尾部，补最后一句、标题、模型、最后活动时间；预算是这次列表共用的 */
  async nativeSessionDetails(projectId: string, engine: EngineId, ids: unknown): Promise<NativeSessionDetail[]> {
    this.project(projectId)
    this.adapter(engine)
    const list = this.lists.get(`${projectId}\n${engine}`)
    if (!list || !Array.isArray(ids)) return []
    const wanted = ids.filter((id): id is string => typeof id === 'string' && UUID.test(id)).slice(0, 200)
    const out: NativeSessionDetail[] = []
    for await (const d of list.details(wanted))
      out.push({
        id: d.id,
        lastPrompt: d.lastPrompt,
        title: d.title,
        lastActive: d.lastActive,
        model: d.model,
        branch: d.branch,
        superseded: d.superseded,
        skipped: d.skipped,
      })
    return out
  }

  cancelNativeImport(token: string): void {
    this.imports.get(token)?.abort()
    this.imports.delete(token)
  }

  /** 多窗口同时打开设置共用一轮；每个来源 id 登记一次，失败不挡住其余会话。 */
  importCodexSessions(assignments: CodexSessionAssignments = {}): Promise<CodexSessionImportResult> {
    if (this.codexImport) return this.codexImport
    const run = this.ctx.m.events.batchSessions(() => this.readCodexSessions(assignments))
    this.codexImport = run
    void run
      .finally(() => {
        if (this.codexImport === run) this.codexImport = null
      })
      .catch(() => undefined)
    return run
  }

  private async readCodexSessions(assignments: CodexSessionAssignments): Promise<CodexSessionImportResult> {
    const list = await this.adapter('codex').nativeSessions('', { outside: [], all: true, readOnly: true })
    const projects = this.ctx.m.projects.projects().sort((a, b) => b.path.length - a.path.length)
    const result: CodexSessionImportResult = { groups: [], failed: [] }
    const byProject = new Map<string, NativeSessionList>()
    const projectless = new Set(assignments.projectless ?? [])
    for (const session of list.sessions) {
      let projectId = CHAT_PROJECT_ID
      const roots = assignments.projectRoots?.[session.id]
      const assigned = roots
        ? (
            await Promise.all(
              projects.map(async project =>
                (await Promise.all(roots.map(root => matchCwd(project.path, root, false)))).some(Boolean)
                  ? project
                  : null,
              ),
            )
          ).filter(project => project !== null)
        : []
      // Codex 里归了项目、而且那个项目在这边登记了：跟它走（工作树不在根目录下也算）。归属的项目这边对不上
      // （Codex 项目的文件夹改名、搬走了）时不当成项目外，照工作目录找；明确标了项目外、又没有归属的才放进「对话」
      if (assigned.length) projectId = assigned[0].id
      if (assigned.length || !projectless.has(session.id)) {
        for (const project of assigned.length ? assigned : projects) {
          if (session.cwd && (await matchCwd(project.path, session.cwd, true))) {
            projectId = project.id
            break
          }
        }
      }
      let group = byProject.get(projectId)
      if (!group) {
        group = { ...list, sessions: [] }
        byProject.set(projectId, group)
      }
      group.sessions.push(session)
    }
    for (const [projectId, list] of byProject) {
      this.lists.set(`${projectId}\ncodex`, list)
      const group = {
        projectId,
        total: list.sessions.length,
        imported: 0,
        existing: 0,
        updated: 0,
        sessionIds: [] as string[],
      }
      result.groups.push(group)
      for (const session of list.sessions) {
        try {
          const imported = await this.importNative(projectId, 'codex', session.id, { readOnly: true })
          if ('ownerId' in imported) {
            group.existing++
            group.sessionIds.push(imported.ownerId)
            const record = this.ctx.records.get(imported.ownerId)
            if (record && (await this.refreshCodexRegistration(record, session, projectId))) group.updated++
          } else if ('sessionId' in imported) {
            group.imported++
            group.sessionIds.push(imported.sessionId)
            if (session.archived) this.ctx.m.events.patchRecord(imported.sessionId, { archivedAt: session.updatedAt })
          }
        } catch (error) {
          result.failed.push({
            id: session.id,
            title: session.title,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }
    }
    return result
  }

  private async refreshCodexRegistration(
    record: SessionRecord,
    source: NativeListedSession,
    projectId: string,
  ): Promise<boolean> {
    const { ctx } = this
    const previous = record.imported
    // 只跟随从这个线程导入的对话。像素星空自己开的会话、已启动的副本占着线程但不动它们：
    // 补内容要打上导入标记，标题、空闲时间、打开时的检查都会跟着变（docs/ui/codex-import-all.md §7）
    if (previous?.engine !== 'codex' || previous.sessionId !== source.id || previous.forked) return false
    const imp = previous
    const rt = ctx.runtimes.get(record.id)
    if ((rt && (rt.snapshot.state !== 'idle' || rt.pumping || rt.stopping)) || ctx.changingSessions.has(record.id))
      return false
    if (imp.registration && record.projectId !== projectId) ctx.m.events.patchRecord(record.id, { projectId })
    // 列表时间精确到秒：最近三秒和仍开着的线程继续核对；长期未变的历史不加载进 runtime。
    if (
      imp.shown > 0 &&
      imp.registration?.updatedAt === source.updatedAt &&
      !imp.registration.live &&
      Date.now() > source.updatedAt + 3000
    )
      return false
    const mine =
      record.engine === 'codex'
        ? { sessionId: record.engineSessionId, pendingRewind: record.pendingRewind }
        : { sessionId: record.engineSessions?.codex?.id, pendingRewind: record.engineSessions?.codex?.pendingRewind }
    if (mine.pendingRewind || mine.sessionId !== source.id) return false
    const adapter = this.adapter('codex')
    const live = adapter.nativeLive?.([{ id: source.id, mtimeMs: source.mtimeMs }]).get(source.id)
    ctx.changingSessions.add(record.id)
    try {
      let added = 0
      if (imp.shown === 0) {
        const read = await adapter.readNativeSession(record.cwd, source.id, { turns: TURNS, live: !!live })
        if (!read) throw new Error(NATIVE_TEXT.gone)
        if (!ctx.records.has(record.id)) return false
        if (read.shown) {
          const items = [
            this.divider('codex', read.source, false, read.turns, Math.max(0, read.turns - read.shown), read.summary),
            ...read.items,
          ]
          this.replace(record.id, items)
          // 读的时候等过：记录重新取最新的再改
          const latest = ctx.records.get(record.id)!.engineSessions
          ctx.m.events.patchRecord(record.id, {
            imported: { ...imp, turns: read.turns, shown: read.shown },
            engineSessions: { ...latest, codex: { ...latest?.codex, id: source.id, seen: lastItemId(items) } },
          })
          added = read.shown
        }
      } else added = (await this.newer(record.id, imp, adapter, true)).added
      if (!ctx.records.has(record.id)) return false
      const current = ctx.records.get(record.id)!
      const refreshed = current.imported?.sessionId === source.id && !current.imported.forked ? current.imported : imp
      ctx.m.events.patchRecord(record.id, {
        ...(imp.registration
          ? {
              imported: {
                ...refreshed,
                registration: { updatedAt: source.updatedAt, ...(live ? { live: true } : {}) },
              },
            }
          : {}),
        ...(!current.titleEdited ? { title: normalizeSessionTitle(source.title) } : {}),
        ...(added ? { updatedAt: Math.max(current.updatedAt, source.updatedAt) } : {}),
      })
      return added > 0
    } finally {
      // 批量同步没打开过的会话时，newer 临时读出的行位置只用到重写完成。
      if (!ctx.runtimes.has(record.id) && !ctx.m.sessions.transitioning(record.id)) ctx.store.releaseIndex(record.id)
      ctx.changingSessions.delete(record.id)
    }
  }

  /** 最上面的分隔条：来自哪个引擎、哪里、几轮、还有几轮没显示（有就带「加载更早的」按钮） */
  private divider(
    engine: EngineId,
    source: 'terminal' | 'other',
    copy: boolean,
    turns: number,
    missing: number,
    detail: string | null,
    id: string = randomUUID(),
    legacy = false,
  ): NoticeItem {
    return {
      kind: 'notice',
      id,
      level: 'info',
      text: NATIVE_TEXT.divider(source, copy, turns, missing, ENGINES[engine].name, legacy),
      detail,
      ...(missing > 0 ? { action: { kind: 'native-earlier' as const, count: missing } } : {}),
    }
  }

  /**
   * 导入成一个新对话。mode 'inplace'：原地接着（--resume X，往同一个文件写）；'copy'：复制一份接着聊（分叉，原会话一个字节不动）。
   * 已被占用返回 ownerId，原地导入时正开着返回 live，记录不在了抛错；token 用来取消和对应进度事件
   */
  async importNative(
    projectId: string,
    engine: EngineId,
    nativeId: string,
    opts: { mode?: 'inplace' | 'copy'; settings?: Partial<SessionSettings>; token?: string; readOnly?: boolean } = {},
  ): Promise<NativeImportResult> {
    const { ctx } = this
    const m = ctx.m
    const project = this.project(projectId)
    const adapter = this.adapter(engine)
    if (typeof nativeId !== 'string' || !UUID.test(nativeId)) throw new Error('会话 id 不对')
    let copy = opts.mode === 'copy'
    const owner = this.owners(opts.readOnly).get(nativeId)
    if (owner) return { ownerId: owner }
    const summary = this.lists.get(`${projectId}\n${engine}`)?.sessions.find(s => s.id === nativeId)
    const cwd = summary?.cwd ?? project.path
    const live = adapter.nativeLive?.([{ id: nativeId, mtimeMs: 0 }]).get(nativeId) ?? null
    if (!opts.readOnly && !copy && (live === 'terminal' || live === 'other')) return { live }

    const abort = new AbortController()
    const token = opts.token
    if (token) this.imports.set(token, abort)
    let read: NativeRead | null
    try {
      read = await adapter.readNativeSession(cwd, nativeId, {
        turns: TURNS,
        signal: abort.signal,
        // 正开着：末尾还没结束的一轮不导入
        live: live !== null,
        onProgress: (done, total) => {
          if (token && total >= PROGRESS_BYTES) ctx.opts.emit({ kind: 'native_import', token, read: done, total })
        },
      })
    } catch (err) {
      if (abort.signal.aborted) throw new Error(NATIVE_TEXT.cancelled)
      throw err
    } finally {
      if (token && this.imports.get(token) === abort) this.imports.delete(token)
    }
    if (abort.signal.aborted) throw new Error(NATIVE_TEXT.cancelled)
    if (!read) throw new Error(NATIVE_TEXT.gone)
    // 旧格式的线程（Codex）不能原地回退：一律复制成新线程接着聊
    const legacy = !!read.copyOnly
    copy ||= legacy && !opts.readOnly
    if (copy && !read.at) throw new Error(NATIVE_TEXT.nothingToCopy)
    // 读文件期间可能被别的对话占用了
    const sid = read.sessionId ?? nativeId
    const owners2 = this.owners(opts.readOnly)
    const owner2 = owners2.get(nativeId) ?? owners2.get(sid)
    if (owner2) return { ownerId: owner2 }

    // 对话的工作目录跟着会话原来的目录（Codex 读线程时给；核对过在项目下面才用，没有列表缓存的 /resume <id> 也靠它拿到子文件夹）
    // 聊天：原文件夹还在就在那里运行，没有就按普通聊天开 chats/<id>（codex-resume.md §12.3）
    const chat = project.id === CHAT_PROJECT_ID
    const where = !chat && read.cwd ? await matchCwd(project.path, read.cwd, true) : null
    // 和项目根目录是同一个目录（Windows 上只差大小写 / 末尾分隔符）就用项目路径，不然会被当成「同名的子文件夹」
    const home = chat
      ? ((await existingDir(read.cwd ?? summary?.cwd ?? '')) ?? project.path)
      : where
        ? where.subdir === null
          ? project.path
          : read.cwd!
        : cwd
    const missing = Math.max(0, read.turns - read.shown)
    const items: Item[] = [
      this.divider(engine, read.source, copy, read.turns, missing, read.summary, undefined, legacy),
      // 像素星空以前用过的线程：中转写进去的聊天读不出来，说一声
      ...(read.pixelsky
        ? [{ kind: 'notice', id: randomUUID(), level: 'info', text: NATIVE_TEXT.pixelskyThread, detail: null } as const]
        : []),
      ...read.items,
    ]
    const seen = lastItemId(items)
    const record = m.sessions.createSession(
      { ...(opts.settings ?? {}), projectId, engine, rememberChoices: false },
      home === project.path ? undefined : home,
    )
    ctx.store.replaceItems(record.id, items)
    const imported: ImportedSession = {
      engine,
      sessionId: sid,
      at: Date.now(),
      turns: read.turns,
      shown: read.shown,
      ...(opts.readOnly && summary
        ? { registration: { updatedAt: summary.updatedAt, ...(live ? { live: true } : {}) } }
        : {}),
      ...(copy ? { forked: true } : {}),
      source: read.source,
    }
    // seen 和每轮结束时写的是同一个意思：这个引擎上下文里最后一条对话条目
    m.events.patchRecord(record.id, {
      title: normalizeSessionTitle(read.title),
      ...(opts.readOnly && summary ? { updatedAt: summary.updatedAt, model: read.model } : {}),
      imported,
      ...(copy
        ? {
            engineSessionId: null,
            pendingFork: { from: sid, at: read.at! },
            engineSessions: { [engine]: { id: null, seen } },
          }
        : { engineSessionId: sid, engineSessions: { [engine]: { id: sid, seen } } }),
    })
    m.events.broadcastSessions()
    return { sessionId: record.id, model: read.model, turns: read.turns, shown: read.shown }
  }

  /**
   * 从终端（TUI）模式切回时补轮次（docs/ui/tui-toggle.md §5.4）：
   * 不要求 imported；sid 用 engineSessionId；锚点用最近用户条目。
   * mismatched 表示锚点不在当前分支上（对不上了）。
   */
  async syncFromTui(
    id: string,
    /** 重启后打开时标记已经先清掉了：清之前记下的位置（Antigravity、Pixel 从这往后补） */
    savedMark?: import('@pixelsky/protocol').TuiMark | null,
  ): Promise<{ added: number; mismatched: boolean }> {
    // 终端里的用量在补完条目之后记（统计行排在补上的轮次后面，§14）。对不上也记；报错（正忙）时界面留在终端模式、
    // 之后重试，这次不记，免得记两次。重启后打开时标记已经清掉，切过去的时间在 tuiSince 里
    const result = await this.syncTuiTurns(id, savedMark)
    const rt = this.ctx.runtimes.get(id)
    const since = rt?.tuiSince ?? rt?.snapshot.record.tui?.since
    if (rt) rt.tuiSince = undefined
    if (since) this.ctx.m.usage.recordTuiUsage(id, since)
    // 终端已经关了：最后几秒里结束的补上，没跑完的算停了。读不到不影响切回
    if (since) await this.readTuiRuns(id, since, false).catch(() => {})
    return result
  }

  /** 切到终端后开始看终端里改的模型、强度，概况跟着变；不补轮次，切回时 syncFromTui 照旧补（docs/ui/tui-toggle.md §13.1） */
  watchTui(id: string): void {
    this.unwatchTui(id)
    const record = this.ctx.runtimes.get(id)?.snapshot.record
    if (!record?.engineSessionId || !this.ctx.adapters[record.engine]?.tuiSettings) return
    const timer = setInterval(
      () =>
        void this.tuiSettingsTick(id)
          .then(() => this.tuiContextTick(id))
          .then(() => this.tuiRunsTick(id))
          .catch(() => {}),
      TUI_SETTINGS_EVERY,
    )
    timer.unref?.()
    this.tuiWatches.set(id, { timer, model: record.model, effort: record.effort, busy: false })
  }

  unwatchTui(id: string): void {
    const watch = this.tuiWatches.get(id)
    if (!watch) return
    clearInterval(watch.timer)
    this.tuiWatches.delete(id)
  }

  /** 看一眼（定时器调，测试直接调） */
  async tuiSettingsTick(id: string): Promise<void> {
    const { ctx } = this
    const watch = this.tuiWatches.get(id)
    if (!watch) return
    const rt = ctx.runtimes.get(id)
    const record = rt?.snapshot.record
    if (!rt || !record?.tui || !record.engineSessionId || ctx.closing) return this.unwatchTui(id)
    const adapter = ctx.adapters[record.engine]
    // 正在切回（syncFromTui 占着会话）时不动，它自己改
    if (watch.busy || !adapter?.tuiSettings || ctx.changingSessions.has(id)) return
    watch.busy = true
    try {
      const launched = { model: watch.model, effort: watch.effort }
      const changed = await adapter.tuiSettings(record.cwd, record.engineSessionId, record.tui.since, launched, record)
      // await 之后重新取：期间可能切回了界面、换了引擎
      const now = rt.snapshot.record
      if (changed === null || this.tuiWatches.get(id) !== watch || !now.tui || ctx.changingSessions.has(id)) return
      // 没变的项按切过去时的算：终端里改了又改回来，会话也跟着回去
      const patch: { model?: string | null; effort?: Effort | null } = tuiSettingsPatch(now, {
        model: changed.model ?? watch.model ?? undefined,
        effort: changed.effort ?? watch.effort ?? undefined,
      })
      if (!changed.model && watch.model === null && now.model !== null) patch.model = null
      if (!changed.effort && watch.effort === null && now.effort !== null) patch.effort = null
      if (Object.keys(patch).length) await ctx.m.sessions.update(id, { ...patch, rememberChoices: false })
      // 换模型会把上下文占用标成过期：紧接着重发一次
      if (patch.model !== undefined) watch.context = undefined
    } finally {
      watch.busy = false
    }
  }

  /** 终端里聊的轮次，上下文占用跟着变（docs/ui/tui-toggle.md §13.2）：记录里最后一次请求的计数变了才发 */
  async tuiContextTick(id: string): Promise<void> {
    const { ctx } = this
    const watch = this.tuiWatches.get(id)
    if (!watch) return
    const rt = ctx.runtimes.get(id)
    const record = rt?.snapshot.record
    const adapter = record && ctx.adapters[record.engine]
    if (!rt || !record?.engineSessionId || !adapter?.tuiContext || watch.busy) return
    watch.busy = true
    try {
      const got = await adapter.tuiContext(record.cwd, record.engineSessionId, record)
      const key = got ? JSON.stringify(got) : undefined
      if (!got?.used || !got.model || key === watch.context || this.tuiWatches.get(id) !== watch) return
      if (!rt.snapshot.record.tui || ctx.changingSessions.has(id)) return
      watch.context = key
      const prev = rt.snapshot.context ?? rt.lastContext
      const window =
        got.window ??
        (prev?.model === got.model ? prev.window : null) ??
        officialPrice(got.model)?.contextWindow ??
        null
      ctx.m.events.apply(id, {
        type: 'context',
        context: {
          ...got,
          window,
          observedAt: Date.now(),
          source: 'request',
          stale: false,
          compacting: false,
          diagnostic: null,
          diagnosticStale: false,
        },
      })
    } finally {
      watch.busy = false
    }
  }

  /** 终端里派的编排、子智能体，概况和智能体追踪跟着变（docs/ui/tui-toggle.md §13.3）；没变不发 */
  async tuiRunsTick(id: string): Promise<void> {
    const watch = this.tuiWatches.get(id)
    const since = this.ctx.runtimes.get(id)?.snapshot.record.tui?.since
    if (!watch || !since || watch.busy || this.ctx.changingSessions.has(id)) return
    watch.busy = true
    try {
      await this.readTuiRuns(id, since, true, () => this.tuiWatches.get(id) === watch)
    } finally {
      watch.busy = false
    }
  }

  private async readTuiRuns(id: string, since: number, live: boolean, current = () => true): Promise<void> {
    const rt = this.ctx.runtimes.get(id)
    const record = rt?.snapshot.record
    if (!rt || !record?.engineSessionId) return
    const found = await this.ctx.adapters[record.engine]?.tuiRuns?.(record, since, live)
    if (!found || !current()) return
    // 切过去之前就有的留着原来的：界面里实时记下的比文件里读回来的全（Codex 的 token、Claude 的结果文字）
    const old = rt.snapshot.runs
    const keep = <T extends { id: string; startedAt: number }>(before: T[], now: T[]): T[] => {
      const fresh = now.filter(x => x.startedAt >= since || !before.some(y => y.id === x.id))
      return [...before.filter(x => !fresh.some(y => y.id === x.id)), ...fresh]
    }
    const runs = { workflows: keep(old.workflows, found.workflows), agents: keep(old.agents, found.agents) }
    if (JSON.stringify(runs) !== JSON.stringify(old)) this.ctx.m.events.apply(id, { type: 'runs', runs })
  }

  private async syncTuiTurns(
    id: string,
    savedMark: import('@pixelsky/protocol').TuiMark | null | undefined,
  ): Promise<{ added: number; mismatched: boolean }> {
    const { ctx } = this
    const m = ctx.m
    const rt = m.sessions.runtime(id)
    const record = rt.snapshot.record
    const sid = record.engineSessionId
    if (!sid) return { added: 0, mismatched: false }
    const adapter = this.adapter(record.engine)
    if (!adapter.newerNativeTurns && !adapter.newerSinceMark) return { added: 0, mismatched: false }
    const idle = rt.snapshot.state === 'idle' && !rt.pumping && !rt.stopping
    if (ctx.changingSessions.has(id) || !idle)
      throw new Error(ctx.changingSessions.has(id) ? '正在处理这个会话，请稍后重试' : '任务运行中，结束后再试')
    ctx.changingSessions.add(id)
    try {
      const all = rt.snapshot.items.filter(item => item.kind === 'user')
      let found: { items: Item[]; shown: number; changed?: SettingsChange } | null = null
      if (adapter.newerSinceMark) {
        // 从切过去时记下的位置往后取（Antigravity §12.7、Pixel §12.8）；当时没读到位置就对不上
        const mark = savedMark ?? record.tui?.mark
        found = mark ? await adapter.newerSinceMark(record.cwd, sid, mark) : null
        // 新对话切过去一句没说：Pixel 预留的会话文件没写出来，清掉 id，免得下次发消息当成「会话文件不在了」
        if (found && !found.items.length && adapter.hasNativeSession && !adapter.hasNativeSession(record))
          m.events.patchRecord(id, { engineSessionId: null })
      } else if (all.length === 0) {
        // 新对话：还没有用户条目，整段读最近轮次。终端里一句没说时 Claude Code 不建记录文件，读不到＝没有可补的，不算对不上
        found = (await adapter.readNativeSession?.(record.cwd, sid, { turns: 50 })) ?? { items: [], shown: 0 }
      } else if (adapter.newerNativeTurns) {
        // 重试 / 重连的条目 id（x-retry-y）不是 uuid，但发给引擎时就用它，原生记录里原样有（2026-11-12 核对过 Claude 的记录）：
        // 一样当锚点，跳过的话会从更早的一条算起，把重试的那一轮当成终端里新聊的再补一遍
        for (const user of all.slice(-8).reverse()) {
          found = await adapter.newerNativeTurns(record.cwd, sid, user.id, {
            turns: 50,
            afterTurn: true,
          })
          if (found) break
        }
      }
      // 终端里改了模型 / 强度：会话设置跟上，不记成新会话的默认值（docs/ui/tui-toggle.md §13）。轮次对不上、没聊也跟
      // 不是从终端模式切回的（自己开的终端里接着聊）：看已知的最后一轮之后的，有新轮次才跟。
      // 那个终端不是带着会话设置起的，不能和会话设置比，只认终端里真的换过的
      const tui = rt.tuiSince ?? record.tui?.since
      const since = tui ?? Math.max(record.updatedAt, all.at(-1)?.createdAt ?? 0)
      const launched = tui ? { model: record.model, effort: record.effort } : { model: null, effort: null }
      const changed =
        adapter.tuiSettings && (tui || found?.items.length)
          ? await adapter.tuiSettings(record.cwd, sid, since, launched, record).catch(() => null)
          : found?.changed
      const settings = tuiSettingsPatch(rt.snapshot.record, changed ?? undefined)
      const applied =
        Object.keys(settings).length > 0 &&
        (await m.sessions.update(id, { ...settings, rememberChoices: false }).then(
          () => true,
          () => false,
        ))
      if (!found) return { added: 0, mismatched: true }
      if (!found.items.length) return { added: 0, mismatched: false }
      const tagged = found.items.map(item => (item.kind === 'user' ? { ...item, source: 'tui' as const } : item))
      if (applied)
        tagged.push({
          kind: 'notice',
          id: randomUUID(),
          level: 'info',
          text: NATIVE_TEXT.tuiSettings([settings.model, settings.effort].filter(Boolean).join(' · ')),
          detail: null,
        })
      const notice = {
        kind: 'notice' as const,
        id: randomUUID(),
        level: 'info' as const,
        text: NATIVE_TEXT.tuiSynced(found.shown),
        detail: null,
      }
      const old = rt.snapshot.items
      const next = [...old, notice, ...tagged]
      this.replace(id, next)
      // await 之后重新取记录（期间可能换了引擎、改了设置）；它读到的位置只在原来已经看完全部对话时才挪到最后，
      // 否则中间没交接的轮次（换引擎前聊的）会被跳过
      const latest = ctx.records.get(id)!
      const entry = latest.engineSessions?.[record.engine]
      const at = entry?.seen ? old.findIndex(item => item.id === entry.seen) : -1
      const caughtUp = !entry || (at >= 0 && !hasHandoffContent(old.slice(at + 1)))
      m.events.patchRecord(id, {
        engineSessions: {
          ...latest.engineSessions,
          [record.engine]: { ...entry, id: sid, seen: caughtUp ? next.at(-1)!.id : (entry?.seen ?? null) },
        },
      })
      if (!rt.snapshot.record.tui) await this.dropIdle(id)
      return { added: found.shown, mismatched: false }
    } finally {
      ctx.changingSessions.delete(id)
    }
  }

  /**
   * 对导入的对话做一件事：earlier 加载更早的、sync 补上终端里新聊的、check 只看有没有新聊的（有就在末尾加提示）、
   * copy 把原地导入的对话改成复制的（启动时发现终端里正开着）
   */
  async nativeAction(id: string, kind: unknown): Promise<NativeActionResult> {
    const { ctx } = this
    if (typeof kind !== 'string' || !ACTIONS.includes(kind as NativeAction)) throw new Error('操作不对')
    const action = kind as NativeAction
    const rt = ctx.m.sessions.runtime(id)
    const imp = rt.snapshot.record.imported
    // 像素星空自己开的会话：终端里 claude --resume / codex resume 接着聊过的也自动补上（docs/ui/native-sync.md §3）
    if (!imp) {
      if (action !== 'check' && action !== 'sync') throw new Error('这个对话不是接着本机会话来的')
      return this.syncOwn(id)
    }
    const adapter = this.adapter(imp.engine)
    const idle = rt.snapshot.state === 'idle' && !rt.pumping && !rt.stopping
    if (ctx.changingSessions.has(id) || !idle) {
      if (action === 'check' || action === 'sync') return { added: 0 }
      throw new Error(ctx.changingSessions.has(id) ? '正在处理这个会话，请稍后重试' : '任务运行中，结束后再试')
    }
    if (action !== 'earlier' && imp.forked) return { added: 0 }
    // 看不出终端里新聊了什么的引擎（Antigravity、oh-my-pi）：打开时的检查不报错
    if ((action === 'check' || action === 'sync') && !adapter.newerNativeTurns) return { added: 0 }
    // 按导入的那个引擎看：换了引擎的话，当前引擎的会话 id 和待执行的回退都不是原会话的，原引擎的存在 engineSessions 里
    const mine = this.followed(rt.snapshot.record, imp)
    // 回退了还没发消息：原生记录要等下次启动才截到 pendingRewind，截断点之后读到的都是刚回退掉的轮次，不是终端里新聊的
    // 对话已经不接着原会话了（回退找不到截断点、旧格式回退失败、回退到第一条：换了新的引擎会话），原会话里截断点之后的轮次也不是新聊的
    if ((action === 'check' || action === 'sync') && (mine.pendingRewind || mine.sessionId !== imp.sessionId))
      return { added: 0 }
    // 复制一份只对「现在还接着原会话」的对话有意义：执行者是导入的那个引擎，且它记的线程 id 还是原会话的。
    // 否则（换了引擎、回退换了新线程）会从原会话分叉出一份和对话内容对不上的上下文
    if (action === 'copy' && (!mine.executor || mine.sessionId !== imp.sessionId))
      throw new Error(NATIVE_TEXT.notFollowing)
    ctx.changingSessions.add(id)
    try {
      if (action === 'earlier') return await this.earlier(id, imp, adapter)
      if (action === 'copy') return await this.toCopy(id, imp, adapter)
      const result = await this.newer(id, imp, adapter, action === 'sync')
      return this.liveNow(imp.engine, imp.sessionId) ? { ...result, live: true } : result
    } finally {
      ctx.changingSessions.delete(id)
    }
  }

  /**
   * 补上终端里新聊的之后：空闲开着的引擎进程不知道这些轮次（Claude Code 不重读记录），下一条消息还会接在旧的位置上、
   * 记录分叉。关掉它，下一条消息重新启动、从记录接着。调用方持有 changingSessions，期间不会开始新的一轮
   */
  private async dropIdle(id: string): Promise<void> {
    // 只看已有的运行时：没打开过的会话（批量读 Codex 时）没有进程，不能顺手建一个运行时常驻
    const rt = this.ctx.runtimes.get(id)
    if (!rt?.session) return
    if (rt.idleTimer) {
      clearTimeout(rt.idleTimer)
      rt.idleTimer = null
    }
    const stale = rt.session
    rt.session = null
    await stale.close()
  }

  /** 终端或别的程序（不算像素星空自己的进程）现在开着这个原生会话 */
  private liveNow(engine: EngineId, sessionId: string): boolean {
    const state = this.ctx.adapters[engine]?.nativeLive?.([{ id: sessionId, mtimeMs: 0 }]).get(sessionId)
    return state === 'terminal' || state === 'other'
  }

  /** 自己开的会话自动补上：空闲、不在终端模式（那边切回时自己补）、有原生会话时才查；对不上就什么都不做 */
  private async syncOwn(id: string): Promise<NativeActionResult> {
    const { ctx } = this
    const rt = ctx.m.sessions.runtime(id)
    const record = rt.snapshot.record
    const idle = rt.snapshot.state === 'idle' && !rt.pumping && !rt.stopping
    if (!record.engineSessionId || record.tui || record.pendingRewind || record.pendingFork) return { added: 0 }
    if (!idle || ctx.changingSessions.has(id) || !ctx.adapters[record.engine]?.newerNativeTurns) return { added: 0 }
    // 一句都没发过的新对话不整段读原生记录（syncFromTui 在没有用户条目时会整段读）
    if (!rt.snapshot.items.some(item => item.kind === 'user')) return { added: 0 }
    const { added } = await this.syncFromTui(id)
    return this.liveNow(record.engine, record.engineSessionId) ? { added, live: true } : { added }
  }

  /**
   * 导入的那个引擎现在的状态：执行者是它时看记录本身的 engineSessionId / pendingRewind，
   * 换了引擎时它们属于别的引擎，这个引擎的存在 engineSessions 里
   */
  private followed(
    record: SessionRecord,
    imp: ImportedSession,
  ): { executor: boolean; sessionId: string | null | undefined; pendingRewind: string | null | undefined } {
    if (record.engine === imp.engine)
      return { executor: true, sessionId: record.engineSessionId, pendingRewind: record.pendingRewind }
    const entry = record.engineSessions?.[imp.engine]
    return { executor: false, sessionId: entry?.id, pendingRewind: entry?.pendingRewind }
  }

  /** 加载更早的：从最早一条用户条目往前再取 50 轮，插在分隔条和原来的第一条之间 */
  private async earlier(id: string, imp: ImportedSession, adapter: ReturnType<HostNative['adapter']>) {
    const { ctx } = this
    const rt = ctx.m.sessions.runtime(id)
    const items = rt.snapshot.items
    const first = items.find(item => item.kind === 'user')
    if (!first) throw new Error(NATIVE_TEXT.earlierGone)
    const older = await adapter.readNativeSession(rt.snapshot.record.cwd, imp.sessionId, {
      turns: TURNS,
      before: first.id,
    })
    if (!older) throw new Error(NATIVE_TEXT.earlierGone)
    const head = items[0]?.kind === 'notice' ? items[0] : null
    const rest = head ? items.slice(1) : items
    const shown = imp.shown + older.shown
    const missing = older.hasEarlier ? Math.max(1, imp.turns - shown) : 0
    // 越过压缩边界：压缩条目上面说一句，这些轮次模型只看到压缩摘要
    const loaded = older.items.flatMap<Item>(item =>
      item.kind === 'compaction'
        ? [{ kind: 'notice', id: randomUUID(), level: 'info', text: NATIVE_TEXT.summaryOnly, detail: null }, item]
        : [item],
    )
    const next = [
      this.divider(
        imp.engine,
        older.source,
        !!imp.forked,
        imp.turns,
        missing,
        head?.detail ?? null,
        head?.id,
        imp.forked && !!older.copyOnly,
      ),
      ...loaded,
      ...rest,
    ]
    this.replace(id, next)
    ctx.m.events.patchRecord(id, { imported: { ...imp, shown } })
    return { added: older.shown }
  }

  /** 整个条目列表换掉：先落盘再广播 */
  private replace(id: string, items: Item[]): void {
    this.ctx.store.replaceItems(id, items)
    this.ctx.m.events.apply(id, { type: 'items_reset', items })
  }

  /**
   * 对话里认识的、记录里终端之后新加的轮次：从最近几条用户条目（id 是记录里的 uuid）往前找，
   * 第一个在当前分支上的就是像素星空认识的最后位置
   */
  private async findNewer(
    record: SessionRecord,
    items: readonly Item[],
    imp: ImportedSession,
    adapter: ReturnType<HostNative['adapter']>,
  ) {
    if (!adapter.newerNativeTurns) throw new Error(NATIVE_TEXT.unsupported)
    const users = items
      .filter(item => item.kind === 'user' && UUID.test(item.id))
      .slice(-8)
      .reverse()
    for (const user of users) {
      const found: NewerTurns | null = await adapter.newerNativeTurns(record.cwd, imp.sessionId, user.id, {
        turns: TURNS,
        afterTurn: true,
      })
      if (found) return found
    }
    return null
  }

  private async newer(
    id: string,
    imp: ImportedSession,
    adapter: ReturnType<HostNative['adapter']>,
    apply: boolean,
  ): Promise<NativeActionResult> {
    const { ctx } = this
    const m = ctx.m
    const record = ctx.records.get(id)!
    const old = ctx.runtimes.get(id)?.snapshot.items ?? (await ctx.store.loadItemsAsync(id)).items
    const found = await this.findNewer(record, old, imp, adapter)
    if (!ctx.records.has(id)) return { added: 0 }
    const stale = old.findIndex(item => item.kind === 'notice' && item.action?.kind === 'native-sync')
    if (!found || found.turns === 0) return { added: 0 }
    const without = stale >= 0 ? old.filter((_, i) => i !== stale) : old
    if (!apply) {
      const notice: NoticeItem = {
        kind: 'notice',
        id: randomUUID(),
        level: 'info',
        text: NATIVE_TEXT.newer(found.turns),
        detail: null,
        action: { kind: 'native-sync', count: found.turns },
      }
      if (stale >= 0) this.replace(id, [...without, notice])
      else m.events.apply(id, { type: 'item_completed', item: notice })
      return { added: found.turns }
    }
    const done: NoticeItem = {
      kind: 'notice',
      id: randomUUID(),
      level: 'info',
      text: NATIVE_TEXT.synced(found.shown),
      detail: null,
    }
    const next = [...without, done, ...found.items]
    // 这些轮次本来就在 Claude 的上下文里：它读到的位置跟着挪到最后。前提是它原来已经看完了现有的全部对话
    // findNewer 等过：engineSessions 重新取最新的
    const sessions = ctx.records.get(id)!.engineSessions
    const entry = sessions?.[imp.engine]
    const at = entry?.seen ? old.findIndex(item => item.id === entry.seen) : -1
    const caughtUp = at >= 0 && !hasHandoffContent(old.slice(at + 1))
    this.replace(id, next)
    await this.dropIdle(id)
    m.events.patchRecord(id, {
      imported: { ...imp, turns: imp.turns + found.turns, shown: imp.shown + found.shown },
      ...(entry && caughtUp
        ? { engineSessions: { ...sessions, [imp.engine]: { ...entry, seen: lastItemId(next) } } }
        : {}),
    })
    return { added: found.shown }
  }

  /** 原地导入的对话改成「复制一份接着聊」：启动时发现终端里正开着。从像素星空认识的最后位置分叉，然后界面重发那条消息 */
  private async toCopy(
    id: string,
    imp: ImportedSession,
    adapter: ReturnType<HostNative['adapter']>,
  ): Promise<NativeActionResult> {
    const { ctx } = this
    const m = ctx.m
    const rt = m.sessions.runtime(id)
    const record = rt.snapshot.record
    let at = record.pendingRewind ?? null
    if (!at) {
      const found = await this.findNewer(record, rt.snapshot.items, imp, adapter)
      at = found?.base ?? (await adapter.readNativeSession(record.cwd, imp.sessionId, { turns: 1 }))?.at ?? null
    }
    if (!at) throw new Error(NATIVE_TEXT.gone)
    if (rt.idleTimer) {
      clearTimeout(rt.idleTimer)
      rt.idleTimer = null
    }
    // 启动失败留下的会话对象不再用：下一条消息按新的记录重新启动
    const old = rt.session
    rt.session = null
    await old?.close()
    const entry = record.engineSessions?.[imp.engine]
    m.events.patchRecord(id, {
      engineSessionId: null,
      pendingRewind: null,
      pendingFork: { from: imp.sessionId, at },
      // 启动失败的那条消息会重发，不用再作为交接带一次
      engineSessions: {
        ...record.engineSessions,
        [imp.engine]: { ...entry, id: null, seen: lastItemId(rt.snapshot.items) },
      },
      imported: { ...imp, forked: true },
    })
    return { added: 0 }
  }
}

/** 是存在的文件夹就原样返回；空串、不在了、不是文件夹为 null */
async function existingDir(path: string): Promise<string | null> {
  if (!path) return null
  return stat(path).then(
    s => (s.isDirectory() ? path : null),
    () => null,
  )
}
