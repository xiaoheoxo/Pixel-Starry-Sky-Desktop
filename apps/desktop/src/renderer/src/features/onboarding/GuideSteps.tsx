// 新手指导第 2～4 步：默认引擎和权限、模型来源（含平台登录）、第一个项目（docs/ui/onboarding-guide.md §2）
import { Fragment, createContext, useContext, useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { Clock, ExternalLink, FolderOpen, Info, Undo2, WifiOff, X } from 'lucide-react'
import { ENGINES, isChatProject, type EngineId, type EngineInfo, type PermissionMode } from '@pixelsky/protocol'
import type { TranslationKey } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '@/i18n/core'
import { Button, EngineIcon, Spinner, cn, useToast } from '@/ui'
import { isDemo } from '@/data'
import { demo } from '@/data/demo'
import { useEngineState } from '@/features/engine'
import { useEngineCatalog } from '@/features/engine/catalog'
import {
  addProject,
  addProjectPaths,
  bridge,
  redetectEngines,
  refreshDefaults,
  scanProjectImports,
} from '@/features/engine/store'
import { PERMISSION_HINTS, PERMISSION_INFO } from '@/features/engine/labels'
import { useAccount, type UseAccountResult } from '@/features/account'
import { cleanIpcError } from '@/features/account/useStore'
import { setDefaultCustom, setDefaultSource, usePlatform, type CreditSource } from '@/features/account/platform'
import { engineProtocols, providersFor, useProviders } from '@/features/account/providers'
import { engineRunnable, protocolExecutors, selfSourceReady } from '@/features/model-channels/channelModel'
import { openAuthDialog } from '@/features/model-channels/authDialogStore'
import { protocolShort } from '@/features/settings/models/CustomApiSettings'
import type { ProviderView } from '../../../../shared/types/providers'
import type { ProjectImportCandidate } from '../../../../shared/types/project-import'
import { ChoiceCard, Note, Radio, StepTitle } from './GuideParts'
import {
  GUIDE_LOGIN,
  LOGIN_WAIT_MS,
  firstLaunchView,
  guideEngines,
  guideFoundProjects,
  installed,
  loginRemaining,
  recommendedEngine,
  sourceIssue,
  type SourceIssue,
} from './firstLaunchLogic'

const errorText = (err: unknown): string => translateMessage(cleanIpcError(err, ''))

/** 检测到的引擎；演示模式用演示数据（只有状态，能力按引擎描述补上） */
export function useGuideEngines(): EngineInfo[] {
  const live = useEngineState(s => s.engines)
  if (!isDemo) return live
  return demo().engines.status.map(e => ({ ...e, short: ENGINES[e.id].short, caps: ENGINES[e.id].caps }) as EngineInfo)
}

/**
 * 这次指导里点过的引擎和模型来源：点了马上生效在各步上（宿主改完广播回来之前、演示模式没有宿主），
 * 步骤条、第 3 步、最后一步的「能不能用」都按它算
 */
interface GuidePicks {
  engine: EngineId | null
  /** 来源按引擎各存一份：换了引擎就不算数 */
  source: { engine: EngineId; value: CreditSource } | null
}
const PicksContext = createContext<{ picks: GuidePicks; pick: (p: Partial<GuidePicks>) => void }>({
  picks: { engine: null, source: null },
  pick: () => undefined,
})
export function GuidePicksProvider({ children }: { children: ReactNode }) {
  const [picks, setPicks] = useState<GuidePicks>({ engine: null, source: null })
  return (
    <PicksContext.Provider value={{ picks, pick: p => setPicks(current => ({ ...current, ...p })) }}>
      {children}
    </PicksContext.Provider>
  )
}

export interface GuideReadiness {
  engine: EngineId
  info: EngineInfo | undefined
  source: CreditSource
  /** 这种来源现在为什么用不了；null 能用（firstLaunchLogic.ts sourceIssue） */
  issueOf: (source: CreditSource) => SourceIssue | null
  providers: ProviderView[]
  /** 这个引擎能用的自定义接口 */
  usable: ProviderView[]
}

/** 默认引擎、它的模型来源、三种来源现在能不能用 */
export function useGuideReadiness(): GuideReadiness {
  const { picks } = useContext(PicksContext)
  const saved = useEngineState(s => s.defaults?.engine)
  const engine = picks.engine ?? saved ?? 'claude'
  const info = useGuideEngines().find(e => e.id === engine)
  const platform = usePlatform(engine)
  const { providers } = useProviders()
  // 只有像素星空的自有要看模型目录（命令行配没配 Key），别的引擎不读
  const pixelSelf = selfSourceReady('pixel', useEngineCatalog('pixel', engine === 'pixel'))
  const issueOf = (source: CreditSource): SourceIssue | null =>
    sourceIssue({
      engine: info,
      source,
      platformEmail: platform.email,
      protocols: providers.map(p => p.protocol),
      engineProtocols: engineProtocols(engine),
      pixelSelf,
    })
  return {
    engine,
    info,
    source: picks.source?.engine === engine ? picks.source.value : platform.source,
    issueOf,
    providers,
    usable: providersFor(providers, engine),
  }
}

// ---------- 2 默认引擎和权限 ----------

const WHAT: Partial<Record<EngineId, TranslationKey>> = {
  claude: 'onboarding.guide.whatClaude',
  codex: 'onboarding.guide.whatCodex',
  pixel: 'onboarding.guide.whatPixel',
  omp: 'onboarding.guide.whatOmp',
  antigravity: 'onboarding.guide.whatAntigravity',
}

/** 状态一行：圆点颜色（绿能用 / 黄装了但要处理 / 灰没装）和文字 */
function engineStatus(e: EngineInfo): { tone: 'ok' | 'warn' | 'off'; text: string } {
  if (!installed(e)) return { tone: 'off', text: tr('onboarding.guide.stMissing') }
  if (e.id === 'pixel') return { tone: 'ok', text: tr('onboarding.guide.builtIn') }
  const ready = e.status === 'ready'
  const head =
    e.status === 'unauthenticated'
      ? tr('onboarding.guide.stSignedOut')
      : ready && GUIDE_LOGIN[e.id]
        ? tr('onboarding.guide.stSignedIn')
        : tr('onboarding.guide.stInstalled')
  return {
    tone: ready ? 'ok' : 'warn',
    text: [head, ready ? e.account?.plan : null, e.version].filter(Boolean).join(' · '),
  }
}

function Dot({ tone }: { tone: 'ok' | 'warn' | 'off' }) {
  return (
    <span
      aria-hidden
      className={cn(
        'mr-1.5 inline-block size-[7px] shrink-0 rounded-full',
        tone === 'ok' ? 'bg-success' : tone === 'warn' ? 'bg-warn' : 'bg-fg-faint',
      )}
    />
  )
}

export function EngineStep() {
  useI18n()
  const toast = useToast()
  const engines = guideEngines(useGuideEngines())
  const defaults = useEngineState(s => s.defaults)
  const liveConfig = useEngineState(s => s.config)
  const config = isDemo ? demo().engines.config : liveConfig
  const { picks, pick } = useContext(PicksContext)
  const current = picks.engine ?? defaults?.engine ?? 'claude'
  const best = recommendedEngine(engines)
  const [missing, setMissing] = useState<EngineId | null>(null)
  const [installing, setInstalling] = useState(false)
  const [modePick, setModePick] = useState<{ engine: EngineId; mode: PermissionMode } | null>(null)

  const choose = (e: EngineInfo): void => {
    if (!installed(e)) return setMissing(e.id)
    setMissing(null)
    pick({ engine: e.id })
    if (bridge)
      void bridge
        .setDefaultEngine(e.id)
        .then(() => refreshDefaults())
        .catch(err => toast(errorText(err)))
  }
  const missingInfo = engines.find(e => e.id === missing && !installed(e))
  const install = async (e: EngineInfo): Promise<void> => {
    if (!bridge) return
    setInstalling(true)
    try {
      const result = await bridge.installEngine(e.id)
      if (result.ok) await redetectEngines()
      else toast(tr('onboarding.guide.installFailed', { p0: result.output.trim().split('\n').pop() ?? '' }))
    } catch (err) {
      toast(tr('onboarding.guide.installFailed', { p0: errorText(err) }))
    } finally {
      setInstalling(false)
    }
  }

  const info = engines.find(e => e.id === current)
  const modes = info?.caps.permissionModes ?? ENGINES[current].caps.permissionModes
  // 和输入框一样：引擎自己记的默认，没有时用默认引擎的，再没有是「自动编辑」
  const mode =
    (modePick?.engine === current ? modePick.mode : null) ??
    config?.[current]?.defaults.permissionMode ??
    (defaults?.engine === current ? defaults.permissionMode : null) ??
    'edits'
  const chooseMode = (m: PermissionMode): void => {
    setModePick({ engine: current, mode: m })
    if (bridge) void bridge.setConfig(current, { defaults: { permissionMode: m } }).catch(err => toast(errorText(err)))
  }

  return (
    <>
      <StepTitle sub={tr('onboarding.guide.engineSub')}>{tr('onboarding.guide.engineTitle')}</StepTitle>
      <div role="radiogroup" aria-label={tr('onboarding.guide.engineTitle')} className="grid grid-cols-3 gap-2.5">
        {engines.map(e => {
          const status = engineStatus(e)
          const what = WHAT[e.id]
          return (
            <ChoiceCard key={e.id} selected={e.id === current} dim={!installed(e)} onSelect={() => choose(e)}>
              <div className="flex items-center gap-2.5">
                <span className="flex size-[30px] shrink-0 items-center justify-center rounded-lg bg-subtle">
                  <EngineIcon engine={e.id} size={17} />
                </span>
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate font-semibold">{e.name}</span>
                  {e.id === best && (
                    <span className="shrink-0 rounded-full bg-accent-soft px-2 text-label font-semibold text-accent-fg">
                      {tr('onboarding.guide.recommended')}
                    </span>
                  )}
                </span>
                <Radio on={e.id === current} />
              </div>
              {what && <div className="mt-1.5 truncate text-label text-fg-muted">{tr(what)}</div>}
              <div className="mt-1 flex items-center text-label text-fg-secondary">
                <Dot tone={status.tone} />
                <span className="truncate">{status.text}</span>
              </div>
            </ChoiceCard>
          )
        })}
      </div>
      {!best && !missingInfo && <Note icon={Info}>{tr('onboarding.guide.noneReady')}</Note>}
      {missingInfo && (
        <div className="mt-2.5 flex items-center gap-3 rounded-lg bg-subtle px-3 py-2 text-meta">
          <span className="min-w-0 flex-1">
            <b className="font-semibold">{tr('onboarding.guide.missingTitle', { name: missingInfo.name })}</b>
            {missingInfo.message && <span className="text-fg-muted"> · {translateMessage(missingInfo.message)}</span>}
          </span>
          {missingInfo.installable && (
            <Button className="shrink-0" disabled={installing} onClick={() => void install(missingInfo)}>
              {installing && <Spinner />}
              {tr(installing ? 'onboarding.guide.installing' : 'onboarding.guide.install')}
            </Button>
          )}
        </div>
      )}

      <div className="mb-2 mt-5 text-meta text-fg-muted">{tr('onboarding.guide.permTitle')}</div>
      <div
        role="radiogroup"
        aria-label={tr('onboarding.guide.permTitle')}
        className="grid gap-1.5"
        style={{ gridTemplateColumns: `repeat(${modes.length}, minmax(0, 1fr))` }}
      >
        {modes.map(m => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={m === mode}
            onClick={() => chooseMode(m)}
            className={cn(
              'rounded-[9px] border px-2.5 py-2 text-left',
              m === mode ? 'border-accent-line bg-accent-soft' : 'border-line-card hover:border-line-strong',
            )}
          >
            <b className="block text-meta font-semibold">{PERMISSION_INFO[m].label}</b>
            <small className="mt-0.5 block text-label leading-snug text-fg-muted">
              {PERMISSION_HINTS[current]?.[m]?.() ?? PERMISSION_INFO[m].hint}
            </small>
          </button>
        ))}
      </div>
      {mode === 'full' && (
        <div className="mt-2.5 rounded-lg bg-warn/10 px-3 py-2 text-meta text-warn-fg">
          {tr('onboarding.guide.fullWarn')}
        </div>
      )}
      <Note icon={Info}>{tr('onboarding.guide.engineNote')}</Note>
    </>
  )
}

