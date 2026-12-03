// 设置 › 子智能体（docs/ui/subagent-routing.md，样式稿 docs/ui/subagent-types-mockup.html、subagent-settings-v2-mockup.html）：
// 顶上三张入口卡先选「哪种会话里的子智能体」：Claude Code / Codex（ChatSubagents.tsx）、oh-my-pi（OmpSubagents.tsx）、
// 像素星空。像素星空先用三步讲清楚类型怎么被用上，再分两栏：左边类型和「从模板新建」，
// 右边一张卡放所有类型通用的设置和主会话看到的类型说明；窄时叠成一栏
import { useCallback, useEffect, useRef, useState } from 'react'
import { Info, Network, Plus } from 'lucide-react'
import { ENGINES, type EngineId } from '@pixelsky/protocol'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { Button, EngineIcon, Segmented, Switch, cn } from '@/ui'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { usePlatform } from '@/features/account/platform'
import { providersFor, useProviders } from '@/features/account/providers'
import { savedTypes, setSubagentSettings, useSubagentSettings } from './subagents'
import { SubagentTypeCard, TYPE_ICONS, minutesLabel, typeName, type SiteContext } from './SubagentTypeCard'
import { OmpSubagents } from './OmpSubagents'
import { ChatSubagents } from './ChatSubagents'
import { useEngineState } from '@/features/engine'
import { SUBAGENTS_PLACE_EVENT, takeSubagentsPlace, type SubagentsPlace } from '@/features/session/subagentButtonPrefs'
import { useUnsavedCheck } from './unsavedEdits'
import {
  SUBAGENT_TEMPLATES,
  TASK_TYPES_HEADER,
  fromTemplate,
  taskTypeLines,
  templateName,
  type SubagentTemplate,
} from './subagentTemplates'
import {
  MAX_SUBAGENT_TYPES,
  SUBAGENT_CONCURRENCY,
  ompPresetOf,
  type SubagentConcurrency,
  type SubagentSettings,
  type SubagentType,
} from '../../../../shared/types/subagents'

const NEW_ID = '__new'

/** 不和已有的重复的标识：base、base-2、base-3… */
function freeId(base: string, taken: readonly string[]): string {
  const root = base.slice(0, 28)
  if (!taken.includes(root)) return root
  for (let i = 2; ; i++) if (!taken.includes(`${root}-${i}`)) return `${root}-${i}`
}

