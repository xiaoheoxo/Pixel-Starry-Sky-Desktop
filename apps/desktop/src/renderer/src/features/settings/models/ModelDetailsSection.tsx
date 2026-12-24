import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, Pencil, Search } from 'lucide-react'
import {
  MODEL_PRICE_CURRENCIES,
  currentCloudModelPrice,
  modelDetailKey,
  type CloudModelReference,
  type ModelDetail,
  type ModelDetailTarget,
  type ModelTokenPrice,
} from '@pixelsky/protocol'
import { Button, EngineIcon, Switch, cn, useToast } from '@/ui'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { useProviders } from '@/features/account/providers'
import { platformModels, usePlatformCatalog } from '@/features/account/platform'
import { bridge, useEngineState } from '@/features/engine'
import { useEngineCatalog } from '@/features/engine/catalog'
import { channelState } from '@/features/model-channels/channelModel'
import { useChannelEngines } from '@/features/model-channels/loginStore'
import { CURRENCY_SYMBOL, menuModelPrice, modelRoleGuide } from '@/features/model-channels/modelRoleGuide'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { SettingGroup, SettingRow } from '../SettingRow'
import {
  defaultWindow,
  matchesModel,
  normalizeModelSearch,
  oldModels,
  prettyModelName,
  vendorOf,
} from './menuModelRules'
import { sharedWindow, type EngineModelLists, type EngineWindowMaps } from './modelWindows'
import { formatTokens } from './tokenCount'

interface ModelOption {
  target: ModelDetailTarget
  key: string
  source: string
  label: string
  reference?: CloudModelReference
  context?: number | null
  priceRef?: string | null
}

interface ModelCard {
  id: string
  name: string
  choices: ModelOption[]
  selected: ModelOption
  custom?: ModelDetail
  old: boolean
}

const INPUT =
  'h-9 w-full min-w-0 rounded-lg border border-line bg-app px-2.5 text-meta text-fg outline-none focus:border-accent-line'

function useModelSources() {
  const { providers } = useProviders()
  const platform = usePlatformCatalog()
  const engines = useChannelEngines()
  const codex = useEngineCatalog('codex')
  const claude = useEngineCatalog('claude')
  const google = useEngineCatalog('antigravity')
  const i18n = useI18n()

  return useMemo(() => {
    const sources = new Map<string, { label: string; group: string }>()
    const choices = new Map<string, ModelOption[]>()
    const hidden = new Set(platform.hiddenModels)
    const seen = new Set<string>()
    function add(
      target: ModelDetailTarget,
      label: string,
      group: string,
      info: Partial<Pick<ModelOption, 'priceRef' | 'reference' | 'context'>> = {},
    ) {
      const key = modelDetailKey(target)
      if (seen.has(key)) return
      seen.add(key)
      // 同一型号也可能出现在订阅和自定义接口中。先按菜单过滤，再计算通道数和已编辑数。
      if (hidden.has(target.model)) return
      const source = target.channel + ':' + (target.sourceId ?? '')
      sources.set(source, { label, group })
      const options = choices.get(target.model) ?? []
      options.push({ target, key, source, label, ...info })
      choices.set(target.model, options)
    }
    for (const p of providers)
      for (const m of p.models) {
        add(
          { channel: 'custom', sourceId: p.id, model: m.id },
          p.name || i18n.t('modelChannels.tab.custom'),
          i18n.t('modelChannels.tab.custom'),
          { priceRef: m.priceRef?.trim(), context: m.contextWindow },
        )
      }
    for (const [channel, catalog] of [
      ['chatgpt', codex],
      ['claude', claude],
      ['google', google],
    ] as const) {
      if (channelState(channel, { platform, providers, engines }).kind !== 'ready') continue
      for (const m of catalog?.models ?? []) {
        add(
          { channel, sourceId: null, model: m.id },
          i18n.t(`modelChannels.tab.${channel}`),
          i18n.t('channelSettings.subscriptions'),
          { reference: m.cloudReference },
        )
      }
    }
    if (platform.email)
      for (const route of platform.groups) {
        for (const model of platformModels([route])) {
          add(
            { channel: 'platform', sourceId: String(route.id), model },
            i18n.t('modelChannels.tab.platform') + ' · ' + route.name,
            i18n.t('channelSettings.routes'),
          )
        }
      }
    return {
      sources,
      choices,
      old: oldModels([...choices.keys(), ...platformModels(platform.groups)]),
      hasModels: seen.size > 0,
    }
  }, [providers, platform, engines, codex, claude, google, i18n])
}

