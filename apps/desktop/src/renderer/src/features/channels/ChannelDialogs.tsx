// 新建 / 编辑频道、添加 / 编辑 AI 成员的对话框（docs/ui/channels-phase-b.md §3、§9）。只在正式模式用。
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '../../i18n/core'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ChevronRight, SlidersHorizontal, Trash2, Workflow } from 'lucide-react'
import {
  defaultableEfforts,
  PERMISSION_MODES,
  type Effort,
  type EngineId,
  type PermissionMode,
} from '@pixelsky/protocol'
import { Button, cn, EngineIcon, IconButton, Segmented, Select, Switch, useToast, type SelectOption } from '@/ui'
import { formatTime } from '@/features/usage/format'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { useEngineState } from '@/features/engine'
import { useEngineCatalog } from '@/features/engine/catalog'
import { effortDefaultsFor } from '@/features/engine/effortDefaults'
import { machineOf, useMachines } from '@/features/machines/store'
import type { AgentMember, Channel } from '@/data/types'
import {
  DEFAULT_LEAD_AUTO,
  relayRulesOf,
  type AgentAvatar,
  type AgentLimits,
  type AgentConfig,
  type LeadAutoPolicy,
  type RelayRules,
  type SameDirPolicy,
} from '../../../../shared/types/channels'
import type { WorkspaceChoice } from '../../../../shared/types/machines'
import { defaultAvatar } from '../../../../shared/channels/avatar'
import { channelActions, getChannels, useChannels } from './store'
import { duplicateName, engineResetFields, matchAgents, scheduleToInput } from './model'
import { RelayRulesEditor } from './RelayRules'
import { LeadAutoEditor } from './LeadAutoEditor'
import { AUD_ME, AUD_NEW, AudiencePicker } from './AudiencePicker'
import { AlertRulesEditor } from './AlertRules'
import { CopyFromChannel, ManagePresetsDialog, PresetChooser, PresetSummary } from './ChannelPresets'
import {
  COPY_SOURCE,
  createFromForm,
  formFromPreset,
  membersElsewhere,
  planPresetMembers,
  presetFromChannel,
  projectAfterSwitch,
  refreshSource,
  sameForm,
  usePresets,
  type ChannelPreset,
  type PresetForm,
  type PresetSource,
} from './presets'
import {
  DEFAULT_MAX_REJECTS,
  DIGEST_HOUR,
  MAX_REJECTS_RANGE,
  STALLED_MINUTES,
  alertRulesOf,
  type ChannelAlertRules,
} from '../../../../shared/channels/alerts'
import { FOLDERS_MAX, folderName, withMainFolder } from '../../../../shared/channels/workspace'
import { MemberTools } from './MemberTools'
import { useRunners } from '@/features/machines/RunnerRow'
import { AiFilled, QuickFillButton, useQuickFill } from './MemberQuickFill'
import { CfgRow, CloseButton, EffortPicker, FolderPicker, FormShell, PermissionPicker } from './AgentFormParts'
import { MemberLimitsCard } from './MemberLimits'
import { limitBlock } from '../../../../shared/channels/memberLimits'
import { AvatarEditorButton } from './AvatarPicker'
import { MemberAvatar } from './ChannelMessage'
import {
  ManageMemberTemplatesDialog,
  MemberTemplateMenuButton,
  MemberTemplateStrip,
  SaveMemberTemplateDialog,
} from './MemberTemplateDialogs'
import { resolveMemberTemplate, type MemberTemplate } from './memberTemplates'
import { ModelSourceMenu } from '@/features/session/ModelSourceMenu'
import type { ChannelChoice } from '@/features/model-channels/channelModel'
import { memberOfChoice, memberSourceController } from './memberSourceMenu'
import { SessionPicker } from './SessionPicker'
import { firstTab, pickBlocked, sessionCandidates, type SessionCandidate } from './sessionPick'
import { PROMPT_CONTEXT_LIMIT, type AiMemberDraft, type MemberDraftField } from '../../../../shared/types/ai'
import { usePlatformCatalog } from '@/features/account/platform'
import { useProviders } from '@/features/account/providers'
import { useAccounts } from '@/features/model-channels/accountsStore'
import {
  applyDraft,
  memberDraftContext,
  modelForSource,
  pickRoute,
  resolveRoute,
  settingsForSource,
  sourceKeyOf,
  memberEngines,
  usableSource,
  type DraftContext,
  type SourceContext,
  type SourceKey,
} from './agentSource'

const INPUT =
  'w-full min-w-0 rounded-md border border-line bg-surface px-3 py-2 text-ui text-fg outline-none focus:border-accent-line focus:ring-2 focus:ring-composer-ring'

/** 频道的定时运行列表（docs/ui/channels-pipeline.md §10.3）：开关、删除马上存，不跟对话框的「保存」走 */
export function ScheduleList({ channelId }: { channelId: string }) {
  useI18n()
  const toast = useToast()
  const list = useChannels(s => s.channels.find(c => c.id === channelId)?.schedules) ?? []
  // 整个列表一起存：存完（主进程推回新列表）之前不能再点，免得第二下按旧列表覆盖第一下
  const [busy, setBusy] = useState(false)
  const save = (next: typeof list) => {
    setBusy(true)
    return channelActions
      .updateChannel(channelId, { schedules: next.map(scheduleToInput) })
      .catch(e => toast(errorText(e)))
      .finally(() => setBusy(false))
  }
  return (
    <Field label={tr('channels.schedule.title')}>
      {list.length === 0 ? (
        <p className="text-meta text-fg-faint">{tr('channels.schedule.empty')}</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {list.map(sc => (
            <li key={sc.id} className="flex flex-col gap-0.5">
              <div className="flex items-center gap-2 text-ui text-fg">
                <span className="min-w-0 flex-1 truncate">{sc.title}</span>
                <span className="shrink-0 text-meta text-fg-muted">
                  {tr('channels.schedule.daily', { h: sc.hour })}
                </span>
                <Switch
                  size="sm"
                  checked={sc.enabled}
                  disabled={busy}
                  label={tr('channels.schedule.enable', { name: sc.title })}
                  onChange={on => void save(list.map(x => (x.id === sc.id ? { ...x, enabled: on } : x)))}
                />
                <IconButton
                  icon={Trash2}
                  iconSize={14}
                  size={26}
                  label={tr('channels.schedule.delete', { name: sc.title })}
                  disabled={busy}
                  onClick={() => void save(list.filter(x => x.id !== sc.id))}
                />
              </div>
              <span className="text-meta text-fg-faint">
                {sc.lastRunAt
                  ? tr('channels.schedule.lastRun', { time: formatTime(sc.lastRunAt) })
                  : tr('channels.schedule.never')}
              </span>
              {sc.lastError && <span className="text-meta text-warn">{translateMessage(sc.lastError)}</span>}
            </li>
          ))}
        </ul>
      )}
    </Field>
  )
}

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-meta font-medium text-fg-muted">{label}</span>
      {children}
      {hint}
    </label>
  )
}

const errorText = (error: unknown) => translateMessage((error as Error)?.message ?? String(error))

/** Fast / Ultracode：跟随引擎设置、开、关 */
type Toggle = 'follow' | 'on' | 'off'
const toggleOf = (v: boolean | undefined): Toggle => (v === undefined ? 'follow' : v ? 'on' : 'off')
const toggleValue = (t: Toggle): boolean | undefined => (t === 'follow' ? undefined : t === 'on')

/** 项目下拉：机器没连上的项目不能选 */
function useProjectOptions(): SelectOption<string>[] {
  const projects = useEngineState(s => s.projects)
  const { machines } = useMachines()
  return useMemo(
    () =>
      projects.map(p => {
        const machine = machines.find(m => p.id.startsWith(`${m.id}~`))
        const offline = !!machine && machine.status !== 'connected'
        return {
          value: p.id,
          label: p.name,
          hint: machine ? machine.name : tr('channels.thisComputer'),
          disabled: offline,
          description: offline ? tr('channels.agent.disconnected') : undefined,
        }
      }),
    [projects, machines],
  )
}

// ---------------------------------------------------------------------------
// 频道
// ---------------------------------------------------------------------------

/** 照着频道建时不带它的默认项目：和「存为预设」的默认一样，用当前打开的项目 */
const COPY_PARTS = ['members', 'dispatch', 'notes', 'alerts'] as const

/** 新建频道时 AI 成员超过这么多个，列表上面多一个搜索框 */
const MEMBER_SEARCH_MIN = 8

