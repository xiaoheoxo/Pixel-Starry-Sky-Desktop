// 输入框 @ 引用别的对话（docs/ui/at-session.md §3）：读一个会话最后几轮，拼成给 AI 看的文字。
// 渲染和 pixelsky_threads 的 read_thread 同一套（historyRead：命令输出只留末尾，总长 20000 字封顶）
import { historyRead, historyTurns, type EngineHost } from '@pixelsky/engine'
import { ENGINES } from '@pixelsky/protocol'

export const QUOTE_MAX_TURNS = 5

export interface SessionQuote {
  title: string
  /** 一共几轮；0 表示还没有内容（text 为空） */
  turns: number
  text: string
}

export async function quoteSession(
  host: Pick<EngineHost, 'record' | 'historyItems' | 'projects'>,
  id: string,
  count: number,
): Promise<SessionQuote> {
  const record = host.record(id)
  if (!record) throw new Error('对话不存在')
  const title = record.title || '（无标题）'
  const items = await host.historyItems(id)
  const turns = historyTurns(items, record.engine)
  if (!turns.length) return { title, turns: 0, text: '' }
  const first = turns[0].number
  const last = turns.at(-1)!.number
  const start = Math.max(first, last - Math.min(Math.max(count, 1), QUOTE_MAX_TURNS) + 1)
  const project = host.projects().find(p => p.id === record.projectId)?.name
  const where = [ENGINES[record.engine]?.name ?? record.engine, project && `项目 ${project}`].filter(Boolean).join('，')
  const range = start === last ? `第 ${last} 轮` : `第 ${start}–${last} 轮`
  const head = `引用的对话「${title}」（${where}）共 ${turns.length} 轮，下面是${range}。`
  // historyRead 截断时的提示是给 MCP 调用方的，这里没有 count 可调
  const body = historyRead(items, { turn: start, count: last - start + 1, fallbackEngine: record.engine }).replace(
    '；请减小 count 或逐轮读取',
    '',
  )
  return { title, turns: turns.length, text: `${head}\n\n${body}` }
}
