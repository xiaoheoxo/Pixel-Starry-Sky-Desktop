// AI 成员模板界面：顶栏模板菜单、名片下方快捷胶囊、存为模板弹窗、双栏模板管理与编辑器。
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Copy,
  Download,
  Pencil,
  Plus,
  RotateCcw,
  Settings2,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { createPortal } from 'react-dom'
import {
  defaultableEfforts,
  EFFORTS,
  PERMISSION_MODES,
  type Effort,
  type EngineId,
  type PermissionMode,
} from '@pixelsky/protocol'
import { Button, cn, Popover, Select, Switch, useToast } from '@/ui'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { DiscardBar } from '@/ui/DiscardBar'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '../../i18n/core'
import type { AgentMember } from '@/data/types'
import { effortLabel, PERMISSION_INFO, useEngineState } from '@/features/engine'
import { useEngineCatalog } from '@/features/engine/catalog'
import { ModelSourceMenu } from '@/features/session/ModelSourceMenu'
import { MenuRow, MenuTitle } from '@/features/session/ComposerMenus'
import type { ChannelChoice } from '@/features/model-channels/channelModel'
import { defaultAvatar } from '../../../../shared/channels/avatar'
import type { AgentAvatar, AgentTools } from '../../../../shared/types/channels'
import { AvatarEditorButton } from './AvatarPicker'
import { MemberAvatar } from './ChannelMessage'
import { memberEngines, type SourceKey } from './agentSource'
import { memberOfChoice, memberSourceController } from './memberSourceMenu'
import {
  MEMBER_INSTRUCTIONS_MAX,
  MEMBER_TEMPLATE_LABEL_MAX,
  MEMBER_TEMPLATE_MAX,
  MEMBER_TEMPLATE_PARTS,
  importMemberTemplatesJson,
  mergeMemberTemplates,
  moveMemberTemplate,
  resolveMemberTemplate,
  restoreBuiltinTemplates,
  sameTemplateLabel,
  setMemberTemplates,
  templateFromAgentForm,
  useMemberTemplates,
  withMemberTemplate,
  withoutMemberTemplate,
  type MemberTemplate,
  type MemberTemplatePart,
  type MemberTemplateToggle,
} from './memberTemplates'

const errorText = (e: unknown): string => translateMessage(e instanceof Error ? e.message : String(e))

const INPUT =
  'h-8 w-full min-w-0 rounded-md border border-line bg-surface px-2.5 text-ui text-fg outline-none focus:border-accent-line'

function previewMember(t: MemberTemplate): AgentMember {
  const name = (t.memberName || t.label || '?').trim()
  return {
    kind: 'agent',
    id: t.id,
    name,
    engine: (t.engine || 'claude') as EngineId,
    model: t.model || null,
    machineId: 'local',
    avatar: t.avatar ?? defaultAvatar(name),
  } as AgentMember
}

export function templateSummary(raw: MemberTemplate): string {
  const t = resolveMemberTemplate(raw)
  const parts = [
    t.permission ? PERMISSION_INFO[t.permission].label : '',
    t.effort ? effortLabel(t.effort) : '',
    t.model || (t.engine ? t.engine : ''),
  ].filter(Boolean)
  if (parts.length) return parts.join(' · ')
  if (t.mode === 'shared') return tr('channels.agent.mode.shared')
  return tr('channels.agent.tpl.noModelSpec')
}

function TemplateBadge({ tpl }: { tpl: MemberTemplate }) {
  if (!tpl.builtin) {
    return (
      <span className="shrink-0 rounded-sm bg-accent-soft px-1 text-[10px] leading-4 text-accent-fg">
        {tr('channels.agent.tpl.badgeCustom')}
      </span>
    )
  }
  return (
    <span className="shrink-0 rounded-sm bg-subtle px-1 text-[10px] leading-4 text-fg-muted">
      {tr(tpl.modified ? 'channels.agent.tpl.badgeModified' : 'channels.agent.tpl.badgeBuiltin')}
    </span>
  )
}

// ---------------------------------------------------------------------------
// 1. 顶栏「模板 ▾」下拉菜单（与新建频道对称）
// ---------------------------------------------------------------------------

