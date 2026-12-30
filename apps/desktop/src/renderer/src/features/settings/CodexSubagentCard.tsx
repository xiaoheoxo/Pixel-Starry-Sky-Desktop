import { defaultableEfforts } from '@pixelsky/protocol'
import { useState } from 'react'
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
import { cn, Select } from '@/ui'
import { codexAgentLimit, parseAgentLimit, withCodexAgentLimit } from './codexAgentLimit'
import { codexSources, mergedModels, sourceReach, type MergedModel } from './codexSources'
import { SourceReachList } from './SourceReachList'

const FOLLOW_ADVISOR = '@agnes'

/** 模型名下方的可用来源（docs/ui/codex-subagent-model.md §10） */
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
  const { limit } = codexAgentLimit(config?.args)
  const [draft, setDraft] = useState<string | null>(null)
  const invalid = !!draft && parseAgentLimit(draft) === null
  // 强度档只有自有目录报；只在平台 / 接口里有的模型不给选，跟着模型自己的默认
  const efforts = defaultableEfforts(own.find(m => m.id === model)?.efforts ?? [])
  const save = (patch: {
    subagentModel?: string | null
    subagentEffort?: Effort | null
    subagentFollowAdvisor?: boolean
    subagentAdvisor?: SubagentAdvisor | null
    args?: string[]
  }): void => {
    onError(null)
    void bridge
      ?.setConfig('codex', patch)
      .catch((e: Error) => onError(tr('subagentRoute.saveFailed', { error: e.message })))
  }
  return (
    <div className="@container rounded-xl bg-surface shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="min-w-0 flex-1 basis-64">
          <h4 data-setting-title={tr('subagentRoute.codex.title')} className="text-ui font-semibold text-fg">
            {tr('subagentRoute.codex.title')}
          </h4>
          <p className="mt-1 text-label text-fg-muted">{tr('subagentRoute.codex.hint')}</p>
        </div>
        <div
          className={cn(
            'grid w-full gap-2',
            model && !followsAdvisor ? '@md:grid-cols-[minmax(0,1fr)_10rem] @4xl:w-[28rem]' : '@2xl:w-80',
          )}
        >
          <Select
            label={tr('subagentRoute.codex.model')}
            stacked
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
              className="w-full!"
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
      </div>
      <label className="mx-4 flex items-center justify-between gap-3 border-t border-line-subtle py-3">
        <span>
          <span className="block text-meta font-medium text-fg">{tr('subagentRoute.codex.limit')}</span>
          <span className={cn('mt-0.5 block text-label', invalid ? 'text-danger' : 'text-fg-muted')}>
            {tr(invalid ? 'subagentRoute.codex.invalidLimit' : 'subagentRoute.codex.limitHint')}
          </span>
        </span>
        <input
          aria-label={tr('subagentRoute.codex.limit')}
          aria-invalid={invalid}
          className={cn(
            'h-8 w-36 shrink-0 rounded-md border bg-surface px-2.5 text-right text-meta text-fg tabular-nums outline-none placeholder:text-fg-muted',
            invalid ? 'border-danger' : 'border-line focus:border-line-strong',
          )}
          inputMode="numeric"
          placeholder={tr('subagentRoute.codex.defaultLimit')}
          value={draft ?? limit ?? ''}
          disabled={!config}
          onChange={e => setDraft(e.target.value.trim())}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') {
              e.stopPropagation()
              setDraft(null)
            }
          }}
          onBlur={() => {
            if (!config || draft === null || invalid) return
            const next = parseAgentLimit(draft)
            if (limit !== next) save({ args: withCodexAgentLimit(config.args, next) })
            setDraft(null)
          }}
        />
      </label>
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
