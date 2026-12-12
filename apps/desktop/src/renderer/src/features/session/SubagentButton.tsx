// 输入框上方的「子代理」按钮（Claude Code / Codex / oh-my-pi 会话）：这个会话派出的子代理用哪个模型、想多深、让不让派。
// oh-my-pi 的默认值按类型分（设置 › 子智能体 › oh-my-pi），这里设了就盖过所有类型（docs/ui/omp-subagent-button.md）。
// 派不派、派给谁是命令行自己的事，这里只定这三项；没单独改过时跟着设置 › 子智能体 › 对话里的子代理的默认值。
// 菜单两级，第二级只往右展开：整块右边对齐按钮，左半是主菜单，右半是模型 / 强度
import { useRef, useState, type ReactNode } from 'react'
import { Check, ChevronRight, Info, Network, SlidersHorizontal } from 'lucide-react'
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
import { requestSubagentsPlace, useSubagentButtonShown } from './subagentButtonPrefs'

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

/** 强度列表的一行：左边信号格，选中的一行带浅强调底 */
function EffortRow({
  selected,
  bars,
  hint,
  onClick,
  children,
}: {
  selected: boolean
  bars?: ReactNode
  hint?: ReactNode
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      data-menu-item
      role="menuitemradio"
      aria-checked={selected}
      onClick={onClick}
      className={cn(
        'flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2.5 text-left text-list',
        selected ? 'bg-selected font-medium text-accent-fg' : 'text-fg-secondary hover:bg-hover hover:text-fg',
      )}
    >
      <span className={cn('flex w-[22px] shrink-0', selected ? 'text-accent-fg' : 'text-fg-faint')}>{bars}</span>
      <span className="min-w-0 truncate">{children}</span>
      {hint && <span className="ml-auto min-w-0 truncate pl-2 text-meta font-normal text-fg-faint">{hint}</span>}
      {selected && <Check size={14} strokeWidth={2.2} className={cn('shrink-0', !hint && 'ml-auto')} />}
    </button>
  )
}

/** 强度信号格：亮几格 = 第几档；跟随时半透明，表示是继承来的 */
function EffortBars({ level, total, inherited }: { level: number; total: number; inherited?: boolean }) {
  return (
    <span aria-hidden className="inline-flex h-3 shrink-0 items-end gap-0.5">
      {Array.from({ length: total }, (_, i) => (
        <i
          key={i}
          className={cn('w-[3px] rounded-[1px] bg-current', i >= level ? 'opacity-25' : inherited && 'opacity-60')}
          style={{ height: `${Math.round(((i + 1) / total) * 12)}px` }}
        />
      ))}
    </span>
  )
}

