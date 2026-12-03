// 项目菜单「导入对话 ›」：只读这个项目文件夹（含子文件夹）里其他工具留下的对话，勾选几个一起导入。
// 列表、计数、勾选是纯函数（测试直接覆盖）；读列表和导入走 engine store，导入沿用「接着会话」那一套（resume/choose.ts 的规则）
import type { NativeImportResult, NativeSessionSummary } from '@pixelsky/protocol'
import { tr } from '@/i18n/core'
import { importNativeSession, listNativeSessions } from '@/features/engine/store'
import { mapLimit, refreshResumeCounts } from '@/features/resume/hint'
import { RESUME_ENGINE_NAMES, type ResumeEngine } from '@/features/resume/store'
import { IMPORT_TOOLS } from '@/features/settings/projects/importModel'

/** 能读对话的工具，顺序就是二级菜单和卡片的顺序 */
export const SESSION_TOOLS: ReadonlyArray<{ id: ResumeEngine; name: string }> = (
  ['claude', 'codex', 'antigravity', 'omp'] as const
).map(id => ({ id, name: RESUME_ENGINE_NAMES[id] }))

/** 设置页能读项目清单、但还读不了对话的工具：选择框里收起来，点开才显示成「暂不支持」 */
export const UNSUPPORTED_TOOLS = IMPORT_TOOLS.filter(t => !SESSION_TOOLS.some(s => s.id === t.id))

/** 一个工具读出来的结果：rows 为 null 是还在读；error 是读不到的原因 */
export interface ToolSessions {
  rows: NativeSessionSummary[] | null
  error: string | null
}

export type ImportFilter = 'new' | 'all'

export const isImported = (row: Pick<NativeSessionSummary, 'ownerId'>): boolean => row.ownerId !== null

export function sessionCounts(rows: readonly NativeSessionSummary[]): { total: number; fresh: number } {
  return { total: rows.length, fresh: rows.filter(r => !isImported(r)).length }
}

/** 列表显示的行：从新到旧；「未导入」只留没被占用的；关键词匹配标题、第一句、最后一句、子文件夹、id 前缀 */
export function visibleRows(
  rows: readonly NativeSessionSummary[],
  filter: ImportFilter,
  keyword: string,
): NativeSessionSummary[] {
  const terms = keyword.toLowerCase().split(/\s+/).filter(Boolean)
  return rows
    .filter(r => filter === 'all' || !isImported(r))
    .filter(r => {
      if (!terms.length) return true
      const text = [r.title, r.firstPrompt, r.lastPrompt ?? '', r.subdir ?? ''].join('\n').toLowerCase()
      return terms.every(t => text.includes(t) || r.id.toLowerCase().startsWith(t))
    })
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
}

/** 表头的全选框：当前列表里能勾的（没导入的）全勾了 / 勾了一部分 / 没勾 */
export function selectState(
  rows: readonly NativeSessionSummary[],
  picked: ReadonlySet<string>,
): 'all' | 'some' | 'none' {
  const free = rows.filter(r => !isImported(r))
  const n = free.filter(r => picked.has(r.id)).length
  return n === 0 ? 'none' : n === free.length ? 'all' : 'some'
}

/** 点全选框：全勾了就把当前列表的都去掉，否则把当前列表能勾的都加上（别的工具、搜不到的保留） */
export function toggleAll(rows: readonly NativeSessionSummary[], picked: ReadonlySet<string>): Set<string> {
  const free = rows.filter(r => !isImported(r)).map(r => r.id)
  const next = new Set(picked)
  if (selectState(rows, picked) === 'all') free.forEach(id => next.delete(id))
  else free.forEach(id => next.add(id))
  return next
}

/** 正开着（终端或别的程序）的导入成复制一份，原对话不动；其余原地接着 */
export const importMode = (row: Pick<NativeSessionSummary, 'live'>): 'copy' | 'inplace' =>
  row.live === 'terminal' || row.live === 'other' ? 'copy' : 'inplace'

// ---------- 读取 ----------

/** 读一个项目全部能读对话的工具（同时读，单个失败只记原因） */
export async function readProjectSessions(
  projectId: string,
  list: (projectId: string, engine: ResumeEngine) => Promise<NativeSessionSummary[]> = (id, engine) =>
    listNativeSessions(id, { engine, subfolders: true }),
): Promise<Record<ResumeEngine, ToolSessions>> {
  const out = {} as Record<ResumeEngine, ToolSessions>
  await Promise.all(
    SESSION_TOOLS.map(async ({ id }) => {
      try {
        out[id] = { rows: await list(projectId, id), error: null }
      } catch (e) {
        out[id] = { rows: [], error: e instanceof Error ? e.message : String(e) }
      }
    }),
  )
  return out
}

// ---------- 导入 ----------

export interface ImportOutcome {
  /** 导入成功或本来就被占用的（行改成「已导入」） */
  done: Array<{ id: string; sessionId: string }>
  failed: Array<{ id: string; error: string }>
}

/**
 * 按顺序一个一个导入（宿主一次只导一个，读大的记录也慢，逐个跑不抢资源）。
 * 原地导入时发现刚被开着（列表之后才开的）就改成复制一份再导
 */
export async function importSessions(
  projectId: string,
  engine: ResumeEngine,
  rows: readonly NativeSessionSummary[],
  onProgress?: (i: number) => void,
  run: (nativeId: string, mode: 'inplace' | 'copy') => Promise<NativeImportResult> = (nativeId, mode) =>
    importNativeSession(projectId, nativeId, { engine, mode }),
): Promise<ImportOutcome> {
  const outcome: ImportOutcome = { done: [], failed: [] }
  await mapLimit(rows, 1, async row => {
    onProgress?.(outcome.done.length + outcome.failed.length)
    try {
      let result = await run(row.id, importMode(row))
      if ('live' in result) result = await run(row.id, 'copy')
      if ('ownerId' in result) outcome.done.push({ id: row.id, sessionId: result.ownerId })
      else if ('sessionId' in result) outcome.done.push({ id: row.id, sessionId: result.sessionId })
      else outcome.failed.push({ id: row.id, error: tr('resume.stillLive') })
    } catch (e) {
      outcome.failed.push({ id: row.id, error: e instanceof Error ? e.message : String(e) })
    }
  })
  // 「终端里有原来的 AI 会话」提示条的计数跟着变
  void refreshResumeCounts(projectId).catch(() => undefined)
  return outcome
}
