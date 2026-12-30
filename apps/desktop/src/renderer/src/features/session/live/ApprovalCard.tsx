import { useI18n } from '@/i18n/I18nProvider'
import { QuestionPager } from './QuestionPager'
import { tr, translateMessage } from '../../../i18n/core'
// 审批卡片：引擎等你决定时固定显示在输入框上方（docs/engines.md §5.5）
import { useMemo, useState, type KeyboardEvent } from 'react'
import {
  ChevronDown,
  FilePen,
  ListChecks,
  Maximize2,
  MessageCircleQuestion,
  SquareTerminal,
  Wrench,
  type LucideIcon,
} from 'lucide-react'
import type { AlwaysScope, ApprovalDecision, ApprovalRequest, CommandWrapper, Question } from '@pixelsky/protocol'
import { Button, DiffStat, IconButton, Popover, cn } from '@/ui'
import { isTypingTarget } from '@/ui/menuDigit'
import { DiffView } from '@/ui/code/DiffView'
import { CommandText } from '@/ui/code/CommandText'
import { Markdown } from '@/ui/markdown/Markdown'
import { FullAccessConfirm } from '../FullAccessConfirm'
import { PERMISSION_INFO } from '@/features/engine'
import { hasWrapperExtra, shellDisplayName } from './commandWrapper'
import { alwaysKeyScope, approvalShortcut, isComposingKey } from './approvals/cardKeys'
import { PlanReview, usePlanDraft, type PlanActions } from './PlanReview'
import { noteCount, planEnterAction, refineMessage, splitPlan } from './planReviewModel'

const ICON: Record<ApprovalRequest['kind'], LucideIcon> = {
  command: SquareTerminal,
  file_change: FilePen,
  tool: Wrench,
  question: MessageCircleQuestion,
  plan: ListChecks,
}

const BODY = 'max-h-[34vh] overflow-auto'

/** 「始终允许」的范围（docs/engines.md §15.6） */
export const SCOPE_INFO: Record<AlwaysScope, { label: string; desc: string }> = {
  session: {
    get label() {
      return tr('session.live.ApprovalCard.thisSession')
    },
    get desc() {
      return tr('session.live.ApprovalCard.expiresWhenThisSession')
    },
  },
  project: {
    get label() {
      return tr('session.live.ApprovalCard.thisProject')
    },
    get desc() {
      return tr('session.live.ApprovalCard.saveToProjectsClaude')
    },
  },
  user: {
    get label() {
      return tr('session.live.ApprovalCard.allProjects')
    },
    get desc() {
      return tr('session.live.ApprovalCard.saveToClaudeSettings')
    },
  },
}

/** 范围的说明：像素星空自己记的规则（Claude Code 之外的引擎）不写 Claude 的设置文件 */
export function scopeDesc(scope: AlwaysScope, app: boolean): string {
  if (app && scope === 'project') return tr('approvals.rules.scopeProject')
  if (app && scope === 'user') return tr('approvals.rules.scopeUser')
  return SCOPE_INFO[scope].desc
}

/** 像素星空会记下的那条规则（只在它自己记时写出来；多项一起放行时各记各的，不写） */
export function AppRuleNote({ rule }: { rule?: string }) {
  if (!rule) return null
  return (
    <div data-always-rule className="mx-2 mb-1 rounded-md bg-subtle px-2 py-1.5">
      <div className="text-label text-fg-faint">{tr('approvals.rules.exact')}</div>
      <code className="mt-0.5 line-clamp-3 font-mono text-meta break-all text-fg-secondary">{rule}</code>
    </div>
  )
}

