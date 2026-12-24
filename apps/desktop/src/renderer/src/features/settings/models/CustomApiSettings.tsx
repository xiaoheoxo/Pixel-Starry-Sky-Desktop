import { usePendingRemoval } from '../usePendingRemoval'
// 设置 › 模型通道 › 自定义 API（docs/ui/custom-api.md §3.1）：接口列表、添加 / 编辑对话框、测试连接、读取模型、计价参照。
// Key 只进不出：对话框里 Key 留空表示不改，附加请求头已保存的值显示为打码
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  Boxes,
  CheckCircle2,
  ChevronRight,
  Info,
  Link2,
  Maximize2,
  Minimize2,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react'
import { isMac } from '@/features/layout/keybindings'
import {
  ENGINES,
  autoAudioInput,
  autoImageInput,
  officialModels,
  officialPrice,
  type CloudModelReference,
  type ImageInputReason,
} from '@pixelsky/protocol'
import { bridge, useEngineState } from '@/features/engine'
import { Button, EngineIcon, IconButton, Select, Spinner, Switch, cn } from '@/ui'
import { formatMultiplier } from '@/features/account/platform'
import { protocolExecutors } from '@/features/model-channels/channelModel'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '@/i18n/core'
import {
  readProviderModels,
  readRelayBilling,
  getProviders,
  removeProvider,
  saveProvider,
  testProvider,
  useProviders,
} from '@/features/account/providers'
import type {
  ModelInfo,
  ProtocolProbe,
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
import { CcSwitchImportButton } from './CcSwitchImport'
import { formatTokens } from './tokenCount'
import {
  mergeLatest,
  parseDialogBox,
  parseMultiplierText,
  shouldConfirmClose,
  splitModelIds,
  type DialogBox,
  type ProviderDraft,
} from './providerDraft'
import { multiplierText, newApiSuggestion, referenceModel } from './relayBilling'
import { useUnsavedCheck } from '../unsavedEdits'

/** 打码的请求头值，和主进程 MASKED_SECRET 一致 */
const MASKED = '••••••••'

/** 模型的「看图」：自动按协议和模型名判断（protocol 的 autoImageInput），或者用户指定 */
type ImagesChoice = 'auto' | 'yes' | 'no'

/** 公开模型目录查到的（docs/magpie-learn.md 第 1 条）→ 存进模型的资料；没有可用字段给 null */
function infoOf(ref: CloudModelReference | undefined): ModelInfo | null {
  if (!ref) return null
  const info: ModelInfo = {
    ...(ref.context ? { context: ref.context } : {}),
    ...(ref.input ? { images: ref.input.image, audio: ref.input.audio } : {}),
  }
  return Object.keys(info).length ? info : null
}

/** 模型行下面那行小字：为什么能 / 不能看图 */
function imagesWhy(
  m: ProviderModel,
  guess: { images: boolean; reason: ImageInputReason },
  info: ModelInfo | null,
): string {
  if (m.images === true) return tr('customApi.imagesWhy.manualYes')
  if (m.images === false) return tr('customApi.imagesWhy.manualNo')
  if (info?.images !== undefined)
    return tr('customApi.imagesWhy.info', { p0: tr(info.images ? 'customApi.imagesCan' : 'customApi.imagesCannot') })
  const can = tr(guess.images ? 'customApi.imagesCan' : 'customApi.imagesCannot')
  if (guess.reason === 'builtin') return tr('customApi.imagesWhy.builtin', { p0: can })
  if (guess.reason === 'prefix') return tr('customApi.imagesWhy.prefix', { p0: can, p1: m.id.split('/')[0] + '/' })
  if (guess.reason === 'vision') return tr('customApi.imagesWhy.vision')
  return tr(guess.images ? 'customApi.imagesWhy.protocolYes' : 'customApi.imagesWhy.protocolNo')
}

/** 模型行下面那行小字：为什么能 / 不能听音频（docs/ui/codex-audio-input.md §2） */
function audioWhy(m: ProviderModel, info: ModelInfo | null): string {
  if (m.audio === true) return tr('customApi.audioWhy.manualYes')
  if (m.audio === false) return tr('customApi.audioWhy.manualNo')
  if (info?.audio !== undefined)
    return tr('customApi.audioWhy.info', { p0: tr(info.audio ? 'customApi.audioCan' : 'customApi.audioCannot') })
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
    short: 'Anthropic',
    label: 'customApi.protocolAnthropic',
    path: '/v1/messages',
    desc: 'modelChannels.protocol.anthropic',
  },
  {
    value: 'responses',
    short: 'OpenAI Responses',
    label: 'customApi.protocolResponses',
    path: '/v1/responses',
    desc: 'modelChannels.protocol.responses',
  },
  {
    value: 'chat',
    short: 'OpenAI Chat',
    label: 'customApi.protocolChat',
    path: '/v1/chat/completions',
    desc: 'modelChannels.protocol.chat',
  },
  {
    value: 'gemini',
    short: 'Gemini',
    label: 'customApi.protocolGemini',
    path: '/v1beta/models/…:generateContent',
    desc: 'modelChannels.protocol.gemini',
  },
] as const satisfies ReadonlyArray<{
  value: ProviderProtocol
  short: string
  label: string
  path: string
  desc: string
}>

/** 协议的短名（Anthropic、OpenAI Chat…）：新手指导里也用 */
export const protocolShort = (p: ProviderProtocol): string => PROTOCOLS.find(x => x.value === p)?.short ?? p

