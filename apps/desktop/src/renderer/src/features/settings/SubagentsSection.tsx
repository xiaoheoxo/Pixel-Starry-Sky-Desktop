import { useEffect, useState } from 'react'
import { Network } from 'lucide-react'
import { ENGINES, type EngineId } from '@pixelsky/protocol'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { EngineIcon, cn } from '@/ui'
import { usePlatform } from '@/features/account/platform'
import { providersFor, useProviders } from '@/features/account/providers'
import { setSubagentSettings, useSubagentSettings } from './subagents'
import { OmpSubagents, type SiteContext } from './OmpSubagents'
import { ChatSubagents } from './ChatSubagents'
import { useEngineState } from '@/features/engine'
import { SUBAGENTS_PLACE_EVENT, takeSubagentsPlace, type SubagentsPlace } from '@/features/session/subagentButtonPrefs'
import { ompPresetOf, type SubagentSettings } from '../../../../shared/types/subagents'
import { GroupTitle } from './SettingRow'

export function SubagentsSection() {
  useI18n()
  const { settings } = useSubagentSettings()
  const platform = usePlatform('omp')
  const providers = providersFor(useProviders().providers, 'omp').filter(p => p.models.length)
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
  ]
  const [error, setError] = useState<string | null>(null)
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

      <GroupTitle>
        {tr('subagentRoute.place')}
        <span className="ml-2 text-meta font-normal text-fg-muted">{tr('subagentRoute.placeHint')}</span>
      </GroupTitle>
      <div role="radiogroup" aria-label={tr('subagentRoute.place')} className="grid gap-2 @3xl:grid-cols-2">
        {places.map(p => {
          const selected = engine === p.value
          return (
            <button
              key={p.value}
              type="button"
              role="radio"
              aria-checked={selected}
              data-subagent-place={p.value}
              onClick={() => setEngine(p.value)}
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
      ) : (
        <OmpSubagents settings={settings.omp} sites={sites} onChange={omp => void save({ omp })} />
      )}
      {error && (
        <p role="alert" className="mt-3 text-meta text-danger">
          {error}
        </p>
      )}
    </div>
  )
}
