// 新手指导（docs/ui/onboarding-guide.md，样稿 docs/ui/onboarding-guide-mockup.html）：第一次打开时占满窗口的五步向导，
// 每一步选了就写进现有设置；设置 › 对话里能重新打开。出现条件和「看过」的记录见 firstLaunchLogic.ts
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeftRight, Check, ChevronLeft, Languages, MessagesSquare, Terminal } from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, type TranslationKey } from '@/i18n/core'
import { Button, Kbd, Logo, Select, cn } from '@/ui'
import { ENGINES, isChatProject } from '@pixelsky/protocol'
import { isDemo } from '@/data'
import { demo } from '@/data/demo'
import { useEngineState } from '@/features/engine'
import { appendComposerDraft } from '@/features/engine/drafts'
import { bridge } from '@/features/engine/store'
import { useAccount } from '@/features/account'
import { engineProtocols } from '@/features/account/providers'
import { useSettings } from '@/features/settings/SettingsProvider'
import { AccentPicker } from '@/features/settings/AccentSettings'
import { ProviderDialog } from '@/features/settings/models/CustomApiSettings'
import { useAuthDialog } from '@/features/model-channels/authDialogStore'
import { useTheme, type ThemePreference } from '@/features/appearance/ThemeProvider'
import { PERMISSION_INFO } from '@/features/engine/labels'
import { setNewTaskView, useNewTaskView } from '@/features/session/newTaskView'
import { composerTarget, focusComposer } from '@/features/session/composerTarget'
import { paneActions } from '@/features/panes/store'
import { LOCALE_OPTIONS, type Locale } from '../../../../shared/i18n/messages'
import {
  GUIDE_STEPS,
  OPEN_GUIDE_EVENT,
  decideFirstLaunch,
  finishFirstLaunch,
  firstLaunchDone,
  firstLaunchEngine,
  type FirstLaunchDecision,
} from './firstLaunchLogic'
import { armTour } from './tourSteps'
import { ChoiceCard, Note, Radio, StepTitle } from './GuideParts'
import {
  EngineStep,
  GuidePicksProvider,
  ProjectStep,
  SourceStep,
  issueText,
  sourceLabel,
  useGuideReadiness,
} from './GuideSteps'

export function FirstLaunch() {
  useI18n()
  const ready = useEngineState(s => s.ready)
  const projects = useEngineState(s => s.projects.length)
  const sessions = useEngineState(s => s.sessions.length)
  const acc = useAccount()
  const [decision, setDecision] = useState<FirstLaunchDecision>(() => (isDemo || firstLaunchDone() ? 'skip' : 'wait'))
  useEffect(() => {
    if (decision !== 'wait') return
    const next = decideFirstLaunch({
      demo: isDemo,
      done: firstLaunchDone(),
      engineReady: ready,
      projects,
      sessions,
      account: acc.status,
    })
    // 用过的（有项目、会话或已登录）直接记成看过，以后不再判断
    if (next === 'skip') finishFirstLaunch()
    if (next !== 'wait') setDecision(next)
  }, [decision, ready, projects, sessions, acc.status])
  // 设置里「重新打开」（演示模式也能开，方便截图）
  useEffect(() => {
    const open = (): void => setDecision('show')
    window.addEventListener(OPEN_GUIDE_EVENT, open)
    return () => window.removeEventListener(OPEN_GUIDE_EVENT, open)
  }, [])

  if (decision !== 'show') return null
  return (
    <GuidePicksProvider>
      <Guide
        onDone={() => {
          finishFirstLaunch()
          // 走完后第一次进工作台给一遍分步引导（docs/ui/feature-gaps-batch4.md §2）
          armTour()
          setDecision('skip')
        }}
      />
    </GuidePicksProvider>
  )
}

const STARTERS = ['onboarding.guide.starter1', 'onboarding.guide.starter2', 'onboarding.guide.starter3'] as const

