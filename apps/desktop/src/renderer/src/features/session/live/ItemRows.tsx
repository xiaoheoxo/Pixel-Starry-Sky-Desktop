import { isSecretFile } from '../../../../../shared/privacy'
import { useI18n } from '@/i18n/I18nProvider'
import { useApprovalWait, locateApproval, useSelectedApprovalItem } from './approvals/focus'
import { tr, translateMessage, type TranslationKey } from '../../../i18n/core'
// 对话流里各种条目的显示（docs/engines.md §5.3、§11）
import { memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Ban,
  Bot,
  Brain,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  FilePen,
  FilePlus,
  FileText,
  Atom,
  Braces,
  CodeXml,
  Globe,
  ImageIcon,
  Info,
  Keyboard,
  ListTodo,
  Plug,
  Search,
  SquareArrowOutUpRight,
  SquareTerminal,
  TriangleAlert,
  Wrench,
  type LucideIcon,
  Shield,
  ShieldCheck,
  ShieldX,
} from 'lucide-react'
import type { AutoAllowed, FileChange, Item, ItemReview, ItemStatus, ToolKind } from '@pixelsky/protocol'
import { withoutShownImagePlaceholders } from '@pixelsky/protocol'
import { CopyButton, DiffStat, IconButton, cn, runMotion, useToast } from '@/ui'
import { DiffView } from '@/ui/code/DiffView'
import { CommandText } from '@/ui/code/CommandText'
import { hasWrapperExtra } from './commandWrapper'
import { connectorCall } from './connectorActivity'
import { AnsiText } from '@/ui/code/AnsiText'
import { useOpenTrace } from './trace'
import { StepMark } from './ProgressCard'
import { useProgressOpen } from './progressOpen'
import { StatusDot } from './StatusDot'
import { rowLook, useLiveOwned } from './liveOwner'
import { UserText } from './UserText'
import { AutofixLabel } from './AutofixLabel'
import { ChannelTurn } from './ChannelTurn'
import { GUIDANCE_FOLD_LINES, shouldFoldGuidance, shouldFoldUser, userBlocks } from './userBlocks'
import { CodeBlock } from '@/ui/code/CodeBlock'
import { freshRequest, useExpandRequest } from '@/features/search/expand'
import { openFile } from '@/features/files/store'
import { useAppMode } from '@/features/coding/mode'
import { revealAiCommand } from '@/features/coding/bottom'
import { pathClickHandlers } from '@/ui/pathClick'
import { pathHint, revealPath } from '@/features/files/reveal'
import { taskNoticeText } from './subagentBoxModel'
import { foldNotice } from './noticeFold'
import { getActiveWorkspace } from '@/features/editor/target'
import { ImageAttachments, ImageThumbs } from '@/features/session/attachments/ImageAttachments'
import { FileAttachments } from '@/features/session/attachments/FileAttachments'
import { Markdown } from '@/ui/markdown/Markdown'
import { MarkdownImage } from '@/ui/markdown/MarkdownImage'
import { useMessageActionsPosition } from '@/features/settings/messageActions'
import { formatDuration } from './agentTrace'
import { ImageSessionContext } from '../attachments/imageSource'
import { fullDateTime, shortDateTime, useMessageTime } from '@/features/settings/messageTime'
import { STEP_CLOCK_MS, baseName, clockText, noteReviewRetry, reviewRetryDone, reviewRetryMessage } from './currentStep'
import { useSince } from './stepClock'
import { useMinimal } from '@/features/appearance/ThemeProvider'
import { NativeNoticeAction } from '@/features/resume/NativeNoticeAction'
import {
  AccountNoticeActions,
  BlockedNoticeActions,
  accountNoticeText,
  blockedNoticeText,
} from '@/features/model-channels/AccountNoticeActions'
import { ModelSwapSettingsLink, modelSwapNoticeText } from './modelSwapNotice'
import {
  PlatformFallbackNoticeActions,
  fallbackNoticeText,
} from '@/features/model-channels/PlatformFallbackNoticeActions'
import { clipOutput, OUTPUT_ALL_MAX } from './outputClip'
import { useItemBody } from './itemBody'
import { CLAMP_DRAWN_LINES, clampLines, overClamp, streamChunks, useProcessStyle, useRowMode } from '../viewMode'
import { summarizeCommand } from './commandSummary'
import { PlanStepsCard } from './InlinePlan'

type ItemOf<K extends Item['kind']> = Extract<Item, { kind: K }>

/**
 * actions：消息操作（悬停显示）。按设置放在气泡左侧（底部对齐，不额外占行高）
 * 或气泡下方（右对齐的一行，不占正文宽度；GitHub #28）
 */
export function UserBubble({ item, actions }: { item: ItemOf<'user'>; actions?: ReactNode }) {
  useI18n()
  const position = useMessageActionsPosition()
  const minimal = useMinimal()
  // 发送时间（设置 › 对话 › 消息时间，默认关）：和操作按钮一样悬停才显示
  const time =
    useMessageTime() && item.createdAt ? (
      <span
        data-message-time
        title={fullDateTime(item.createdAt)}
        className="px-1 text-meta whitespace-nowrap text-fg-muted tabular-nums opacity-0 transition-opacity duration-(--dur-fast) group-hover/message:opacity-100 group-focus-within/message:opacity-100"
      >
        {shortDateTime(item.createdAt)}
      </span>
    ) : null
  if (item.mode === 'guidance' && !item.origin)
    return (
      <div className="min-w-0 border-l border-accent-line pl-3 text-list break-words whitespace-pre-wrap text-fg-muted">
        <UserBody
          id={item.id}
          text={item.text}
          guidance
          lead={<span className="mr-2 text-accent-fg">{tr('session.live.ItemRows.steered')}</span>}
        />
        {!!item.attachments?.length && (
          <div className="mt-2">
            <ImageAttachments images={item.attachments} itemId={item.id} />
          </div>
        )}
        {!!item.files?.length && (
          <div className="mt-2 whitespace-normal">
            <FileAttachments files={item.files} />
          </div>
        )}
      </div>
    )
  const bubble = (
    <div
      className={cn(
        'conversation-user-bubble min-w-0 rounded-2xl rounded-br-md px-4 py-2.5 text-prose break-words whitespace-pre-wrap text-fg',
        item.origin ? 'channel-turn' : 'bg-subtle',
      )}
    >
      {!!item.attachments?.length && (
        <div className="mb-2">
          <ImageAttachments images={item.attachments} itemId={item.id} />
        </div>
      )}
      {!!item.files?.length && (
        <div className="mb-2 whitespace-normal">
          <FileAttachments files={item.files} />
        </div>
      )}
      {/* 在终端（TUI）模式里发的，切回时补进来的（docs/ui/tui-toggle.md §3.3） */}
      {item.source === 'tui' && (
        <span data-tui-source className="mb-1 flex items-center gap-1 text-label text-fg-faint">
          <Keyboard size={12} strokeWidth={1.75} aria-hidden />
          {tr('session.tui.source')}
        </span>
      )}
      {/* PR 检查没过时自动发的（docs/ui/feature-gaps-batch2.md §4） */}
      <AutofixLabel itemId={item.id} />
      {item.origin ? (
        <ChannelTurn origin={item.origin} text={item.text} id={item.id}>
          {(text, renderText) => <UserBody id={item.id} text={text} renderText={renderText} />}
        </ChannelTurn>
      ) : (
        <UserBody id={item.id} text={item.text} />
      )}
    </div>
  )
  // 极简模式：消息是整行的块，操作按钮浮在块的右上角，不占宽度也不占行高（docs/ui/minimal-mode.md）
  if (minimal)
    return (
      <div className="relative flex" data-message-actions="overlay">
        {bubble}
        {(actions || time) && (
          <div data-overlay-actions className="absolute -top-3 right-2 flex items-center">
            {time}
            {actions}
          </div>
        )}
      </div>
    )
  // 下方：行高一直留着（对话块有绘制裁剪，按钮不能伸进消息之间的空隙），悬停时只是显示出来，不会把下面的内容顶下去
  if (actions && position === 'below')
    return (
      <div className="flex flex-col items-end" data-message-actions="below">
        {bubble}
        <div className="mt-1 flex min-h-6 items-center justify-end">
          {time}
          {actions}
        </div>
      </div>
    )
  // 时间在气泡下面留一行（对话块有绘制裁剪，不能浮进消息之间的空隙）；没开就没有这一行
  return (
    <div className="flex flex-col items-end">
      {/* 气泡的百分比上限以整行计算，不能再按短消息自身的宽度缩一次。 */}
      <div className="flex w-full items-end justify-end gap-1">
        {actions}
        {bubble}
      </div>
      {time && <div className="flex h-5 items-center">{time}</div>}
    </div>
  )
}

