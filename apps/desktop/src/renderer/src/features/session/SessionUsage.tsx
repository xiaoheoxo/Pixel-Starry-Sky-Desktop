// 本次对话的用量：输入框状态栏的图标按钮、侧栏会话右键菜单「用量统计」点开的弹层。
// 数据和概况 › 额度里「本会话」是同一份（sessionUsage）；四类 Token 的颜色、顺序和用量页共用（features/usage/tokenKinds.ts）。
// 用量页分布表点会话那一行也打开它（onFilter：底部换成「只看这个对话」）
import { useEffect, useRef, useState, type RefObject } from 'react'
import { ChartNoAxesColumn, Check, Copy, ListFilter, X } from 'lucide-react'
import { cacheHitRate, type ModelTurnUsage } from '@pixelsky/protocol'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../i18n/core'
import { Popover, cn } from '@/ui'
import { isLive, useSession } from '@/features/engine'
import { useSessionUsage } from '@/features/panel/overview/UsageSection'
import { modelUsage, type SessionUsage } from '@/features/panel/overview/overviewModel'
import { useSettings } from '@/features/settings/SettingsProvider'
import { formatTokens } from '@/features/usage/format'
import { TokenMix } from '@/features/usage/TokenMix'
import { TOKEN_KINDS, tokenMixText, type TokenCounts } from '@/features/usage/tokenKinds'
import { shortModel } from './live/agentTrace'
import { replyStatParts } from './turnStatsData'

/** 小柱图最多画最近这么多轮 */
const SPARK_TURNS = 12

const FOOT_BUTTON =
  'press inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border border-line-card text-fg hover:bg-hover'

export function SessionUsagePopover({
  sessionId,
  title,
  open,
  onClose,
  anchor,
  side,
  layer,
  onFilter,
}: {
  sessionId: string
  /** 会话标题：从侧栏打开时写在标题后面，免得不知道看的是哪个对话 */
  title?: string
  open: boolean
  onClose: () => void
  anchor: RefObject<HTMLElement | null>
  side: 'top' | 'right' | 'bottom'
  /** 设置弹窗里打开时传 dialog，盖过弹窗 */
  layer?: 'page' | 'dialog'
  /** 用量页里打开：底部的「用量页」换成「只看这个对话」 */
  onFilter?: () => void
}) {
  return (
    <Popover
      open={open}
      onClose={onClose}
      anchor={anchor}
      side={side}
      align={side === 'top' ? 'end' : 'start'}
      layer={layer}
      offset={8}
      bare
      role="dialog"
      aria-label={tr('session.usage.title')}
      className="w-[360px] rounded-xl text-meta"
    >
      <SessionUsageBody sessionId={sessionId} title={title} onClose={onClose} onFilter={onFilter} />
    </Popover>
  )
}

function SessionUsageBody({
  sessionId,
  title,
  onClose,
  onFilter,
}: {
  sessionId: string
  title?: string
  onClose: () => void
  onFilter?: () => void
}) {
  useI18n()
  const settings = useSettings()
  // 侧栏里没打开过的会话还没有快照：这里打开，关掉弹层后照常释放
  const snapshot = useSession(sessionId)
  const usage = useSessionUsage(sessionId)
  return (
    // 弹层挂在侧栏那一行里：右键别冒到行上又弹出会话菜单
    <div data-session-usage onContextMenu={e => e.stopPropagation()}>
      <div className="flex items-center gap-2 px-4 pt-3">
        <b className="shrink-0 text-list font-semibold text-fg">{tr('session.usage.title')}</b>
        {title && <span className="min-w-0 truncate text-fg-faint">· {title}</span>}
        <button
          type="button"
          aria-label={tr('session.dismiss')}
          onClick={onClose}
          className="-mr-1.5 ml-auto shrink-0 rounded-md p-1 text-fg-muted hover:bg-hover hover:text-fg"
        >
          <X size={14} />
        </button>
      </div>
      {usage ? (
        <UsageDetail usage={usage} title={title} />
      ) : (
        <p className="px-4 pt-2 pb-3 text-fg-faint">
          {tr(isLive && !snapshot ? 'session.usage.loading' : 'session.usage.empty')}
        </p>
      )}
      <div className="flex gap-2 border-t border-line-subtle px-3 py-2.5">
        {usage && <CopyStats text={() => statsText(usage, title)} />}
        <button
          type="button"
          className={FOOT_BUTTON}
          onClick={() => {
            onClose()
            if (onFilter) onFilter()
            else settings.openSettings('usage')
          }}
        >
          {onFilter ? <ListFilter size={14} strokeWidth={1.5} /> : <ChartNoAxesColumn size={14} strokeWidth={1.5} />}
          {tr(onFilter ? 'session.usage.onlyThis' : 'overview.usagePage')}
        </button>
      </div>
    </div>
  )
}

