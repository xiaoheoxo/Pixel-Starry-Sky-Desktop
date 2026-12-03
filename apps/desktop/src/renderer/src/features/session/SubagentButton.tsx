// 输入框上方的「子代理」按钮（Claude Code / Codex 会话）：这个会话派出的子代理用哪个模型、想多深、让不让派。
// 派不派、派给谁是命令行自己的事，这里只定这三项；没单独改过时跟着设置 › 子智能体 › 对话里的子代理的默认值。
// 菜单两级，第二级只往右展开：整块右边对齐按钮，左半是主菜单，右半是模型 / 强度
import { useRef, useState, type ReactNode } from 'react'
import { Check, ChevronRight, Network, SlidersHorizontal } from 'lucide-react'
import {
  SUBAGENT_EFFORTS,
  effectiveSubagent,
  type Effort,
  type SessionSnapshot,
  type SessionSubagent,
} from '@pixelsky/protocol'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../i18n/core'
import { Popover, Switch, cn, useToast } from '@/ui'
import { bridge, useEngineState } from '@/features/engine'
import { useEngineCatalog } from '@/features/engine/catalog'
import { effortLabel } from '@/features/engine/labels'
import { usePlatform } from '@/features/account/platform'
import { useProviders } from '@/features/account/providers'
import { useSettings } from '@/features/settings/SettingsProvider'
import { requestChatSubagentsTab, useSubagentButtonShown } from './subagentButtonPrefs'

/** 模型目录还没读到时给的档位 */
const FALLBACK_EFFORTS: readonly Effort[] = ['low', 'medium', 'high']

function Row({
  selected,
  hot,
  onClick,
  onHover,
  children,
  hint,
  end,
}: {
  selected?: boolean
  /** 第二级正展开着的那一行 */
  hot?: boolean
  onClick: () => void
  onHover?: () => void
  children: ReactNode
  hint?: ReactNode
  end?: ReactNode
}) {
  return (
    <button
      type="button"
      data-menu-item
      onClick={onClick}
      onMouseEnter={onHover}
      onFocus={onHover}
      className={cn(
        'flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2.5 text-left text-list text-fg-secondary hover:bg-hover hover:text-fg',
        hot && 'bg-hover text-fg',
      )}
    >
      <span className={cn('min-w-0 truncate', selected && 'font-medium text-accent-fg')}>{children}</span>
      {hint && <span className="ml-auto min-w-0 truncate pl-2 text-meta text-fg-faint">{hint}</span>}
      {end ??
        (selected && (
          <Check size={14} strokeWidth={2.2} className={cn('shrink-0 text-accent-fg', !hint && 'ml-auto')} />
        ))}
    </button>
  )
}

const Divider = () => <div className="mx-1 my-1 h-px bg-line-subtle" />