/** 「始终允许…」：只有一个范围时直接是按钮，多个时弹出范围菜单 */
function AlwaysAllowButton({
  scopes,
  app,
  rule,
  keyScope,
  shortcut,
  disabled,
  onPick,
}: {
  scopes: AlwaysScope[]
  /** 「本项目 / 所有项目」由像素星空自己记 */
  app: boolean
  rule?: string
  /** 快捷键（Ctrl+Shift+Enter）对应的范围，写进悬停提示；没有为 null */
  keyScope: AlwaysScope | null
  shortcut: string[]
  disabled: boolean
  onPick: (s: AlwaysScope) => void
}) {
  useI18n()
  const [open, setOpen] = useState(false)
  if (scopes.length === 1) {
    return (
      <Button
        variant="outline"
        disabled={disabled}
        title={
          keyScope === scopes[0]
            ? withKeys(`${SCOPE_INFO[keyScope].label}${tr('session.live.ApprovalCard.alwaysAllow')}`, shortcut)
            : undefined
        }
        onClick={() => onPick(scopes[0])}
      >
        {SCOPE_INFO[scopes[0]].label}
        {tr('session.live.ApprovalCard.alwaysAllow')}{' '}
      </Button>
    )
  }
  return (
    <span className="relative">
      <Button
        variant="outline"
        disabled={disabled}
        title={
          keyScope
            ? withKeys(`${SCOPE_INFO[keyScope].label}${tr('session.live.ApprovalCard.alwaysAllow')}`, shortcut)
            : undefined
        }
        onClick={() => setOpen(v => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {tr('session.live.ApprovalCard.alwaysAllow2')}{' '}
        <ChevronDown size={14} strokeWidth={1.5} className="text-fg-muted" />
      </Button>
      <Popover open={open} onClose={() => setOpen(false)} side="top" offset={8} className="w-72">
        <div className="px-2 pt-1.5 pb-1 text-label font-medium text-fg-faint">
          {tr('session.live.ApprovalCard.alwaysAllowScope')}
        </div>
        {app && <AppRuleNote rule={rule} />}
        {scopes.map(scope => (
          <button
            key={scope}
            type="button"
            onClick={() => {
              setOpen(false)
              onPick(scope)
            }}
            className="flex w-full flex-col items-start rounded-md px-2 py-1.5 text-left hover:bg-hover"
          >
            <span className="text-ui text-fg">{SCOPE_INFO[scope].label}</span>
            <span className="text-meta text-fg-muted">{scopeDesc(scope, app)}</span>
          </button>
        ))}
      </Popover>
    </span>
  )
}

/** 外层 shell 还带了别的参数：一定显示，不用点开 */
function WrapperWarn({ wrapper }: { wrapper: CommandWrapper }) {
  return (
    <div
      role="note"
      className="mb-1.5 flex flex-wrap items-center gap-1.5 rounded-lg bg-warn/12 px-2.5 py-1.5 text-list text-warn"
    >
      <span>{tr('approvals.wrapperExtra', { shell: shellDisplayName(wrapper.shell) })}</span>
      {wrapper.extra.map((a, i) => (
        <code key={i} className="rounded-sm bg-warn/15 px-1.5 font-mono text-meta break-all">
          {a}
        </code>
      ))}
    </div>
  )
}

/** 命令下面一行：外壳名 + 「完整命令」开关，点开是原始整行 */
function WrapperMeta({ wrapper }: { wrapper: CommandWrapper }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="mt-1.5">
      <div className="flex flex-wrap items-center gap-1.5 text-meta text-fg-muted">
        <span className="rounded-sm border border-line px-1.5 py-px text-label">{shellDisplayName(wrapper.shell)}</span>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(v => !v)}
          className="rounded-sm px-1 hover:text-fg"
        >
          {tr('approvals.fullCommand')} {open ? '▾' : '▸'}
        </button>
      </div>
      {open && (
        <div className="mt-1.5 rounded-lg border border-dashed border-line px-2.5 py-1.5 font-mono text-meta leading-[1.55] break-all whitespace-pre-wrap text-fg-secondary select-text">
          {wrapper.line}
        </div>
      )}
    </div>
  )
}

