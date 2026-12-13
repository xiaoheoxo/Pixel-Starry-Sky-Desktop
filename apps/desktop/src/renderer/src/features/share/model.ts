// 发到频道的内容（docs/ui/feature-gaps-batch4.md §3）：用对话导出那套（buildDoc → selectDoc → redactDoc → renderDoc），
// 工具调用只留一行；整个会话只留每轮的问题和最后的回答。卡片字段、卡片的文字版、全文一起算好
import type { Item } from '@pixelsky/protocol'
import { tr } from '@/i18n/core'
import { renderDoc, type ExportDoc } from '@/features/export/model'
import type { ChannelSnapshot } from '../../../../shared/types/channels'
import { SNAPSHOT_ANSWER_MAX, SNAPSHOT_FULL_MAX, SNAPSHOT_QUESTION_MAX } from '../../../../shared/channels/snapshot'

export type ShareScope = 'turn' | 'all'

/** 工具调用只留一行（名字 + 摘要），不带输出 */
export function oneLineTools(doc: ExportDoc): ExportDoc {
  return {
    ...doc,
    turns: doc.turns.map(t => ({
      ...t,
      parts: t.parts.map(p => (p.kind === 'tool' ? { ...p, detail: '' } : p)),
    })),
  }
}

/** 整个会话：每一轮只留问题和最后的回答（不调 AI 总结，§5 第 3 问） */
export function digestDoc(doc: ExportDoc): ExportDoc {
  return {
    ...doc,
    turns: doc.turns.map(t => {
      const last = t.parts.findLast(p => p.kind === 'assistant')
      return { ...t, parts: t.parts.filter(p => p.kind === 'user' || p === last) }
    }),
  }
}

/** 发出去的那份：这一轮带工具（一行）；整个会话只留问答 */
export const shareDoc = (doc: ExportDoc, scope: ShareScope): ExportDoc =>
  scope === 'all' ? digestDoc(doc) : oneLineTools(doc)

/** 卡片上的问答是纯文字：去掉 Markdown 的强调、标题、列表、行内代码标记，多行并成一行（反引号写成 \x60，免得 i18n 检查当成模板字符串） */
export const plainText = (text: string): string =>
  text
    .replace(/\x60{3}[\s\S]*?\x60{3}/g, ' ')
    .replace(/^\s{0,3}(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s?)/gm, '')
    .replace(/(\*\*|__|\x60)/g, '')
    .replace(/\s*\n\s*/g, ' ')

const clip = (text: string, max: number): string => {
  const t = plainText(text).trim()
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t
}

export interface ShareContent {
  snapshot: ChannelSnapshot
  /** 卡片的文字版（Markdown） */
  text: string
  /** 全文（Markdown） */
  full: string
}

/**
 * doc：shareDoc 之后、按需打过码的；items：会话全部条目（数这几轮改了哪些文件）；redacted：打了几处码（写进全文开头）
 */
export function shareContent(
  doc: ExportDoc,
  items: readonly Item[],
  opts: { sessionId: string; scope: ShareScope; redacted: number },
): ShareContent {
  const parts = doc.turns.flatMap(t => t.parts)
  const question = parts.find(p => p.kind === 'user')?.text ?? ''
  const answer = parts.findLast(p => p.kind === 'assistant')?.text ?? ''
  // 整个会话的 doc 去掉了工具：按轮次范围里的全部条目数文件，不按留下的部分
  const ids = new Set(parts.map(p => p.id))
  const inScope = (id: string): boolean => opts.scope === 'all' || ids.has(id)
  const paths = new Set<string>()
  let added = 0,
    removed = 0
  for (const item of items)
    if (item.kind === 'file_change' && inScope(item.id))
      for (const c of item.changes) {
        paths.add(c.path)
        added += c.added
        removed += c.removed
      }
  const first = doc.turns[0]
  const turn = opts.scope === 'turn' && first ? first.n : null
  const snapshot: ChannelSnapshot = {
    v: 1,
    title: doc.title,
    turn,
    turns: doc.total,
    question: clip(question, SNAPSHOT_QUESTION_MAX),
    answer: clip(answer, SNAPSHOT_ANSWER_MAX),
    files: paths.size,
    added,
    removed,
    sessionId: opts.sessionId,
    ...(turn !== null && first?.anchor ? { itemId: first.anchor } : {}),
  }
  const rendered = renderDoc(doc, 'md', opts.redacted)
  const full =
    rendered.length > SNAPSHOT_FULL_MAX
      ? `${rendered.slice(0, SNAPSHOT_FULL_MAX - 40)}\n\n${tr('share.fullClipped')}`
      : rendered
  return { snapshot, text: snapshotText(snapshot), full }
}

/** 卡片上那一行「第 4 轮」/「整个会话 · 共 6 轮」 */
export const snapshotScope = (s: Pick<ChannelSnapshot, 'turn' | 'turns'>): string =>
  s.turn !== null ? tr('share.card.turn', { p0: s.turn }) : tr('share.card.all', { p0: s.turns })

/** 「改了 3 个文件 · +88 −21」；没改文件为空串 */
export const snapshotFiles = (s: Pick<ChannelSnapshot, 'files' | 'added' | 'removed'>): string =>
  s.files ? tr('share.card.files', { p0: s.files, p1: s.added, p2: s.removed }) : ''

/** 卡片的文字版：旧版本、手机、搜索看这个 */
export function snapshotText(s: ChannelSnapshot): string {
  const head = `**${tr('share.card.label')}** · ${s.title || tr('export.file.untitled')} · ${snapshotScope(s)}`
  return [
    head,
    s.question && `**${tr('share.card.q')}** ${s.question}`,
    s.answer && `**${tr('share.card.a')}** ${s.answer}`,
    snapshotFiles(s),
  ]
    .filter(Boolean)
    .join('\n\n')
}