/** 各模型、各轮加起来；哪一项计数缺失就不算进来（合计另由 usage.tokens 判断完整不完整） */
function counts(usage: SessionUsage): TokenCounts {
  const models: ModelTurnUsage[] = Object.values(usage.usage.models)
  const sum = (key: keyof TokenCounts): number => models.reduce((n, m) => n + (Number.isFinite(m[key]) ? m[key] : 0), 0)
  return { cacheRead: sum('cacheRead'), cacheWrite: sum('cacheWrite'), input: sum('input'), output: sum('output') }
}

/** 费用、用时那几句话：弹层和「复制统计」用同一份 */
function summary(usage: SessionUsage) {
  const parts = replyStatParts(usage.usage).parts
  const cost = parts.find(p => p.key === 'cost')
  const elapsed = usage.usage.durationMs > 0 ? parts.find(p => p.key === 'elapsed')?.text : undefined
  const total = usage.tokens !== null ? formatTokens(usage.tokens) : null
  const line = [
    total && tr('session.usage.totalTokens', { tokens: total }),
    tr('overview.sessionTurns', { count: usage.turns }),
    elapsed,
  ]
  return { cost, total, line: line.filter(Boolean).join(' · ') }
}

function statsText(usage: SessionUsage, title?: string): string {
  const { cost, line } = summary(usage)
  const n = counts(usage)
  const hit = cacheHitRate(n)
  return [
    [tr('session.usage.title'), title].filter(Boolean).join(' · '),
    [cost?.text, line].filter(Boolean).join(' · '),
    tokenMixText(n, formatTokens),
    hit !== null && `${tr('session.usage.hitRate')} ${(hit * 100).toFixed(1)}%`,
  ]
    .filter(Boolean)
    .join('\n')
}