export function SubagentsSection({ openChannels }: { openChannels: () => void }) {
  useI18n()
  const { settings } = useSubagentSettings()
  const platform = usePlatform('pixel')
  // 子智能体由像素星空跑：只列它能用的协议（Gemini 接口只给 Antigravity）
  const providers = providersFor(useProviders().providers, 'pixel').filter(p => p.models.length)
  const sites: SiteContext = {
    providers,
    groups: platform.email ? platform.groups.filter(g => g.models.length) : [],
    platform,
  }
  // 默认停在「Claude Code / Codex」；从子代理按钮、设置搜索跳过来时停在要的那一栏
  const [engine, setEngine] = useState<SubagentsPlace>(() => takeSubagentsPlace() ?? 'chat')
  useEffect(() => {
    // 已经停在这一页时：本窗口（设置搜索）或另一个窗口（子代理按钮）要求切过去
    const onAsk = (): void => {
      const place = takeSubagentsPlace()
      if (place) setEngine(place)
    }
    window.addEventListener('storage', onAsk)
    window.addEventListener(SUBAGENTS_PLACE_EVENT, onAsk)
    return () => {
      window.removeEventListener('storage', onAsk)
      window.removeEventListener(SUBAGENTS_PLACE_EVENT, onAsk)
    }
  }, [])
  const chatOff = useEngineState(s => s.config?.claude?.subagentOff === true && s.config?.codex?.subagentOff === true)
  const ompPreset = ompPresetOf(settings.omp)
  const enabledTypes = settings.types.filter(t => t.enabled).length
  // 入口卡：先选子智能体跑在哪种会话里，每张写清楚这里能管什么，带上现在的状态
  const places: Array<{ value: SubagentsPlace; icons: EngineId[]; title: string; hint: string; status: string }> = [
    {
      value: 'chat',
      icons: ['claude', 'codex'],
      title: `${ENGINES.claude.name} / ${ENGINES.codex.name}`,
      hint: tr('subagentRoute.place.chatHint'),
      status: tr(chatOff ? 'subagentRoute.place.chatOff' : 'subagentRoute.place.chatOn'),
    },
    {
      value: 'omp',
      icons: ['omp'],
      title: tr('subagentRoute.place.session', { engine: ENGINES.omp.name }),
      hint: tr('subagentRoute.place.ompHint'),
      status: ompPreset ? tr(`ompSubagents.preset.${ompPreset}`) : tr('subagentRoute.place.custom'),
    },
    {
      value: 'pixel',
      icons: ['pixel'],
      title: tr('subagentRoute.place.session', { engine: ENGINES.pixel.name }),
      hint: tr('subagentRoute.place.pixelHint'),
      status: tr('subagentRoute.place.pixelOn', { n: enabledTypes }),
    },
  ]
  const [open, setOpen] = useState<string | null>(null)
  /** 新建 / 复制出来、还没保存的类型 */
  const [draft, setDraft] = useState<SubagentType | null>(null)
  const [error, setError] = useState<string | null>(null)
  // 正在编辑的卡片有没有没保存的改动；切到别的卡片、新建、复制前先问，不静默丢掉
  const dirty = useRef(false)
  const markDirty = useCallback((d: boolean) => {
    dirty.current = d
  }, [])
  const [pending, setPending] = useState<(() => void) | null>(null)
  // 关设置、切分区时也问（unsavedEdits.tsx）
  useUnsavedCheck(() => dirty.current)
  const guard = (action: () => void): void => {
    if (dirty.current) setPending(() => action)
    else action()
  }
  const save = (patch: Partial<SubagentSettings>): Promise<boolean> => {
    setError(null)
    return setSubagentSettings(patch).then(
      () => true,
      (e: Error) => {
        setError(tr('subagentRoute.saveFailed', { error: e.message }))
        return false
      },
    )
  }
  const ids = settings.types.map(t => t.id)
  const full = settings.types.length >= MAX_SUBAGENT_TYPES
  const startNew = (from?: SubagentType, template?: SubagentTemplate) => {
    if (full) return setError(tr('subagentRoute.error.tooMany', { n: MAX_SUBAGENT_TYPES }))
    setDraft(
      template
        ? fromTemplate(template, freeId(template.id, ids))
        : from
          ? {
              ...from,
              id: freeId(`${from.id}-copy`, ids),
              name: tr('subagentRoute.copyName', { name: typeName(from) }),
              enabled: true,
            }
          : {
              id: '',
              name: '',
              description: '',
              target: null,
              tools: 'all',
              maxMinutes: 30,
              instructions: '',
              enabled: true,
            },
    )
    setOpen(NEW_ID)
  }
  // 正在编辑的类型在别处（另一个窗口、手机）被删了：卡片留着、编辑内容不丢，保存时当新类型重新建出来
  const editingType = useRef<SubagentType | null>(null)
  const current = open && open !== NEW_ID ? settings.types.find(t => t.id === open) : undefined
  if (current) editingType.current = current
  const gone = open && open !== NEW_ID && !current && editingType.current?.id === open ? editingType.current : null
  const cards = [...settings.types, ...(gone ? [gone] : []), ...(draft ? [draft] : [])]

  const lines = taskTypeLines(settings.types)

  return (
    <div className="@container">
      <div className="flex items-center gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-accent-soft text-accent-fg">
          <Network size={18} strokeWidth={1.6} />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-section font-semibold text-fg">{tr('subagentRoute.title')}</h3>
          <p className="text-meta text-fg-muted">{tr('subagentRoute.intro')}</p>
        </div>
      </div>

      <h4 className="mt-5 mb-2 flex items-baseline gap-2 text-meta font-semibold text-fg">
        {tr('subagentRoute.place')}
        <span className="text-label font-normal text-fg-faint">{tr('subagentRoute.placeHint')}</span>
      </h4>
      <div role="radiogroup" aria-label={tr('subagentRoute.place')} className="grid gap-2 @3xl:grid-cols-3">
        {places.map(p => {
          const selected = engine === p.value
          return (
            <button
              key={p.value}
              type="button"
              role="radio"
              aria-checked={selected}
              data-subagent-place={p.value}
              onClick={() =>
                selected ||
                guard(() => {
                  setDraft(null)
                  setOpen(null)
                  setEngine(p.value)
                })
              }
              className={cn(
                'press flex items-start gap-3 rounded-xl border px-3.5 py-3 text-left transition-[border-color,box-shadow]',
                selected
                  ? 'border-accent-line bg-accent-soft/40 shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-accent)_10%,transparent)]'
                  : 'border-line-card hover:bg-surface',
              )}
            >
              <span className="flex shrink-0">
                {p.icons.map((icon, i) => (
                  <span
                    key={icon}
                    className={cn(
                      'grid size-7 place-items-center rounded-lg bg-surface text-fg shadow-xs',
                      i > 0 && '-ml-1.5',
                    )}
                  >
                    <EngineIcon engine={icon} size={15} />
                  </span>
                ))}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-meta font-semibold text-fg">
                  {p.title}
                  <span className="rounded-full bg-subtle px-1.5 text-label font-normal text-fg-muted">{p.status}</span>
                </span>
                <span className="mt-0.5 block text-label text-fg-muted">{p.hint}</span>
              </span>
              <span
                aria-hidden
                className={cn(
                  'mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border',
                  selected ? 'border-accent bg-accent' : 'border-line',
                )}
              >
                {selected && <span className="size-1.5 rounded-full bg-surface" />}
              </span>
            </button>
          )
        })}
      </div>

      {engine === 'chat' ? (
        <ChatSubagents />
      ) : engine === 'omp' ? (
        <OmpSubagents settings={settings.omp} sites={sites} onChange={omp => void save({ omp })} />
      ) : (
        <>
          {/* 先用三步讲清楚类型是怎么被用上的，再给设置 */}
          <ol className="mt-6 grid gap-x-4 gap-y-2 rounded-xl bg-subtle px-4 py-3 @3xl:grid-cols-3">
            {(['how1', 'how2', 'how3'] as const).map((k, i) => (
              <li key={k} className="flex items-start gap-2 text-meta text-fg-secondary">
                <span className="grid size-5 shrink-0 place-items-center rounded-full bg-surface text-label font-semibold text-accent-fg tabular-nums shadow-xs">
                  {i + 1}
                </span>
                <span className="min-w-0">{tr(`subagentRoute.${k}`)}</span>
              </li>
            ))}
          </ol>

          <div className="mt-6 grid items-start gap-6 @4xl:grid-cols-[minmax(0,1fr)_20rem]">
            <section className="min-w-0">
              <div className="mb-3 flex items-end justify-between gap-4">
                <div>
                  <h4
                    data-setting-title={tr('subagentRoute.types')}
                    className="flex items-center gap-2 text-ui font-semibold text-fg"
                  >
                    {tr('subagentRoute.types')}
                    <span className="rounded bg-subtle px-1.5 text-label font-normal text-fg-muted tabular-nums">
                      {tr('subagentRoute.count', { n: settings.types.length, max: MAX_SUBAGENT_TYPES })}
                    </span>
                  </h4>
                  <p className="mt-0.5 text-meta text-fg-muted">{tr('subagentRoute.typesHint')}</p>
                </div>
                <Button icon={Plus} variant="primary" disabled={!!draft} onClick={() => guard(() => startNew())}>
                  {tr('subagentRoute.addType')}
                </Button>
              </div>
              {gone && (
                <p role="alert" className="mb-2 rounded-lg bg-warn/10 px-3 py-2 text-meta text-fg-secondary">
                  {tr('subagentRoute.deletedElsewhere', { name: typeName(gone) })}
                </p>
              )}
              <div className="flex flex-col gap-2">
                {cards.map((type, index) => {
                  const isNew = draft === type || gone === type
                  const key = draft === type ? NEW_ID : type.id
                  return (
                    <SubagentTypeCard
                      key={key}
                      type={type}
                      index={index}
                      open={open === key}
                      isNew={isNew}
                      sites={sites}
                      takenIds={isNew ? ids : ids.filter(id => id !== type.id)}
                      onToggle={() => {
                        if (isNew) return
                        guard(() => {
                          setDraft(null)
                          setOpen(open === key ? null : key)
                        })
                      }}
                      onEnable={enabled =>
                        void save({ types: settings.types.map(t => (t.id === type.id ? { ...t, enabled } : t)) })
                      }
                      onSave={next =>
                        void save({
                          types: savedTypes(settings.types, type.id, next, isNew),
                        }).then(ok => {
                          if (!ok) return
                          setDraft(null)
                          setOpen(null)
                        })
                      }
                      onCancel={() => {
                        setDraft(null)
                        setOpen(null)
                      }}
                      onDelete={() => {
                        setOpen(null)
                        void save({ types: settings.types.filter(t => t.id !== type.id) })
                      }}
                      onCopy={from => guard(() => startNew(from))}
                      onDirty={open === key ? markDirty : undefined}
                      openChannels={openChannels}
                    />
                  )
                })}
              </div>
              <p className="mt-2 flex items-start gap-1.5 text-label text-fg-faint">
                <Info size={13} strokeWidth={1.75} className="mt-px shrink-0" />
                {tr('subagentRoute.applyHint')}
              </p>

              <div className="mt-6 mb-2 flex items-baseline gap-2">
                <h4 data-setting-title={tr('subagentRoute.templates')} className="text-ui font-semibold text-fg">
                  {tr('subagentRoute.templates')}
                </h4>
                <span className="text-meta text-fg-muted">{tr('subagentRoute.templatesHint')}</span>
              </div>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(11.5rem,1fr))] gap-2">
                {SUBAGENT_TEMPLATES.map(t => {
                  const Icon = TYPE_ICONS[t.id]!
                  const used = ids.includes(t.id)
                  return (
                    <button
                      key={t.id}
                      type="button"
                      data-subagent-template={t.id}
                      disabled={used || !!draft}
                      title={used ? tr('subagentRoute.templateUsed') : undefined}
                      onClick={() => guard(() => startNew(undefined, t))}
                      className="flex items-start gap-2.5 rounded-lg border border-dashed border-line-card px-3 py-2.5 text-left hover:border-solid hover:bg-surface disabled:pointer-events-none disabled:opacity-45"
                    >
                      <span className="grid size-[26px] shrink-0 place-items-center rounded-md bg-subtle text-fg-secondary">
                        <Icon size={14} strokeWidth={1.7} />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-meta font-semibold text-fg">{templateName(t)}</span>
                        <span className="block text-label text-fg-muted">
                          {tr('subagentRoute.templateMeta', {
                            tools: tr(t.tools === 'read' ? 'subagentRoute.toolsRead' : 'subagentRoute.toolsAll'),
                            time: minutesLabel(t.maxMinutes),
                          })}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
            </section>

            {/* 所有类型通用的设置和主会话看到的类型说明合成一张 */}
            <aside className="min-w-0 rounded-xl bg-surface shadow-sm @4xl:sticky @4xl:top-0">
              <div className="px-4 pt-3">
                <h4 data-setting-title={tr('subagentRoute.shared')} className="text-ui font-semibold text-fg">
                  {tr('subagentRoute.shared')}
                </h4>
                <p className="text-label text-fg-faint">{tr('subagentRoute.sharedHint')}</p>
              </div>
              <div className="divide-y divide-line-subtle">
                <div
                  data-setting-title={tr('subagentRoute.concurrency')}
                  className="flex items-start justify-between gap-4 px-4 py-3"
                >
                  <div>
                    <div className="text-meta font-medium text-fg">{tr('subagentRoute.concurrency')}</div>
                    <p className="mt-0.5 text-label text-fg-muted">{tr('subagentRoute.concurrencyHint')}</p>
                  </div>
                  <Segmented<`${SubagentConcurrency}`>
                    label={tr('subagentRoute.concurrency')}
                    value={`${settings.maxConcurrent}`}
                    onChange={v => void save({ maxConcurrent: Number(v) as SubagentConcurrency })}
                    options={SUBAGENT_CONCURRENCY.map(n => ({ value: `${n}` as const, label: String(n) }))}
                  />
                </div>
                <div
                  data-setting-title={tr('subagentRoute.fallback')}
                  className="flex items-start justify-between gap-4 px-4 py-3"
                >
                  <div>
                    <div className="text-meta font-medium text-fg">{tr('subagentRoute.fallback')}</div>
                    <p className="mt-0.5 text-label text-fg-muted">{tr('subagentRoute.fallbackHint')}</p>
                  </div>
                  <Switch
                    label={tr('subagentRoute.fallback')}
                    checked={settings.fallback}
                    onChange={fallback => void save({ fallback })}
                  />
                </div>
                <div data-setting-title={tr('subagentRoute.preview')} className="pt-3">
                  <div className="flex items-baseline justify-between gap-3 px-4">
                    <h5 className="text-meta font-medium text-fg">{tr('subagentRoute.preview')}</h5>
                    <span className="text-label text-fg-faint">{tr('subagentRoute.previewTool')}</span>
                  </div>
                  <div
                    data-subagent-preview=""
                    className="mx-4 mt-2 max-h-72 overflow-auto rounded-lg border border-line-subtle bg-app px-3 py-2.5 font-mono text-label leading-relaxed break-words whitespace-pre-wrap text-fg-secondary"
                  >
                    {lines.length ? (
                      <>
                        <span className="text-fg-faint">{TASK_TYPES_HEADER}</span>
                        {lines.map(line => (
                          <span key={line} className="mt-1.5 block">
                            <span className="text-accent-fg">{line.slice(0, line.indexOf(' ('))}</span>
                            {line.slice(line.indexOf(' ('))}
                          </span>
                        ))}
                      </>
                    ) : (
                      <span className="font-sans text-fg-muted">{tr('subagentRoute.previewSingle')}</span>
                    )}
                  </div>
                  <p className="px-4 pt-2 pb-3 text-label text-fg-muted">{tr('subagentRoute.previewHint')}</p>
                </div>
              </div>
            </aside>
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="mt-3 text-meta text-danger">
          {error}
        </p>
      )}
      {pending && (
        <ConfirmDialog
          title={tr('customApi.discardTitle')}
          description={tr('subagentRoute.discardBody')}
          confirmLabel={tr('customApi.discard')}
          cancelLabel={tr('customApi.keepEditing')}
          busy={false}
          danger
          onConfirm={() => {
            const action = pending
            setPending(null)
            dirty.current = false
            action()
          }}
          onCancel={() => setPending(null)}
        />
      )}
    </div>
  )
}
