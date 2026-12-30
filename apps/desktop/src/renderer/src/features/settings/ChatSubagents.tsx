// 设置 › 子智能体 › 对话里的子代理：Claude Code / Codex 会话派出的子代理用哪个模型、想多深、让不让派；Codex 下面还有 Agnes 模型建议。
// 这里是所有会话的默认值；改了以后每个会话都回到这里的值（单独改过的也一样），下一条消息前生效。
// 派不派、派给谁是命令行自己的事。会话里单独改在输入框上方的按钮（features/session/SubagentButton.tsx）
import { useState } from 'react'
import { SUBAGENT_EFFORTS, type Effort, type EngineConfigPatch } from '@pixelsky/protocol'
import { ENGINES } from '@pixelsky/protocol'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { Segmented, Select, Switch } from '@/ui'
import { bridge, useEngineState } from '@/features/engine'
import { useEngineCatalog } from '@/features/engine/catalog'
import { effortLabel } from '@/features/engine/labels'
import { usePlatformCatalog } from '@/features/account/platform'
import { useProviders } from '@/features/account/providers'
import { setSubagentButtonShown, useSubagentButtonShown } from '@/features/session/subagentButtonPrefs'
import { CodexSubagentCard, sourcesHint } from './CodexSubagentCard'
import { AgnesAdvisorCard } from './AgnesAdvisorCard'
import { mergedModels } from './codexSources'
import { GroupTitle } from './SettingRow'

type ChatEngine = 'claude' | 'codex'
const FALLBACK_EFFORTS: readonly Effort[] = ['low', 'medium', 'high']

function Line({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div data-setting-title={title} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div className="min-w-0 flex-1 basis-44">
        <div className="text-meta font-medium text-fg">{title}</div>
        {hint && <p className="mt-0.5 text-label text-fg-muted">{hint}</p>}
      </div>
      {children}
    </div>
  )
}

/** Claude Code 能用的模型：自有目录、平台线路、自定义接口合在一起（和 Codex 那张卡同一个算法） */
function useClaudeModels() {
  const own = useEngineCatalog('claude')?.models ?? []
  const platform = usePlatformCatalog()
  const { providers } = useProviders()
  const sources = [
    ...(own.length ? [{ kind: 'self' as const, id: 'self', name: '', models: own.map(m => m.id) }] : []),
    ...(platform.email
      ? platform.groups
          .filter(g => !g.supported_engines || g.supported_engines.includes('claude'))
          .map(g => ({ kind: 'platform' as const, id: g.id, name: g.name, models: g.models }))
      : []),
    ...providers
      .filter(p => p.models.length)
      .map(p => ({ kind: 'custom' as const, id: p.id, name: p.name, models: p.models.map(m => m.id) })),
  ]
  return { own, models: mergedModels(own, sources) }
}

function ClaudeCard({ save }: { save: (patch: EngineConfigPatch) => void }) {
  const config = useEngineState(s => s.config?.claude ?? null)
  const { own, models } = useClaudeModels()
  const model = config?.subagentModel ?? ''
  const known = own.find(m => m.id === model)?.efforts
  const efforts = (known ?? FALLBACK_EFFORTS).filter(e => SUBAGENT_EFFORTS.includes(e))
  const off = config?.subagentOff === true
  return (
    <div className="divide-y divide-line-subtle rounded-xl bg-surface shadow-sm">
      <Line title={tr('subagentChat.set.model')} hint={tr('subagentChat.set.modelHint')}>
        <Select
          label={tr('subagentChat.set.model')}
          className="@2xl:w-80"
          stacked
          mono
          disabled={off}
          value={model}
          placeholder={model}
          onChange={id => save({ subagentModel: id || null })}
          options={[
            { value: '', label: tr('subagentChat.followMain') },
            ...models.map(m => ({ value: m.id, label: m.label, hint: sourcesHint(m) })),
          ]}
        />
      </Line>
      <Line title={tr('subagentChat.effort')}>
        <Select<Effort | ''>
          label={tr('subagentChat.effort')}
          className="w-full! @2xl:w-80!"
          disabled={off}
          value={config?.subagentEffort ?? ''}
          onChange={e => save({ subagentEffort: e || null })}
          options={[
            { value: '', label: tr('subagentChat.followMain') },
            ...efforts.map(e => ({ value: e, label: effortLabel(e) })),
          ]}
        />
      </Line>
    </div>
  )
}

export function ChatSubagents() {
  useI18n()
  const [engine, setEngine] = useState<ChatEngine>('claude')
  const [error, setError] = useState<string | null>(null)
  const off = useEngineState(s => s.config?.[engine]?.subagentOff === true)
  const shown = useSubagentButtonShown()
  const save = (patch: EngineConfigPatch): void => {
    setError(null)
    void bridge
      ?.setConfig(engine, patch)
      .catch((e: Error) => setError(tr('subagentRoute.saveFailed', { error: e.message })))
  }
  const name = ENGINES[engine].name
  return (
    <div className="@container mt-8">
      <GroupTitle
        action={
          <Segmented<ChatEngine>
            size="sm"
            label={tr('ompSubagents.engine')}
            value={engine}
            onChange={setEngine}
            options={[
              { value: 'claude', label: ENGINES.claude.name },
              { value: 'codex', label: ENGINES.codex.name },
            ]}
          />
        }
      >
        <span title={tr('subagentChat.set.hint')}>{tr('subagentChat.set.title', { engine: name })}</span>
      </GroupTitle>
      <div className="flex flex-col gap-3">
        {engine === 'claude' ? <ClaudeCard save={save} /> : <CodexSubagentCard onError={setError} />}
        <div className="grid divide-y divide-line-subtle rounded-xl bg-surface shadow-sm @2xl:grid-cols-2 @2xl:divide-x @2xl:divide-y-0">
          <Line title={tr('subagentChat.allow')}>
            <Switch label={tr('subagentChat.allow')} checked={!off} onChange={on => save({ subagentOff: !on })} />
          </Line>
          <Line title={tr('subagentChat.set.button')}>
            <Switch label={tr('subagentChat.set.button')} checked={shown} onChange={setSubagentButtonShown} />
          </Line>
        </div>
      </div>
      {/* Agnes 只在 Codex 会话里起作用 */}
      {engine === 'codex' && (
        <div className="mt-3">
          <AgnesAdvisorCard />
        </div>
      )}
      <p className="mt-3 text-label text-fg-faint">{tr('subagentChat.set.applyHint')}</p>
      {error && (
        <p role="alert" className="mt-2 text-meta text-danger">
          {error}
        </p>
      )}
    </div>
  )
}