/**
 * 用户消息正文（docs/ui/conversation-ux-2.md §2.4）：代码块按代码显示；长消息只显示前面一段，底部渐隐。
 * 折叠时全文仍在页面上（只是被裁掉）：对话内搜索照常能搜到，跳到被裁掉的命中时点 data-folded 里的展开按钮；
 * 全局搜索跳到这条消息时也展开。阈值按字数、行数估，宽窗口里其实没裁掉的（比如英文）不渐隐、不给按钮。
 * guidance：引导（插话）消息，收得更紧（userBlocks.ts 的阈值，只露 3 行）；它没有气泡底色，
 * 底部渐隐用遮罩而不是叠一层底色。lead 是排在正文最前面的行内标记（「已引导」）。
 */
function UserBody({
  id,
  text,
  guidance,
  lead,
  renderText,
}: {
  id: string
  text: string
  guidance?: boolean
  lead?: ReactNode
  renderText?: (text: string) => ReactNode
}) {
  useI18n()
  const blocks = useMemo(() => userBlocks(text), [text])
  const foldable = guidance ? shouldFoldGuidance(text) : shouldFoldUser(text)
  const lines = text.split('\n').length
  const [expanded, setExpanded] = useState(false)
  const request = useExpandRequest(id)
  useEffect(() => {
    if (freshRequest(request)) setExpanded(true)
  }, [request])
  const box = useRef<HTMLDivElement>(null)
  const [clips, setClips] = useState(true)
  const capped = foldable && !expanded
  useLayoutEffect(() => {
    const el = box.current
    if (!capped || !el) return
    // 内容没超过上限时框跟着内容变高变矮，宽度一变就会触发；超过后框高不变，但那时本来就是裁掉的
    const check = () => setClips(el.scrollHeight > el.clientHeight + 1)
    check()
    const observer = new ResizeObserver(check)
    observer.observe(el)
    return () => observer.disconnect()
  }, [capped, text])
  const folded = capped && clips
  return (
    <div data-folded={folded || undefined}>
      <div
        ref={box}
        className={cn(
          'relative',
          capped && (guidance ? 'max-h-[3lh] overflow-hidden' : 'max-h-[12lh] overflow-hidden'),
          folded && guidance && '[mask-image:linear-gradient(to_bottom,#000_calc(100%_-_1.2lh),transparent)]',
        )}
      >
        {lead}
        {blocks.map((b, i) =>
          b.kind === 'code' ? (
            <CodeBlock key={i} code={b.code} lang={b.lang} className="my-2 whitespace-normal" />
          ) : (
            <UserText key={i} text={b.text} leading={i === 0} renderText={renderText} />
          ),
        )}
        {folded && !guidance && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-linear-to-t from-subtle to-transparent" />
        )}
      </div>
      {(expanded || folded) && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(v => !v)}
          className="press mt-1 inline-flex items-center gap-1 rounded-md text-meta whitespace-normal text-fg-muted hover:text-fg"
        >
          {expanded ? <ChevronUp size={13} strokeWidth={1.75} /> : <ChevronDown size={13} strokeWidth={1.75} />}
          {expanded
            ? tr('session.live.UserBody.collapse')
            : guidance && lines > GUIDANCE_FOLD_LINES
              ? tr('session.live.UserBody.expandLines', { n: lines })
              : tr('session.live.UserBody.expand')}
        </button>
      )}
    </div>
  )
}

/**
 * 可折叠条目的展开状态：点击切换；对话内搜索的「展开」和搜索跳转也会让它展开（features/search/expand.ts）。
 * fold 放在条目根元素的 data-fold 上：对话内搜索据此知道哪些条目折叠着（docs/ui/conversation-ux.md §2.6）
 */
function useFold(
  id: string,
  foldable: boolean,
  auto = false,
): { open: boolean; manual: boolean; toggle: () => void; expand: () => void; fold?: 'open' | 'closed' } {
  // 查看模式（docs/ui/view-mode.md §4）：auto 是模式要不要默认打开；点过的只在这次模式里算，切一次模式就回到模式默认
  const { gen } = useRowMode()
  const [t, setT] = useState<{ gen: number; open: boolean } | null>(null)
  const genNow = useRef(gen)
  genNow.current = gen
  const request = useExpandRequest(id)
  useEffect(() => {
    if (freshRequest(request)) setT({ gen: genNow.current, open: true })
  }, [request])
  const mine = t !== null && t.gen === gen
  const open = mine ? t.open : auto
  return {
    open,
    // 用户自己打开的：只有这种才去取截过的完整输出、才去掉详细模式的限高
    manual: mine && t.open,
    toggle: () => setT({ gen, open: !open }),
    expand: () => setT({ gen, open: true }),
    fold: foldable ? (open ? 'open' : 'closed') : undefined,
  }
}

/**
 * 详细模式自动打开的输出限高 12 行（§5）：外面包一层；点「展开」去掉限高。
 * cut：里面只画了前 CLAMP_DRAWN_LINES 行（§13 A，跑完的才这样），对话内搜索据此把没画的部分算进「折叠中还有 N 处」
 */
function Clamp({
  on,
  cut,
  running,
  onExpand,
  children,
}: {
  on: boolean
  cut: boolean
  running: boolean
  onExpand: () => void
  children: ReactNode
}) {
  if (!on) return <>{children}</>
  return (
    <>
      {/* 运行中贴底显示最新的几行，跑完回到开头 */}
      <div
        data-clamped={cut ? '' : undefined}
        className={cn('max-h-[12lh] overflow-hidden', running && 'flex flex-col justify-end')}
      >
        {children}
      </div>
      <button
        type="button"
        onClick={onExpand}
        className="mt-1 block w-full rounded-md py-1 text-center font-sans text-meta text-accent-fg hover:bg-hover"
      >
        {tr('viewMode.showMore')}
      </button>
    </>
  )
}

function Chevron({ open }: { open: boolean }) {
  useI18n()
  return (
    <ChevronRight
      size={15}
      strokeWidth={1.5}
      className={cn('shrink-0 text-fg-muted transition-transform duration-(--dur-fast)', open && 'rotate-90')}
    />
  )
}

/**
 * 这次打开应用里看到的思考：开始时间、用时（只在内存里，重开会话后没有用时就显示「思考过程」）。
 * 引擎给了 durationMs 的用引擎的（Codex 的思考条目想完才发，这里只能看到 0 秒）
 */
const thinkingStart = new Map<string, number>()
const thinkingTook = new Map<string, number>()
/** 两张表只增不删（docs/perf-audit-2026-10-18.md D7）：超过上限丢最早的，最早的那些早已不在屏幕上 */
const THINKING_KEEP = 2000
function capThinking(map: Map<string, number>): void {
  while (map.size > THINKING_KEEP) map.delete(map.keys().next().value!)
}

/**
 * 思考过程：默认折叠；进行中显示「思考中 · 用时」，结束后「思考了 N 秒」（参照 Claude 桌面版）。
 * 思考内容被隐藏（显示思考摘要关着）时结束后仍留一行「思考了 N 秒」，不会出现又消失
 */