/** 命令、改文件、工具的内容区（单张卡和合并列表里展开的一行共用） */
export function ApprovalBody({
  request,
  className = BODY,
  compact = false,
}: {
  request: ApprovalRequest
  className?: string
  /** 合并列表里展开的一行：工具的说明（服务 · 工具）行上已经写了，不再重复 */
  compact?: boolean
}) {
  if (request.kind === 'command')
    return (
      <>
        {request.description && <p className="mb-1.5 text-list text-fg-muted">{request.description}</p>}
        {hasWrapperExtra(request.wrapper) && <WrapperWarn wrapper={request.wrapper} />}
        <pre
          data-approval-code
          className={cn(
            className,
            'rounded-lg border border-line bg-subtle px-3 py-2 font-mono text-[length:calc(12.5px*var(--font-scale,1))] leading-[1.6] whitespace-pre-wrap text-fg',
          )}
        >
          <CommandText command={request.command ?? ''} />
        </pre>
        {request.wrapper && <WrapperMeta wrapper={request.wrapper} />}
      </>
    )
  if (request.kind === 'file_change')
    return (
      <div className={cn(className, 'rounded-lg border border-line')}>
        {(request.changes ?? []).map(c => (
          <div key={c.path} className="border-b border-line-subtle last:border-b-0">
            <div className="flex items-center gap-2 px-3 py-1.5 text-list">
              <span className="min-w-0 flex-1 truncate font-mono text-[length:calc(12.5px*var(--font-scale,1))] text-code-path">
                {c.path}
              </span>
              <DiffStat added={c.added} removed={c.removed} className="text-meta" />
            </div>
            <DiffView diff={c.diff} path={c.path} className="pb-1.5" commentable={false} />
          </div>
        ))}
      </div>
    )
  if (request.kind === 'tool')
    return (
      <>
        {request.description && !compact && (
          <p className="mb-1.5 truncate text-list text-fg-muted">{request.description}</p>
        )}
        <pre
          data-approval-code
          className={cn(
            className,
            'rounded-lg border border-line bg-subtle px-3 py-2 font-mono text-meta leading-[1.6] whitespace-pre-wrap text-fg-secondary',
          )}
        >
          {JSON.stringify(request.input, null, 2)}
        </pre>
      </>
    )
  return null
}

/** 按钮的悬停提示带上快捷键：「允许一次 · Ctrl+Enter」（docs/ui/approval-keys-mockup.html 方案 B） */
const withKeys = (label: string, keys: string[]): string => `${label} · ${keys.join('+')}`

