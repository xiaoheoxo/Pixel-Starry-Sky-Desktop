import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '../../i18n/core'
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { FeatureTip } from '@/features/tips/FeatureTip'
import {
  AlarmClock,
  Check,
  ChevronRight,
  CircleStop,
  FileText,
  GitBranch,
  Pause,
  Pencil,
  Play,
  Plus,
  Settings2,
  Sparkles,
  Workflow,
  X,
} from 'lucide-react'
import type { Effort } from '@pixelsky/protocol'
import { Button, cn, IconButton, Popover, Segmented, Select, Spinner, useToast, type SelectOption } from '@/ui'
import { useEngineState } from '@/features/engine'
import { effortLabel } from '@/features/engine/labels'
import type { ChannelMember, ChannelTask, ChannelTextMessage } from '@/data/types'
import type {
  ChannelFlow,
  FlowAction,
  FlowBrief,
  FlowStep,
  FlowStepInput,
  FlowStepKind,
  FlowStepSettings,
  FlowTemplate,
  FlowUsage,
} from '../../../../shared/types/channels'
import { expandTemplate, FLOW_TEMPLATES } from '../../../../shared/channels/flowTemplate'
import { formatTokens } from '@/features/usage/format'
import { MemberAvatar } from './ChannelMessage'
import { PlannerSwitch, plannerSummary, QuestionsForm } from './PlanParts'
import { durText, sumUsage, usageBreakdownTitle, usageText, usageTotalTokens } from './format'
import { GateActions } from './GateActions'
import { assignSteps, finalSteps } from './startPlan'
import { scheduleToInput, type FlowPart } from './model'
import { channelActions, useChannels } from './store'
import { canWakeup, WakeupRules } from './WakeupParts'
import { WakeupDialog } from './WakeupDialog'
import { FlowCanvas, FlowCanvasDialog, StatusIcon, useRemoveStep, type StepStatusText } from './FlowCanvas'
import { StepNumber } from './StepReferences'
import { FlowPanelSteps } from './FlowPanelSteps'
import { RunningTaskStatus } from './ActivityLines'
import { canvasNodes, canvasStages, shortTitle } from './flowCanvasModel'
import {
  addFlowReviewer,
  clearFlowReviewer,
  flowDependencies,
  removeFlowStep,
} from '../../../../shared/channels/flowEdit'

const AUTOSAVE_MS = 600

type Members = ReadonlyMap<string, ChannelMember>

/** 流程操作：失败（校验不过、状态不对）用 toast 说明 */
export function useFlowRun(channelId: string) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const run = (action: FlowAction): Promise<boolean> => {
    setBusy(true)
    return channelActions
      .flow(channelId, action)
      .then(() => true)
      .catch((e: unknown) => {
        toast(tr('channels.flow.failed', { error: translateMessage((e as Error)?.message ?? String(e)) }))
        return false
      })
      .finally(() => setBusy(false))
  }
  return { run, busy }
}

const toInput = (s: FlowStep | FlowStepInput): FlowStepInput => ({
  id: s.id,
  title: s.title,
  memberId: s.memberId,
  deps: s.deps,
  kind: s.kind,
  ...(s.target ? { target: s.target } : {}),
  ...(s.gate ? { gate: true } : {}),
  ...(s.settings && Object.keys(s.settings).length ? { settings: s.settings } : {}),
  // 模板拆的步骤带着角色、交付什么、可选审查：草稿画布要显示，存草稿和开工也要原样带回去
  ...(s.role ? { role: s.role } : {}),
  ...(s.goal ? { goal: s.goal } : {}),
  ...(s.optional ? { optional: true } : {}),
})

/** 一步的临时设置（第 20 项）：不写的跟随成员 */
function StepSettings({
  member,
  value,
  onChange,
  gate,
  onGate,
}: {
  member: ChannelMember | undefined
  value: FlowStepSettings
  onChange: (next: FlowStepSettings) => void
  gate: boolean
  onGate: (next: boolean) => void
}) {
  useI18n()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const engine = member?.kind === 'agent' ? member.engine : null
  const caps = useEngineState(s => s.engines.find(e => e.id === engine)?.caps)
  const follow = tr('channels.flow.follow')
  const toggle = (v: boolean | undefined) => (v === undefined ? '' : v ? 'on' : 'off')
  const toggleOptions: SelectOption<'' | 'on' | 'off'>[] = [
    { value: '', label: follow },
    { value: 'on', label: tr('channels.agent.on') },
    { value: 'off', label: tr('channels.agent.off') },
  ]
  const set = (patch: FlowStepSettings) => {
    const next = { ...value, ...patch }
    for (const k of Object.keys(next) as (keyof FlowStepSettings)[]) if (next[k] === undefined) delete next[k]
    onChange(next)
  }
  const fromToggle = (v: '' | 'on' | 'off') => (v === '' ? undefined : v === 'on')
  const effortOptions: SelectOption<Effort | ''>[] = [
    { value: '', label: follow },
    ...(caps?.efforts ?? []).map(e => ({ value: e, label: effortLabel(e) })),
  ]
  const customized = Object.keys(value).length > 0 || gate
  return (
    <>
      <IconButton
        ref={anchor}
        icon={Settings2}
        iconSize={14}
        label={tr('channels.flow.settings')}
        size={26}
        active={customized}
        onClick={() => setOpen(o => !o)}
      />
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        align="end"
        role="dialog"
        className="w-64 p-3"
      >
        <div className="flex flex-col gap-2.5">
          <label className="flex items-center gap-2 text-ui text-fg">
            <input type="checkbox" checked={gate} onChange={e => onGate(e.target.checked)} />
            {tr('channels.flow.gateToggle')}
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-meta font-medium text-fg-muted">{tr('channels.flow.model')}</span>
            <input
              value={value.model ?? ''}
              onChange={e => set({ model: e.target.value.trim() ? e.target.value : undefined })}
              className="h-8 rounded-md border border-line bg-surface px-2 font-mono text-ui text-fg outline-none focus:border-accent"
            />
          </label>
          {effortOptions.length > 1 && (
            <div className="flex flex-col gap-1">
              <span className="text-meta font-medium text-fg-muted">{tr('channels.agent.effort')}</span>
              <Select
                label={tr('channels.agent.effort')}
                value={value.effort ?? ''}
                options={effortOptions}
                onChange={v => set({ effort: v || undefined })}
              />
            </div>
          )}
          {(caps?.fast ?? true) && (
            <div className="flex flex-col gap-1">
              <span className="text-meta font-medium text-fg-muted">{tr('channels.agent.fast')}</span>
              <Select
                label={tr('channels.agent.fast')}
                value={toggle(value.fast) as '' | 'on' | 'off'}
                options={toggleOptions}
                onChange={v => set({ fast: fromToggle(v) })}
              />
            </div>
          )}
          {(caps?.ultracode ?? true) && (
            <div className="flex flex-col gap-1">
              <span className="text-meta font-medium text-ultracode">{tr('channels.agent.ultracode')}</span>
              <Select
                label={tr('channels.agent.ultracode')}
                value={toggle(value.ultracode) as '' | 'on' | 'off'}
                options={toggleOptions}
                onChange={v => set({ ultracode: fromToggle(v) })}
              />
            </div>
          )}
        </div>
      </Popover>
    </>
  )
}

/** 时长的文字：1 分钟内秒、1 小时内分秒、再长小时 + 分 */
/** 一步的耗时行：「3 分 12 秒 · 2 轮 · 打回 1 次」（§8.2）；没有的部分不显示 */
export function stepStats(step: FlowStep, task: ChannelTask | undefined, now: number): string {
  if (!task) return ''
  const start = task.startedAt ?? task.at
  const parts = [
    start ? durText((task.endedAt ?? now) - start) : '',
    task.round ? tr('channels.flow.dur.rounds', { n: task.round }) : '',
    step.rejects > 0 ? tr('channels.flow.dur.rejects', { n: step.rejects }) : '',
  ]
  return parts.filter(Boolean).join(' · ')
}

/** 整条流程的耗时：开始运行到最后一个任务结束（运行中到现在），不把并行的加起来 */
function flowTotal(flow: ChannelFlow, tasks: ChannelTask[], now: number): string {
  // 从最早那一步开始算（since 是护栏的计数起点，继续时会重置）
  const starts = tasks.map(t => t.startedAt ?? t.at)
  const start = starts.length ? Math.min(...starts) : flow.since?.at
  if (!start) return ''
  const ends = tasks.flatMap(t => (t.endedAt ? [t.endedAt] : []))
  const end = flow.status === 'running' ? now : Math.max(0, ...ends)
  if (end <= start) return ''
  const m = Math.round((end - start) / 60_000)
  const time = m < 1 ? durText(end - start) : m < 60 ? tr('channels.flow.dur.min', { m }) : durText(end - start)
  const rounds = tasks.reduce((n, t) => n + (t.round ?? 0), 0)
  return rounds > 0 ? tr('channels.flow.dur.total', { time, rounds }) : time
}

const LEDGER_TONE: Record<string, string> = {
  research: 'var(--avatar-purple)',
  brief: 'var(--avatar-blue)',
  change: 'var(--active)',
  review: 'var(--warn)',
  other: 'var(--text-faint)',
}

/** 卡底的 token 账：按调研 / 汇总 / 修改 / 审查分段；检查、交付报告是软件做的，记 0 */
function TokenLedger({ flow, usage }: { flow: ChannelFlow; usage: FlowUsage }) {
  useI18n()
  const total = usageTotalTokens(usage)
  if (!total || !usage.records) return null
  const by = new Map<string, number>()
  for (const s of flow.steps) {
    const key = s.kind === 'review' ? 'review' : (s.role ?? 'other')
    by.set(key, (by.get(key) ?? 0) + usageTotalTokens(s.usage))
  }
  const parts = ['research', 'brief', 'change', 'review', 'other'].filter(k => by.get(k))
  return (
    <div
      className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-1.5 text-label text-fg-faint"
      data-flow-ledger
    >
      <span className="text-meta">
        {tr('channels.canvas.ledger')}
        <b className="font-semibold text-fg tabular-nums">
          {usage.unrecorded > 0 ? '≥ ' : ''}
          {formatTokens(total)}
        </b>
      </span>
      <span className="flex h-2 max-w-[420px] min-w-[160px] flex-1 overflow-hidden rounded bg-subtle">
        {parts.map(k => (
          <i
            key={k}
            className="block h-full"
            style={{ width: `${(by.get(k)! / total) * 100}%`, background: LEDGER_TONE[k] }}
          />
        ))}
      </span>
      {parts.map(k => (
        <span key={k} className="inline-flex items-center gap-1 tabular-nums">
          <i className="inline-block size-2 rounded-sm" style={{ background: LEDGER_TONE[k] }} />
          {k === 'other' && !flow.template
            ? tr('channels.canvas.exec')
            : tr(`channels.canvas.ledger.role.${k}` as 'channels.canvas.ledger.role.other')}{' '}
          {formatTokens(by.get(k)!)}
        </span>
      ))}
      {flow.template && (
        <span className="inline-flex items-center gap-1 text-success">{tr('channels.canvas.ledger.free')}</span>
      )}
    </div>
  )
}

