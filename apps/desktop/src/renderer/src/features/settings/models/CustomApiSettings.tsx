// 设置 › 模型通道 › 自定义 API（docs/ui/custom-api.md §3.1）：接口列表、添加 / 编辑对话框、测试连接、读取模型、计价参照。
// Key 只进不出：对话框里 Key 留空表示不改，附加请求头已保存的值显示为打码
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, CheckCircle2, ChevronRight, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import {
  autoAudioInput,
  autoImageInput,
  officialModels,
  officialPrice,
  type ImageInputReason,
} from '@pixelsky/protocol'
import { Button, EngineIcon, IconButton, Select, Spinner, Switch, cn } from '@/ui'
import { formatMultiplier } from '@/features/account/platform'
import { protocolExecutors } from '@/features/model-channels/channelModel'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '@/i18n/core'
import {
  readProviderModels,
  readRelayBilling,
  removeProvider,
  saveProvider,
  testProvider,
  useProviders,
} from '@/features/account/providers'
import type {
  ProviderAuth,
  ProviderInput,
  ProviderModel,
  ProviderProtocol,
  ProviderTemplate,
  ProviderTestResult,
  ProviderView,
  RelayBilling,
} from '../../../../../shared/types/providers'
import { FIELD } from '../engines/parts'
import { ContextWindowInput } from './ContextWindowInput'
import { mergeLatest, parseMultiplierText, shouldConfirmClose, type ProviderDraft } from './providerDraft'
import { multiplierText, newApiSuggestion, referenceModel } from './relayBilling'
import { useUnsavedCheck } from '../unsavedEdits'

/** 打码的请求头值，和主进程 MASKED_SECRET 一致 */
const MASKED = '••••••••'

/** 模型的「看图」：自动按协议和模型名判断（protocol 的 autoImageInput），或者用户指定 */
type ImagesChoice = 'auto' | 'yes' | 'no'

/** 模型行下面那行小字：为什么能 / 不能看图 */
function imagesWhy(m: ProviderModel, guess: { images: boolean; reason: ImageInputReason }): string {
  if (m.images === true) return tr('customApi.imagesWhy.manualYes')
  if (m.images === false) return tr('customApi.imagesWhy.manualNo')
  const can = tr(guess.images ? 'customApi.imagesCan' : 'customApi.imagesCannot')
  if (guess.reason === 'builtin') return tr('customApi.imagesWhy.builtin', { p0: can })
  if (guess.reason === 'prefix') return tr('customApi.imagesWhy.prefix', { p0: can, p1: m.id.split('/')[0] + '/' })
  if (guess.reason === 'vision') return tr('customApi.imagesWhy.vision')
  return tr(guess.images ? 'customApi.imagesWhy.protocolYes' : 'customApi.imagesWhy.protocolNo')
}

/** 模型行下面那行小字：为什么能 / 不能听音频（docs/ui/codex-audio-input.md §2） */
function audioWhy(m: ProviderModel): string {
  if (m.audio === true) return tr('customApi.audioWhy.manualYes')
  if (m.audio === false) return tr('customApi.audioWhy.manualNo')
  return tr('customApi.audioWhy.auto', {
    p0: tr(autoAudioInput(m.id) ? 'customApi.audioCan' : 'customApi.audioCannot'),
  })
}