export function ApprovalCard({
  request,
  onAnswer,
  onEscape,
  planActions,
}: {
  request: ApprovalRequest
  planActions?: PlanActions
  /** Esc：把焦点还给输入框（不拒绝） */
  onEscape?: () => void
  /** 返回 Promise 时等它结果：失败了卡片恢复可点并显示原因，不会卡住 */
  onAnswer: (d: ApprovalDecision) => void | Promise<unknown>
}) {
  useI18n()
  const Icon = ICON[request.kind]
  const [sent, setSent] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [formText, setFormText] = useState('{}')
  // 「本会话后续不再询问」会切成完全放行：先在卡片底部就地确认，AI 继续等
  const [confirmingAll, setConfirmingAll] = useState(false)
  let formContent: Record<string, unknown> | null = null
  try {
    const value: unknown = JSON.parse(formText)
    if (value && typeof value === 'object' && !Array.isArray(value)) formContent = value as Record<string, unknown>
  } catch {
    /* 等待用户填好 */
  }

  // 计划卡：分段、意见草稿、全屏审阅（docs/ui/plan-review.md）
  const [planOpen, setPlanOpen] = useState(false)
  const [planDraft, setPlanDraft, clearPlanDraft] = usePlanDraft(request.requestId)
  const planSections = useMemo(() => splitPlan(request.plan ?? ''), [request.plan])
  const planNotes = noteCount(planDraft)
  const planShrinks = request.kind === 'plan' && !!request.plan

  const answer = (d: ApprovalDecision, then?: () => Promise<unknown>): void => {
    if (sent) return
    setSent(true)
    setFailure(null)
    void Promise.resolve()
      .then(() => onAnswer(d))
      .then(() => {
        if (request.kind === 'plan') clearPlanDraft()
        return then?.()
      })
      .catch((e: unknown) => {
        setSent(false)
        setFailure(e instanceof Error ? e.message : String(e))
      })
  }
  const refinePlan = (): void => {
    const message = refineMessage(planSections, planDraft)
    const feedback = planActions?.feedback
    if (!message) answer({ type: 'deny' })
    else answer({ type: 'deny', message }, feedback && (() => feedback(message)))
  }
  const compact = planActions?.compact
  const compactPlan = compact
    ? () => answer({ type: 'deny', message: tr('plan.compactDeny') }, () => compact(request.plan ?? ''))
    : undefined

  const questions: Question[] = request.questions ?? []
  const skipQuestion = (): void =>
    answer({
      type: 'deny',
      get message() {
        return tr('session.live.ApprovalCard.userSkippedThisQuestion')
      },
    })
  const canAllow = request.canAllow !== false && (request.formSchema === undefined || !!formContent)
  const alwaysScope = alwaysKeyScope(request.alwaysScopes)
  const mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'

  const ctrlName = mod === '⌘' ? 'Meta' : 'Control'
  const shortcutsAttr =
    request.kind === 'question'
      ? `${ctrlName}+Enter`
      : [
          `${ctrlName}+Enter`,
          `${ctrlName}+Backspace`,
          ...(alwaysScope && request.kind !== 'plan' ? [`${ctrlName}+Shift+Enter`] : []),
          'Escape',
        ].join(' ')

  // 计划卡的按钮：卡片底部和全屏审阅共用。写了意见时主按钮换成「带意见继续完善」（docs/ui/plan-review.md §2.1）
  const startButton = (variant: 'primary' | 'outline') => (
    <Button
      variant={variant}
      disabled={sent}
      title={planNotes > 0 ? tr('approvals.keys.startPlan') : withKeys(tr('approvals.keys.startPlan'), [mod, 'Enter'])}
      onClick={() => answer({ type: 'allow' })}
    >
      {planActions?.returnLevel
        ? tr('planMode.start', { p0: PERMISSION_INFO[planActions.returnLevel].label })
        : tr('session.live.ApprovalCard.startExecution')}
    </Button>
  )
  const compactButton = (variant: 'outline' | 'ghost') =>
    compactPlan && (
      <Button variant={variant} disabled={sent} title={tr('plan.compactRunHint')} onClick={compactPlan}>
        {tr('plan.compactRun')}
      </Button>
    )
  const refineButton = (variant: 'primary' | 'ghost') => (
    <Button
      variant={variant}
      disabled={sent}
      title={withKeys(tr('approvals.keys.refinePlan'), [mod, planNotes > 0 ? 'Enter' : '⌫'])}
      onClick={refinePlan}
    >
      {planNotes > 0 ? tr('plan.refineWithNotes', { n: planNotes }) : tr('session.live.ApprovalCard.refinePlan')}
    </Button>
  )
  const planButtons =
    planNotes > 0 ? (
      <>
        {refineButton('primary')}
        {startButton('outline')}
        {compactButton('ghost')}
      </>
    ) : (
      <>
        {startButton('primary')}
        {compactButton('outline')}
        {refineButton('ghost')}
      </>
    )

  // 键盘：提问卡见 QuestionPager；其余卡 Ctrl/⌘+Enter 允许一次、Ctrl/⌘+⌫ 拒绝、Esc 回输入框（和列表卡一致）
  const onKeyDown = (e: KeyboardEvent<HTMLElement>): void => {
    if (sent || confirmingAll || e.defaultPrevented || isComposingKey(e.nativeEvent)) return
    const target = e.target as HTMLElement
    const typing = isTypingTarget(target)
    const native = e.nativeEvent
    // 按住 Enter 不放：浏览器每次连发都会点一下焦点所在的按钮（提交回答、切换选项、允许），这里拦下
    if (native.repeat && e.key === 'Enter' && !typing) {
      e.preventDefault()
      return
    }
    // 计划卡：Ctrl/⌘+Shift+F 放大 / 还原审阅
    if (
      request.kind === 'plan' &&
      request.plan &&
      (e.ctrlKey || e.metaKey) &&
      e.shiftKey &&
      e.key.toLowerCase() === 'f'
    ) {
      e.preventDefault()
      setPlanOpen(v => !v)
      return
    }
    // 计划卡：Ctrl/⌘+Enter 跟着主按钮走（写了意见就是带意见继续完善，不会把意见丢掉去开始执行）
    if (
      request.kind === 'plan' &&
      e.key === 'Enter' &&
      (e.ctrlKey || e.metaKey) &&
      !e.shiftKey &&
      !e.altKey &&
      !native.repeat
    ) {
      e.preventDefault()
      const action = planEnterAction({ notes: planNotes, inPlanInput: !!target.closest('[data-plan-input]') })
      if (action === 'refine') refinePlan()
      else if (action === 'start') answer({ type: 'allow' })
      return
    }
    // 提问卡的键盘在 QuestionPager 里（docs/ui/question-pager.md §4）
    if (request.kind === 'question') return
    // 「始终允许」的范围菜单开着时，Esc 留给菜单
    if (e.currentTarget.querySelector('[aria-haspopup="menu"][aria-expanded="true"]')) return
    const result = approvalShortcut(native, {
      typing,
      canAllow,
      // 计划卡没有「始终允许」
      scopes: request.kind === 'plan' ? [] : request.alwaysScopes,
    })
    if (!result) return
    e.preventDefault()
    if (result.type === 'focusComposer') onEscape?.()
    else if (result.type === 'allow')
      answer(request.formSchema !== undefined ? { type: 'form', content: formContent! } : { type: 'allow' })
    else if (result.type === 'always') answer({ type: 'allow_always', scope: result.scope })
    else if (request.kind === 'plan') refinePlan()
    else answer({ type: 'deny' })
  }

  return (
    <section
      // 计划卡在审批区里放不下时整张卡收缩（计划正文先让出高度），底部按钮一直看得见
      className={cn(
        'pop-in rounded-xl border border-line-strong bg-surface shadow-menu outline-none',
        planShrinks ? 'flex min-h-0 flex-col' : 'shrink-0',
      )}
      aria-live="polite"
      aria-keyshortcuts={shortcutsAttr}
      onKeyDown={onKeyDown}
      data-approval-card
      data-approval-request={request.requestId}
    >
      <header className="flex items-center gap-2 px-4 pt-3.5 pb-2 text-ui font-medium text-fg">
        <Icon size={16} strokeWidth={1.5} className="shrink-0 text-fg-secondary" />
        <span className="min-w-0 flex-1 truncate">{translateMessage(request.title)}</span>
        <span className="shrink-0 text-meta font-normal text-fg-faint">
          {request.kind === 'plan' && planNotes > 0
            ? tr('plan.notes', { n: planNotes })
            : tr('session.live.ApprovalCard.waitingForYourDecision')}
        </span>
        {request.kind === 'plan' && request.plan && (
          <IconButton
            icon={Maximize2}
            label={`${tr('plan.expand')} · ${mod}+Shift+F`}
            size={24}
            iconSize={14}
            className="-my-1 shrink-0"
            onClick={() => setPlanOpen(true)}
          />
        )}
      </header>

      {request.kind !== 'question' && (
        <div className={cn('px-4 pb-3', planShrinks && 'flex min-h-0 flex-col')}>
          {request.formSchema !== undefined && (
            <label className="mb-3 flex flex-col gap-2 text-meta text-fg-muted">
              {tr('codex.mcpInput')}
              <textarea
                className="min-h-24 rounded-md border border-line bg-subtle p-2 font-mono text-meta text-fg"
                value={formText}
                onChange={event => setFormText(event.target.value)}
              />
            </label>
          )}
          <ApprovalBody request={request} />

          {request.kind === 'plan' &&
            (request.plan ? (
              <PlanReview
                editing={{ sections: planSections, draft: planDraft, setDraft: setPlanDraft }}
                keys={`${mod}+Enter`}
                open={planOpen}
                onClose={() => setPlanOpen(false)}
                actions={planButtons}
                title={planSections.find(s => s.title)?.title ?? translateMessage(request.title)}
              />
            ) : (
              <div data-approval-plan className={cn(BODY, 'rounded-lg bg-wall-tint px-4 py-3')}>
                <Markdown text={tr('session.live.ApprovalCard.noPlanContent')} />
              </div>
            ))}
        </div>
      )}

      {request.kind === 'question' ? (
        <QuestionPager
          key={JSON.stringify(questions)}
          questions={questions}
          sending={sent}
          mod={mod}
          onSubmit={answers => answer({ type: 'answer', answers })}
          onSkipAll={skipQuestion}
          notice={
            failure && (
              <p role="alert" className="px-4 pb-2 text-meta text-danger">
                {tr('session.live.ApprovalCard.sendFailed', { p0: translateMessage(failure) })}
              </p>
            )
          }
        />
      ) : (
        <>
          {failure && (
            <p role="alert" className="px-4 pb-2 text-meta text-danger">
              {tr('session.live.ApprovalCard.sendFailed', { p0: translateMessage(failure) })}
            </p>
          )}
          {confirmingAll ? (
            <FullAccessConfirm
              title={tr('fullAccess.confirm.title')}
              items={[tr('fullAccess.confirm.allowThis'), tr('fullAccess.confirm.scopeCard')]}
              cancelLabel={tr('fullAccess.confirm.back')}
              confirmLabel={tr('fullAccess.confirm.allowThisOk')}
              disabled={sent}
              onCancel={() => setConfirmingAll(false)}
              onConfirm={() => answer({ type: 'allow_all' })}
              className="rounded-b-xl border-t border-line-subtle bg-hover px-4 pt-2.5 pb-2.5"
            />
          ) : (
            <footer className="flex flex-wrap items-center gap-2 rounded-b-xl border-t border-line-subtle bg-wall-tint px-4 py-2.5">
              {request.kind === 'plan' ? (
                planButtons
              ) : (
                <>
                  <Button
                    variant="primary"
                    disabled={sent || request.canAllow === false || (request.formSchema !== undefined && !formContent)}
                    title={withKeys(tr('approvals.keys.allowOnce'), [mod, 'Enter'])}
                    onClick={() =>
                      answer(
                        request.formSchema !== undefined ? { type: 'form', content: formContent! } : { type: 'allow' },
                      )
                    }
                  >
                    {tr('session.live.ApprovalCard.allowOnce')}{' '}
                  </Button>
                  {request.alwaysScopes.length > 0 && (
                    <AlwaysAllowButton
                      scopes={request.alwaysScopes}
                      app={request.alwaysStore === 'app'}
                      rule={request.alwaysRule}
                      keyScope={alwaysScope}
                      shortcut={[mod, 'Shift', 'Enter']}
                      disabled={sent}
                      onPick={scope => answer({ type: 'allow_always', scope })}
                    />
                  )}
                  <Button
                    variant="ghost"
                    disabled={sent}
                    title={withKeys(tr('approvals.keys.deny'), [mod, '⌫'])}
                    onClick={() => answer({ type: 'deny' })}
                  >
                    {tr('session.live.ApprovalCard.deny')}{' '}
                  </Button>
                  {request.canAllowAll && (
                    <Button
                      variant="outline"
                      className="ml-auto"
                      disabled={sent}
                      title={tr('session.live.ApprovalCard.allowAllHint')}
                      onClick={() => setConfirmingAll(true)}
                    >
                      {tr('session.live.ApprovalCard.allowAll')}
                    </Button>
                  )}
                </>
              )}
            </footer>
          )}
        </>
      )}
    </section>
  )
}