/** 草稿上换模板：按拟计划的成员填的空重新展开步骤（不再调用模型） */
function TemplatePicker({
  flow,
  planner,
  onPick,
  disabled,
}: {
  flow: ChannelFlow
  planner: string
  onPick: (t: FlowTemplate) => void
  disabled: boolean
}) {
  useI18n()
  if (!flow.template || !flow.fill) return null
  return (
    <div
      role="radiogroup"
      aria-label={tr('channels.canvas.tpl.label')}
      className="flex flex-wrap items-center gap-1.5 px-1"
    >
      {FLOW_TEMPLATES.map(t => {
        const on = flow.template === t
        let ok = true
        try {
          expandTemplate(t, flow.fill!)
        } catch {
          ok = false
        }
        return (
          <button
            key={t}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={disabled || !ok}
            onClick={() => !on && onPick(t)}
            className={cn(
              'flex min-w-36 flex-col items-start rounded-lg border px-2.5 py-1.5 text-left',
              on ? 'border-accent bg-accent-soft' : 'border-line-subtle bg-subtle enabled:hover:border-line-strong',
              'disabled:opacity-50',
            )}
          >
            <span className={cn('text-list font-semibold', on ? 'text-accent-fg' : 'text-fg-secondary')}>
              {tr(`channels.canvas.tpl.${t}`)}
            </span>
            <span className="text-label text-fg-faint">{tr(`channels.canvas.tpl.${t}Hint`)}</span>
          </button>
        )
      })}
      <span className="ml-1 text-label text-fg-faint">
        {tr('channels.canvas.tpl.by', { name: planner, tpl: tr(`channels.canvas.tpl.${flow.template}`) })}
      </span>
    </div>
  )
}

/** 花费上限输入框里的数：正数才算，其余 = 不限 */
/** 草稿画在画布上：还没开始，没有卡、没有结果 */
const toDraftStep = (s: FlowStepInput): FlowStep => ({
  ...s,
  target: s.target ?? null,
  taskId: null,
  status: 'pending',
  rejects: 0,
})
const NO_TASKS: ReadonlyMap<string, ChannelTask> = new Map()

/** 汇报的一行：第几步、谁、做什么，和它跟别的步骤的关系（同时开始 / 第几步之后 / 审第几步）、谁审 */
interface ReportRow {
  no: number
  memberId: string
  title: string
  full: string
  rel: { kind: 'first' | 'par' | 'after' | 'review'; text: string }
  /** 审它的成员（可以几个）；null 是不审，undefined 是这一行不写 */
  reviewers: string[] | null | undefined
  role: FlowStep['role']
  /** 审查是可选的（软件按改动大小决定叫不叫） */
  optional: boolean
}

/**
 * 计划草稿的汇报（只按步骤算，不调用模型）：一句总述（几步、哪几步同时开始），每步一行。
 * 审核步骤自己也是一行（「审第 N 步」）；被审的那步右边写谁审，没人审写「不审核」
 */
export function draftReport(steps: readonly FlowStepInput[]): { lead: string; rows: ReportRow[] } {
  const sep = tr('channels.composer.nameSep')
  const no = (id: string) => steps.findIndex(s => s.id === id) + 1
  const starters = steps.filter(s => s.kind !== 'review' && !s.deps.length).map(s => no(s.id))
  const rows = steps.flatMap((s, i): ReportRow[] => {
    // 软件按改动大小决定的可选审查：写在被审那一步的「谁审」里，不单独一行
    if (s.optional) return []
    const target = s.kind === 'review' && s.target ? no(s.target) : 0
    const deps = s.deps.map(no).filter(n => n > 0 && n !== target)
    const rel: ReportRow['rel'] = target
      ? { kind: 'review', text: tr('channels.report.rel.review', { n: target }) }
      : deps.length
        ? { kind: 'after', text: tr('channels.report.rel.after', { steps: deps.join(sep) }) }
        : starters.length > 1
          ? { kind: 'par', text: tr('channels.report.rel.par') }
          : { kind: 'first', text: tr('channels.report.rel.first') }
    const reviews = steps.filter(r => r.kind === 'review' && r.target === s.id)
    return [
      {
        no: i + 1,
        memberId: s.memberId,
        title: s.title ? shortTitle(s.title) : tr('channels.canvas.noTitle'),
        full: s.title,
        rel,
        role: s.role ?? null,
        // 审核步骤自己不写谁审它；改动说明、调研不审
        reviewers:
          target || s.role === 'research' || s.role === 'brief'
            ? undefined
            : reviews.length
              ? reviews.map(r => r.memberId)
              : null,
        optional: reviews.some(r => r.optional),
      },
    ]
  })
  return {
    lead:
      starters.length > 1
        ? tr('channels.report.leadPar', { n: steps.length, steps: starters.join(sep) })
        : tr('channels.report.lead', { n: steps.length }),
    rows,
  }
}

const REL_TONE: Record<ReportRow['rel']['kind'], string> = {
  first: 'bg-subtle text-fg-muted',
  par: 'bg-accent-soft text-accent-fg',
  after: 'bg-subtle text-fg-muted',
  review: 'bg-warn/12 text-warn-fg',
}

/** 汇报：总述 + 拟计划的成员那句收尾的话 + 每步一行；开始运行在右上 */
/** 汇报的头：一句总述 + 拟计划的成员那句收尾的话；开始运行在右边（放在画布上面，一眼就能找到） */
function DraftReportHead({
  steps,
  note,
  action,
}: {
  steps: readonly FlowStepInput[]
  note?: string
  action: ReactNode
}) {
  useI18n()
  const { lead, rows } = draftReport(steps)
  return (
    <div className="flex items-start gap-3 px-1 pb-1" data-flow-report>
      <div className="min-w-0 flex-1">
        <p className="text-prose font-medium text-fg">{lead}</p>
        {note && <p className="mt-0.5 line-clamp-2 text-meta text-fg-faint">{note}</p>}
        {rows.some(r => r.role) && <p className="mt-0.5 text-meta text-fg-faint">{tr('channels.report.tail')}</p>}
      </div>
      {action}
    </div>
  )
}

