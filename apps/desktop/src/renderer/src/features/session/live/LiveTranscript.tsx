import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../../i18n/core'
// 真实会话的对话流：按「轮」排列条目，每轮的过程收成一行「执行」（docs/ui/conversation-concise.md），
// 里面连续的工具调用串成一组；每轮结束后显示改动文件卡片
import {
  Fragment,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { TurnRail } from './TurnRail'
import { MergeCard } from '../branch/BranchViews'
import { markTurnReviewed, useTurnReviewed } from '@/features/coding/review'
import { buildHistory, lastVisible, transcriptHistory } from './transcriptHistory'
import { reuseHistory, useSessionVisible } from '../visibility'
import { reuseTurns, turnsOf, type Turn } from './turnRailModel'
import { useTurnRailOn } from '@/features/settings/turnRail'
import { useTranscriptWindowSize } from '@/features/settings/longConversation'
import { useSubagentView } from '@/features/settings/subagentView'
import { hiddenCount, initialHidden, reclaimHidden, revealEarlier, revealFor, startIndex } from './transcriptWindow'
import {
  anchorOf,
  placeOf,
  registerTranscriptView,
  restoredHidden,
  savePlace,
  scrollToPlace,
  type TranscriptPlace,
} from './transcriptPlaces'
import { useLightweight } from '@/features/recovery/lightweight'
import { blankText, isSubagentCall, viaGateway, type Item, type SessionSnapshot } from '@pixelsky/protocol'
import { Spinner, cn } from '@/ui'
import type { ChangedFiles } from '@/data'
import { ChangedFilesCard } from '../ChangedFilesCard'
import { useTurnUndo } from '../undo/useTurnUndo'
import { TurnStats } from '../TurnStats'
import { finishedStagedTodo } from './planStages'
import { useMinimal } from '@/features/appearance/ThemeProvider'
import { Markdown } from '@/ui/markdown/Markdown'
import { NoticeRow, ReasoningBlock, TodoCard, ToolItemRow, UserBubble } from './ItemRows'
import { CompactionRow } from './CompactionRow'
import { usePublishPorts } from './portTips'
import { PortTip } from './PortTip'
import { CompactionLiveContext, type CompactionLive } from './compactionLive'
import { isReconnecting, isStarting } from '../queueView'
import { reconnectView } from './reconnectView'
import { DismissedNote, LimitResumedLine, ReconnectLine } from './ReconnectRows'
import { NoticeActions } from './NoticeActions'
import { AssistantMessageActions, UserMessageActions } from './MessageActions'
import { TurnCommentButton, TurnCommentList, TurnCommentsContext } from '../TurnCommentCards'
import { isRateLimited, platformNoticeText, rateLimitNotice, rateLimitSource } from './errorKind'
import { useProviders } from '@/features/account/providers'
import { useItemLocation } from '@/features/search/useItemLocation'
import { ExpandScope } from '@/features/search/expand'
import { DETACH_EVENT, useItemNavigation } from '@/features/search/navigation'
import { JumpToLatest } from './JumpToLatest'
import {
  afterGlideCancel,
  afterResize,
  contentMark,
  followAfterScroll,
  innerCanScrollUp,
  nearBottom,
  scrollUpKey,
  scrolledUp,
  STICK_PX,
  type ScrollPos,
} from './scrollFollow'
import { glideToEnd, type GlideEnd } from './glide'
import { useEnterNewItems } from './enterMotion'
import { motionEnabled } from '@/features/panes/motion'
import {
  changesHeight,
  errorNoticeHeight,
  itemHeight,
  processHeight,
  rowHeight,
  SUBAGENT_BOX,
  toolsHeight,
} from './blockHeight'
import { reviewTurn } from '@/features/panel/artifacts/focus'
import { ReviewCard } from '@/features/session/review/ReviewCard'
import { useTurnReview } from '@/features/session/review/reviewStore'
import { useReviewRunner, type ReviewRunner } from '@/features/session/review/useReviewRunner'
import { turnReplies } from './turnFold'
import { innerBlocks, sameItems, toBlocks, type Block, type ChangesCache } from './changeBlocks'
import { TurnProcess, processOpenByDefault } from './TurnProcess'
import { ProcessGroup } from './ProcessGroup'
import { AutoFoldRow } from './AutoFoldRow'
import { foldBlocks, foldPoint, samePoint, type FoldEntry, type FoldPoint } from './autoFold'
import { useOlderFoldOff } from './olderFoldSwitch'
import { SubagentCompletionBox, SubagentDispatchBox } from './SubagentBox'
import { approvalWaiting } from './subagentBoxModel'
import { LiveStatusLine, WaitingText } from './LiveStatusLine'
import { RunningChangesRow, useRunningChanges } from '../RunningChangesRow'
import { LiveOwnerContext } from './liveOwner'
import { useNativeCheck } from '@/features/resume/useNativeCheck'
import { RowModeContext, onBeforeViewModeChange, useProcessStyle, useViewMode, type ViewMode } from '../viewMode'
import { loadingImportedEngine } from '@/features/resume/model'
import { RESUME_ENGINE_NAMES } from '@/features/resume/store'

/** 块没渲染过时的占位高度（content-visibility，见 blockHeight.ts）；按条目对象缓存，流式输出时只重算在动的那一条 */
const heights = new WeakMap<Item, number>()
function estimate(item: Item): number {
  let height = heights.get(item)
  if (height === undefined) heights.set(item, (height = itemHeight(item)))
  return height
}
const placeholder = (px: number): CSSProperties => ({ containIntrinsicBlockSize: `auto ${px}px` })
/** 轮尾的复制、评论：鼠标移到这一行（或键盘焦点进来）才出现 */
const HOVER_ACTIONS =
  'inline-flex items-center opacity-0 transition-opacity duration-(--dur-fast) group-hover/message:opacity-100 group-focus-within/message:opacity-100'

// 下面几个显示组件都 memo：条目对象没变（protocol 的 reduce 只替换变了的那一条）就不重新渲染，
// 流式输出时只有最后一条在动（docs/ui/conversation-ux.md §2.7）
const ItemView = memo(function ItemView({
  item,
  visualTables,
  reply,
  endedAt,
  hideModel,
  sessionId,
  reconnectFailed,
}: {
  item: Item
  visualTables?: boolean
  reply?: string
  /** 统计行：模型和上一轮一样，不写（docs/ui/chat-transcript-polish.md A） */
  hideModel?: boolean
  /** 这一轮结束的时间（统计行的「日期时间」） */
  endedAt?: number
  sessionId?: string | null
  /** 断线自动重连的小字：重连后这一轮还是出错了（reconnectView.ts） */
  reconnectFailed?: boolean
}) {
  useI18n()
  const commentable = !!useContext(TurnCommentsContext)
  switch (item.kind) {
    case 'user':
      if (item.limit) return <LimitResumedLine at={item.limit.at} since={item.limit.since} sentAt={item.createdAt} />
      if (item.reconnect) return <ReconnectLine attempt={item.reconnect} failed={!!reconnectFailed} />
      if (item.dismissed)
        return (
          <>
            <div className="opacity-55">
              <UserBubble item={item} actions={<UserMessageActions item={item} />} />
            </div>
            <DismissedNote item={item} sessionId={sessionId} />
          </>
        )
      return <UserBubble item={item} actions={<UserMessageActions item={item} />} />
    case 'assistant':
      // 只有空白、零宽字符的过渡话不画：画出来是一行空白（外层 :empty 时不占位）
      if (blankText(item.text)) return null
      return (
        <>
          <Markdown
            text={item.text}
            streaming={item.status === 'running'}
            assistantReply={item.status !== 'interrupted'}
            visualTables={visualTables}
          />
          {item.status === 'interrupted' && (
            <div className="mt-1.5 text-meta text-fg-faint">{tr('session.live.ItemRows.interrupted')}</div>
          )}
        </>
      )
    case 'reasoning':
      return <ReasoningBlock item={item} />
    case 'todo':
      return <TodoCard item={item} />
    case 'notice':
      return <NoticeRow item={item} sessionId={sessionId} />
    case 'compaction':
      return <CompactionRow item={item} />
    case 'turn_stats':
      // 这一轮回复的「复制」放在统计后面，鼠标移到这一行才出现（docs/ui/chat-transcript-polish.md A），不额外占一行
      // 「评论这一轮」也在这一行；评论卡接在下面（docs/ui/channels-collab-v2.md §7）
      return (
        <>
          <TurnStats
            usage={item.usage}
            endedAt={endedAt}
            hideModel={hideModel}
            className="conversation-message -mt-1 px-0.5"
            trailing={
              reply || commentable ? (
                <span className={HOVER_ACTIONS}>
                  {reply && <AssistantMessageActions text={reply} />}
                  <TurnCommentButton turnKey={item.id} />
                </span>
              ) : undefined
            }
          />
          <TurnCommentList turnKey={item.id} />
        </>
      )
    default:
      return null
  }
})

const TurnChanges = memo(function TurnChanges({
  data,
  sessionId,
  turnKey,
  revision,
  runner,
}: {
  data: ChangedFiles
  sessionId: string | null
  turnKey: string
  runner: ReviewRunner
  /** 这一轮的版本（turnRevision）：「全部保留」记下它，断线重连的「继续」又改了文件就重新显示按钮 */
  revision: string
}) {
  const target = useMemo(() => (sessionId ? { sessionId } : undefined), [sessionId])
  // 分组时每组多一行小标题
  const style = useMemo(
    () =>
      placeholder(
        changesHeight(data.groups ? data.groups.reduce((n, g) => n + g.files.length + 1, 0) : data.files.length),
      ),
    [data],
  )
  // 「审查」：在右侧「产物」里打开这一轮的改动（docs/ui/conversation-ux.md §2.1）
  const review = useMemo(
    () => (sessionId ? () => reviewTurn(sessionId, turnKey === 'start' ? null : turnKey) : undefined),
    [sessionId, turnKey],
  )
  const keepAll = useMemo(
    () => (sessionId ? () => markTurnReviewed(sessionId, turnKey, revision) : undefined),
    [sessionId, turnKey, revision],
  )
  // 点过「全部保留」后按钮收起
  const kept = useTurnReviewed(sessionId, turnKey, revision)
  // 撤回 / 恢复这一轮的文件（docs/ui/undo-changes.md §3）
  const { undo, dialog } = useTurnUndo(turnKey)
  // AI 审查：审过了就不再显示按钮（卡片里有「换个模型复审」）
  const aiState = useTurnReview(sessionId, turnKey)
  const aiReview = useMemo(
    () =>
      sessionId && !aiState.review
        ? { onClick: () => runner.run(turnKey, data), running: aiState.running === 'review' }
        : null,
    [sessionId, aiState.review, aiState.running, runner, turnKey, data],
  )
  return (
    <>
      <ChangedFilesCard
        className="conversation-message"
        data={data}
        target={target}
        style={style}
        onReview={review}
        onKeepAll={kept ? undefined : keepAll}
        undo={undo}
        aiReview={aiReview}
      />
      {sessionId && <ReviewCard sessionId={sessionId} turnKey={turnKey} data={data} target={target} runner={runner} />}
      {dialog}
    </>
  )
})

/**
 * 执行块：里面的条目对象都没变（流式输出时只有最后一轮在变）就不重新渲染。
 * render 每次都是新函数，不比较；里面的显示只依赖条目和搜索高亮
 */
const ProcessBlock = memo(
  function ProcessBlock({
    foldKey,
    items,
    running,
    latest,
    toggled,
    onToggle,
    mode,
    group,
    render,
  }: {
    foldKey: string
    items: Item[]
    running: boolean
    latest: boolean
    /** 「执行」展开状态（null：没点过）；放在外面是因为运行中底部的状态行也能展开它 */
    toggled: boolean | null
    onToggle: (key: string, open: boolean) => void
    /** 查看模式：要进 memo 比较，否则切模式不重画（docs/ui/view-mode.md §7） */
    mode: ViewMode
    /** 穿插显示的一组（ProcessGroup），不是整轮的「执行」 */
    group: boolean
    highlight: string | null
    render: (items: Item[]) => ReactNode
  }) {
    const toggle = useCallback((open: boolean) => onToggle(foldKey, open), [onToggle, foldKey])
    // 没画过时的占位高度要按展开 / 收起算：详细模式默认展开，按收起的一行估会让滚动时总高度不停变、滑块乱跳
    const open = toggled ?? processOpenByDefault(mode)
    // 按模式估（§13 D）：详细模式的思考、输出展开
    const style = useMemo(() => placeholder(processHeight(items, open, running, mode)), [items, open, running, mode])
    return (
      <div className="conversation-message" style={style}>
        {group ? (
          <ProcessGroup items={items} running={running} toggled={toggled} onToggle={toggle} render={render} />
        ) : (
          <TurnProcess
            items={items}
            running={running}
            latest={latest}
            toggled={toggled}
            onToggle={toggle}
            render={render}
          />
        )}
      </div>
    )
  },
  (a, b) =>
    a.running === b.running &&
    a.latest === b.latest &&
    a.toggled === b.toggled &&
    a.onToggle === b.onToggle &&
    a.mode === b.mode &&
    a.group === b.group &&
    a.highlight === b.highlight &&
    sameItems(a.items, b.items),
)

/**
 * 切模式后找回记下的那条：还在就是它；被收起了就找收起它的那一行（data-fold-items 里有它）；
 * 都没有（记下的行消失了）就找文档里排在它后面的第一条
 */
function modeAnchor(root: HTMLElement, id: string): HTMLElement | null {
  const own = root.querySelector<HTMLElement>(`[data-search-item="${CSS.escape(id)}"]`)
  if (own && own.getClientRects().length) return own
  for (const fold of root.querySelectorAll<HTMLElement>('[data-fold-items]'))
    if (fold.dataset.foldItems!.split(' ').includes(id)) return fold
  return own
}

const NO_ITEMS: Item[] = []
const NO_FOLD: FoldPoint = { before: null, compaction: null }
// 带会话 id：切换会话时这个组件不一定重新挂载，上一个会话点开的不能带到这个会话
const foldKeyOf = (sessionId: string | null, e: Extract<FoldEntry, { type: 'fold' }>): string =>
  `auto-${sessionId}-${e.kind}`

/** 自动收起点开的：新一轮开始时全部收（只去掉「点开过」，极简模式回到它默认的摊开）；压缩完成时只收合成的那几行 */
function closeFolds(folds: Record<string, boolean>, all: boolean): Record<string, boolean> {
  const kept = Object.entries(folds).filter(([key, open]) => !open || !(all || key.startsWith('auto-')))
  return kept.length === Object.keys(folds).length ? folds : Object.fromEntries(kept)
}

interface TranscriptProps {
  snapshot: SessionSnapshot | null
  header?: ReactNode
  /** 对话末尾（最后一轮后面）：极简模式下运行中的计划（InlinePlan） */
  footer?: ReactNode
  /** 放在某条条目前面的分隔（开分支的会话：「分支从这里开始」，docs/ui/branch-merge.md §4） */
  divider?: { beforeItemId: string; node: ReactNode } | null
}

// 自动复审、端口发现和导入同步继续运行，历史正文等切回来再追上最新快照。
export function LiveTranscript(props: TranscriptProps) {
  const visible = useSessionVisible()
  const { snapshot } = props
  const sessionId = snapshot?.record.id ?? null
  const items = snapshot?.items ?? NO_ITEMS
  const reviewRunner = useReviewRunner(sessionId, items, !!snapshot && snapshot.state !== 'idle')
  usePublishPorts(sessionId, items)
  const terminalLive = useNativeCheck(
    sessionId,
    !!snapshot &&
      !snapshot.record.imported?.forked &&
      (!!snapshot.record.imported || !!snapshot.record.engineSessionId),
  )
  return <TranscriptBody {...props} visible={visible} reviewRunner={reviewRunner} terminalLive={terminalLive} />
}

const TranscriptBody = memo(TranscriptContent, (prev, next) => {
  if (next.visible || prev.visible) return false
  // 重试卡有到点补发的动作，队列和运行状态变化必须立即送达。
  const a = prev.snapshot,
    b = next.snapshot
  return (
    a?.record === b?.record &&
    a?.state === b?.state &&
    a?.turnId === b?.turnId &&
    a?.queue === b?.queue &&
    a?.pending === b?.pending
  )
})

function TranscriptContent({
  snapshot,
  header,
  footer,
  divider,
  visible,
  reviewRunner,
  terminalLive,
}: TranscriptProps & { visible: boolean; reviewRunner: ReviewRunner; terminalLive: boolean }) {
  useI18n()
  // 限流说明里写自定义接口的名字
  const providerList = useProviders().providers
  const scroller = useRef<HTMLDivElement>(null)
  const stream = useRef<HTMLDivElement>(null)
  // stick：新内容到达时滚到底；detached：搜索跳转后暂时不按位置重新判断 stick，直到用户自己滚动或操作
  const stick = useRef(true)
  const detached = useRef(false)
  const restoreFrame = useRef(0)
  // 回到最新（docs/ui/conversation-ux.md §2.4）：away 离开了底部，unseen 离开后又来了新内容
  const [away, setAway] = useState(false)
  const [unseen, setUnseen] = useState(false)
  // 最近一次在对话里点或按键的时间：之后很短时间内对话流变高（例如展开工具输出）不跟到底
  const lastInteract = useRef(0)
  // 点「回到最新」后的平滑滚动期间，不按中途位置改 stick
  const jumping = useRef(false)
  // 正在进行的「回到最新」滑动的取消函数（glide.ts）；结束、被打断、切换会话、卸载时清掉
  const glide = useRef<(() => void) | null>(null)
  // released：用户自己往上滚了（滚轮、触控板、按键、拖滚动条）。一往上就不再跟到底，哪怕还在离底部 80px 以内——
  // 否则 AI 输出时每一格滚轮还没滚出 80px 就被新内容拽回底部，表现成「滑不上去」。
  // 用户往下滚回底部附近、点「回到最新」、切换会话时才恢复
  const released = useRef(false)
  const lastPos = useRef<ScrollPos | null>(null)
  const release = (): void => {
    released.current = true
    stick.current = false
  }
  // 元素外发起的滚动（搜索跳转、显示更早、轮次条拖动 / 点击 / 跳转）：先打断「回到最新」的滑动，
  // 不然它会继续往底部推、最后还强行写到底。先于下面改 stick，打断回调里的重算才不会盖掉它
  const cancelGlide = useCallback(() => glide.current?.(), [])
  const detachForSearch = useCallback(() => {
    cancelAnimationFrame(restoreFrame.current)
    cancelGlide()
    stick.current = false
    detached.current = true
  }, [cancelGlide])
  const highlight = useItemLocation(snapshot?.record.id ?? null, scroller, visible && !!snapshot, detachForSearch)
  const running = !!snapshot && snapshot.state !== 'idle'
  const items = snapshot?.items ?? NO_ITEMS
  // 轮次跳转条（docs/ui/turn-rail.md）
  const showTurns = useTurnRailOn()
  const sessionId = snapshot?.record.id ?? null
  const importedEngine = loadingImportedEngine(snapshot?.record)

  // 长对话只显示最近几轮（docs/ui/turn-rail.md §9）：win.hidden 是从头隐藏了几轮。
  // 打开这个会话时按设置算一次，之后变少（点「显示更早的」、跳转到隐藏的内容）；新的轮次往后加不会把已显示的藏回去，
  // 只有新一轮开始、用户停在底部时才收回（见下面 reclaimHidden 的 effect，A7）
  const windowSize = useTranscriptWindowSize()
  const [win, setWin] = useState<{ sessionId: string | null; hidden: number } | null>(null)
  const { starts, ends, repeats, revisions } = useMemo(
    () => (reuseHistory ? transcriptHistory(items) : buildHistory(items)),
    [items],
  )
  // 标签卸载过再挂载：沿用卸载前显示的轮数（transcriptPlaces.ts）；轻量模式下最多只显示设置的轮数
  const capped = useLightweight()
  const saved = placeOf(sessionId)
  const wanted =
    snapshot && snapshot.items.length > 0
      ? restoredHidden(
          saved?.hidden ?? null,
          initialHidden(starts.length, windowSize),
          windowSize,
          capped,
          saved?.atBottom ?? false,
        )
      : 0
  const opened = !!win && win.sessionId === sessionId
  if (snapshot && snapshot.items.length > 0 && !opened) setWin({ sessionId, hidden: wanted })
  const hidden = opened && windowSize !== null ? win.hidden : opened ? 0 : wanted
  const hiddenTurns = hiddenCount(starts.length, hidden)
  // 卸载前的位置：不能卸载时再读 DOM（标签已经隐藏），所以滚动停下后记锚点，卸载时只写最后记下的
  const placeRef = useRef<
    { sessionId: string | null; hidden: number; atBottom: boolean } & Pick<TranscriptPlace, 'anchor' | 'scrollTop'>
  >({
    sessionId: null,
    hidden: 0,
    atBottom: true,
    anchor: null,
    scrollTop: 0,
  })
  const shownTurns = useRef(0)
  shownTurns.current = Math.max(0, starts.length - hiddenTurns)
  // 内容还没到（快照在拉）时 hidden 只是占位的 0：沿用已保存的位置，等内容到了再更新，免得此时切走把它覆盖掉
  if (placeRef.current.sessionId !== sessionId)
    placeRef.current = {
      atBottom: true,
      anchor: null,
      scrollTop: 0,
      ...saved,
      hidden: saved?.hidden ?? hidden,
      sessionId,
    }
  if (opened) placeRef.current.hidden = hidden
  const placeTimer = useRef<number>(0)
  const firstShown = startIndex(starts, hidden)
  const shownItems = useMemo(() => (firstShown > 0 ? items.slice(firstShown) : items), [items, firstShown])
  // 旧的轮次、压缩前的对话收成一行（docs/ui/auto-fold.md §4、§5）：收到哪里只在下面的 effect 里挪，用户往上翻着时不动
  const wantedFold = useMemo(() => foldPoint(shownItems), [shownItems])
  const [foldAt, setFoldAt] = useState<{ sessionId: string | null; point: FoldPoint } | null>(null)
  if (snapshot && snapshot.items.length > 0 && foldAt?.sessionId !== sessionId)
    setFoldAt({ sessionId, point: wantedFold })
  const olderOff = useOlderFoldOff()
  const foldPointNow = foldAt?.sessionId === sessionId ? foldAt.point : NO_FOLD
  const foldedPoint = useMemo(
    () => (olderOff ? { ...foldPointNow, before: null } : foldPointNow),
    [olderOff, foldPointNow],
  )
  // 轮次只取决于用户消息，流式输出时每个快照都重新算一份；(id, n, preview) 没变就沿用上一份的引用，
  // TurnRail 里依赖 turns 的 effect 才不会每帧重跑（A6）
  const lastTurns = useRef<Turn[]>([])
  const turns = useMemo(() => {
    const list = turnsOf(shownItems)
    return (lastTurns.current = reuseTurns(
      lastTurns.current,
      hiddenTurns > 0 ? list.map(t => ({ ...t, n: t.n + hiddenTurns })) : list,
    ))
  }, [shownItems, hiddenTurns])
  // 子智能体显示成小框，还是展开在执行里（docs/ui/subagent-box.md）
  const subagents = useSubagentView()
  const minimal = useMinimal()
  const viewMode = useViewMode()
  const changesCache = useRef<{ sessionId: string | null; map: ChangesCache }>({ sessionId: null, map: new Map() })
  // 断线自动重连：自动发的「继续」显示成一行小字，接着重连了的那几次断线报错不显示
  const pendingReconnect = !!snapshot?.queue.some(isReconnecting)
  const reconnects = useMemo(() => reconnectView(shownItems, pendingReconnect), [shownItems, pendingReconnect])
  // 聊天模式或 Claude Code 风格：中间的回复直接显示，两段回复之间的过程各收成一行
  const processStyle = useProcessStyle()
  const interleave = viewMode.mode === 'chat' || processStyle === 'claude'
  const blocks = useMemo(() => {
    if (changesCache.current.sessionId !== sessionId) changesCache.current = { sessionId, map: new Map() }
    return toBlocks(reconnects.items, running, changesCache.current.map, { subagents, interleave })
  }, [reconnects, running, sessionId, subagents, interleave])
  // 每轮统计行对应的回复：和显示在外面的「最后的回复」是同一段（中间穿插工具调用的过渡话不算）
  const replies = useMemo(() => turnReplies(reconnects.items, { subagents }), [reconnects, subagents])
  // 子智能体要批准时，它的小框写「等你批准」
  const pending = snapshot?.pending
  const approving = useMemo(
    () => (subagents === 'box' && pending?.length ? approvalWaiting(shownItems, pending) : null),
    [subagents, shownItems, pending],
  )

  // 小框模式下子智能体自己的工具调用不显示，判断「最后一条」和底部状态行写什么时都要跳过
  const last = lastVisible(items, subagents === 'box')
  // 正在压缩时压缩条自己带计时，不再叠一行状态
  const compacting = last?.kind === 'compaction' && last.status === 'running'
  // 进行中的压缩那一行要的会话状态（网关进度、重试等待、中断这一轮）；条目列表是 memo 的，经 context 传过去
  const compactionRecord = snapshot?.record
  const compactionExecution = snapshot?.execution
  const compactionTurn = snapshot?.turnId ?? null
  const compactionProgress = snapshot?.compaction ?? null
  const compactionRetry = snapshot?.retry ?? null
  const compactionLive = useMemo<CompactionLive | null>(() => {
    if (!compactionRecord) return null
    const source = compactionExecution ?? compactionRecord
    return {
      sessionId: compactionRecord.id,
      turnId: compactionTurn,
      progress: compactionProgress,
      retry: compactionRetry,
      gateway: (compactionExecution?.engine ?? compactionRecord.engine) === 'claude' && viaGateway(source),
    }
  }, [compactionRecord, compactionExecution, compactionTurn, compactionProgress, compactionRetry])
  // 运行中底部一直有一行状态；等你批准 / 回答时（state 为 waiting）不显示，
  // 免得一边写「正在……」一边在等你，批准卡片自己就是提示。
  // 状态行显示时它独占「在动」：上面还在跑的行（工具、思考、子智能体小框）不再脉冲 / 闪光 / 自己计时（liveOwner.ts）
  const showLive = snapshot?.state === 'running' && !compacting
  // 「执行」块的展开状态：状态行末尾的 › 展开的就是最后一个还在运行的执行块
  const [folds, setFolds] = useState<Record<string, boolean>>({})
  const setFold = useCallback(
    (key: string, open: boolean) => setFolds(prev => (prev[key] === open ? prev : { ...prev, [key]: open })),
    [],
  )
  const entries = useMemo(() => foldBlocks(blocks, foldedPoint), [blocks, foldedPoint])
  // 最后一轮从哪个块开始：它的执行块按计划分步时直接列出每一步（TurnProcess 的 latest）
  const latestFrom = useMemo(
    () =>
      blocks.findLastIndex(
        b =>
          b.type === 'item' && b.item.kind === 'user' && b.item.mode !== 'guidance' && b.item.reconnect === undefined,
      ),
    [blocks],
  )
  const closedFolds = useMemo(
    () => entries.flatMap(e => (e.type === 'fold' && !folds[foldKeyOf(sessionId, e)] ? [e] : [])),
    [entries, folds, sessionId],
  )
  const beforeTurnJump = (id: string): void => {
    detachForSearch()
    const fold = closedFolds.find(e => e.turns.some(turn => turn.id === id))
    if (fold) setFold(foldKeyOf(sessionId, fold), true)
  }
  const liveBlock = useMemo(() => {
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i]
      if (b.type === 'process' && b.running) return b
    }
    return null
  }, [blocks])
  const liveProcess = liveBlock?.key ?? null
  const liveOpen = !!liveBlock && (folds[liveBlock.key] ?? processOpenByDefault(viewMode.mode))
  // 进度行上的改动（docs/ui/changes-bar.md）；有进度行时「回到最新」浮在它上面
  const changes = useRunningChanges(items, running)
  const liveRow = showLive || !!changes
  // 点击算刚操作过，不清掉就不跟（followResize）
  const followBottom = (): void => {
    stick.current = true
    released.current = false
    detached.current = false
    lastInteract.current = 0
  }
  const liveFold =
    liveProcess !== null
      ? {
          open: liveOpen,
          toggle: () => {
            // 状态行在最下面，展开的内容在它上面：要跟到底，不然它被推出屏幕
            if (!liveOpen) followBottom()
            setFold(liveProcess, !liveOpen)
          },
        }
      : null
  // 空闲时直接发送的消息在引擎启动期间先显示在对话里（不是排队），开始执行后由正式的用户消息替换
  const queue = snapshot?.queue
  const paused = snapshot?.queuePaused
  const starting = useMemo(() => queue?.filter(q => isStarting(q, !!paused)) ?? [], [queue, paused])

  // 最近一轮（最后一条用户消息之后）的最后一条错误：给一键按钮（docs/ui/source-switch.md §3.5）
  let actionNoticeId: string | null = null
  let turnStart: number | null = null
  if (!running) {
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]
      if (it.kind === 'user') break
      if (it.kind === 'notice' && it.level === 'error') {
        actionNoticeId = it.id
        break
      }
    }
    // 「查看日志」从这一轮的用户消息时间筛起（docs/ui/logging.md §3.2）
    if (actionNoticeId)
      for (let i = items.length - 1; i >= 0; i--) {
        const it = items[i]
        if (it.kind === 'user' && it.mode !== 'guidance') {
          turnStart = it.createdAt
          break
        }
      }
  }

  useLayoutEffect(() => {
    const el = scroller.current
    // 「回到最新」滑动期间不在这里直接贴到底：那会把滑动变成一步到位，glide 还会把它当外部写入；让 glide 每帧追
    if (visible && el && stick.current && !jumping.current) followToEnd(el)
    // followToEnd 只读 ref、调 setState，每次渲染新建也不影响
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocks, entries, showLive, starting.length, visible])

  // 贴底之后再量新消息与输入区的距离。
  useEnterNewItems(stream, snapshot, starting)

  // 显示更早的一批：补出来的内容在上面，屏幕上正在看的位置不动。
  // 记下补之前最上面那条可见条目的位置，补完在布局阶段把滚动位置加上它挪动的距离（不依赖浏览器自己的滚动锚定）
  const keepPlace = useRef<{ el: HTMLElement; top: number } | null>(null)
  const showEarlier = (step: number | null): void => {
    const el = scroller.current
    if (!el || hidden <= 0) return
    const next = revealEarlier(hidden, step)
    if (next === hidden) return
    const box = el.getBoundingClientRect()
    for (const row of el.querySelectorAll<HTMLElement>('[data-search-item]')) {
      const rect = row.getBoundingClientRect()
      if (rect.bottom > box.top + 1) {
        keepPlace.current = { el: row, top: rect.top - box.top }
        break
      }
    }
    // 先不贴底：补出来的内容会让对话流变高，不能被当成新内容又拽回底部
    detachForSearch()
    setWin({ sessionId, hidden: next })
    // 补出来的轮次会并进收起的那一行：一起点开，不然点了像没反应
    closedFolds.forEach(e => setFold(foldKeyOf(sessionId, e), true))
  }
  useLayoutEffect(() => {
    const place = keepPlace.current
    const el = scroller.current
    if (!place || !el) return
    keepPlace.current = null
    if (place.el.isConnected)
      el.scrollTop += place.el.getBoundingClientRect().top - el.getBoundingClientRect().top - place.top
  }, [firstShown])

  // 切查看模式（docs/ui/view-mode.md §4）：切之前记下屏幕最上面那条，切之后放回原位；点过的「执行」回到模式默认
  const modePlace = useRef<{ id: string; top: number } | null>(null)
  useEffect(
    () =>
      onBeforeViewModeChange(() => {
        const el = scroller.current
        if (!el || stick.current) return
        const box = el.getBoundingClientRect()
        for (const row of el.querySelectorAll<HTMLElement>('[data-search-item]')) {
          const rect = row.getBoundingClientRect()
          if (rect.bottom > box.top + 1) {
            modePlace.current = { id: row.dataset.searchItem!, top: rect.top - box.top }
            break
          }
        }
      }),
    [],
  )
  // 渲染时比较上一次的代数（React 文档里「随 props 调整 state」的写法），提交前就清掉，位置恢复量的是新布局
  const [modeGen, setModeGen] = useState(viewMode.gen)
  if (modeGen !== viewMode.gen) {
    setModeGen(viewMode.gen)
    // 自动收起行（auto-）不动，它不是这次模式里点出来的
    const kept = Object.entries(folds).filter(([key]) => key.startsWith('auto-'))
    if (kept.length !== Object.keys(folds).length) setFolds(Object.fromEntries(kept))
  }
  useLayoutEffect(() => {
    const place = modePlace.current
    const el = scroller.current
    modePlace.current = null
    if (!place || !el) return
    const target = modeAnchor(el, place.id)
    if (!target) return
    const box = el.getBoundingClientRect()
    el.scrollTop += target.getBoundingClientRect().top - box.top - place.top
    // 半露的长输出收成一行时会被顶到屏幕外：至少露出 24px
    const bottom = target.getBoundingClientRect().bottom - box.top
    if (bottom < 24) el.scrollTop -= 24 - bottom
  }, [viewMode.gen, viewMode.foldFailures])

  // 要跳到的条目在隐藏的部分（全局搜索、从别处打开对话并定位）：先展开到它所在那一轮，再由 useItemLocation 找它
  const navigation = useItemNavigation()
  useLayoutEffect(() => {
    if (!visible || !navigation || navigation.sessionId !== sessionId || !snapshot || hidden <= 0) return
    const next = revealFor(snapshot.items, starts, hidden, navigation.itemId)
    if (next === hidden) return
    detachForSearch()
    setWin({ sessionId, hidden: next })
  }, [visible, navigation, sessionId, snapshot, starts, hidden, detachForSearch])

  // 对话内搜索等程序滚动之前会先发 DETACH_EVENT：和搜索跳转一样暂时不贴底
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    el.addEventListener(DETACH_EVENT, detachForSearch)
    return () => el.removeEventListener(DETACH_EVENT, detachForSearch)
  }, [detachForSearch])

  // 切换会话时回到底部
  useLayoutEffect(() => {
    // 先打断旧会话的滑动（它的回调会按位置重算 stick），再置位
    glide.current?.()
    stick.current = true
    released.current = false
    lastPos.current = null
    detached.current = false
    jumping.current = false
    setAway(false)
    setUnseen(false)
  }, [snapshot?.record.id])

  // 标签卸载后重新挂载：第一次拿到这个会话的内容时，不在底部的回到卸载前的位置（在底部的照旧贴底）。
  // 要排在上面「贴底」和「切换会话」两个 effect 后面；正在有搜索跳转时让跳转优先
  const restoredFor = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (!opened || !sessionId || restoredFor.current === sessionId) return
    restoredFor.current = sessionId
    const place = placeOf(sessionId),
      el = scroller.current
    if (!place || place.atBottom || !el || navigation?.sessionId === sessionId) return
    const align = scrollToPlace(el, place, sessionId)
    stick.current = false
    released.current = true
    setAway(true)
    if (!visible || !align) return
    // 跳过首帧估高，下一帧只校准一次。期间操作、导航、隐藏或卸载就取消。
    restoreFrame.current = requestAnimationFrame(() => {
      restoreFrame.current = requestAnimationFrame(() => {
        if (!stick.current && released.current && !detached.current && !jumping.current) align()
      })
    })
    return () => cancelAnimationFrame(restoreFrame.current)
  }, [opened, sessionId, navigation, visible])

  // 隐藏期间正文未排版。只恢复已停稳的位置，刚滚动过还没记锚点时保留浏览器的当前位置。
  const wasHidden = useRef(false)
  useLayoutEffect(() => {
    if (!visible) {
      wasHidden.current = true
      return
    }
    if (!wasHidden.current) return
    wasHidden.current = false
    const el = scroller.current,
      place = placeRef.current
    if (
      el &&
      !stick.current &&
      place.anchor &&
      navigation?.sessionId !== sessionId &&
      Math.abs(el.scrollTop - place.scrollTop) < 1
    )
      scrollToPlace(el, place)
  }, [visible, navigation, sessionId])

  // 新一轮开始、用户停在底部时把窗口收回（A7，D121）：点过「显示全部 / 显示更早的」、搜索跳转展开过的部分不会一直挂在 DOM 上。
  // 只在轮数增加的那一次判断，不用计时器：用户往上翻（released）、搜索跳转 / 回到最新的滑动中、对话内搜索开着时绝不收回，
  // 错过了就等下一轮。收回的是上面很远处的内容，用户在底部，位置不受影响（对话流变矮不算往上滚，见 scrolledUp）
  // 自动收起（docs/ui/auto-fold.md §2、§4、§5）走同一个判断：新一轮开始时收起点开的、挪收起点；压缩完成时只挪收起点。错过了同样等下一轮
  const startsSeen = useRef<{ sessionId: string | null; count: number; compaction: string | null }>({
    sessionId: null,
    count: 0,
    compaction: null,
  })
  useLayoutEffect(() => {
    const seen = startsSeen.current
    startsSeen.current = { sessionId, count: starts.length, compaction: wantedFold.compaction }
    if (!opened || seen.sessionId !== sessionId) return
    const newTurn = starts.length > seen.count
    if (!newTurn && wantedFold.compaction === seen.compaction) return
    if (!stick.current || released.current || detached.current || jumping.current || navigation) return
    if (scroller.current?.closest('.conversation-view')?.querySelector('[data-conversation-find]')) return
    setFolds(prev => closeFolds(prev, newTurn))
    setFoldAt(prev => (prev && samePoint(prev.point, wantedFold) ? prev : { sessionId, point: wantedFold }))
    if (!newTurn) return
    const next = reclaimHidden(starts.length, hidden, windowSize)
    if (next === null) return
    placeRef.current.hidden = next
    setWin({ sessionId, hidden: next })
  }, [starts.length, wantedFold, opened, sessionId, hidden, windowSize, navigation])

  // 卸载时把最后记下的位置写进去；挂着期间登记给内存遥测
  useEffect(() => {
    const unregister = registerTranscriptView(() => shownTurns.current)
    return () => {
      unregister()
      glide.current?.()
      window.clearTimeout(placeTimer.current)
      const last = placeRef.current
      if (last.sessionId) savePlace(last.sessionId, last)
    }
  }, [])

  // 离开底部期间条目增加或最后一条变长：「回到最新」变成「新内容」
  const mark = contentMark(items)
  const seenMark = useRef(mark)
  useEffect(() => {
    if (seenMark.current === mark) return
    seenMark.current = mark
    if (!stick.current) setUnseen(true)
  }, [mark])

  // 对话流高度变了（公式加载完、图片解码、输入框变高）：贴底时跟到底。
  // 用户刚点过或按过键（多半是展开了什么）就不跟，按实际位置重新判断，之后的新内容也不会把展开的内容顶上去
  useEffect(() => {
    const el = scroller.current,
      content = stream.current
    if (!visible || !el || !content || typeof ResizeObserver === 'undefined') return
    let width = content.offsetWidth
    const observer = new ResizeObserver(() => {
      const rewrapped = content.offsetWidth !== width && content.offsetWidth > 0
      width = content.offsetWidth
      if (jumping.current) return
      const next = afterResize(
        el,
        stick.current,
        detached.current || released.current,
        lastInteract.current,
        performance.now(),
      )
      if (next.follow) {
        followToEnd(el)
        return
      }
      // 列宽变了、文字重新折行（调整窗口或分屏宽度）：改 max-width、margin 时浏览器不做滚动锚定，往上翻着看的按记下的锚点放回原位。
      // 没离开底部的不放：往上挪一下会被当成用户自己往上滚，不再跟到底
      if (rewrapped && !stick.current && placeRef.current.anchor) scrollToPlace(el, placeRef.current)
      stick.current = next.stick
      setAway(next.away)
      if (!next.away) setUnseen(false)
    })
    observer.observe(content)
    observer.observe(el)
    return () => observer.disconnect()
    // followToEnd 只读 ref、调 setState，用第一次渲染的那个就行
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible])

  /** 滑动结束：「回到最新」和输出时的跟随共用 */
  function glideEnded(el: HTMLDivElement, reason: GlideEnd): void {
    glide.current = null
    jumping.current = false
    // 被打断：位置交给用户，按实际位置重算贴底和按钮（不然预先置的 stick 会让下一段流式内容又拽回底部）
    if (reason !== 'done') {
      const next = afterGlideCancel(el, stick.current, detached.current, released.current)
      stick.current = next.stick
      setAway(next.away)
      if (!next.away) setUnseen(false)
      return
    }
    // 滑动期间又来了内容：补到真正的底部
    if (stick.current) el.scrollTop = el.scrollHeight
    const near = nearBottom(el)
    setAway(!near)
    if (near) setUnseen(false)
  }

  /**
   * 输出时跟到底（docs/ui/motion-v2.md §4）：差得不多时用和「回到最新」同一个缓动追上去，不一下跳到底。
   * 动画关了、窗口在后台、差得多（到了贴底阈值 STICK_PX：一次来一大段、刚打开）、或只差一点点：直接贴底。
   * 只在贴底范围里滑：滑动中被点按、按键打断时按位置重算贴底，还在范围里就不会因此松开（以前点一下不影响跟随）。已经在滑就让它每帧追
   */
  function followToEnd(el: HTMLDivElement): void {
    if (jumping.current) return
    const gap = el.scrollHeight - el.clientHeight - el.scrollTop
    if (gap <= 2 || gap >= STICK_PX || document.hidden || !motionEnabled()) {
      el.scrollTop = el.scrollHeight
      return
    }
    jumping.current = true
    const cancel = glideToEnd(el, { motion: true, onEnd: reason => glideEnded(el, reason) })
    glide.current = jumping.current ? cancel : null
  }

  const jumpToLatest = (): void => {
    const el = scroller.current
    if (!el) return
    // 上一次滑动还没结束就先打断（它的结束回调会清 jumping、按位置重算 stick，所以要在置位之前）
    glide.current?.()
    stick.current = true
    released.current = false
    detached.current = false
    setUnseen(false)
    jumping.current = true
    // 滑动交给 glide.ts：每帧按当前高度重算终点，离得远先跳到离底 1.5 屏处再缓动；动画关了直接到底。
    // jumping 在它的结束 / 打断回调里清掉（不等 scrollend，那个事件可能永远不来），glide 自带超时保险
    const cancel = glideToEnd(el, {
      motion: motionEnabled(),
      onEnd: reason => glideEnded(el, reason),
    })
    // 动画关了时 onEnd 在 glideToEnd 里已同步调用过（jumping 已清），没有可取消的滑动
    glide.current = jumping.current ? cancel : null
  }

  // 用户自己滚动或操作：结束搜索跳转后的暂停和「回到最新」的平滑滚动
  const resume = (): void => {
    cancelAnimationFrame(restoreFrame.current)
    detached.current = false
    jumping.current = false
  }

  // 一个显示块；nested：在执行块里面（外面已经有左边线，工具组不再画）
  const renderBlock = (b: Block, i: number, nested = false): ReactNode => {
    if (b.type === 'process')
      return (
        <ProcessBlock
          // 切模式换一个新元素：上一档记住的真实高度（contain-intrinsic-size 的 auto）不带过来（§13 D）
          key={`${b.key}-${viewMode.gen}`}
          foldKey={b.key}
          items={b.items}
          running={b.running}
          latest={blocks.indexOf(b) > latestFrom}
          toggled={folds[b.key] ?? null}
          onToggle={setFold}
          mode={viewMode.mode}
          group={interleave}
          highlight={highlight}
          render={list => innerBlocks(list).map((inner, j) => renderBlock(inner, j, true))}
        />
      )

    if (b.type === 'tools') {
      return (
        <div
          key={b.key}
          className={cn('conversation-message flex flex-col', !nested && 'border-l border-line pl-1.5')}
          style={placeholder(toolsHeight(b.items.length))}
        >
          {b.items.map(it => (
            <div
              key={it.id}
              data-search-item={it.id}
              style={nested ? placeholder(rowHeight(it, viewMode.mode)) : undefined}
              className={highlight === it.id ? 'search-hit' : undefined}
            >
              <ToolItemRow item={it} />
            </div>
          ))}
        </div>
      )
    }
    if (b.type === 'changes')
      return (
        <TurnChanges
          key={b.key}
          data={b.data}
          sessionId={sessionId}
          turnKey={b.turnKey}
          revision={revisions.get(b.turnKey) ?? ''}
          runner={reviewRunner}
        />
      )
    // 统计关闭时 TurnStats 不产生 DOM，避免外层空块在 flex 列表里留下间距。
    if (b.item.kind === 'turn_stats')
      return (
        <ItemView
          key={b.item.id}
          item={b.item}
          reply={replies.get(b.item.id)}
          endedAt={ends.get(b.item.id)}
          hideModel={repeats.has(b.item.id)}
        />
      )
    // 被小框隔开、单独剩下的待办：分过步、全部做完就不再占一行（docs/ui/chat-transcript-polish.md E，执行块里的在 TurnProcess 处理）
    if (!nested && !minimal && finishedStagedTodo(b.item)) return null
    const isUser = b.item.kind === 'user' && !b.item.reconnect
    const item = b.item
    if (item.kind === 'notice' && item.level === 'error' && snapshot) {
      // 上游限流（429）：换成说明，原文收进「详情」（docs/ui/upstream-429.md §2）
      const limited = isRateLimited(item.text, item.error)
        ? rateLimitNotice(
            item.text,
            item.detail,
            rateLimitSource(snapshot.record, id => providerList.find(p => p.id === id)?.name),
          )
        : null
      const text = limited?.text ?? platformNoticeText(snapshot.record, item.text)
      return (
        <div
          key={item.id}
          data-search-item={item.id}
          style={placeholder(errorNoticeHeight(item.id === actionNoticeId))}
          className={['conversation-message', highlight === item.id ? 'search-hit' : ''].join(' ')}
        >
          <NoticeRow
            item={text === item.text ? item : { ...item, text, ...(limited ? { detail: limited.detail } : {}) }}
          />
          {item.id === actionNoticeId && (
            <NoticeActions
              record={snapshot.record}
              text={item.text}
              error={item.error}
              turnStart={turnStart}
              retry={snapshot.queue.length === 0}
              compact={!!snapshot.flags.compactAvailable}
            />
          )}
        </div>
      )
    }
    // 合并回来的分支（docs/ui/branch-merge.md §5.2）
    if (item.kind === 'notice' && item.merge)
      return (
        <div
          key={item.id}
          data-search-item={item.id}
          className={['conversation-message', highlight === item.id ? 'search-hit' : ''].join(' ')}
        >
          <MergeCard merge={item.merge} />
        </div>
      )
    // 小框（docs/ui/subagent-box.md）：派发子智能体的调用、后台子智能体完成的提示
    const boxed =
      subagents === 'box' && (item.kind === 'tool' ? isSubagentCall(item) : item.kind === 'notice' && !!item.task)
    if (boxed)
      return (
        <div
          key={item.id}
          data-search-item={item.id}
          style={placeholder(SUBAGENT_BOX)}
          className={['conversation-message', highlight === item.id ? 'search-hit' : ''].join(' ')}
        >
          {item.kind === 'tool' && (
            <SubagentDispatchBox item={item} runs={snapshot?.runs} approval={!!approving?.has(item.id)} />
          )}
          {item.kind === 'notice' && item.task && <SubagentCompletionBox task={item.task} runs={snapshot?.runs} />}
        </div>
      )
    return (
      <div
        key={item.id}
        data-search-item={item.id}
        data-current-user={(isUser && b === blocks[latestFrom]) || undefined}
        style={placeholder(nested ? rowHeight(item, viewMode.mode) : estimate(item))}
        className={[
          'group/message',
          isUser ? 'conversation-user-row' : 'conversation-message',
          isUser && i > 0 ? 'mt-4' : '',
          highlight === item.id ? 'search-hit' : '',
        ].join(' ')}
      >
        <ItemView
          item={item}
          sessionId={sessionId}
          visualTables={item.kind === 'assistant' && (item.visualTables ?? snapshot?.record.visualAnswers === true)}
          reconnectFailed={reconnects.failed.has(item.id)}
        />
      </div>
    )
  }

  const renderTop = (b: Block, i: number): ReactNode =>
    divider && b.type === 'item' && b.item.id === divider.beforeItemId ? (
      <Fragment key={`divider-${b.item.id}`}>
        {divider.node}
        {renderBlock(b, i)}
      </Fragment>
    ) : (
      renderBlock(b, i)
    )

  const jump = away && snapshot && <JumpToLatest unseen={unseen} onClick={jumpToLatest} />

  return (
    <ExpandScope.Provider value={snapshot?.record.id ?? null}>
      <CompactionLiveContext.Provider value={compactionLive}>
        <LiveOwnerContext.Provider value={showLive}>
          <RowModeContext.Provider value={viewMode}>
            <div className="relative flex min-h-0 flex-1 flex-col">
              <div
                ref={scroller}
                onScroll={e => {
                  if (!visible) return
                  const el = e.currentTarget
                  const pos = { top: el.scrollTop, height: el.scrollHeight }
                  const prev = lastPos.current
                  const up = scrolledUp(prev, pos)
                  lastPos.current = pos
                  if (jumping.current) return
                  const near = nearBottom(el)
                  // 往上滚了就松开；往下滚回底部附近（或内容变短、底部自己靠过来）才重新贴底
                  if (up) released.current = true
                  else if (near) released.current = false
                  // 重挂时，程序贴底触发的 scroll 送到之前，草稿和正文可能已重新排版。没往上滚就继续跟。
                  if (!detached.current)
                    stick.current = !released.current && followAfterScroll(stick.current, prev, pos, near)
                  setAway(!near)
                  if (near) setUnseen(false)
                  // 滚动停下 200 毫秒后记一次位置（标签已经隐藏就不记，那时量出来的不准）
                  window.clearTimeout(placeTimer.current)
                  placeTimer.current = window.setTimeout(() => {
                    if (el.closest('[aria-hidden="true"]')) return
                    placeRef.current.atBottom = nearBottom(el)
                    placeRef.current.anchor = anchorOf(el)
                    placeRef.current.scrollTop = el.scrollTop
                  }, 200)
                }}
                onWheel={e => {
                  resume()
                  // 往上滚的第一下就松开，不等滚动事件：平滑滚动的前几帧只挪几像素，等它的话新内容已经把位置拽回去了
                  const el = e.currentTarget
                  if (e.deltaY < 0 && el.scrollTop > 0 && !innerCanScrollUp(e.target as Element, el)) release()
                }}
                onTouchMove={resume}
                onPointerDown={() => {
                  resume()
                  lastInteract.current = performance.now()
                }}
                onKeyDown={e => {
                  resume()
                  lastInteract.current = performance.now()
                  const target = e.target as HTMLElement
                  if (scrollUpKey(e) && !target.closest('input, textarea, select, [contenteditable="true"]')) release()
                }}
                data-search-session={snapshot?.record.id}
                data-custom-scrollbar
                data-live={liveRow || undefined}
                className="conversation-scroller selectable min-h-0 flex-1 overflow-y-auto bg-app"
              >
                <div
                  ref={stream}
                  data-conversation-stream
                  className="conversation-inset conversation-reading flex flex-col gap-3 pt-5 pb-6"
                >
                  {!snapshot && (
                    <div className="conversation-message flex items-center gap-2 py-8 text-list text-fg-muted">
                      <Spinner size={14} />
                      {tr('session.live.LiveTranscript.openingConversation')}{' '}
                    </div>
                  )}
                  {header}
                  {hiddenTurns > 0 && (
                    <div
                      data-transcript-hidden
                      data-hidden-turns={hiddenTurns}
                      className="conversation-message flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-line bg-subtle px-3 py-2 text-meta text-fg-muted"
                    >
                      <span className="tabular-nums">{tr('longConversation.hidden', { n: hiddenTurns })}</span>
                      <span className="ml-auto flex items-center gap-1.5">
                        {windowSize !== null && (
                          <button
                            type="button"
                            data-transcript-show-earlier
                            onClick={() => showEarlier(windowSize)}
                            className="press rounded-md px-2 py-1 text-fg-secondary outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-accent"
                          >
                            {tr('longConversation.showEarlier', { n: Math.min(windowSize, hiddenTurns) })}
                          </button>
                        )}
                        <button
                          type="button"
                          data-transcript-show-all
                          onClick={() => showEarlier(null)}
                          className="press rounded-md px-2 py-1 text-fg-secondary outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          {tr('longConversation.showAll')}
                        </button>
                      </span>
                    </div>
                  )}
                  {entries.map(e =>
                    e.type === 'fold' ? (
                      <AutoFoldRow
                        key={foldKeyOf(sessionId, e)}
                        fold={e}
                        open={!!folds[foldKeyOf(sessionId, e)]}
                        onToggle={setFold}
                        foldKey={foldKeyOf(sessionId, e)}
                      >
                        {() => e.blocks.map((b, i) => renderTop(b, i))}
                      </AutoFoldRow>
                    ) : (
                      renderTop(e.block, e.index)
                    ),
                  )}
                  <PortTip />
                  {footer}
                  {starting.map(q => {
                    const item: Extract<Item, { kind: 'user' }> = {
                      kind: 'user',
                      id: q.id,
                      text: q.text,
                      origin: q.origin,
                      attachments: q.attachments,
                      files: q.files,
                      createdAt: q.createdAt,
                    }
                    return (
                      <Fragment key={q.id}>
                        <div
                          data-starting-message={q.id}
                          className={cn('conversation-user-row', blocks.length > 0 && 'mt-4')}
                        >
                          {/* 先为操作栏留出与正式消息相同的位置，启动中不可操作。 */}
                          <UserBubble
                            item={item}
                            actions={
                              <div inert className="invisible shrink-0">
                                <UserMessageActions item={item} />
                              </div>
                            }
                          />
                        </div>
                        <div className="conversation-message fade-in flex h-[30px] items-center text-list text-fg-muted">
                          <WaitingText
                            text={
                              importedEngine
                                ? tr('resume.starting', { engine: RESUME_ENGINE_NAMES[importedEngine] })
                                : tr('session.queue.starting')
                            }
                          />
                        </div>
                      </Fragment>
                    )
                  })}
                  {terminalLive && (
                    <p
                      data-terminal-live
                      className="conversation-message flex items-center gap-2 text-meta text-fg-faint"
                    >
                      <Spinner size={12} />
                      {tr('resume.following')}
                    </p>
                  )}
                  {snapshot && liveRow && (
                    <RunningChangesRow
                      key={`live-${sessionId}`}
                      changes={changes}
                      sessionId={snapshot.record.id}
                      onExpand={() => {
                        // 往上滚着时这一行贴在底部，列表看得到，不把人拽回底部
                        if (scroller.current && nearBottom(scroller.current)) followBottom()
                      }}
                      jump={jump}
                    >
                      {showLive && (
                        <LiveStatusLine
                          items={items}
                          box={subagents === 'box'}
                          turnId={snapshot.turnId}
                          engine={snapshot.record.engine}
                          fold={liveFold}
                        />
                      )}
                    </RunningChangesRow>
                  )}
                </div>
              </div>
              {!liveRow && jump}
              {/* 滚动条和轮次刻度合成一条（docs/ui/turn-rail.md §8）；设置里关掉轮次时只剩滚动条 */}
              {snapshot && (
                <TurnRail
                  turns={turns}
                  scroller={scroller}
                  showTurns={showTurns}
                  onBeforeJump={beforeTurnJump}
                  onGrab={cancelGlide}
                  hiddenTurns={hiddenTurns}
                  onShowEarlier={windowSize !== null ? () => showEarlier(windowSize) : undefined}
                />
              )}
            </div>
          </RowModeContext.Provider>
        </LiveOwnerContext.Provider>
      </CompactionLiveContext.Provider>
    </ExpandScope.Provider>
  )
}
