// 添加 / 编辑 AI 成员的几块（docs/ui/channel-workspace.md §4）：外壳、配置表的一行、强度面板、权限菜单、工作目录选择。
// 强度面板和权限菜单复用会话输入框的（EffortSlider、MenuRow、PERMISSION_ICON），只是值写进成员设置、不碰会话
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Folder, Gauge, RotateCcw, Sparkles, X, Zap } from 'lucide-react'
import type { Effort, EngineId, PermissionMode } from '@pixelsky/protocol'
import { tr } from '../../i18n/core'
import { cn, Popover } from '@/ui'
import { DiscardBar } from '@/ui/DiscardBar'
import { PERMISSION_INFO, effortLabel } from '@/features/engine'
import { EffortSlider } from '@/features/session/EffortSlider'
import { MenuRow, MenuTitle, PERMISSION_ICON } from '@/features/session/ComposerMenus'

/** 弹窗外壳：遮罩、Esc、点背景；有改动时先问一句（和新建频道一样的样子） */
export function FormShell({
  label,
  dirty,
  busy,
  onClose,
  children,
}: {
  label: string
  dirty: boolean
  busy: boolean
  onClose: () => void
  children: ReactNode
}) {
  const [asking, setAsking] = useState(false)
  const state = useRef({ dirty, busy, asking, onClose })
  state.current = { dirty, busy, asking, onClose }
  const request = (): void => {
    const s = state.current
    if (s.busy) return
    if (s.dirty && !s.asking) setAsking(true)
    else s.onClose()
  }
  const requestRef = useRef(request)
  requestRef.current = request
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return
      // 菜单或确认弹窗开着时 Esc 只关它们自己；里面又开了一层 FormShell 时交给最上层
      if (document.querySelector('[data-popover],[data-session-confirm]')) return
      const shells = document.querySelectorAll('[data-agent-form]')
      if (shells[shells.length - 1] !== ref.current) return
      e.preventDefault()
      if (state.current.asking) setAsking(false)
      else requestRef.current()
    }
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('keydown', key)
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])
  const ref = useRef<HTMLDivElement>(null)
  return createPortal(
    <div
      className="fixed inset-0 z-[80] flex items-start justify-center bg-scrim p-4 pt-[10vh]"
      onMouseDown={e => {
        if (e.target === e.currentTarget) request()
      }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        data-agent-form=""
        className="pop-in flex max-h-full w-full max-w-[560px] flex-col rounded-xl border border-line-card bg-popover text-fg shadow-popover outline-none"
      >
        {children}
        {asking && (
          <div className="px-5 pb-4">
            <DiscardBar onKeep={() => setAsking(false)} onDiscard={onClose} />
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}

/** 右上角的 ✕ */
export function CloseButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={tr('channels.dialog.cancel')}
      onClick={onClick}
      className="press grid size-7 shrink-0 place-items-center rounded-md text-fg-muted hover:bg-hover hover:text-fg"
    >
      <X size={15} />
    </button>
  )
}

/** 配置表的一行：左边标签，右边控件 */
export function CfgRow({ label, children, below }: { label: string; children: ReactNode; below?: ReactNode }) {
  return (
    <div className="grid grid-cols-[68px_minmax(0,1fr)] items-center gap-x-2.5 px-3 py-1.5 [&+&]:border-t [&+&]:border-line-subtle">
      <span className="text-meta text-fg-muted">{label}</span>
      <div className="flex min-h-9 min-w-0 items-center">{children}</div>
      {below && <div className="col-start-2 flex flex-col gap-1 pb-1">{below}</div>}
    </div>
  )
}

/** 配置表里点开菜单的按钮 */
export function PickerButton({
  icon,
  children,
  tag,
  open,
  onClick,
  warn,
  btnRef,
  name,
}: {
  icon: ReactNode
  children: ReactNode
  tag?: ReactNode
  open?: boolean
  onClick: () => void
  warn?: boolean
  btnRef?: React.Ref<HTMLButtonElement>
  name: string
}) {
  return (
    <button
      ref={btnRef}
      type="button"
      data-member-picker={name}
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={onClick}
      className={cn(
        'flex h-8 w-full min-w-0 items-center gap-2 rounded-md border border-line bg-surface px-2.5 text-left text-list hover:border-line-strong',
        open && 'border-accent-line ring-2 ring-accent-soft',
        warn ? 'text-warn' : 'text-fg',
      )}
    >
      <span className={cn('flex shrink-0', warn ? 'text-warn' : 'text-fg-muted')}>{icon}</span>
      <span className="flex min-w-0 items-center gap-1 truncate">{children}</span>
      {tag && <span className="ml-auto shrink-0 truncate pl-1 text-meta text-fg-faint">{tag}</span>}
      <ChevronDown size={14} strokeWidth={1.5} className={cn('shrink-0 text-fg-faint', !tag && 'ml-auto')} />
    </button>
  )
}

/** 推理强度：按钮 + 复用输入框的强度滑块；Fast、Ultracode 两个开关（成员没设时跟随引擎默认） */
export function EffortPicker({
  engine,
  efforts,
  value,
  onChange,
  defaults,
  fast,
  ultracode,
  onFast,
  onUltracode,
}: {
  engine: EngineId
  efforts: readonly Effort[]
  /** '' 是跟随引擎默认 */
  value: Effort | ''
  onChange: (e: Effort | '') => void
  defaults: { effort: Effort | null; fast: boolean; ultracode: boolean }
  /** undefined：这个引擎没有这个开关；null 是跟随默认 */
  fast: boolean | null | undefined
  ultracode: boolean | null | undefined
  onFast: (on: boolean | null) => void
  onUltracode: (on: boolean | null) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)
  const shown = value || defaults.effort
  const fastOn = fast ?? defaults.fast
  const ultraOn = ultracode ?? defaults.ultracode
  const changed = !!value || fast != null || ultracode != null
  const label = efforts.length
    ? value
      ? effortLabel(value)
      : tr('channels.agent.follow', { value: effortLabel(defaults.effort) })
    : tr('channels.agent.noEffort')
  // 选到默认那一档就记成跟随默认，免得默认改了以后它还停在旧值上
  const pick = (e: Effort) => onChange(e === defaults.effort ? '' : e)
  const toggle = (on: boolean, dflt: boolean, set: (v: boolean | null) => void) => set(on === dflt ? null : on)
  return (
    <>
      <PickerButton
        name="effort"
        btnRef={ref}
        open={open}
        onClick={() => setOpen(v => !v)}
        icon={<Gauge size={14} strokeWidth={1.5} />}
      >
        <span className="truncate">{label}</span>
        {(fast !== undefined && fastOn) || (ultracode !== undefined && ultraOn) ? (
          <span className="flex shrink-0 items-center gap-0.5">
            {fast !== undefined && fastOn && <Zap size={12} className="text-accent" />}
            {ultracode !== undefined && ultraOn && <Sparkles size={12} className="text-ultracode" />}
          </span>
        ) : null}
      </PickerButton>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={ref}
        layer="dialog"
        className="w-80 p-3"
        role="dialog"
      >
        <div className="mb-3 flex h-6 items-center gap-2">
          <span className="text-ui text-fg-secondary">{tr('channels.agent.effort')}</span>
          <span className="text-ui font-semibold text-fg">{efforts.length && shown ? effortLabel(shown) : '—'}</span>
          {changed && (
            <span className="rounded-sm bg-subtle px-1.5 text-label leading-5 text-fg-muted">
              {tr('effortDefaults.temporary')}
            </span>
          )}
          <span className="flex-1" />
          <button
            type="button"
            aria-label={tr('effortDefaults.reset')}
            title={tr('effortDefaults.reset')}
            disabled={!changed}
            onClick={() => {
              onChange('')
              if (fast !== undefined) onFast(null)
              if (ultracode !== undefined) onUltracode(null)
            }}
            className="-mr-1 grid size-6 place-items-center rounded-md text-fg-muted hover:bg-hover disabled:opacity-40"
          >
            <RotateCcw size={14} />
          </button>
        </div>
        {efforts.length > 0 ? (
          <EffortSlider
            efforts={efforts}
            effort={shown}
            onChange={pick}
            engine={engine}
            defaultEffort={defaults.effort}
          />
        ) : (
          <p className="text-meta text-fg-muted">{tr('session.ComposerMenus.modelHasNoEffortLevels')}</p>
        )}
        {(fast !== undefined || ultracode !== undefined) && (
          <div className="mt-3 flex gap-1.5">
            {fast !== undefined && (
              <ToggleChip
                on={fastOn}
                icon={<Zap size={13} />}
                label={tr('channels.agent.fast')}
                tone="accent"
                onClick={() => toggle(!fastOn, defaults.fast, onFast)}
              />
            )}
            {ultracode !== undefined && (
              <ToggleChip
                on={ultraOn}
                icon={<Sparkles size={13} />}
                label={tr('channels.agent.ultracode')}
                tone="ultracode"
                onClick={() => toggle(!ultraOn, defaults.ultracode, onUltracode)}
              />
            )}
          </div>
        )}
        <p className="mt-2.5 border-t border-line-subtle pt-2 text-meta text-fg-faint">
          {tr('channels.agent.effortScope')}
        </p>
      </Popover>
    </>
  )
}

function ToggleChip({
  on,
  icon,
  label,
  tone,
  onClick,
}: {
  on: boolean
  icon: ReactNode
  label: string
  tone: 'accent' | 'ultracode'
  onClick: () => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={onClick}
      className={cn(
        'press flex h-8 flex-1 items-center justify-center gap-1.5 rounded-md border text-meta',
        !on && 'border-line text-fg-secondary hover:bg-hover',
        on && tone === 'accent' && 'border-accent-line bg-accent-soft text-accent-fg',
        on && tone === 'ultracode' && 'border-ultracode/40 bg-ultracode/10 text-ultracode',
      )}
    >
      {icon}
      {label}
    </button>
  )
}

/** 权限：复用输入框的权限菜单行（图标、名字、一句说明）；「跟随默认」在最上面 */
export function PermissionPicker({
  value,
  modes,
  defaultMode,
  onChange,
}: {
  /** '' 是跟随默认 */
  value: PermissionMode | ''
  modes: readonly PermissionMode[]
  defaultMode: PermissionMode | null
  onChange: (m: PermissionMode | '') => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)
  const shown = value || defaultMode
  const Icon = shown ? PERMISSION_ICON[shown] : PERMISSION_ICON.ask
  const pick = (m: PermissionMode | '') => {
    onChange(m)
    setOpen(false)
  }
  return (
    <>
      <PickerButton
        name="permission"
        btnRef={ref}
        open={open}
        onClick={() => setOpen(v => !v)}
        warn={value === 'full'}
        icon={<Icon size={14} strokeWidth={1.5} />}
      >
        <span className="truncate">
          {value
            ? PERMISSION_INFO[value].label
            : tr('channels.agent.follow', {
                value: defaultMode ? PERMISSION_INFO[defaultMode].label : tr('channels.agent.default'),
              })}
        </span>
      </PickerButton>
      <Popover open={open} onClose={() => setOpen(false)} anchor={ref} layer="dialog" className="w-80" role="menu">
        <MenuTitle>{tr('channels.agent.permission')}</MenuTitle>
        <MenuRow
          selected={!value}
          title={tr('channels.agent.follow', {
            value: defaultMode ? PERMISSION_INFO[defaultMode].label : tr('channels.agent.default'),
          })}
          hint={tr('channels.agent.permissionFollowHint')}
          onClick={() => pick('')}
        />
        {(['ask', 'edits', 'auto', 'plan'] as const)
          .filter(m => modes.includes(m))
          .map(m => {
            const MIcon = PERMISSION_ICON[m]
            return (
              <MenuRow
                key={m}
                selected={value === m}
                icon={<MIcon size={16} strokeWidth={1.5} className="text-fg-muted" />}
                title={PERMISSION_INFO[m].label}
                hint={PERMISSION_INFO[m].hint}
                onClick={() => pick(m)}
              />
            )
          })}
        {modes.includes('full') && (
          <div className="mt-1 border-t border-line-subtle pt-1">
            <MenuRow
              selected={value === 'full'}
              icon={<PERMISSION_ICON.full size={16} strokeWidth={1.5} className="text-warn" />}
              title={<span className="text-warn">{PERMISSION_INFO.full.label}</span>}
              hint={PERMISSION_INFO.full.hint}
              onClick={() => pick('full')}
            />
          </div>
        )}
      </Popover>
    </>
  )
}

/** 工作目录：项目 + Git 副本合在一个菜单里 */
export function FolderPicker({
  projects,
  projectId,
  onProject,
  copies,
  copyId,
  onCopy,
}: {
  projects: { value: string; label: string; hint?: string; disabled?: boolean; description?: string }[]
  projectId: string
  onProject: (id: string) => void
  copies: { copyId: string; name: string; branch?: string | null }[]
  copyId: string
  onCopy: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)
  const project = projects.find(p => p.value === projectId)
  const copy = copies.find(c => c.copyId === copyId)
  return (
    <>
      <PickerButton
        name="folder"
        btnRef={ref}
        open={open}
        onClick={() => setOpen(v => !v)}
        icon={<Folder size={14} strokeWidth={1.5} />}
        tag={copy ? copy.name : tr('channels.agent.mainTree')}
      >
        <span className="truncate">{project?.label ?? projectId}</span>
      </PickerButton>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={ref}
        layer="dialog"
        className="max-h-[360px] w-80 overflow-y-auto [scrollbar-width:thin]"
        role="menu"
      >
        <MenuTitle>{tr('channels.agent.project')}</MenuTitle>
        {projects.map(p => (
          <MenuRow
            key={p.value}
            selected={p.value === projectId}
            disabled={p.disabled}
            title={p.label}
            hint={p.description ?? p.hint}
            onClick={() => {
              onProject(p.value)
              onCopy('')
            }}
          />
        ))}
        <div className="mt-1 border-t border-line-subtle pt-1">
          <MenuTitle>{tr('channels.agent.copyTitle')}</MenuTitle>
          <MenuRow
            selected={!copyId}
            title={tr('channels.agent.mainTree')}
            onClick={() => {
              onCopy('')
              setOpen(false)
            }}
          />
          {copies.map(c => (
            <MenuRow
              key={c.copyId}
              selected={c.copyId === copyId}
              title={c.name}
              hint={c.branch ?? undefined}
              onClick={() => {
                onCopy(c.copyId)
                setOpen(false)
              }}
            />
          ))}
        </div>
      </Popover>
    </>
  )
}