// ---------- 3 模型来源 ----------

export const sourceLabel = (source: CreditSource): string =>
  tr(
    source === 'platform'
      ? 'onboarding.guide.platformTitle'
      : source === 'custom'
        ? 'onboarding.guide.customTitle'
        : 'onboarding.guide.ownTitle',
  )

const SOURCES: Array<{ value: CreditSource; desc: () => string; chips: () => string[] }> = [
  {
    value: 'self',
    desc: () => tr('onboarding.guide.ownDesc'),
    chips: () => [
      tr('onboarding.guide.chipClaude'),
      tr('onboarding.guide.chipChatgpt'),
      tr('onboarding.guide.chipGoogle'),
    ],
  },
  {
    value: 'platform',
    desc: () => tr('onboarding.guide.platformDesc'),
    chips: () => ['Claude', 'GPT', 'Gemini', tr('onboarding.guide.chipBalance')],
  },
  {
    value: 'custom',
    desc: () => tr('onboarding.guide.customDesc'),
    chips: () => [tr('onboarding.guide.chipCompatible'), 'Anthropic', 'Gemini', tr('onboarding.guide.chipRelay')],
  },
]

const ISSUE_TEXT: Record<SourceIssue, TranslationKey> = {
  engine: 'onboarding.guide.needEngine',
  login: 'onboarding.guide.needLogin',
  self: 'onboarding.guide.needSelf',
  signin: 'onboarding.guide.needSignin',
  empty: 'onboarding.guide.needEmpty',
  protocol: 'onboarding.guide.needProtocol',
}
/** 用不了的原因，一句话（来源卡片下面、最后一步的清单里用） */
export const issueText = (issue: SourceIssue, engine: EngineId): string =>
  tr(ISSUE_TEXT[issue], { name: ENGINES[engine].name })