function useReferences(choices: Map<string, ModelOption[]>, enabled: boolean) {
  const [refs, setRefs] = useState<Record<string, CloudModelReference>>({})
  const ids = useMemo(
    () => [
      ...new Set(
        [...choices.values()].flatMap(options =>
          options.flatMap(option =>
            option.reference ? [] : [option.target.model, option.priceRef].filter((id): id is string => !!id),
          ),
        ),
      ),
    ],
    [choices],
  )

  useEffect(() => {
    if (!enabled || !ids.length || !bridge?.modelDisplayReferences) return
    let cancelled = false
    const engine = bridge
    async function load() {
      const result: Record<string, CloudModelReference> = {}
      // 主进程每次最多接收 2048 个型号。
      for (let start = 0; start < ids.length; start += 2048) {
        const refs = await engine.modelDisplayReferences(ids.slice(start, start + 2048))
        if (cancelled) return
        Object.assign(result, refs)
      }
      setRefs(result)
    }
    void load().catch(() => {
      if (!cancelled) setRefs({})
    })
    return () => {
      cancelled = true
    }
  }, [enabled, ids])
  return refs
}

function referencePrice(option: ModelOption, ref?: CloudModelReference) {
  return menuModelPrice(option.target, undefined, currentCloudModelPrice(ref), undefined, option.priceRef)?.price
}

function ModelIdentity({ id, name }: { id: string; name: string }) {
  const vendor = vendorOf(id)
  return (
    <span className="flex min-w-0 flex-1 items-center gap-3">
      <span
        aria-hidden
        className={cn(
          'grid size-10 shrink-0 place-items-center rounded-xl text-section font-bold',
          vendor === 'claude' ? 'bg-orange-500/10' : vendor === 'gpt' ? 'bg-subtle' : 'bg-blue-500/10 text-blue-500',
        )}
      >
        {vendor === 'claude' || vendor === 'gpt' ? (
          <EngineIcon engine={vendor === 'claude' ? 'claude' : 'codex'} size={24} />
        ) : vendor === 'gemini' ? (
          <svg viewBox="0 0 16 16" className="size-6">
            <path
              fill="currentColor"
              d="M15 8.014A7.457 7.457 0 0 0 8.014 15h-.028A7.456 7.456 0 0 0 1 8.014v-.028A7.457 7.457 0 0 0 7.986 1h.028A7.457 7.457 0 0 0 15 7.986z"
            />
          </svg>
        ) : (
          name[0]?.toUpperCase()
        )}
      </span>
      <span className="grid min-w-0 flex-1 gap-0.5">
        <strong className="text-[1.04rem] leading-snug font-semibold break-words text-fg">{name}</strong>
        <code className="truncate font-mono text-label font-normal text-fg-muted" title={id}>
          {id}
        </code>
      </span>
    </span>
  )
}