const TEMPLATES: Record<Exclude<ProviderTemplate, 'custom'>, { protocol: ProviderProtocol; baseUrl: string }> = {
  anthropic: { protocol: 'anthropic', baseUrl: 'https://api.anthropic.com' },
  openai: { protocol: 'responses', baseUrl: 'https://api.openai.com/v1' },
  google: { protocol: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com' },
}

/** 新接口默认的认证方式（Gemini 不看这一项，Key 总是放 x-goog-api-key） */
const defaultAuth = (p: ProviderProtocol): ProviderAuth =>
  p === 'anthropic' || p === 'gemini' ? 'x-api-key' : 'bearer'

export const protocolLabel = (p: ProviderProtocol): string =>
  p === 'anthropic'
    ? tr('customApi.protocolAnthropic')
    : p === 'chat'
      ? tr('customApi.protocolChat')
      : p === 'gemini'
        ? tr('customApi.protocolGemini')
        : tr('customApi.protocolResponses')

const PROTOCOLS = [
  {
    value: 'anthropic',
    label: 'customApi.protocolAnthropic',
    path: '/v1/messages',
    desc: 'modelChannels.protocol.anthropic',
  },
  {
    value: 'responses',
    label: 'customApi.protocolResponses',
    path: '/v1/responses',
    desc: 'modelChannels.protocol.responses',
  },
  { value: 'chat', label: 'customApi.protocolChat', path: '/v1/chat/completions', desc: 'modelChannels.protocol.chat' },
  {
    value: 'gemini',
    label: 'customApi.protocolGemini',
    path: '/v1beta/models/…:generateContent',
    desc: 'modelChannels.protocol.gemini',
  },
] as const satisfies ReadonlyArray<{ value: ProviderProtocol; label: string; path: string; desc: string }>

export function CustomApiSettings() {
  useI18n()
  const providers = useProviders()
  const [editing, setEditing] = useState<ProviderView | 'new' | null>(null)
  const [removing, setRemoving] = useState<ProviderView | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  return (
    <div data-setting-title={tr('settings.models.ModelsSection.customApi')} className="mt-3 scroll-mt-4">
      <div className="mb-2 flex items-start justify-between gap-3">
        <p className="text-meta text-fg-muted">{tr('customApi.intro')}</p>
        <Button variant="outline" icon={Plus} onClick={() => setEditing('new')}>
          {tr('customApi.add')}
        </Button>
      </div>
      {(!providers.persistent || providers.warning) && (
        <p className="mb-2 flex items-center gap-1.5 text-meta text-warn">
          <AlertTriangle size={13} className="shrink-0" />
          {providers.warning ? translateMessage(providers.warning) : tr('customApi.notPersistent')}
        </p>
      )}
      {providers.providers.length === 0 ? (
        <div className="rounded-lg border border-dashed border-line px-4 py-4 text-meta text-fg-muted">
          {tr('customApi.empty')}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl bg-surface shadow-sm">
          {providers.providers.map(p => (
            <ProviderRow key={p.id} p={p} onEdit={() => setEditing(p)} onRemove={() => setRemoving(p)} />
          ))}
        </div>
      )}
      {editing && <ProviderDialog provider={editing === 'new' ? null : editing} close={() => setEditing(null)} />}
      {removing && (
        <ConfirmDialog
          danger
          title={tr('customApi.deleteTitle', { p0: removing.name })}
          description={tr('customApi.deleteBody')}
          confirmLabel={tr('customApi.delete')}
          cancelLabel={tr('customApi.cancel')}
          busy={busy}
          error={error}
          onCancel={() => {
            setRemoving(null)
            setError(null)
          }}
          onConfirm={() => {
            setBusy(true)
            removeProvider(removing.id)
              .then(() => setRemoving(null))
              .catch(e => setError(translateMessage((e as Error).message)))
              .finally(() => setBusy(false))
          }}
        />
      )}
    </div>
  )
}

/** 列表里的协议短名（完整名放鼠标提示） */
const PROTOCOL_SHORT: Record<ProviderProtocol, string> = {
  anthropic: 'Anthropic',
  responses: 'Responses',
  chat: 'Chat',
  gemini: 'Gemini',
}

function Tag({ tone, children }: { tone?: 'danger' | 'warn'; children: ReactNode }) {
  return (
    <span
      className={cn(
        'rounded-[5px] px-1.5 py-px text-label whitespace-nowrap',
        tone === 'danger'
          ? 'bg-danger/10 text-danger'
          : tone === 'warn'
            ? 'bg-warn/12 text-warn'
            : 'bg-subtle text-fg-muted',
      )}
    >
      {children}
    </span>
  )
}

/**
 * 接口列表的一行（docs/ui/custom-api.md §16）：名称、地址各自截断；谁来执行、协议、模型数和状态标签放右边不截断。
 * 整行点开编辑，删除悬停 / 聚焦时出现
 */
function ProviderRow({ p, onEdit, onRemove }: { p: ProviderView; onEdit: () => void; onRemove: () => void }) {
  return (
    <div className="group flex items-center gap-1 border-t border-line-subtle pr-2 first:border-t-0 hover:bg-hover">
      <button
        type="button"
        onClick={onEdit}
        title={tr('customApi.edit')}
        className="flex min-w-0 flex-1 items-center gap-3 py-2.5 pl-4 text-left"
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-ui text-fg">{p.name}</span>
            <span className="flex shrink-0 items-center gap-1.5">
              <span className="flex items-center gap-0.5">
                {protocolExecutors(p.protocol).map(e => (
                  <EngineIcon key={e} engine={e} size={14} />
                ))}
              </span>
              <span title={protocolLabel(p.protocol)}>
                <Tag>
                  <span className="font-mono">{PROTOCOL_SHORT[p.protocol]}</span>
                </Tag>
              </span>
              {p.models.length > 0 && (
                <span className="text-meta text-fg-muted tabular-nums">
                  {tr('customApi.modelCount', { n: p.models.length })}
                </span>
              )}
            </span>
          </span>
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate font-mono text-meta text-fg-muted">{p.baseUrl}</span>
            <span className="flex shrink-0 items-center gap-1.5">
              {!p.keyHint && <Tag tone="danger">{tr('customApi.noKey')}</Tag>}
              {p.models.length === 0 && <Tag tone="warn">{tr('customApi.modelCount', { n: 0 })}</Tag>}
              {p.insecure && <Tag tone="warn">{tr('customApi.insecure')}</Tag>}
              {p.costMultiplier != null && <Tag>{formatMultiplier(p.costMultiplier)}</Tag>}
            </span>
          </span>
        </span>
        <ChevronRight size={14} strokeWidth={1.5} className="shrink-0 text-fg-faint" />
      </button>
      <IconButton
        icon={Trash2}
        label={tr('customApi.delete')}
        onClick={onRemove}
        className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100"
      />
    </div>
  )
}

/** 附加请求头：每行「名称: 值」 */
export function parseHeaderLines(text: string): { headers: Record<string, string>; bad: string | null } {
  const headers: Record<string, string> = {}
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const i = line.indexOf(':')
    const name = i > 0 ? line.slice(0, i).trim() : ''
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/.test(name)) return { headers, bad: line }
    headers[name] = line.slice(i + 1).trim()
  }
  return { headers, bad: null }
}

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-meta font-medium text-fg-secondary">{label}</span>
      {children}
      {hint && <span className="text-meta text-fg-faint">{hint}</span>}
    </div>
  )
}

