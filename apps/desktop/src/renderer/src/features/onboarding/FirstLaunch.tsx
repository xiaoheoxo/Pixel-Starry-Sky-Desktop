// 新手指导（docs/ui/onboarding-guide.md，样稿 docs/ui/onboarding-guide-mockup.html）：第一次打开时占满窗口的五步向导，
// 每一步选了就写进现有设置；设置 › 对话里能重新打开。出现条件和「看过」的记录见 firstLaunchLogic.ts
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeftRight, ChevronLeft, Languages, MessagesSquare, Monitor, Moon, Sun, Terminal } from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { Button, Kbd, Logo, Select, cn } from '@/ui'
import { ENGINES } from '@pixelsky/protocol'
import { isDemo } from '@/data'
import { demo } from '@/data/demo'
import { useEngineState } from '@/features/engine'
import { bridge } from '@/features/engine/store'
import { useAccount } from '@/features/account'
import { usePlatform } from '@/features/account/platform'
import { useSettings } from '@/features/settings/SettingsProvider'
import { AccentPicker, accentLabel } from '@/features/settings/AccentSettings'
import { useAccent } from '@/features/appearance/accent'
import { useTheme, type ThemePreference } from '@/features/appearance/ThemeProvider'
import { PERMISSION_INFO } from '@/features/engine/labels'
import { setNewTaskView, useNewTaskView } from '@/features/session/newTaskView'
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
import { ChoiceCard, Note, Radio, StepTitle } from './GuideParts'
import { EngineStep, ProjectStep, SourceStep, sourceLabel } from './GuideSteps'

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
    <Guide
      onDone={() => {
        finishFirstLaunch()
        setDecision('skip')
      }}
    />
  )
}

function Guide({ onDone }: { onDone: () => void }) {
  const { locale, setLocale } = useI18n()
  useFirstLaunchEngine()
  const [step, setStep] = useState(1)
  const { openSettings } = useSettings()
  const engine = useEngineState(s => s.defaults?.engine) ?? 'claude'
  const source = usePlatform(engine).source
  const last = step === GUIDE_STEPS
  const next = (): void => {
    if (!last) return setStep(step + 1)
    onDone()
    // 选了自定义接口：去填接口
    if (source === 'custom') openSettings('models')
  }
  const nextRef = useRef(next)
  nextRef.current = next
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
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
      className="fixed inset-0 z-[90] flex flex-col bg-app text-fg"
    >
      {/* 窗口顶部可以拖动；右上角的窗口按钮在这一层上面（App 里最后渲染） */}
      <div className="drag h-12 shrink-0" />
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
          <Progress step={step} />
          <div className="min-h-0 flex-1 overflow-y-auto pb-4">
            {step === 1 && <ViewStep />}
            {step === 2 && <EngineStep />}
            {step === 3 && <SourceStep />}
            {step === 4 && <ProjectStep />}
            {step === 5 && <LookStep />}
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
    </div>
  )
}

function Progress({ step }: { step: number }) {
  useI18n()
  return (
    <div className="my-5 flex items-center gap-1.5">
      {Array.from({ length: GUIDE_STEPS }, (_, i) => (
        <i
          key={i}
          className={cn(
            'h-[3px] rounded-full transition-all',
            i + 1 === step ? 'w-10 bg-accent' : 'w-7',
            i + 1 < step ? 'bg-accent-line' : i + 1 > step && 'bg-selected',
          )}
        />
      ))}
      <span className="ml-2 text-meta text-fg-muted">
        {tr('onboarding.guide.step', { n: step, total: GUIDE_STEPS })}
      </span>
    </div>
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

// ---------- 5 外观 ----------

const THEMES: Array<{ value: ThemePreference; icon: typeof Sun; label: () => string }> = [
  { value: 'light', icon: Sun, label: () => tr('onboarding.guide.light') },
  { value: 'dark', icon: Moon, label: () => tr('onboarding.guide.dark') },
  { value: 'system', icon: Monitor, label: () => tr('onboarding.guide.system') },
]

function LookStep() {
  useI18n()
  const { preference, setPreference } = useTheme()
  return (
    <>
      <StepTitle sub={tr('onboarding.guide.lookSub')}>{tr('onboarding.guide.lookTitle')}</StepTitle>
      <div role="radiogroup" aria-label={tr('onboarding.guide.lookTitle')} className="grid grid-cols-3 gap-3">
        {THEMES.map(({ value, icon: Icon, label }) => (
          <ChoiceCard
            key={value}
            selected={preference === value}
            onSelect={() => setPreference(value)}
            preview={
              <div className="flex h-full items-center justify-center text-fg-muted">
                <Icon size={30} strokeWidth={1.4} aria-hidden />
              </div>
            }
            previewHeight={84}
          >
            <div className="flex items-center gap-2 font-semibold">
              {label()}
              {value === 'system' && (
                <span className="rounded-full bg-selected px-2 text-label font-semibold text-fg-muted">
                  {tr('onboarding.guide.default')}
                </span>
              )}
              <Radio on={preference === value} />
            </div>
          </ChoiceCard>
        ))}
      </div>
      <div className="mb-2 mt-5 text-meta text-fg-muted">{tr('onboarding.guide.accent')}</div>
      <AccentPicker />
      <div className="mb-2 mt-5 text-meta text-fg-muted">{tr('onboarding.guide.summary')}</div>
      <Summary />
    </>
  )
}

function Summary() {
  useI18n()
  const view = useNewTaskView()
  const defaults = useEngineState(s => s.defaults)
  const liveConfig = useEngineState(s => s.config)
  const config = isDemo ? demo().engines.config : liveConfig
  const project = useEngineState(s => s.projects.find(p => p.id === s.currentProjectId))
  const engine = defaults?.engine ?? 'claude'
  const source = usePlatform(engine).source
  const { preference } = useTheme()
  const accent = useAccent()
  const mode = config?.[engine]?.defaults.permissionMode ?? defaults?.permissionMode
  const rows: Array<[string, ReactNode]> = [
    [tr('onboarding.guide.sumView'), tr(view === 'chat' ? 'newTaskView.chat' : 'newTaskView.terminal')],
    [tr('onboarding.guide.sumEngine'), ENGINES[engine].name],
    [tr('onboarding.guide.sumPermission'), mode ? PERMISSION_INFO[mode].label : '—'],
    [tr('onboarding.guide.sumSource'), sourceLabel(source)],
    [tr('onboarding.guide.sumProject'), project?.name ?? tr('onboarding.guide.noProject')],
    [
      tr('onboarding.guide.sumLook'),
      `${THEMES.find(t => t.value === preference)?.label() ?? ''} · ${accentLabel(accent)}`,
    ],
  ]
  return (
    <div className="grid grid-cols-2 gap-x-6 gap-y-2 rounded-[10px] bg-subtle px-4 py-3.5 text-meta">
      {rows.map(([k, v]) => (
        <div key={k} className="flex min-w-0 items-center gap-1">
          <span className="shrink-0 text-fg-muted">{k}：</span>
          <span className="truncate">{v}</span>
        </div>
      ))}
    </div>
  )
}