export function ModelDetailsSection({
  active = true,
  lists = {},
  windows = {},
}: {
  active?: boolean
  lists?: EngineModelLists
  windows?: EngineWindowMaps
}) {
  const { sources, choices, old, hasModels } = useModelSources()
  const modelDetails = useEngineState(s => s.modelDetails)
  const cloud = useEngineState(s => s.cloudModelCatalog)
  const refs = useReferences(choices, active && cloud)
  const [query, setQuery] = useState('')
  const [source, setSource] = useState('')
  const [editedOnly, setEditedOnly] = useState(false)
  const [editing, setEditing] = useState('')
  const [lastEdited, setLastEdited] = useState<Record<string, string>>({})
  const [error, setError] = useState(false)
  const selectedSource = sources.has(source) ? source : ''
  const search = normalizeModelSearch(query)
  const groups = [...new Set([...sources.values()].map(s => s.group))]
  const cards: ModelCard[] = []
  let count = 0
  for (const [id, options] of choices) {
    const list = selectedSource ? options.filter(item => item.source === selectedSource) : options
    if (!list.length) continue
    const edited = list.filter(item => modelDetails[item.key]?.price)
    if (edited.length) count++
    const selected = edited.find(item => item.key === lastEdited[id]) ?? edited[0] ?? list[0]
    cards.push({
      id,
      name: prettyModelName(id),
      choices: list,
      selected,
      custom: modelDetails[selected.key],
      old: old.has(id),
    })
  }
  useEffect(() => {
    if (!count) setEditedOnly(false)
    if (!selectedSource) setSource('')
  }, [count, selectedSource])
  const onlyEdited = editedOnly && count > 0
  const filtered = cards
    .filter(card => (!onlyEdited || card.custom?.price) && matchesModel(card.id, search, card.name))
    .sort((a, b) => Number(a.old) - Number(b.old))
  const dialog = cards.find(card => card.id === editing)
  useEffect(() => {
    if (editing && !dialog) setEditing('')
  }, [editing, dialog])
  const reference = (option: ModelOption) =>
    cloud
      ? (option.reference ?? refs[option.target.model] ?? (option.priceRef ? refs[option.priceRef] : undefined))
      : undefined

  return (
    <div data-setting-title={tr('modelDetails.title')}>
      <SettingGroup>
        <SettingRow
          title={tr('modelDetails.cloudToggleTitle')}
          description={tr('modelDetails.cloudToggleHint')}
          control={
            <Switch
              label={tr('modelDetails.cloudToggleTitle')}
              checked={cloud}
              onChange={value => {
                setError(false)
                void bridge?.setCloudModelCatalog(value).catch(() => setError(true))
              }}
            />
          }
        />
      </SettingGroup>
      {error && (
        <p role="alert" className="text-meta text-danger">
          {tr('modelDetails.error')}
        </p>
      )}
      {!cloud && <p className="text-meta text-fg-muted">{tr('modelDetails.cloudDisabled')}</p>}
      <div className="mt-6 mb-3 flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-ui font-semibold text-fg">{tr('modelDetails.title')}</h4>
        <span className="text-meta text-fg-muted">
          {tr(count || !cloud ? 'modelDetails.unit' : 'modelDetails.rate')}
        </span>
      </div>
      <div className="mb-3.5 flex flex-wrap items-center gap-2">
        <label className="flex h-9 min-w-48 flex-1 items-center gap-2 rounded-lg border border-transparent bg-surface px-3 text-fg-muted shadow-sm focus-within:border-accent-line">
          <Search size={16} />
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={tr('menuModels.search')}
            aria-label={tr('menuModels.search')}
            className="min-w-0 flex-1 text-meta text-fg outline-none"
          />
        </label>
        <select
          value={selectedSource}
          aria-label={tr('modelDetails.channel')}
          onChange={e => {
            setSource(e.target.value)
            setEditedOnly(false)
          }}
          className="h-9 w-48 max-w-full truncate rounded-lg bg-surface px-3 text-meta text-fg-secondary shadow-sm @max-[550px]:flex-1"
        >
          <option value="">{tr('modelDetails.all')}</option>
          {groups.map(group => (
            <optgroup key={group} label={group}>
              {[...sources]
                .filter(([, s]) => s.group === group)
                .map(([key, s]) => (
                  <option key={key} value={key}>
                    {s.label}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
        {count > 0 && (
          <button
            aria-pressed={onlyEdited}
            className={cn(
              'h-9 rounded-lg border px-3 text-meta',
              onlyEdited
                ? 'border-accent-line bg-accent-soft text-accent-fg'
                : 'border-line bg-surface text-fg-secondary',
            )}
            onClick={() => setEditedOnly(!onlyEdited)}
          >
            {tr('modelDetails.editedCount', { n: count })}
          </button>
        )}
      </div>
      {!filtered.length && (
        <div className="rounded-xl bg-surface p-6 text-center text-meta text-fg-muted">
          {tr(
            !hasModels
              ? 'modelDetails.noModels'
              : !sources.size
                ? 'modelDetails.hidden'
                : 'session.ModelSourceMenu.noMatchingModels',
          )}
        </div>
      )}
      <div className="grid grid-cols-1 gap-3.5 @min-[570px]:grid-cols-2 @min-[820px]:grid-cols-3">
        {filtered.map(card => {
          const { selected, id, custom } = card
          const ref = reference(selected)
          const price = custom?.price ?? referencePrice(selected, ref)
          const description =
            modelRoleGuide(id, custom)?.main?.replace(/^[^：]{1,15}：/, '') ||
            ref?.description ||
            tr('modelDetails.none')
          const sourceLabel = custom?.price
            ? selected.label + ' · ' + tr('modelDetails.custom')
            : card.choices.length === 1
              ? selected.label
              : tr('modelDetails.sources', { n: card.choices.length })
          const context =
            selected.context ??
            (selected.target.channel === 'platform' ? sharedWindow(id, lists, windows) : null) ??
            ref?.context ??
            defaultWindow(id)
          return (
            <button
              type="button"
              key={id}
              data-model-id={id}
              aria-label={tr('modelDetails.edit', { model: card.name })}
              onClick={() => setEditing(id)}
              className="group flex min-w-0 flex-col items-stretch rounded-2xl border border-line-subtle bg-surface p-4 text-left shadow-sm transition hover:border-accent-line hover:shadow-md motion-safe:hover:-translate-y-0.5 @min-[940px]:px-[18px]"
            >
              <span className="flex items-center gap-2">
                <ModelIdentity {...card} />
                <Pencil className="shrink-0 text-fg-faint group-hover:text-accent-fg" size={14} />
              </span>
              <span
                className="mt-3.5 mb-2 line-clamp-2 text-meta leading-relaxed break-words text-fg-secondary"
                title={description}
              >
                {description}
              </span>
              <span className="mt-auto flex items-center justify-between gap-2 text-label text-fg-muted">
                <span className={cn('truncate', custom?.price && 'font-medium text-accent-fg')} title={sourceLabel}>
                  {sourceLabel}
                </span>
                {card.old && <span className="shrink-0 rounded bg-subtle px-1">{tr('menuModels.old')}</span>}
              </span>
              <span className="mt-3 grid grid-cols-[1fr_1fr_1.15fr] gap-1.5 border-t border-line-subtle pt-3 text-label text-fg-muted tabular-nums">
                {price ? (
                  (['input', 'output'] as const).map(key => (
                    <span key={key} className="min-w-0">
                      {tr(`modelDetails.${key}`)}
                      <strong
                        className="mt-1 block truncate text-ui font-semibold text-fg"
                        title={CURRENCY_SYMBOL[price.currency] + price[key]}
                      >
                        {CURRENCY_SYMBOL[price.currency]}
                        {price[key]}
                      </strong>
                    </span>
                  ))
                ) : (
                  <span className="col-span-2">
                    {tr('modelDetails.unknown')}
                    <span className="mt-1 flex items-center gap-1 text-meta font-medium text-accent-fg">
                      {tr('modelDetails.enter')} <ArrowRight size={13} />
                    </span>
                  </span>
                )}
                <span className="min-w-0 text-right">
                  {tr('modelDetails.context')}
                  <strong
                    className="mt-1 block truncate text-ui font-semibold text-fg"
                    title={context?.toLocaleString()}
                  >
                    {context
                      ? context % 1000 === 0
                        ? formatTokens(context)
                        : context.toLocaleString('en-US')
                      : tr('modelDetails.auto')}
                  </strong>
                </span>
              </span>
            </button>
          )
        })}
      </div>
      {dialog && (
        <PriceDialog
          key={dialog.id}
          card={dialog}
          details={modelDetails}
          reference={reference}
          close={() => setEditing('')}
          saved={key => {
            setLastEdited(prev => ({ ...prev, [dialog.id]: key }))
            setEditing('')
          }}
        />
      )}
    </div>
  )
}

function parsePrice(
  currency: ModelTokenPrice['currency'],
  inputText: string,
  outputText: string,
): ModelTokenPrice | null | 'invalid' {
  const a = inputText.trim()
  const b = outputText.trim()
  if (!a && !b) return null
  if (!a || !b) return 'invalid'
  const input = Number(a)
  const output = Number(b)
  if (!Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) return 'invalid'
  return { currency, input, output }
}

type PriceDraft = { currency: ModelTokenPrice['currency']; input: string; output: string }
function priceDraft(price?: ModelTokenPrice): PriceDraft {
  return {
    currency: price?.currency ?? 'USD',
    input: price ? String(price.input) : '',
    output: price ? String(price.output) : '',
  }
}

function PriceDialog({
  card,
  details,
  reference,
  close,
  saved,
}: {
  card: ModelCard
  details: Record<string, ModelDetail>
  reference: (option: ModelOption) => CloudModelReference | undefined
  close: () => void
  saved: (key: string) => void
}) {
  const toast = useToast()
  const [source, setSource] = useState(card.selected.source)
  const [drafts, setDrafts] = useState<Record<string, PriceDraft>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const option = card.choices.find(item => item.source === source)
  useEffect(() => {
    if (!option) close()
  }, [option, close])
  if (!option) return null
  const { key, target } = option
  const detail = details[key]
  const ref = reference(option)
  const price = referencePrice(option, ref)
  const guide = modelRoleGuide(card.id, detail, ref?.description)
  const draft = drafts[key] ?? priceDraft(detail?.price)

  function change(patch: Partial<PriceDraft>) {
    setDrafts(prev => ({ ...prev, [key]: { ...draft, ...patch } }))
    setError('')
  }
  async function save(value: ModelTokenPrice | null | 'invalid') {
    if (value === 'invalid') {
      setError(tr('modelDetails.invalidPrice'))
      return
    }
    if (!bridge?.setModelDetail) {
      setError(tr('modelDetails.error'))
      return
    }
    // 设置接口整体替换记录。保留旧版本已保存的说明，公开目录中的文字只用于展示。
    const next: ModelDetail = { ...detail }
    if (value) next.price = value
    else delete next.price
    setBusy(true)
    try {
      await bridge.setModelDetail({ target, detail: Object.keys(next).length ? next : null })
      toast(tr(value ? 'modelDetails.priceSaved' : 'modelDetails.restored'))
      saved(key)
    } catch {
      setError(tr('modelDetails.error'))
      setBusy(false)
    }
  }
  return (
    <ConfirmDialog
      wide
      title={<ModelIdentity {...card} />}
      busy={busy}
      error={error}
      cancelLabel={tr('customApi.cancel')}
      confirmLabel={tr('modelDetails.save')}
      extra={{ label: tr('modelDetails.restore'), onClick: () => void save(null) }}
      onCancel={close}
      onConfirm={() => void save(parsePrice(draft.currency, draft.input, draft.output))}
      description={
        <fieldset disabled={busy} className="grid min-w-0 gap-4 text-meta">
          <label className="grid gap-1">
            {tr('modelDetails.channel')}
            <select
              className={INPUT}
              value={option.source}
              onChange={e => {
                setSource(e.target.value)
                setError('')
              }}
            >
              {card.choices.map(choice => (
                <option key={choice.key} value={choice.source}>
                  {choice.label}
                  {details[choice.key]?.price && ' · ' + tr('modelDetails.editedBadge')}
                </option>
              ))}
            </select>
          </label>
          {price && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-app p-3">
              <div className="min-w-0">
                <b>{tr('modelDetails.apiPrice')}</b>
                <div className="text-label text-fg-muted">
                  {tr('modelDetails.input')} {CURRENCY_SYMBOL[price.currency]}
                  {price.input} · {tr('modelDetails.output')} {CURRENCY_SYMBOL[price.currency]}
                  {price.output}
                </div>
              </div>
              <Button
                variant="ghost"
                className="bg-accent-soft text-accent-fg"
                onClick={() => change(priceDraft(price))}
              >
                {tr('modelDetails.fillReference')}
              </Button>
            </div>
          )}
          <dl className="grid gap-4 select-text sm:grid-cols-2">
            <div>
              <dt className="font-semibold">
                {tr('modelDetails.main')}
                {!detail?.main && ref?.description && ' · OpenRouter'}
              </dt>
              <dd className="mt-1 whitespace-pre-line break-words text-fg">{guide?.main || tr('modelDetails.none')}</dd>
            </div>
            <div>
              <dt className="font-semibold">{tr('modelDetails.evaluator')}</dt>
              <dd className="mt-1 whitespace-pre-line break-words text-fg">
                {guide?.evaluator || tr('modelDetails.none')}
              </dd>
            </div>
          </dl>
          <div>
            <b>{tr('modelDetails.price')}</b>
            <div className="my-2 grid grid-cols-[5rem_minmax(0,1fr)_minmax(0,1fr)] gap-2">
              <select
                className={INPUT}
                aria-label={tr('modelDetails.currency')}
                value={draft.currency}
                onChange={e => change({ currency: e.target.value as ModelTokenPrice['currency'] })}
              >
                {MODEL_PRICE_CURRENCIES.map(currency => (
                  <option key={currency}>{currency}</option>
                ))}
              </select>
              {(['input', 'output'] as const).map(field => (
                <input
                  key={field}
                  className={INPUT}
                  inputMode="decimal"
                  value={draft[field]}
                  aria-label={tr(`modelDetails.${field}`)}
                  placeholder={tr(`modelDetails.${field}`)}
                  onChange={e => change({ [field]: e.target.value })}
                />
              ))}
            </div>
            <p className="text-label text-fg-muted">{tr('modelDetails.priceHint')}</p>
          </div>
        </fieldset>
      }
    />
  )
}