/** 已存接口在对话框里的样子（和对话框打开时的初始值一致） */
const draftOf = (p: ProviderView): ProviderDraft => ({
  template: p.template,
  name: p.name,
  protocol: p.protocol,
  baseUrl: p.baseUrl,
  apiKey: '',
  auth: p.auth,
  models: p.models,
  smallModel: p.smallModel,
  fallback: p.modelFallback,
  multiplier: p.costMultiplier == null ? '' : String(p.costMultiplier),
  headersText: p.headerNames.map(n => `${n}: ${MASKED}`).join('\n'),
})

function ProviderDialog({ provider, close }: { provider: ProviderView | null; close(): void }) {
  useI18n()
  const providers = useProviders()
  const [template, setTemplate] = useState<ProviderTemplate>(provider?.template ?? 'anthropic')
  const [name, setName] = useState(provider?.name ?? '')
  const [protocol, setProtocol] = useState<ProviderProtocol>(provider?.protocol ?? 'anthropic')
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? TEMPLATES.anthropic.baseUrl)
  const [apiKey, setApiKey] = useState('')
  const [auth, setAuth] = useState<ProviderAuth>(provider?.auth ?? 'x-api-key')
  const [models, setModels] = useState<ProviderModel[]>(provider?.models ?? [])
  // 上下文长度填得不对的模型：有的话不能保存
  const [badContext, setBadContext] = useState<ReadonlySet<string>>(new Set())
  // 上下文长度输入框里文字和当前值对不上的模型（打字中就记，Esc 不离开输入框也能拦住）
  const [dirtyContext, setDirtyContext] = useState<ReadonlySet<string>>(new Set())
  const [newModel, setNewModel] = useState('')
  const [smallModel, setSmallModel] = useState<string | null>(provider?.smallModel ?? null)
  const [fallback, setFallback] = useState(provider?.modelFallback ?? true)
  const [multiplier, setMultiplier] = useState(
    provider?.costMultiplier === null || provider?.costMultiplier === undefined ? '' : String(provider.costMultiplier),
  )
  const [headersText, setHeadersText] = useState((provider?.headerNames ?? []).map(n => `${n}: ${MASKED}`).join('\n'))
  const [busy, setBusy] = useState<'save' | 'test' | 'models' | 'billing' | null>(null)
  const [billing, setBilling] = useState<RelayBilling | null>(null)
  const [billingGroup, setBillingGroup] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<ProviderTestResult | null>(null)
  const [readCount, setReadCount] = useState<number | null>(null)
  const official = useMemo(
    () => officialModels(protocol === 'anthropic' ? 'anthropic' : protocol === 'gemini' ? 'google' : 'openai'),
    [protocol],
  )
  // 打开时的草稿快照：关闭前和当前内容比，有改动先确认，免得误碰空白处 / Esc 丢掉刚填的 Key 和模型
  const draft: ProviderDraft = {
    template,
    name,
    protocol,
    baseUrl,
    apiKey,
    auth,
    models,
    smallModel,
    fallback,
    multiplier,
    headersText,
  }
  const contextInvalid = models.some(m => badContext.has(m.id))
  const initialDraft = useRef(draft)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  // 点空白处要 mousedown 和 click 都落在背景上才关，避免在输入框里拖选文字时松手在外面误关
  const backdropDown = useRef(false)
  // 关设置、切分区也问（unsavedEdits.tsx）
  useUnsavedCheck(() =>
    shouldConfirmClose({
      initial: initialDraft.current,
      current: draft,
      newModel,
      contextInvalid,
      contextDirty: models.some(m => dirtyContext.has(m.id)),
    }),
  )
  const requestClose = (): void => {
    // 「新增模型」输入框里还有没添加的字、认不出的上下文长度也算没存的改动
    const contextDirty = models.some(m => dirtyContext.has(m.id))
    if (shouldConfirmClose({ initial: initialDraft.current, current: draft, newModel, contextInvalid, contextDirty }))
      setConfirmDiscard(true)
    else close()
  }

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    document.querySelector<HTMLElement>('[data-provider-dialog] input')?.focus()
    return () => {
      if (previous?.isConnected) previous.focus()
    }
  }, [])

  const pickTemplate = (t: ProviderTemplate): void => {
    setTemplate(t)
    if (t === 'custom') return
    setProtocol(TEMPLATES[t].protocol)
    setBaseUrl(TEMPLATES[t].baseUrl)
    setAuth(defaultAuth(TEMPLATES[t].protocol))
    if (!name.trim()) setName(t === 'anthropic' ? 'Anthropic' : t === 'google' ? 'Google AI Studio' : 'OpenAI')
  }

  const input = (d: ProviderDraft = draft): ProviderInput | null => {
    const parsed = parseHeaderLines(d.headersText)
    if (parsed.bad) {
      setError(tr('customApi.headersBad', { p0: parsed.bad }))
      return null
    }
    const costMultiplier = parseMultiplierText(d.multiplier)
    if (costMultiplier === undefined) {
      setError(tr('customApi.multiplierBad'))
      return null
    }
    return {
      ...(provider ? { id: provider.id } : {}),
      name: d.name,
      template: d.template,
      protocol: d.protocol,
      baseUrl: d.baseUrl,
      auth: d.auth,
      models: d.models,
      // 只发还在模型列表里的后台小模型
      smallModel:
        d.protocol === 'anthropic' && d.smallModel && d.models.some(m => m.id === d.smallModel) ? d.smallModel : null,
      modelFallback: d.fallback,
      costMultiplier,
      ...(d.apiKey.trim() ? { apiKey: d.apiKey.trim() } : {}),
      headers: parsed.headers,
    }
  }

  const run = async (kind: 'save' | 'test' | 'models' | 'billing'): Promise<void> => {
    // 对话框开着时这个接口在别处（另一个设置窗口）改过：保存时这边没动的字段用最新的
    const latest = provider && providers.providers.find(p => p.id === provider.id)
    const data = input(
      kind === 'save' && latest && latest.updatedAt !== provider.updatedAt
        ? mergeLatest(initialDraft.current, draft, draftOf(latest))
        : draft,
    )
    if (!data) return
    setBusy(kind)
    setError(null)
    if (kind === 'test') setResult(null)
    if (kind === 'models') setReadCount(null)
    if (kind === 'billing') setBilling(null)
    try {
      if (kind === 'save') {
        await saveProvider(data)
        close()
      } else if (kind === 'test') setResult(await testProvider(data))
      else if (kind === 'billing') {
        const b = await readRelayBilling(data)
        setBilling(b)
        // 都等用户点「填入」再写进输入框；new-api 默认选倍率最低的分组
        if (b.kind === 'new-api') setBillingGroup(b.groups[0]?.name ?? '')
      } else {
        const ids = await readProviderModels(data)
        setModels(current => [...current, ...ids.filter(id => !current.some(m => m.id === id)).map(id => ({ id }))])
        setReadCount(ids.length)
      }
    } catch (e) {
      setError(translateMessage((e as Error).message))
    } finally {
      setBusy(null)
    }
  }

  const addModel = (): void => {
    const id = newModel.trim()
    if (id && !models.some(m => m.id === id)) setModels([...models, { id }])
    setNewModel('')
  }
  const patchModel = (id: string, patch: Partial<ProviderModel>): void =>
    setModels(models.map(m => (m.id === id ? { ...m, ...patch } : m)))

  const title = provider ? tr('customApi.titleEdit') : tr('customApi.titleAdd')
  const locked = busy !== null
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-provider-dialog
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4"
      onMouseDown={e => {
        backdropDown.current = e.target === e.currentTarget
      }}
      onClick={e => {
        const full = backdropDown.current && e.target === e.currentTarget
        backdropDown.current = false
        if (full && !locked) requestClose()
      }}
      onKeyDown={e => {
        e.stopPropagation()
        if (e.key === 'Escape' && !locked && !e.nativeEvent.isComposing) requestClose()
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-line-card bg-popover shadow-menu">
        <header className="flex shrink-0 items-center gap-2 border-b border-line px-5 py-3">
          <h2 className="flex-1 text-ui font-semibold">{title}</h2>
          <IconButton icon={X} label={tr('customApi.close')} disabled={locked} onClick={requestClose} />
        </header>
        <div className="flex min-h-0 flex-col gap-4 overflow-auto p-5">
          {!provider && (
            <Field label={tr('customApi.template')}>
              <div className="flex flex-wrap gap-2">
                {(['anthropic', 'openai', 'google', 'custom'] as const).map(t => (
                  <button
                    key={t}
                    type="button"
                    aria-pressed={template === t}
                    onClick={() => pickTemplate(t)}
                    className={cn(
                      'rounded-md border px-3 py-1.5 text-ui',
                      template === t
                        ? 'border-line-strong bg-selected text-fg'
                        : 'border-line text-fg-secondary hover:bg-hover',
                    )}
                  >
                    {t === 'anthropic'
                      ? tr('customApi.templateAnthropic')
                      : t === 'openai'
                        ? tr('customApi.templateOpenai')
                        : t === 'google'
                          ? tr('customApi.templateGoogle')
                          : tr('customApi.templateCustom')}
                  </button>
                ))}
              </div>
            </Field>
          )}
          <Field label={tr('customApi.name')}>
            <input
              className={FIELD}
              value={name}
              maxLength={60}
              placeholder={tr('customApi.namePlaceholder')}
              onChange={e => setName(e.target.value)}
            />
          </Field>
          <Field label={tr('customApi.protocol')} hint={provider ? tr('customApi.protocolLocked') : undefined}>
            {/* 四张单选卡：协议决定交给哪个执行者跑（docs/ui/model-channels.md §2.2） */}
            <div role="radiogroup" aria-label={tr('customApi.protocol')} className="grid gap-2">
              {PROTOCOLS.map(p => {
                const selected = protocol === p.value
                const locked = !!provider || template !== 'custom'
                return (
                  <button
                    key={p.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={locked && !selected}
                    onClick={() => {
                      if (locked || selected) return
                      setProtocol(p.value)
                      setAuth(defaultAuth(p.value))
                    }}
                    className={cn(
                      'flex items-start gap-2.5 rounded-lg border px-3 py-2 text-left disabled:opacity-45',
                      selected ? 'border-line-strong bg-selected' : 'border-line hover:bg-hover',
                      locked && 'cursor-default',
                    )}
                  >
                    <span
                      className={cn(
                        'mt-1 flex size-3.5 shrink-0 items-center justify-center rounded-full border',
                        selected ? 'border-accent' : 'border-line-strong',
                      )}
                    >
                      {selected && <span className="size-1.5 rounded-full bg-accent" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2">
                        <span className="text-ui font-medium text-fg">{tr(p.label)}</span>
                        <span className="font-mono text-label text-fg-faint">{p.path}</span>
                      </span>
                      <span className="block text-meta text-fg-muted">{tr(p.desc)}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          </Field>
          <Field label={tr('customApi.baseUrl')} hint={tr('customApi.baseUrlHint')}>
            <input
              className={cn(FIELD, 'font-mono')}
              value={baseUrl}
              spellCheck={false}
              placeholder={
                protocol === 'anthropic' || protocol === 'gemini'
                  ? 'https://api.example.com'
                  : 'https://api.example.com/v1'
              }
              onChange={e => setBaseUrl(e.target.value)}
            />
          </Field>
          <Field
            label={tr('customApi.apiKey')}
            hint={provider?.keyHint ? tr('customApi.apiKeyKeep', { p0: provider.keyHint }) : undefined}
          >
            <input
              className={cn(FIELD, 'font-mono')}
              type="password"
              autoComplete="off"
              value={apiKey}
              spellCheck={false}
              placeholder={tr('customApi.apiKeyPlaceholder')}
              onChange={e => setApiKey(e.target.value)}
            />
          </Field>
          {/* Gemini 的 Key 总是放 x-goog-api-key，没得选 */}
          {protocol !== 'gemini' && (
            <Field label={tr('customApi.auth')}>
              <Select<ProviderAuth>
                label={tr('customApi.auth')}
                className="w-full max-w-lg"
                value={auth}
                onChange={setAuth}
                options={[
                  { value: 'x-api-key', label: tr('customApi.authXApiKey') },
                  { value: 'bearer', label: tr('customApi.authBearer') },
                ]}
              />
            </Field>
          )}

          <Field label={tr('customApi.models')}>
            <div className="flex max-w-lg gap-2">
              <input
                className={cn(FIELD, 'font-mono')}
                value={newModel}
                spellCheck={false}
                placeholder={tr('customApi.modelPlaceholder')}
                onChange={e => setNewModel(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    addModel()
                  }
                }}
              />
              <Button variant="outline" icon={Plus} onClick={addModel} disabled={!newModel.trim()}>
                {tr('customApi.addModel')}
              </Button>
              <Button
                variant="outline"
                icon={RefreshCw}
                disabled={locked}
                onClick={() => void run('models')}
                className="shrink-0"
              >
                {busy === 'models' ? tr('customApi.reading') : tr('customApi.readModels')}
              </Button>
            </div>
            {readCount !== null && (
              <span className="text-meta text-fg-faint">{tr('customApi.readModelsDone', { n: readCount })}</span>
            )}
            {models.length > 0 && (
              <div className="mt-1 overflow-hidden rounded-lg border border-line">
                {models.map(m => {
                  const auto = officialPrice(m.id)
                  const guess = protocol === 'gemini' ? null : autoImageInput(m.id, protocol)
                  // 第一行模型名和删除，第二行上下文、计价参照、看图，最后一行是看图的判断依据
                  return (
                    <div
                      key={m.id}
                      className="flex flex-col gap-1.5 border-t border-line-subtle px-3 py-2 first:border-t-0"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="min-w-0 flex-1 truncate font-mono text-meta text-fg">{m.id}</span>
                        <IconButton
                          icon={X}
                          label={tr('customApi.removeModel', { p0: m.id })}
                          onClick={() => {
                            setModels(models.filter(x => x.id !== m.id))
                            // 一并去掉这个模型的「填错 / 改过」标记：再加回同名模型时不会残留，保存一直灰着
                            const without = (prev: ReadonlySet<string>) => new Set([...prev].filter(id => id !== m.id))
                            setBadContext(without)
                            setDirtyContext(without)
                            // 删的是后台小模型：回到「默认」，别让下拉框显示空、保存时还带着删掉的模型
                            if (smallModel === m.id) setSmallModel(null)
                          }}
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <ContextWindowInput
                          value={m.contextWindow ?? null}
                          onChange={contextWindow => patchModel(m.id, { contextWindow })}
                          onDraftDirty={dirty =>
                            setDirtyContext(prev => {
                              if (prev.has(m.id) === dirty) return prev
                              const next = new Set(prev)
                              if (dirty) next.add(m.id)
                              else next.delete(m.id)
                              return next
                            })
                          }
                          onValidity={ok =>
                            setBadContext(prev => {
                              const next = new Set(prev)
                              if (ok) next.delete(m.id)
                              else next.add(m.id)
                              return next
                            })
                          }
                        />
                        <Select<string>
                          label={tr('customApi.priceRef')}
                          className="w-52"
                          mono
                          value={m.priceRef ?? ''}
                          onChange={v => patchModel(m.id, { priceRef: v || null })}
                          options={[
                            {
                              value: '',
                              label: auto ? tr('customApi.priceAuto', { p0: auto.model }) : tr('customApi.priceNone'),
                            },
                            ...official.map(o => ({ value: o, label: o })),
                          ]}
                        />
                        {guess && (
                          <Select<ImagesChoice>
                            label={tr('customApi.images')}
                            className="w-36"
                            value={m.images === true ? 'yes' : m.images === false ? 'no' : 'auto'}
                            onChange={v => patchModel(m.id, { images: v === 'auto' ? null : v === 'yes' })}
                            options={[
                              {
                                value: 'auto',
                                label: tr('customApi.imagesAuto', {
                                  p0: tr(guess.images ? 'customApi.imagesYes' : 'customApi.imagesNo'),
                                }),
                              },
                              { value: 'yes', label: tr('customApi.imagesYes') },
                              { value: 'no', label: tr('customApi.imagesNo') },
                            ]}
                          />
                        )}
                        {protocol === 'responses' && (
                          <Select<ImagesChoice>
                            label={tr('customApi.audio')}
                            className="w-48"
                            value={m.audio === true ? 'yes' : m.audio === false ? 'no' : 'auto'}
                            onChange={v => patchModel(m.id, { audio: v === 'auto' ? null : v === 'yes' })}
                            options={[
                              {
                                value: 'auto',
                                label: tr('customApi.audioAuto', {
                                  p0: tr(autoAudioInput(m.id) ? 'customApi.imagesYes' : 'customApi.imagesNo'),
                                }),
                              },
                              { value: 'yes', label: tr('customApi.audioYes') },
                              { value: 'no', label: tr('customApi.audioNo') },
                            ]}
                          />
                        )}
                      </div>
                      {guess && (
                        <span
                          className={cn(
                            'text-label',
                            m.images == null && !guess.images ? 'text-warn' : 'text-fg-faint',
                          )}
                        >
                          {imagesWhy(m, guess)}
                        </span>
                      )}
                      {protocol === 'responses' && <span className="text-label text-fg-faint">{audioWhy(m)}</span>}
                    </div>
                  )
                })}
              </div>
            )}
            {models.length > 0 && protocol !== 'gemini' && (
              <span className="text-meta text-fg-faint">{tr('customApi.imagesNote')}</span>
            )}
          </Field>

          {protocol === 'anthropic' && (
            <Field label={tr('customApi.smallModel')} hint={tr('customApi.smallModelHint')}>
              <Select<string>
                label={tr('customApi.smallModel')}
                className="w-full max-w-lg"
                mono
                value={smallModel ?? ''}
                onChange={v => setSmallModel(v || null)}
                options={[
                  { value: '', label: tr('customApi.smallModelDefault') },
                  ...models.map(m => ({ value: m.id, label: m.id })),
                ]}
              />
            </Field>
          )}
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="text-meta font-medium text-fg-secondary">{tr('customApi.fallback')}</div>
              <div className="text-meta text-fg-faint">{tr('customApi.fallbackHint')}</div>
            </div>
            <Switch checked={fallback} label={tr('customApi.fallback')} onChange={setFallback} />
          </div>
          <Field label={tr('customApi.multiplier')} hint={tr('customApi.multiplierHint')}>
            <div className="flex items-center gap-2">
              <input
                className={cn(FIELD, 'w-32 font-mono')}
                inputMode="decimal"
                value={multiplier}
                spellCheck={false}
                placeholder="1"
                aria-invalid={parseMultiplierText(multiplier) === undefined}
                onChange={e => setMultiplier(e.target.value)}
              />
              <Button variant="outline" icon={RefreshCw} disabled={locked} onClick={() => void run('billing')}>
                {busy === 'billing' ? tr('customApi.reading') : tr('customApi.readBilling')}
              </Button>
            </div>
            {billing && (
              <BillingResult billing={billing} group={billingGroup} setGroup={setBillingGroup} apply={setMultiplier} />
            )}
          </Field>
          <Field label={tr('customApi.headers')} hint={tr('customApi.headersHint')}>
            <textarea
              className={cn(FIELD, 'min-h-16 font-mono text-meta')}
              value={headersText}
              spellCheck={false}
              placeholder="OpenAI-Organization: org-…"
              onChange={e => setHeadersText(e.target.value)}
            />
          </Field>

          {result && (
            <p className={cn('flex items-start gap-1.5 text-meta', result.ok ? 'text-success' : 'text-danger')}>
              {result.ok ? (
                <CheckCircle2 size={14} className="mt-px shrink-0" />
              ) : (
                <AlertTriangle size={14} className="mt-px shrink-0" />
              )}
              {result.ok
                ? result.model
                  ? tr('customApi.testOkModel', { p0: result.model })
                  : tr('customApi.testOk')
                : translateMessage(result.message)}
            </p>
          )}
          {contextInvalid && <p className="text-meta text-danger">{tr('customApi.contextWindowHint')}</p>}
          {error && <p className="text-meta text-danger">{error}</p>}
        </div>
        <footer className="flex shrink-0 items-center gap-2 border-t border-line px-5 py-3">
          <Button variant="outline" disabled={locked} onClick={() => void run('test')}>
            {busy === 'test' ? (
              <span className="inline-flex items-center gap-1.5">
                <Spinner />
                {tr('customApi.testing')}
              </span>
            ) : (
              tr('customApi.test')
            )}
          </Button>
          <span className="flex-1" />
          <Button variant="ghost" disabled={locked} onClick={requestClose}>
            {tr('customApi.cancel')}
          </Button>
          <Button variant="primary" disabled={locked || contextInvalid} onClick={() => void run('save')}>
            {busy === 'save' ? tr('customApi.saving') : tr('customApi.save')}
          </Button>
        </footer>
      </div>
      {confirmDiscard && (
        <ConfirmDialog
          title={tr('customApi.discardTitle')}
          description={tr('customApi.discardBody')}
          confirmLabel={tr('customApi.discard')}
          cancelLabel={tr('customApi.keepEditing')}
          busy={false}
          danger
          onConfirm={close}
          onCancel={() => setConfirmDiscard(false)}
        />
      )}
    </div>,
    document.body,
  )
}

/** 「从中转站读取」的结果：sub2api 已经填好；new-api 选分组后填入建议值；认不出时说原因 */
function BillingResult({
  billing,
  group,
  setGroup,
  apply,
}: {
  billing: RelayBilling
  group: string
  setGroup(name: string): void
  apply(text: string): void
}) {
  if (billing.kind === 'unknown') return <p className="text-meta text-fg-faint">{translateMessage(billing.message)}</p>
  if (billing.kind === 'sub2api')
    return (
      <div className="flex flex-col items-start gap-1.5 text-meta text-fg-secondary">
        <span>
          {tr('customApi.billingSub2api', { p0: multiplierText(billing.base) })}
          {billing.peak &&
            ' ' +
              tr(billing.peak.active ? 'customApi.billingPeakNow' : 'customApi.billingPeak', {
                p0: billing.peak.start,
                p1: billing.peak.end,
                p2: multiplierText(billing.peak.multiplier),
              })}
        </span>
        <Button variant="outline" onClick={() => apply(multiplierText(billing.base))}>
          {tr('customApi.billingApply', { p0: multiplierText(billing.base) })}
        </Button>
      </div>
    )
  const ref = referenceModel(billing)
  const value = newApiSuggestion(billing, group)
  if (!billing.groups.length) return <p className="text-meta text-fg-faint">{tr('customApi.billingNoGroups')}</p>
  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-line p-2.5 text-meta text-fg-secondary">
      <span>{tr('customApi.billingNewApi', { p0: billing.site ?? 'new-api' })}</span>
      <div className="flex flex-wrap items-center gap-2">
        <span>{tr('customApi.billingGroup')}</span>
        <Select<string>
          label={tr('customApi.billingGroup')}
          value={group}
          onChange={setGroup}
          options={billing.groups.map(g => ({ value: g.name, label: `${g.label} ×${multiplierText(g.ratio)}` }))}
        />
      </div>
      <span className="text-fg-faint">
        {ref
          ? tr('customApi.billingModel', { p0: ref.id, p1: multiplierText(ref.factor) })
          : tr('customApi.billingNoModel')}
        {billing.recharge !== null && ' ' + tr('customApi.billingRecharge', { p0: multiplierText(billing.recharge) })}
      </span>
      {value !== null && (
        <div>
          <Button variant="outline" onClick={() => apply(multiplierText(value))}>
            {tr('customApi.billingApply', { p0: multiplierText(value) })}
          </Button>
        </div>
      )}
    </div>
  )
}