/** 每个 Agent 的分工：每步一行（放在画布下面） */
function DraftReport({ steps, membersById }: { steps: readonly FlowStepInput[]; membersById: Members }) {
  useI18n()
  const { rows } = draftReport(steps)
  return (
    <div className="flex flex-col gap-2" data-flow-rows>
      <ol className="flex flex-col overflow-hidden rounded-lg border border-line-subtle">
        {rows.map(r => {
          const who = membersById.get(r.memberId)
          const reviewer = r.reviewers
            ?.map(id => membersById.get(id)?.name ?? '?')
            .join(tr('channels.composer.nameSep'))
          return (
            <li
              key={r.no}
              title={r.full || undefined}
              className="grid grid-cols-[20px_minmax(0,150px)_minmax(0,1fr)_auto] items-center gap-2.5 px-3 py-2 text-list [&+&]:border-t [&+&]:border-line-subtle"
            >
              <StepNumber n={r.no} />
              <span className="flex min-w-0 items-center gap-1.5 font-medium text-fg">
                <MemberAvatar member={who} size={18} />
                <span className="truncate">{who?.name ?? '?'}</span>
              </span>
              <span className="flex min-w-0 items-center gap-1.5">
                {r.role && (
                  <span
                    className={cn(
                      'shrink-0 rounded-full px-1.5 text-label font-medium',
                      r.role === 'research'
                        ? 'bg-[color-mix(in_srgb,var(--avatar-purple)_12%,transparent)] text-[var(--avatar-purple)]'
                        : r.role === 'brief'
                          ? 'bg-[color-mix(in_srgb,var(--avatar-blue)_12%,transparent)] text-[var(--avatar-blue)]'
                          : 'bg-subtle text-fg-muted',
                    )}
                  >
                    {tr(`channels.canvas.role.${r.role}`)}
                  </span>
                )}
                <span className="min-w-0 truncate text-fg-body">{r.title}</span>
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <span className={cn('rounded-full px-2 text-label whitespace-nowrap', REL_TONE[r.rel.kind])}>
                  {r.rel.text}
                </span>
                {r.reviewers !== undefined &&
                  (r.reviewers ? (
                    <span className="rounded-full bg-warn/12 px-2 text-label whitespace-nowrap text-warn-fg">
                      {tr('channels.report.rev.by', { name: reviewer ?? '?' })}
                      {r.optional && ` · ${tr('channels.canvas.role.optional')}`}
                    </span>
                  ) : (
                    <span className="rounded-full border border-dashed border-line-strong px-2 text-label whitespace-nowrap text-fg-faint">
                      {tr('channels.report.rev.none')}
                    </span>
                  ))}
              </span>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
/** 草稿节点上写什么：草稿里每步都没开始，写「未开始」没信息量，改写什么时候开始（审哪一步 / 等哪几步 / 一开工就开始） */
const draftStatus =
  (steps: readonly FlowStepInput[]) =>
  (s: FlowStep): { text: string; running: boolean } => {
    const no = (id: string) => steps.findIndex(x => x.id === id) + 1
    const deps = s.deps.map(no).filter(n => n > 0)
    const text = !s.title
      ? tr('channels.canvas.noTitle')
      : s.kind === 'review' && s.target && no(s.target) > 0
        ? tr('channels.canvas.draftReview', { step: no(s.target) })
        : deps.length
          ? tr('channels.canvas.draftAfter', { steps: deps.join(tr('channels.composer.nameSep')) })
          : tr('channels.canvas.draftFirst')
    return { text, running: false }
  }
const costNum = (v: string): number | null => (Number(v) > 0 && Number.isFinite(Number(v)) ? Number(v) : null)

const newStepId = (steps: readonly FlowStepInput[]): string => {
  let id: string
  do id = 's' + crypto.randomUUID().slice(0, 4)
  while (steps.some(s => s.id === id))
  return id
}

function LimitInput({
  label,
  value,
  disabled,
  decimal,
  onChange,
}: {
  label: string
  value: string
  disabled: boolean
  decimal?: boolean
  onChange: (v: string) => void
}) {
  return (
    <input
      inputMode={decimal ? 'decimal' : 'numeric'}
      aria-label={label}
      placeholder={tr('channels.flow.limitsNone')}
      value={value}
      disabled={disabled}
      // 小数只留第一个点：「1.2.3」不会悄悄变成不限
      onChange={e =>
        onChange(
          decimal
            ? e.target.value.replace(/[^\d.]/g, '').replace(/^(\d*\.\d*).*$/, '$1')
            : e.target.value.replace(/\D/g, ''),
        )
      }
      className={cn(
        'h-6 rounded-md border border-line bg-surface px-1.5 text-center text-meta text-fg outline-none focus:border-accent',
        decimal ? 'w-16' : 'w-14',
      )}
    />
  )
}

/** 草稿的设置（齿轮）：护栏、独立副本、定时、丢弃 */
function DraftSettings({ children }: { children: ReactNode }) {
  useI18n()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  return (
    <>
      <IconButton
        ref={anchor}
        icon={Settings2}
        iconSize={15}
        label={tr('channels.flow.draftSettings')}
        size={28}
        active={open}
        onClick={() => setOpen(o => !o)}
      />
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        align="end"
        role="dialog"
        aria-label={tr('channels.flow.draftSettings')}
        className="w-[22rem] p-3"
      >
        {children}
      </Popover>
    </>
  )
}

/** 草稿上的「每天定时运行…」（§10.3）：三项护栏都必须填；存成频道的定时，和这份草稿无关 */
function ScheduleButton({
  channelId,
  title,
  steps,
  isolate,
}: {
  channelId: string
  title: string
  steps: readonly FlowStepInput[]
  isolate: boolean
}) {
  useI18n()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [hour, setHour] = useState('9')
  const [rounds, setRounds] = useState('')
  const [minutes, setMinutes] = useState('')
  const [cost, setCost] = useState('')
  const anchor = useRef<HTMLSpanElement>(null)
  const hours: SelectOption<string>[] = Array.from({ length: 24 }, (_, h) => ({
    value: String(h),
    label: tr('channels.flow.schedule.hourOpt', { h }),
  }))
  const existing = useChannels(s => s.channels.find(c => c.id === channelId)?.schedules)
  const r = Number(rounds)
  const m = Number(minutes)
  const c = costNum(cost)
  const ready = r > 0 && m > 0 && c !== null && steps.length > 0
  const toggle = () => {
    if (!open) {
      setRounds(String(Math.max(12, steps.length * 4)))
      setMinutes('120')
      setCost('')
    }
    setOpen(!open)
  }
  const save = () => {
    if (!ready || busy) return
    setBusy(true)
    channelActions
      .updateChannel(channelId, {
        schedules: [
          ...(existing ?? []).map(scheduleToInput),
          {
            title: title.trim() || steps[0].title,
            hour: Number(hour),
            steps: steps.map(toInput),
            limits: { rounds: r, minutes: m, costUsd: c },
            enabled: true,
            isolate,
          },
        ],
      })
      .then(() => {
        toast(tr('channels.flow.schedule.saved', { h: hour }))
        setOpen(false)
      })
      .catch((e: unknown) =>
        toast(tr('channels.flow.schedule.failed', { error: translateMessage((e as Error)?.message ?? String(e)) })),
      )
      .finally(() => setBusy(false))
  }
  const field = (label: string, value: string, set: (v: string) => void, decimal?: boolean) => (
    <label className="flex items-center justify-between gap-2 text-meta text-fg-muted">
      {label}
      <LimitInput label={label} value={value} disabled={false} decimal={decimal} onChange={set} />
    </label>
  )
  return (
    <>
      <span ref={anchor} className="inline-flex shrink-0">
        <Button className="h-7 px-2.5 text-meta" disabled={steps.length === 0} onClick={toggle}>
          {tr('channels.flow.schedule.add')}
        </Button>
      </span>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        align="end"
        role="dialog"
        className="w-64 p-3"
      >
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 text-meta text-fg-muted">
            {tr('channels.flow.schedule.hour')}
            <div className="w-24">
              <Select label={tr('channels.flow.schedule.hour')} value={hour} options={hours} onChange={setHour} />
            </div>
          </div>
          {field(tr('channels.flow.schedule.rounds'), rounds, setRounds)}
          {field(tr('channels.flow.schedule.minutes'), minutes, setMinutes)}
          {field(tr('channels.flow.schedule.cost'), cost, setCost, true)}
          <Button variant="primary" className="self-end" disabled={!ready || busy} onClick={save}>
            {tr('channels.flow.schedule.save')}
          </Button>
        </div>
      </Popover>
    </>
  )
}

/** 设了花费上限时的提醒：哪些成员的费用算不进上限（引擎能力看 caps.costUsd，平台额度对账晚几分钟） */
function CostWarning({ steps, membersById }: { steps: readonly FlowStepInput[]; membersById: Members }) {
  useI18n()
  const engines = useEngineState(s => s.engines)
  const agents = [...new Set(steps.map(s => membersById.get(s.memberId)))].flatMap(m =>
    m?.kind === 'agent' ? [m] : [],
  )
  if (agents.length === 0) return null
  const canCost = (engine: string) => engines.find(e => e.id === engine)?.caps?.costUsd ?? true
  const noCost = agents.filter(m => !canCost(m.engine))
  const platform = agents.filter(m => canCost(m.engine) && m.config?.settings.platform)
  const names = (list: typeof agents) => list.map(m => m.name).join(', ')
  const text =
    noCost.length === agents.length
      ? tr('channels.flow.costWarn.none')
      : [
          noCost.length ? tr('channels.flow.costWarn.codex', { names: names(noCost) }) : '',
          platform.length ? tr('channels.flow.costWarn.platform', { names: names(platform) }) : '',
        ]
          .filter(Boolean)
          .join(' · ')
  return text ? <p className="mt-1 text-meta text-warn">{text}</p> : null
}

/** 草稿：一行一步，改完自动保存；开始运行前先存一次 */
function DraftEditor({
  message,
  flow,
  agents,
  membersById,
  readOnly,
  note,
}: {
  message: ChannelTextMessage
  flow: ChannelFlow
  agents: readonly ChannelMember[]
  membersById: Members
  readOnly: boolean
  /** 拟计划的成员交回计划后那句收尾的话（时间线并进来的） */
  note?: string
}) {
  useI18n()
  const { run, busy } = useFlowRun(message.channelId)
  const [title, setTitle] = useState(flow.title)
  const [steps, setSteps] = useState<FlowStepInput[]>(() => flow.steps.map(toInput))
  // 旧流程没有护栏 = 不限；草稿里预填默认值（和主进程开始运行时补的一致）
  const [rounds, setRounds] = useState(() =>
    String(flow.limits ? (flow.limits.rounds ?? '') : Math.max(12, flow.steps.length * 4)),
  )
  const [minutes, setMinutes] = useState(() => String(flow.limits ? (flow.limits.minutes ?? '') : 120))
  const [cost, setCost] = useState(() => String(flow.limits?.costUsd ?? ''))
  const [isolate, setIsolate] = useState(flow.isolate !== false)
  const local = useChannels(s => s.channels.find(c => c.id === message.channelId)?.scope === 'local')
  const dirty = useRef(false)
  const edit = (change: (list: FlowStepInput[]) => FlowStepInput[]) => {
    dirty.current = true
    setSteps(change)
  }
  const patchStep = (id: string, patch: Partial<FlowStepInput>) =>
    edit(list => list.map(s => (s.id === id ? { ...s, ...patch } : s)))
  // 标题清空时先不存标题（主进程会拒绝整次更新），步骤照存
  const action = (): Extract<FlowAction, { type: 'update' }> => ({
    type: 'update',
    messageId: message.id,
    ...(title.trim() ? { title } : {}),
    steps,
    limits: {
      rounds: rounds.trim() ? Number(rounds) : null,
      minutes: minutes.trim() ? Number(minutes) : null,
      costUsd: costNum(cost),
    },
    isolate,
  })

  const editLimit = (set: (v: string) => void, v: string) => {
    dirty.current = true
    set(v)
  }

  const pending = useRef(false)
  const save = useRef(() => {})
  save.current = () => {
    if (!pending.current) return
    pending.current = false
    void channelActions.flow(message.channelId, action()).catch(() => {})
  }
  useEffect(() => {
    if (!dirty.current) return
    pending.current = true
    const t = window.setTimeout(() => save.current(), AUTOSAVE_MS)
    return () => window.clearTimeout(t)
  }, [title, steps, rounds, minutes, cost, isolate, message.channelId])
  // 切走频道时还没存的改动也存上
  useEffect(() => () => save.current(), [])

  // 开始运行：按计划里的分工存一次再开始（标题空的步骤去掉；成员已不在频道里的步骤改派给频道里的 AI）
  const start = async () => {
    pending.current = false
    const ids = agents.flatMap(m => (m.kind === 'agent' ? [m.id] : []))
    const final = finalSteps(assignSteps(steps, ids), p => ({
      ...p.step.settings,
      // 改派给了别的人：模型不沿用（可能是另一个引擎的）
      ...(p.moved ? { model: undefined } : {}),
    }))
    if (!(await run({ ...action(), steps: final }))) return
    await run({ type: 'start', messageId: message.id })
  }
  const agentOptions: SelectOption<string>[] = agents.map(a => ({ value: a.id, label: a.name }))
  const kinds: { value: FlowStepKind; label: string }[] = [
    { value: 'work', label: tr('channels.flow.kind.work') },
    { value: 'review', label: tr('channels.flow.kind.review') },
    { value: 'summary', label: tr('channels.flow.kind.summary') },
  ]
  const toggleDep = (s: FlowStepInput, dep: string) =>
    patchStep(s.id, { deps: s.deps.includes(dep) ? s.deps.filter(d => d !== dep) : [...s.deps, dep] })
  const setKind = (s: FlowStepInput, kind: FlowStepKind) => {
    const target = kind === 'review' ? (s.target ?? s.deps[0] ?? steps.find(x => x.id !== s.id)?.id) : undefined
    patchStep(s.id, {
      kind,
      target,
      deps: target && !s.deps.includes(target) ? [...s.deps, target] : s.deps,
    })
  }
  // 依赖它的改接它的上游，审它的一起删（有下游时画布上先二次确认）
  const remove = (id: string) => edit(list => removeFlowStep(list, id))
  // 列表里的删除按钮也走同一个二次确认
  const removing = useRemoveStep(steps.map(toDraftStep), remove)
  const add = () =>
    edit(list => [
      ...list,
      {
        id: newStepId(list),
        title: '',
        memberId: agents[0]?.id ?? '',
        deps: list.length ? [list[list.length - 1].id] : [],
        kind: 'work',
      },
    ])

  const left = (flow.brief?.open ?? []).filter(o => o.required).length
  const startButton = !readOnly && (
    <Button
      variant="primary"
      icon={Play}
      className="h-7 shrink-0 px-2.5"
      disabled={busy || steps.length === 0 || left > 0}
      onClick={() => void start()}
    >
      {left > 0 ? tr('channels.flow.startLeft', { n: left }) : tr('channels.flow.start')}
    </Button>
  )
  // 护栏、独立副本、定时、丢弃：不常改，收进开始运行旁边的设置
  const settings = (
    <>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-meta text-fg-muted">
        {tr('channels.flow.limitsRow')}
        <LimitInput
          label={tr('channels.flow.limitsRoundsLabel')}
          value={rounds}
          disabled={readOnly}
          onChange={v => editLimit(setRounds, v)}
        />
        {tr('channels.flow.limitsRounds')} · {tr('channels.flow.limitsMid')}
        <LimitInput
          label={tr('channels.flow.limitsMinutesLabel')}
          value={minutes}
          disabled={readOnly}
          onChange={v => editLimit(setMinutes, v)}
        />
        {tr('channels.flow.limitsMinutes')} {tr('channels.flow.limitsCost')}
        <LimitInput
          label={tr('channels.flow.limitsCostLabel')}
          value={cost}
          disabled={readOnly}
          decimal
          onChange={v => editLimit(setCost, v)}
        />
      </div>
      {costNum(cost) !== null && <CostWarning steps={steps} membersById={membersById} />}
      <label className="mt-2 flex items-center gap-1.5 text-meta text-fg-muted">
        <input
          type="checkbox"
          checked={isolate}
          disabled={readOnly}
          onChange={e => {
            dirty.current = true
            setIsolate(e.target.checked)
          }}
        />
        {tr('channels.flow.isolate')}
      </label>
      {!readOnly && (
        <div className="mt-3 flex items-center justify-end gap-2">
          {local && <ScheduleButton channelId={message.channelId} title={title} steps={steps} isolate={isolate} />}
          <Button
            className="h-7 px-2.5 text-meta"
            disabled={busy}
            onClick={() => void run({ type: 'discard', messageId: message.id })}
          >
            {tr('channels.flow.discard')}
          </Button>
        </div>
      )}
    </>
  )
  return (
    <>
      {/* 像员工汇报：一句话说怎么拆、谁做什么；只把替你拍板的事单独拿出来，你说过的要点收起来 */}
      {flow.planner ? (
        <>
          <DraftReportHead
            steps={steps}
            note={note}
            action={
              <div className="flex shrink-0 items-center gap-1.5">
                <DraftSettings>{settings}</DraftSettings>
                {startButton}
              </div>
            }
          />
        </>
      ) : (
        <>
          <p className="mb-1 flex items-center gap-1.5 text-meta text-fg-muted">
            <Workflow size={13} strokeWidth={1.75} className="shrink-0" />
            <span className="min-w-0">{tr('channels.flow.draftHint')}</span>
            {!readOnly && <FeatureTip id="flow" />}
          </p>
          <input
            aria-label={tr('channels.flow.titleLabel')}
            value={title}
            disabled={readOnly}
            onChange={e => {
              dirty.current = true
              setTitle(e.target.value)
            }}
            className="h-8 w-full rounded-md border border-transparent bg-transparent px-1 text-ui font-semibold text-fg outline-none hover:border-line focus:border-accent"
          />
        </>
      )}
      {/* 草稿也画成画布：点卡片上的成员换人、审核槽可以留空、悬停删一步；标题、依赖、护栏在下面的列表里改 */}
      {steps.length > 0 && (
        <div className="mt-2">
          <FlowCanvas
            flow={{ ...flow, steps: steps.map(toDraftStep) }}
            members={membersById}
            taskOf={NO_TASKS}
            now={0}
            stepStatus={draftStatus(steps)}
            edit={
              readOnly
                ? undefined
                : {
                    agents,
                    onMember: (id, memberId) => patchStep(id, { memberId }),
                    onReviewer: (id, reviewId, memberId) =>
                      edit(list =>
                        memberId === null
                          ? reviewId
                            ? removeFlowStep(list, reviewId)
                            : clearFlowReviewer(list, id)
                          : reviewId
                            ? list.map(s => (s.id === reviewId ? { ...s, memberId } : s))
                            : addFlowReviewer(list, id, memberId, target => ({
                                id: newStepId(list),
                                title: tr('channels.canvas.reviewTitle', {
                                  title: list.find(s => s.id === target)?.title ?? '',
                                }),
                                memberId,
                                deps: [target],
                                kind: 'review',
                                target,
                              })),
                      ),
                    removable: () => steps.length > 1,
                    onRemove: remove,
                  }
            }
          />
        </div>
      )}
      {/* 画布下面：每个 Agent 的分工、换模板、替你定的事 */}
      {flow.planner && (
        <div className="mt-2 flex flex-col gap-2">
          <DraftReport steps={steps} membersById={membersById} />
          {!readOnly && (
            <TemplatePicker
              flow={flow}
              planner={membersById.get(flow.planner.memberId)?.name ?? '?'}
              disabled={busy}
              onPick={t => {
                // 换模板：按填的空重新展开步骤，存一次（不调用模型）
                const next = expandTemplate(t, flow.fill!)
                dirty.current = true
                setSteps(next)
                void run({ ...action(), steps: next, template: t })
              }}
            />
          )}
          {flow.brief && (
            <BriefSection message={message} brief={flow.brief} membersById={membersById} editable={!readOnly} />
          )}
        </div>
      )}
      {/* 拟计划的草稿在画布上换人、审核、删步骤；自己写的流程还要改标题和依赖，留着列表 */}
      {!flow.planner && (
        <details open={steps.length === 0} className="mt-2 text-meta text-fg-muted">
          <summary className="cursor-pointer select-none">
            {tr('channels.canvas.editList', { n: steps.length })}
          </summary>
          <ol className="mt-2 flex flex-col gap-2">
            {steps.map((s, i) => (
              <li
                key={s.id}
                className="rounded-md border border-line-subtle bg-subtle/40 p-2"
                data-flow-draft-step={s.id}
              >
                <div className="flex items-center gap-2">
                  <StepNumber n={i + 1} />
                  <input
                    aria-label={tr('channels.flow.stepTitle')}
                    placeholder={tr('channels.flow.stepTitle')}
                    value={s.title}
                    disabled={readOnly}
                    onChange={e => patchStep(s.id, { title: e.target.value })}
                    className="h-8 min-w-0 flex-1 rounded-md border border-line bg-surface px-2 text-ui text-fg outline-none focus:border-accent"
                  />
                  <div className="w-32 shrink-0">
                    <Select
                      label={tr('channels.flow.member')}
                      value={s.memberId}
                      placeholder={tr('channels.flow.pickMember')}
                      options={agentOptions}
                      disabled={readOnly}
                      onChange={v => patchStep(s.id, { memberId: v })}
                    />
                  </div>
                  <StepSettings
                    member={membersById.get(s.memberId)}
                    value={s.settings ?? {}}
                    onChange={settings => patchStep(s.id, { settings })}
                    gate={!!s.gate}
                    onGate={gate => patchStep(s.id, { gate })}
                  />
                  <IconButton
                    icon={X}
                    iconSize={14}
                    label={tr('channels.flow.removeStep')}
                    size={26}
                    onClick={() => removing.ask(s.id)}
                    disabled={readOnly}
                  />
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 pl-7">
                  <Segmented
                    label={tr('channels.flow.kind')}
                    options={kinds}
                    value={s.kind}
                    disabled={readOnly}
                    onChange={k => setKind(s, k)}
                  />
                  {s.kind === 'review' && (
                    <div className="w-36">
                      <Select
                        label={tr('channels.flow.target')}
                        value={s.target ?? ''}
                        placeholder={tr('channels.flow.target')}
                        options={steps.flatMap((x, j) =>
                          x.id === s.id
                            ? []
                            : [{ value: x.id, label: `${tr('channels.receipt.step', { n: j + 1 })} · ${x.title}` }],
                        )}
                        disabled={readOnly}
                        onChange={v =>
                          patchStep(s.id, { target: v, deps: s.deps.includes(v) ? s.deps : [...s.deps, v] })
                        }
                      />
                    </div>
                  )}
                  {steps.length > 1 && (
                    <span
                      className="flex flex-wrap items-center gap-1"
                      role="group"
                      aria-label={tr('channels.flow.deps')}
                    >
                      <span className="text-meta text-fg-faint">{tr('channels.flow.deps')}</span>
                      {steps.map((x, j) =>
                        x.id === s.id ? null : (
                          <button
                            key={x.id}
                            type="button"
                            aria-pressed={s.deps.includes(x.id)}
                            title={x.title}
                            disabled={readOnly}
                            onClick={() => toggleDep(s, x.id)}
                            className={cn(
                              'grid size-6 place-items-center rounded-md text-meta [--step-size:18px]',
                              s.deps.includes(x.id)
                                ? 'bg-accent-soft text-accent-fg'
                                : 'bg-subtle text-fg-muted hover:bg-hover',
                            )}
                          >
                            <StepNumber n={j + 1} status={s.deps.includes(x.id) ? 'running' : 'pending'} />
                          </button>
                        ),
                      )}
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </details>
      )}
      {!flow.planner && (
        <div className="mt-2 flex items-center gap-2">
          {!readOnly && (
            <Button icon={Plus} className="h-7 px-2.5" onClick={add} disabled={agents.length === 0}>
              {tr('channels.flow.addStep')}
            </Button>
          )}
          <span className="flex-1" />
          <DraftSettings>{settings}</DraftSettings>
          {startButton}
        </div>
      )}
      {removing.dialog}
    </>
  )
}

/** 卡头的铅笔：改流程标题 */
function RenameButton({ message, title }: { message: ChannelTextMessage; title: string }) {
  useI18n()
  const { run, busy } = useFlowRun(message.channelId)
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState(title)
  const anchor = useRef<HTMLButtonElement>(null)
  const save = () => {
    const v = value.trim()
    setOpen(false)
    if (v && v !== title) void run({ type: 'update', messageId: message.id, title: v })
  }
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-label={tr('channels.report.rename')}
        title={tr('channels.report.rename')}
        onClick={() => {
          setValue(title)
          setOpen(o => !o)
        }}
        className="grid size-5 shrink-0 place-items-center rounded text-fg-faint hover:bg-hover hover:text-fg"
      >
        <Pencil size={12} strokeWidth={1.75} />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={anchor} role="dialog" className="w-72 p-2">
        <input
          autoFocus
          aria-label={tr('channels.flow.titleLabel')}
          value={value}
          onChange={e => setValue(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) save()
          }}
          onBlur={save}
          disabled={busy}
          className="h-8 w-full rounded-md border border-line bg-surface px-2 text-ui text-fg outline-none focus:border-accent"
        />
      </Popover>
    </>
  )
}

/** 提案的要点：替你拍板的单独拿出来（行 / 改），你说过的收起来；开工前还要定的（草稿时能直接回答，或交给 AI 定） */
function BriefSection({
  message,
  brief,
  membersById,
  editable,
  expanded = false,
}: {
  message: ChannelTextMessage
  brief: FlowBrief
  membersById: Members
  editable: boolean
  expanded?: boolean
}) {
  useI18n()
  const { run, busy } = useFlowRun(message.channelId)
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const save = (next: FlowBrief) => {
    setAnswers({})
    void run({ type: 'update', messageId: message.id, brief: next })
  }
  // 回答的结论没写谁定的：主进程记成你
  const answer = (q: string) => {
    const v = (answers[q] ?? '').trim()
    if (v) save({ ...brief, facts: [...brief.facts, { k: q, v, by: '' }], open: brief.open.filter(o => o.q !== q) })
  }
  const picked = brief.facts.filter(f => f.suggested)
  const mine = brief.facts.length - picked.length
  const planner = membersById.get(picked[0]?.by ?? '')?.name ?? '?'
  // 「行」过的建议：一件一件记在本机（存当时的结论，结论变了要重新看；只管提示收起来，不改计划）
  const seenKey = (k: string) => `flow-brief-seen:${message.id}:${k}`
  const [seenV, setSeenV] = useState<Record<string, string | null>>(() =>
    Object.fromEntries(picked.map(f => [f.k, localStorage.getItem(seenKey(f.k))])),
  )
  const isSeen = (f: { k: string; v: string }) => seenV[f.k] === f.v
  const seen = picked.every(isSeen)
  const [changing, setChanging] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const facts = (
    <dl className="mt-1.5 grid grid-cols-[fit-content(38%)_minmax(0,1fr)] gap-x-3 gap-y-1 pl-5 text-meta [overflow-wrap:anywhere]">
      {brief.facts.map((f, i) => (
        <Fragment key={`${i}:${f.k}`}>
          <dt className="text-fg-muted">{f.k}</dt>
          <dd className="text-fg-secondary">{f.v}</dd>
        </Fragment>
      ))}
    </dl>
  )
  const ok = (f: { k: string; v: string }) => {
    localStorage.setItem(seenKey(f.k), f.v)
    setSeenV(m => ({ ...m, [f.k]: f.v }))
    if (changing === f.k) setChanging(null)
  }
  // 「改」：在频道里说一句，拟计划的成员按它改计划（和你直接在频道里补充一样，不用 @）
  const sendChange = (k: string) => {
    const text = note.trim()
    if (!text) return
    setChanging(null)
    setNote('')
    void channelActions.postText(message.channelId, `${k}${tr('channels.report.sep')}${text}`).catch(() => {})
  }
  return (
    <section aria-label={tr('channels.flow.brief')} className="flex flex-col gap-2" data-flow-brief>
      {picked.length > 0 &&
        (seen ? (
          <p className="flex items-center gap-1.5 px-1 text-meta text-success">
            <Check size={13} strokeWidth={2} className="shrink-0" />
            {tr('channels.report.pickedOk', { n: picked.length })}
          </p>
        ) : (
          <div
            className="flex flex-col gap-1.5 rounded-lg border border-warn/40 bg-warn/6 px-2.5 py-2"
            data-flow-picked
          >
            <span className="flex items-center gap-1.5 text-meta font-semibold text-warn-fg">
              <Sparkles size={12} strokeWidth={2} className="shrink-0" />
              {tr('channels.report.picked', { n: picked.length, name: planner })}
            </span>
            {picked.map(f => (
              <div key={f.k} className="flex flex-col gap-1">
                <div className="flex min-w-0 items-center gap-2 text-meta">
                  <span className="shrink-0 text-fg-muted">{f.k}</span>
                  <span className={`min-w-0 flex-1 break-words ${isSeen(f) ? 'text-fg-muted' : 'text-fg'}`}>{f.v}</span>
                  {isSeen(f) ? (
                    <Check size={13} strokeWidth={2} className="shrink-0 text-success" />
                  ) : (
                    editable && (
                      <>
                        <Button className="h-6 shrink-0 px-2" onClick={() => ok(f)}>
                          {tr('channels.report.ok')}
                        </Button>
                        <Button
                          variant="ghost"
                          className="h-6 shrink-0 px-2"
                          aria-label={tr('channels.report.changeLabel', { k: f.k })}
                          onClick={() => setChanging(c => (c === f.k ? null : f.k))}
                        >
                          {tr('channels.report.change')}
                        </Button>
                      </>
                    )
                  )}
                </div>
                {changing === f.k && (
                  <div className="flex items-center gap-1.5">
                    <input
                      autoFocus
                      aria-label={tr('channels.report.changeLabel', { k: f.k })}
                      placeholder={tr('channels.report.changeHint', { name: planner })}
                      value={note}
                      onChange={e => setNote(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) sendChange(f.k)
                        if (e.key === 'Escape') setChanging(null)
                      }}
                      className="h-7 min-w-0 flex-1 rounded-md border border-line bg-surface px-2 text-meta text-fg outline-none focus:border-accent"
                    />
                    <Button
                      variant="primary"
                      className="h-7 px-2.5"
                      disabled={!note.trim()}
                      onClick={() => sendChange(f.k)}
                    >
                      {tr('channels.report.changeSend', { name: planner })}
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        ))}
      {brief.facts.length > 0 &&
        (expanded ? (
          facts
        ) : (
          <details className="group/memo px-1 text-meta text-fg-muted">
            <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded px-1 select-none hover:bg-hover hover:text-fg [&::-webkit-details-marker]:hidden">
              <ChevronRight
                size={12}
                strokeWidth={1.75}
                className="shrink-0 transition-transform group-open/memo:rotate-90"
              />
              {tr('channels.report.memo', { n: brief.facts.length, mine })}
            </summary>
            {facts}
          </details>
        ))}
      {brief.open.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-meta text-fg-muted">{tr('channels.flow.brief.open')}</span>
          {brief.open.map(o => (
            <div key={o.q} className="flex flex-wrap items-center gap-1.5">
              <span className={cn('min-w-0 flex-1 text-meta', o.required ? 'text-warn' : 'text-fg-muted')}>
                {o.q}
                {!o.required && ` ${tr('channels.flow.brief.aiDecides')}`}
              </span>
              {editable && (
                <>
                  <input
                    aria-label={tr('channels.flow.brief.answerLabel', { q: o.q })}
                    value={answers[o.q] ?? ''}
                    onChange={e => setAnswers(a => ({ ...a, [o.q]: e.target.value }))}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) answer(o.q)
                    }}
                    className="h-7 w-40 rounded-md border border-line bg-surface px-2 text-meta text-fg outline-none focus:border-accent"
                  />
                  <Button
                    className="h-7 px-2"
                    disabled={busy || !(answers[o.q] ?? '').trim()}
                    onClick={() => answer(o.q)}
                  >
                    {tr('channels.flow.brief.answer')}
                  </Button>
                </>
              )}
            </div>
          ))}
          {editable && brief.open.some(o => o.required) && (
            <Button
              className="h-7 self-end px-2.5"
              disabled={busy}
              onClick={() => save({ ...brief, open: brief.open.map(o => ({ ...o, required: false })) })}
            >
              {tr('channels.flow.brief.letAi')}
            </Button>
          )}
        </div>
      )}
    </section>
  )
}

/** 一步用 user_ask 问你：问题和回答框，答了它接着做 */
function AnswerBox({
  question,
  asker,
  disabled,
  onAnswer,
}: {
  question: string
  asker?: string
  disabled: boolean
  onAnswer: (text: string) => void
}) {
  useI18n()
  const [text, setText] = useState('')
  const send = () => {
    if (text.trim()) onAnswer(text.trim())
  }
  return (
    <div className={cn('flex flex-col gap-1.5', asker && 'mr-1.5 mb-1.5 ml-8 rounded-md bg-subtle px-2.5 py-2')}>
      {asker && <span className="text-meta text-fg-muted">{tr('channels.flow.ask.label', { name: asker })}</span>}
      <p className="text-ui whitespace-pre-wrap text-fg">{question}</p>
      <div className="flex items-start gap-1.5">
        <textarea
          aria-label={tr('channels.flow.brief.answerLabel', { q: question })}
          placeholder={tr('channels.flow.ask.placeholder')}
          rows={2}
          value={text}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              send()
            }
          }}
          className="min-w-0 flex-1 resize-y rounded-md border border-line bg-surface px-2 py-1 text-ui text-fg outline-none focus:border-accent"
        />
        <Button variant="primary" className="h-7 px-2.5" disabled={disabled || !text.trim()} onClick={send}>
          {tr('channels.flow.brief.answer')}
        </Button>
      </div>
    </div>
  )
}

const limitText = (kind: 'Rounds' | 'Minutes' | 'Cost', n: number | null): string =>
  n == null ? tr('channels.flow.limitsNone') : tr(`channels.flow.limitsShown${kind}`, { n })

/** 一步现在的状态文字 */
function stepStatus(flow: ChannelFlow, step: FlowStep, membersById: Members): ReturnType<StepStatusText> {
  const target = step.target ? flow.steps.find(s => s.id === step.target) : undefined
  const rejected = step.kind === 'review' && target && target.rejects > 0
  const rejectText = () => tr('channels.flow.step.rejected', { count: target?.rejects ?? 0, max: flow.maxRejects })
  switch (step.status) {
    case 'pending': {
      const waiting = flowDependencies(flow.steps, step, id => membersById.get(id)?.name ?? '', true)
      if (rejected) return { text: rejectText(), running: false }
      return {
        text: waiting.length
          ? tr('channels.canvas.waitHint', { steps: waiting.map(s => s.number).join(tr('channels.composer.nameSep')) })
          : tr('channels.flow.step.notStarted'),
        waiting,
        running: false,
      }
    }
    case 'running':
      return { text: tr('channels.flow.step.running'), running: true }
    case 'asking': {
      if (step.question) return { text: tr('channels.flow.step.askingYou'), running: false }
      const to = [...(flow.asks ?? [])].reverse().find(a => a.from === step.memberId)?.to
      if (to === SELF) return { text: tr('channels.flow.step.answered'), running: true }
      const name = to ? membersById.get(to)?.name : undefined
      return {
        text: name ? tr('channels.flow.step.asking', { name }) : tr('channels.flow.step.askingAny'),
        running: true,
      }
    }
    case 'gated':
      return { text: tr('channels.flow.step.gated'), running: false }
    case 'delivered':
      if (step.kind === 'review')
        return {
          text: step.result?.verdict === 'reject' ? rejectText() : tr('channels.flow.step.pass'),
          running: false,
        }
      return { text: tr('channels.flow.step.delivered'), running: false }
    case 'failed':
      return { text: tr('channels.flow.step.failed'), running: false }
    case 'stopped':
      return { text: tr('channels.flow.step.stopped'), running: false }
  }
}

/** 主进程里「你」的成员 id（SELF_ID） */
const SELF = 'you'

/** 卡头上的小标签 */
function Pill({ tone, spin, children }: { tone: string; spin?: boolean; children: ReactNode }) {
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-px text-meta font-medium', tone)}>
      {spin && <Spinner size={10} />}
      {children}
    </span>
  )
}

const LINK = 'shrink-0 rounded px-1 text-meta text-fg-muted hover:bg-hover hover:text-fg disabled:opacity-50'

/** 与完整画布按同一套依赖分列。长流程只看当前阶段附近，平行任务不串成前后依赖。 */
function FlowStrip({ flow, members }: { flow: ChannelFlow; members: Members }) {
  const stages = canvasStages(canvasNodes(flow))
  if (!stages.length) return null
  const current = stages.findIndex(stage => stage.some(n => n.status !== 'delivered'))
  const start = Math.max(0, Math.min(stages.length - 3, current < 0 ? stages.length - 3 : current - 1))
  return (
    <span className="channel-stages flex border-t border-line-subtle bg-subtle/40 px-2 py-4">
      {stages.slice(start, start + 3).map((stage, i) => {
        const node =
          stage.find(n => n.status === 'gated' || n.status === 'failed' || n.status === 'asking') ??
          stage.find(n => n.status === 'running' || n.status === 'reviewing') ??
          stage[0]
        const reviewer = node.reviews.find(s => s.status === 'running' || s.status === 'gated' || s.status === 'asking')
        const name = members.get(reviewer?.memberId ?? node.step.memberId)?.name
        const title =
          stage.length > 1
            ? tr('channels.canvas.parallel', { n: stage.length })
            : node.step.title || tr('channels.flow.stepTitle')
        const status =
          node.status === 'reviewing'
            ? tr('channels.canvas.reviewing')
            : stepStatus(flow, reviewer ?? flow.steps.find(s => s.id === node.step.id)!, members).text
        const previous = stages[start + i - 1]
        const link =
          i > 0 && stage.length === 1 && previous.length === 1 && node.step.deps.includes(previous[0].step.id)
        return (
          <span
            key={node.step.id}
            className="channel-stage relative flex min-w-0 flex-1 flex-col items-center gap-1 px-2"
            data-status={node.status}
            data-link={link || undefined}
            title={stage.map(n => n.step.title).join(' · ') + ' · ' + status}
          >
            <span className="flex max-w-full items-center gap-1.5 text-ui font-medium">
              <StatusIcon status={node.status} />
              <span className="truncate">{title}</span>
            </span>
            <span className="max-w-full truncate text-meta text-fg-muted">
              {stage.length > 1
                ? tr('channels.task.progress', {
                    done: stage.filter(n => n.status === 'delivered').length,
                    total: stage.length,
                  })
                : (name ?? status)}
            </span>
          </span>
        )
      })}
    </span>
  )
}

/** 流程标题就是你刚发的那句（还没由拟计划的成员起短标题）：卡头不抄这句，写谁在拟 */
const titleIsRequest = (flow: ChannelFlow): boolean =>
  !!flow.planner && flow.planner.request.replace(/\s+/g, ' ').includes(flow.title)

interface ChannelFlowCardProps {
  message: ChannelTextMessage
  membersById: Members
  channelMembers: readonly ChannelMember[]
  /** 归档的频道只读 */
  readOnly?: boolean
  highlight?: boolean
  /** 放在拟计划的成员那条消息里（头像、名字在外面），不再自己占一行 */
  attached?: boolean
  /** 拟计划的成员交回计划后那句收尾的话（时间线并进来的，草稿上写在总述下面） */
  note?: string
  /** 你回答了问题时时间线拆成两行：questions 只显示问过的问题（只读、能收起），plan 是之后的计划 / 进度 */
  part?: FlowPart
  onDetails?: (id: string, stepId?: string) => void
  stepRequest?: { stepId?: string }
  panel?: boolean
  /** 打开拟计划那项活的会话 */
  onOpenSession?: (sessionId: string) => void
}

/** 频道进度条和任务详情都打开任务页的完整流程卡。 */
export function ChannelFlowCard(props: ChannelFlowCardProps) {
  const [showCanvas, setShowCanvas] = useState(false)
  const closeCanvas = () => setShowCanvas(false)
  return (
    <>
      <FlowCard {...props} onShowCanvas={() => setShowCanvas(true)} />
      {showCanvas && (
        <FlowCanvasDialog onDismiss={closeCanvas}>
          <FlowCard
            message={props.message}
            membersById={props.membersById}
            channelMembers={props.channelMembers}
            readOnly={props.readOnly}
            onOpenSession={props.onOpenSession}
            onDismiss={closeCanvas}
          />
        </FlowCanvasDialog>
      )}
    </>
  )
}

/**
 * 流程卡（docs/ui/channels-pipeline.md §4.5）：一个计划一张卡。卡头写谁在拟、模型、计划模式和现在的阶段，
 * 换人 / 停止 / 打开会话都在卡头；拟计划的进度、要你定的问题、草稿、开工后的步骤都在卡里换内容
 */
function FlowCard({
  message,
  membersById,
  channelMembers,
  readOnly = false,
  highlight = false,
  attached = false,
  note,
  part = 'whole',
  onDetails,
  stepRequest,
  panel = false,
  onOpenSession,
  onShowCanvas,
  onDismiss,
}: ChannelFlowCardProps & {
  onShowCanvas?: () => void
  onDismiss?: () => void
}) {
  useI18n()
  const flow = message.flow!
  const { run, busy } = useFlowRun(message.channelId)
  const gate = (stepId: string, decision: 'approve' | 'reject', note?: string) =>
    void run({ type: 'gate', messageId: message.id, stepId, decision, ...(note ? { note } : {}) })
  const act = (type: 'pause' | 'resume' | 'stop' | 'discard') => void run({ type, messageId: message.id })
  const agents = channelMembers.filter(m => m.kind === 'agent')
  const planner = flow.planner ? membersById.get(flow.planner.memberId) : undefined
  const channelMessages = useChannels(s => s.messages[message.channelId])
  const taskOf = new Map<string, ChannelTask>()
  for (const m of channelMessages ?? []) if (m.kind === 'task') taskOf.set(m.id, m)
  const tasks = flow.steps.flatMap(s => (s.taskId && taskOf.get(s.taskId) ? [taskOf.get(s.taskId)!] : []))
  const plannerTask = flow.planner?.taskId ? taskOf.get(flow.planner.taskId) : undefined
  const planning = flow.status === 'planning'
  const showStats = !planning && flow.status !== 'draft' && part !== 'questions' && (panel || !onDetails)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!showStats || flow.status !== 'running') return
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [flow.status, showStats])
  const total = showStats ? flowTotal(flow, tasks, now) : ''
  const usage = showStats ? sumUsage(flow.steps.flatMap(s => (s.usage ? [s.usage] : []))) : null
  const flowUsage = usageText(usage)
  const usageLabel = flowUsage && (
    <span
      className={cn('tabular-nums', onDismiss && 'text-fg-muted')}
      title={[usageBreakdownTitle(usage), flowUsage.title, tr('channels.flow.usage.noPlan')].filter(Boolean).join('\n')}
    >
      {!panel && !onDismiss && total && '· '}
      {flowUsage.text}
    </span>
  )
  // 计划阶段（拟计划中 / 问你 / 草稿）：卡头写拟计划的成员；开工后写流程标题
  const planPhase = !!flow.planner && (planning || flow.status === 'draft')
  const unanswered = flow.status === 'draft' ? (flow.questions ?? []).filter(q => !q.answer).length : 0
  const delivered = flow.steps.filter(s => s.status === 'delivered').length
  const sessionId = plannerTask?.sessionId
  const openSession = sessionId && onOpenSession ? () => onOpenSession(sessionId) : null
  const showTitle = !titleIsRequest(flow)
  const summary = plannerSummary(flow)
  const questionsPart = part === 'questions'
  const canvas = !questionsPart && !planning && unanswered === 0 && flow.status !== 'draft'
  // 画成画布的（开工后，或已经有步骤的草稿）占满对话栏宽度
  const wide = canvas || (!questionsPart && !planning && unanswered === 0 && flow.steps.length > 0)
  // 已经回答过的问题默认收起。
  const [collapsed, setCollapsed] = useState(true)
  const [editing, setEditing] = useState(false)
  // 事项唤醒（docs/multica-learn.md §11.6）：开工后的流程卡能挂（停了的不能）；交付完了只能按时间叫
  const channel = useChannels(s => s.channels.find(c => c.id === message.channelId) ?? null)
  const [waking, setWaking] = useState(false)
  const running = flow.status === 'running'
  const live = running || flow.status === 'paused'
  const canControl = !readOnly && live
  const canWake = !readOnly && !questionsPart && canWakeup(channel) && (live || flow.status === 'done')
  const wakeButton =
    canWake &&
    (panel ? (
      <IconButton
        icon={AlarmClock}
        className={!canControl ? 'ml-auto' : undefined}
        label={tr('wakeup.open')}
        onClick={() => setWaking(true)}
      />
    ) : (
      <button type="button" className={LINK} onClick={() => setWaking(true)}>
        {tr('wakeup.open')}
      </button>
    ))
  const controls = canControl ? (
    <span className={cn('flex max-w-full flex-wrap items-center justify-end', panel ? 'ml-auto gap-1' : 'gap-0.5')}>
      {wakeButton}
      <button
        type="button"
        className={
          panel
            ? 'press inline-flex items-center gap-1.5 rounded-md bg-subtle px-2.5 py-1.5 font-medium text-fg hover:bg-selected disabled:opacity-50'
            : cn(LINK, !running && 'font-medium text-accent-fg')
        }
        disabled={busy}
        onClick={() => act(running ? 'pause' : 'resume')}
      >
        {panel && (running ? <Pause size={14} /> : <Play size={14} />)}
        {tr(
          running
            ? 'channels.flow.pause'
            : flow.paused?.reason === 'limit'
              ? 'channels.flow.resumeLimit'
              : 'channels.flow.resume',
        )}
      </button>
      {panel ? (
        <IconButton
          icon={CircleStop}
          label={tr('channels.flow.stop')}
          className="hover:bg-danger/10 hover:text-danger"
          disabled={busy}
          onClick={() => act('stop')}
        />
      ) : (
        <button type="button" className={LINK} disabled={busy} onClick={() => act('stop')}>
          {tr('channels.flow.stop')}
        </button>
      )}
    </span>
  ) : (
    wakeButton
  )
  const headTitle = (
    <span className="min-w-0 truncate text-ui font-semibold text-fg">
      {showTitle ? flow.title : tr('channels.plan.planner', { name: planner?.name ?? '?' })}
    </span>
  )

  const pill = planning ? (
    <Pill tone="bg-accent-soft text-accent-fg" spin={plannerTask?.status !== 'queued'}>
      {plannerTask?.status === 'queued' ? tr('channels.task.queued') : tr('channels.plan.phase.planning')}
    </Pill>
  ) : unanswered > 0 ? (
    <Pill tone="bg-warn/12 text-warn">{tr('channels.plan.phase.asking', { n: unanswered })}</Pill>
  ) : flow.status === 'draft' ? (
    <Pill tone="bg-accent-soft text-accent-fg">{tr('channels.plan.phase.draft', { n: flow.rev ?? 1 })}</Pill>
  ) : flow.status === 'running' && panel ? (
    <RunningTaskStatus lead={false} phase={tr('channels.flow.status.running')} />
  ) : flow.status === 'running' ? (
    <Pill tone="bg-accent-soft text-accent-fg" spin>
      {tr('channels.plan.phase.running', { done: delivered, total: flow.steps.length })}
    </Pill>
  ) : (
    <Pill
      tone={
        flow.status === 'paused'
          ? 'bg-warn/12 text-warn'
          : flow.status === 'done'
            ? 'bg-success/12 text-success'
            : 'bg-subtle text-fg-muted'
      }
    >
      {tr(`channels.flow.status.${flow.status}`)}
    </Pill>
  )

  // 手写的草稿没有卡头：草稿编辑器自己写提示。谁在拟写在卡外面的作者行，卡头写计划的标题
  const header = questionsPart ? (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-2 gap-y-1 bg-subtle/60 px-3 py-2 text-meta',
        !collapsed && 'border-b border-line-subtle',
      )}
    >
      {headTitle}
      <Pill tone="bg-subtle text-fg-muted">{tr('channels.plan.readOnly')}</Pill>
      <span className="flex-1" />
      <Pill tone="bg-accent-soft text-accent-fg">
        {tr('channels.plan.answered', { n: flow.questions?.length ?? 0 })}
      </Pill>
      <button
        type="button"
        className={cn(LINK, 'font-medium text-accent-fg')}
        aria-expanded={!collapsed}
        onClick={() => setCollapsed(c => !c)}
      >
        {tr(collapsed ? 'channels.plan.expand' : 'channels.plan.collapse')}
      </button>
    </div>
  ) : planPhase ? (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line-subtle bg-subtle/60 px-3 py-2 text-meta">
      {headTitle}
      {/* 草稿：标题只在这里写一次，点铅笔改 */}
      {flow.status === 'draft' && !readOnly && <RenameButton message={message} title={flow.title} />}
      {planning && summary && <span className="min-w-0 truncate text-fg-faint">{summary}</span>}
      {planning && <Pill tone="bg-subtle text-fg-muted">{tr('channels.plan.readOnly')}</Pill>}
      <span className="flex-1" />
      {pill}
      <span className="flex items-center gap-0.5">
        <PlannerSwitch message={message} flow={flow} agents={agents} readOnly={readOnly} />
        {planning && !readOnly && (
          <button type="button" className={LINK} disabled={busy} onClick={() => act('discard')}>
            {tr('channels.flow.stop')}
          </button>
        )}
        {openSession && (
          <button type="button" className={LINK} onClick={openSession}>
            {tr('channels.openSession')}
          </button>
        )}
      </span>
    </div>
  ) : panel && flow.status !== 'draft' ? (
    <header className="pb-3 pt-1">
      <h3 className="text-section font-semibold text-fg [overflow-wrap:anywhere]">{flow.title}</h3>
      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-meta">
        {pill}
        {total && <span className="text-fg-muted tabular-nums">{total}</span>}
        {controls}
      </div>
    </header>
  ) : flow.status !== 'draft' ? (
    <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line-subtle bg-subtle/60 px-3 py-2 text-meta">
      <Workflow size={14} strokeWidth={1.75} className="shrink-0 text-fg-muted" />
      <span className="min-w-0 flex-1 truncate text-ui font-semibold text-fg" title={flow.title}>
        {flow.title}
      </span>
      {flow.planner?.auto && (
        <span className="max-w-40 shrink-0 truncate text-fg-faint">
          {tr('channels.flow.autoPlan', { name: planner?.name ?? '?' })}
        </span>
      )}
      {onDismiss && usageLabel}
      {pill}
      {controls}
      {onDismiss && <IconButton autoFocus icon={X} label={tr('channels.canvas.close')} onClick={onDismiss} />}
    </div>
  ) : null

  const decisions =
    canControl &&
    flow.steps.map((s, i) => {
      const member = membersById.get(s.memberId)
      if (!s.question && s.status !== 'gated') return null
      return (
        <div key={s.id} className={panel ? 'pb-3 pl-10 pr-3' : 'mt-2 rounded-md border border-warn/40 px-2 py-1.5'}>
          {!panel && (
            <div className="flex min-w-0 items-center gap-2 text-meta">
              <StepNumber n={i + 1} status={s.status} />
              <span className="min-w-0 flex-1 truncate text-fg">{s.title}</span>
              <MemberAvatar member={member} size={16} />
              <span className="max-w-24 shrink-0 truncate text-fg-muted">{member?.name ?? '?'}</span>
            </div>
          )}
          {s.question && (
            <AnswerBox
              question={s.question.text}
              asker={panel ? undefined : (member?.name ?? '?')}
              disabled={busy}
              onAnswer={text => void run({ type: 'answer', messageId: message.id, stepId: s.id, text })}
            />
          )}
          {s.status === 'gated' && (
            <div className="flex items-center justify-end gap-1.5 pt-1" data-flow-gate={s.id}>
              <GateActions
                disabled={busy}
                onApprove={() => gate(s.id, 'approve')}
                onReject={note => gate(s.id, 'reject', note)}
              />
            </div>
          )}
        </div>
      )
    })
  const landing = flow.land && (
    <FlowLandLine
      flow={flow}
      busy={busy}
      readOnly={readOnly}
      onLand={() => void run({ type: 'land', messageId: message.id })}
    />
  )
  const draft = flow.status === 'draft'
  const summaryOnly = !panel && onDetails && !questionsPart && !planning && !unanswered && !(draft && editing)
  const flowCanvas = (
    <FlowCanvas
      flow={flow}
      onLeave={onDismiss}
      members={membersById}
      taskOf={taskOf}
      now={now}
      stepStatus={s => stepStatus(flow, s, membersById)}
      onOpenSession={onOpenSession}
      edit={
        canControl
          ? {
              // 开工后只能删还没开始的；审它的步骤也得都没开始（一起删掉）
              removable: n =>
                flow.steps.length > 1 && [n.step, ...n.reviews].every(s => s.status === 'pending' && !s.taskId),
              onRemove: stepId => void run({ type: 'removeStep', messageId: message.id, stepId }),
            }
          : undefined
      }
    />
  )
  if (summaryOnly) {
    const title = showTitle ? flow.title : tr('channels.plan.planner', { name: planner?.name ?? '?' })
    return (
      <article
        data-flow-status={flow.status}
        data-channel-message={message.id}
        className={cn(
          'channel-flow-summary w-[565px] max-w-full overflow-hidden rounded-2xl border border-line-card bg-surface shadow-sm',
          highlight && 'search-hit',
        )}
      >
        <div className="flex min-w-0 items-center gap-2 px-4 py-3.5">
          <Workflow size={18} className="shrink-0 text-accent-fg" />
          <button
            type="button"
            data-flow-summary=""
            onClick={() => (draft ? setEditing(true) : onDetails(message.id))}
            className="flex min-w-0 flex-1 items-center gap-2 text-left hover:text-accent-fg"
          >
            <span className="min-w-0 flex-1 truncate text-prose font-semibold" title={title}>
              {title}
            </span>
            {(flow.status !== 'running' || flow.steps.length > 3) && pill}
            <span className="flex shrink-0 items-center gap-1 text-meta text-fg-muted">
              {tr(draft && !readOnly ? 'channels.work.editDraft' : 'channels.attach.showDetails')}
              <ChevronRight size={13} />
            </span>
          </button>
        </div>
        <button
          type="button"
          aria-label={tr(draft ? 'channels.work.editDraft' : 'channels.canvas.label')}
          aria-haspopup={draft ? undefined : 'dialog'}
          title={tr(draft ? 'channels.work.editDraft' : 'channels.canvas.label')}
          onClick={draft ? () => setEditing(true) : onShowCanvas}
          className="block w-full text-left hover:bg-hover"
        >
          <FlowStrip flow={flow} members={membersById} />
        </button>
        {((flow.status === 'done' && landing) || (decisions && decisions.some(Boolean))) && (
          <div className="border-t border-line-subtle px-3 pb-3 pt-1">
            {flow.status === 'done' && landing}
            {decisions}
          </div>
        )}
      </article>
    )
  }
  const body = questionsPart ? (
    collapsed ? null : (
      <QuestionsForm key={flow.questions?.length ?? 0} message={message} flow={flow} readOnly />
    )
  ) : planning ? null : unanswered > 0 ? (
    <QuestionsForm key={flow.questions!.length} message={message} flow={flow} readOnly={readOnly} />
  ) : flow.status === 'draft' ? (
    <DraftEditor
      key={flow.rev ?? 0}
      message={message}
      flow={flow}
      agents={agents}
      membersById={membersById}
      readOnly={readOnly}
      note={note}
    />
  ) : (
    <>
      {flow.status === 'paused' && flow.paused && (
        <p className="mb-1 text-meta text-warn">
          {flow.paused.reason === 'dirty' && flow.paused.path
            ? tr('channels.flow.pause.dirtyAt', { path: flow.paused.path })
            : tr(
                flow.paused.reason === 'limit' && flow.paused.limit
                  ? `channels.flow.pause.limit.${flow.paused.limit}`
                  : `channels.flow.pause.${flow.paused.reason}`,
              )}
        </p>
      )}
      {flow.planFailed && (
        // 拟计划那一轮没做完就关掉了（不留空草稿）：写明原因，要的话重新发一次
        <p className="mb-1 text-meta text-danger">
          {flow.planFailed.error
            ? tr('channels.flow.planFailed.error', { error: flow.planFailed.error })
            : tr('channels.flow.planFailed')}
        </p>
      )}
      {flow.wip &&
        flow.status !== 'done' &&
        flow.status !== 'stopped' &&
        (panel ? (
          <details className="group/copy mb-3 rounded-lg bg-subtle px-2.5 py-2 text-meta text-fg-secondary">
            <summary className="flex cursor-pointer list-none items-center gap-2">
              <GitBranch size={14} className="shrink-0 text-fg-muted" />
              <span className="flex-1">{tr('channels.work.wip')}</span>
              <ChevronRight size={13} className="shrink-0 text-fg-muted group-open/copy:rotate-90" />
            </summary>
            <p className="mt-1 pl-[22px] font-mono text-label text-fg-muted [overflow-wrap:anywhere]">{flow.wip}</p>
          </details>
        ) : (
          <p className="mb-1 text-meta text-fg-muted">{tr('channels.flow.wip', { path: flow.wip })}</p>
        ))}
      {landing}
      {panel && onShowCanvas && flow.steps.length > 0 && (
        <FlowPanelSteps
          flow={flow}
          delivered={delivered}
          members={membersById}
          taskOf={taskOf}
          stepStatus={s => stepStatus(flow, s, membersById)}
          stepRequest={stepRequest}
          onOpenStep={stepId => onDetails?.(message.id, stepId)}
          decisions={decisions}
          onOpenSession={onOpenSession}
          onShowCanvas={onShowCanvas}
        />
      )}
      {flow.brief && (!panel || flow.brief.facts.length > 0 || flow.brief.open.length > 0) && (
        <details className={cn('mb-1 text-meta text-fg-muted', panel && 'group/brief border-t border-fg/8 py-2.5')}>
          <summary
            className={cn(
              'cursor-pointer select-none',
              panel && 'flex list-none items-center gap-2 py-1 text-list font-medium text-fg-secondary hover:text-fg',
            )}
          >
            {panel && <FileText size={15} />}
            {tr('channels.flow.brief.show', { n: flow.brief.facts.length })}
            {panel && <ChevronRight size={14} className="ml-auto group-open/brief:rotate-90" />}
          </summary>
          <BriefSection
            message={message}
            brief={flow.brief}
            membersById={membersById}
            editable={false}
            expanded={panel}
          />
        </details>
      )}
      {!panel && flowCanvas}
      {!panel && decisions}
      {/* 侧栏在卡头显示耗时，画布弹窗在卡头显示用量和费用。 */}
      {((!panel && total) || (!onDismiss && usageLabel) || (flow.limits && live)) && (
        <div
          className={cn(
            'flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-meta',
            panel ? 'border-t border-fg/8 pt-3 text-fg-muted' : 'mt-1.5 px-1.5 text-fg-faint',
          )}
        >
          {!panel && total && <span className="tabular-nums">{total}</span>}
          {!onDismiss && usageLabel}
          {flow.limits && live && (
            <span className={cn(!panel && 'ml-auto')}>
              {tr('channels.flow.limitsShown', {
                rounds: limitText('Rounds', flow.limits.rounds),
                minutes: limitText('Minutes', flow.limits.minutes),
              }) + (flow.limits.costUsd ? ` · ${limitText('Cost', flow.limits.costUsd)}` : '')}
            </span>
          )}
        </div>
      )}
      {(flow.template || onDismiss) && usage && <TokenLedger flow={flow} usage={usage} />}
      <WakeupRules channel={channel} on={message.id} membersById={membersById} flow className="px-1.5" />
    </>
  )

  const card = (
    <article
      aria-label={tr('channels.flow.label', { title: flow.title })}
      data-flow-status={flow.status}
      data-channel-message={attached ? (questionsPart ? `${message.id}:questions` : message.id) : undefined}
      className={cn(
        // flow-card：实色底、深一档描边、两层阴影（globals.css），和聊天区、画布分得开
        panel && canvas ? 'text-left' : 'flow-card overflow-hidden rounded-xl border text-left',
        onDismiss && 'flex min-h-0 flex-col',
        // 开工后是画布，要横着排几列：放宽
        attached ? cn(wide ? 'w-full' : 'w-[620px]', 'max-w-full rounded-tl-md') : !wide && 'max-w-[620px]',
        flow.status === 'paused' && 'border-warn/40',
        highlight && 'search-hit',
      )}
    >
      {draft && editing && (
        <button type="button" className={cn(LINK, 'float-right m-2 text-meta')} onClick={() => setEditing(false)}>
          {tr('channels.plan.collapse')}
        </button>
      )}
      {header}
      {body && (
        <div
          className={cn(
            panel && canvas ? '[overflow-wrap:anywhere]' : 'p-3',
            onDismiss &&
              'flex min-h-0 flex-col overflow-y-auto [overflow-wrap:anywhere] [&>:not(.flow-canvas)]:shrink-0',
          )}
        >
          {body}
        </div>
      )}
      {waking && (
        <WakeupDialog
          target={{
            channelId: message.channelId,
            on: message.id,
            kind: 'flow',
            title: flow.title,
            assigneeId: null,
            ended: flow.status === 'done',
          }}
          onClose={() => setWaking(false)}
        />
      )}
    </article>
  )
  return attached || onDismiss ? (
    card
  ) : (
    <div className="conversation-message mt-3 pl-10" data-channel-message={message.id}>
      {card}
    </div>
  )
}

/** 汇合改在副本里做了（主目录有你自己没提交的改动）：成果在哪个分支、合并回主目录了没有 */
function FlowLandLine({
  flow,
  busy,
  readOnly,
  onLand,
}: {
  flow: ChannelFlow
  busy: boolean
  readOnly?: boolean
  onLand: () => void
}) {
  const land = flow.land!
  const done = flow.status === 'done'
  if (land.status === 'merged')
    return (
      <p data-flow-land="merged" className="mb-1 text-meta text-success">
        {tr('channels.flow.land.merged', {
          branch: land.branch,
          path: land.path,
          commit: (land.commit ?? '').slice(0, 7),
        })}
      </p>
    )
  const text = !done
    ? tr('channels.flow.land.copy', { branch: land.branch, path: land.path })
    : land.status === 'conflict'
      ? tr('channels.flow.land.conflict', {
          branch: land.branch,
          path: land.path,
          files: (land.files ?? []).slice(0, 5).join(', ') || '—',
        })
      : land.status === 'failed'
        ? tr('channels.flow.land.failed', { branch: land.branch, error: land.error ?? '' })
        : tr('channels.flow.land.pending', { branch: land.branch, path: land.path })
  return (
    <div data-flow-land={land.status} className="mb-1 flex flex-wrap items-center gap-2 text-meta">
      <span className={cn('min-w-0 break-words', done ? 'text-warn' : 'text-fg-muted')}>{text}</span>
      {done && !readOnly && (
        <Button variant="primary" className="h-7 px-2.5 text-meta" disabled={busy} onClick={onLand}>
          {tr('channels.flow.land.merge')}
        </Button>
      )}
    </div>
  )
}