export function ReasoningBlock({ item }: { item: ItemOf<'reasoning'> }) {
  useI18n()
  const processStyle = useProcessStyle()
  const running = item.status === 'running'
  const look = rowLook(running, useLiveOwned())
  const hasText = !!item.text.trim()
  const { open, toggle, fold } = useFold(item.id, hasText, useRowMode().mode === 'detailed')
  const [, tick] = useState(0)
  useEffect(() => {
    if (!look.clock) return
    const timer = setInterval(() => tick(n => n + 1), 1000)
    return () => clearInterval(timer)
  }, [look.clock])
  if (running && !thinkingStart.has(item.id)) {
    thinkingStart.set(item.id, Date.now())
    capThinking(thinkingStart)
  }
  const started = thinkingStart.get(item.id)
  if (!running && started !== undefined && !thinkingTook.has(item.id)) {
    thinkingTook.set(item.id, Date.now() - started)
    capThinking(thinkingTook)
  }
  const took = (running ? undefined : item.durationMs) ?? thinkingTook.get(item.id) ?? null
  if (!running && !hasText && took === null) return null
  const elapsed = running && started !== undefined ? Date.now() - started : 0
  const label = running
    ? look.clock && elapsed >= 1000
      ? tr('session.live.thinkingFor', { time: formatDuration(elapsed) })
      : tr('session.live.ItemRows.thinking')
    : took !== null
      ? tr('session.live.thoughtFor', { time: formatDuration(took) })
      : tr('session.live.ItemRows.thinking2')
  if (!running && processStyle !== 'default') return null
  if (!running && !hasText) {
    return (
      <div data-step-row className="flex h-[30px] items-center gap-2 px-2 text-list text-fg-muted">
        <StatusDot status="none" />
        <Brain size={15} strokeWidth={1.5} className="shrink-0" />
        <span>{label}</span>
      </div>
    )
  }
  return (
    <div data-fold={fold}>
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        data-step-row
        className="flex h-[30px] items-center gap-2 rounded-md px-2 text-list text-fg-muted hover:bg-hover hover:text-fg-secondary"
      >
        {/* 思考完不打勾（每轮好几段，满屏绿勾太吵），只留位置让图标和工具行对齐 */}
        <StatusDot status={running ? 'running' : 'none'} still={!look.pulse} />
        <Brain size={15} strokeWidth={1.5} className={cn('shrink-0', running && 'text-active')} />
        <span className="tabular-nums">{label}</span>
        {!running && <Chevron open={open} />}
      </button>
      {open && item.text && (
        <div className="mt-1 ml-[15px] border-l border-line pl-3.5 text-meta leading-relaxed whitespace-pre-wrap text-fg-muted">
          {/* 输出中按行分块（§13 C）：写满的块不再变，每来一段只重排最后一块；想完了还是一整段 */}
          {/* 块尾是空行时多补一个换行：块末尾的换行不占一行，不补那行空行就没了，想完变回整段时会跳一下 */}
          {running
            ? streamChunks(item.text).map((chunk, i, all) => (
                <div key={i}>{i < all.length - 1 && chunk.endsWith('\n') ? `${chunk}\n` : chunk}</div>
              ))
            : item.text}
        </div>
      )}
    </div>
  )
}

/**
 * 自动审核的标记（docs/ui/codex-auto-review.md）：放行低风险只留淡色盾牌，要留意的才带字。
 * 只用彩色字，不加底色块（docs/ui/chat-transcript-polish.md B）
 */
function ReviewMark({ review }: { review: ItemReview }) {
  const riskText = review.risk ? tr(`codex.review.risk.${review.risk}`) : ''
  const chip = 'inline-flex shrink-0 items-center gap-1 text-meta'
  switch (review.status) {
    case 'approved':
      if (review.risk && review.risk !== 'low')
        return (
          <span data-review="approved" title={tr('codex.review.approved')} className={cn(chip, 'text-warn')}>
            <Shield size={12} strokeWidth={1.75} />
            {riskText}
          </span>
        )
      return (
        <span
          data-review="approved"
          title={[tr('codex.review.approved'), riskText].filter(Boolean).join(' · ')}
          className="shrink-0 text-fg-faint"
        >
          <ShieldCheck size={13} strokeWidth={1.5} />
        </span>
      )
    case 'denied':
      // 无感（Claude 的自动模式）：不出红色标签，一句淡字
      if (review.quiet)
        return (
          <span data-review="denied" className="shrink-0 text-fg-faint">
            {tr('codex.review.quietDenied')}
          </span>
        )
      return (
        <span data-review="denied" className={cn(chip, 'text-danger')}>
          <ShieldX size={12} strokeWidth={1.75} />
          {[tr('codex.review.denied'), riskText].filter(Boolean).join(' · ')}
        </span>
      )
    case 'timedOut':
      return (
        <span data-review="timedOut" title={tr('codex.review.timedOutHint')} className={cn(chip, 'text-warn')}>
          <TriangleAlert size={12} strokeWidth={1.75} />
          {tr('codex.review.timedOut')}
        </span>
      )
    default:
      return null
  }
}

/** 被拦下的原因和「仍要执行」：模型会接着换办法，所以不打断，写在命令下面 */
function ReviewNote({ item, review }: { item: ItemOf<'command' | 'file_change' | 'tool'>; review: ItemReview }) {
  useI18n()
  const toast = useToast()
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const sessionId = useContext(ImageSessionContext) ?? undefined
  // 发送失败记在模块里（noteReviewRetry），finally 的 setBusy 触发重新渲染读到它
  const done = reviewRetryDone(sent, review.overridden, sessionId, item.id)
  const retry = async (): Promise<void> => {
    const engine = window.pixelsky?.engine
    if (!sessionId || !engine) return
    setBusy(true)
    try {
      // 宿主记不下同意也继续（旧版远端没有这个通道）：下面这条消息本身就写明了用户同意
      // 无感的没有「带着同意再审」的接口：切到每次询问，重做时由用户自己点
      if (review.quiet) await engine.updateSession(sessionId, { permissionMode: 'ask' })
      else await engine.approveReview(sessionId, item.id).catch(() => {})
      await engine.send(sessionId, reviewRetryMessage(item))
      noteReviewRetry(sessionId, item.id, true)
      setSent(true)
    } catch (e) {
      noteReviewRetry(sessionId, item.id, false)
      toast(translateMessage((e as Error).message))
    } finally {
      setBusy(false)
    }
  }
  if (review.quiet)
    return (
      <details data-review-note="quiet" className="my-0.5 ml-9 text-meta text-fg-muted">
        <summary className="cursor-pointer text-fg-faint hover:text-fg-secondary">{tr('codex.review.why')}</summary>
        {review.rationale && <p className="mt-1 break-words whitespace-pre-wrap">{review.rationale}</p>}
        <div className="mt-1 flex flex-wrap items-center gap-2">
          {done ? (
            <span>{tr('codex.review.overridden')}</span>
          ) : (
            <>
              <button
                type="button"
                data-review-override
                disabled={busy}
                onClick={() => void retry()}
                className="press text-accent-fg hover:underline disabled:opacity-50"
              >
                {tr('codex.review.decide')}
              </button>
              <span className="text-fg-faint">{tr('codex.review.decideHint')}</span>
            </>
          )}
        </div>
      </details>
    )
  return (
    <div data-review-note className="my-0.5 ml-9 border-l-2 border-danger/50 py-1 pl-2.5 text-meta text-fg-secondary">
      {review.rationale && <p className="break-words whitespace-pre-wrap">{review.rationale}</p>}
      <div className="mt-1 flex flex-wrap items-center gap-2">
        {done ? (
          <span className="text-fg-muted">{tr('codex.review.overridden')}</span>
        ) : (
          <>
            <button
              type="button"
              data-review-override
              disabled={busy}
              onClick={() => void retry()}
              className="press h-6 rounded-md border border-line-strong px-2 text-fg hover:bg-hover disabled:opacity-50"
            >
              {tr('codex.review.override')}
            </button>
            <span className="text-fg-faint">{tr('codex.review.overrideHint')}</span>
          </>
        )}
      </div>
    </div>
  )
}

/** 按「始终允许」的规则放行的（像素星空自己记的规则，docs/ui/always-allow-scopes.md）：没问过用户，行上留个记号 */
function RuleMark({ auto }: { auto: AutoAllowed }) {
  return (
    <span
      data-auto-allowed={auto.scope}
      title={`${tr(auto.scope === 'project' ? 'approvals.rules.hitProject' : 'approvals.rules.hitUser')}
${auto.rule}`}
      className="inline-flex shrink-0 items-center gap-1 text-meta text-fg-muted"
    >
      <ShieldCheck size={12} strokeWidth={1.75} />
      {tr('approvals.rules.hit')}
    </span>
  )
}