/** 新建频道（channel 为空）或编辑频道的名字、主题、主目录 */
export function ChannelDialog({
  channel,
  agents,
  teamId,
  onClose,
}: {
  channel: Channel | null
  /** 可以一起加进来的已有 AI 成员（新建时） */
  agents: readonly AgentMember[]
  /** Phase C：新建团队频道。团队频道没有默认项目，也不在这里选 AI 成员（进频道后再加自己的） */
  teamId?: string | null
  onClose: () => void
}) {
  useI18n()
  const projectOptions = useProjectOptions()
  const engineProjects = useEngineState(s => s.projects)
  const currentProject = useEngineState(s => s.currentProjectId)
  // 谁能看到（docs/ui/channels-unify.md §1）：新建时在对话框里选，teamId 只是预选；也可以顺手新建一个团队
  const [aud, setAud] = useState<string>(teamId ?? AUD_ME)
  const [newTeam, setNewTeam] = useState('')
  const pickedTeam = channel ? channel.teamId : aud === AUD_ME || aud === AUD_NEW ? undefined : aud
  const teamName = useChannels(s => (pickedTeam ? (s.teams.find(t => t.id === pickedTeam)?.name ?? null) : null))
  const inTeam = channel ? channel.scope === 'team' : aud !== AUD_ME
  const creating = !channel && !inTeam
  const teamMissing = !channel && aud === AUD_NEW && !newTeam.trim()
  // 频道预设（docs/ui/channel-presets.md）：打开新建时选中默认预设
  const presets = usePresets()
  const [source, setSource] = useState<PresetSource | null>(() => {
    const preset = creating ? presets.items.find(p => p.id === presets.defaultId) : undefined
    return preset ? { id: preset.id, name: preset.name, preset } : null
  })
  const [pending, setPending] = useState<PresetSource | null | undefined>(undefined)
  const [expanded, setExpanded] = useState(false)
  const [copying, setCopying] = useState(false)
  const [managing, setManaging] = useState(false)
  // 「从频道复制」：挂在团队频道下面的「我的协作」不列（和团队频道同名，分不清）
  const copyable = useChannels(s => s.channels).filter(c => c.scope === 'local' && !c.sideOf)
  // 表单的基准：选了预设就是预设的值，只选预设不算改动
  const [base, setBase] = useState<PresetForm>(() =>
    channel
      ? {
          notes: channel.notes ?? '',
          members: [],
          relay: channel.relay === true,
          rules: relayRulesOf(channel),
          planFirst: channel.planFirst === true,
          leadRoute: channel.leadRoute !== false,
          leadAuto: channel.leadAutoSet && channel.leadAuto ? channel.leadAuto : null,
          lead: channel.lead ?? '',
          notify: channel.notify ?? 'all',
          alerts: alertRulesOf(channel),
          digestHour: channel.digestHour ?? DIGEST_HOUR,
          maxRejects: channel.maxRejects ?? DEFAULT_MAX_REJECTS,
          stalledMinutes: channel.stalledMinutes ?? STALLED_MINUTES,
        }
      : formFromPreset(source?.preset ?? null, agents),
  )
  const projectOf = (preset: ChannelPreset | undefined): string | undefined =>
    preset?.projectId === undefined
      ? undefined
      : !preset.projectId || projectOptions.some(o => o.value === preset.projectId)
        ? (preset.projectId ?? '')
        : undefined
  const [name, setName] = useState(channel?.name ?? '')
  const [topic, setTopic] = useState(channel?.topic ?? '')
  const [notes, setNotes] = useState(base.notes)
  const [openedProject] = useState(currentProject ?? '')
  const [projectId, setProjectId] = useState<string>(
    channel ? (channel.projectId ?? '') : (projectOf(source?.preset) ?? currentProject ?? ''),
  )
  const [members, setMembers] = useState<string[]>(base.members)
  const [memberQuery, setMemberQuery] = useState('')
  const [relay, setRelay] = useState(base.relay)
  const [lead, setLead] = useState(base.lead)
  const [planFirst, setPlanFirst] = useState(base.planFirst)
  const [leadRoute, setLeadRoute] = useState(base.leadRoute)
  // 牵头派活自动放行（docs/ui/channels-lead-auto-approve.md）：只在改已有频道时显示；全局策略点保存时才存
  const [leadAuto, setLeadAuto] = useState(base.leadAuto)
  const savedPolicy = useChannels(s => s.leadAutoPolicy)
  const [policy, setPolicy] = useState<LeadAutoPolicy>(savedPolicy)
  // 牵头唤醒（docs/multica-learn.md §11.2）：只在改已有频道时显示，新建按默认
  const [leadWake, setLeadWake] = useState(channel?.leadWake !== false)
  const [leadDispatchOnly, setLeadDispatchOnly] = useState(channel?.leadDispatchOnly === true)
  const wakeChanged =
    !!channel && (leadWake !== (channel.leadWake !== false) || leadDispatchOnly !== (channel.leadDispatchOnly === true))
  const channelMembers = useChannels(s => s.members)
  const leadOptions = channelMembers.filter(
    m => m.kind === 'agent' && m.machineId === 'local' && (channel ? channel.memberIds : members).includes(m.id),
  )
  const [rules, setRules] = useState<RelayRules>(base.rules)
  // 主动提醒（docs/ui/channels-collab-v2.md §6）
  const [alerts, setAlerts] = useState<ChannelAlertRules>(base.alerts)
  const [digestHour, setDigestHour] = useState(base.digestHour)
  const [maxRejects, setMaxRejects] = useState(base.maxRejects)
  const [stalledMinutes, setStalledMinutes] = useState(base.stalledMinutes)
  // 表单里没有提醒级别（在成员面板改），只有预设会带
  const [notify, setNotify] = useState(base.notify)
  const form: PresetForm = {
    notes,
    members,
    relay,
    rules,
    planFirst,
    leadRoute,
    leadAuto,
    lead,
    notify,
    alerts,
    digestHour,
    maxRejects,
    stalledMinutes,
  }
  const changed = !sameForm(form, base)
  const applySource = (next: PresetSource | null): void => {
    const values = formFromPreset(next?.preset ?? null, agents)
    setSource(next)
    setBase(values)
    setNotes(values.notes)
    setMembers(values.members)
    setRelay(values.relay)
    setRules(values.rules)
    setPlanFirst(values.planFirst)
    setLeadRoute(values.leadRoute)
    setLeadAuto(values.leadAuto)
    setLead(values.lead)
    setNotify(values.notify)
    setAlerts(values.alerts)
    setDigestHour(values.digestHour)
    setMaxRejects(values.maxRejects)
    setStalledMinutes(values.stalledMinutes)
    setProjectId(projectAfterSwitch(projectId, projectOf(source?.preset), projectOf(next?.preset), openedProject))
    setExpanded(false)
    setCopying(false)
    setPending(undefined)
  }
  // 切换来源会丢掉刚才的修改：改过就先问
  const pickSource = (next: PresetSource | null): void => {
    if (changed) setPending(next)
    else applySource(next)
  }
  const pickPreset = (id: string | null): void => {
    const preset = id ? presets.items.find(p => p.id === id) : undefined
    pickSource(preset ? { id: preset.id, name: preset.name, preset } : null)
  }
  const deletedMembers = source ? planPresetMembers(source.preset, agents).deleted : []
  // 管理预设回来：选中的预设删除了就回到空白，改名了跟着改（表单里的修改留着）
  const closeManage = (): void => {
    setManaging(false)
    if (!source) return
    const next = refreshSource(source, presets.items)
    if (next) setSource(next)
    else applySource(null)
  }
  // 牵头被取消勾选时下拉框显示「不启用」；再勾回来还是它
  const leadShown = leadOptions.some(m => m.id === lead) ? lead : ''
  const showForm = !source || expanded
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const toast = useToast()
  // 编辑时选的是工作区主目录：换了才写回工作区；空值是没登记成项目的主目录或没设，保持不动
  // 和打开时的比：弹窗开着时主目录可能被登记成项目，或在别处换掉
  const [opened] = useState({ projectId, main: channel?.folders?.[0]?.path })
  const mainChanged = !!channel && projectId !== opened.projectId
  // 名称、主题、说明是自己打的字：改过就先问再关（取消 / Esc / 点背景）
  const dirty =
    name !== (channel?.name ?? '') ||
    topic !== (channel?.topic ?? '') ||
    changed ||
    mainChanged ||
    wakeChanged ||
    policy !== savedPolicy ||
    !!newTeam.trim()
  const submit = () => {
    if (!name.trim() || teamMissing || busy) return
    const mainPath = mainChanged ? engineProjects.find(p => p.id === projectId)?.path : undefined
    // 文件夹读最新的：channel 可能是打开弹窗那一刻的
    const latest = getChannels().channels.find(c => c.id === channel?.id)?.folders ?? channel?.folders ?? []
    const nextFolders = mainPath ? withMainFolder(latest, mainPath) : null
    if (nextFolders && nextFolders.length > FOLDERS_MAX) {
      setError(tr('channels.dialog.foldersFull', { n: FOLDERS_MAX }))
      return
    }
    setBusy(true)
    setError(null)
    const input = { name, topic: topic.trim() || null, projectId: inTeam ? null : projectId || null }
    // 频道建好后设置才存得上（建频道的接口不带它们）。没存上时频道已经建好（也切过去了）：照样关掉对话框，提示一下
    // 全局策略先存：从「一律人工复核」改回来时，这个频道才打得开
    const policyDone = channel && policy !== savedPolicy ? channelActions.setLeadAutoPolicy(policy) : Promise.resolve()
    const autoPatch =
      leadAuto && JSON.stringify(leadAuto) !== JSON.stringify(base.leadAuto)
        ? { leadAuto: policy === 'locked' ? { ...leadAuto, on: false, free: false } : leadAuto }
        : {}
    const done = channel
      ? policyDone.then(() =>
          channelActions.updateChannel(
            channel.id,
            inTeam
              ? { name, topic: input.topic }
              : {
                  name,
                  topic: input.topic,
                  ...(nextFolders ? { folders: nextFolders } : {}),
                  notes: notes.trim() || null,
                  ...(relay !== base.relay ? { relay } : {}),
                  relayRules: rules,
                  alerts,
                  digestHour,
                  maxRejects,
                  stalledMinutes,
                  ...(lead !== base.lead ? { lead: lead || null } : {}),
                  ...(planFirst !== base.planFirst ? { planFirst } : {}),
                  ...(leadRoute !== base.leadRoute ? { leadRoute } : {}),
                  ...(leadWake !== (channel.leadWake !== false) ? { leadWake } : {}),
                  ...(leadDispatchOnly !== (channel.leadDispatchOnly === true) ? { leadDispatchOnly } : {}),
                  ...autoPatch,
                },
          ),
        )
      : inTeam
        ? // 新建团队成功后记下来：频道没建成再点一次不会又建一个团队
          (aud === AUD_NEW
            ? channelActions.createTeam(newTeam).then(id => {
                setAud(id)
                return id
              })
            : Promise.resolve(aud)
          ).then(id => channelActions.createChannel({ ...input, teamId: id }))
        : createFromForm(channelActions, input, form).then(({ failed }) => {
            for (const e of failed) toast(tr('channels.dialog.notesFailed', { error: errorText(e) }))
          })
    done.then(onClose, e => {
      setError(errorText(e))
      setBusy(false)
    })
  }
  if (managing) return <ManagePresetsDialog onClose={closeManage} />
  return (
    <ConfirmDialog
      wide={creating && presets.items.length > 0}
      title={tr(channel ? 'channels.dialog.editTitle' : 'channels.dialog.newTitle')}
      confirmLabel={tr(
        channel ? 'channels.dialog.save' : aud === AUD_NEW ? 'unify.aud.createBoth' : 'channels.dialog.create',
      )}
      cancelLabel={tr('channels.dialog.cancel')}
      busy={busy}
      error={error}
      focusInput
      confirmDisabled={!name.trim() || teamMissing}
      dirty={dirty}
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
          {creating && (
            <PresetChooser
              active={source?.id ?? null}
              canCopy={copyable.length > 0}
              onPick={pickPreset}
              onCopy={() => setCopying(on => !on)}
              onManage={() => setManaging(true)}
            />
          )}
          {pending !== undefined && (
            <div
              data-preset-switch
              className="flex flex-wrap items-center gap-3 rounded-md bg-subtle px-2.5 py-2 text-meta"
            >
              <span className="min-w-0 flex-1 text-fg-secondary">{tr('channels.preset.switchAsk')}</span>
              <button
                type="button"
                className="press text-accent-fg hover:underline"
                onClick={() => setPending(undefined)}
              >
                {tr('channels.preset.switchNo')}
              </button>
              <button type="button" className="press text-danger hover:underline" onClick={() => applySource(pending)}>
                {tr('channels.preset.switchYes')}
              </button>
            </div>
          )}
          <Field label={tr('channels.dialog.name')}>
            <input value={name} maxLength={40} onChange={e => setName(e.target.value)} className={INPUT} />
          </Field>
          <Field label={tr('channels.dialog.topic')}>
            <input value={topic} maxLength={200} onChange={e => setTopic(e.target.value)} className={INPUT} />
          </Field>
          {!channel && <AudiencePicker value={aud} onChange={setAud} teamName={newTeam} onTeamName={setNewTeam} />}
          {copying && (
            <CopyFromChannel
              channels={copyable}
              members={agents}
              onCancel={() => setCopying(false)}
              onPick={c =>
                pickSource({
                  id: COPY_SOURCE,
                  name: `#${c.name}`,
                  preset: presetFromChannel(c, agents, { id: COPY_SOURCE, name: c.name, updatedAt: 0 }, COPY_PARTS),
                })
              }
            />
          )}
          {source && expanded && (
            <div className="flex items-baseline justify-between gap-3 text-meta text-fg-muted">
              <span>{tr('channels.preset.formHint')}</span>
              <span className="flex shrink-0 gap-3">
                <button
                  type="button"
                  disabled={!changed}
                  className="press text-accent-fg hover:underline disabled:text-fg-faint disabled:no-underline"
                  onClick={() => applySource(source)}
                >
                  {tr('channels.preset.reset')}
                </button>
                <button
                  type="button"
                  className="press text-accent-fg hover:underline"
                  onClick={() => setExpanded(false)}
                >
                  {tr('channels.preset.collapse')}
                </button>
              </span>
            </div>
          )}
          {!inTeam && showForm && (
            <Field label={tr('channels.dialog.notes')}>
              <textarea
                value={notes}
                maxLength={2000}
                rows={3}
                placeholder={tr('channels.dialog.notesHint')}
                onChange={e => setNotes(e.target.value)}
                className={cn(INPUT, 'resize-none')}
              />
            </Field>
          )}
          {!inTeam && showForm && (
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                data-channel-relay
                className="mt-0.5"
                checked={relay}
                onChange={e => setRelay(e.target.checked)}
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-list text-fg">{tr('channels.dialog.relay')}</span>
                <span className="text-meta text-fg-muted">{tr('channels.dialog.relayHint')}</span>
              </span>
            </label>
          )}
          {!inTeam && showForm && relay && <RelayRulesEditor value={rules} onChange={setRules} />}
          {!inTeam && (channel || (source && expanded)) && (
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                data-channel-plan-first
                className="mt-0.5"
                checked={planFirst}
                onChange={e => setPlanFirst(e.target.checked)}
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-list text-fg">{tr('channels.dialog.planFirst')}</span>
                <span className="text-meta text-fg-muted">{tr('channels.dialog.planFirstHint')}</span>
              </span>
            </label>
          )}
          {!inTeam && (channel || (source && expanded)) && (
            <Field
              label={tr('channels.dialog.lead')}
              hint={<span className="text-meta text-fg-muted">{tr('channels.dialog.leadHint')}</span>}
            >
              <Select
                label={tr('channels.dialog.lead')}
                value={leadShown}
                options={[
                  { value: '', label: tr('channels.dialog.leadNone') },
                  ...leadOptions.map(m => ({ value: m.id, label: m.name })),
                ]}
                onChange={setLead}
              />
              {leadShown && planFirst && (
                <label className="mt-1.5 flex items-start gap-2">
                  <input
                    type="checkbox"
                    data-channel-lead-route
                    className="mt-0.5"
                    checked={leadRoute}
                    onChange={e => setLeadRoute(e.target.checked)}
                  />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-list text-fg">{tr('channels.dialog.leadRoute')}</span>
                    <span className="text-meta text-fg-muted">{tr('channels.dialog.leadRouteHint')}</span>
                  </span>
                </label>
              )}
              {leadShown && channel && (
                <>
                  <label className="mt-1.5 flex items-start gap-2">
                    <input
                      type="checkbox"
                      data-channel-lead-wake
                      className="mt-0.5"
                      checked={leadWake}
                      onChange={e => setLeadWake(e.target.checked)}
                    />
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-list text-fg">{tr('channels.dialog.leadWake')}</span>
                      <span className="text-meta text-fg-muted">{tr('channels.dialog.leadWakeHint')}</span>
                    </span>
                  </label>
                  <label className="mt-1.5 flex items-start gap-2">
                    <input
                      type="checkbox"
                      data-channel-lead-dispatch-only
                      className="mt-0.5"
                      checked={leadDispatchOnly}
                      onChange={e => setLeadDispatchOnly(e.target.checked)}
                    />
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-list text-fg">{tr('channels.dialog.leadDispatchOnly')}</span>
                      <span className="text-meta text-fg-muted">{tr('channels.dialog.leadDispatchOnlyHint')}</span>
                    </span>
                  </label>
                  <p data-channel-lead-rules className="mt-1.5 text-meta break-words text-fg-faint">
                    {tr('channels.dialog.leadRules')}
                  </p>
                  <LeadAutoEditor
                    value={leadAuto ?? channel.leadAuto ?? { ...DEFAULT_LEAD_AUTO, on: false }}
                    onChange={setLeadAuto}
                    policy={policy}
                    onPolicy={setPolicy}
                  />
                </>
              )}
            </Field>
          )}
          {!inTeam && showForm && (
            <Field
              label={tr('channels.limits.maxRejects')}
              hint={<span className="text-meta text-fg-muted">{tr('channels.limits.maxRejectsHint')}</span>}
            >
              <Select
                label={tr('channels.limits.maxRejects')}
                value={String(maxRejects)}
                options={Array.from({ length: MAX_REJECTS_RANGE[1] - MAX_REJECTS_RANGE[0] + 1 }, (_, i) => {
                  const n = MAX_REJECTS_RANGE[0] + i
                  return { value: String(n), label: tr('channels.limits.rejectTimes', { n }) }
                })}
                onChange={v => setMaxRejects(Number(v))}
              />
            </Field>
          )}
          {!inTeam && channel && <ScheduleList channelId={channel.id} />}
          {!inTeam && showForm && (
            <AlertRulesEditor
              value={alerts}
              digestHour={digestHour}
              onChange={setAlerts}
              onDigestHour={setDigestHour}
              stalledMinutes={stalledMinutes}
              onStalledMinutes={setStalledMinutes}
            />
          )}
          {inTeam ? (
            <p className="text-meta text-fg-faint">
              {channel ? teamName && tr('team.channel.inTeam', { name: teamName }) : tr('unify.aud.teamNote')}
            </p>
          ) : (
            <div className="flex flex-col gap-1.5">
              <span className="text-meta font-medium text-fg-muted">
                {tr(channel ? 'channels.ws.main' : 'channels.dialog.project')}
              </span>
              <Select
                label={tr(channel ? 'channels.ws.main' : 'channels.dialog.project')}
                value={projectId}
                options={[
                  ...(channel && opened.projectId
                    ? []
                    : [
                        {
                          value: '',
                          label: opened.main ? folderName(opened.main) : tr('channels.dialog.noProject'),
                        },
                      ]),
                  ...projectOptions,
                ]}
                onChange={setProjectId}
                className="w-full"
              />
            </div>
          )}
          {creating && showForm && agents.length > 0 && (
            <fieldset aria-label={tr('channels.dialog.members')} className="flex flex-col gap-1.5">
              {/* 成员多时不把弹窗撑开：列表在框里滚动（约 6 行），超过 8 个可以搜（docs/ui/channel-dialog-overflow-mockup.html） */}
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-meta font-medium text-fg-muted">
                  {tr('channels.dialog.members')}
                  {members.length > 0 && (
                    <span className="ml-1.5 font-normal text-fg-faint">
                      {tr('channels.dialog.membersPicked', { n: members.length })}
                    </span>
                  )}
                </span>
                {members.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setMembers([])}
                    className="press text-meta text-accent-fg hover:underline"
                  >
                    {tr('channels.dialog.membersClear')}
                  </button>
                )}
              </div>
              {agents.length > MEMBER_SEARCH_MIN && (
                <input
                  value={memberQuery}
                  onChange={e => setMemberQuery(e.target.value)}
                  // 在搜索框里回车不提交表单（不然一回车就建好了频道）
                  onKeyDown={e => {
                    if (e.key === 'Enter') e.preventDefault()
                  }}
                  placeholder={tr('channels.dialog.membersSearch')}
                  aria-label={tr('channels.dialog.membersSearch')}
                  spellCheck={false}
                  className="h-8 rounded-md border border-line bg-subtle px-2.5 text-meta text-fg outline-none placeholder:text-fg-faint focus:border-line-strong focus:bg-surface"
                />
              )}
              <div className="flex max-h-[212px] flex-col gap-0.5 overflow-y-auto rounded-lg border border-line-card p-1 [scrollbar-width:thin]">
                {matchAgents(agents, memberQuery).length === 0 && (
                  <p className="px-1.5 py-1.5 text-meta text-fg-faint">{tr('channels.dialog.membersNoMatch')}</p>
                )}
                {matchAgents(agents, memberQuery).map(a => (
                  <label key={a.id} className="flex h-8 shrink-0 items-center gap-2 rounded-md px-1.5 hover:bg-hover">
                    <input
                      type="checkbox"
                      checked={members.includes(a.id)}
                      onChange={e =>
                        setMembers(list => (e.target.checked ? [...list, a.id] : list.filter(id => id !== a.id)))
                      }
                    />
                    <EngineIcon engine={a.engine} size={14} />
                    <span className="min-w-0 truncate text-list text-fg">{a.name}</span>
                    {a.project && <span className="ml-auto shrink-0 text-meta text-fg-faint">{a.project}</span>}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          {source && !expanded && !copying && (
            <PresetSummary
              source={source.name}
              form={form}
              agents={agents}
              deleted={deletedMembers}
              elsewhere={membersElsewhere(members, agents, projectId)}
              onExpand={() => setExpanded(true)}
            />
          )}
          <button type="submit" hidden />
        </form>
      }
    />
  )
}

// ---------------------------------------------------------------------------
// AI 成员
// ---------------------------------------------------------------------------

/** Git 副本列表（主工作树 + 副本） */
function useCopies(projectId: string): WorkspaceChoice[] {
  const [copies, setCopies] = useState<WorkspaceChoice[]>([])
  useEffect(() => {
    setCopies([])
    if (!projectId || !window.pixelsky?.machines) return
    let alive = true
    window.pixelsky.machines
      .workspaces(projectId)
      .then(list => {
        if (alive) setCopies(list.filter(w => w.projectId === projectId))
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [projectId])
  return copies
}

/**
 * 添加 AI 成员（docs/ui/channels-phase-b.md §3）：从已有成员添加，或新建一个；
 * editing 不为空时编辑这个成员（改了只影响以后派的活）。
 */
export function AgentDialog({
  channel,
  editing,
  from,
  others,
  onClose,
  onSaved,
  onCreated,
  renderPage,
  onRevert,
}: {
  /** 放在 AI 成员整页里（docs/ui/member-page.md §2.1）：不套弹窗外框，两栏摆放，保存后不关、原地刷新 */
  renderPage?: (parts: {
    profile: AgentMember
    editProfile: (name: string, avatar?: AgentAvatar) => void
    settings: ReactNode
  }) => ReactNode
  /** 整页里「撤销修改」：外面换 key 重新挂载，表单回到成员现在的设置 */
  onRevert?: () => void
  /** null：还没有频道（新建频道时新建成员），只建成员不加进任何频道 */
  channel: Channel | null
  editing: AgentConfig | null
  /** 复制这个成员（docs/ui/channel-member-row.md §3）：新建，设置都先填成它的；绑定的会话不带 */
  from?: AgentConfig
  /** 还不在这个频道里的已有成员 */
  others: readonly AgentMember[]
  onClose: () => void
  /** 保存成功之后（成员卡「打开设置再改…」用来把卡标成已改，docs/ui/channels-member-tools.md §1.3） */
  onSaved?: () => Promise<void>
  /** 新建成员后拿到它的 id（新建频道里用来顺手选上它） */
  onCreated?: (id: string) => void
}) {
  useI18n()
  const engines = useEngineState(s => s.engines)
  const currentProject = useEngineState(s => s.currentProjectId)
  const projectOptions = useProjectOptions()
  // 能当成员的引擎（docs/ui/channels-local-ai.md §3.1.0）：已就绪的在前，没登录的在后（只能用平台或自定义接口）；
  // Dot 只能在 ChatGPT 里聊天、不在项目里干活，不算
  const ready = memberEngines(engines)
  const loggedIn = (id: EngineId) => engines.find(e => e.id === id)?.status !== 'unauthenticated'
  const allMembers = useChannels(s => s.members)
  const seed = editing ?? from ?? null
  // 打开时的名字和职责：关弹窗前用它判断改没改过
  const [initial] = useState(() => ({
    name:
      editing?.name ??
      (from
        ? duplicateName(
            from.name,
            allMembers.map(m => m.name),
          )
        : ''),
    instructions: seed?.instructions ?? '',
  }))
  const [name, setName] = useState(initial.name)
  // 第一次换引擎前的几项（新引擎没有原来的模型、档位时会被换掉，原来是悄悄改的）：之后一直和它比，换回那个引擎就放回去
  const [engineNote, setEngineNote] = useState<{
    engine: EngineId
    source: SourceKey
    model: string
    permission: PermissionMode | ''
    effort: Effort | ''
  } | null>(null)
  const [engine, setEngine] = useState<EngineId>(seed?.engine ?? ready[0]?.id ?? 'claude')
  const firstProject = channel?.projectId ?? currentProject ?? projectOptions.find(o => !o.disabled)?.value ?? ''
  const [projectId, setProjectId] = useState(seed?.projectId ?? firstProject)
  const [copyId, setCopyId] = useState<string>(seed?.copyId ?? '')
  const [copyPerTask, setCopyPerTask] = useState(seed?.copyPerTask === true)
  // 同一目录有活在做时（docs/multica-learn.md §11.2）
  const [sameDir, setSameDir] = useState<SameDirPolicy>(seed?.sameDir ?? 'queue')
  // 在哪干活：跟着频道的主目录，或固定在选的目录
  const [pinDir, setPinDir] = useState(seed?.pinDir === true)
  const [model, setModel] = useState<string>(seed?.settings.model ?? '')
  const [source, setSource] = useState<SourceKey>(sourceKeyOf(seed?.settings))
  const [binding, setBinding] = useState(seed?.settings.subscription ?? null)
  // 平台线路：记的是用户选的那条，实际用哪条按模型对齐（resolveRoute）
  const [groupId, setGroupId] = useState<string | null>(seed?.settings.platform?.groupId ?? null)
  const [permission, setPermission] = useState<PermissionMode | ''>(seed?.settings.permissionMode ?? '')
  // 推理强度那几项（docs/ui/channels-pipeline.md 第 19 项）：'' / follow = 跟随引擎设置里的默认
  const [effort, setEffort] = useState<Effort | ''>(seed?.settings.effort ?? '')
  const [fast, setFast] = useState<Toggle>(toggleOf(seed?.settings.fast))
  const [ultracode, setUltracode] = useState<Toggle>(toggleOf(seed?.settings.ultracode))
  const engineConfig = useEngineState(s => s.config)
  const engineDefaults = useEngineState(s => s.defaults)
  const [instructions, setInstructions] = useState(seed?.instructions ?? '')
  const [avatar, setAvatar] = useState<AgentAvatar | null>(() => (seed ? (seed.avatar ?? null) : null))
  const [mode, setMode] = useState<AgentConfig['mode']>(seed?.mode ?? 'per-task')
  const [tools, setTools] = useState<AgentConfig['tools']>(seed?.tools ?? null)
  // 花费守则（docs/ui/member-page.md §2.3）：只在整页里改；弹窗编辑原样带上
  const [limits, setLimits] = useState<AgentLimits | undefined>(seed?.limits)
  const [activeTplId, setActiveTplId] = useState<string | null>(null)
  const [lastTplName, setLastTplName] = useState('')
  const [lastTplText, setLastTplText] = useState('')
  const [savingTpl, setSavingTpl] = useState(false)
  const [managingTpl, setManagingTpl] = useState<{ open: boolean; id?: string | null }>({ open: false })
  // 一句话建成员（docs/ui/channels-member-quickstart-memory.md §A）：AI 填过的字段 → 为什么；用户改了这个字段就去掉
  const [ai, setAi] = useState<Partial<Record<MemberDraftField, string>>>({})
  const [drafted, setDrafted] = useState(false)
  const [advancedOpen, setAdvanced] = useState(!!editing)
  const page = !!renderPage
  const advanced = page || advancedOpen
  const unmark = (...keys: MemberDraftField[]) => {
    // 自己重新选了来源、模型、档位、权限：换引擎的那句说明不用再留着
    if (keys.some(k => k === 'source' || k === 'model' || k === 'effort' || k === 'permission')) setEngineNote(null)
    setAi(a => {
      if (!keys.some(k => k in a)) return a
      const next = { ...a }
      for (const k of keys) delete next[k]
      return next
    })
  }
  // 名字和职责说明（最长 2000 字）是自己打的字、AI 填过表：改过就先问再关
  // 团队活由谁接（docs/multica-learn.md §11.7）：成员所在机器设为执行机时才有；null = 没改
  const runners = useRunners(editing ? 'member' : null)
  const runner = editing ? runners.list.find(r => r.runnerId && r.machineId === machineOf(projectId)) : undefined
  const runnerEngine = engine === 'claude' || engine === 'codex'
  const boundRunner = !!(editing && runner?.members.includes(editing.id))
  const [onRunner, setOnRunner] = useState<boolean | null>(null)
  const runnerChoice = onRunner ?? boundRunner
  const runnerMachine = useMachines().machines.find(m => m.id === runner?.machineId)?.name ?? ''
  const dirty =
    drafted ||
    binding?.id !== seed?.settings.subscription?.id ||
    name !== initial.name ||
    instructions !== initial.instructions ||
    JSON.stringify(avatar) !== JSON.stringify(seed?.avatar ?? null) ||
    (onRunner !== null && onRunner !== boundRunner)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 分「已有成员 / 已有会话 / 新建成员」三块（docs/ui/import-collab.md 第 5 项 ②b）：只在本机频道新建成员时
  const tabbed = !editing && !from && channel?.scope === 'local'
  const toast = useToast()
  const engineSessions = useEngineState(s => s.sessions)
  const engineProjects = useEngineState(s => s.projects)
  const [tab, setTab] = useState<'member' | 'session' | 'new'>(() =>
    tabbed
      ? firstTab(
          sessionCandidates({
            sessions: engineSessions,
            projects: engineProjects,
            members: allMembers,
            channel,
            projectId: null,
            query: '',
          }).list.some(c => !pickBlocked(c)),
          others.length > 0,
        )
      : 'new',
  )
  const [picked, setPicked] = useState<SessionCandidate | null>(null)
  const [pickName, setPickName] = useState('')
  const [pickRole, setPickRole] = useState('')
  // 已是别的频道里的成员：用同一个成员、同一个名字，不再问
  const pickBound = picked?.tag?.kind === 'bound'
  const canJoin = !!picked && (pickBound || !!pickName.trim())
  const copies = useCopies(projectId)
  const platform = usePlatformCatalog()
  const { providers } = useProviders()
  const sourceCtx: SourceContext = { email: platform.email, groups: platform.groups, providers }
  const canBind = !editing?.bound && machineOf(projectId) === 'local'
  const accountEngine = canBind && source === 'self' && (engine === 'codex' || engine === 'claude') ? engine : undefined
  const accounts = useAccounts(accountEngine)
  const subscription = accountEngine && binding?.engine === accountEngine ? binding : null
  const catalog = useEngineCatalog(engine, true, subscription?.id)
  const ownModels = (catalog?.models ?? []).map(m => ({ id: m.id, label: m.label }))
  const selectedAccount = accounts?.accounts.find(a => a.id === subscription?.id)
  const invalidBinding = !!subscription && !!accounts && (!selectedAccount || selectedAccount.status === 'expired')
  const engineLoggedIn = loggedIn(engine) || (!!selectedAccount && selectedAccount.status !== 'expired')
  const engineName = engines.find(e => e.id === engine)?.name ?? engine
  // 没登录的引擎用不了自有账号：新建时换成平台或第一个能用的自定义接口。平台目录、接口列表是后加载的，加载出来再换；
  // 引擎下面写着它没登录、只能用平台或自定义接口。编辑已有成员不自动改，只提示
  // 登录了像素星空就等平台目录加载完（或出错）再换，免得先换成自定义接口、错过平台
  const platformKnown = !platform.email || platform.loaded || !!platform.error
  const autoSource =
    !editing && !subscription && !engineLoggedIn && source === 'self' && platformKnown
      ? usableSource(engine, 'self', sourceCtx, false)
      : null
  const autoModel = autoSource ? modelForSource(engine, autoSource, '', sourceCtx, []) : ''
  useEffect(() => {
    if (!autoSource) return
    setSource(autoSource)
    setModel(autoModel)
    // 换过之后来源不再是自有账号，autoSource 变回 null，不会反复换
  }, [autoSource, autoModel])
  /** 换执行者：权限退回这个引擎有的、记下换之前的设置（换回去时放回原样） */
  const changeEngine = (v: EngineId): void => {
    const before = engineNote ?? { engine, source, model, permission, effort: effortValue }
    setEngine(v)
    if (v === before.engine) {
      setPermission(before.permission)
      setEngineNote(null)
      return
    }
    setEngineNote(before)
    if (permission && !engines.find(e => e.id === v)?.caps.permissionModes.includes(permission)) setPermission('')
  }
  // 平台线路：用户选的那条，实际按模型对齐（在模型菜单的线路子页里换）
  const routeId = source === 'platform' ? resolveRoute(engine, platform.groups, groupId, model).groupId : null
  const pickGroup = (id: string): void => {
    const next = pickRoute(engine, platform.groups, id, model)
    if (!next) return
    if (next.model !== model) unmark('model')
    setGroupId(next.groupId)
    setModel(next.model)
  }
  // 模型选择复用输入框的模型菜单（docs/ui/channel-workspace.md §4）：选了直接写回对话框，不碰新对话的默认
  const [modelMenu, setModelMenu] = useState(false)
  const pickChoice = (c: ChannelChoice): void => {
    const next = memberOfChoice(c)
    if (c.subscription !== undefined) setBinding(c.subscription)
    if (next.engine !== engine) changeEngine(next.engine)
    unmark('engine', 'source', 'model')
    setSource(next.source)
    setModel(next.model)
    setModelMenu(false)
  }
  const memberSource = memberSourceController({
    engine,
    subscription: canBind ? subscription : undefined,
    source,
    model,
    groupId: routeId,
    engines,
    onChoice: pickChoice,
    onGroup: pickGroup,
  })
  // 推理强度那几项按执行者能力显示（和会话里的菜单同一套：模型目录里的档位优先，没有就用引擎能力表）
  const caps = engines.find(e => e.id === engine)?.caps
  // Persistent 只对一个会话，不给频道成员（docs/ui/persistent-effort.md）
  const efforts = defaultableEfforts(
    (model && catalog?.models?.find(m => m.id === model)?.efforts) || caps?.efforts || [],
  )
  // 换了执行者或模型、原来的档位不在了：退回跟随默认；引擎还没加载出能力表时原样保留
  const effortValue: Effort | '' = effort && (!caps || efforts.includes(effort)) ? effort : ''
  const hasFast = caps ? caps.fast : true
  const hasUltracode = caps ? caps.ultracode : true
  const panelDefaults = effortDefaultsFor(engineConfig, engineDefaults, engine)
  // 换引擎后和换之前不一样的几项（docs/ui/channel-member-row.md §3）
  const reset = engineResetFields(engineNote, { source, model, permission, effort: effortValue })
  const resetNames = (['source', 'model', 'permission', 'effort'] as const)
    .filter(k => reset[k])
    .map(k => tr(`channels.agent.${k}`))
  const draftCtx = (): DraftContext => ({
    ready: ready.map(e => ({ id: e.id, name: e.name, loggedIn: e.status === 'ready', caps: e.caps })),
    engine,
    source,
    model,
    groupId,
    ownModels,
    sourceCtx,
    names: allMembers.filter(m => m.kind === 'agent' && m.mine !== false && !m.teamAgentId).map(m => m.name),
  })
  const applyAi = (draft: AiMemberDraft): number => {
    const { values: v, fields } = applyDraft(draft, draftCtx())
    if (!Object.keys(fields).length) return 0
    if (v.name !== undefined) setName(v.name)
    if (v.engine) setEngine(v.engine)
    if (v.source) {
      setSource(v.source)
      setModel(v.model ?? '')
      setGroupId(v.groupId ?? null)
    }
    if (v.permission) setPermission(v.permission)
    if (v.effort) setEffort(v.effort)
    if (v.fast !== undefined) setFast(v.fast ? 'on' : 'off')
    if (v.ultracode !== undefined) setUltracode(v.ultracode ? 'on' : 'off')
    if (v.instructions) setInstructions(v.instructions)
    if (v.mode) setMode(v.mode)
    const count = Object.keys(fields).length
    // 合进原来的标记：这次没碰的字段还是上次 AI 填的；来源、模型被换掉但这次没标的，旧标记去掉
    setAi(a => {
      const next = { ...a, ...fields }
      if (v.source && !('source' in fields)) delete next.source
      if (v.source && !('model' in fields)) delete next.model
      return next
    })
    setDrafted(true)
    return count
  }
  const fill = useQuickFill(() => memberDraftContext(draftCtx(), PROMPT_CONTEXT_LIMIT), applyAi)
  const applyTemplate = (rawTpl: MemberTemplate) => {
    const tpl = resolveMemberTemplate(rawTpl)
    setActiveTplId(tpl.id)
    const nextName = tpl.memberName?.trim() || tpl.label
    if (nextName && (!name.trim() || name === lastTplName)) {
      setName(nextName)
      setLastTplName(nextName)
    }
    if (tpl.avatar !== undefined) setAvatar(tpl.avatar ?? null)
    // 模板没带说明（保存时没勾「名字、头像和职责」）：自己写的留着，只清掉上一个模板填的
    if (tpl.instructions.trim() || (lastTplText && instructions === lastTplText)) {
      setInstructions(tpl.instructions)
      setLastTplText(tpl.instructions)
    }
    const targetEngine = tpl.engine && ready.some(e => e.id === tpl.engine) ? tpl.engine : engine
    if (targetEngine !== engine) changeEngine(targetEngine)
    const targetCaps = engines.find(e => e.id === targetEngine)?.caps
    if (tpl.engine && targetEngine === tpl.engine) {
      const targetLoggedIn = loggedIn(targetEngine)
      const nextSource = usableSource(targetEngine, tpl.source || source, sourceCtx, targetLoggedIn) ?? source
      const own = targetEngine === engine ? ownModels : []
      const nextModel = modelForSource(targetEngine, nextSource, tpl.model ?? '', sourceCtx, own)
      setSource(nextSource)
      setModel(nextModel)
      setGroupId(nextSource === 'platform' ? (tpl.groupId ?? groupId) : null)
    }
    if (tpl.effort !== undefined) {
      setEffort(!tpl.effort || !targetCaps || targetCaps.efforts.includes(tpl.effort) ? tpl.effort : '')
    }
    if (tpl.permission !== undefined) {
      setPermission(
        !tpl.permission || !targetCaps || targetCaps.permissionModes.includes(tpl.permission) ? tpl.permission : '',
      )
    }
    if (tpl.fast) setFast(tpl.fast)
    if (tpl.ultracode) setUltracode(tpl.ultracode)
    if (tpl.mode) setMode(tpl.mode)
    if (tpl.tools !== undefined) setTools(tpl.tools)
    unmark('name', 'instructions', 'engine', 'source', 'model', 'effort', 'permission', 'fast', 'ultracode', 'mode')
  }
  const resetBlank = () => {
    setActiveTplId(null)
    setLastTplName('')
    setLastTplText('')
    setName(initial.name)
    setInstructions(initial.instructions)
    setAvatar(seed ? (seed.avatar ?? null) : null)
    setBinding(seed?.settings.subscription ?? null)
    setEffort(seed?.settings.effort ?? '')
    setPermission(seed?.settings.permissionMode ?? '')
    setFast(toggleOf(seed?.settings.fast))
    setUltracode(toggleOf(seed?.settings.ultracode))
    setMode(seed?.mode ?? 'per-task')
    setTools(seed?.tools ?? null)
  }
  const canSave =
    !invalidBinding &&
    !!name.trim() &&
    !!projectId &&
    (ready.some(e => e.id === engine) || !!editing) &&
    (source === 'self' || !!model) &&
    // 没登录的引擎配自有账号：新建不让存（派活必失败）；编辑时只提示，可能只是改职责说明
    (source !== 'self' || engineLoggedIn || !!editing)

  const run = (fn: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    setError(null)
    fn().then(
      page
        ? () => {
            setBusy(false)
            toast(tr('channels.memberPage.saved', { name: name.trim() }))
            onRevert?.()
          }
        : onClose,
      e => {
        setError(errorText(e))
        setBusy(false)
      },
    )
  }
  const submit = () => {
    if (!canSave) return
    // async：来源不能用时 settingsForSource 抛的错也走 run 的错误提示
    run(async () => {
      const savedId = await channelActions.saveMember(editing ? null : (channel?.id ?? null), {
        ...(editing ? { id: editing.id } : {}),
        name,
        engine,
        projectId,
        copyId: copyId || null,
        settings: {
          ...settingsForSource(engine, source, model, sourceCtx, routeId),
          ...(subscription ? { subscription } : {}),
          ...(effortValue ? { effort: effortValue } : {}),
          ...(hasFast && toggleValue(fast) !== undefined ? { fast: toggleValue(fast) } : {}),
          ...(hasUltracode && toggleValue(ultracode) !== undefined ? { ultracode: toggleValue(ultracode) } : {}),
          ...(permission ? { permissionMode: permission } : {}),
        },
        instructions,
        mode,
        tools,
        ...(limits ? { limits } : {}),
        // 编辑、复制沿用原来的头像；用户选过或模板带了就存它，否则新建按名字给一个默认的
        avatar: avatar ?? (seed ? (seed.avatar ?? null) : defaultAvatar(name.replace(/\s+/g, ' ').trim())),
        ...(copyPerTask && mode === 'per-task' && !copyId && machineOf(projectId) === 'local'
          ? { copyPerTask: true }
          : {}),
        ...(sameDir !== 'queue' ? { sameDir } : {}),
        ...(pinDir ? { pinDir: true } : {}),
      })
      // 存好设置再改由谁接：换成别的引擎的不再由执行机接
      const wantRunner = runnerChoice && runnerEngine && !!runner
      // 换到别的机器上的成员：原来那台执行机不再接它
      const boundAny = !!editing && runners.list.some(r => r.members.includes(editing.id))
      if (editing && (wantRunner ? !boundRunner : boundAny))
        await window.pixelsky!.channels.bindRunner(editing.id, wantRunner)
      if (!editing) onCreated?.(savedId)
      await onSaved?.()
    })
  }

  const pick = (c: SessionCandidate) => {
    setPicked(c)
    // 名字默认取会话标题前 20 个字（和侧栏「加入频道…」一样）；换一个会话时，没改过的名字跟着换
    if (!picked || pickName === picked.title.slice(0, 20)) setPickName(c.title.slice(0, 20))
  }
  const join = () => {
    if (!picked || !canJoin || !channel) return
    const shown = pickBound ? picked.tag!.name : pickName.trim()
    run(async () => {
      await channelActions.joinSession({
        sessionId: picked.id,
        channelId: channel.id,
        name: pickName,
        instructions: pickRole,
      })
      toast(tr('channels.join.done', { channel: channel.name, name: shown }))
    })
  }
  const onSession = tabbed && tab === 'session'
  const onNew = !tabbed || tab === 'new'
  const fastValue = hasFast && caps?.fast ? (toggleValue(fast) ?? null) : undefined
  const ultraValue = hasUltracode && caps?.ultracode ? (toggleValue(ultracode) ?? null) : undefined
  const permModes = PERMISSION_MODES.filter(
    m => engines.find(e => e.id === engine)?.caps.permissionModes.includes(m) ?? m !== 'auto',
  )
  const resolvedAvatar = avatar ?? defaultAvatar((name || '?').replace(/\s+/g, ' ').trim())
  const avatarPreview: AgentMember = {
    kind: 'agent',
    id: editing?.id ?? 'new',
    name: name || '?',
    engine,
    model: model || null,
    machineId: 'local',
    avatar: resolvedAvatar,
  } as AgentMember
  const confirmLabel = tr(editing ? 'channels.dialog.save' : onSession ? 'channels.join.confirm' : 'channels.agent.add')
  const confirmDisabled = busy || (onSession ? !canJoin : !canSave || fill.running)
  const advancedSum = [
    tr(mode === 'shared' ? 'channels.agent.mode.shared' : 'channels.agent.mode.perTask'),
    copyPerTask && mode === 'per-task' && !copyId && machineOf(projectId) === 'local'
      ? tr('channels.land.copyPerTask')
      : tr(`channels.agent.sameDir.${sameDir}`),
    tools ? tr('channels.agent.toolsOnly') : tr('channels.agent.toolsFollow'),
  ].join(' · ')
  const dutyField = (
    <textarea
      value={instructions}
      maxLength={2000}
      rows={2}
      data-member-duty=""
      aria-label={tr('channels.agent.instructions')}
      placeholder={tr('channels.agent.dutyPlaceholder')}
      onChange={e => {
        setInstructions(e.target.value)
        unmark('instructions')
      }}
      className={
        page
          ? 'member-duty field-sizing-content w-full min-w-0 resize-none rounded-md border border-line-composer px-3 py-2.5 text-ui leading-relaxed text-fg-secondary outline-none placeholder:text-fg-muted focus:border-accent-line focus:ring-2 focus:ring-composer-ring'
          : 'min-h-[42px] min-w-0 flex-1 resize-none bg-transparent pt-0.5 text-ui leading-relaxed text-fg-secondary outline-none placeholder:text-fg-faint'
      }
    />
  )
  const effortPicker = (
    <EffortPicker
      engine={engine}
      efforts={efforts}
      value={effortValue}
      onChange={v => {
        setEffort(v)
        unmark('effort')
      }}
      defaults={{
        effort: panelDefaults.effort,
        fast: panelDefaults.fast,
        ultracode: panelDefaults.ultracode,
      }}
      fast={fastValue}
      ultracode={ultraValue}
      onFast={on => {
        setFast(on === null ? 'follow' : on ? 'on' : 'off')
        unmark('fast')
      }}
      onUltracode={on => {
        setUltracode(on === null ? 'follow' : on ? 'on' : 'off')
        unmark('ultracode')
      }}
    />
  )
  const permissionPicker = (
    <PermissionPicker
      value={permission}
      modes={permModes}
      defaultMode={engineDefaults?.permissionMode ?? null}
      onChange={v => {
        setPermission(v)
        unmark('permission')
      }}
    />
  )
  const fullWarning = permission === 'full' && <p className="text-meta text-warn">{tr('channels.agent.fullWarning')}</p>
  const toolsField = !editing?.bound && (
    <MemberTools page={page} engine={engine} projectId={projectId} value={tools ?? null} onChange={setTools} />
  )
  /** 名片和配置表：弹窗、整页共用 */
  const formEl = () => (
    <form
      hidden={!onNew}
      inert={fill.running}
      className={cn('flex flex-col', !page && 'px-4 pt-3 pb-2', fill.running && 'opacity-60')}
      onSubmit={e => {
        e.preventDefault()
        submit()
      }}
    >
      {page ? (
        <>
          <h3 className="member-section-title">
            <SlidersHorizontal />
            {tr('channels.memberPage.basic')}
          </h3>
          <label className="mt-4 mb-1.5 flex flex-col gap-2">
            <span className="flex items-center justify-between text-ui text-fg">
              {tr('channels.memberPage.duty')}
              <span className="text-label text-fg-muted tabular-nums">{instructions.length} / 2000</span>
            </span>
            {dutyField}
          </label>
        </>
      ) : (
        <div className="flex items-start gap-3">
          <AvatarEditorButton
            member={avatarPreview}
            size={40}
            value={resolvedAvatar}
            layer="dialog"
            onChange={next => setAvatar(next)}
          />
          <div className="flex min-w-0 flex-1 flex-col">
            <input
              value={name}
              maxLength={40}
              data-member-name=""
              aria-label={tr('channels.agent.name')}
              placeholder={tr('channels.agent.namePlaceholder')}
              onChange={e => {
                setName(e.target.value)
                unmark('name')
              }}
              className="bg-transparent py-0.5 text-[18px] leading-tight font-semibold text-fg outline-none placeholder:font-medium placeholder:text-fg-faint"
            />
            <div className="flex items-start gap-2">
              {dutyField}
              {!editing && !from && <QuickFillButton fill={fill} text={instructions} />}
            </div>
          </div>
        </div>
      )}
      {!editing && !from && (
        <MemberTemplateStrip
          activeId={activeTplId}
          onApply={applyTemplate}
          onEdit={id => setManagingTpl({ open: true, id })}
          onBlank={resetBlank}
          onSaveCurrent={() => setSavingTpl(true)}
          onManage={() => setManagingTpl({ open: true, id: activeTplId })}
        />
      )}
      {fill.note && (
        <p
          role={fill.failed ? 'alert' : undefined}
          className={cn('mt-1 ml-[52px] text-meta', fill.failed ? 'text-danger' : 'text-ultracode')}
        >
          {fill.note}
        </p>
      )}
      <AiFilled field={tr('channels.agent.name')} reason={ai.name} />
      <AiFilled field={tr('channels.agent.instructions')} reason={ai.instructions} />

      {/* 配置表 */}
      <div className={page ? 'member-fields' : 'mt-3 rounded-lg border border-line'}>
        <CfgRow
          label={tr('channels.agent.model')}
          below={
            <>
              {!editing && ready.length > 0 && !ready.some(e => e.id === engine) && (
                <p data-engine-gone className="text-meta text-warn">
                  {tr('channels.agent.engineGone', {
                    engine: engines.find(e => e.id === engine)?.name ?? engine,
                  })}
                </p>
              )}
              {!engineLoggedIn && (
                <p data-engine-login className={cn('text-meta', source === 'self' ? 'text-warn' : 'text-fg-muted')}>
                  {tr(source === 'self' ? 'channels.agent.unauthBlocked' : 'channels.agent.unauthNote', {
                    engine: engineName,
                  })}
                </p>
              )}
              {resetNames.length > 0 && (
                <p data-engine-reset className="text-meta text-warn">
                  {tr('channels.agent.engineReset', {
                    engine: engineName,
                    fields: resetNames.join(tr('channels.composer.nameSep')),
                  })}
                </p>
              )}
              <AiFilled field={tr('channels.agent.engine')} reason={ai.engine} />
              <AiFilled field={tr('channels.agent.model')} reason={ai.model ?? ai.source} />
            </>
          }
        >
          {ready.length ? (
            <div
              data-member-model=""
              className="flex h-8 w-full min-w-0 items-center rounded-md border border-line bg-surface"
            >
              <ModelSourceMenu
                embedded
                live={memberSource}
                open={modelMenu}
                onOpenChange={setModelMenu}
                onRequestChoice={pickChoice}
              />
            </div>
          ) : (
            <p className="text-meta text-warn">{tr('channels.agent.noEngine')}</p>
          )}
        </CfgRow>
        {page ? (
          <>
            <CfgRow label={tr('channels.agent.effort')}>{effortPicker}</CfgRow>
            <CfgRow label={tr('channels.agent.permission')} below={fullWarning}>
              {permissionPicker}
            </CfgRow>
          </>
        ) : (
          <CfgRow
            label={tr('channels.agent.effortPerm')}
            below={
              <>
                <AiFilled field={tr('channels.agent.effort')} reason={ai.effort} />
                <AiFilled field={tr('channels.agent.permission')} reason={ai.permission} />
                {fullWarning}
              </>
            }
          >
            <div className="grid w-full grid-cols-2 gap-2">
              {effortPicker}
              {permissionPicker}
            </div>
          </CfgRow>
        )}
        <CfgRow label={tr('channels.agent.project')}>
          {projectOptions.length ? (
            <FolderPicker
              projects={projectOptions}
              projectId={projectId}
              onProject={setProjectId}
              copies={copies.filter(c => c.copyId).map(c => ({ copyId: c.copyId!, name: c.name, branch: c.branch }))}
              copyId={copyId}
              onCopy={setCopyId}
            />
          ) : (
            <p className="text-meta text-warn">{tr('channels.agent.noProjects')}</p>
          )}
        </CfgRow>
      </div>
      <button type="submit" hidden />
    </form>
  )
  const modeField = (
    <Segmented
      label={tr('channels.agent.mode')}
      value={mode}
      options={[
        { value: 'per-task', label: tr('channels.agent.mode.perTask') },
        { value: 'shared', label: tr('channels.agent.mode.shared') },
      ]}
      onChange={v => {
        setMode(v)
        unmark('mode')
      }}
    />
  )
  const dirName = projectOptions.find(option => option.value === projectId)?.label
  /** 高级：工作方式、Git 副本、同目录、执行机、工具（整页里一直展开） */
  const advancedEl = () => (
    <div className={page ? 'member-work' : 'flex flex-col gap-3 px-4 pb-3'}>
      {page ? (
        <>
          <h3 className="member-section-title">
            <Workflow />
            {tr('channels.agent.mode')}
          </h3>
          <div className="member-session">
            {modeField}
            <p className="mt-2.5 text-meta text-fg-muted">{tr(`channels.memberPage.${mode}`)}</p>
          </div>
        </>
      ) : (
        <div className="flex items-center gap-3">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-list text-fg">{tr('channels.agent.mode')}</span>
            <span className="text-meta text-fg-muted">{tr('channels.agent.modeHint')}</span>
          </span>
          {modeField}
        </div>
      )}
      <AiFilled field={tr('channels.agent.mode')} reason={ai.mode} />
      {mode === 'per-task' && !copyId && machineOf(projectId) === 'local' && (
        <label className="flex items-center gap-3">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-list text-fg">{tr('channels.land.copyPerTask')}</span>
            <span className="text-meta text-fg-muted">{tr('channels.land.copyPerTaskHint')}</span>
          </span>
          <Switch size="sm" checked={copyPerTask} label={tr('channels.land.copyPerTask')} onChange={setCopyPerTask} />
        </label>
      )}
      {!(copyPerTask && mode === 'per-task' && !copyId && machineOf(projectId) === 'local') && (
        <div className="flex items-center gap-3">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-list text-fg">{tr('channels.agent.sameDir')}</span>
            <span className="text-meta text-fg-muted">
              {page ? tr(`channels.memberPage.${sameDir}`) : tr('channels.agent.sameDirHint')}
            </span>
          </span>
          <Select
            label={tr('channels.agent.sameDir')}
            value={sameDir}
            options={(['queue', 'copy', 'together'] as const).map(v => ({
              value: v,
              label: tr(`channels.agent.sameDir.${v}`),
            }))}
            onChange={v => setSameDir(v as SameDirPolicy)}
            className="h-8 w-auto"
            fitContent
          />
        </div>
      )}
      {!copyId && machineOf(projectId) === 'local' && !seed?.bound && (
        <div className="flex items-center gap-3">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-list text-fg">{tr('channels.agent.workDir')}</span>
            <span className="text-meta text-fg-muted">
              {page && dirName
                ? tr(pinDir ? 'channels.memberPage.pin' : 'channels.memberPage.follow', { folder: dirName })
                : tr('channels.agent.workDirHint')}
            </span>
          </span>
          <Select
            label={tr('channels.agent.workDir')}
            value={pinDir ? 'pin' : 'follow'}
            options={(['follow', 'pin'] as const).map(v => ({
              value: v,
              label: tr(`channels.agent.workDir.${v}`),
            }))}
            onChange={v => setPinDir(v === 'pin')}
            className="h-8 w-auto"
            fitContent
          />
        </div>
      )}
      {editing && runner && runnerEngine && (
        <div className="flex items-center gap-3">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-list text-fg">{tr('runner.member.label')}</span>
            <span className="text-meta text-fg-muted">{tr('runner.member.hint')}</span>
          </span>
          <Select
            label={tr('runner.member.label')}
            value={runnerChoice ? 'runner' : 'desktop'}
            options={[
              { value: 'desktop', label: tr('runner.member.desktop') },
              { value: 'runner', label: tr('runner.member.runner', { name: runnerMachine }) },
            ]}
            onChange={v => setOnRunner(v === 'runner')}
            className="h-8 w-auto"
            fitContent
          />
        </div>
      )}
      {!page && toolsField}
    </div>
  )

  // 整页里数改了几处（和打开时比）：等主进程推来的线路、能力表不算，比的是用户自己选的值
  const pageSnap: Record<string, unknown> = {
    name,
    instructions,
    avatar,
    engine,
    projectId,
    copyId,
    copyPerTask,
    sameDir,
    pinDir,
    model,
    source,
    subscription,
    groupId,
    permission,
    effort,
    fast,
    ultracode,
    mode,
    tools,
    limits: limits ?? null,
    // 只比自己点过的（执行机列表是后加载的，绑没绑定会在打开后才变）
    runner: onRunner === null || onRunner === boundRunner ? null : onRunner,
  }
  const [pageOrigin] = useState(() => JSON.stringify(pageSnap))
  const changedCount = page
    ? Object.keys(pageSnap).filter(
        k => JSON.stringify(pageSnap[k]) !== JSON.stringify((JSON.parse(pageOrigin) as Record<string, unknown>)[k]),
      ).length
    : 0
  useEffect(() => {
    if (!page) return
    channelActions.setMemberDirty(changedCount > 0)
  }, [page, changedCount])
  useEffect(() => (page ? () => channelActions.setMemberDirty(false) : undefined), [page])
  const leaveAsk = useChannels(s => (page ? s.memberLeave : null))

  if (renderPage) {
    const block = limitBlock(machineOf(projectId), engine, source === 'platform')
    const platformModel =
      block === 'noCost' && sourceCtx.email && ready.some(e => e.id === engine)
        ? modelForSource(engine, 'platform', model, sourceCtx, ownModels)
        : ''
    // 绑定已有会话的成员没有工具卡，守则放到工作方式下面。
    const budgetCard = (
      <section className="member-panel member-budget">
        <MemberLimitsCard
          value={limits}
          onChange={setLimits}
          engine={engine}
          block={block}
          onSwitchPlatform={
            platformModel
              ? () => pickChoice({ engine, channel: 'platform', model: platformModel, providerId: null })
              : undefined
          }
        />
      </section>
    )
    // 收起守则和工具时两排对齐，展开时各栏按内容独立排列。
    const pairRows = block && !editing?.bound && !tools && mode === 'shared' && !copyId && !instructions.includes('\n')
    return renderPage({
      profile: avatarPreview,
      editProfile: (nextName, nextAvatar) => {
        setName(nextName)
        if (nextAvatar) setAvatar(nextAvatar)
      },
      settings: (
        <div data-member-form="" className="flex flex-col gap-5 pb-10">
          <div className={cn('member-grid', pairRows && 'member-grid-paired')}>
            <div className="member-stack">
              <section className="member-panel member-basic">{formEl()}</section>
              {toolsField && budgetCard}
            </div>
            <div className="member-stack">
              <section className="member-panel member-behavior">{advancedEl()}</section>
              {toolsField ? <section className="member-panel">{toolsField}</section> : budgetCard}
            </div>
          </div>
          {error && (
            <p role="alert" className="text-meta break-words text-danger">
              {error}
            </p>
          )}
          {(changedCount > 0 || leaveAsk) && (
            <div
              data-member-unsaved=""
              className="pop-in sticky bottom-3 z-10 mx-auto flex max-w-full items-center gap-3 rounded-xl border border-line-card bg-popover py-1.5 pr-1.5 pl-4 text-ui shadow-menu"
            >
              <span className="min-w-0 truncate text-fg-secondary">
                {leaveAsk ? tr('channels.memberPage.leaveAsk') : tr('channels.memberPage.unsaved', { n: changedCount })}
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => (leaveAsk ? channelActions.answerMemberLeave(true) : onRevert?.())}
                className="press h-8 shrink-0 rounded-md px-3 text-ui text-fg-muted hover:bg-hover hover:text-fg disabled:opacity-50"
              >
                {tr(leaveAsk ? 'channels.memberPage.discardLeave' : 'channels.memberPage.revert')}
              </button>
              {leaveAsk ? (
                <button
                  type="button"
                  onClick={() => channelActions.answerMemberLeave(false)}
                  className="press h-8 shrink-0 rounded-md bg-primary px-3.5 text-ui font-medium text-primary-fg"
                >
                  {tr('channels.memberPage.stay')}
                </button>
              ) : (
                <button
                  type="button"
                  data-member-submit=""
                  disabled={busy || !canSave || changedCount === 0}
                  onClick={submit}
                  className="press h-8 shrink-0 rounded-md bg-primary px-3.5 text-ui font-medium text-primary-fg disabled:opacity-50"
                >
                  {tr('channels.dialog.save')}
                </button>
              )}
            </div>
          )}
        </div>
      ),
    })
  }
  return (
    <FormShell
      label={editing ? tr('channels.agent.editTitle', { name: editing.name }) : tr('channels.agent.addTitle')}
      dirty={dirty || !!pickRole.trim()}
      busy={busy}
      onClose={onClose}
    >
      <div
        className="flex min-h-0 flex-col"
        onKeyDown={e => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !confirmDisabled && !(tabbed && tab === 'member')) {
            e.preventDefault()
            if (onSession) join()
            else submit()
          }
        }}
      >
        {/* 顶行：频道 › 添加 AI 成员 ……… 新建 / 已有成员 / 从会话 ✕ */}
        <div className="flex items-center gap-1.5 pt-3 pr-3 pl-4 text-list text-fg-muted">
          {channel && (
            <>
              <span className="flex h-6 max-w-[160px] items-center truncate rounded-md border border-line px-2 font-medium text-fg-secondary">
                # {channel.name}
              </span>
              <span className="text-fg-faint">›</span>
            </>
          )}
          <span className="truncate">
            {editing ? tr('channels.agent.editTitle', { name: editing.name }) : tr('channels.agent.addTitle')}
          </span>
          <span className="flex-1" />
          {tabbed && (
            <span
              role="tablist"
              aria-label={tr('channels.agent.tabs')}
              className="flex shrink-0 gap-0.5 rounded-md bg-subtle p-0.5"
            >
              {(
                [
                  { value: 'new' as const, label: tr('channels.agent.tab.new') },
                  ...(others.length ? [{ value: 'member' as const, label: tr('channels.agent.tab.member') }] : []),
                  { value: 'session' as const, label: tr('channels.agent.tab.session') },
                ] as const
              ).map(o => (
                <button
                  key={o.value}
                  type="button"
                  role="tab"
                  aria-selected={tab === o.value}
                  onClick={() => {
                    setTab(o.value)
                    setError(null)
                  }}
                  className={cn(
                    'rounded px-2.5 py-0.5 text-meta whitespace-nowrap',
                    tab === o.value ? 'bg-surface font-medium text-fg shadow-sm' : 'text-fg-muted hover:text-fg',
                  )}
                >
                  {o.label}
                </button>
              ))}
            </span>
          )}
          {!editing && !from && onNew && (
            <MemberTemplateMenuButton
              activeId={activeTplId}
              onApply={applyTemplate}
              onBlank={resetBlank}
              onSaveCurrent={() => setSavingTpl(true)}
              onManage={() => setManagingTpl({ open: true, id: activeTplId })}
            />
          )}
          <CloseButton onClick={onClose} />
        </div>

        <div className="flex min-h-0 flex-col overflow-y-auto [scrollbar-width:thin]">
          {from && (
            <p data-copied-from className="mx-4 mt-3 rounded-md bg-accent-soft px-2.5 py-2 text-meta text-fg-secondary">
              {tr('channels.agent.copiedFrom', { name: from.name })}
            </p>
          )}
          {onSession && (
            <div className="px-4 pt-3 pb-2">
              <SessionPicker
                channel={channel!}
                picked={picked}
                onPick={pick}
                name={pickName}
                onName={setPickName}
                instructions={pickRole}
                onInstructions={setPickRole}
                onSubmit={join}
              />
            </div>
          )}
          {channel && tabbed && tab === 'member' && (
            <section className="flex flex-col gap-0.5 px-3 pt-3 pb-2">
              {others.map(a => (
                <div key={a.id} className="flex min-h-11 items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-hover">
                  <MemberAvatar member={a} size={28} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-list text-fg">
                      <span className="font-medium">{a.name}</span>
                      <span className="ml-1.5 text-meta text-fg-faint">
                        {[a.model, a.project].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    {a.config?.instructions.trim() && (
                      <span className="truncate text-meta text-fg-muted">
                        {a.config.instructions.trim().split(/\r?\n/)[0]}
                      </span>
                    )}
                  </span>
                  <Button
                    className="h-7 shrink-0 px-2.5 text-meta"
                    disabled={busy}
                    onClick={() => run(() => channelActions.addMember(channel.id, a.id))}
                  >
                    {tr('channels.agent.add')}
                  </Button>
                </div>
              ))}
            </section>
          )}

          {formEl()}

          {/* 高级：工作方式、Git 副本、同目录、执行机、工具 */}
          {onNew && (
            <div className="border-t border-line-subtle">
              <button
                type="button"
                aria-expanded={advanced}
                onClick={() => setAdvanced(v => !v)}
                className="flex w-full min-w-0 items-center gap-1.5 px-4 py-2.5 text-left text-meta text-fg-muted hover:text-fg"
              >
                <ChevronRight size={13} className={cn('shrink-0 transition-transform', advanced && 'rotate-90')} />
                <span className="shrink-0">{tr('channels.agent.advanced')}</span>
                {!advanced && <span className="min-w-0 truncate text-fg-faint">{advancedSum}</span>}
              </button>
              {advanced && advancedEl()}
            </div>
          )}
        </div>

        {error && (
          <p role="alert" className="px-4 pb-2 text-meta break-words text-danger">
            {error}
          </p>
        )}
        {!(tabbed && tab === 'member') && (
          <div className="flex items-center gap-2 border-t border-line-subtle py-2.5 pr-3.5 pl-4">
            <span className="min-w-0 flex-1 truncate text-meta text-fg-faint">
              {onNew && !editing ? tr('channels.agent.footHint') : ''}
            </span>
            {onNew && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setSavingTpl(true)}
                className="press h-8 rounded-md border border-line px-2.5 text-meta text-fg-secondary hover:bg-hover hover:text-fg disabled:opacity-50"
              >
                + {tr('channels.agent.tpl.saveCurrent')}
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="press h-8 rounded-md px-3 text-ui text-fg-muted hover:bg-hover hover:text-fg disabled:opacity-50"
            >
              {tr('channels.dialog.cancel')}
            </button>
            <button
              type="button"
              data-member-submit=""
              disabled={confirmDisabled}
              onClick={onSession ? join : submit}
              className="press flex h-8 items-center gap-2 rounded-md bg-primary px-3.5 text-ui font-medium text-primary-fg disabled:opacity-50"
            >
              {confirmLabel}
              <span className="font-mono text-label opacity-70">Ctrl ↵</span>
            </button>
          </div>
        )}
      </div>
      {savingTpl && (
        <SaveMemberTemplateDialog
          form={{
            name,
            avatar,
            instructions,
            engine,
            source,
            model,
            groupId: routeId,
            effort: effortValue,
            permission,
            fast,
            ultracode,
            mode,
            tools: tools ?? null,
          }}
          onSaved={tpl => setActiveTplId(tpl.id)}
          onClose={() => setSavingTpl(false)}
        />
      )}
      {managingTpl.open && (
        <ManageMemberTemplatesDialog
          initialId={managingTpl.id}
          onApply={onNew && !editing && !from ? applyTemplate : undefined}
          onClose={() => setManagingTpl({ open: false })}
        />
      )}
    </FormShell>
  )
}