const Divider = () => <div className="mx-2 my-1 h-px bg-line-subtle" />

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
  const omp = engine === 'omp'
  const usable = engine === 'claude' || engine === 'codex' || omp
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
  // oh-my-pi：没设时各类型照设置里的；用自己登录的会话换不了子代理的模型（扩展只会换到我们网关上的线路）
  const follow = tr(omp ? 'subagentChat.byType' : 'subagentChat.follow')
  const followMain = tr(omp ? 'subagentChat.byType' : 'subagentChat.followMain')
  const noModel = omp && !source.provider && !source.platform
  const mainEffort = omp ? null : source.effort
  const known = catalog?.models?.find(m => m.id === (value.model ?? source.model))?.efforts
  const efforts = (known ?? FALLBACK_EFFORTS).filter(e => SUBAGENT_EFFORTS.includes(e))
  const levelOf = (e: Effort): number => efforts.indexOf(e) + 1
  // 关掉子代理时思考强度那行收起了，右栏回到模型列表
  const panel = noModel ? 'effort' : value.off ? 'model' : sub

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
        model: value.model ?? follow,
        effort: value.effort ? effortLabel(value.effort) : follow,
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
        motion="fade"
        className="flex w-[32rem] max-w-[calc(100vw-1rem)] items-stretch rounded-xl"
      >
        <div className="w-[55%] min-w-0 p-1.5">
          <div className={cn((value.off || noModel) && 'pointer-events-none opacity-40')}>
            <button
              type="button"
              data-menu-item
              onClick={() => set({ model: null })}
              onMouseEnter={() => setSub('model')}
              className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-md px-2.5 py-1 text-left hover:bg-hover"
            >
              <span className="min-w-0 flex-1">
                <span
                  className={cn(
                    'block truncate text-list',
                    value.model ? 'text-fg-secondary' : 'font-medium text-accent-fg',
                  )}
                >
                  {followMain}
                </span>
                <span className={cn('block truncate text-meta text-fg-faint', !omp && 'font-mono')}>
                  {omp ? tr('subagentChat.byTypeHint') : main}
                </span>
              </span>
              {!value.model && <Check size={14} strokeWidth={2.2} className="shrink-0 text-accent-fg" />}
            </button>
            <Divider />
            <Row
              hot={panel === 'model'}
              selected={!!value.model}
              hint={
                value.model ?? (
                  <span className="rounded-full border border-line-subtle bg-subtle px-1.5 tabular-nums">
                    {models.length}
                  </span>
                )
              }
              onClick={() => setSub('model')}
              onHover={() => setSub('model')}
              end={<ChevronRight size={13} className="-mr-1 shrink-0 text-fg-faint" />}
            >
              {sourceName}
            </Row>
            <Divider />
          </div>
          {noModel && (
            <p data-subagent-no-model className="mx-1 mb-1.5 rounded-md bg-warn/12 px-2.5 py-1.5 text-meta text-warn">
              {tr('subagentChat.ompOwnLogin')}
            </p>
          )}
          {/* 开关和思考强度是一组：强度挂在开关下面，关掉子代理时这一行收起 */}
          <div className={cn('rounded-lg', !value.off && 'bg-subtle')}>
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
                  requestSubagentsPlace(omp ? 'omp' : 'chat')
                  settings.openSettings('subagents')
                }}
                className="press grid size-8 shrink-0 place-items-center rounded-md text-fg-faint hover:bg-hover hover:text-fg"
              >
                <SlidersHorizontal size={14} strokeWidth={1.6} />
              </button>
            </div>
            {!value.off && (
              <button
                type="button"
                data-menu-item
                onClick={() => setSub('effort')}
                onMouseEnter={() => setSub('effort')}
                onFocus={() => setSub('effort')}
                className={cn(
                  'relative flex h-8 w-full min-w-0 items-center gap-2 rounded-md pr-2.5 pl-8 text-left text-list text-fg-secondary hover:bg-hover hover:text-fg',
                  panel === 'effort' && 'bg-hover text-fg',
                )}
              >
                <span
                  aria-hidden
                  className="absolute top-0 bottom-1/2 left-[1.1rem] w-2 rounded-bl-md border-b border-l border-line-subtle"
                />
                <span className="min-w-0 truncate">{tr('subagentChat.effort')}</span>
                <span className="ml-auto flex min-w-0 items-center gap-1.5 pl-2 text-meta text-fg-faint">
                  {value.effort ? (
                    <EffortBars level={levelOf(value.effort)} total={efforts.length} />
                  ) : (
                    mainEffort && <EffortBars level={levelOf(mainEffort)} total={efforts.length} inherited />
                  )}
                  <span className="truncate">
                    {value.effort
                      ? effortLabel(value.effort)
                      : [follow, mainEffort && effortLabel(mainEffort)].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <ChevronRight size={13} className="-mr-1 shrink-0 text-fg-faint" />
              </button>
            )}
          </div>
          {own && (
            <Row hint={tr(omp ? 'subagentChat.resetHintOmp' : 'subagentChat.resetHint')} onClick={() => save(null)}>
              {tr('subagentChat.reset')}
            </Row>
          )}
        </div>
        {/* 右栏定高：弹层朝上开、底边钉在按钮上，两栏高度不同会让左栏整体上下挪，
            鼠标随之滑到另一行触发切换，来回闪 */}
        <div
          className={cn(
            'flex h-80 w-[45%] min-w-0 flex-col border-l border-line-subtle p-1.5',
            value.off && 'pointer-events-none opacity-40',
          )}
          data-subagent-panel={panel}
        >
          <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:thin]">
            {panel === 'model' ? (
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
                <EffortRow
                  selected={!value.effort}
                  bars={mainEffort && <EffortBars level={levelOf(mainEffort)} total={efforts.length} inherited />}
                  hint={mainEffort ? effortLabel(mainEffort) : undefined}
                  onClick={() => set({ effort: null })}
                >
                  {followMain}
                </EffortRow>
                {efforts.map(e => (
                  <EffortRow
                    key={e}
                    selected={value.effort === e}
                    bars={<EffortBars level={levelOf(e)} total={efforts.length} />}
                    onClick={() => set({ effort: e })}
                  >
                    {effortLabel(e)}
                  </EffortRow>
                ))}
              </>
            )}
          </div>
          <div className="mx-2 my-1 h-px shrink-0 bg-line-subtle" />
          <p className="flex shrink-0 gap-1.5 px-2.5 pt-1 pb-1 text-label text-fg-faint">
            <Info size={12} strokeWidth={1.6} className="mt-[3px] shrink-0" />
            <span>{tr(omp ? 'subagentChat.applyHintOmp' : 'subagentChat.applyHint')}</span>
          </p>
        </div>
      </Popover>
    </>
  )
}