function Guide({ onDone }: { onDone: () => void }) {
  const { locale, setLocale } = useI18n()
  useFirstLaunchEngine()
  const [step, setStep] = useState(1)
  // 走到过的最远一步：步骤条上这之前的都能点回去
  const [seen, setSeen] = useState(1)
  const [adding, setAdding] = useState(false)
  const [starter, setStarter] = useState<number | null>(null)
  const { openSettings } = useSettings()
  const ready = useGuideReadiness()
  const issue = ready.issueOf(ready.source)
  const authOpen = useAuthDialog() !== null
  const last = step === GUIDE_STEPS
  const goto = (n: number): void => {
    setStep(n)
    setSeen(s => Math.max(s, n))
  }
  const next = (): void => {
    if (!last) return goto(step + 1)
    onDone()
    // 选的示例任务放进输入框，不发送。第一次打开时工作台还没有标签：先开一个新任务
    // （auto：选了「新任务打开在终端」也留在界面里，终端里看不到草稿）
    if (starter !== null) {
      if (!composerTarget()) paneActions.open(null, { auto: true })
      const target = composerTarget()
      if (target) {
        appendComposerDraft(target.key, tr(STARTERS[starter]))
        focusComposer(target.key)
      }
    }
    // 选了自定义接口却一个都还没加：去填接口
    if (ready.source === 'custom' && issue === 'empty') openSettings('models')
  }
  const nextRef = useRef(next)
  nextRef.current = next
  // 上面开着添加接口、引擎登录的对话框时，快捷键是它们的
  const covered = adding || authOpen
  const coveredRef = useRef(covered)
  coveredRef.current = covered
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !coveredRef.current) {
        e.preventDefault()
        nextRef.current()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="guide-title"
      // 添加接口的对话框（z-50）和它的菜单要盖在指导上面：开着时把指导降下去
      className={cn('fixed inset-0 flex flex-col bg-app text-fg', adding ? 'z-40' : 'z-[90]')}
    >
      {/* 窗口顶部可以拖动；右上角的窗口按钮在这一层上面（App 里最后渲染） */}
      <div className="drag h-10 shrink-0" />
      <div className="flex min-h-0 flex-1 justify-center overflow-y-auto px-6 pb-6">
        <div className="flex h-full max-h-[780px] min-h-[560px] w-full max-w-[900px] flex-col rounded-[14px] border border-line-card bg-surface px-8 pt-6">
          <header className="flex items-center gap-2.5">
            <Logo size={24} />
            <span className="text-ui font-semibold">{tr('ui.Logo.pixelStarrySky')}</span>
            <span className="ml-auto flex items-center gap-1.5 text-fg-muted">
              <Languages size={15} strokeWidth={1.7} aria-hidden />
              <Select<Locale>
                label={tr('onboarding.guide.language')}
                value={locale}
                options={LOCALE_OPTIONS}
                onChange={setLocale}
                className="w-[118px]"
              />
            </span>
          </header>
          <Stepper step={step} seen={seen} warn={issue && seen >= 3 ? 3 : null} onGo={goto} />
          <div className="min-h-0 flex-1 overflow-y-auto pb-4">
            {step === 1 && <ViewStep />}
            {step === 2 && <EngineStep />}
            {step === 3 && <SourceStep onAddProvider={() => setAdding(true)} />}
            {step === 4 && <ProjectStep />}
            {step === 5 && <StartStep onGo={goto} starter={starter} onStarter={setStarter} />}
          </div>
          <footer className="flex items-center gap-2 border-t border-line-card py-4">
            <Button variant="ghost" onClick={onDone}>
              {tr('onboarding.guide.later')}
            </Button>
            <div className="ml-auto flex gap-2">
              {step > 1 && (
                <Button icon={ChevronLeft} onClick={() => setStep(step - 1)}>
                  {tr('onboarding.guide.back')}
                </Button>
              )}
              <Button variant="primary" onClick={next}>
                {tr(last ? 'onboarding.guide.finish' : 'onboarding.guide.next')}
                <Kbd className="text-inherit opacity-60">Ctrl ↵</Kbd>
              </Button>
            </div>
          </footer>
        </div>
      </div>
      {adding && (
        <ProviderDialog
          provider={null}
          initialProtocol={engineProtocols(ready.engine)[0]}
          close={() => setAdding(false)}
        />
      )}
    </div>
  )
}

