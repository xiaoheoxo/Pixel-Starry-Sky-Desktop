// 新手指导第 2～4 步：默认引擎和权限、模型来源（含平台登录）、第一个项目（docs/ui/onboarding-guide.md §2）
import { useEffect, useRef, useState, type DragEvent } from 'react'
import { Clock, ExternalLink, FolderOpen, Info, Undo2, WifiOff, X } from 'lucide-react'
import { ENGINES, isChatProject, type EngineId, type EngineInfo, type PermissionMode } from '@pixelsky/protocol'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '@/i18n/core'
import { Button, EngineIcon, Spinner, cn, useToast } from '@/ui'
import { isDemo } from '@/data'
import { demo } from '@/data/demo'
import { useEngineState } from '@/features/engine'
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
import { setDefaultSource, usePlatform, type CreditSource } from '@/features/account/platform'
import type { ProjectImportCandidate } from '../../../../shared/types/project-import'
import { ChoiceCard, Note, Radio, StepTitle } from './GuideParts'
import {
  LOGIN_WAIT_MS,
  firstLaunchView,
  guideEngines,
  guideFoundProjects,
  installed,
  loginRemaining,
} from './firstLaunchLogic'

const errorText = (err: unknown): string => translateMessage(cleanIpcError(err, ''))

/** 检测到的引擎；演示模式用演示数据（只有状态，能力按引擎描述补上） */
export function useGuideEngines(): EngineInfo[] {
  const live = useEngineState(s => s.engines)
  if (!isDemo) return live
  return demo().engines.status.map(e => ({ ...e, short: ENGINES[e.id].short, caps: ENGINES[e.id].caps }) as EngineInfo)
}

// ---------- 2 默认引擎和权限 ----------

function engineStatus(e: EngineInfo): string {
  if (!installed(e)) return tr('onboarding.guide.missing')
  if (e.id === 'pixel') return tr('onboarding.guide.builtIn')
  const version = e.version
    ? tr('onboarding.guide.installed', { version: e.version })
    : tr('onboarding.guide.installedNoVersion')
  return e.status === 'unauthenticated' ? `${version} · ${tr('onboarding.guide.signedOut')}` : version
}

export function EngineStep() {
  useI18n()
  const toast = useToast()
  const engines = guideEngines(useGuideEngines())
  const defaults = useEngineState(s => s.defaults)
  const liveConfig = useEngineState(s => s.config)
  const config = isDemo ? demo().engines.config : liveConfig
  // 点了马上显示选中（宿主改完广播回来之前、演示模式没有宿主）
  const [picked, setPicked] = useState<EngineId | null>(null)
  const current = picked ?? defaults?.engine ?? 'claude'
  const [missing, setMissing] = useState<EngineId | null>(null)
  const [installing, setInstalling] = useState(false)
  const [modePick, setModePick] = useState<{ engine: EngineId; mode: PermissionMode } | null>(null)

  const choose = (e: EngineInfo): void => {
    if (!installed(e)) return setMissing(e.id)
    setMissing(null)
    setPicked(e.id)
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
        {engines.map(e => (
          <ChoiceCard key={e.id} selected={e.id === current} dim={!installed(e)} onSelect={() => choose(e)}>
            <div className="flex items-center gap-2.5">
              <span className="flex size-[30px] shrink-0 items-center justify-center rounded-lg bg-subtle">
                <EngineIcon engine={e.id} size={17} />
              </span>
              <span className="min-w-0">
                <span className="block truncate font-semibold">{e.name}</span>
                <span className={cn('block truncate text-label', installed(e) ? 'text-fg-muted' : 'text-warn-fg')}>
                  {engineStatus(e)}
                </span>
              </span>
              <Radio on={e.id === current} />
            </div>
          </ChoiceCard>
        ))}
      </div>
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

export function SourceStep() {
  useI18n()
  const engine = useEngineState(s => s.defaults?.engine) ?? 'claude'
  const platform = usePlatform(engine)
  const [picked, setPicked] = useState<CreditSource | null>(null)
  const source = picked ?? platform.source
  const choose = (next: CreditSource): void => {
    setPicked(next)
    setDefaultSource(next, engine)
  }
  return (
    <>
      <StepTitle sub={tr('onboarding.guide.sourceSub')}>{tr('onboarding.guide.sourceTitle')}</StepTitle>
      <div role="radiogroup" aria-label={tr('onboarding.guide.sourceTitle')} className="grid grid-cols-3 gap-3">
        {SOURCES.map(s => (
          <ChoiceCard
            key={s.value}
            selected={source === s.value}
            onSelect={() => choose(s.value)}
            previewHeight={86}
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
          </ChoiceCard>
        ))}
      </div>
      <div className="mt-3.5 rounded-[10px] border border-line-card px-4 py-3.5">
        {source === 'self' && <OwnStatus />}
        {source === 'platform' && <PlatformLogin />}
        {source === 'custom' && (
          <>
            <div className="font-semibold">{tr('onboarding.guide.customLater')}</div>
            <div className="text-meta text-fg-muted">{tr('onboarding.guide.customLaterDesc')}</div>
          </>
        )}
      </div>
    </>
  )
}

/** 用引擎自己的登录：Claude Code、Codex 装了的各一行登录状态 */
function OwnStatus() {
  useI18n()
  const engines = useGuideEngines().filter(e => (e.id === 'claude' || e.id === 'codex') && installed(e))
  if (!engines.length) return <div className="text-meta text-fg-muted">{tr('onboarding.guide.ownNone')}</div>
  const ready = engines.some(e => e.status === 'ready')
  return (
    <div className="flex items-center gap-4">
      <div className="min-w-0 flex-1 space-y-0.5 text-meta">
        {engines.map(e => (
          <div key={e.id} className={e.status === 'ready' ? 'font-semibold' : 'text-fg-muted'}>
            {e.status !== 'ready'
              ? tr('onboarding.guide.ownSignedOut', { name: e.name })
              : e.account?.plan
                ? tr('onboarding.guide.ownSignedInPlan', { name: e.name, plan: e.account.plan })
                : tr('onboarding.guide.ownSignedIn', { name: e.name })}
          </div>
        ))}
      </div>
      {ready && <span className="shrink-0 text-meta font-semibold text-success">✓ {tr('onboarding.guide.ready')}</span>}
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
  const pick = (): void => void addProject().catch(err => toast(errorText(err)))
  const addPaths = (paths: string[]): void => void addProjectPaths(paths).catch(err => toast(errorText(err)))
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