/** 行尾的说明：进行中、完成、失败在行首的状态点上（StatusDot），这里只写被拒绝、中断和审查结果 */
function StatusMark({ status, review, auto }: { status: ItemStatus; review?: ItemReview; auto?: AutoAllowed }) {
  useI18n()
  if (review?.status === 'denied') return <ReviewMark review={review} />
  return (
    <>
      <StatusText status={status} />
      {review && <ReviewMark review={review} />}
      {auto && <RuleMark auto={auto} />}
    </>
  )
}
/** 精简风格的行尾平时不写状态，被拒绝、中断、审查没通过时照样要写（行首没有状态点） */
const needsStatusMark = (status: ItemStatus, review?: ItemReview): boolean =>
  status === 'declined' || status === 'interrupted' || (!!review && review.status !== 'approved')
const notRun = (status: ItemStatus, review?: ItemReview): boolean =>
  status === 'declined' || review?.status === 'denied' || review?.status === 'timedOut'

function StatusText({ status }: { status: ItemStatus }) {
  switch (status) {
    case 'running':
    case 'completed':
    case 'failed':
      return null
    case 'declined':
      return (
        <span className="inline-flex shrink-0 items-center gap-1 text-meta text-fg-muted">
          <Ban size={12} strokeWidth={1.75} />
          {tr('session.live.ItemRows.denied')}
        </span>
      )
    case 'interrupted':
      return <span className="shrink-0 text-meta text-fg-muted">{tr('session.live.ItemRows.interrupted')}</span>
  }
}

const TOOL_META: Record<ToolKind, { icon: LucideIcon; verb: string }> = {
  read: {
    icon: FileText,
    get verb() {
      return tr('session.live.ItemRows.read')
    },
  },
  search: {
    icon: Search,
    get verb() {
      return tr('session.live.ItemRows.search')
    },
  },
  web: {
    icon: Globe,
    get verb() {
      return tr('session.live.ItemRows.web')
    },
  },
  mcp: { icon: Plug, verb: 'MCP' },
  task: {
    icon: Bot,
    get verb() {
      return tr('session.live.ItemRows.subtask')
    },
  },
  other: { icon: Wrench, verb: '' },
}

/**
 * 工具调用的行首（docs/ui/conversation-concise.md §7、§7.1）：状态点（橙色进行中、红叉失败、空心被拒绝 / 中断）
 * 加类型图标；成功的不打勾、只留位置对齐（docs/ui/chat-transcript-polish.md B），出问题的那几行才显眼。
 * 进行中图标也是橙色，动作上流过一道很淡的光，超过 3 秒在后面写用时
 */
function RunningIcon({ icon: Icon, status }: { icon: LucideIcon; status: ItemStatus }) {
  const look = rowLook(status === 'running', useLiveOwned())
  return (
    <>
      <StatusDot status={status === 'completed' ? 'none' : status} still={status === 'running' && !look.pulse} />
      <Icon
        size={15}
        strokeWidth={1.5}
        data-run={look.pulse ? runMotion(Icon) : undefined}
        className={cn('shrink-0', status === 'running' ? 'text-active' : 'text-fg-muted')}
      />
    </>
  )
}
function StepClock({ id }: { id: string }) {
  const since = useSince(`step:${id}`, true)
  if (since < STEP_CLOCK_MS) return null
  return <span className="shrink-0 text-meta text-fg-faint tabular-nums">{clockText(since, formatDuration)}</span>
}

function Row({
  id,
  icon,
  verb,
  status,
  children,
  trailing,
  expandable,
  open,
  onToggle,
  action,
}: {
  id: string
  icon: LucideIcon
  verb: string
  status: ItemStatus
  children: ReactNode
  trailing?: ReactNode
  expandable: boolean
  open: boolean
  onToggle: () => void
  /** 行尾的额外按钮（放在行按钮外面，不能嵌套按钮） */
  action?: ReactNode
}) {
  useI18n()
  const processStyle = useProcessStyle()
  const isClaude = processStyle === 'claude'
  const running = status === 'running'
  const look = rowLook(running, useLiveOwned())
  const row = (
    <button
      type="button"
      aria-expanded={expandable ? open : undefined}
      aria-busy={running || undefined}
      onClick={expandable ? onToggle : undefined}
      data-step-row
      className={cn(
        'flex h-[30px] w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-list',
        running ? 'text-fg' : 'text-fg-secondary',
        expandable ? 'hover:bg-hover' : 'cursor-default',
      )}
    >
      {(!isClaude || running) && <RunningIcon icon={icon} status={status} />}
      {verb && (
        <span data-tool-verb className={cn('shrink-0', look.shimmer && 'step-shimmer')}>
          {verb}
        </span>
      )}
      {children}
      {look.clock && <StepClock id={id} />}
      {trailing}
      <span className="flex-1" />
      {expandable && <Chevron open={open} />}
    </button>
  )
  if (!action) return row
  return (
    <div className="flex min-w-0 items-center gap-1">
      <div className="min-w-0 flex-1">{row}</div>
      {action}
    </div>
  )
}

/** 在等审批的工具行：标「等你决定」，点了跳到下面那一项（docs/ui/approval-stack.md）。放在行按钮外面，不嵌套按钮 */
function WaitTag({ itemId }: { itemId: string }) {
  useI18n()
  const wait = useApprovalWait(itemId)
  if (!wait) return null
  return (
    <button
      type="button"
      data-approval-wait={wait.requestId}
      title={tr('approvals.locate')}
      onClick={() => locateApproval(wait.sessionId, wait.requestId)}
      className="press shrink-0 rounded-sm bg-warn/12 px-1.5 text-label text-warn hover:bg-warn/20"
    >
      {tr('approvals.waiting')}
    </button>
  )
}

/** 审批里选中了这一项：对话里这一行轻微高亮 */
function useApprovalSelected(itemId: string): boolean {
  const wait = useApprovalWait(itemId)
  return useSelectedApprovalItem(wait?.sessionId ?? null) === itemId
}

/** 工具行上的小标签：是哪个子智能体调用的 */
function SubagentTag({ name }: { name?: string }) {
  useI18n()
  if (!name) return null
  return (
    <span
      className="inline-flex max-w-40 shrink-0 items-center gap-1 text-meta text-fg-muted"
      title={tr('session.live.ItemRows.subagentCall', { p0: name })}
    >
      <Bot size={11} strokeWidth={1.75} className="shrink-0" />
      <span className="truncate">{name}</span>
    </span>
  )
}

const OUTPUT_BOX = 'mt-1 mb-1.5 ml-[23px] max-h-72 overflow-auto rounded-lg border border-line-card bg-subtle'

/** 长输出默认只显示头尾这么多行（参照 Codex / Claude Code 的「… +N 行」） */
const OUTPUT_HEAD = 120
const OUTPUT_TAIL = 120

/** 工具输出：太长时中间折起来，点一下看全部 */
const formatNumber = (n: number): string => n.toLocaleString()

function LongOutput({ text }: { text: string }) {
  useI18n()
  const [all, setAll] = useState(false)
  // 按字数折叠时不用按行切（几 MB 的输出每来一段都切一遍很费）
  const clipped = useMemo(() => clipOutput(text), [text])
  const lines = useMemo(() => (clipped ? [] : text.split('\n')), [text, clipped])
  const hidden = lines.length - OUTPUT_HEAD - OUTPUT_TAIL
  const button = (label: string, onClick: () => void): ReactNode => (
    <button
      type="button"
      onClick={onClick}
      className="my-1 block w-full rounded-md py-1 text-center font-sans text-meta text-accent-fg hover:bg-hover"
    >
      {label}
    </button>
  )
  // 很长的（通常是一两行几 MB）先按字数折叠，「显示全部」也有上限（outputClip.ts）
  if (clipped) {
    if (all)
      return (
        <>
          <AnsiText text={text.length > OUTPUT_ALL_MAX ? text.slice(0, OUTPUT_ALL_MAX) : text} />
          {text.length > OUTPUT_ALL_MAX && (
            <span className="my-1 block font-sans text-meta text-fg-muted">
              {tr('session.live.outputTooLong', { n: formatNumber(text.length - OUTPUT_ALL_MAX) })}
            </span>
          )}
          {button(tr('session.live.outputCollapse'), () => setAll(false))}
        </>
      )
    return (
      <>
        <AnsiText text={clipped.head} />
        {button(tr('session.live.outputShowAllChars', { n: formatNumber(clipped.hidden) }), () => setAll(true))}
        <AnsiText text={clipped.tail} />
      </>
    )
  }
  if (hidden <= 20) return <AnsiText text={text} />
  if (all)
    return (
      <>
        <AnsiText text={text} />
        {button(tr('session.live.outputCollapse'), () => setAll(false))}
      </>
    )
  return (
    <>
      <AnsiText text={lines.slice(0, OUTPUT_HEAD).join('\n')} />
      {button(tr('session.live.outputShowAll', { n: lines.length, m: hidden }), () => setAll(true))}
      <AnsiText text={lines.slice(-OUTPUT_TAIL).join('\n')} />
    </>
  )
}