export function SubagentButton({ snapshot }: { snapshot: SessionSnapshot }) {
  useI18n()
  const toast = useToast()
  const settings = useSettings()
  const shown = useSubagentButtonShown()
  const [open, setOpen] = useState(false)
  const [sub, setSub] = useState<'model' | 'effort'>('model')
  const anchor = useRef<HTMLButtonElement>(null)
  const record = snapshot.record
  const engine = record.engine
  const usable = engine === 'claude' || engine === 'codex'
  const config = useEngineState(s => s.config?.[engine] ?? null)
  const catalog = useEngineCatalog(engine, usable && open)
  const { providers } = useProviders()
  const platform = usePlatform(engine)
  if (!usable || !shown) return null

  const own = record.subagent ?? null
  const value = effectiveSubagent(own, config)
  // 模型只列主会话现在这个来源里的：子代理和主会话走同一条线路
  const source = snapshot.execution ?? record
  const provider = source.provider ? providers.find(p => p.id === source.provider?.id) : undefined
  const group = source.platform ? platform.groups.find(g => g.id === source.platform?.groupId) : undefined
  const models = source.provider
    ? (provider?.models.map(m => m.id) ?? [])
    : source.platform
      ? (group?.models ?? [])
      : (catalog?.models?.map(m => m.id) ?? [])
  const sourceName = source.provider
    ? (provider?.name ?? tr('subagentChat.sourceCustom'))
    : source.platform
      ? (group?.name ?? tr('subagentChat.sourcePlatform'))
      : tr('subagentChat.sourceOwn')
  const listed = value.model && !models.includes(value.model) ? [value.model, ...models] : models
  const main = source.model ?? tr('subagentChat.mainDefault')
  const known = catalog?.models?.find(m => m.id === (value.model ?? source.model))?.efforts
  const efforts = (known ?? FALLBACK_EFFORTS).filter(e => SUBAGENT_EFFORTS.includes(e))

  const save = (next: SessionSubagent | null): void => {
    void bridge?.updateSession(record.id, { subagent: next }).catch((e: Error) => toast(e.message))
  }
  const set = (patch: Partial<SessionSubagent>): void => save({ ...value, ...patch })

  const changed = value.off || !!value.model || !!value.effort
  const label = value.off
    ? tr('subagentChat.offShort')
    : [value.model, value.effort && effortLabel(value.effort)].filter(Boolean).join(' · ')
  const title = value.off
    ? tr('subagentChat.titleOff')
    : tr('subagentChat.title', {
        model: value.model ?? tr('subagentChat.follow'),
        effort: value.effort ? effortLabel(value.effort) : tr('subagentChat.follow'),
      })

  return (
    <>
      <button
        ref={anchor}
        type="button"
        data-subagent-toggle
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={title}
        title={title}
        onClick={() => setOpen(v => !v)}
        className={cn(
          'press inline-flex max-w-56 items-center gap-1 rounded px-1 hover:bg-hover hover:text-fg',
          open && 'text-fg',
          value.off ? 'text-fg-faint' : changed && 'text-accent-fg',
        )}
      >
        <Network size={13} strokeWidth={1.5} className="shrink-0" />
        {label && <span className="min-w-0 truncate">{label}</span>}
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        side="top"
        align="end"
        offset={8}
        bare
        role="menu"
        aria-label={tr('subagentChat.menu')}
        className="flex w-[30rem] max-w-[calc(100vw-1rem)] items-stretch rounded-xl"
      >
        <div className="w-1/2 min-w-0 p-1.5">
          <div className={cn(value.off && 'pointer-events-none opacity-40')}>
            <Row selected={!value.model} hint={main} onClick={() => set({ model: null })}>
              {tr('subagentChat.followMain')}
            </Row>
            <Divider />
            <Row
              hot={sub === 'model'}
              selected={!!value.model}
              hint={value.model ?? String(models.length)}
              onClick={() => setSub('model')}
              onHover={() => setSub('model')}
              end={<ChevronRight size={13} className="-mr-1 shrink-0 text-fg-faint" />}
            >
              {sourceName}
            </Row>
            <Row
              hot={sub === 'effort'}
              hint={value.effort ? effortLabel(value.effort) : tr('subagentChat.follow')}
              onClick={() => setSub('effort')}
              onHover={() => setSub('effort')}
              end={<ChevronRight size={13} className="-mr-1 shrink-0 text-fg-faint" />}
            >
              {tr('subagentChat.effort')}
            </Row>
            <Divider />
          </div>
          {own && (
            <Row hint={tr('subagentChat.resetHint')} onClick={() => save(null)}>
              {tr('subagentChat.reset')}
            </Row>
          )}
          <div className="flex items-center gap-0.5">
            <label className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2.5 text-list text-fg-secondary hover:bg-hover">
              <span className="min-w-0 flex-1 truncate">
                {tr(value.off ? 'subagentChat.off' : 'subagentChat.allow')}
              </span>
              <Switch
                size="sm"
                label={tr('subagentChat.allow')}
                checked={!value.off}
                onChange={on => set({ off: !on })}
              />
            </label>
            <button
              type="button"
              aria-label={tr('subagentChat.openSettings')}
              title={tr('subagentChat.openSettings')}
              onClick={() => {
                setOpen(false)
                requestChatSubagentsTab()
                settings.openSettings('subagents')
              }}
              className="press grid size-8 shrink-0 place-items-center rounded-md text-fg-faint hover:bg-hover hover:text-fg"
            >
              <SlidersHorizontal size={14} strokeWidth={1.6} />
            </button>
          </div>
        </div>
        <div
          className={cn(
            'max-h-80 w-1/2 min-w-0 overflow-y-auto border-l border-line-subtle p-1.5 [scrollbar-width:thin]',
            value.off && 'pointer-events-none opacity-40',
          )}
        >
          {sub === 'model' ? (
            <>
              <div className="px-2.5 pt-1.5 pb-1 text-label text-fg-faint">{tr('subagentChat.modelsOf')}</div>
              {listed.map(m => (
                <Row key={m} selected={value.model === m} onClick={() => set({ model: m })}>
                  {m}
                </Row>
              ))}
              {!listed.length && <p className="px-2.5 py-2 text-meta text-fg-faint">{tr('subagentChat.noModels')}</p>}
            </>
          ) : (
            <>
              <div className="px-2.5 pt-1.5 pb-1 text-label text-fg-faint">{tr('subagentChat.effortTitle')}</div>
              <Row
                selected={!value.effort}
                hint={source.effort ? effortLabel(source.effort) : undefined}
                onClick={() => set({ effort: null })}
              >
                {tr('subagentChat.followMain')}
              </Row>
              {efforts.map(e => (
                <Row key={e} selected={value.effort === e} onClick={() => set({ effort: e })}>
                  {effortLabel(e)}
                </Row>
              ))}
            </>
          )}
          <p className="px-2.5 pt-2 pb-1 text-label text-fg-faint">{tr('subagentChat.applyHint')}</p>
        </div>
      </Popover>
    </>
  )
}