const STEP_NAMES: readonly TranslationKey[] = [
  'onboarding.guide.stepView',
  'onboarding.guide.stepEngine',
  'onboarding.guide.stepSource',
  'onboarding.guide.stepProject',
  'onboarding.guide.stepStart',
]

/** 步骤条：每步写名字，走过的能点回去；warn 是还没准备好的那一步（数字换成「!」） */
function Stepper({
  step,
  seen,
  warn,
  onGo,
}: {
  step: number
  seen: number
  warn: number | null
  onGo: (step: number) => void
}) {
  useI18n()
  return (
    <nav aria-label={tr('onboarding.guide.steps')} className="-ml-1 mb-4 mt-4 flex items-center gap-1 text-meta">
      {STEP_NAMES.map((key, i) => {
        const n = i + 1
        const current = n === step
        const reachable = n <= seen && !current
        const bad = warn === n && !current
        return (
          <Fragment key={key}>
            {i > 0 && <span aria-hidden className="h-px w-3.5 bg-line-strong" />}
            <button
              type="button"
              disabled={!reachable}
              aria-current={current ? 'step' : undefined}
              title={bad ? tr('onboarding.guide.stepNotReady') : undefined}
              onClick={() => onGo(n)}
              className={cn(
                'flex items-center gap-1.5 rounded-full py-0.5 pl-1 pr-2.5',
                current
                  ? 'bg-accent-soft font-semibold text-fg'
                  : reachable
                    ? 'text-fg-secondary hover:bg-hover'
                    : 'text-fg-faint',
              )}
            >
              <span
                className={cn(
                  'flex size-[18px] items-center justify-center rounded-full text-label font-bold',
                  current
                    ? 'bg-accent text-accent-on'
                    : bad
                      ? 'bg-warn/15 text-warn-fg'
                      : reachable
                        ? 'bg-accent-soft text-accent-fg'
                        : 'bg-selected text-fg-muted',
                )}
              >
                {bad ? '!' : reachable && n < step ? <Check size={11} strokeWidth={3} aria-hidden /> : n}
              </span>
              {tr(key)}
            </button>
          </Fragment>
        )
      })}
    </nav>
  )
}

/**
 * 新装、默认引擎没装时换一个能用的（firstLaunchEngine）：检测结果回来后判断一次，之后用户自己换的不再动。
 * 只在指导打开时调用；重新打开时默认引擎装着，不会换
 */
function useFirstLaunchEngine(): void {
  const engines = useEngineState(s => s.engines)
  const current = useEngineState(s => s.defaults?.engine)
  const decided = useRef(false)
  useEffect(() => {
    if (decided.current || !bridge) return
    const next = firstLaunchEngine(engines, current)
    if (next === undefined) return
    decided.current = true
    if (next) void bridge.setDefaultEngine(next).catch(() => undefined)
  }, [engines, current])
}

// ---------- 1 打开方式 ----------

function ViewStep() {
  useI18n()
  const view = useNewTaskView()
  return (
    <>
      <div className="mb-1.5 text-label font-semibold tracking-[0.08em] text-accent-fg">
        {tr('onboarding.guide.welcome')}
      </div>
      <StepTitle sub={tr('onboarding.guide.viewSub')}>{tr('onboarding.guide.viewTitle')}</StepTitle>
      <div role="radiogroup" aria-label={tr('newTaskView.title')} className="grid grid-cols-2 gap-3">
        <ChoiceCard selected={view === 'chat'} onSelect={() => setNewTaskView('chat')} preview={<ChatPreview />}>
          <div className="flex items-center gap-2 font-semibold">
            <MessagesSquare size={16} strokeWidth={1.7} aria-hidden />
            {tr('newTaskView.chat')}
            <span className="rounded-full bg-accent-soft px-2 text-label font-semibold text-accent-fg">
              {tr('onboarding.guide.recommended')}
            </span>
            <Radio on={view === 'chat'} />
          </div>
          <p className="mt-1 text-meta text-fg-muted">{tr('onboarding.guide.chatDesc')}</p>
        </ChoiceCard>
        <ChoiceCard
          selected={view === 'terminal'}
          onSelect={() => setNewTaskView('terminal')}
          preview={<TerminalPreview />}
        >
          <div className="flex items-center gap-2 font-semibold">
            <Terminal size={16} strokeWidth={1.7} aria-hidden />
            {tr('newTaskView.terminal')}
            <Radio on={view === 'terminal'} />
          </div>
          <p className="mt-1 text-meta text-fg-muted">{tr('onboarding.guide.terminalDesc')}</p>
          <p className="mt-1.5 text-label text-fg-faint">{tr('onboarding.guide.terminalNote')}</p>
        </ChoiceCard>
      </div>
      <Note icon={ArrowLeftRight}>{tr('onboarding.guide.viewNote')}</Note>
    </>
  )
}

