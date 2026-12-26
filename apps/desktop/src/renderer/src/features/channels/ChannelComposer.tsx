import { useI18n } from '@/i18n/I18nProvider'
import { getLocale, tr, translateMessage } from '../../i18n/core'
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type Ref,
  type RefObject,
} from 'react'
import { ArrowUp, AtSign, CornerUpLeft, ImageIcon, Paperclip, TriangleAlert, X } from 'lucide-react'
import { Button, cn, IconButton, useToast } from '@/ui'
import { useTheme } from '@/features/appearance/ThemeProvider'
import { useThemeArtStyle } from '@/features/appearance/customTheme'
import { CARD_STYLE } from '@/features/session/Composer'
import { composerDraft, useComposerDraft } from '@/features/engine/drafts'
import { isDemo } from '@/data'
import type { Channel, ChannelMember } from '@/data/types'
import type { ChannelAttachments, ChannelRoute, ChannelRoutePick, TeamRole } from '../../../../shared/types/channels'
import { ImageAttachments } from '@/features/session/attachments/ImageAttachments'
import { FileAttachments } from '@/features/session/attachments/FileAttachments'
import { transferFiles, useChannelAttachments } from './useChannelAttachments'
import { MemberAvatar, type Quotable } from './ChannelMessage'
import { dispatchPreview } from './unifyModel'
import { channelsLive } from './store'
import {
  excerpt,
  filterMentionable,
  continuesTask,
  defaultMentionIndex,
  insertMention,
  mentionAllOption,
  mentionAt,
  mentionsAll,
  remoteAgents,
  sharedDirAgents,
} from './model'
import { MENTION_ALL, mentionBoundary, parseMentions } from '../../../../shared/channels/mentions'
import { MentionMenu } from './MentionMenu'
import { SlashMenu } from './SlashMenu'
import { matchSlash, parseSlash, slashName, slashQuery, type SlashId } from './slash'
import { channelDraftKey } from './draftKey'
import { usePlatformCatalog } from '@/features/account/platform'
import { useAccount } from '@/features/account/useAccount'
import { formatBalance } from '@/features/account/format'
import { useSettings } from '@/features/settings/SettingsProvider'
import {
  CloudImageBar,
  costCheck,
  imageGroups,
  initialOptions,
  type CloudImageOptions,
} from '@/features/session/cloudImage/CloudImageBar'
import { generateChannelImage } from './channelImage'
import { attachBlock, canDispatch, mentionNote } from './teamModel'
import { RouteLine } from './RouteLine'
import { PlanToggle } from './PlanToggle'
import { routePlan } from './routeModel'
import { NO_AIM, settleAim, type AnswerAim, type Waiting } from './answerAim'
import { decisionPlain } from './decisionText'

export { channelDraftKey } from './draftKey'

const NO_WAITING: readonly Waiting[] = []
/** 各输入框对着谁：切走再回来，草稿还在，选过的「当普通消息发」也要在 */
const savedAims = new Map<string, AnswerAim>()
const LINE_HEIGHT = 24
const MAX_ROWS = 8

/** 附件读不了的原因：一行能关，第一行之后的（压缩包的文件列表）默认收起 */
function AttachError({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  const [open, setOpen] = useState(false)
  const lineEnd = message.indexOf('\n')
  const details = lineEnd < 0 ? '' : message.slice(lineEnd + 1)
  return (
    <div data-attach-error="" className="flex min-w-0 items-start gap-1 pt-1.5 pr-1.5 pl-4 text-meta">
      <div className="min-w-0 flex-1 pt-0.5">
        <span className="text-danger">{lineEnd < 0 ? message : message.slice(0, lineEnd)}</span>
        {details && (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(o => !o)}
            className="ml-2 text-fg-muted underline hover:text-fg"
          >
            {tr(open ? 'channels.attach.hideDetails' : 'channels.attach.showDetails')}
          </button>
        )}
        {open && (
          <div className="mt-1 max-h-32 overflow-auto break-all whitespace-pre-wrap text-fg-muted">{details}</div>
        )}
      </div>
      <IconButton icon={X} label={tr('channels.attach.dismissError')} size={22} iconSize={13} onClick={onDismiss} />
    </div>
  )
}