function UsageDetail({ usage, title }: { usage: SessionUsage; title?: string }) {
  const { cost, total, line } = summary(usage)
  const n = counts(usage)
  const hit = cacheHitRate(n)
  // 平均每轮：只在每一轮都有费用时算，前缀（≈）跟着合计
  const costs = Object.values(usage.usage.models).map(m => m.costUsd)
  const known = costs.every(c => typeof c === 'number' && Number.isFinite(c))
  const average = known && usage.turns > 0 ? costs.reduce<number>((a, c) => a + (c ?? 0), 0) / usage.turns : null
  const prefix = /^[≈≥]\s*/.exec(cost?.text ?? '')?.[0] ?? ''
  const turns = usage.perTurn.slice(-SPARK_TURNS)
  const top = Math.max(...turns)
  const peak = usage.perTurn.indexOf(Math.max(...usage.perTurn))
  const models = modelUsage(usage.usage)
  // 平台结算的费用是整轮的，分不到模型上：只在没有结算时按模型写费用
  const perModelCost = !usage.usage.settlement
  return (
    <div className="px-4 pt-2 pb-3" aria-label={title}>
      <div className="flex items-end gap-3">
        <b
          title={cost?.title}
          className="shrink-0 text-[28px] leading-[1.1] font-semibold tracking-tight text-fg tabular-nums"
        >
          {cost?.text ?? total ?? '—'}
        </b>
        <span className="min-w-0 truncate pb-1 text-label text-fg-muted">{line}</span>
      </div>
      <TokenMix counts={n} className="mt-3 h-1.5" />
      <div className="mt-2.5 grid grid-cols-2 gap-x-5 gap-y-1.5 text-fg-secondary">
        {TOKEN_KINDS.map(k => (
          <Stat key={k.key} color={k.color} label={k.label()} value={formatTokens(n[k.key])} />
        ))}
        {hit !== null && <Stat label={tr('session.usage.hitRate')} value={`${(hit * 100).toFixed(1)}%`} />}
        {average !== null && (
          <Stat
            label={tr('session.usage.perTurnCost')}
            value={`${prefix}${average > 0 && average < 0.01 ? '<$0.01' : `$${average.toFixed(2)}`}`}
          />
        )}
      </div>
      {turns.length > 1 && (
        <>
          <div className="mt-3.5 flex justify-between text-label text-fg-faint">
            <span>{tr('overview.perTurn')}</span>
            <span>{tr('overview.perTurnMax', { n: peak + 1, tokens: formatTokens(usage.perTurn[peak]!) })}</span>
          </div>
          <div aria-label={tr('overview.perTurn')} className="mt-1.5 flex h-11 items-end gap-1">
            {turns.map((t, i) => (
              <i
                key={i}
                title={formatTokens(t)}
                className={cn(
                  'min-h-[3px] flex-1 rounded-t-[3px] hover:bg-accent',
                  i === turns.length - 1 ? 'bg-accent' : 'bg-fg/16',
                )}
                style={{ height: `${Math.round((t / top) * 100)}%` }}
              />
            ))}
          </div>
        </>
      )}
      {models.length > 0 && (
        <>
          <div className="mt-3.5 text-label text-fg-faint">{tr('session.usage.byModel')}</div>
          <div className="mt-1 grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-4 gap-y-1 text-fg-secondary">
            {models.map(m => {
              const c = perModelCost ? replyStatParts(m.usage).parts.find(p => p.key === 'cost') : undefined
              return (
                <div key={m.model} className="contents">
                  <span title={m.model} className="truncate">
                    {shortModel(m.model)}
                  </span>
                  <b className="text-right font-medium text-fg tabular-nums">{formatTokens(m.tokens)}</b>
                  <span title={c?.title} className="text-right text-fg-muted tabular-nums">
                    {c?.text}
                  </span>
                </div>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}

function Stat({ color, label, value }: { color?: string; label: string; value: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      {color && <i className="size-2 shrink-0 rounded-[2px]" style={{ background: color }} />}
      <span className="min-w-0 truncate">{label}</span>
      <b className="ml-auto shrink-0 font-medium text-fg tabular-nums">{value}</b>
    </div>
  )
}

function CopyStats({ text }: { text: () => string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])
  const copy = (): void => {
    const write = window.pixelsky?.terminal
      ? window.pixelsky.terminal.clipboardWrite(text())
      : navigator.clipboard.writeText(text())
    void Promise.resolve(write).then(
      () => setCopied(true),
      () => {},
    )
  }
  const Icon = copied ? Check : Copy
  return (
    <button type="button" data-session-usage-copy className={FOOT_BUTTON} onClick={copy}>
      <Icon size={14} strokeWidth={1.5} />
      {tr(copied ? 'session.usage.copied' : 'session.usage.copy')}
    </button>
  )
}

/** 输入框状态栏右边的图标按钮（只有图标，不带字） */
export function SessionUsageButton({ sessionId }: { sessionId: string }) {
  useI18n()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button
        ref={anchor}
        type="button"
        data-session-usage-toggle
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={tr('session.usage.title')}
        title={tr('session.usage.title')}
        onClick={() => setOpen(v => !v)}
        className={cn('press inline-flex items-center rounded px-1 hover:bg-hover hover:text-fg', open && 'text-fg')}
      >
        <ChartNoAxesColumn size={13} strokeWidth={1.5} />
      </button>
      <SessionUsagePopover
        sessionId={sessionId}
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        side="top"
      />
    </>
  )
}