const DIFF_OLD = '12 − return fetch(url)'
const DIFF_NEW = '12 + return withRetry(fetch, url)'

function ChatPreview() {
  useI18n()
  return (
    <div className="flex h-full flex-col gap-1.5 rounded-[9px] border border-line-card bg-surface p-2.5 text-label">
      <div className="self-end rounded-lg bg-selected px-2 py-0.5">{tr('onboarding.guide.demoAsk')}</div>
      <div className="text-fg-muted">
        ✎ {tr('onboarding.guide.demoEdited')} <b className="font-semibold text-fg">api.ts</b>{' '}
        <span className="text-success">+1</span> <span className="text-danger">−1</span>
      </div>
      <div className="overflow-hidden rounded-md font-mono text-[11px] leading-[1.6]">
        <div className="bg-danger/10 px-2">{DIFF_OLD}</div>
        <div className="bg-success/10 px-2">{DIFF_NEW}</div>
      </div>
      <div>{tr('onboarding.guide.demoDone')}</div>
      <div className="mt-auto rounded-lg border border-line-card px-2 py-1 text-fg-faint">
        {tr('onboarding.guide.demoFollow')}
      </div>
    </div>
  )
}

function TerminalPreview() {
  useI18n()
  return (
    <div className="h-full rounded-[9px] border border-line-card bg-[var(--terminal-bg)] px-3 py-2.5 font-mono text-[11.5px] leading-[1.65] text-[var(--terminal-fg)]">
      <div>
        <span className="text-success">❯</span> claude
      </div>
      <div>&gt; {tr('onboarding.guide.demoAsk')}</div>
      <div>
        <span className="text-success">●</span> Update(src/api.ts)
      </div>
      <div className="text-fg-muted">{'  ⎿ 1 addition, 1 removal'}</div>
      <div className="text-danger">{'    ' + DIFF_OLD}</div>
      <div className="text-success">{'    ' + DIFF_NEW}</div>
      <div>
        <span className="text-success">●</span> {tr('onboarding.guide.demoDone')}
      </div>
    </div>
  )
}

// ---------- 5 开始：检查一遍、第一个任务、外观 ----------

const THEMES: Array<{ value: ThemePreference; label: () => string }> = [
  { value: 'light', label: () => tr('onboarding.guide.light') },
  { value: 'dark', label: () => tr('onboarding.guide.dark') },
  { value: 'system', label: () => tr('onboarding.guide.system') },
]

