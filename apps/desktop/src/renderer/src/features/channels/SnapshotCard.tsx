// 频道里的会话快照卡（docs/ui/feature-gaps-batch4.md §3，样稿 feature-gaps/system.html「share-channel」）：
// 问、答开头、改了几个文件；「展开全文」读附件 snapshot.md；「从这里分叉」：源会话在这台电脑上就从那一轮分叉，
// 不在（别人发的、删了）就开一个新任务，把全文放进输入框当上下文
import { useState } from 'react'
import { ENGINES } from '@pixelsky/protocol'
import { ChevronDown, ChevronUp, GitBranch, MessagesSquare } from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '@/i18n/core'
import { Button, useToast } from '@/ui'
import { Markdown } from '@/ui/markdown/Markdown'
import { bridge, useEngineState } from '@/features/engine/store'
import { appendComposerDraft } from '@/features/engine/drafts'
import { updateFiles, updateImages } from '@/features/session/attachments/drafts'
import { paneActions } from '@/features/panes/store'
import { composerTarget, focusComposer } from '@/features/session/composerTarget'
import { snapshotFiles, snapshotScope } from '@/features/share/model'
import { SNAPSHOT_FILE_NAME, stripSnapshotMarker } from '../../../../shared/channels/snapshot'
import type { ChannelSnapshot, ChannelTextMessage } from '../../../../shared/types/channels'
import { channelActions } from './store'

export function SnapshotCard({ message, snapshot }: { message: ChannelTextMessage; snapshot: ChannelSnapshot }) {
  useI18n()
  const toast = useToast()
  // 源会话在这台电脑上、引擎能分叉，才从那一轮分叉；否则走「开新任务带全文」
  const canFork = useEngineState(s => {
    const engine = s.sessions.find(x => x.record.id === snapshot.sessionId)?.record.engine
    return !!engine && !!ENGINES[engine]?.caps.fork
  })
  const [full, setFull] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  const loadFull = async (): Promise<string> => {
    if (full !== null) return full
    const data = await channelActions.attachments(message.channelId, message.id)
    const text = data.files.find(f => f.name === SNAPSHOT_FILE_NAME)?.text ?? ''
    setFull(text)
    return text
  }
  const run = async (task: () => Promise<void>): Promise<void> => {
    setBusy(true)
    try {
      await task()
    } catch (e) {
      toast(translateMessage((e as Error).message))
    } finally {
      setBusy(false)
    }
  }
  const toggle = (): void =>
    void run(async () => {
      if (!open) await loadFull()
      setOpen(v => !v)
    })
  const fork = (): void =>
    void run(async () => {
      if (canFork && snapshot.itemId && bridge) {
        const result = await bridge.fork(
          snapshot.sessionId,
          snapshot.itemId,
          `${snapshot.title}${tr('fork.titleSuffix')}`,
        )
        const key = result.record.id
        appendComposerDraft(key, result.text)
        if (result.attachments?.length) await updateImages(key, () => result.attachments!).catch(() => undefined)
        if (result.files?.length) await updateFiles(key, () => result.files!).catch(() => undefined)
        paneActions.open(key)
        return
      }
      // 别人发的、源会话不在这台电脑上：开新任务（切回工作台），全文当上下文放进输入框，不发送；
      // 不能塞进当前打开的别的对话
      const text = (await loadFull()) || stripSnapshotMarker(message.text)
      paneActions.open(null, { auto: true })
      const target = composerTarget()
      if (!target) return
      appendComposerDraft(target.key, `${tr('share.forkDraft', { p0: snapshot.title })}\n\n${text}`)
      focusComposer(target.key)
    })

  const files = snapshotFiles(snapshot)
  return (
    <div
      data-snapshot-card
      className="w-[min(100%,520px)] max-w-full min-w-0 overflow-hidden rounded-xl border border-line-card bg-surface shadow-sm"
    >
      <div className="flex items-center gap-2 border-b border-line-card px-3 py-2">
        <MessagesSquare size={14} strokeWidth={1.75} className="shrink-0 text-fg-muted" />
        <span className="shrink-0 text-meta text-fg-muted">{tr('share.card.label')}</span>
        <span className="min-w-0 truncate text-ui font-medium text-fg">{snapshot.title}</span>
        <span className="ml-auto shrink-0 text-meta text-fg-muted tabular-nums">{snapshotScope(snapshot)}</span>
      </div>
      <div className="flex flex-col gap-1.5 px-3 py-2 text-list">
        {snapshot.question && (
          <p className="line-clamp-3 break-words text-fg">
            <span className="mr-1 text-fg-muted">{tr('share.card.q')}</span>
            {snapshot.question}
          </p>
        )}
        {snapshot.answer && (
          <p className="line-clamp-4 break-words text-fg-secondary">
            <span className="mr-1 text-fg-muted">{tr('share.card.a')}</span>
            {snapshot.answer}
          </p>
        )}
        {files && <p className="text-meta text-fg-muted tabular-nums">{files}</p>}
        {open && full !== null && (
          <div className="mt-1 max-h-96 overflow-auto rounded-lg bg-subtle px-3 py-2">
            {full ? (
              <Markdown text={full} />
            ) : (
              <p className="text-meta text-fg-muted">{tr('channels.attach.missing')}</p>
            )}
          </div>
        )}
      </div>
      <div className="flex items-center gap-1 border-t border-line-card px-2 py-1.5">
        {message.attached?.files.length ? (
          <Button
            variant="ghost"
            icon={open ? ChevronUp : ChevronDown}
            className="h-7 px-2 text-meta"
            disabled={busy}
            onClick={toggle}
          >
            {open ? tr('share.card.collapse') : tr('share.card.expand')}
          </Button>
        ) : null}
        <Button variant="ghost" icon={GitBranch} className="h-7 px-2 text-meta" disabled={busy} onClick={fork}>
          {tr('share.card.fork')}
        </Button>
      </div>
    </div>
  )
}
