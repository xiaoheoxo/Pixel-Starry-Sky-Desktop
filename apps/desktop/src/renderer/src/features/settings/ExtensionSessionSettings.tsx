import { useState } from 'react'
import {
  ENGINES,
  ENGINE_ORDER,
  supportsSessionTools,
  type Effort,
  type ExtPackInfo,
  type ExtSessionCreationDefaults,
  type ExtSessionToolSettings,
} from '@pixelsky/protocol'
import { providersFor, useProviders } from '@/features/account/providers'
import { usePlatformCatalog } from '@/features/account/platform'
import { platformRoutesFor, routeModelsFor } from '@/features/channels/agentSource'
import { useEngineState } from '@/features/engine'
import { useEngineCatalog } from '@/features/engine/catalog'
import { effortLabel } from '@/features/engine/labels'
import { refreshPacks } from '@/features/extpacks/store'
import { useMachines } from '@/features/machines/store'
import { useAccounts } from '@/features/model-channels/accountsStore'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '@/i18n/core'
import { Button, Select, Switch } from '@/ui'
import { SectionTitle, SettingGroup, SettingRow } from './SettingRow'

export const sessionToolPacks = (packs: ExtPackInfo[]): ExtPackInfo[] =>
  packs.filter(
    pack =>
      pack.live && supportsSessionTools(pack.source, pack.id, pack.key) && pack.manifest?.contributes.sessionTools?.[0],
  )

type Defaults = ExtSessionCreationDefaults
type Preferences = Omit<ExtSessionToolSettings, 'packId' | 'apiVersion'>
type Draft = { engine: Defaults['engine'] | ''; source: string; model: string; effort: Effort | '' }
type SourceOption = { value: string; label: string; route: Defaults['route']; models: { id: string; label: string }[] }
const emptyDraft: Draft = { engine: '', source: '', model: '', effort: '' }
const routeKey = (route: Defaults['route']) => `${route.kind}:${route.id}`
const draftOf = (saved: Defaults | null): Draft =>
  saved ? { engine: saved.engine, source: routeKey(saved.route), model: saved.model, effort: saved.effort } : emptyDraft

function CreationDefaults({
  saved,
  busy,
  save,
}: {
  saved: Defaults | null
  busy: boolean
  save: (value: Defaults | null) => Promise<boolean>
}) {
  const [edits, setEdits] = useState<Draft | null>(null)
  const draft = edits ?? draftOf(saved)
  const engines = useEngineState(state => state.engines)
  const platform = usePlatformCatalog()
  const { providers } = useProviders()
  const { engine } = draft
  const catalog = useEngineCatalog(engine || 'pixel', !!engine)
  const accountEngine = engine === 'claude' || engine === 'codex' ? engine : undefined
  const accounts = useAccounts(accountEngine)
  const current = accounts?.accounts.find(account => account.id === accounts.current && account.status === 'ok')
  const nativeModels = catalog?.models?.map(model => ({ id: model.id, label: model.label })) ?? []
  const sources: SourceOption[] = []
  const addSource = (route: Defaults['route'], label: string, models: SourceOption['models']) => {
    if (models.length) sources.push({ value: routeKey(route), label, route, models })
  }
  if (engine) {
    if (!accountEngine || current)
      addSource(
        { kind: 'native', id: current?.id ?? 'native' },
        current?.label || current?.email || tr('settingsSessionTools.native'),
        nativeModels,
      )
    for (const provider of providersFor(providers, engine)) {
      addSource(
        { kind: 'provider', id: provider.id },
        provider.name,
        provider.models.map(model => ({ id: model.id, label: model.id })),
      )
    }
    if (platform.email)
      for (const group of platformRoutesFor(engine, platform.groups)) {
        addSource(
          { kind: 'platform', id: group.id },
          group.name,
          routeModelsFor(engine, group).map(id => ({ id, label: id })),
        )
      }
  }
  const selected = sources.find(source => source.value === draft.source)
  const models = selected?.models ?? []
  const effortsFor = (model: string) =>
    catalog?.models?.find(candidate => candidate.id === model)?.efforts ??
    engines.find(info => info.id === engine)?.caps.efforts ??
    (engine ? ENGINES[engine].caps.efforts : [])
  const efforts = draft.model ? effortsFor(draft.model) : []
  const canSave =
    !engine ||
    (selected && models.some(model => model.id === draft.model) && draft.effort && efforts.includes(draft.effort))
  const placeholder = tr('settingsSessionTools.select')
  const selectClass = 'w-48 max-w-full'
  const includeCurrent = (options: { value: string; label: string; disabled?: boolean }[], value: string) =>
    !value || options.some(option => option.value === value)
      ? options
      : [...options, { value, label: value, disabled: true }]
  return (
    <SettingGroup title={tr('settingsSessionTools.defaults')} description={tr('settingsSessionTools.defaultsHint')}>
      <SettingRow
        title={tr('settingsSessionTools.engine')}
        description=""
        control={
          <Select<Draft['engine']>
            label={tr('settingsSessionTools.engine')}
            value={engine}
            disabled={busy}
            className={selectClass}
            options={[
              { value: '', label: tr('settingsSessionTools.notSet') },
              ...ENGINE_ORDER.filter(id => id !== 'dot').map(id => ({ value: id, label: ENGINES[id].name })),
            ]}
            onChange={value => setEdits({ ...emptyDraft, engine: value })}
          />
        }
      />
      <SettingRow
        title={tr('settingsSessionTools.source')}
        description=""
        control={
          <Select
            label={tr('settingsSessionTools.source')}
            value={draft.source}
            disabled={busy || !sources.length}
            placeholder={placeholder}
            className={selectClass}
            options={includeCurrent(sources, draft.source)}
            onChange={source => setEdits({ ...draft, source, model: '', effort: '' })}
          />
        }
      />
      <SettingRow
        title={tr('settingsSessionTools.model')}
        description=""
        control={
          <Select
            label={tr('settingsSessionTools.model')}
            value={draft.model}
            disabled={busy || !models.length}
            placeholder={placeholder}
            className={selectClass}
            options={includeCurrent(
              models.map(model => ({ value: model.id, label: model.label })),
              draft.model,
            )}
            onChange={model =>
              setEdits({
                ...draft,
                model,
                effort: draft.effort && effortsFor(model).includes(draft.effort) ? draft.effort : '',
              })
            }
          />
        }
      />
      <SettingRow
        title={tr('settingsSessionTools.effort')}
        description=""
        control={
          <Select
            label={tr('settingsSessionTools.effort')}
            value={draft.effort}
            disabled={busy || !efforts.length}
            placeholder={placeholder}
            className={selectClass}
            options={includeCurrent(
              efforts.map(effort => ({ value: effort, label: effortLabel(effort) })),
              draft.effort,
            )}
            onChange={effort => setEdits({ ...draft, effort: effort as Draft['effort'] })}
          />
        }
      />
      <div className="flex justify-end border-t border-line-subtle/55 px-5 py-3">
        <Button
          disabled={busy || !edits || !canSave}
          onClick={async () => {
            if (
              await save(
                engine && selected && draft.effort
                  ? { engine, route: selected.route, model: draft.model, effort: draft.effort }
                  : null,
              )
            )
              setEdits(null)
          }}
        >
          {tr('settingsSessionTools.save')}
        </Button>
      </div>
    </SettingGroup>
  )
}