function StartStep({
  onGo,
  starter,
  onStarter,
}: {
  onGo: (step: number) => void
  starter: number | null
  onStarter: (index: number | null) => void
}) {
  useI18n()
  const { preference, setPreference } = useTheme()
  const view = useNewTaskView()
  const defaults = useEngineState(s => s.defaults)
  const liveConfig = useEngineState(s => s.config)
  const config = isDemo ? demo().engines.config : liveConfig
  const project = useEngineState(s => s.projects.find(p => p.id === s.currentProjectId && !isChatProject(p.id)))
  const ready = useGuideReadiness()
  const { engine, source } = ready
  const issue = ready.issueOf(source)
  const mode = config?.[engine]?.defaults.permissionMode ?? defaults?.permissionMode
  // ok：true 好了 / false 没准备好（标黄）/ null 可以不选
  const rows: Array<{ ok: boolean | null; label: string; value: ReactNode; step: number; action: TranslationKey }> = [
    {
      ok: true,
      label: tr('onboarding.guide.sumEngine'),
      value: [ENGINES[engine].name, mode ? PERMISSION_INFO[mode].label : null].filter(Boolean).join(' · '),
      step: 2,
      action: 'onboarding.guide.rowEdit',
    },
    {
      ok: !issue,
      label: tr('onboarding.guide.sumSource'),
      value: issue ? `${sourceLabel(source)} · ${issueText(issue, engine)}` : sourceLabel(source),
      step: 3,
      action: issue ? 'onboarding.guide.rowFix' : 'onboarding.guide.rowEdit',
    },
    {
      ok: project ? true : null,
      label: tr('onboarding.guide.sumProject'),
      value: project?.path ?? tr('onboarding.guide.noProject'),
      step: 4,
      action: project ? 'onboarding.guide.rowEdit' : 'onboarding.guide.rowPick',
    },
    {
      ok: true,
      label: tr('onboarding.guide.sumView'),
      value: tr(view === 'chat' ? 'newTaskView.chat' : 'newTaskView.terminal'),
      step: 1,
      action: 'onboarding.guide.rowEdit',
    },
  ]
  const label = 'mb-2 mt-4 text-meta text-fg-muted'
  return (
    <>
      <StepTitle sub={tr(issue ? 'onboarding.guide.finalPendingSub' : 'onboarding.guide.finalReadySub')}>
        {tr(issue ? 'onboarding.guide.finalPendingTitle' : 'onboarding.guide.finalReadyTitle')}
      </StepTitle>
      <div className="overflow-hidden rounded-[10px] border border-line-card text-meta">
        {rows.map((row, i) => (
          <div
            key={row.step}
            className={cn(
              'flex items-center gap-2.5 px-3.5 py-2',
              i > 0 && 'border-t border-line-card',
              row.ok === false && 'bg-warn/10',
            )}
          >
            <span
              aria-hidden
              className={cn(
                'w-4 shrink-0 text-center font-bold',
                row.ok ? 'text-success' : row.ok === false ? 'text-warn-fg' : 'text-fg-faint',
              )}
            >
              {row.ok ? '✓' : row.ok === false ? '!' : '–'}
            </span>
            <span className="w-24 shrink-0 text-fg-muted">{row.label}</span>
            <span className="min-w-0 flex-1 truncate">{row.value}</span>
            <button type="button" className="shrink-0 text-accent-fg hover:underline" onClick={() => onGo(row.step)}>
              {tr(row.action)}
            </button>
          </div>
        ))}
      </div>

      <div className={label}>{tr('onboarding.guide.starterTitle')}</div>
      {project ? (
        <div className="grid grid-cols-3 gap-2">
          {STARTERS.map((key, i) => (
            <button
              key={key}
              type="button"
              aria-pressed={starter === i}
              onClick={() => onStarter(starter === i ? null : i)}
              className={cn(
                'rounded-[10px] border px-3 py-2 text-left text-meta',
                starter === i ? 'border-accent-line bg-accent-soft' : 'border-line-card hover:border-line-strong',
              )}
            >
              {tr(key)}
            </button>
          ))}
        </div>
      ) : (
        <p className="m-0 text-meta text-fg-muted">
          {tr('onboarding.guide.starterNeedProject')}{' '}
          <button type="button" className="text-accent-fg hover:underline" onClick={() => onGo(4)}>
            {tr('onboarding.guide.rowPick')}
          </button>
        </p>
      )}

      <div className={label}>
        {tr('onboarding.guide.lookLabel')} · {tr('onboarding.guide.lookLater')}
      </div>
      <div className="flex flex-wrap items-center gap-3.5 text-meta text-fg-muted">
        <div
          role="radiogroup"
          aria-label={tr('onboarding.guide.lookLabel')}
          className="flex rounded-lg bg-subtle p-0.5"
        >
          {THEMES.map(({ value, label: text }) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={preference === value}
              onClick={() => setPreference(value)}
              className={cn(
                'rounded-md px-3 py-1',
                preference === value ? 'bg-surface text-fg shadow-sm' : 'hover:text-fg',
              )}
            >
              {text()}
            </button>
          ))}
        </div>
        <AccentPicker />
      </div>
    </>
  )
}