export function MemberTemplateMenuButton({
  activeId,
  onApply,
  onBlank,
  onSaveCurrent,
  onManage,
}: {
  activeId: string | null
  onApply: (tpl: MemberTemplate) => void
  onBlank: () => void
  onSaveCurrent: () => void
  onManage: () => void
}) {
  useI18n()
  const { items } = useMemberTemplates()
  const resolved = items.map(resolveMemberTemplate)
  const active = resolved.find(t => t.id === activeId) ?? null
  const [open, setOpen] = useState(false)
  const btnRef = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        data-member-template-menu=""
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
        className={cn(
          'press flex h-6 max-w-[190px] items-center gap-1 rounded-md px-2 text-meta',
          active ? 'bg-accent-soft text-accent-fg' : 'text-fg-muted hover:bg-hover hover:text-fg',
        )}
      >
        <Sparkles size={12} className="shrink-0" />
        <span className="truncate">
          {active ? tr('channels.agent.tpl.active', { name: active.label }) : tr('channels.agent.tpl.menu')}
        </span>
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={btnRef}
        align="end"
        layer="dialog"
        role="menu"
        className="max-h-[380px] w-[290px] overflow-y-auto [scrollbar-width:thin]"
      >
        <MenuTitle>{tr('channels.agent.tpl.choose')}</MenuTitle>
        <MenuRow
          selected={!activeId}
          title={tr('channels.agent.tpl.blank')}
          hint={tr('channels.agent.tpl.blankHint')}
          onClick={() => {
            onBlank()
            setOpen(false)
          }}
        />
        {resolved.map(t => (
          <MenuRow
            key={t.id}
            selected={activeId === t.id}
            icon={<MemberAvatar member={previewMember(t)} size={22} />}
            title={
              <span className="flex items-center gap-1.5">
                <span className="truncate">{t.label}</span>
                <TemplateBadge tpl={t} />
              </span>
            }
            hint={templateSummary(t)}
            onClick={() => {
              onApply(t)
              setOpen(false)
            }}
          />
        ))}
        <div className="my-1 border-t border-line-subtle" />
        <MenuRow
          icon={<Plus size={14} className="text-accent-fg" />}
          title={tr('channels.agent.tpl.saveCurrentEllipsis')}
          onClick={() => {
            setOpen(false)
            onSaveCurrent()
          }}
        />
        <MenuRow
          icon={<Settings2 size={14} className="text-fg-muted" />}
          title={tr('channels.agent.tpl.manageEllipsis')}
          onClick={() => {
            setOpen(false)
            onManage()
          }}
        />
      </Popover>
    </>
  )
}

// ---------------------------------------------------------------------------
// 2. 名片下方快捷胶囊条 + 已套用提示条
// ---------------------------------------------------------------------------

