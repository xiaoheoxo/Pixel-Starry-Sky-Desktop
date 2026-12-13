// 「发到频道」对话框（docs/ui/feature-gaps-batch4.md §3，样稿 feature-gaps/system.html「share-channel」）：
// 选频道、范围（这一轮 / 整个会话）、发之前查密钥（和对话导出同一套，命中的打码再发）
import { useMemo, useState, type ReactNode } from 'react'
import { ShieldAlert, ShieldCheck } from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { useSession } from '@/features/engine'
import { channelActions, useChannels } from '@/features/channels/store'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { Segmented, Select, useToast } from '@/ui'
import { buildDoc, redactDoc, scanDoc, selectDoc, turnOf } from '@/features/export/model'
import { shareContent, shareDoc, snapshotFiles, snapshotScope, type ShareScope } from './model'
import { closeShare, useShareRequest, type ShareRequest } from './store'

const LAST_KEY = 'pixelsky.share-channel'

/** 每个窗口一个：右键菜单、命令面板往 store 里放请求，这里接住显示（App 根上挂一次） */
export function ShareHost() {
  const request = useShareRequest()
  return request ? <ShareDialog key={request.key} request={request} /> : null
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-3 py-1.5">
      <span className="w-14 shrink-0 pt-1.5 text-meta text-fg-muted">{label}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

const lastChannel = (): string | null => {
  try {
    return localStorage.getItem(LAST_KEY)
  } catch {
    return null
  }
}

export function ShareDialog({ request }: { request: ShareRequest }) {
  useI18n()
  const toast = useToast()
  const snapshot = useSession(request.sessionId)
  const channels = useChannels(s => s.channels)
  // 归档的、「我的协作」这种只有自己的不列
  const targets = useMemo(() => channels.filter(c => !c.archivedAt && !c.sideOf), [channels])
  const [channelId, setChannelId] = useState<string>(() => {
    const last = lastChannel()
    return targets.find(c => c.id === last)?.id ?? targets[0]?.id ?? ''
  })
  const [at] = useState(() => Date.now())
  const doc = useMemo(() => (snapshot ? buildDoc(snapshot.items, snapshot.record, at) : null), [snapshot, at])
  const [turn] = useState(() => (doc && request.itemId ? turnOf(doc, request.itemId) : null))
  const [scope, setScope] = useState<ShareScope>(turn ? 'turn' : 'all')
  const [scan, setScan] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const selected = useMemo(() => {
    if (!doc) return null
    const n = scope === 'turn' && turn ? turn : null
    const range = selectDoc(doc, { tools: true, thinking: false, from: n ?? 1, to: n ?? doc.total })
    return shareDoc(range, scope)
  }, [doc, scope, turn])
  const hits = useMemo(() => (selected && scan ? scanDoc(selected) : []), [selected, scan])
  const content = useMemo(() => {
    if (!selected || !snapshot) return null
    const sent = scan ? redactDoc(selected) : selected
    return shareContent(sent, snapshot.items, { sessionId: request.sessionId, scope, redacted: hits.length })
  }, [selected, snapshot, scan, hits.length, request.sessionId, scope])
  const empty = !content || (!content.snapshot.question && !content.snapshot.answer)
  const channel = targets.find(c => c.id === channelId) ?? null

  const send = async (): Promise<void> => {
    if (!content || !channel) return
    setBusy(true)
    setError(null)
    try {
      await channelActions.postSnapshot(channel.id, content)
      try {
        localStorage.setItem(LAST_KEY, channel.id)
      } catch {
        // 记不住上次的频道不要紧
      }
      closeShare()
      toast(tr('share.sent', { name: channel.name }))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <ConfirmDialog
      title={tr('share.title')}
      description={
        <div data-share-dialog>
          <Row label={tr('share.channel')}>
            {targets.length ? (
              <Select<string>
                label={tr('share.channel')}
                value={channelId}
                options={targets.map(c => ({
                  value: c.id,
                  label: c.name,
                  hint: c.scope === 'team' ? tr('share.teamHint') : undefined,
                }))}
                onChange={setChannelId}
              />
            ) : (
              <p className="pt-1.5 text-list text-fg-muted">{tr('share.noChannel')}</p>
            )}
          </Row>
          <Row label={tr('share.scope')}>
            <Segmented<ShareScope>
              label={tr('share.scope')}
              value={scope}
              options={[
                ...(turn ? [{ value: 'turn' as const, label: tr('share.scope.turn', { p0: turn }) }] : []),
                { value: 'all', label: tr('share.scope.all') },
              ]}
              onChange={setScope}
            />
            <p className="mt-1 text-meta text-fg-faint">
              {scope === 'turn' ? tr('share.scope.turnHint') : tr('share.scope.allHint')}
            </p>
          </Row>
          <Row label={tr('share.preview')}>
            <div className="rounded-lg border border-line-card bg-surface px-3 py-2 text-list">
              {empty || !content ? (
                <div className="text-fg-muted">{tr('export.preview.empty')}</div>
              ) : (
                <>
                  <div className="truncate text-meta text-fg-muted">
                    {content.snapshot.title} · {snapshotScope(content.snapshot)}
                  </div>
                  <p className="mt-1 line-clamp-2 text-fg">{content.snapshot.question}</p>
                  <p className="mt-0.5 line-clamp-2 text-fg-secondary">{content.snapshot.answer}</p>
                  {content.snapshot.files > 0 && (
                    <p className="mt-1 text-meta text-fg-muted tabular-nums">{snapshotFiles(content.snapshot)}</p>
                  )}
                </>
              )}
            </div>
            <label className="mt-2 flex items-center gap-2 text-list text-fg">
              <input type="checkbox" checked={scan} onChange={e => setScan(e.target.checked)} />
              {tr('share.scan')}
            </label>
            {scan &&
              !empty &&
              (hits.length ? (
                <div className="mt-1 flex items-center gap-1.5 text-meta text-warn-fg">
                  <ShieldAlert size={13} strokeWidth={1.75} className="shrink-0 text-warn" />
                  {tr('share.scan.hits', { p0: hits.length })}
                </div>
              ) : (
                <div className="mt-1 flex items-center gap-1.5 text-meta text-fg-muted">
                  <ShieldCheck size={13} strokeWidth={1.75} className="shrink-0 text-success" />
                  {tr('export.scan.clean')}
                </div>
              ))}
            <p className="mt-1 text-meta text-fg-faint">{tr('share.static')}</p>
          </Row>
        </div>
      }
      confirmLabel={tr('share.send')}
      cancelLabel={tr('share.cancel')}
      confirmDisabled={empty || !channel}
      busy={busy}
      error={error}
      onConfirm={() => void send()}
      onCancel={closeShare}
    />
  )
}
