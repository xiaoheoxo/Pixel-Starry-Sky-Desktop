// 一句话建成员（docs/ui/channels-member-quickstart-memory.md §A、docs/ui/channel-workspace.md §4）：
// 成员职责就是那一句话，旁边的「✦ AI 配好」按它把名字、模型、强度、权限填好，用户看一眼再点「添加」。
// 通道、模型和 AI 写提交信息共用（设置 › AI 辅助）；对话框关掉就停掉这次（不让花钱的调用接着跑）
import { useEffect, useRef, useState } from 'react'
import { Sparkles, Square } from 'lucide-react'
import type { AiMemberDraft, AiProblem, AiSource } from '../../../../shared/types/ai'
import { Spinner, cn } from '@/ui'
import { tr } from '@/i18n/core'
import { effectiveSource, useAiCommitSettings } from '@/features/settings/aiCommit'
import { useCommitChannels } from '@/features/settings/models/useCommitChannels'
import { channelRequest, problemText } from '@/features/panel/git/AiCommit'

type Note =
  | { kind: 'done'; count: number }
  | { kind: 'error'; problem: AiProblem; detail: string; model: string; source: AiSource }

export interface QuickFill {
  running: boolean
  /** 按这句话填表；正在填时再按是停 */
  toggle: (text: string) => void
  /** 填完 / 出错的那一行（没有时 null） */
  note: string | null
  failed: boolean
  /** 用哪个模型填（悬停提示） */
  via: string
}

/**
 * context()：给模型看的可选项（memberDraftContext）；apply：把草稿对到表单上，返回采纳了几项。
 * 正在填时表单先锁住（running），免得结果盖掉手改的
 */
export function useQuickFill(context: () => string, apply: (draft: AiMemberDraft) => number): QuickFill {
  const { model } = useAiCommitSettings()
  const channels = useCommitChannels()
  const source = effectiveSource(model, channels.ctx)
  const [running, setRunning] = useState<string | null>(null)
  const [note, setNote] = useState<Note | null>(null)
  /** 正在等的那次；停了、关了就清掉，晚到的结果不认 */
  const active = useRef<string | null>(null)
  // 结果回来时按表单最新的样子对（等的时候用户可能换了模型）
  const latest = useRef({ context, apply })
  latest.current = { context, apply }
  useEffect(
    () => () => {
      if (active.current) void window.pixelsky?.ai.cancel(active.current)
      active.current = null
    },
    [],
  )
  const stop = () => {
    if (running) void window.pixelsky?.ai.cancel(running)
    active.current = null
    setRunning(null)
  }
  const start = async (said: string): Promise<void> => {
    const api = window.pixelsky?.ai
    if (running || !api || !said.trim()) return
    const requestId = crypto.randomUUID()
    active.current = requestId
    setNote(null)
    setRunning(requestId)
    const fail = (problem: AiProblem, detail: string, name: string) =>
      setNote({ kind: 'error', problem, detail, model: name, source })
    try {
      const channel = await channelRequest(source, model, channels)
      if (active.current !== requestId) return
      if ('problem' in channel) return fail(channel.problem, channel.detail, model.model)
      const result = await api.memberDraft({
        requestId,
        ...channel.request,
        text: said.trim(),
        context: latest.current.context(),
      })
      if (active.current !== requestId) return
      if (!result.ok) {
        if (result.problem !== 'cancelled') fail(result.problem, result.detail, channel.request.model)
        return
      }
      const count = latest.current.apply(result.draft)
      if (count) setNote({ kind: 'done', count })
      else fail('empty', '', channel.request.model)
    } catch (e) {
      if (active.current === requestId) fail('failed', (e as Error)?.message ?? '', model.model)
    } finally {
      if (active.current === requestId) active.current = null
      setRunning(id => (id === requestId ? null : id))
    }
  }
  return {
    running: running !== null,
    toggle: text => (running ? stop() : void start(text)),
    note:
      running || !note
        ? null
        : note.kind === 'done'
          ? tr('channels.agent.quick.done', { n: note.count })
          : tr('channels.agent.quick.failed', { text: problemText(note, channels.name(note.source)) }),
    failed: note?.kind === 'error',
    via: tr('channels.agent.quick.via', { via: `${channels.name(source)} · ${channels.modelLabel(source, model)}` }),
  }
}

/** 职责输入框旁边的「✦ AI 配好」：职责为空时点不了 */
export function QuickFillButton({ fill, text }: { fill: QuickFill; text: string }) {
  return (
    <button
      type="button"
      data-quick-fill=""
      title={fill.via}
      disabled={!fill.running && !text.trim()}
      onClick={() => fill.toggle(text)}
      className={cn(
        'press flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-meta whitespace-nowrap',
        'bg-ultracode/10 text-ultracode hover:bg-ultracode/15 disabled:opacity-40 disabled:hover:bg-ultracode/10',
      )}
    >
      {fill.running ? (
        <>
          <Spinner size={11} />
          <Square size={9} strokeWidth={2} className="fill-current" />
          {tr('channels.agent.quick.stop')}
        </>
      ) : (
        <>
          <Sparkles size={12} strokeWidth={1.5} />
          {tr('channels.agent.quick.fill')}
        </>
      )}
    </button>
  )
}

/** 表单上 AI 填过的字段下面那一行：哪一项、为什么这么填；用户改了这个字段就不再显示 */
export function AiFilled({ field, reason }: { field: string; reason: string | undefined }) {
  if (reason === undefined) return null
  return (
    <p className="-mt-0.5 flex items-start gap-1 text-meta text-warn">
      <Sparkles size={11} strokeWidth={1.5} className="mt-0.5 shrink-0" />
      <span className="min-w-0 break-words">
        {reason ? tr('channels.agent.quick.reason', { field, reason }) : tr('channels.agent.quick.filled', { field })}
      </span>
    </p>
  )
}