function SessionPreferences({ pack, titled }: { pack: ExtPackInfo; titled: boolean }) {
  const declaration = pack.manifest!.contributes.sessionTools![0]
  const saved = pack.options.sessionTools?.packId === pack.id ? pack.options.sessionTools : null
  const preferences: Preferences = saved ?? { allowRead: false, allowSend: false, creationDefaults: null }
  const [pending, setPending] = useState<Preferences | null>(null)
  const [error, setError] = useState<string | null>(null)
  const isLocal = useMachines().currentId === 'local'
  const save = async (patch: Partial<Preferences>): Promise<boolean> => {
    const next = { ...preferences, ...patch }
    setError(null)
    setPending(next)
    try {
      const host = window.pixelsky?.extpacks
      if (!host) throw new Error('Extension settings host is unavailable')
      await host.setOptions(pack.key, { sessionTools: { ...next, packId: pack.id!, apiVersion: 1 } })
      await refreshPacks()
      return true
    } catch (cause) {
      setError(translateMessage((cause as Error).message))
      return false
    } finally {
      setPending(null)
    }
  }
  return (
    <>
      <SettingGroup title={titled ? declaration.label : undefined}>
        {(['read', 'send'] as const).map(op => {
          if (!(declaration.operations.includes(op) || (op === 'send' && declaration.operations.includes('create'))))
            return null
          const key = op === 'read' ? 'allowRead' : 'allowSend'
          const label = tr(`settingsSessionTools.${op}`)
          return (
            <SettingRow
              key={op}
              title={label}
              description={tr(`settingsSessionTools.${op}Hint`)}
              control={
                <Switch
                  label={label}
                  checked={(pending ?? preferences)[key]}
                  disabled={pending !== null}
                  onChange={value => void save({ [key]: value })}
                />
              }
            />
          )
        })}
      </SettingGroup>
      {declaration.operations.includes('create') &&
        (isLocal ? (
          <CreationDefaults
            saved={preferences.creationDefaults}
            busy={pending !== null}
            save={value => save({ creationDefaults: value })}
          />
        ) : (
          <p className="text-meta text-fg-muted">{tr('settingsSessionTools.localDefaults')}</p>
        ))}
      {error && (
        <p role="alert" className="text-meta text-danger">
          {error}
        </p>
      )}
    </>
  )
}

export function ExtensionSessionSettings({ packs }: { packs: ExtPackInfo[] }) {
  useI18n()
  return (
    <section>
      <SectionTitle>{tr('settingsNav.extensionSessionTools')}</SectionTitle>
      <p className="mb-4 text-ui text-fg-muted">
        {tr(packs.length ? 'settingsSessionTools.intro' : 'settingsSessionTools.noExt')}
      </p>
      {packs.map(pack => (
        <SessionPreferences key={`${pack.key}:${pack.revision}`} pack={pack} titled={packs.length > 1} />
      ))}
    </section>
  )
}