/** 频道输入框（docs/ui/channels.md §6）：文本、附件（本机频道，可粘贴 / 拖进来）和发送；@ 菜单、引用条、按频道保存草稿 */
export function ChannelComposer({
  channel,
  members,
  selfId,
  replyTo,
  replyAuthor,
  followUp,
  role,
  offline = false,
  onSend,
  onCancelReply,
  inputRef,
  threadId = null,
  placeholder,
  answering = null,
  waiting = NO_WAITING,
  slash,
}: {
  channel: Channel
  /** 这个频道的成员 */
  members: readonly ChannelMember[]
  selfId: string | null
  replyTo: Quotable | null
  replyAuthor: ChannelMember | undefined
  /** 引用的是任务卡或任务结果：这条消息是给那项活追加要求（docs/ui/channels-phase-b.md §7.1） */
  followUp: { assigneeId: string; assignee: string; title: string } | null
  /** Phase C：我在这个团队里的角色（观察者不能派活） */
  role?: TeamRole
  /** Phase C：团队频道连不上云端，不能发送 */
  offline?: boolean
  /** 发出去了才清空输入框；失败时抛出原因。route：这一条改了交给谁（docs/ui/channels-simplify.md §5.1） */
  onSend: (
    text: string,
    extra: ChannelAttachments & { route?: ChannelRoutePick | null; plan?: boolean | null; answerTo?: string | null },
  ) => Promise<void>
  onCancelReply: () => void
  inputRef: RefObject<HTMLTextAreaElement | null>
  /** 讨论串面板里的输入框（docs/ui/channels-collab-v2.md §3）：草稿单独存，排版收窄 */
  threadId?: string | null
  placeholder?: string
  /** 串里的任务卡在等你决定（docs/ui/channels-collab-v2.md §3.1）：输入框上方挂「回答 {成员}」和问题原文，发出就是回答 */
  answering?: { assigneeId: string; name: string; question: string } | null
  /** 主输入框：这个频道里在等你决定的，从新到旧；发出去就是回答对着的那一件 */
  waiting?: readonly Waiting[]
  /** 斜杠命令（只给本机频道的主输入框）：可用的命令和执行；不认识的 /xxx 照常发出 */
  slash?: { available: readonly SlashId[]; run: (id: SlashId, arg: string) => Promise<void> }
}) {
  useI18n()
  const artStyle = useThemeArtStyle(useTheme().resolved)
  const menuId = useId()
  const team = channel.scope === 'team'
  /** 这个频道不能加附件的原因（团队的频道：云端还不支持、我是观察者）；能加是 null */
  const noAttach = attachBlock(channel, role)
  const draftKey = channelDraftKey(channel.id, threadId)
  const [value, setValue] = useComposerDraft(draftKey)
  const attach = useChannelAttachments(draftKey)
  const fileInput = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const [caret, setCaret] = useState(0)
  const [selected, setSelected] = useState(0)
  /** 按 Esc 关掉的那个 @ 的位置；光标移到别的 @ 时菜单重新出现 */
  const [dismissed, setDismissed] = useState<number | null>(null)
  /** 云端生图的选项；打开时发送 = 生图（docs/ui/channel-image-gen.md §3.1） */
  const [cloudImage, setCloudImage] = useState<CloudImageOptions | null>(null)
  /** 只改这一条交给谁（docs/ui/channels-simplify.md §5.1）：发出去、换频道 / 讨论串时清掉 */
  const [pick, setPick] = useState<ChannelRoutePick | null>(null)
  /** 这一条的「拟计划」开关点过的值（没点是 null，按默认）：和 pick 一样只对这一条 */
  const [planPick, setPlanPick] = useState<boolean | null>(null)
  const [route, setRoute] = useState<ChannelRoute | null>(null)
  useEffect(() => {
    setPick(null)
    setPlanPick(null)
  }, [draftKey])
  // 输入框清空了：之前选的只对那一条，不带到下一条
  const empty = !value.trim()
  useEffect(() => {
    if (empty) {
      setPick(null)
      setPlanPick(null)
    }
  }, [empty])
  const plan = routePlan(route)
  const planOn = plan ? (planPick ?? plan.on) : undefined
  const mention = useMemo(() => mentionAt(value, caret), [value, caret])
  const candidates = useMemo(
    () => (mention ? filterMentionable(members, mention.query, selfId) : []),
    [members, mention, selfId],
  )
  /** 最上面的「全体 AI 成员」：插入时按界面语言写「全体」或「all」 */
  const allToken = getLocale() === 'en-US' ? MENTION_ALL.en : MENTION_ALL.zh
  const all = useMemo(() => {
    const option = mention ? mentionAllOption(members, mention.query) : null
    if (!option) return null
    const approval = team
      ? members.filter(m => m.kind === 'agent' && mentionNote(m, role, selfId) === 'approval').length
      : 0
    return { ...option, token: allToken, approval }
  }, [members, mention, team, role, allToken, selfId])
  const total = candidates.length + (all ? 1 : 0)
  const menuOpen = !!mention && dismissed !== mention.start && !cloudImage
  const sq = slash && !menuOpen && !cloudImage ? slashQuery(value) : undefined
  const slashItems = useMemo(() => (sq !== undefined && slash ? matchSlash(sq, slash.available) : []), [sq, slash])
  const slashOpen = slashItems.length > 0 && dismissed !== -1
  const [slashSel, setSlashSel] = useState(0)
  useLayoutEffect(() => setSlashSel(0), [sq])
  const chooseSlash = (index: number) => {
    const id = slashItems[index]
    if (!id) return
    const next = `/${slashName(id)} `
    setValue(next)
    setCaret(next.length)
    requestAnimationFrame(() => inputRef.current?.setSelectionRange(next.length, next.length))
  }
  /** 写了 @全体、又有成员用同一个目录：提示可能冲突 */
  const sharedDir = useMemo(() => (mentionsAll(value, members) ? sharedDirAgents(members) : []), [value, members])
  // 派活预告（docs/ui/channels-unify.md §2）：团队的频道里，这条消息 @ 到的 AI 成员各自会怎样（直接派、要主人同意、只当文字）
  const preview = useMemo(() => {
    if (!team) return []
    const ids = new Set(parseMentions(value, members))
    return ids.size
      ? dispatchPreview(
          members.filter(m => ids.has(m.id)),
          role,
          selfId,
        )
      : []
  }, [team, value, members, role, selfId])
  const toast = useToast()
  // 引用了任务卡但又 @全体 / @ 了别的 AI 成员：不再是追加要求，引用条照普通回复写
  const continuing = useMemo(
    () => (followUp && continuesTask(value, members, followUp.assigneeId) ? followUp : null),
    [followUp, value, members],
  )
  // 等你决定时 @ 了别的 AI 成员：那是给别人派活，不是回答，回答条不挂（同上面的引用条）
  const answeringNow = answering && continuesTask(value, members, answering.assigneeId) ? answering : null
  const waitingIds = waiting.map(w => w.id)
  // 第一次进来就有草稿：也先对准最新的（回答条看得见），之后打着字就不再换
  const [aimState, setAim] = useState(() => {
    const saved = savedAims.get(draftKey)
    return settleAim(saved ?? NO_AIM, waitingIds, !!saved && !empty)
  })
  const aim = settleAim(aimState, waitingIds, !empty)
  if (aim !== aimState) setAim(aim)
  useEffect(() => void savedAims.set(draftKey, aim), [draftKey, aim])
  const [sending, setSending] = useState(false)
  // 云端生图（docs/ui/channel-image-gen.md §3.1）：打开时发送 = 生图，生成的图作为你的消息进频道；@ 菜单、斜杠命令关掉
  const platformCatalog = usePlatformCatalog()
  const account = useAccount()
  const settings = useSettings()
  const cloudGroups = useMemo(() => imageGroups(platformCatalog.groups), [platformCatalog.groups])
  const canCloudImage = !isDemo && !team && !!platformCatalog.email && cloudGroups.length > 0
  const imageMode = !!cloudImage && canCloudImage && cloudGroups.some(g => g.id === cloudImage.groupId)
  // 引用了别的、改了交给谁、在生图：不算回答
  const canAim = waiting.length > 0 && !replyTo && !pick && !imageMode
  const aimed = canAim ? waiting.find(w => w.id === aim.id) : undefined
  // 斜杠命令照旧原样处理，不当回答
  const target =
    aimed && !value.trimStart().startsWith('/') && continuesTask(value, members, aimed.assigneeId) ? aimed : null
  const swapAim = () => {
    const next = waitingIds[(waitingIds.indexOf(aim.id ?? '') + 1) % waitingIds.length]
    setAim({ id: next, picked: true, skipped: [] })
    inputRef.current?.focus()
  }
  // 退出登录、分组没了：关掉生图（不然 @ 菜单一直关着、选项栏却不显示）
  useEffect(() => {
    if (cloudImage && !imageMode) setCloudImage(null)
  }, [cloudImage, imageMode])
  const hasAttachments = !noAttach && (attach.images.length > 0 || attach.files.length > 0)
  const canSend =
    (imageMode ? value.trim().length > 0 : value.trim().length > 0 || hasAttachments) &&
    !sending &&
    !offline &&
    !attach.busy
  const hasAgents = members.some(m => m.kind === 'agent')
  /** 带了路径引用，这条又会派给 SSH 成员：对方读不到，先说一声 */
  const unreachable =
    hasAttachments && attach.files.some(f => f.pathOnly)
      ? remoteAgents(value, members, continuing?.assigneeId ?? target?.assigneeId)
      : []

  // 自动增高，最多 8 行
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, LINE_HEIGHT * MAX_ROWS + 16)}px`
  }, [value, inputRef])

  // 换了输入或候选变了（成员增减、「全体」出现 / 消失）都回到默认项，不会停在不存在的项上
  const hasAll = !!all
  useLayoutEffect(
    () => setSelected(defaultMentionIndex(mention?.query ?? '', hasAll, candidates.length)),
    [mention?.query, mention?.start, hasAll, candidates.length],
  )

  const syncCaret = () => setCaret(inputRef.current?.selectionStart ?? 0)

  const startMention = () => {
    const el = inputRef.current
    if (!el) return
    el.focus()
    setDismissed(null)
    const start = el.selectionStart
    if (mentionAt(value, start)) {
      setCaret(start)
      return
    }
    const token = mentionBoundary(value, start) ? '@' : ' @'
    const next = start + token.length
    setValue(value.slice(0, start) + token + value.slice(el.selectionEnd))
    setCaret(next)
    requestAnimationFrame(() => el.setSelectionRange(next, next))
  }

  const choose = (index: number) => {
    if (!mention) return
    const member = all ? (index === 0 ? null : candidates[index - 1]) : candidates[index]
    if (!member && !(all && index === 0)) return
    // 观察者不能派活：@ AI 成员只当文字，菜单里灰掉
    if (team && (member ? mentionNote(member, role) === 'observer' : !canDispatch(role))) return
    const next = insertMention(value, { start: mention.start, end: caret }, member ? member.name : all!.token)
    setValue(next.text)
    setCaret(next.caret)
    requestAnimationFrame(() => inputRef.current?.setSelectionRange(next.caret, next.caret))
  }

  /** 生图：输入框里的图当参考图（一次一张），文件不带 */
  const sendImage = (options: CloudImageOptions) => {
    const prompt = value.trim()
    if (!prompt) return
    const group = cloudGroups.find(g => g.id === options.groupId)
    const balance = account.account?.balance ?? null
    const currency = account.account?.currency ?? 'USD'
    const references = attach.images
    const check = costCheck(group, options, references.length, balance, currency)
    if (check.short) {
      toast(tr('cloudImage.short', { balance: formatBalance(balance ?? 0, currency) }))
      return
    }
    setSending(true)
    generateChannelImage({
      channelId: channel.id,
      threadId,
      groupId: options.groupId,
      groupName: group?.name ?? '',
      prompt,
      size: options.size,
      n: references.length ? 1 : options.n,
      quality: options.quality,
      references: [...references],
      estimate: check.cost,
    })
      .then(() => {
        if (composerDraft(draftKey) === value) {
          setValue('')
          setCaret(0)
        }
        if (references.length) void attach.clear({ images: references, files: [] }).catch(() => {})
      })
      .catch(error => toast(tr('channels.image.failed', { error: translateMessage((error as Error).message) })))
      .finally(() => setSending(false))
  }

  const send = () => {
    if (!canSend) return
    if (imageMode && cloudImage) return sendImage(cloudImage)
    const command = slash && !hasAttachments ? parseSlash(value, slash.available) : null
    if (command && slash) {
      setSending(true)
      slash
        .run(command.id, command.arg)
        .then(() => {
          setValue('')
          setCaret(0)
        })
        .catch(error => toast(translateMessage((error as Error).message)))
        .finally(() => setSending(false))
      return
    }
    setSending(true)
    const sent = hasAttachments ? { images: attach.images, files: attach.files } : { images: [], files: [] }
    const text = value
    onSend(text, {
      ...sent,
      ...(pick ? { route: pick } : {}),
      // 开关点过才传：主进程按发出时的默认算（预演可能还没回来）
      ...(plan && planPick !== null ? { plan: planPick } : {}),
      ...(target ? { answerTo: target.taskId } : {}),
    })
      .then(() => {
        setPick(null)
        setPlanPick(null)
        // 发送期间又打的字留着：没动过就清空，接在后面打的只去掉发出去的那段，改过前面的整段保留
        const current = composerDraft(draftKey)
        if (current.startsWith(text)) {
          const rest = current.slice(text.length).trimStart()
          setValue(rest)
          setCaret(rest.length)
          if (!rest) setDismissed(null)
        }
        if (hasAttachments) void attach.clear(sent).catch(() => {})
      })
      .catch(error => toast(tr('channels.composer.sendFailed', { error: translateMessage((error as Error).message) })))
      .finally(() => setSending(false))
  }

  /** 粘贴 / 拖进来的文件当附件；这个频道不能加时说一声原因 */
  const takeFiles = (files: File[]): boolean => {
    if (!files.length) return false
    if (noAttach) toast(tr(noAttach === 'observer' ? 'channels.attach.observer' : 'channels.attach.team'))
    else attach.add(files)
    return true
  }
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!takeFiles(transferFiles(e.clipboardData))) return
    // 复制的文件同时带着文字（比如文件名）时，文字照常插进去
    e.preventDefault()
    const pasted = e.clipboardData.getData('text/plain')
    if (pasted && !noAttach) {
      const el = e.currentTarget,
        start = el.selectionStart,
        end = el.selectionEnd
      setValue(value.slice(0, start) + pasted + value.slice(end))
      setCaret(start + pasted.length)
    }
  }
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    setDragging(false)
    takeFiles(transferFiles(e.dataTransfer))
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // 输入法组合中（候选字还没上屏）不处理 Enter / 方向键
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (slashOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const delta = e.key === 'ArrowDown' ? 1 : -1
        setSlashSel(i => (i + delta + slashItems.length) % slashItems.length)
        return
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
        e.preventDefault()
        chooseSlash(slashSel)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setDismissed(-1)
        return
      }
    }
    if (menuOpen) {
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && total) {
        e.preventDefault()
        const delta = e.key === 'ArrowDown' ? 1 : -1
        setSelected(i => (i + delta + total) % total)
        return
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && total) {
        e.preventDefault()
        choose(selected)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setDismissed(mention.start)
        return
      }
    }
    if (e.key === 'Escape' && replyTo) {
      e.preventDefault()
      e.stopPropagation()
      onCancelReply()
      return
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      send()
    }
  }

  // 主输入框底栏和讨论串共用同一套路由预演，回答任务时不显示默认接收人。
  const routing = !team && !imageMode && !(target && empty) && (
    <RouteLine
      channel={channel}
      members={members}
      text={value}
      replyToId={replyTo?.id ?? target?.taskId ?? null}
      threadId={threadId}
      pick={pick}
      onPick={setPick}
      planOn={planOn}
      onRoute={setRoute}
    />
  )
  return (
    <div
      className={
        threadId ? 'shrink-0 px-3 pb-3' : 'channel-composer conversation-inset conversation-reading shrink-0 pb-5'
      }
    >
      {threadId && routing}
      <div className="relative">
        {slashOpen && <SlashMenu id={menuId} items={slashItems} selected={slashSel} onChoose={chooseSlash} />}
        {menuOpen && (
          <MentionMenu
            id={menuId}
            members={candidates}
            all={all}
            selected={selected}
            onChoose={choose}
            team={team}
            role={role}
            selfId={selfId}
          />
        )}
        <div
          onDragEnter={e => {
            if (e.dataTransfer.types.includes('Files')) {
              e.preventDefault()
              setDragging(true)
            }
          }}
          onDragOver={e => {
            if (e.dataTransfer.types.includes('Files')) e.preventDefault()
          }}
          onDragLeave={e => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false)
          }}
          onDrop={onDrop}
          style={artStyle}
          className={cn(CARD_STYLE, 'relative overflow-hidden', dragging && !noAttach && 'ring-2 ring-accent')}
        >
          {dragging && !noAttach && (
            <div className="pointer-events-none absolute inset-1 z-20 flex items-center justify-center rounded-xl border-2 border-dashed border-accent-line bg-accent-soft/80 text-ui font-medium text-accent-fg">
              {tr('composer.file.drop')}
            </div>
          )}
          {replyTo && (
            <div className="flex min-w-0 items-center gap-2 border-b border-line-subtle py-1 pr-1.5 pl-3 text-meta text-fg-muted">
              <CornerUpLeft size={13} strokeWidth={1.5} className="shrink-0" />
              <span className="shrink-0 font-medium">
                {continuing
                  ? tr('channels.followUpTo', { name: continuing.assignee })
                  : tr('channels.replyingTo', { name: replyAuthor?.name ?? '?' })}
              </span>
              <span className="min-w-0 flex-1 truncate text-fg-faint">
                {excerpt(continuing ? continuing.title : replyTo.kind === 'task' ? replyTo.title : replyTo.text)}
              </span>
              <IconButton
                icon={X}
                label={tr('channels.cancelReply')}
                size={22}
                iconSize={13}
                onClick={() => {
                  onCancelReply()
                  inputRef.current?.focus()
                }}
              />
            </div>
          )}
          {answeringNow && !replyTo && (
            <div
              data-answering=""
              className="flex min-w-0 items-center gap-2 border-b border-line-subtle py-1 pr-3 pl-3 text-meta text-fg-muted"
            >
              <CornerUpLeft size={13} strokeWidth={1.5} className="shrink-0" />
              <span className="shrink-0 font-medium text-accent-fg">
                {tr('channels.thread.answering', { name: answeringNow.name })}
              </span>
              <span className="min-w-0 flex-1 truncate text-fg-faint">
                {excerpt(decisionPlain(answeringNow.question))}
              </span>
            </div>
          )}
          {(target || (canAim && !aimed)) && (
            <div
              data-answer-aim={target?.taskId ?? ''}
              className="flex min-w-0 items-center gap-2 border-b border-line-subtle py-1 pr-1.5 pl-3 text-meta text-fg-muted"
            >
              <CornerUpLeft size={13} strokeWidth={1.5} className="shrink-0" />
              {target ? (
                <>
                  <span className="max-w-[40%] shrink-0 truncate font-medium text-accent-fg">
                    {tr('channels.thread.answering', { name: target.name })}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-fg-faint">
                    {excerpt(decisionPlain(target.question))}
                  </span>
                  {waiting.length > 1 && (
                    <Button variant="ghost" className="h-6 px-2 text-meta" onClick={swapAim}>
                      {tr('channels.answer.swap')}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    className="h-6 px-2 text-meta"
                    onClick={() => {
                      setAim({ id: null, picked: false, skipped: waitingIds })
                      inputRef.current?.focus()
                    }}
                  >
                    {tr('channels.answer.plain')}
                  </Button>
                </>
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate">
                    {tr('channels.answer.notAnswering', { name: waiting[0].name })}
                  </span>
                  <Button variant="ghost" className="h-6 px-2 text-meta" onClick={swapAim}>
                    {tr('channels.answer.switch')}
                  </Button>
                </>
              )}
            </div>
          )}
          {sharedDir.length > 0 && (
            <div
              data-mention-all-warning=""
              className="flex min-w-0 items-center gap-2 border-b border-line-subtle px-3 py-1.5 text-meta text-fg-muted"
            >
              <TriangleAlert size={13} strokeWidth={1.5} className="shrink-0 text-warn" />
              <span className="min-w-0 flex-1">
                {tr('channels.composer.allSharesDir', { names: sharedDir.join(tr('channels.composer.nameSep')) })}
              </span>
            </div>
          )}
          {unreachable.length > 0 && (
            <div
              data-attach-unreachable=""
              className="flex min-w-0 items-center gap-2 border-b border-line-subtle px-3 py-1.5 text-meta text-fg-muted"
            >
              <TriangleAlert size={13} strokeWidth={1.5} className="shrink-0 text-warn" />
              <span className="min-w-0 flex-1">
                {tr('channels.composer.attachUnreachable', {
                  names: unreachable
                    .map(m => tr('channels.composer.memberAt', { name: m.name, machine: m.machine }))
                    .join(tr('channels.composer.nameSep')),
                })}
              </span>
            </div>
          )}
          {preview.length > 0 && (
            <div
              data-dispatch-preview=""
              className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-line-subtle px-3 py-1.5 text-meta text-fg-muted"
            >
              {preview.map(p => (
                <span key={p.member.id} data-dispatch={p.kind} className="flex min-w-0 items-center gap-1.5">
                  <MemberAvatar member={p.member} size={14} />
                  <span className="min-w-0 truncate text-fg-secondary">{p.member.name}</span>
                  <span
                    className={cn(
                      'shrink-0',
                      p.kind === 'approval' ? 'text-warn' : p.kind === 'text' ? 'text-fg-faint' : 'text-accent-fg',
                    )}
                  >
                    {p.kind === 'approval'
                      ? tr('unify.preview.approval', { owner: p.member.ownerName ?? '?' })
                      : tr(p.kind === 'text' ? 'unify.preview.text' : 'unify.preview.start')}
                  </span>
                </span>
              ))}
            </div>
          )}
          {hasAttachments && (
            <div data-channel-composer-attachments="" className="flex flex-col gap-2 px-3 pt-3">
              {attach.images.length > 0 && (
                <ImageAttachments
                  images={attach.images}
                  onRemove={attach.removeImage}
                  onReplace={attach.replaceImage}
                />
              )}
              {attach.files.length > 0 && <FileAttachments files={attach.files} onRemove={attach.removeFile} />}
            </div>
          )}
          {attach.error && !noAttach && (
            <AttachError key={attach.error} message={translateMessage(attach.error)} onDismiss={attach.dismissError} />
          )}
          {imageMode && cloudImage && (
            <div className="px-3 pt-2">
              <CloudImageBar
                groups={cloudGroups}
                options={cloudImage}
                onChange={setCloudImage}
                onClose={() => setCloudImage(null)}
                references={attach.images.length}
                balance={account.account?.balance ?? null}
                currency={account.account?.currency ?? 'USD'}
                onTopUp={() => settings.openSettings('account')}
              />
            </div>
          )}
          <div
            className={
              threadId
                ? cn('flex items-end gap-2 py-2 pr-2', noAttach ? 'pl-4' : 'pl-1.5')
                : 'channel-input flex flex-wrap items-center gap-x-1 gap-y-1 px-3 py-2.5'
            }
          >
            {!noAttach && (
              <>
                <IconButton
                  icon={Paperclip}
                  label={tr('channels.attach.add')}
                  size={32}
                  disabled={offline}
                  onClick={() => fileInput.current?.click()}
                />
                {canCloudImage && (
                  <IconButton
                    icon={ImageIcon}
                    label={tr('channels.image.toggle')}
                    size={32}
                    disabled={offline}
                    active={!!cloudImage}
                    onClick={() => {
                      setCloudImage(cloudImage ? null : initialOptions(cloudGroups))
                      inputRef.current?.focus()
                    }}
                  />
                )}
                <input
                  ref={fileInput}
                  type="file"
                  multiple
                  hidden
                  onChange={event => {
                    if (event.currentTarget.files) attach.add(event.currentTarget.files)
                    event.currentTarget.value = ''
                  }}
                />
              </>
            )}
            {!threadId && !imageMode && members.length > 1 && (
              <IconButton
                icon={AtSign}
                size={32}
                label={tr('channels.mention.label')}
                disabled={offline}
                onClick={startMention}
              />
            )}
            {!threadId && routing}
            <textarea
              ref={inputRef as Ref<HTMLTextAreaElement>}
              rows={1}
              value={value}
              aria-label={tr('channels.composer.label')}
              disabled={offline}
              placeholder={
                offline
                  ? tr('team.composer.offline')
                  : imageMode
                    ? tr('channels.image.placeholder')
                    : ((target ? tr('channels.thread.answerPlaceholder') : placeholder) ??
                      tr(
                        channelsLive && !hasAgents
                          ? 'channels.composer.placeholderNoAgents'
                          : 'channels.composer.placeholder',
                        { name: channel.name },
                      ))
              }
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={menuOpen}
              aria-controls={menuOpen ? menuId : undefined}
              aria-activedescendant={menuOpen && total ? `${menuId}-${selected}` : undefined}
              onChange={e => {
                setValue(e.target.value)
                // Esc 关掉的斜杠菜单：清掉 / 之后再打 / 时重新出现
                if (dismissed === -1 && !e.target.value.startsWith('/')) setDismissed(null)
                setCaret(e.target.selectionStart ?? e.target.value.length)
              }}
              onSelect={syncCaret}
              onKeyUp={syncCaret}
              onClick={syncCaret}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              className={cn(
                'block max-h-[208px] min-h-8 min-w-0 resize-none bg-transparent py-1 text-prose leading-6 text-fg outline-none placeholder:text-fg-faint',
                threadId ? 'flex-1' : 'order-first w-full basis-full px-1.5',
              )}
            />
            {!team && !imageMode && value.trim() && (plan || route?.kind === 'refine') && (
              <PlanToggle
                on={!!planOn}
                lead={route?.kind === 'lead'}
                first={!!plan?.on && planPick === null}
                touched={planPick !== null}
                disabled={!plan}
                onChange={setPlanPick}
              />
            )}
            <button
              type="button"
              aria-label={tr('channels.composer.send')}
              title={tr('channels.composer.send')}
              aria-disabled={!canSend}
              onClick={send}
              className={cn(
                'no-drag inline-flex size-8 shrink-0 items-center justify-center rounded-full',
                !threadId && 'ml-auto size-9',
                canSend ? 'press bg-accent text-accent-on hover:opacity-90' : 'bg-disabled text-disabled-fg',
              )}
            >
              <ArrowUp size={17} strokeWidth={2} />
            </button>
          </div>
        </div>
      </div>
      {isDemo && !threadId && <p className="mt-1.5 px-1 text-meta text-fg-faint">{tr('channels.composer.demoHint')}</p>}
    </div>
  )
}