/** 没有分类图标的工具：按工具名给本地化的动作（标题放内容），认不出的才显示原始工具名 */
const NAMED_VERBS: Record<string, TranslationKey> = {
  AskUserQuestion: 'session.live.tool.AskUserQuestion',
  ExitPlanMode: 'session.live.tool.ExitPlanMode',
  EnterPlanMode: 'session.live.tool.EnterPlanMode',
  Skill: 'session.live.tool.Skill',
  BashOutput: 'session.live.tool.BashOutput',
  KillShell: 'session.live.tool.KillShell',
  KillBash: 'session.live.tool.KillShell',
  ToolSearch: 'session.live.tool.ToolSearch',
  ListMcpResourcesTool: 'session.live.tool.ListMcpResourcesTool',
  ReadMcpResourceTool: 'session.live.tool.ReadMcpResourceTool',
}

function fileVerb(changes: FileChange[]): string {
  return changes.length === 1 && changes[0].kind === 'add'
    ? tr('session.live.ItemRows.create')
    : tr('session.live.ItemRows.edit')
}

/** 上一级文件夹名：同一次改动里有同名文件时写在文件名前（common/build.gradle） */
const parentName = (path: string): string =>
  baseName(path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))))

function FileExtBadge({ path }: { path: string }) {
  const clean = path.replace(/\s+#?L?\d.*$/, '').trim()
  const dot = clean.lastIndexOf('.')
  const ext = dot >= 0 ? clean.slice(dot + 1).toLowerCase() : ''
  // 符号用图标画：用文字画的会跟着界面字体变宽、偏下，压到左边的动词
  const icon = (Icon: LucideIcon, color: string): ReactNode => (
    <Icon size={14} strokeWidth={1.8} className={cn('mx-px shrink-0', color)} />
  )
  const text = (label: string, color: string): ReactNode => (
    <span
      className={cn(
        'inline-flex size-4 shrink-0 items-center justify-center font-mono text-[9.5px] leading-none font-bold tracking-tight',
        color,
      )}
    >
      {label}
    </span>
  )
  if (ext === 'tsx' || ext === 'jsx') return icon(Atom, 'text-sky-500')
  if (ext === 'ts') return text('TS', 'text-blue-600')
  if (ext === 'css' || ext === 'scss') return icon(Braces, 'text-sky-600')
  if (ext === 'md' || ext === 'mdx') return text('M↓', 'text-blue-500')
  if (ext === 'html' || ext === 'xml') return icon(CodeXml, 'text-orange-500')
  if (ext === 'json' || ext === 'yml' || ext === 'yaml') return icon(Braces, 'text-amber-600')
  return <FileText size={14} strokeWidth={1.6} className="shrink-0 text-fg-muted" />
}

type PathClick = { title: string; 'data-path': string } & ReturnType<typeof pathClickHandlers>

/** 改文件的一行（一个文件）：有 diff 时点行展开 / 收起，打开编辑器用单独的图标；没有 diff 时点文件名直接打开 */
function FileChangeLine({
  item,
  change: c,
  dir,
  waitTag,
  changedClick,
}: {
  item: ItemOf<'file_change'>
  change: FileChange
  dir: string
  waitTag: ReactNode
  changedClick: (change: FileChange) => PathClick
}) {
  const processStyle = useProcessStyle()
  const concise = processStyle !== 'default'
  const foldable = !!c.diff
  const { open, manual, toggle, expand, fold } = useFold(item.id, foldable, useRowMode().mode === 'detailed')
  const editing = item.status === 'running'
  const clamp = !manual && overClamp(c.diff)
  // 运行中贴底显示，要整段都在；跑完的只画前几行
  const cut = clamp && !editing
  const look = rowLook(editing, useLiveOwned())
  const name = (
    <>
      {dir && <span className="text-fg-muted">{dir}/</span>}
      {baseName(c.path)}
    </>
  )
  const added = c.kind === 'add'
  // 精简风格的动词跟着状态走：没改成的不写 Edited / Created
  const verbLabel = !concise
    ? fileVerb([c])
    : notRun(item.status, item.review)
      ? added
        ? 'Not created'
        : 'Not edited'
      : editing
        ? added
          ? 'Creating'
          : 'Editing'
        : item.status === 'completed'
          ? added
            ? 'Created'
            : 'Edited'
          : added
            ? 'Create'
            : 'Edit'
  const summary = (
    <>
      {!concise && <RunningIcon icon={c.kind === 'add' ? FilePlus : FilePen} status={item.status} />}
      <span data-tool-verb className={cn('shrink-0', look.shimmer && 'step-shimmer')}>
        {verbLabel}
      </span>
      {processStyle === 'antigravity' && <FileExtBadge path={c.path} />}
      <div className={cn('flex min-w-0 overflow-hidden', !concise && 'flex-1')}>
        {foldable ? (
          <span
            title={c.path}
            className={cn('truncate', concise ? 'text-list text-fg' : 'font-mono text-meta text-code-path')}
          >
            {name}
          </span>
        ) : (
          <button
            type="button"
            {...changedClick(c)}
            className={cn(
              'truncate text-left hover:underline',
              concise ? 'text-list text-fg' : 'font-mono text-meta text-code-path',
            )}
          >
            {name}
          </button>
        )}
      </div>
      {look.clock && <StepClock id={item.id} />}
      {(c.added > 0 || c.removed > 0) && <DiffStat added={c.added} removed={c.removed} className="text-meta" />}
      {concise && item.status === 'failed' && !notRun(item.status, item.review) && (
        <span className="shrink-0 text-meta text-danger">Failed</span>
      )}
      {(!concise || needsStatusMark(item.status, item.review)) && (
        <StatusMark status={item.status} review={item.review} />
      )}
      {concise && <span className="flex-1" />}
      <SubagentTag name={item.subagent} />
    </>
  )
  if (!foldable)
    return (
      <div
        data-step-row
        className="flex min-h-[30px] min-w-0 items-center gap-2 rounded-md px-2 text-list text-fg-secondary"
      >
        {summary}
        {waitTag}
      </div>
    )
  return (
    <div data-fold={fold}>
      <div className="group/file flex min-w-0 items-center gap-1">
        <button
          type="button"
          aria-expanded={open}
          title={tr(open ? 'session.ChangedFilesCard.hideChanges' : 'session.ChangedFilesCard.showChanges')}
          onClick={toggle}
          data-step-row
          className="flex min-h-[30px] min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-list text-fg-secondary hover:bg-hover"
        >
          {summary}
          <Chevron open={open} />
        </button>
        {waitTag}
        <span className={cn('opacity-0 group-hover/file:opacity-100 focus-within:opacity-100', open && 'opacity-100')}>
          <IconButton
            icon={SquareArrowOutUpRight}
            label={tr('session.ChangedFilesCard.openInEditor')}
            size={24}
            iconSize={13}
            {...changedClick(c)}
          />
        </span>
      </div>
      {open && (
        <div className={cn(OUTPUT_BOX, 'bg-surface py-1.5')}>
          <Clamp on={clamp} cut={cut} running={editing} onExpand={expand}>
            <DiffView diff={c.diff} path={c.path} maxLines={cut ? CLAMP_DRAWN_LINES : undefined} />
          </Clamp>
        </div>
      )}
    </div>
  )
}

/** ToolSearch 的标题是一段 JSON：取里面的 query（去掉 select: 前缀），不是 JSON 就照原样 */
function toolSearchQueryOf(title: string): string {
  try {
    const parsed = JSON.parse(title) as { query?: unknown }
    if (typeof parsed.query === 'string' && parsed.query.trim()) {
      return parsed.query.replace(/^select:/i, '').trim()
    }
  } catch {
    /* ignore non-json */
  }
  return title
}

/** 读取行的标题拆成文件名和行号（「a/b.ts 10-20」→ b.ts、#L10-20） */
function readPartsOf(title: string): { name: string; lineRef: string; fullPath: string } {
  const raw = title.trim()
  const lineMatch = /\s+(#?L?\d+(?:[–-]\d+)?|\(\d+[–-]\d+\))$/.exec(raw)
  const filePath = lineMatch ? raw.slice(0, lineMatch.index).trim() : raw
  const lineRef = lineMatch ? lineMatch[1]!.replace(/^\((.+)\)$/, '#L$1').replace(/^(\d)/, '#L$1') : ''
  return { name: baseName(filePath), lineRef, fullPath: filePath }
}

/** 工具调用的一行：运行命令 / 编辑文件 / 读取 / 搜索 / 网页 / MCP / 子任务；点开看输出或 diff。条目没变就不重新渲染 */
export const ToolItemRow = memo(function ToolItemRow({ item }: { item: ItemOf<'command' | 'file_change' | 'tool'> }) {
  const processStyle = useProcessStyle()
  if (processStyle !== 'default' && connectorCall(item)?.provider === 'pixelsky_turn') return null
  return (
    <>
      <ToolRowBody item={item} />
      {item.review?.status === 'denied' && !item.subagent && <ReviewNote item={item} review={item.review} />}
    </>
  )
})

function ToolRowBody({ item }: { item: ItemOf<'command' | 'file_change' | 'tool'> }) {
  useI18n()
  const processStyle = useProcessStyle()
  const images = item.kind === 'tool' ? (item.images ?? []) : []
  const viewedImage = item.kind === 'tool' && item.name === 'imageView' && !images.length ? item.title : null
  // 已经显示成图片的，不再在文字框里重复一行「[图片]」；只剩占位时文字框整个不显示
  const textOf = (it: typeof item): string =>
    // 云端生图的说明在图下面单独一行，不放进展开的文字框
    it.kind === 'file_change' || (it.kind === 'tool' && it.name === 'cloudImage')
      ? ''
      : withoutShownImagePlaceholders(it.output, images.length)
  const output = textOf(item)
  const foldable =
    item.kind === 'file_change'
      ? item.changes.some(c => c.diff)
      : item.kind === 'command' && processStyle !== 'default'
        ? true
        : !!output || images.length > 0 || !!viewedImage
  const { open, manual, toggle, expand, fold } = useFold(item.id, foldable, useRowMode().mode === 'detailed')
  // 快照里截过的长输出（cutChars）用户自己展开时才取完整的；详细模式自动打开的不取（一屏几十条就是几十次读取）
  const body = useItemBody(item, manual)
  const shown = body === item ? output : textOf(body)
  const clamp = !manual && overClamp(shown)
  // 运行中贴底显示最新的几行，要整段都在；跑完的只画前几行
  const cut = clamp && item.status !== 'running'
  const drawn = cut ? clampLines(shown) : shown
  const row = useRef<HTMLDivElement>(null)
  const [fileError, setFileError] = useState('')
  const waiting = !!useApprovalWait(item.id)
  const waitTag = waiting ? <WaitTag itemId={item.id} /> : null
  const approvalSelected = useApprovalSelected(item.id)
  const rowClass = cn('rounded-md', approvalSelected && 'bg-hover')
  const openTrace = useOpenTrace()
  const toast = useToast()
  const code = useAppMode() === 'code'
  const changedRef = () => {
    const sessionId = row.current?.closest<HTMLElement>('[data-search-session]')?.dataset.searchSession
    return sessionId ? { sessionId } : getActiveWorkspace().ref
  }
  const openChangedFile = (change: FileChange): void => {
    const ref = changedRef()
    if (!ref) return
    const added = change.diff
      .split('\n')
      .filter(l => l.startsWith('+') && !l.startsWith('+++'))
      .map(l => l.slice(1))
      .join('\n')
    void openFile(ref, change.path, undefined, 1, change.newText || added).catch(e => setFileError(e.message))
  }
  /** 单击打开、双击在文件夹中显示（docs/ui/path-click.md）；远程机器不能显示，提示只写单击打开 */
  const changedClick = (change: FileChange) => {
    const ref = changedRef()
    const reveal = ref ? () => void revealPath(ref, change.path, toast) : null
    return {
      title: pathHint(ref, change.path),
      'data-path': change.path,
      ...pathClickHandlers({ open: () => openChangedFile(change), reveal }),
    }
  }

  if (item.kind === 'command') {
    const concise = processStyle !== 'default'
    const summaryText = concise ? summarizeCommand(item.command, item.description) : null
    const readMatch =
      concise && !item.description && summaryText && !summaryText.includes(' and ')
        ? /^read (.+)$/.exec(summaryText)
        : null
    const readTarget = readMatch && readMatch[1] !== 'files' ? readMatch[1]!.trim() : null
    const verb = concise
      ? notRun(item.status, item.review)
        ? 'Not run'
        : readTarget
          ? processStyle === 'antigravity'
            ? item.status !== 'running'
              ? 'Analyzed'
              : 'Analyzing'
            : item.status !== 'running'
              ? 'Read'
              : 'Reading'
          : item.status !== 'running'
            ? 'Ran'
            : 'Running'
      : item.review?.status === 'denied' || item.review?.status === 'timedOut'
        ? tr('codex.review.notRun')
        : item.status !== 'running'
          ? tr('session.live.ItemRows.ran')
          : item.review?.status === 'reviewing'
            ? tr('codex.review.running')
            : tr('session.live.ItemRows.running')
    return (
      <div ref={row} data-fold={fold} className={rowClass}>
        <Row
          id={item.id}
          icon={SquareTerminal}
          verb={verb}
          status={item.status}
          expandable={concise || !!item.output || hasWrapperExtra(item.wrapper)}
          open={open}
          onToggle={toggle}
          action={
            (waiting || code) && (
              <>
                {waitTag}
                {code && (
                  <button
                    type="button"
                    onClick={() => {
                      const ref = changedRef()
                      const sessionId = ref && 'sessionId' in ref ? ref.sessionId : undefined
                      if (sessionId) revealAiCommand(sessionId, item.id)
                    }}
                    className="shrink-0 rounded-md px-2 py-1 text-meta text-accent-fg hover:bg-hover"
                  >
                    {tr('coding.shell.viewInTerminal')}
                  </button>
                )}
              </>
            )
          }
          trailing={
            <>
              {(processStyle !== 'claude' || needsStatusMark(item.status, item.review) || item.autoAllowed) && (
                <StatusMark status={item.status} review={item.review} auto={item.autoAllowed} />
              )}
              {hasWrapperExtra(item.wrapper) && (
                <span className="shrink-0 text-meta text-warn">{tr('approvals.wrapped')}</span>
              )}
              {item.status !== 'running' && item.exitCode !== null && item.exitCode !== 0 ? (
                <span className="shrink-0 text-meta text-danger tabular-nums">
                  {processStyle === 'claude'
                    ? 'Failed'
                    : concise
                      ? `Exited with code ${item.exitCode}`
                      : tr('session.live.exitCode', { n: item.exitCode })}
                </span>
              ) : (
                // Claude 风格行首没有状态点：没有退出码的失败（没跑起来、超时）也要写
                processStyle === 'claude' &&
                item.status === 'failed' &&
                !notRun(item.status, item.review) && <span className="shrink-0 text-meta text-danger">Failed</span>
              )}
              <SubagentTag name={item.subagent} />
            </>
          }
        >
          {concise ? (
            readTarget ? (
              <span
                data-tool-arg
                className="flex min-w-0 items-center gap-1.5 text-fg"
                title={item.wrapper ? tr('approvals.fullCommandTip', { line: item.wrapper.line }) : item.command}
              >
                {processStyle === 'antigravity' && <FileExtBadge path={readTarget} />}
                <span className="truncate">{readTarget}</span>
              </span>
            ) : (
              <span
                data-tool-arg
                className="truncate text-fg"
                title={
                  item.description ??
                  (item.wrapper ? tr('approvals.fullCommandTip', { line: item.wrapper.line }) : item.command)
                }
              >
                {summaryText}
              </span>
            )
          ) : (
            <code
              data-tool-arg
              className="truncate font-mono text-[length:calc(12.5px*var(--font-scale,1))] text-fg-secondary"
              title={
                item.description ??
                (item.wrapper ? tr('approvals.fullCommandTip', { line: item.wrapper.line }) : item.command)
              }
            >
              <CommandText command={item.command} />
            </code>
          )}
        </Row>
        {open && (concise || item.output || hasWrapperExtra(item.wrapper)) && (
          <pre
            className={cn(OUTPUT_BOX, 'p-3 font-mono text-meta leading-[1.6] whitespace-pre-wrap text-fg-secondary')}
          >
            {item.wrapper ? (
              <span className="mb-1 block break-all select-text">
                <span className="font-sans text-fg-muted">{tr('approvals.fullCommand')}</span> {item.wrapper.line}
              </span>
            ) : (
              concise && (
                <span className="mb-1 block break-all select-text">
                  <span className="font-sans text-fg-muted">$</span> {item.command}
                </span>
              )
            )}
            {shown && (
              <Clamp on={clamp} cut={cut} running={item.status === 'running'} onExpand={expand}>
                <LongOutput text={drawn} />
              </Clamp>
            )}
          </pre>
        )}
      </div>
    )
  }

  if (item.kind === 'file_change') {
    // 一次改了几个文件就拆成几行，每行只写文件名、各自展开自己的 diff；完整路径在悬停提示里
    const names = item.changes.map(c => baseName(c.path))
    return (
      <div ref={row} className={rowClass}>
        {item.changes.map((c, i) => (
          <FileChangeLine
            key={c.path}
            item={item}
            change={c}
            dir={names.indexOf(names[i]) !== names.lastIndexOf(names[i]) ? parentName(c.path) : ''}
            waitTag={i === 0 ? waitTag : null}
            changedClick={changedClick}
          />
        ))}
        {fileError && (
          <p role="status" className="px-2 text-meta text-danger">
            {fileError}
          </p>
        )}
      </div>
    )
  }

  // Codex 内置生图、云端生图（docs/ui/image-gen.md）：图直接按大图显示，不收成缩略图
  const cloud = item.name === 'cloudImage'
  const generated = item.name === 'imageGeneration' || cloud
  const meta = TOOL_META[item.tool]
  // 子任务（Agent 工具）和多智能体编排（Workflow 工具）可以打开智能体追踪
  const traceable = !!openTrace && item.tool === 'task' && !item.subagent
  const named = NAMED_VERBS[item.name]
  const integration = connectorCall(item)
  const integrationStatus =
    item.status === 'running' || item.status === 'completed' || item.status === 'failed'
      ? tr(`session.connectorActivity.${item.status}`)
      : null
  const concise = processStyle !== 'default'
  // 前面按条目种类提前返回了，这里不能用 hook；两样都只是切字符串，每次算就行
  const toolSearchQuery = concise && item.name === 'ToolSearch' ? toolSearchQueryOf(item.title) : null
  const isRead = concise && item.tool === 'read'
  const readParts = isRead ? readPartsOf(item.title) : null
  const verb = cloud
    ? tr(item.status === 'running' ? 'session.live.tool.cloudImaging' : 'session.live.tool.cloudImage')
    : generated
      ? tr(item.status === 'running' ? 'session.live.tool.imageGenerating' : 'session.live.tool.imageGeneration')
      : isRead
        ? processStyle === 'antigravity'
          ? 'Analyzed'
          : 'Read'
        : concise && item.name === 'ToolSearch'
          ? 'Searched tools'
          : item.name === 'Workflow'
            ? tr('session.live.ItemRows.orchestration')
            : named
              ? tr(named)
              : meta.verb || item.name
  // 提交计划：展开看的是计划正文（Markdown），批准之后对话里还在
  const plan = item.name === 'ExitPlanMode'
  return (
    <div ref={row} data-fold={fold} className={rowClass}>
      <Row
        id={item.id}
        icon={plan ? ListTodo : generated ? ImageIcon : meta.icon}
        verb={integration ? '' : verb}
        status={item.status}
        expandable={foldable}
        open={open}
        onToggle={toggle}
        trailing={
          <>
            <StatusMark status={item.status} review={item.review} auto={item.autoAllowed} />
            {integration && integrationStatus && (
              <span className="shrink-0 text-meta text-fg-muted">{integrationStatus}</span>
            )}
            {images.length > 0 && !generated && (
              <span className="shrink-0 text-meta text-fg-faint">
                {tr('session.live.viewedImages', { n: images.length })}
              </span>
            )}
            <SubagentTag name={item.subagent} />
          </>
        }
        action={
          cloud && item.status === 'running' ? (
            <button
              type="button"
              onClick={() => void window.pixelsky?.image.cancel(item.id)}
              className="shrink-0 rounded-md px-1.5 py-1 text-meta text-fg-secondary hover:bg-hover hover:text-fg"
            >
              {tr('session.live.tool.cloudImageStop')}
            </button>
          ) : waiting || traceable ? (
            <>
              {waitTag}
              {traceable && (
                <button
                  type="button"
                  onClick={() => openTrace?.({ toolUseId: item.id })}
                  className="shrink-0 rounded-md px-1.5 py-1 text-meta text-accent-fg hover:bg-hover"
                >
                  {tr('session.live.ItemRows.viewActivity')}{' '}
                </button>
              )}
            </>
          ) : undefined
        }
      >
        {integration ? (
          <span data-tool-arg className="flex min-w-0 items-center gap-1.5" title={item.name}>
            <span className="truncate font-medium">{integration.tool || 'MCP'}</span>
            {integration.provider && (
              <span className="truncate rounded-sm bg-hover px-1 text-meta text-fg-muted">{integration.provider}</span>
            )}
          </span>
        ) : readParts ? (
          <span data-tool-arg className="flex min-w-0 items-center gap-1.5" title={readParts.fullPath}>
            {processStyle === 'antigravity' && <FileExtBadge path={readParts.fullPath} />}
            <span className="truncate text-fg">{readParts.name}</span>
            {readParts.lineRef && <span className="shrink-0 text-fg-faint">{readParts.lineRef}</span>}
          </span>
        ) : (
          <span data-tool-arg className="truncate text-fg-muted" title={item.title}>
            {toolSearchQuery ?? item.title}
          </span>
        )}
      </Row>
      {open &&
        shown &&
        (plan ? (
          <div className={cn(OUTPUT_BOX, 'max-h-[28rem] bg-surface px-4 py-3')}>
            <Markdown text={shown} />
          </div>
        ) : (
          <pre
            data-private={readParts && isSecretFile(readParts.fullPath) ? 'secret' : undefined}
            className={cn(OUTPUT_BOX, 'p-3 font-mono text-meta leading-[1.6] whitespace-pre-wrap text-fg-secondary')}
          >
            <Clamp on={clamp} cut={cut} running={item.status === 'running'} onExpand={expand}>
              <LongOutput text={drawn} />
            </Clamp>
          </pre>
        ))}
      {generated && item.status === 'running' && !images.length && (
        <div
          aria-hidden
          className="mt-1 mb-1.5 ml-[23px] h-48 w-72 max-w-full animate-pulse rounded-lg border border-line-card bg-subtle"
        />
      )}
      {generated && images.length > 0 && (
        <div className="mt-1 mb-1.5 ml-[23px]">
          <ImageAttachments images={images} itemId={item.id} large />
        </div>
      )}
      {/* 云端生图：分组 · 尺寸 · 张数 · 扣费（失败、停止时是原因），一直显示 */}
      {cloud && item.output && (
        <p className={cn('mb-1.5 ml-[23px] text-meta', item.status === 'failed' ? 'text-danger' : 'text-fg-faint')}>
          {item.output}
        </p>
      )}
      {images.length > 0 && !generated && (
        <div className="mt-1 mb-1.5 ml-[23px]">
          {/* 模型看过的图收着时也直接一排缩略图，点开这一行再看带文件名的（docs/ui/image-view-thumbnail-mockup.html） */}
          {open ? (
            <ImageAttachments images={images} itemId={item.id} />
          ) : (
            <ImageThumbs entries={images.map(image => ({ image, itemId: item.id }))} />
          )}
        </div>
      )}
      {viewedImage && (
        <div
          className={cn(
            'mt-1 mb-1.5 ml-[23px]',
            !open &&
              'h-[84px] w-[132px] overflow-hidden rounded-lg border border-line-card bg-subtle [&_img]:size-full [&_img]:max-h-none [&_img]:rounded-none [&_img]:object-cover',
          )}
        >
          <MarkdownImage src={viewedImage} />
        </div>
      )}
    </div>
  )
}

/** 待办清单（Claude 的 TodoWrite、Codex 的计划）：一行概要，点开看完整列表；当前计划常驻在进度卡片里（docs/ui/progress-card.md §5） */
export function TodoCard({ item }: { item: ItemOf<'todo'> }) {
  useI18n()
  const processStyle = useProcessStyle()
  const { open, toggle, fold } = useFold(item.id, item.steps.length > 0, useRowMode().mode === 'detailed')
  // 这份计划正显示在展开的进度卡片里：这一行不重复；卡片收起、关掉、这一轮结束后照旧
  const inCard = useProgressOpen(item.id)
  if (item.steps.length === 0 || inCard) return null
  if (processStyle !== 'default') {
    return <PlanStepsCard steps={item.steps} className="my-1" />
  }
  const done = item.steps.filter(s => s.status === 'completed').length
  const current = item.steps.find(s => s.status === 'in_progress')
  const note = current
    ? tr('session.todo.current', { text: current.text })
    : done === item.steps.length
      ? tr('session.todo.allDone')
      : null
  return (
    <div data-fold={fold}>
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        data-step-row
        className="flex h-[30px] max-w-full min-w-0 items-center gap-2 rounded-md px-2 text-list text-fg-muted hover:bg-hover hover:text-fg-secondary"
      >
        {/* 历史里的待办只是当时的快照，不标「进行中」；正在做的看「正在执行」那一行和进度卡片 */}
        <StatusDot status={done === item.steps.length ? 'completed' : 'pending'} />
        <ListTodo size={15} strokeWidth={1.5} className="shrink-0" />
        <span className="shrink-0">{tr('session.live.ItemRows.toDo')}</span>
        <span className="shrink-0 text-meta text-fg-faint tabular-nums">
          {done}/{item.steps.length}
        </span>
        {/* 同一轮改了几次清单（合成一行原地更新的，C16） */}
        {item.updates && (
          <span className="shrink-0 text-meta text-fg-faint">
            · {tr('session.todo.updates', { count: item.updates })}
          </span>
        )}
        {note && <span className="min-w-0 truncate text-fg-faint">{note}</span>}
        <Chevron open={open} />
      </button>
      {open && (
        <ul className="mt-1 ml-[15px] flex flex-col gap-1 border-l border-line pl-3.5">
          {item.steps.map((s, i) => (
            <li key={i} className="flex items-start gap-2 text-list">
              <StepMark status={s.status} live={false} />
              <span
                className={cn(
                  s.status === 'completed' ? 'text-fg-muted line-through' : 'text-fg',
                  s.status === 'in_progress' && 'font-medium',
                )}
              >
                {s.text}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** 提示：信息 / 警告 / 错误 */
export function NoticeRow({ item, sessionId }: { item: ItemOf<'notice'>; sessionId?: string | null }) {
  useI18n()
  // 接着终端里的会话时提示右边的按钮：加载更早的 / 补上终端里新聊的 N 轮（docs/ui/claude-resume.md §4.8）
  const [actionError, setActionError] = useState<string | null>(null)
  const Icon = item.level === 'error' ? CircleAlert : item.level === 'warn' ? TriangleAlert : Info
  // 后台任务结束、自动换了账号、改用了平台的提示带结构化信息时按界面语言重新拼（引擎的 text 是中文）
  const text = item.task
    ? taskNoticeText(item.task)
    : item.account
      ? accountNoticeText(item.account, Date.now())
      : item.fallback
        ? fallbackNoticeText(item.fallback, Date.now())
        : item.swap
          ? modelSwapNoticeText(item.swap)
          : item.blocked
            ? blockedNoticeText(item.blocked, Date.now())
            : translateMessage(item.text)
  // 引擎给了原始报错详情（附加说明、错误类型、HTTP 状态码）时可展开查看和复制
  const detail = item.detail?.trim() || null
  // 很长的提示（子智能体带回的整份报告）只显示前几行，展开后按 Markdown 显示（docs/ui/minimal-mode.md §7）
  const long = foldNotice(text)
  const { open, toggle, fold } = useFold(item.id, !!detail || !!long)
  return (
    <div
      data-fold={fold}
      data-notice-level={item.level}
      className={cn(
        'rounded-lg px-3 py-2 text-list',
        item.level === 'error' && 'border border-danger/30 bg-danger/5 text-danger',
        item.level === 'warn' && 'text-warn',
        item.level === 'info' && 'text-fg-muted',
      )}
    >
      <div className="flex items-start gap-2">
        <Icon size={15} strokeWidth={1.5} className="mt-[2px] shrink-0" />
        {long ? (
          <Markdown text={open ? text : long.preview} className="selectable min-w-0 flex-1 text-fg-secondary" />
        ) : (
          <span className="min-w-0 flex-1 break-words whitespace-pre-wrap">{text}</span>
        )}
        {item.action && sessionId && (
          <NativeNoticeAction action={item.action} sessionId={sessionId} onError={setActionError} />
        )}
        {item.swap && <ModelSwapSettingsLink />}
        {(detail || long) && (
          <button
            type="button"
            aria-expanded={open}
            onClick={toggle}
            className={cn(
              'press -my-0.5 inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-meta opacity-80 hover:opacity-100',
              item.level === 'error' ? 'hover:bg-danger/10' : 'hover:bg-hover',
            )}
          >
            {open
              ? tr('session.notice.hideDetail')
              : tr(detail ? 'session.notice.showDetail' : 'session.notice.showAll')}
            <ChevronRight
              size={13}
              strokeWidth={1.5}
              className={cn('transition-transform duration-(--dur-fast)', open && 'rotate-90')}
            />
          </button>
        )}
      </div>
      {/* 自动换了账号：换回去 / 关闭自动切换放在文字下面一行（文字长，放右边会把它挤成一窄条） */}
      {item.account && (
        <div className="mt-1 ml-[23px]">
          <AccountNoticeActions sessionId={sessionId} account={item.account} onError={setActionError} />
        </div>
      )}
      {/* 没换成账号：有已登出的给「重新登录」 */}
      {item.blocked && (
        <div className="mt-1 ml-[23px]">
          <BlockedNoticeActions blocked={item.blocked} />
        </div>
      )}
      {/* 改用了平台：换回订阅 / 关闭自动改用平台 */}
      {item.fallback?.kind === 'platform' && (
        <div className="mt-1 ml-[23px]">
          <PlatformFallbackNoticeActions fallback={item.fallback} sessionId={sessionId} onError={setActionError} />
        </div>
      )}
      {actionError && (
        <p role="alert" className="mt-1 ml-[23px] text-meta text-danger">
          {translateMessage(actionError)}
        </p>
      )}
      {detail && open && (
        <div
          data-notice-detail
          className="mt-2 ml-[23px] rounded-md border border-line-subtle bg-surface/70 text-fg-secondary"
        >
          <pre className="selectable max-h-60 overflow-auto px-3 py-2 font-mono text-meta break-all whitespace-pre-wrap">
            {detail}
          </pre>
          <div className="flex justify-end border-t border-line-subtle px-1.5 py-1">
            <CopyButton text={`${text}\n${detail}`} label={tr('session.notice.copyDetail')} />
          </div>
        </div>
      )}
    </div>
  )
}