export function SourceStep({ onAddProvider }: { onAddProvider: () => void }) {
  useI18n()
  const ready = useGuideReadiness()
  const { pick } = useContext(PicksContext)
  const { engine, source } = ready
  const choose = (next: CreditSource): void => {
    pick({ source: { engine, value: next } })
    setDefaultSource(next, engine)
  }
  return (
    <>
      <StepTitle sub={tr('onboarding.guide.sourceSub')}>
        {tr('onboarding.guide.sourceTitleFor', { name: ENGINES[engine].name })}
      </StepTitle>
      <div role="radiogroup" aria-label={tr('onboarding.guide.sourceTitle')} className="grid grid-cols-3 gap-3">
        {SOURCES.map(s => {
          const issue = ready.issueOf(s.value)
          return (
            <ChoiceCard
              key={s.value}
              selected={source === s.value}
              onSelect={() => choose(s.value)}
              previewHeight={76}
              preview={
                <div className="flex flex-wrap content-start gap-1.5">
                  {s.chips().map(c => (
                    <span
                      key={c}
                      className="rounded-md border border-line-card bg-surface px-2 text-label leading-5 text-fg-secondary"
                    >
                      {c}
                    </span>
                  ))}
                </div>
              }
            >
              <div className="flex items-center gap-2 font-semibold">
                {sourceLabel(s.value)}
                <Radio on={source === s.value} />
              </div>
              <p className="mt-1 text-meta text-fg-muted">{s.desc()}</p>
              <div
                className={cn(
                  'mt-2 flex items-center text-label font-semibold',
                  issue ? 'text-warn-fg' : 'text-success',
                )}
              >
                <Dot tone={issue ? 'warn' : 'ok'} />
                {issue ? issueText(issue, engine) : tr('onboarding.guide.usable')}
              </div>
            </ChoiceCard>
          )
        })}
      </div>
      <SourcePanel ready={ready} choose={choose} onAddProvider={onAddProvider} />
    </>
  )
}