export function MemberTemplateStrip({
  activeId,
  onApply,
  onEdit,
  onBlank,
  onSaveCurrent,
  onManage,
}: {
  activeId: string | null
  onApply: (tpl: MemberTemplate) => void
  onEdit: (id: string) => void
  onBlank: () => void
  onSaveCurrent: () => void
  onManage: () => void
}) {
  useI18n()
  const { items } = useMemberTemplates()
  const resolved = items.map(resolveMemberTemplate)
  const pinned = resolved.filter(t => t.pinned)
  const active = resolved.find(t => t.id === activeId) ?? null

  return (
    <div className="mt-1.5 ml-[52px] flex flex-col gap-1.5">
      <div data-member-template-strip="" className="flex flex-wrap items-center gap-1.5">
        {pinned.map(t => {
          const on = t.id === activeId
          const color = t.avatar?.color ? `var(--avatar-${t.avatar.color})` : 'var(--text-faint)'
          return (
            <span
              key={t.id}
              className={cn(
                'group inline-flex h-[22px] items-center rounded-full border text-meta transition-colors',
                on
                  ? 'border-accent-line bg-accent-soft text-accent-fg'
                  : 'border-line text-fg-muted hover:border-accent-line hover:text-fg',
              )}
            >
              <button
                type="button"
                data-member-template-pill={t.id}
                title={t.instructions || t.label}
                onClick={() => onApply(t)}
                className="flex h-full items-center gap-1.5 pr-2 pl-2"
              >
                <span className="size-1.5 shrink-0 rounded-full" style={{ background: color }} />
                <span className="max-w-[120px] truncate">{t.label}</span>
              </button>
              <button
                type="button"
                aria-label={`${tr('channels.agent.tpl.editThis')}: ${t.label}`}
                title={tr('channels.agent.tpl.editThis')}
                onClick={() => onEdit(t.id)}
                className="hidden h-full items-center pr-1.5 text-fg-faint group-hover:flex hover:text-fg"
              >
                <Pencil size={10} />
              </button>
            </span>
          )
        })}
        <button
          type="button"
          data-member-template-save=""
          onClick={onSaveCurrent}
          className="press inline-flex h-[22px] items-center gap-1 rounded-full border border-dashed border-line-strong px-2 text-meta text-fg-muted hover:border-solid hover:border-accent-line hover:bg-accent-soft hover:text-accent-fg"
        >
          <Plus size={11} />
          {tr('channels.agent.tpl.saveCurrent')}
        </button>
        <button
          type="button"
          data-member-template-manage=""
          onClick={onManage}
          className="press inline-flex h-[22px] items-center gap-1 rounded-md px-1.5 text-meta text-fg-muted hover:bg-hover hover:text-fg"
        >
          {tr('channels.agent.tpl.manage')} ({items.length})
        </button>
      </div>

      {active && (
        <div className="flex items-center justify-between gap-2 rounded-md bg-accent-soft px-2.5 py-1 text-meta text-accent-fg">
          <span className="min-w-0 truncate">{tr('channels.agent.tpl.applied', { name: active.label })}</span>
          <span className="flex shrink-0 items-center gap-2.5">
            <button type="button" onClick={() => onEdit(active.id)} className="hover:underline">
              {tr('channels.agent.tpl.editThis')}
            </button>
            <button type="button" onClick={onBlank} className="text-fg-muted hover:text-fg hover:underline">
              {tr('channels.agent.tpl.resetBlank')}
            </button>
          </span>
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// 3. 「存为成员模板」弹窗
// ---------------------------------------------------------------------------

export function SaveMemberTemplateDialog({
  form,
  onSaved,
  onClose,
}: {
  form: {
    name: string
    avatar: AgentAvatar | null
    instructions: string
    engine: EngineId
    source: SourceKey
    model: string
    groupId: string | null
    effort: Effort | ''
    permission: PermissionMode | ''
    fast: MemberTemplateToggle
    ultracode: MemberTemplateToggle
    mode: 'per-task' | 'shared'
    tools: AgentTools | null
  }
  onSaved: (tpl: MemberTemplate) => void
  onClose: () => void
}) {
  useI18n()
  const templates = useMemberTemplates()
  const [label, setLabel] = useState(() =>
    (form.name.trim() || tr('channels.agent.tpl.newDefaultName')).slice(0, MEMBER_TEMPLATE_LABEL_MAX),
  )
  const [parts, setParts] = useState<readonly MemberTemplatePart[]>(MEMBER_TEMPLATE_PARTS)
  const [pinned, setPinned] = useState(true)
  const [overwrite, setOverwrite] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const resolved = templates.items.map(resolveMemberTemplate)
  const conflict = resolved.find(t => sameTemplateLabel(t.label, label))
  const full = (!conflict || !overwrite) && templates.items.length >= MEMBER_TEMPLATE_MAX
  const blocked = !label.trim() || full

  const partRows: { part: MemberTemplatePart; title: string; detail: string }[] = [
    {
      part: 'identity',
      title: tr('channels.agent.tpl.partIdentity'),
      detail: [form.name.trim() ? `@${form.name.trim()}` : '', form.instructions.trim() || tr('channels.preset.none')]
        .filter(Boolean)
        .join(' · '),
    },
    {
      part: 'model',
      title: tr('channels.agent.tpl.partModel'),
      detail: [
        form.model || form.engine,
        form.effort ? effortLabel(form.effort) : '',
        form.permission ? PERMISSION_INFO[form.permission].label : '',
      ]
        .filter(Boolean)
        .join(' · '),
    },
    {
      part: 'advanced',
      title: tr('channels.agent.tpl.partAdvanced'),
      detail: [
        tr(form.mode === 'shared' ? 'channels.agent.mode.shared' : 'channels.agent.mode.perTask'),
        form.tools ? tr('channels.agent.toolsOnly') : tr('channels.agent.toolsFollow'),
      ].join(' · '),
    },
  ]

  const submit = () => {
    if (blocked) return
    const replacing = conflict && overwrite ? conflict : null
    const nextTpl = templateFromAgentForm({
      id: replacing?.id ?? `tpl-${crypto.randomUUID()}`,
      label,
      pinned,
      builtin: replacing?.builtin,
      parts,
      ...form,
    })
    try {
      setMemberTemplates(withMemberTemplate(templates, nextTpl))
      onSaved(nextTpl)
      onClose()
    } catch (e) {
      setError(errorText(e))
    }
  }

  return (
    <ConfirmDialog
      title={tr('channels.agent.tpl.saveTitle')}
      confirmLabel={tr('channels.preset.save')}
      cancelLabel={tr('channels.dialog.cancel')}
      busy={false}
      focusInput
      confirmDisabled={blocked}
      error={error ?? (full ? tr('channels.agent.tpl.full', { n: MEMBER_TEMPLATE_MAX }) : null)}
      onConfirm={submit}
      onCancel={onClose}
      description={
        <form
          className="flex flex-col gap-3"
          onSubmit={e => {
            e.preventDefault()
            submit()
          }}
        >
          <label className="flex flex-col gap-1.5">
            <span className="text-meta font-medium text-fg-muted">{tr('channels.agent.tpl.label')}</span>
            <input
              value={label}
              maxLength={MEMBER_TEMPLATE_LABEL_MAX}
              placeholder={tr('channels.agent.tpl.labelPlaceholder')}
              onChange={e => setLabel(e.target.value)}
              className={INPUT}
            />
          </label>
          {conflict && (
            <div className="flex flex-wrap gap-3 text-meta">
              <label className="flex items-center gap-1.5">
                <input type="radio" name="tpl-save-mode" checked={overwrite} onChange={() => setOverwrite(true)} />
                {tr('channels.agent.tpl.overwrite', { name: conflict.label })}
              </label>
              <label className="flex items-center gap-1.5">
                <input type="radio" name="tpl-save-mode" checked={!overwrite} onChange={() => setOverwrite(false)} />
                {tr('channels.agent.tpl.saveNew')}
              </label>
            </div>
          )}
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1.5 text-meta font-medium text-fg-muted">{tr('channels.agent.tpl.saveParts')}</legend>
            <div className="flex flex-col rounded-lg border border-line-card">
              {partRows.map((row, i) => (
                <label
                  key={row.part}
                  className={cn('flex items-start gap-2 px-2.5 py-2', i > 0 && 'border-t border-line-subtle')}
                >
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={parts.includes(row.part)}
                    onChange={e =>
                      setParts(list => (e.target.checked ? [...list, row.part] : list.filter(p => p !== row.part)))
                    }
                  />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-list text-fg">{row.title}</span>
                    <span className="break-words text-meta text-fg-muted">{row.detail}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <label className="flex items-center justify-between gap-3 rounded-lg border border-line-card px-3 py-2">
            <span className="flex min-w-0 flex-col">
              <span className="text-list text-fg">{tr('channels.agent.tpl.pinTitle')}</span>
              <span className="text-meta text-fg-muted">{tr('channels.agent.tpl.pinHint')}</span>
            </span>
            <Switch size="sm" checked={pinned} label={tr('channels.agent.tpl.pinTitle')} onChange={setPinned} />
          </label>
          <p className="text-meta text-fg-muted">{tr('channels.agent.tpl.saveHint')}</p>
          <button type="submit" hidden />
        </form>
      }
    />
  )
}

// ---------------------------------------------------------------------------
// 4. 双栏「管理与编辑成员模板」弹窗
// ---------------------------------------------------------------------------

export function ManageMemberTemplatesDialog({
  initialId,
  onApply,
  onClose,
}: {
  initialId?: string | null
  onApply?: (tpl: MemberTemplate) => void
  onClose: () => void
}) {
  useI18n()
  const toast = useToast()
  const store = useMemberTemplates()
  const engines = useEngineState(s => s.engines)
  const ready = memberEngines(engines)
  const resolved = store.items.map(resolveMemberTemplate)

  const [selectedId, setSelectedId] = useState<string | null>(() =>
    initialId && resolved.some(t => t.id === initialId) ? initialId : (resolved[0]?.id ?? null),
  )
  const [draft, setDraft] = useState<MemberTemplate | null>(() => {
    const first = resolved.find(t => t.id === selectedId)
    return first ? structuredClone(first) : null
  })
  const [dirty, setDirty] = useState(false)
  const [asking, setAsking] = useState(false)
  // 问「放弃修改吗」时在等的那件事：没有就是关闭弹窗
  const pending = useRef<(() => void) | null>(null)
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [modelOpen, setModelOpen] = useState(false)
  const [importing, setImporting] = useState(false)
  const [importText, setImportText] = useState('')
  const [importError, setImportError] = useState<string | null>(null)

  const shellRef = useRef<HTMLDivElement>(null)
  const stateRef = useRef({ dirty, asking, onClose })
  stateRef.current = { dirty, asking, onClose }

  const requestClose = () => {
    if (stateRef.current.dirty && !stateRef.current.asking) {
      pending.current = null
      setAsking(true)
    } else stateRef.current.onClose()
  }
  /** 会换掉正在编辑的内容的操作：有没保存的修改时先问 */
  const guard = (run: () => void) => {
    if (!dirty) return run()
    pending.current = run
    setAsking(true)
  }
  const discard = () => {
    const run = pending.current
    pending.current = null
    setAsking(false)
    if (run) run()
    else onClose()
  }

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return
      if (document.querySelector('[data-popover],[data-session-confirm]')) return
      const shells = document.querySelectorAll('[data-agent-form]')
      if (shells[shells.length - 1] !== shellRef.current) return
      e.preventDefault()
      if (stateRef.current.asking) setAsking(false)
      else requestClose()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      if (prev?.isConnected) prev.focus({ preventScroll: true })
    }
  }, [])

  const selectTemplate = (id: string) => {
    const found = resolved.find(t => t.id === id)
    if (!found || id === selectedId) return
    setSelectedId(id)
    setDraft(structuredClone(found))
    setDirty(false)
    setError(null)
  }

  const patchDraft = (patch: Partial<MemberTemplate>) => {
    setDraft(d => (d ? { ...d, ...patch } : d))
    setDirty(true)
    setError(null)
  }

  const writeStore = (next: typeof store): boolean => {
    try {
      setMemberTemplates(next)
      setError(null)
      return true
    } catch (e) {
      setError(errorText(e))
      return false
    }
  }

  const saveDraft = (applyAfter: boolean) => {
    if (!draft) return
    const label = draft.label.trim().slice(0, MEMBER_TEMPLATE_LABEL_MAX)
    if (!label) {
      setError(tr('channels.agent.tpl.nameEmpty'))
      return
    }
    const saved: MemberTemplate = {
      ...draft,
      label,
      memberName: draft.memberName?.trim() || undefined,
      modified: draft.builtin ? true : draft.modified,
      updatedAt: Date.now(),
    }
    if (!writeStore(withMemberTemplate(store, saved))) return
    setDraft(structuredClone(saved))
    setDirty(false)
    toast(tr('channels.agent.tpl.saved', { name: saved.label }))
    if (applyAfter) {
      onApply?.(saved)
      onClose()
    }
  }

  const createNew = () => {
    const item: MemberTemplate = {
      id: `tpl-${crypto.randomUUID()}`,
      builtin: false,
      pinned: true,
      label: tr('channels.agent.tpl.newDefaultName').slice(0, MEMBER_TEMPLATE_LABEL_MAX),
      avatar: { style: 'icon', color: 'purple', icon: 'sparkles' },
      instructions: '',
      mode: 'per-task',
      updatedAt: Date.now(),
    }
    if (!writeStore(withMemberTemplate(store, item))) return
    setSelectedId(item.id)
    setDraft(structuredClone(item))
    setDirty(false)
  }

  const duplicateCurrent = () => {
    if (!draft) return
    const copy: MemberTemplate = {
      ...structuredClone(draft),
      id: `tpl-${crypto.randomUUID()}`,
      builtin: false,
      modified: false,
      label: `${draft.label} ${tr('channels.agent.tpl.copySuffix')}`.slice(0, MEMBER_TEMPLATE_LABEL_MAX),
      updatedAt: Date.now(),
    }
    if (!writeStore(withMemberTemplate(store, copy))) return
    setSelectedId(copy.id)
    setDraft(structuredClone(copy))
    setDirty(false)
  }

  const deleteCurrent = (id: string) => {
    if (store.items.length <= 1) {
      setError(tr('channels.agent.tpl.keepOne'))
      return
    }
    const next = withoutMemberTemplate(store, id)
    if (!writeStore(next)) return
    const fallback = next.items.map(resolveMemberTemplate)[0] ?? null
    setSelectedId(fallback?.id ?? null)
    setDraft(fallback ? structuredClone(fallback) : null)
    setDirty(false)
  }

  const restoreBuiltins = () => {
    const next = restoreBuiltinTemplates(store)
    if (!writeStore(next)) return
    const list = next.items.map(resolveMemberTemplate)
    const target = list.find(t => t.id === selectedId) ?? list[0] ?? null
    setSelectedId(target?.id ?? null)
    setDraft(target ? structuredClone(target) : null)
    setDirty(false)
    toast(tr('channels.agent.tpl.restored'))
  }

  const exportJson = () => {
    const text = JSON.stringify(resolved, null, 2)
    void navigator.clipboard?.writeText(text).then(
      () => toast(tr('channels.agent.tpl.exported')),
      () => setError(text),
    )
  }

  const confirmImport = () => {
    try {
      const list = importMemberTemplatesJson(importText)
      if (!writeStore(mergeMemberTemplates(store, list))) return
      const first = resolveMemberTemplate(list[0])
      setSelectedId(first.id)
      setDraft(structuredClone(first))
      setDirty(false)
      setImporting(false)
      setImportText('')
      setImportError(null)
      toast(tr('channels.agent.tpl.imported', { n: list.length }))
    } catch (e) {
      setImportError(errorText(e))
    }
  }

  const q = query.trim().toLowerCase()
  const filtered = resolved.filter(
    t => !q || t.label.toLowerCase().includes(q) || t.instructions.toLowerCase().includes(q),
  )

  const targetEngine = (draft?.engine || ready[0]?.id || 'claude') as EngineId
  const catalog = useEngineCatalog(targetEngine)
  const caps = engines.find(e => e.id === targetEngine)?.caps
  const efforts = defaultableEfforts(
    (draft?.model && catalog?.models?.find(m => m.id === draft.model)?.efforts) || caps?.efforts || EFFORTS,
  )
  const permModes = PERMISSION_MODES.filter(m => caps?.permissionModes.includes(m) ?? true)
  const memberCtrl = memberSourceController({
    engine: targetEngine,
    source: (draft?.source || 'self') as SourceKey,
    model: draft?.model || '',
    groupId: draft?.groupId ?? null,
    engines,
    onChoice: (c: ChannelChoice) => {
      const next = memberOfChoice(c)
      patchDraft({ engine: next.engine, source: next.source, model: next.model })
      setModelOpen(false)
    },
    onGroup: groupId => patchDraft({ groupId }),
  })

  const avatarValue: AgentAvatar = draft?.avatar ?? defaultAvatar(draft?.memberName || draft?.label || '?')

  return createPortal(
    <div
      className="fixed inset-0 z-[80] flex items-start justify-center bg-scrim p-4 pt-[6vh]"
      onMouseDown={e => {
        if (e.target === e.currentTarget) requestClose()
      }}
    >
      <div
        ref={shellRef}
        role="dialog"
        aria-modal="true"
        aria-label={tr('channels.agent.tpl.manageTitle')}
        data-agent-form=""
        className="pop-in flex max-h-[88vh] w-full max-w-[820px] flex-col rounded-xl border border-line-card bg-popover text-fg shadow-popover outline-none"
      >
        {/* 顶栏 */}
        <div className="flex items-center gap-2 border-b border-line-subtle px-4 py-3">
          <span className="text-list font-semibold text-fg">{tr('channels.agent.tpl.manageTitle')}</span>
          <span className="flex-1" />
          <button
            type="button"
            onClick={requestClose}
            aria-label={tr('channels.dialog.cancel')}
            className="press grid size-7 place-items-center rounded-md text-fg-muted hover:bg-hover hover:text-fg"
          >
            <X size={15} />
          </button>
        </div>

        {/* 主体双栏 */}
        <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[260px_minmax(0,1fr)]">
          {/* 左栏：模板列表 */}
          <aside className="flex min-h-0 flex-col border-b border-line-subtle bg-subtle md:border-r md:border-b-0">
            <div className="border-b border-line-subtle p-2.5">
              <input
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder={tr('channels.agent.tpl.search')}
                className={INPUT}
              />
            </div>
            <div className="flex-1 overflow-y-auto p-1.5 [scrollbar-width:thin]">
              {filtered.length === 0 ? (
                <p className="px-2 py-6 text-center text-meta text-fg-muted">{tr('channels.agent.tpl.emptySearch')}</p>
              ) : (
                <div className="flex flex-col gap-0.5">
                  {filtered.map(t => {
                    const active = t.id === selectedId
                    return (
                      <div
                        key={t.id}
                        className={cn(
                          'group flex items-center gap-2 rounded-lg border px-2 py-1.5',
                          active ? 'border-line bg-surface' : 'border-transparent hover:bg-hover',
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => guard(() => selectTemplate(t.id))}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          <MemberAvatar member={previewMember(t)} size={26} />
                          <span className="flex min-w-0 flex-1 flex-col">
                            <span className="flex items-center gap-1 text-list font-medium text-fg">
                              <span className="truncate">{t.label}</span>
                              <TemplateBadge tpl={t} />
                              {t.pinned && <span className="size-1.5 shrink-0 rounded-full bg-accent" />}
                            </span>
                            <span className="truncate text-meta text-fg-muted">{templateSummary(t)}</span>
                          </span>
                        </button>
                        <span className="flex shrink-0 flex-col opacity-0 group-hover:opacity-100">
                          <button
                            type="button"
                            aria-label={tr('channels.agent.tpl.moveUp')}
                            onClick={() => writeStore(moveMemberTemplate(store, t.id, -1))}
                            className="grid size-4 place-items-center rounded text-fg-muted hover:bg-selected hover:text-fg"
                          >
                            <ArrowUp size={10} />
                          </button>
                          <button
                            type="button"
                            aria-label={tr('channels.agent.tpl.moveDown')}
                            onClick={() => writeStore(moveMemberTemplate(store, t.id, 1))}
                            className="grid size-4 place-items-center rounded text-fg-muted hover:bg-selected hover:text-fg"
                          >
                            <ArrowDown size={10} />
                          </button>
                        </span>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5 border-t border-line-subtle p-2.5">
              <Button className="h-7 flex-1 justify-center gap-1 px-2 text-meta" onClick={() => guard(createNew)}>
                <Plus size={12} />
                {tr('channels.agent.tpl.newBtn')}
              </Button>
              <Button
                className="h-7 gap-1 px-2 text-meta"
                title={tr('channels.agent.tpl.import')}
                onClick={() =>
                  guard(() => {
                    setImportText('')
                    setImportError(null)
                    setImporting(true)
                  })
                }
              >
                <Upload size={12} />
              </Button>
              <Button className="h-7 gap-1 px-2 text-meta" title={tr('channels.agent.tpl.export')} onClick={exportJson}>
                <Download size={12} />
              </Button>
              <Button
                className="h-7 gap-1 px-2 text-meta"
                title={tr('channels.agent.tpl.restore')}
                onClick={() => guard(restoreBuiltins)}
              >
                <RotateCcw size={12} />
              </Button>
            </div>
          </aside>

          {/* 右栏：模板编辑器 */}
          <div className="flex min-h-0 flex-col">
            {draft ? (
              <>
                <div className="flex flex-1 flex-col gap-3.5 overflow-y-auto p-4 [scrollbar-width:thin]">
                  <div className="flex items-start gap-3">
                    <AvatarEditorButton
                      member={previewMember(draft)}
                      size={42}
                      value={avatarValue}
                      layer="dialog"
                      onChange={avatar => patchDraft({ avatar })}
                    />
                    <div className="grid min-w-0 flex-1 grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <label className="flex flex-col gap-1">
                        <span className="text-meta font-medium text-fg-muted">{tr('channels.agent.tpl.label')}</span>
                        <input
                          value={draft.label}
                          maxLength={MEMBER_TEMPLATE_LABEL_MAX}
                          placeholder={tr('channels.agent.tpl.labelPlaceholder')}
                          onChange={e => patchDraft({ label: e.target.value })}
                          className={INPUT}
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="flex items-center justify-between text-meta font-medium text-fg-muted">
                          <span>{tr('channels.agent.tpl.memberName')}</span>
                          <span className="font-normal text-fg-faint">{tr('channels.agent.tpl.optional')}</span>
                        </span>
                        <input
                          value={draft.memberName ?? ''}
                          maxLength={40}
                          placeholder={tr('channels.agent.tpl.memberNamePlaceholder')}
                          onChange={e => patchDraft({ memberName: e.target.value })}
                          className={INPUT}
                        />
                      </label>
                    </div>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between text-meta">
                      <span className="font-medium text-fg-muted">{tr('channels.agent.tpl.dutyLabel')}</span>
                      <span className="text-fg-faint">
                        {draft.instructions.length} / {MEMBER_INSTRUCTIONS_MAX}
                      </span>
                    </div>
                    <textarea
                      value={draft.instructions}
                      maxLength={MEMBER_INSTRUCTIONS_MAX}
                      rows={5}
                      placeholder={tr('channels.agent.tpl.dutyPlaceholder')}
                      onChange={e => patchDraft({ instructions: e.target.value })}
                      className="w-full resize-y rounded-md border border-line bg-surface px-3 py-2 text-ui leading-relaxed text-fg outline-none focus:border-accent-line"
                    />
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-meta text-fg-faint">{tr('channels.agent.tpl.snippetHint')}</span>
                      {(
                        [
                          ['channels.agent.tpl.snippetScope', 'channels.agent.tpl.snippetScopeText'],
                          ['channels.agent.tpl.snippetRule', 'channels.agent.tpl.snippetRuleText'],
                          ['channels.agent.tpl.snippetDone', 'channels.agent.tpl.snippetDoneText'],
                          ['channels.agent.tpl.snippetBan', 'channels.agent.tpl.snippetBanText'],
                        ] as const
                      ).map(([k, txt]) => (
                        <button
                          key={k}
                          type="button"
                          onClick={() =>
                            patchDraft({
                              instructions: `${draft.instructions}${tr(txt)}`
                                .trimStart()
                                .slice(0, MEMBER_INSTRUCTIONS_MAX),
                            })
                          }
                          className="rounded-full border border-line px-2 py-0.5 text-meta text-fg-muted hover:border-accent-line hover:text-accent-fg"
                        >
                          + {tr(k)}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-1">
                      <span className="text-meta font-medium text-fg-muted">{tr('channels.agent.tpl.modelLabel')}</span>
                      <div className="flex items-center gap-1.5">
                        {draft.engine ? (
                          <div className="flex h-8 min-w-0 flex-1 items-center rounded-md border border-line bg-surface">
                            <ModelSourceMenu
                              embedded
                              live={memberCtrl}
                              open={modelOpen}
                              onOpenChange={setModelOpen}
                              onRequestChoice={c => {
                                const next = memberOfChoice(c)
                                patchDraft({ engine: next.engine, source: next.source, model: next.model })
                                setModelOpen(false)
                              }}
                            />
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              patchDraft({
                                engine: ready[0]?.id ?? 'claude',
                                source: 'self',
                                model: '',
                              })
                            }
                            className="flex h-8 flex-1 items-center justify-between rounded-md border border-line bg-surface px-2.5 text-left text-list text-fg-muted hover:border-line-strong hover:text-fg"
                          >
                            <span className="truncate">{tr('channels.agent.tpl.followCurrent')}</span>
                            <ChevronDown size={13} className="shrink-0 text-fg-faint" />
                          </button>
                        )}
                        {draft.engine && (
                          <button
                            type="button"
                            title={tr('channels.agent.tpl.followCurrent')}
                            onClick={() => patchDraft({ engine: '', source: '', model: '', groupId: null })}
                            className="grid size-8 shrink-0 place-items-center rounded-md border border-line text-fg-muted hover:bg-hover hover:text-fg"
                          >
                            <X size={13} />
                          </button>
                        )}
                      </div>
                    </div>

                    <EditorField label={tr('channels.agent.tpl.effortLabel')}>
                      <Select
                        label={tr('channels.agent.tpl.effortLabel')}
                        value={draft.effort ?? ''}
                        options={[
                          { value: '', label: tr('channels.agent.tpl.followCurrent') },
                          ...efforts.map(e => ({ value: e, label: effortLabel(e) })),
                        ]}
                        onChange={v => patchDraft({ effort: v as Effort | '' })}
                        className="h-8 w-full"
                      />
                    </EditorField>

                    <EditorField label={tr('channels.agent.tpl.permLabel')}>
                      <Select
                        label={tr('channels.agent.tpl.permLabel')}
                        value={draft.permission ?? ''}
                        options={[
                          { value: '', label: tr('channels.agent.tpl.followCurrent') },
                          ...permModes.map(m => ({ value: m, label: PERMISSION_INFO[m].label })),
                        ]}
                        onChange={v => patchDraft({ permission: v as PermissionMode | '' })}
                        className="h-8 w-full"
                      />
                    </EditorField>

                    <EditorField label={tr('channels.agent.tpl.modeLabel')}>
                      <Select
                        label={tr('channels.agent.tpl.modeLabel')}
                        value={draft.mode ?? ''}
                        options={[
                          { value: '', label: tr('channels.agent.tpl.followCurrent') },
                          { value: 'per-task', label: tr('channels.agent.mode.perTask') },
                          { value: 'shared', label: tr('channels.agent.mode.shared') },
                        ]}
                        onChange={v => patchDraft({ mode: v as 'per-task' | 'shared' | '' })}
                        className="h-8 w-full"
                      />
                    </EditorField>
                  </div>

                  <label className="flex items-center justify-between gap-3 rounded-lg border border-line-card bg-surface px-3 py-2">
                    <span className="flex min-w-0 flex-col">
                      <span className="text-list text-fg">{tr('channels.agent.tpl.pinTitle')}</span>
                      <span className="text-meta text-fg-muted">{tr('channels.agent.tpl.pinHint')}</span>
                    </span>
                    <Switch
                      size="sm"
                      checked={draft.pinned}
                      label={tr('channels.agent.tpl.pinTitle')}
                      onChange={pinned => patchDraft({ pinned })}
                    />
                  </label>
                </div>

                {error && (
                  <p role="alert" className="px-4 pb-2 text-meta break-words text-danger">
                    {error}
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-subtle px-4 py-2.5">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => deleteCurrent(draft.id)}
                      className="press flex h-8 items-center gap-1 rounded-md px-2.5 text-meta text-danger hover:bg-danger/10"
                    >
                      <Trash2 size={13} />
                      {tr('channels.agent.tpl.delete')}
                    </button>
                    <button
                      type="button"
                      onClick={duplicateCurrent}
                      className="press flex h-8 items-center gap-1 rounded-md px-2.5 text-meta text-fg-muted hover:bg-hover hover:text-fg"
                    >
                      <Copy size={13} />
                      {tr('channels.agent.tpl.duplicate')}
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button className="h-8 px-3 text-ui" onClick={() => saveDraft(false)}>
                      {tr('channels.agent.tpl.saveChanges')}
                    </Button>
                    {onApply ? (
                      <button
                        type="button"
                        onClick={() => saveDraft(true)}
                        className="press h-8 rounded-md bg-primary px-3.5 text-ui font-medium text-primary-fg"
                      >
                        {tr('channels.agent.tpl.saveAndApply')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={requestClose}
                        className="press h-8 rounded-md bg-primary px-3.5 text-ui font-medium text-primary-fg"
                      >
                        {tr('channels.agent.tpl.back')}
                      </button>
                    )}
                  </div>
                </div>
              </>
            ) : null}
          </div>
        </div>

        {asking && (
          <div className="px-4 pb-3">
            <DiscardBar onKeep={() => setAsking(false)} onDiscard={discard} />
          </div>
        )}

        {importing && (
          <ConfirmDialog
            title={tr('channels.agent.tpl.import')}
            confirmLabel={tr('channels.agent.tpl.import')}
            cancelLabel={tr('channels.dialog.cancel')}
            busy={false}
            focusInput
            error={importError}
            onConfirm={confirmImport}
            onCancel={() => setImporting(false)}
            description={
              <textarea
                value={importText}
                rows={6}
                placeholder={tr('channels.agent.tpl.importPlaceholder')}
                onChange={e => {
                  setImportText(e.target.value)
                  setImportError(null)
                }}
                className="w-full rounded-md border border-line bg-surface p-2.5 font-mono text-meta text-fg outline-none focus:border-accent-line"
              />
            }
          />
        )}
      </div>
    </div>,
    document.body,
  )
}

function EditorField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-meta font-medium text-fg-muted">{label}</span>
      {children}
    </div>
  )
}