export function CustomApiSettings() {
  useI18n()
  const providers = useProviders()
  const [editing, setEditing] = useState<ProviderView | 'new' | null>(null)
  const [query, setQuery] = useState('')
  const [managing, setManaging] = useState(false)
  const [selection, setSelection] = useState(new Set<string>())
  const [removing, setRemoving] = useState<ProviderView[]>([])
  const [error, setError] = useState<string | null>(null)
  const { pending, schedule, status, busy, locked } = usePendingRemoval(
    n => tr('channelSettings.pending', { n }),
    commitRemoval,
  )
  const available = providers.providers.filter(p => !pending.some(item => item.id === p.id))
  const selected = available.filter(p => selection.has(p.id))
  const search = query.trim().toLowerCase()
  const rows = available.filter(p =>
    [p.name, p.baseUrl, PROTOCOL_SHORT[p.protocol], protocolLabel(p.protocol)].some(value =>
      value.toLowerCase().includes(search),
    ),
  )
  const visibleCount = rows.filter(p => selection.has(p.id)).length
  function select(items: ProviderView[], checked: boolean) {
    setSelection(prev => {
      const next = new Set(prev)
      for (const p of items)
        if (checked) next.add(p.id)
        else next.delete(p.id)
      return next
    })
  }

  // 密钥只在主进程保存。撤销窗口结束后才调用删除接口，逐条处理并保留失败项。
  async function commitRemoval(items: ProviderView[]) {
    const failed: string[] = []
    for (const item of items) {
      const current = getProviders().providers.find(p => p.id === item.id)
      if (!current) continue
      if (current.updatedAt !== item.updatedAt) {
        failed.push(item.name)
        continue
      }
      try {
        await removeProvider(item.id)
      } catch (e) {
        failed.push(item.name + ' (' + translateMessage((e as Error).message) + ')')
      }
    }
    select(items, false)
    if (failed.length) {
      const message = tr('channelSettings.failed') + ' · ' + failed.join('、')
      setError(message)
      void import('@/features/panes/store').then(m => m.notify(message))
    }
  }
  function confirmRemoval() {
    const items = removing
    setRemoving([])
    setError(null)
    schedule(items)
  }
  return (
    <div data-setting-title={tr('settings.models.ModelsSection.customApi')} className="mt-3 scroll-mt-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h3 className="text-ui font-semibold text-fg">{tr('modelChannels.channel.custom')}</h3>
        <Tag>{available.length}</Tag>
        <span className="h-px flex-1 bg-line" />
        <div className="flex w-full flex-wrap items-center gap-2 @min-[820px]:w-auto">
          <label className="flex h-8 min-w-32 flex-1 items-center gap-1.5 rounded-md border border-line bg-surface px-2 text-fg-muted focus-within:border-line-strong @min-[820px]:w-40 @min-[820px]:flex-none">
            <Search size={14} />
            <input
              type="search"
              className="min-w-0 flex-1 text-meta text-fg outline-none"
              placeholder={tr('channelSettings.search')}
              aria-label={tr('channelSettings.search')}
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
          </label>
          <Button
            disabled={locked}
            onClick={() => {
              setManaging(!managing)
              setSelection(new Set())
            }}
          >
            {tr(managing ? 'channelSettings.done' : 'channelSettings.manage')}
          </Button>
          <CcSwitchImportButton
            onDone={n => {
              setQuery('')
              void import('@/features/panes/store').then(m => m.notify(tr('ccSwitch.done', { n })))
            }}
          />
          <Button variant="primary" icon={Plus} onClick={() => setEditing('new')}>
            {tr('customApi.add')}
          </Button>
        </div>
      </div>
      {(!providers.persistent || providers.warning) && (
        <p className="mb-2 flex items-center gap-1.5 text-meta text-warn">
          <AlertTriangle size={13} className="shrink-0" />
          {providers.warning ? translateMessage(providers.warning) : tr('customApi.notPersistent')}
        </p>
      )}
      {error && (
        <p role="alert" className="mb-2 text-meta break-words text-danger">
          {error}
        </p>
      )}
      <div className="overflow-hidden rounded-xl bg-surface shadow-sm">
        {status}
        {locked ? null : managing ? (
          <div className="flex flex-wrap items-center gap-3 bg-subtle px-4 py-2 text-meta text-fg-secondary">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                className="size-4 accent-accent"
                ref={el => {
                  if (el) el.indeterminate = visibleCount > 0 && visibleCount < rows.length
                }}
                disabled={!rows.length}
                checked={!!rows.length && visibleCount === rows.length}
                onChange={e => select(rows, e.target.checked)}
              />
              {tr('channelSettings.all')}
            </label>
            <span className="flex-1">
              {selected.length === visibleCount
                ? tr('projects.selected', { n: selected.length })
                : tr('channelSettings.selected', { n: selected.length, hidden: selected.length - visibleCount })}
            </span>
            <Button variant="ghost" disabled={!selected.length} onClick={() => setSelection(new Set())}>
              {tr('channelSettings.clear')}
            </Button>
            <Button
              variant="ghost"
              className="text-danger hover:text-danger"
              disabled={!selected.length}
              onClick={() => setRemoving(selected)}
            >
              {tr('channelSettings.delete')}
            </Button>
          </div>
        ) : (
          <div className="hidden items-center gap-3 bg-subtle py-2 pr-11 pl-4 text-meta text-fg-muted @min-[680px]:flex">
            <span className="flex-1">{tr('channelSettings.endpoint')}</span>
            <span className="w-40">{tr('channelSettings.protocol')}</span>
            <span className="w-16">{tr('channelSettings.models')}</span>
            <span className="w-16">{tr('channelSettings.rate')}</span>
            <span className="w-3.5" />
          </div>
        )}
        {!rows.length && !locked && (
          <div className="p-6 text-center text-meta text-fg-muted">
            {tr(available.length ? 'channelSettings.empty' : 'customApi.empty')}
          </div>
        )}
        {rows.map(p => (
          <ProviderRow
            key={p.id}
            p={p}
            managing={managing}
            locked={locked}
            checked={selection.has(p.id)}
            onCheck={value => select([p], value)}
            onEdit={() => setEditing(p)}
            onRemove={() => setRemoving([p])}
          />
        ))}
      </div>
      <details className="mt-2 text-meta text-fg-muted">
        <summary className="cursor-pointer">{tr('modelChannels.custom.desc')}</summary>
        <p className="mt-1">{tr('customApi.intro')}</p>
      </details>
      {editing && (
        <ProviderDialog
          provider={editing === 'new' ? null : editing}
          close={() => setEditing(null)}
          onSaved={() => setQuery('')}
          onRemove={
            editing === 'new' || locked
              ? undefined
              : () => {
                  setEditing(null)
                  setRemoving([editing])
                }
          }
        />
      )}
      {removing.length > 0 && (
        <ConfirmDialog
          danger
          title={
            removing.length === 1
              ? tr('customApi.deleteTitle', { p0: removing[0].name })
              : tr('channelSettings.confirm', { n: removing.length })
          }
          description={
            <>
              {tr('customApi.deleteBody')}
              <span className="mt-2 block max-h-48 overflow-y-auto rounded-md bg-subtle p-2">
                {removing.map(p => (
                  <span key={p.id} className="block break-all">
                    {p.name} · {p.baseUrl}
                  </span>
                ))}
              </span>
            </>
          }
          confirmLabel={tr('customApi.delete')}
          cancelLabel={tr('customApi.cancel')}
          busy={busy}
          onCancel={() => setRemoving([])}
          onConfirm={confirmRemoval}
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

function ProviderRow({
  p,
  managing,
  locked,
  checked,
  onCheck,
  onEdit,
  onRemove,
}: {
  p: ProviderView
  managing: boolean
  locked: boolean
  checked: boolean
  onCheck: (value: boolean) => void
  onEdit: () => void
  onRemove: () => void
}) {
  return (
    <div
      className={cn(
        'group flex items-center gap-1 border-t border-line-subtle pr-2 first:border-t-0 hover:bg-hover',
        checked && 'bg-accent-soft',
      )}
    >
      {managing && (
        <input
          type="checkbox"
          className="ml-4 size-4 shrink-0 cursor-pointer accent-accent"
          aria-label={p.name}
          checked={checked}
          disabled={locked}
          onChange={e => onCheck(e.target.checked)}
        />
      )}
      <button
        type="button"
        onClick={onEdit}
        title={tr('customApi.edit')}
        className="flex min-w-0 flex-1 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 py-2.5 pl-4 text-left"
      >
        <span className="flex min-w-0 basis-full flex-col gap-0.5 @min-[680px]:flex-1">
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="truncate text-ui text-fg">{p.name}</span>
            {!p.keyHint && <Tag tone="danger">{tr('customApi.noKey')}</Tag>}
            {!p.models.length && <Tag tone="warn">{tr('customApi.modelCount', { n: 0 })}</Tag>}
            {p.insecure && <Tag tone="warn">{tr('customApi.insecure')}</Tag>}
          </span>
          <span className="truncate font-mono text-meta text-fg-muted">{p.baseUrl}</span>
        </span>
        <span className="flex flex-wrap items-center gap-1.5 @min-[680px]:w-40" title={protocolLabel(p.protocol)}>
          <Tag>
            <span className="font-mono">{PROTOCOL_SHORT[p.protocol]}</span>
          </Tag>
          <span className="inline-flex gap-0.5">
            {protocolExecutors(p.protocol).map(e => (
              <EngineIcon key={e} engine={e} size={13} />
            ))}
          </span>
        </span>
        <span className="text-meta text-fg-secondary tabular-nums @min-[680px]:w-16">
          <span className="@min-[680px]:hidden">{tr('customApi.modelCount', { n: p.models.length })}</span>
          <span className="hidden @min-[680px]:inline">{p.models.length}</span>
        </span>
        <span className="text-meta text-fg-secondary tabular-nums @min-[680px]:w-16">
          {p.costMultiplier != null ? formatMultiplier(p.costMultiplier) : '—'}
        </span>
        <ChevronRight size={14} className="ml-auto shrink-0 text-fg-faint" />
      </button>
      <IconButton
        icon={Trash2}
        label={tr('customApi.delete') + ' · ' + p.name}
        disabled={locked}
        onClick={onRemove}
        className={
          managing
            ? 'text-danger'
            : 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100'
        }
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

const TH = 'border-b border-line-subtle bg-subtle px-2.5 py-1.5'
const TD = 'border-b border-line-subtle px-2.5 py-1.5 align-middle group-last:border-b-0'

/** 协议用不到的列 */
const NotUsed = () => (
  <span className="text-label text-fg-faint" title={tr('customApi.notUsed')}>
    —
  </span>
)

/** 模型表里的看图 / 听音频：自动 / 支持 / 不支持，判断依据收进 ⓘ（自动判断为不能看图时用警告色） */
function Capability({
  kind,
  value,
  autoCan,
  why,
  onChange,
}: {
  kind: 'images' | 'audio'
  value: boolean | null | undefined
  autoCan: boolean
  why: string
  onChange(value: boolean | null): void
}) {
  const yesNo = tr(autoCan ? 'customApi.imagesYes' : 'customApi.imagesNo')
  return (
    <span className="flex items-center gap-1">
      <Select<ImagesChoice>
        label={tr(kind === 'images' ? 'customApi.images' : 'customApi.audio')}
        className="w-full min-w-28"
        value={value === true ? 'yes' : value === false ? 'no' : 'auto'}
        onChange={v => onChange(v === 'auto' ? null : v === 'yes')}
        options={[
          { value: 'auto', label: tr('customApi.imagesAuto', { p0: yesNo }) },
          { value: 'yes', label: tr('customApi.imagesYes') },
          { value: 'no', label: tr('customApi.imagesNo') },
        ]}
      />
      <span
        role="img"
        aria-label={why}
        title={why}
        className={cn(
          'shrink-0 cursor-help',
          kind === 'images' && value == null && !autoCan ? 'text-warn' : 'text-fg-faint hover:text-fg',
        )}
      >
        <Info size={13} />
      </span>
    </span>
  )
}

type Section = 'conn' | 'models' | 'adv'
const SECTIONS: readonly Section[] = ['conn', 'models', 'adv']

/** 编辑窗口的大小和是否放大，存在本机（docs/ui/custom-api.md §17） */
const BOX_KEY = 'pixelsky.custom-api-dialog'
function loadBox(): DialogBox {
  try {
    return parseDialogBox(localStorage.getItem(BOX_KEY))
  } catch {
    return parseDialogBox(null)
  }
}
const saveBox = (b: DialogBox): void => {
  try {
    localStorage.setItem(BOX_KEY, JSON.stringify(b))
  } catch {
    // 存不了就只在这次有效
  }
}

export function ProviderDialog({
  provider,
  close,
  onRemove,
  onSaved,
  initialProtocol,
}: {
  provider: ProviderView | null
  close(): void
  onRemove?(): void
  onSaved?(): void
  /** 新建时先选好的协议（新手指导按默认引擎给）：按「自定义」开，地址留空，协议还能改 */
  initialProtocol?: ProviderProtocol
}) {
  useI18n()
  const providers = useProviders()
  const [template, setTemplate] = useState<ProviderTemplate>(
    provider?.template ?? (initialProtocol ? 'custom' : 'anthropic'),
  )
  const [name, setName] = useState(provider?.name ?? '')
  const [protocol, setProtocol] = useState<ProviderProtocol>(provider?.protocol ?? initialProtocol ?? 'anthropic')
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? (initialProtocol ? '' : TEMPLATES.anthropic.baseUrl))
  const [apiKey, setApiKey] = useState('')
  const [auth, setAuth] = useState<ProviderAuth>(provider?.auth ?? defaultAuth(initialProtocol ?? 'anthropic'))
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
  // 公开模型目录里查到的资料（docs/magpie-learn.md 第 1 条）：「自动」先按它；保存时一起存，主进程之后也会补
  const cloudCatalog = useEngineState(s => s.cloudModelCatalog)
  const [lookedUp, setLookedUp] = useState<Record<string, ModelInfo>>({})
  const lookupKey = models.map(m => m.id).join('|')
  useEffect(() => {
    if (!cloudCatalog || !lookupKey || !bridge?.modelDisplayReferences) return
    let cancelled = false
    void bridge
      .modelDisplayReferences(lookupKey.split('|'))
      .then(refs => {
        if (cancelled) return
        const found: Record<string, ModelInfo> = {}
        for (const [id, ref] of Object.entries(refs ?? {})) {
          const info = infoOf(ref)
          if (info) found[id] = info
        }
        setLookedUp(prev => ({ ...prev, ...found }))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [cloudCatalog, lookupKey])
  const infoFor = (m: ProviderModel): ModelInfo | null => lookedUp[m.id] ?? m.info ?? null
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
  // 「新增模型」输入框里还有没添加的字、认不出的上下文长度也算没存的改动
  const dirty = shouldConfirmClose({
    initial: initialDraft.current,
    current: draft,
    newModel,
    contextInvalid,
    contextDirty: models.some(m => dirtyContext.has(m.id)),
  })
  const requestClose = (): void => {
    if (dirty) setConfirmDiscard(true)
    else close()
  }
  const [advOpen, setAdvOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const [box, setBox] = useState(loadBox)
  const boxRef = useRef<HTMLDivElement>(null)
  // 右下角拖改的大小记下来（放大时不记）
  useEffect(() => {
    const el = boxRef.current
    if (!el || box.max) return
    // 记拖动写进去的大小，不记窗口太小时被压窄的实际大小
    const observer = new ResizeObserver(() =>
      saveBox({ w: parseFloat(el.style.width) || box.w, h: parseFloat(el.style.height) || box.h, max: false }),
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [box.max, box.w, box.h])
  const toggleMax = (): void => {
    const next = { ...loadBox(), max: !box.max }
    saveBox(next)
    setBox(next)
  }
  const scrollRef = useRef<HTMLDivElement>(null)
  const [section, setSection] = useState<Section>('conn')
  const onScroll = (): void => {
    const el = scrollRef.current
    if (!el) return
    const top = el.scrollTop + 48
    const bottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 4
    const found = bottom
      ? 'adv'
      : SECTIONS.filter(s => (el.querySelector<HTMLElement>(`[data-sec="${s}"]`)?.offsetTop ?? 0) <= top).pop()
    setSection(found ?? 'conn')
  }
  const goto = (s: Section): void => {
    setSection(s)
    scrollRef.current?.querySelector(`[data-sec="${s}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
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
    setResult(null)
    setProtocol(TEMPLATES[t].protocol)
    setBaseUrl(TEMPLATES[t].baseUrl)
    setAuth(defaultAuth(TEMPLATES[t].protocol))
    if (!name.trim()) setName(t === 'anthropic' ? 'Anthropic' : t === 'google' ? 'Google AI Studio' : 'OpenAI')
  }

  const input = (d: ProviderDraft = draft): ProviderInput | null => {
    const parsed = parseHeaderLines(d.headersText)
    if (parsed.bad) {
      setError(tr('customApi.headersBad', { p0: parsed.bad }))
      setAdvOpen(true)
      return null
    }
    const costMultiplier = parseMultiplierText(d.multiplier)
    if (costMultiplier === undefined) {
      setError(tr('customApi.multiplierBad'))
      setAdvOpen(true)
      return null
    }
    return {
      ...(provider ? { id: provider.id } : {}),
      name: d.name,
      template: d.template,
      protocol: d.protocol,
      baseUrl: d.baseUrl,
      auth: d.auth,
      models: d.models.map(m => (lookedUp[m.id] ? { ...m, info: lookedUp[m.id] } : m)),
      // 只发还在模型列表里的后台小模型
      smallModel:
        d.protocol === 'anthropic' && d.smallModel && d.models.some(m => m.id === d.smallModel) ? d.smallModel : null,
      modelFallback: d.fallback,
      costMultiplier,
      ...(d.apiKey.trim() ? { apiKey: d.apiKey.trim() } : {}),
      headers: parsed.headers,
    }
  }

  // from：刚点「改用」换了协议和地址、状态还没更新时，用换好的那份草稿
  const run = async (kind: 'save' | 'test' | 'models' | 'billing', from: ProviderDraft = draft): Promise<void> => {
    // 对话框开着时这个接口在别处（另一个设置窗口）改过：保存时这边没动的字段用最新的
    const latest = provider && providers.providers.find(p => p.id === provider.id)
    const data = input(
      kind === 'save' && latest && latest.updatedAt !== provider.updatedAt
        ? mergeLatest(initialDraft.current, draft, draftOf(latest))
        : from,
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
        onSaved?.()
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
        setResult({ ok: true, status: 200, model: null })
      }
    } catch (e) {
      // 读模型列表 404：按没填模型测一次，会带上「它其实是哪种接口」，显示在地址下面（别的错误不多发请求）
      const diagnosis =
        kind === 'models' && (e as Error).message.includes('404')
          ? await testProvider({ ...data, models: [] }).catch(() => null)
          : null
      if (diagnosis && !diagnosis.ok && diagnosis.probe) setResult(diagnosis)
      else setError(translateMessage((e as Error).message))
    } finally {
      setBusy(null)
    }
  }

  /** 探测到这个地址其实是另一种协议：换协议、地址、认证方式，顺手把模型读回来 */
  const switchProtocol = (to: ProtocolProbe): void => {
    setTemplate('custom')
    setProtocol(to.protocol)
    setBaseUrl(to.baseUrl)
    setAuth(defaultAuth(to.protocol))
    setResult(null)
    void run('models', {
      ...draft,
      template: 'custom',
      protocol: to.protocol,
      baseUrl: to.baseUrl,
      auth: defaultAuth(to.protocol),
    })
  }

  // 一次能粘贴多个：逗号、空格、换行分隔
  const addModel = (): void => {
    const ids = splitModelIds(newModel, models)
    if (ids.length) setModels([...models, ...ids.map(id => ({ id }))])
    setNewModel('')
  }
  const patchModel = (id: string, patch: Partial<ProviderModel>): void =>
    setModels(models.map(m => (m.id === id ? { ...m, ...patch } : m)))

  const title = provider ? `${tr('customApi.titleEdit')} · ${provider.name}` : tr('customApi.titleAdd')
  const locked = busy !== null
  const multiplierValue = parseMultiplierText(multiplier)
  const headerCount = Object.keys(parseHeaderLines(headersText).headers).length
  const advSummary = [
    tr(fallback ? 'customApi.advFallbackOn' : 'customApi.advFallbackOff'),
    tr('customApi.advMultiplier', { p0: multiplierValue == null ? '1' : String(multiplierValue) }),
    ...(headerCount ? [tr('customApi.advHeaders', { n: headerCount })] : []),
    ...(protocol === 'anthropic' && smallModel ? [tr('customApi.advSmall', { p0: smallModel })] : []),
  ].join(' · ')
  const q = filter.trim().toLowerCase()
  const shownModels = models.length > 8 && q ? models.filter(m => m.id.toLowerCase().includes(q)) : models
  const protocolLocked = !!provider || template !== 'custom'
  const navItems: { id: Section; icon: typeof Link2; label: string; status: ReactNode }[] = [
    {
      id: 'conn',
      icon: Link2,
      label: tr('customApi.navConn'),
      status: !result ? (
        <span className="text-fg-faint">{tr('customApi.navUntested')}</span>
      ) : result.ok ? (
        <span className="text-success">● {tr('customApi.navOk')}</span>
      ) : (
        <span className="text-danger">● {tr('customApi.navBad')}</span>
      ),
    },
    {
      id: 'models',
      icon: Boxes,
      label: tr('customApi.models'),
      status: <span className="text-fg-faint tabular-nums">{models.length}</span>,
    },
    {
      id: 'adv',
      icon: SlidersHorizontal,
      label: tr('customApi.navAdv'),
      status: <span className="text-fg-faint">{tr('customApi.navOptional')}</span>,
    },
  ]
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-provider-dialog
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-2 pt-12"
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
        if (e.key.toLowerCase() === 's' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
          e.preventDefault()
          if (!locked && !contextInvalid) void run('save')
        }
      }}
    >
      <div
        ref={boxRef}
        style={
          box.max
            ? { width: '100%', height: '100%' }
            : { width: box.w, height: box.h, minWidth: 'min(720px, 100%)', minHeight: 'min(480px, 100%)' }
        }
        className={cn(
          'relative flex max-h-full max-w-full flex-col overflow-hidden rounded-xl border border-line-card bg-popover shadow-menu',
          !box.max && 'resize',
        )}
      >
        <header
          className="flex shrink-0 items-center gap-2 border-b border-line px-5 py-3 select-none"
          onDoubleClick={e => {
            if (!(e.target as HTMLElement).closest('button')) toggleMax()
          }}
        >
          <h2 className="min-w-0 truncate text-ui font-semibold">{title}</h2>
          {dirty && (
            <span className="inline-flex shrink-0 items-center gap-1.5 text-meta text-warn">
              <span className="size-1.5 rounded-full bg-warn" />
              {tr('customApi.dirty')}
            </span>
          )}
          <span className="flex-1" />
          <IconButton
            icon={box.max ? Minimize2 : Maximize2}
            label={tr(box.max ? 'customApi.restore' : 'customApi.maximize')}
            onClick={toggleMax}
          />
          <IconButton icon={X} label={tr('customApi.close')} disabled={locked} onClick={requestClose} />
        </header>
        <div className="grid min-h-0 flex-1 grid-cols-[188px_minmax(0,1fr)]">
          <nav
            aria-label={tr('customApi.navLabel')}
            className="flex flex-col gap-0.5 border-r border-line-subtle bg-subtle px-2 py-3"
          >
            {navItems.map(item => (
              <button
                key={item.id}
                type="button"
                aria-current={section === item.id}
                onClick={() => goto(item.id)}
                className={cn(
                  'flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-ui',
                  section === item.id ? 'bg-selected font-semibold text-fg' : 'text-fg-secondary hover:bg-hover',
                )}
              >
                <item.icon size={15} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                <span className="shrink-0 text-label font-normal">{item.status}</span>
              </button>
            ))}
            <div className="mt-auto rounded-lg border border-line-subtle p-2.5 text-label leading-relaxed text-fg-muted">
              <div className="mb-1 flex items-center gap-1 font-semibold text-fg-secondary">
                {tr('customApi.whoRuns')}
                <span className="flex items-center gap-0.5">
                  {protocolExecutors(protocol).map(e => (
                    <EngineIcon key={e} engine={e} size={13} />
                  ))}
                </span>
              </div>
              {tr(PROTOCOLS.find(p => p.value === protocol)!.desc)}
              <div className="mt-1">{tr('customApi.keyLocal')}</div>
            </div>
          </nav>
          <div
            ref={scrollRef}
            onScroll={onScroll}
            className="@container relative min-h-0 overflow-auto px-6 pt-1.5 pb-7"
          >
            <section data-sec="conn" className="pt-4">
              <h3 className="mb-3 flex items-baseline gap-2 text-ui font-semibold">
                {tr('customApi.navConn')}
                <span className="text-meta font-normal text-fg-muted">{tr('customApi.connSub')}</span>
              </h3>
              <div className="grid grid-cols-2 gap-x-4 gap-y-3.5">
                {!provider && (
                  <div className="col-span-2">
                    <Field label={tr('customApi.template')}>
                      <div className="flex flex-wrap gap-1.5">
                        {(['anthropic', 'openai', 'google', 'custom'] as const).map(t => (
                          <button
                            key={t}
                            type="button"
                            aria-pressed={template === t}
                            onClick={() => pickTemplate(t)}
                            className={cn(
                              'rounded-full border px-3 py-1 text-meta',
                              template === t
                                ? 'border-accent bg-accent-soft font-semibold text-accent-fg'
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
                  </div>
                )}
                <div className={cn(protocol === 'gemini' && 'col-span-2')}>
                  <Field label={tr('customApi.name')}>
                    <input
                      className={FIELD}
                      value={name}
                      maxLength={60}
                      placeholder={tr('customApi.namePlaceholder')}
                      onChange={e => setName(e.target.value)}
                    />
                  </Field>
                </div>
                {/* Gemini 的 Key 总是放 x-goog-api-key，没得选 */}
                {protocol !== 'gemini' && (
                  <Field label={tr('customApi.auth')}>
                    <Select<ProviderAuth>
                      label={tr('customApi.auth')}
                      className="w-full"
                      value={auth}
                      onChange={setAuth}
                      options={[
                        { value: 'x-api-key', label: tr('customApi.authXApiKey') },
                        { value: 'bearer', label: tr('customApi.authBearer') },
                      ]}
                    />
                  </Field>
                )}
                <div className="col-span-2">
                  <Field label={tr('customApi.protocol')} hint={provider ? tr('customApi.protocolLocked') : undefined}>
                    {/* 四张单选卡：协议决定交给哪个执行者跑（docs/ui/model-channels.md §2.2）；窄时两列 */}
                    <div
                      role="radiogroup"
                      aria-label={tr('customApi.protocol')}
                      className="grid grid-cols-2 gap-2 @min-[640px]:grid-cols-4"
                    >
                      {PROTOCOLS.map(p => {
                        const selected = protocol === p.value
                        return (
                          <button
                            key={p.value}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            title={`${tr(p.label)} — ${tr(p.desc)}`}
                            disabled={protocolLocked && !selected}
                            onClick={() => {
                              if (protocolLocked || selected) return
                              // 上一个协议的测试结果（含探测到的「改用」）不再作数
                              setResult(null)
                              setProtocol(p.value)
                              setAuth(defaultAuth(p.value))
                            }}
                            className={cn(
                              'flex min-w-0 flex-col gap-0.5 rounded-lg border px-2.5 py-2 text-left disabled:opacity-45',
                              selected ? 'border-accent bg-accent-soft' : 'border-line hover:bg-hover',
                              protocolLocked && 'cursor-default',
                            )}
                          >
                            <span className="truncate text-list font-semibold text-fg">{p.short}</span>
                            <span className="truncate font-mono text-label text-fg-muted">{p.path}</span>
                            <span className="mt-1 flex items-center gap-1">
                              {protocolExecutors(p.value).map(e => (
                                <EngineIcon key={e} engine={e} size={14} />
                              ))}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  </Field>
                </div>
                <div className="col-span-2">
                  <Field label={tr('customApi.baseUrl')} hint={tr('customApi.baseUrlHint')}>
                    <div className="flex gap-2">
                      <input
                        className={cn(FIELD, 'font-mono')}
                        data-private="host"
                        value={baseUrl}
                        spellCheck={false}
                        placeholder={
                          protocol === 'anthropic' || protocol === 'gemini'
                            ? 'https://api.example.com'
                            : 'https://api.example.com/v1'
                        }
                        onChange={e => setBaseUrl(e.target.value)}
                      />
                      <Button variant="outline" className="shrink-0" disabled={locked} onClick={() => void run('test')}>
                        {busy === 'test' ? (
                          <span className="inline-flex items-center gap-1.5">
                            <Spinner />
                            {tr('customApi.testing')}
                          </span>
                        ) : (
                          tr('customApi.test')
                        )}
                      </Button>
                    </div>
                    {result && !result.ok && result.probe && (
                      <ProbeBox
                        probe={result.probe}
                        protocol={protocol}
                        locked={!!provider}
                        busy={locked}
                        onSwitch={switchProtocol}
                      />
                    )}
                    {result && (result.ok || !result.probe) && (
                      <p
                        className={cn('flex items-start gap-1.5 text-meta', result.ok ? 'text-success' : 'text-danger')}
                      >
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
                  </Field>
                </div>
                <div className="col-span-2">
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
                </div>
              </div>
            </section>

            <section data-sec="models" className="pt-6">
              <h3 className="mb-3 flex items-baseline gap-2 text-ui font-semibold">
                {tr('customApi.models')}
                <span className="text-meta font-normal text-fg-muted">{tr('customApi.modelsSub')}</span>
              </h3>
              <div className="mb-2 flex items-center gap-2">
                <input
                  className={cn(FIELD, 'max-w-sm font-mono')}
                  value={newModel}
                  spellCheck={false}
                  aria-label={tr('customApi.modelPlaceholder')}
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
                <span className="flex-1" />
                {models.length > 8 && (
                  <input
                    className={cn(FIELD, 'w-44')}
                    value={filter}
                    aria-label={tr('customApi.filter')}
                    placeholder={tr('customApi.filter')}
                    onChange={e => setFilter(e.target.value)}
                  />
                )}
              </div>
              {readCount !== null && (
                <p className="mb-2 text-meta text-fg-faint">{tr('customApi.readModelsDone', { n: readCount })}</p>
              )}
              {models.length > 0 && (
                <div className="overflow-x-auto rounded-lg border border-line-subtle">
                  <table className="w-full border-separate border-spacing-0 text-left">
                    <thead>
                      <tr className="text-label font-semibold whitespace-nowrap text-fg-muted">
                        <th className={TH}>{tr('customApi.colModel')}</th>
                        <th className={TH}>{tr('customApi.colContext')}</th>
                        <th className={TH}>{tr('customApi.priceRef')}</th>
                        <th className={TH}>{tr('customApi.images')}</th>
                        <th className={TH}>{tr('customApi.audio')}</th>
                        <th className={cn(TH, 'w-9')} />
                      </tr>
                    </thead>
                    <tbody>
                      {shownModels.map(m => {
                        const auto = officialPrice(m.id)
                        const guess = protocol === 'gemini' ? null : autoImageInput(m.id, protocol)
                        const info = infoFor(m)
                        return (
                          <tr key={m.id} className="group hover:bg-hover">
                            <td className={cn(TD, 'max-w-64 truncate font-mono text-list text-fg')} title={m.id}>
                              {m.id}
                            </td>
                            <td className={TD}>
                              <ContextWindowInput
                                value={m.contextWindow ?? null}
                                label={tr('customApi.contextWindow')}
                                placeholder={
                                  info?.context
                                    ? tr('customApi.contextInfo', { p0: formatTokens(info.context) })
                                    : tr('contextWindow.auto')
                                }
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
                            </td>
                            <td className={TD}>
                              <Select<string>
                                label={tr('customApi.priceRef')}
                                className="w-full min-w-40"
                                mono
                                value={m.priceRef ?? ''}
                                onChange={v => patchModel(m.id, { priceRef: v || null })}
                                options={[
                                  {
                                    value: '',
                                    label: auto
                                      ? tr('customApi.priceAuto', { p0: auto.model })
                                      : tr('customApi.priceNone'),
                                  },
                                  ...official.map(o => ({ value: o, label: o })),
                                ]}
                              />
                            </td>
                            <td className={TD}>
                              {guess ? (
                                <Capability
                                  kind="images"
                                  value={m.images}
                                  autoCan={info?.images ?? guess.images}
                                  why={imagesWhy(m, guess, info)}
                                  onChange={images => patchModel(m.id, { images })}
                                />
                              ) : (
                                <NotUsed />
                              )}
                            </td>
                            <td className={TD}>
                              {protocol === 'responses' ? (
                                <Capability
                                  kind="audio"
                                  value={m.audio}
                                  autoCan={info?.audio ?? autoAudioInput(m.id)}
                                  why={audioWhy(m, info)}
                                  onChange={audio => patchModel(m.id, { audio })}
                                />
                              ) : (
                                <NotUsed />
                              )}
                            </td>
                            <td className={cn(TD, 'px-1')}>
                              <IconButton
                                icon={X}
                                label={tr('customApi.removeModel', { p0: m.id })}
                                onClick={() => {
                                  setModels(models.filter(x => x.id !== m.id))
                                  // 一并去掉这个模型的「填错 / 改过」标记：再加回同名模型时不会残留，保存一直灰着
                                  const without = (prev: ReadonlySet<string>) =>
                                    new Set([...prev].filter(id => id !== m.id))
                                  setBadContext(without)
                                  setDirtyContext(without)
                                  // 删的是后台小模型：回到「默认」，别让下拉框显示空、保存时还带着删掉的模型
                                  if (smallModel === m.id) setSmallModel(null)
                                }}
                              />
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {models.length > 0 && protocol !== 'gemini' && (
                <p className="mt-1.5 text-label text-fg-faint">{tr('customApi.imagesNote')}</p>
              )}
              {contextInvalid && <p className="mt-1.5 text-meta text-danger">{tr('customApi.contextWindowHint')}</p>}
            </section>

            <section data-sec="adv" className="pt-6">
              <div className="rounded-lg border border-line-subtle">
                <button
                  type="button"
                  aria-expanded={advOpen}
                  onClick={() => setAdvOpen(!advOpen)}
                  className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left"
                >
                  <ChevronRight size={14} className={cn('shrink-0 transition-transform', advOpen && 'rotate-90')} />
                  <span className="shrink-0 text-ui font-semibold">{tr('customApi.navAdv')}</span>
                  <span className="min-w-0 truncate text-meta text-fg-muted">{advSummary}</span>
                </button>
                {advOpen && (
                  <div className="grid grid-cols-2 gap-x-4 gap-y-3.5 px-3.5 pt-1 pb-3.5">
                    <div className="col-span-2 flex items-start justify-between gap-4">
                      <div>
                        <div className="text-meta font-medium text-fg-secondary">{tr('customApi.fallback')}</div>
                        <div className="text-meta text-fg-faint">{tr('customApi.fallbackHint')}</div>
                      </div>
                      <Switch checked={fallback} label={tr('customApi.fallback')} onChange={setFallback} />
                    </div>
                    <div className={cn(protocol !== 'anthropic' && 'col-span-2')}>
                      <Field label={tr('customApi.multiplier')} hint={tr('customApi.multiplierHint')}>
                        <div className="flex items-center gap-2">
                          <input
                            className={cn(FIELD, 'w-28 font-mono')}
                            inputMode="decimal"
                            value={multiplier}
                            spellCheck={false}
                            placeholder="1"
                            aria-invalid={multiplierValue === undefined}
                            onChange={e => setMultiplier(e.target.value)}
                          />
                          <Button
                            variant="outline"
                            icon={RefreshCw}
                            disabled={locked}
                            onClick={() => void run('billing')}
                          >
                            {busy === 'billing' ? tr('customApi.reading') : tr('customApi.readBilling')}
                          </Button>
                        </div>
                        {billing && (
                          <BillingResult
                            billing={billing}
                            group={billingGroup}
                            setGroup={setBillingGroup}
                            apply={setMultiplier}
                          />
                        )}
                      </Field>
                    </div>
                    {protocol === 'anthropic' && (
                      <Field label={tr('customApi.smallModel')} hint={tr('customApi.smallModelHint')}>
                        <Select<string>
                          label={tr('customApi.smallModel')}
                          className="w-full"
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
                    <div className="col-span-2">
                      <Field label={tr('customApi.headers')} hint={tr('customApi.headersHint')}>
                        <textarea
                          className={cn(FIELD, 'min-h-16 font-mono text-meta')}
                          data-private="secret"
                          value={headersText}
                          spellCheck={false}
                          placeholder="OpenAI-Organization: org-…"
                          onChange={e => setHeadersText(e.target.value)}
                        />
                      </Field>
                    </div>
                  </div>
                )}
              </div>
            </section>
            {error && <p className="mt-3 text-meta text-danger">{error}</p>}
          </div>
        </div>
        <footer className="flex shrink-0 items-center gap-2 border-t border-line px-5 py-2.5">
          {onRemove && (
            <Button variant="ghost" className="text-danger" disabled={locked} onClick={onRemove}>
              {tr('customApi.delete')}
            </Button>
          )}
          <span className="text-meta text-fg-faint @max-[520px]:hidden">
            {tr('customApi.shortcut', { p0: isMac ? '⌘S' : 'Ctrl+S' })}
          </span>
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

const PROBE_PATH: Record<ProtocolProbe['protocol'], string> = {
  gemini: 'GET /v1beta/models',
  chat: 'GET /v1/models',
  anthropic: 'GET /v1/models',
}

/**
 * 测试连接 404 之后：这个地址按三种协议各读一次模型列表的结果（docs/ui/custom-api.md §18）。
 * 别的协议读到了就给「改用」；都读不到时说下一步怎么办。OpenAI 兼容和 Anthropic 兼容的列表路径一样，两个都读到就都给
 */
function ProbeBox({
  probe,
  protocol,
  locked,
  busy,
  onSwitch,
}: {
  probe: ProtocolProbe[]
  protocol: ProviderProtocol
  /** 保存过的接口不能换协议 */
  locked: boolean
  busy: boolean
  onSwitch: (to: ProtocolProbe) => void
}) {
  const own = protocol === 'responses' ? 'chat' : protocol
  const found = probe.filter(x => x.models !== null && x.protocol !== own)
  const name = (p: ProtocolProbe['protocol']): string => (p === 'chat' ? tr('customApi.probeChat') : protocolShort(p))
  return (
    <div className="rounded-lg border border-warn/40 bg-warn/10 px-3 py-2.5 text-meta">
      <p className="flex items-start gap-1.5 font-semibold text-warn-fg">
        <AlertTriangle size={14} className="mt-px shrink-0" />
        {found.length ? tr('customApi.probeTitle', { p0: protocolShort(protocol) }) : tr('customApi.probeNoneTitle')}
      </p>
      <div className="my-2 grid grid-cols-[auto_auto_1fr] items-center gap-x-2.5 gap-y-0.5">
        {probe.map(x => (
          <div key={x.protocol} className="contents">
            <span className={x.models !== null ? 'font-bold text-success' : 'text-fg-faint'}>
              {x.models !== null ? '✓' : '✕'}
            </span>
            <span>{name(x.protocol)}</span>
            <span className="min-w-0 text-fg-muted">
              <code className="font-mono text-label">{PROBE_PATH[x.protocol]}</code>
              {' → '}
              {x.models !== null
                ? tr('customApi.probeRead', { n: x.models })
                : x.status === null
                  ? tr('customApi.probeUnreachable')
                  : x.status === 200
                    ? tr('customApi.probeNotList')
                    : x.status}
            </span>
          </div>
        ))}
      </div>
      {!found.length ? (
        <p className="text-fg-secondary">{tr('customApi.probeNone')}</p>
      ) : locked ? (
        <p className="text-fg-secondary">{tr('customApi.probeLocked')}</p>
      ) : (
        found.map(x => (
          <div key={x.protocol} className="mt-1.5 flex items-center gap-2.5">
            <Button variant="primary" className="shrink-0" disabled={busy} onClick={() => onSwitch(x)}>
              {tr('customApi.probeSwitch', { p0: protocolShort(x.protocol) })}
            </Button>
            <span className="min-w-0 text-fg-secondary">
              {tr('customApi.probeSwitchNote', {
                p0: x.baseUrl,
                p1: protocolExecutors(x.protocol)
                  .map(e => ENGINES[e].name)
                  .join(' / '),
              })}
            </span>
          </div>
        ))
      )}
    </div>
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