/** 来源卡片下面的一块：能用是绿的，用不了是黄的并给出路 */
function Panel({
  tone,
  title,
  desc,
  children,
}: {
  tone?: 'ok' | 'warn'
  title: ReactNode
  desc?: ReactNode
  children?: ReactNode
}) {
  return (
    <div
      className={cn(
        'mt-3.5 flex items-center gap-4 rounded-[10px] border px-4 py-3.5',
        tone === 'ok'
          ? 'border-accent-line bg-accent-soft'
          : tone === 'warn'
            ? 'border-warn/40 bg-warn/10'
            : 'border-line-card',
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{title}</div>
        {desc && <div className="text-meta text-fg-muted">{desc}</div>}
      </div>
      {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </div>
  )
}

const Usable = () => (
  <span className="shrink-0 text-meta font-semibold text-success">✓ {tr('onboarding.guide.ready')}</span>
)

function SourcePanel({
  ready,
  choose,
  onAddProvider,
}: {
  ready: GuideReadiness
  choose: (source: CreditSource) => void
  onAddProvider: () => void
}) {
  const { engine, info, source } = ready
  const name = ENGINES[engine].name
  const issue = ready.issueOf(source)
  if (issue === 'engine')
    return (
      <Panel
        tone="warn"
        title={issueText(issue, engine)}
        desc={info?.message ? translateMessage(info.message) : tr('onboarding.guide.engineBadDesc')}
      />
    )
  if (source === 'platform')
    return (
      <div className="mt-3.5 rounded-[10px] border border-line-card px-4 py-3.5">
        <PlatformLogin />
      </div>
    )
  if (source === 'custom') return <CustomPanel ready={ready} onAddProvider={onAddProvider} />
  if (!issue)
    return (
      <Panel
        tone="ok"
        title={
          info?.account?.plan
            ? tr('onboarding.guide.ownSignedInPlan', { name, plan: info.account.plan })
            : tr(GUIDE_LOGIN[engine] ? 'onboarding.guide.ownSignedIn' : 'onboarding.guide.ownConfigured', { name })
        }
        desc={tr('onboarding.guide.ownOkDesc')}
      >
        <Usable />
      </Panel>
    )
  const channel = GUIDE_LOGIN[engine]
  if (issue === 'login' && channel)
    return (
      <Panel tone="warn" title={tr('onboarding.guide.loginTitle', { name })} desc={tr('onboarding.guide.loginDesc')}>
        {/* 设置里现成的授权弹窗；登录好引擎状态变了，这一块自己变绿 */}
        <Button variant="primary" onClick={() => openAuthDialog(channel)}>
          {tr('onboarding.guide.loginButton', { name })}
        </Button>
      </Panel>
    )
  return (
    <Panel tone="warn" title={issueText('self', engine)} desc={tr('onboarding.guide.selfDesc')}>
      <Button onClick={() => choose('platform')}>{tr('onboarding.guide.usePlatform')}</Button>
      <Button onClick={() => choose('custom')}>{tr('onboarding.guide.useCustom')}</Button>
    </Panel>
  )
}

const HINTS = [
  ['onboarding.guide.hintChat', 'chat'],
  ['onboarding.guide.hintAnthropic', 'anthropic'],
  ['onboarding.guide.hintGemini', 'gemini'],
] as const

/** 自定义接口：没有接口时教怎么选协议并当场添加；有接口但这个引擎用不了时提示换引擎 */
function CustomPanel({ ready, onAddProvider }: { ready: GuideReadiness; onAddProvider: () => void }) {
  const toast = useToast()
  const { pick } = useContext(PicksContext)
  const engines = useGuideEngines()
  const { engine, usable, providers } = ready
  const name = ENGINES[engine].name
  const saved = usePlatform(engine).providerId
  const protocols = engineProtocols(engine).map(protocolShort).join(' / ')
  // 有能用的接口、默认还没指到其中一个：指到第一个，免得进了输入框还要再选一次
  const chosen = usable.find(p => p.id === saved) ?? usable[0]
  useEffect(() => {
    if (chosen && chosen.id !== saved) setDefaultCustom(chosen.id, chosen.models[0]?.id ?? null, engine)
  }, [chosen, saved, engine])

  if (chosen)
    return (
      <Panel
        tone="ok"
        title={tr('onboarding.guide.customOkTitle', {
          name: chosen.name,
          protocol: protocolShort(chosen.protocol),
          n: chosen.models.length,
        })}
        desc={tr('onboarding.guide.customOkDesc')}
      >
        <Usable />
      </Panel>
    )
  // 最近加的那个接口对不上：看哪个装了的引擎能用它
  const other = providers.at(-1)
  if (other) {
    const able = protocolExecutors(other.protocol).filter(
      id =>
        id !== engine &&
        engineRunnable(
          engines.find(e => e.id === id),
          'custom',
        ),
    )
    const target = able[0]
    const switchEngine = (): void => {
      if (!target) return
      pick({ engine: target, source: { engine: target, value: 'custom' } })
      setDefaultCustom(other.id, other.models[0]?.id ?? null, target)
      if (bridge)
        void bridge
          .setDefaultEngine(target)
          .then(() => refreshDefaults())
          .catch(err => toast(errorText(err)))
    }
    return (
      <Panel
        tone="warn"
        title={tr('onboarding.guide.customMismatchTitle', {
          provider: other.name,
          protocol: protocolShort(other.protocol),
          name,
        })}
        desc={
          <>
            {tr('onboarding.guide.customMismatchDesc', { name, protocols })}
            {able.length > 0 &&
              tr('onboarding.guide.customMismatchEngines', { engines: able.map(id => ENGINES[id].name).join(' / ') })}
          </>
        }
      >
        {target && (
          <Button variant="primary" onClick={switchEngine}>
            {tr('onboarding.guide.customSwitchEngine', { name: ENGINES[target].name })}
          </Button>
        )}
        <Button onClick={onAddProvider}>{tr('onboarding.guide.customAddAnother')}</Button>
      </Panel>
    )
  }
  return (
    <div className="mt-3.5 flex items-center gap-4 rounded-[10px] border border-line-card px-4 py-3.5">
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{tr('onboarding.guide.customAddTitle')}</div>
        <div className="text-meta text-fg-muted">{tr('onboarding.guide.customAddDesc', { name, protocols })}</div>
        <div className="mt-2 grid grid-cols-[auto_auto_1fr] items-center gap-x-2 gap-y-1 text-meta text-fg-secondary">
          {HINTS.map(([key, protocol]) => (
            <Fragment key={key}>
              <span>{tr(key)}</span>
              <span aria-hidden className="text-fg-faint">
                →
              </span>
              <span className="font-semibold">{protocolShort(protocol)}</span>
            </Fragment>
          ))}
        </div>
      </div>
      <Button variant="primary" className="shrink-0" onClick={onAddProvider}>
        {tr('onboarding.guide.customAddNow')}
      </Button>
    </div>
  )
}

const FAILURE = {
  timeout: { icon: Clock, title: 'onboarding.timeoutTitle', body: 'onboarding.timeoutBody' },
  denied: { icon: X, title: 'onboarding.deniedTitle', body: 'onboarding.deniedBody' },
  network: { icon: WifiOff, title: 'onboarding.networkTitle', body: 'onboarding.networkBody' },
  failed: { icon: X, title: 'onboarding.failedTitle', body: null },
} as const

/** 像素星空平台：原来欢迎页的浏览器授权流程，收进一块面板 */
function PlatformLogin() {
  useI18n()
  const acc = useAccount()
  const [attempted, setAttempted] = useState(false)
  const view = firstLaunchView(acc.status, acc.failure, attempted)
  const login = (): void => {
    setAttempted(true)
    void acc.login()
  }
  if (view === 'waiting') return <Waiting acc={acc} onLogin={login} />
  if (view === 'success')
    return (
      <div className="flex items-center gap-4">
        <div className="min-w-0 flex-1">
          <div className="font-semibold">{tr('onboarding.guide.signedInAs', { email: acc.user?.email ?? '' })}</div>
          {acc.balanceText && (
            <div className="text-meta text-fg-muted">{tr('onboarding.balance', { amount: acc.balanceText })}</div>
          )}
        </div>
        <span className="shrink-0 text-meta font-semibold text-success">✓ {tr('onboarding.guide.signedIn')}</span>
      </div>
    )
  if (view === 'error') {
    const kind = FAILURE[acc.failure ?? 'failed']
    const Icon = kind.icon
    return (
      <div className="flex items-center gap-4">
        <Icon size={18} strokeWidth={1.7} className="shrink-0 text-danger" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="font-semibold">{tr(kind.title)}</div>
          <div className="break-words text-meta text-fg-muted">
            {kind.body ? tr(kind.body) : acc.error ? translateMessage(acc.error) : null}
          </div>
        </div>
        <Button variant="primary" className="shrink-0" onClick={login}>
          {tr('onboarding.retry')}
        </Button>
      </div>
    )
  }
  return (
    <div className="flex items-center gap-4">
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{tr('onboarding.guide.platformSignIn')}</div>
        <div className="text-meta text-fg-muted">
          {tr('onboarding.guide.platformSignInDesc')} {tr('onboarding.noAccount')}
          <button
            type="button"
            className="text-accent-fg hover:underline"
            onClick={() => void window.pixelsky?.app.open('register')}
          >
            {tr('onboarding.register')}
          </button>
        </div>
      </div>
      <Button variant="primary" icon={ExternalLink} className="shrink-0" onClick={login}>
        {tr('onboarding.signInBrowser')}
      </Button>
    </div>
  )
}

function Waiting({ acc, onLogin }: { acc: UseAccountResult; onLogin: () => void }) {
  useI18n()
  const code = acc.authCode ?? ''
  // 倒计时从看到这个核对码开始算（重新打开浏览器会换新的核对码，从头算）
  const started = useRef<{ code: string; at: number }>({ code, at: Date.now() })
  if (started.current.code !== code) started.current = { code, at: Date.now() }
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const left = loginRemaining(started.current.at, now)
  const [copied, setCopied] = useState(false)
  const copyLink = (): void => {
    if (!acc.loginUrl) return
    void navigator.clipboard.writeText(acc.loginUrl).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })
  }
  const link = 'text-accent-fg hover:underline disabled:text-fg-faint disabled:no-underline'
  return (
    <div>
      <div className="flex items-center gap-2.5 text-ui" role="status">
        <Spinner />
        <span className="font-semibold">{tr('onboarding.waiting')}</span>
        <span
          data-private="code"
          data-peek
          className="ml-2 font-mono text-[17px] font-semibold tracking-[0.12em]"
          aria-label={`${tr('onboarding.codeLabel')} ${code}`}
        >
          {code}
        </span>
        <span className="ml-auto text-meta tabular-nums text-fg-muted">{left.text}</span>
      </div>
      <div className="mt-2 h-[3px] overflow-hidden rounded-full bg-subtle">
        <div className="h-full rounded-full bg-accent" style={{ width: `${(left.ms / LOGIN_WAIT_MS) * 100}%` }} />
      </div>
      <p className="mb-0 mt-2 flex flex-wrap gap-x-3 gap-y-1 text-meta text-fg-muted">
        <span>{tr('onboarding.waitSub')}</span>
        <button type="button" className={link} onClick={onLogin}>
          {tr('onboarding.reopen')}
        </button>
        <button type="button" className={link} disabled={!acc.loginUrl} onClick={copyLink}>
          {copied ? tr('onboarding.copied') : tr('onboarding.copyLink')}
        </button>
        <button type="button" className={link} onClick={() => void acc.cancelLogin()}>
          <Undo2 size={12} className="mr-1 inline align-[-1px]" aria-hidden />
          {tr('onboarding.guide.cancel')}
        </button>
      </p>
    </div>
  )
}

// ---------- 4 第一个项目 ----------

export function ProjectStep() {
  useI18n()
  const toast = useToast()
  const project = useEngineState(s => s.projects.find(p => p.id === s.currentProjectId && !isChatProject(p.id)))
  const [found, setFound] = useState<ProjectImportCandidate[]>([])
  const [over, setOver] = useState(false)
  useEffect(() => {
    let live = true
    scanProjectImports()
      .then(batch => {
        if (live && batch) setFound(guideFoundProjects(batch.candidates))
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [])
  // quiet：不弹「这个项目有会话可以接着聊」（会盖住步骤条；下面的说明和打开后的新任务页都会提）
  const pick = (): void => void addProject({ quiet: true }).catch(err => toast(errorText(err)))
  const addPaths = (paths: string[]): void =>
    void addProjectPaths(paths, { quiet: true }).catch(err => toast(errorText(err)))
  const drop = (e: DragEvent): void => {
    e.preventDefault()
    setOver(false)
    const paths = [...e.dataTransfer.files].map(f => window.pixelsky?.pathForFile(f) ?? '').filter(Boolean)
    if (paths.length) addPaths(paths)
  }
  const same = (a: string, b: string | undefined): boolean => !!b && a.toLowerCase() === b.toLowerCase()

  return (
    <>
      <StepTitle sub={tr('onboarding.guide.projectSub')}>{tr('onboarding.guide.projectTitle')}</StepTitle>
      <div
        onDragOver={e => {
          e.preventDefault()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
        className={cn(
          'rounded-xl border-[1.5px] px-5 transition-colors',
          project
            ? 'flex items-center gap-3 border-solid border-accent-line bg-accent-soft py-4'
            : 'border-dashed py-7 text-center text-fg-muted',
          !project && (over ? 'border-accent-line bg-accent-soft' : 'border-line-strong'),
        )}
      >
        {project ? (
          <>
            <FolderOpen size={22} strokeWidth={1.6} className="shrink-0 text-accent-fg" aria-hidden />
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold">{project.name}</div>
              <div className="truncate font-mono text-meta text-fg-muted">{project.path}</div>
            </div>
            <Button className="shrink-0" onClick={pick}>
              {tr('onboarding.guide.change')}
            </Button>
          </>
        ) : (
          <>
            <FolderOpen size={26} strokeWidth={1.4} className="mx-auto" aria-hidden />
            <div className="mb-2.5 mt-2 text-[15px] font-semibold text-fg">{tr('onboarding.guide.drop')}</div>
            <Button variant="primary" onClick={pick}>
              {tr('onboarding.guide.pickFolder')}
            </Button>
          </>
        )}
      </div>
      {found.length > 0 && (
        <>
          <div className="my-4 flex items-center gap-2.5 text-label text-fg-faint before:h-px before:flex-1 before:bg-line-card after:h-px after:flex-1 after:bg-line-card">
            {tr('onboarding.guide.found')}
          </div>
          <div role="radiogroup" aria-label={tr('onboarding.guide.found')} className="grid grid-cols-2 gap-2">
            {found.map(c => (
              <ChoiceCard key={c.path} selected={same(c.path, project?.path)} onSelect={() => addPaths([c.path])}>
                <div className="flex items-center gap-2.5">
                  <FolderOpen size={16} strokeWidth={1.6} className="shrink-0 text-fg-muted" aria-hidden />
                  <span className="min-w-0">
                    <span className="block truncate font-semibold">{c.name}</span>
                    <span className="block truncate text-label text-fg-faint">
                      {[c.path, ...c.sources].join(' · ')}
                    </span>
                  </span>
                </div>
              </ChoiceCard>
            ))}
          </div>
        </>
      )}
      <Note icon={Info}>{tr('onboarding.guide.resumeNote')}</Note>
    </>
  )
}
