import { defaultableEfforts } from '@pixelsky/protocol'
// 设置 › 本机引擎 › Codex › Codex 子智能体（docs/ui/codex-subagent-model.md）：Codex 派出的子智能体统一用哪个模型 / 强度，
// 主会话不变。存在引擎级设置（engine:setConfig 的 subagentModel / subagentEffort / subagentFollowAdvisor）
import type { Effort, SubagentAdvisor } from '@pixelsky/protocol'
import { usePlatformCatalog } from '@/features/account/platform'
import { useProviders } from '@/features/account/providers'
import { bridge, useEngineState } from '@/features/engine'
import { useEngineCatalog } from '@/features/engine/catalog'
import { effortLabel } from '@/features/engine/labels'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { Select } from '@/ui'
import { codexSources, mergedModels, sourceReach, type MergedModel } from './codexSources'
import { SourceReachList } from './SourceReachList'

const FOLLOW_ADVISOR = '@agnes'

/** 下拉右边的灰字：在哪些来源里有（docs/ui/codex-subagent-model.md §10） */
export const sourcesHint = (m: MergedModel): string =>
  m.in
    .map(tag =>
      tag === 'self'
        ? tr('subagentRoute.codex.src.self')
        : tag === 'platform'
          ? tr('subagentRoute.codex.src.platform')
          : tag,
    )
    .join(' · ')

/** 自有目录 + 平台线路 + 自定义接口里 Codex 能用的模型（两张卡共用） */
export function useCodexModels() {
  const own = useEngineCatalog('codex')?.models ?? []
  const platform = usePlatformCatalog()
  const { providers } = useProviders()
  const sources = codexSources(own, { email: platform.email, groups: platform.groups, providers })
  return { own, sources, models: mergedModels(own, sources) }
}

export function CodexSubagentCard({ onError }: { onError: (message: string | null) => void }) {
  useI18n()
  const config = useEngineState(s => s.config?.codex ?? null)
  const { own, sources, models } = useCodexModels()
  const model = config?.subagentModel ?? ''
  const followsAdvisor = config?.subagentFollowAdvisor === true
  const advisorEnabled = !!config?.subagentAdvisor
  // 强度档只有自有目录报；只在平台 / 接口里有的模型不给选，跟着模型自己的默认
  const efforts = defaultableEfforts(own.find(m => m.id === model)?.efforts ?? [])
  const save = (patch: {
    subagentModel?: string | null
    subagentEffort?: Effort | null
    subagentFollowAdvisor?: boolean
    subagentAdvisor?: SubagentAdvisor | null
  }): void => {
    onError(null)
    void bridge
      ?.setConfig('codex', patch)
      .catch((e: Error) => onError(tr('subagentRoute.saveFailed', { error: e.message })))
  }
  return (
    <div className="rounded-xl bg-surface shadow-sm">
      <h4 data-setting-title={tr('subagentRoute.codex.title')} className="px-4 pt-3 text-ui font-semibold text-fg">
        {tr('subagentRoute.codex.title')}
      </h4>
      <p className="px-4 pt-1 text-label text-fg-muted">{tr('subagentRoute.codex.hint')}</p>
      <div className="flex flex-wrap gap-2 px-4 py-3">
        <Select
          label={tr('subagentRoute.codex.model')}
          className="min-w-0 flex-1"
          mono
          value={followsAdvisor ? FOLLOW_ADVISOR : model}
          placeholder={model}
          onChange={id => {
            if (id === FOLLOW_ADVISOR) {
              save({ subagentFollowAdvisor: true })
            } else {
              const effort = config?.subagentEffort
              const keepEffort = effort && own.find(m => m.id === id)?.efforts.includes(effort)
              save({
                subagentFollowAdvisor: false,
                subagentModel: id || null,
                ...(keepEffort ? {} : { subagentEffort: null }),
              })
            }
          }}
          options={[
            { value: '', label: tr('subagentRoute.codex.follow') },
            { value: FOLLOW_ADVISOR, label: tr('subagentRoute.codex.followAdvisor') },
            ...models.map(m => ({ value: m.id, label: m.label, hint: sourcesHint(m) })),
          ]}
        />
        {model && !followsAdvisor && (
          <Select<Effort | ''>
            label={tr('subagentRoute.effort.title')}
            className="min-w-0 flex-1"
            value={config?.subagentEffort ?? ''}
            disabled={!efforts.length}
            onChange={e => save({ subagentEffort: e || null })}
            options={[
              { value: '', label: tr('subagentRoute.codex.follow') },
              ...efforts.map(e => ({ value: e, label: effortLabel(e) })),
            ]}
          />
        )}
      </div>
      {model && !followsAdvisor && (
        <SourceReachList title={tr('subagentRoute.reach.title', { model })} rows={sourceReach([model], sources)} />
      )}
      {followsAdvisor && !advisorEnabled && (
        <div className="mx-4 mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-warn/10 px-3 py-2 text-label text-fg-secondary">
          <span>{tr('subagentRoute.codex.agnesOffWarn')}</span>
          <button
            type="button"
            onClick={() =>
              save({
                subagentAdvisor: { evaluator: null, dispatchMode: 'suggest', models: [null, null, null, null] },
              })
            }
            className="rounded-md bg-accent-soft px-2.5 py-0.5 font-medium text-accent-fg hover:opacity-90"
          >
            {tr('subagentRoute.codex.enableAgnesNow')}
          </button>
        </div>
      )}
      {followsAdvisor && advisorEnabled && (
        <p className="px-4 pb-3 text-label text-fg-muted">{tr('subagentRoute.codex.followAdvisorHint')}</p>
      )}
      {!models.length && <p className="px-4 pb-3 text-label text-fg-faint">{tr('subagentRoute.codex.noCatalog')}</p>}
    </div>
  )
}
