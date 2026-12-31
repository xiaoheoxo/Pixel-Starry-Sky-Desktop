import { translateMessage } from '../../i18n/core'
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type ReactNode,
} from 'react'
import {
  AtSign,
  CornerDownLeft,
  FastForward,
  ImageIcon,
  MoveVertical,
  Paperclip,
  Plus,
  ShieldOff,
  Square,
  SquareSlash,
} from 'lucide-react'
import { settledResizeObserver } from '@/features/panes/motion'
import { IconButton, cn, useComingSoon, useToast } from '@/ui'
import { useTheme } from '@/features/appearance/ThemeProvider'
import { useThemeArtStyle } from '@/features/appearance/customTheme'
import { attachments as initialAttachments, composer, isDemo } from '@/data'
import {
  SOURCE_ACTION_EVENT,
  bridge,
  takePendingSourceAction,
  useDemoSourceController,
  type ComposerController,
  type QueueController,
  type SourceAction,
  type StatusBarController,
} from '@/features/engine'
import {
  MAX_FILE_COUNT,
  MAX_IMAGE_COUNT,
  MAX_IMAGE_TOTAL,
  isChatProject,
  parseGoalCommand,
  type FileAttachment,
} from '@pixelsky/protocol'
import { useAccount } from '@/features/account/useAccount'
import type { CreditSource } from '@/features/account/platform'
import { sourceOfChannel, type ChannelChoice } from '@/features/model-channels/channelModel'
import type { SourceSwitch } from './SourceHintBar'
import { nextPermissionMode } from './fullAccess'
import { PlanReadyBar } from './PlanReadyBar'
import { keyForConversation } from '@/features/search/ConversationFind'
import { CYCLE_PERMISSION, TOGGLE_VOICE } from '@/features/layout/shortcuts'
import { useSettings } from '@/features/settings/SettingsProvider'
import { AgnesChip } from './AgnesChip'
import { AttachmentChip } from './AttachmentChip'
import { EffortMenu, PermissionMenu } from './ComposerMenus'
import { useDemoEffortController } from './demoEffort'
import { ModelSourceMenu } from './ModelSourceMenu'
import { SourceHintBar } from './SourceHintBar'
import { FullAccessStrip } from './FullAccessStrip'
import { ResizeHandle } from '@/ui/ResizeHandle'
import { useComposerAutoHeight } from './composerAutoHeight'
import { setLayoutSize, useLayoutSize } from '@/features/layout/sizes'
import { useComposerDraft } from '@/features/engine/drafts'
import { QueuedMessages } from './QueuedMessages'
import { GoalBar, goalResultText } from './GoalBar'
import { openExport } from '@/features/export/store'
import { SessionCheckBar } from '@/features/checks/SessionCheckBar'
import { ContextWindowButton } from './ContextWindowButton'
import { QuotaButton } from './quota/QuotaButton'
import { useComposerStyle } from '@/features/settings/composerStyle'
import { useStopBackgroundAgents } from '@/features/settings/stopBackgroundAgents'
import { ComposerStatusBar } from './ComposerStatusBar'
import { insertSpoken } from '@/features/voice/model'
import { VoiceButton, useVoiceInput } from '@/features/voice/useVoiceInput'
import { VoiceBars } from '@/features/voice/VoiceBars'
import { useMinimal } from '@/features/appearance/ThemeProvider'
import './composerCompact.css'
import { useI18n } from '@/i18n/I18nProvider'
import { useCommands } from '@/features/settings/plugins/useCommands'
import { CommandMenu } from './CommandMenu'
import { activeEditorSelection, usePromptCommands } from '@/features/extpacks/prompts/usePromptCommands'
import { fillPrompt } from '@/features/extpacks/prompts/model'
import { loadPromptBody } from '@/features/extpacks/prompts/load'
import { fileLanguage } from '@/features/editor/code/languages'
import { getFiles } from '@/features/files/store'
import { MentionMenu, useMentionEntries, type SessionChoice } from './MentionMenu'
import { applyMention, folderMention, insertAt, insertMention, mentionAt, QUOTE_LIMIT, rankSessions } from './mention'
import { getMachines, machineOf } from '@/features/machines/store'
import { useEngineState } from '@/features/engine/store'
import { relativeTime } from '@/features/engine/labels'
import { QuoteCards } from '@/features/session/attachments/QuoteCards'
import { QUOTE_DEFAULT, quoteAttachment, quoteInfo } from '@/features/session/attachments/sessionQuote'
import { usePlatformCatalog } from '@/features/account/platform'
import {
  CloudImageBar,
  costCheck,
  imageGroups,
  initialOptions,
  type CloudImageOptions,
} from '@/features/session/cloudImage/CloudImageBar'
import { McpLoginNotice } from '@/features/panel/connectors/McpLoginNotice'
import { composerWorkspace, folderWorkspace } from './composerWorkspace'
import { useResumeCommand } from '@/features/resume/useResumeCommand'
import { parseResumeCommand } from '@/features/resume/model'
import { openResumePicker } from '@/features/resume/store'
import { isComposingKey } from './live/approvals/cardKeys'
import { enterKind, escapeStops } from './escapeStop'
import { isMac } from '@/features/layout/keybindings'
import { compactThenRetry } from './live/errorKind'
import { tr } from '../../i18n/core'
import { ImageAttachments } from '@/features/session/attachments/ImageAttachments'
import { FileAttachments, type AudioNote } from '@/features/session/attachments/FileAttachments'
import { audioInfo, audioUrls, hearsAudio, isAudioFile } from '@/features/session/attachments/audio'
import { useProviders } from '@/features/account/providers'
import { usePrediction } from './usePrediction'
import { predictionQueueReady } from './prediction'
import { readImage } from '@/features/session/attachments/images'
import { needsConversion } from '@/features/session/attachments/convertImage'
import {
  fileSize,
  isImageFile,
  isOversizeImage,
  pathReference,
  readOrReference,
} from '@/features/session/attachments/files'
import { discardStaged, releaseStaged, stageFile } from '@/features/session/attachments/stage'
import { updateFiles, updateImages, useFileDraft, useImageDraft } from '@/features/session/attachments/drafts'
import { AnnotationCard } from '@/features/session/attachments/AnnotationCard'
import {
  composeWithAnnotations,
  removeAnnotationDraft,
  setAnnotationDraft,
  useAnnotationDraft,
} from '@/features/session/attachments/annotationDraft'
import { isSlashCommand } from '@/features/panel/annotationText'
import { Popover, PopoverItem } from '@/ui'
import { ComposerInput, type ComposerInputHandle } from './composerInput/ComposerInput'
import { PromptOptimizeButton, PromptOptimizeNote, usePromptOptimize } from './PromptOptimize'
import { appCommandsFor, runAppCommand, typedAppCommand, type AppCommandContext } from './appCommands'
import { openBranchDialog } from './branch/store'
import { paneActions } from '@/features/panes/store'
import { openRightTab } from '@/features/panel/workspaceStore'
import { useSessionActions } from '@/features/sidebar/SessionActions'
import { sessionTarget } from '@/features/commands/CommandPaletteProvider'
import { useAppMode } from '@/features/coding/mode'

/** text-prose 是 14px / 1.7，行高取整成 24px，增高计算和样式共用 */
const LINE_HEIGHT = 24
// 自动变高最多几行（原来 8 行，写一段说明就满了；docs/ui/composer-height.md §4）。和粘贴折叠的 8 行阈值无关
const MAX_ROWS = 12
/** 收着时输入区上下边距（composer-input-compact 的 9px + 9px），展开时至少几行（docs/ui/composer-grow.md） */
const COMPACT_PADDING_Y = 18
const OPEN_ROWS = 3
/** 焦点去了这些弹层（卡片里按钮弹出的菜单、对话框）不算离开输入框 */
const POPUP = '[role="menu"], [role="dialog"], [role="listbox"], [data-popover]'
/** 输入区上下内边距（pt-3.5 + pb-3.5） */
export { CARD_STYLE } from './composerStyles'
import { composerCollapsed } from './composerGrow'
import { CARD_STYLE } from './composerStyles'
/**
 * 输入框：附件与文本、发送 / 停止；设置工具行在框外。
 * 传入 live（引擎的真实逻辑）时能真正发送，Enter 发送、Shift+Enter 换行，运行中发送键变成停止键；
 * 不传（演示模式）时按钮只提示「即将推出」。
 */
/** 输入框的草稿键；对话区右键菜单往输入框里放引用，要和输入框用同一个（演示模式是 demo） */
export const composerDraftKey = (
  draftKey: string | undefined,
  live: { sessionId: string | null } | null | undefined,
): string => draftKey ?? live?.sessionId ?? (live ? 'new-session' : 'demo')

export function Composer({
  live,
  status,
  autoFocus,
  draftKey,
  onSideQuestion,
  onOpenSide,
  statusExtra,
  demoQueue,
  newTask,
}: {
  live?: ComposerController
  /** 演示模式没有 live，消息队列面板用演示的（features/engine/demoQueue.ts） */
  demoQueue?: QueueController
  status?: StatusBarController
  autoFocus?: boolean
  draftKey?: string
  /** 「/btw 问题」：交给旁聊，不发进主对话（docs/ui/rewind-fork-sidechat.md §3）；现在不能问时返回原因，输入框保留原文 */
  onSideQuestion?: (question: string) => string | null
  /** 打开旁聊面板（「/」菜单的 /side）；没有旁聊时不传 */
  onOpenSide?: () => void
  /** 输入框上方那一行右边的按钮（旁聊） */
  statusExtra?: ReactNode
  /** 欢迎页（新任务）的输入框：模型按钮旁边写「接着上次」（docs/ui/model-channels.md §2.6） */
  newTask?: boolean
}) {
  useI18n()
  const artStyle = useThemeArtStyle(useTheme().resolved)
  const comingSoon = useComingSoon()
  const toast = useToast()
  const { text: translate } = useI18n()
  const style = useComposerStyle()
  const chatgpt = style === 'chatgpt'
  // 极简模式：上面那一排浮在输入框上、不占位置，工具按钮要用时才出现（docs/ui/minimal-mode.md §13）
  const minimal = useMinimal()
  // 极简模式照 Claude 桌面版（docs/ui/voice-input.md §4）：「＋」在输入行最左，发送按钮有内容才出现
  // 普通模式的 Claude 风格（docs/ui/composer-compact.md 方案 D）：输入一直一行起、「＋」也在输入行最左、附件收成「N 项」，
  // 下面一排是不加框的等宽小按钮；尺寸在 composerCompact.css 的 [data-composer-lean]
  const lean = !minimal && !chatgpt
  const inRow = !chatgpt
  const paddingY = chatgpt ? 22 : lean ? COMPACT_PADDING_Y : 28
  const [items, setItems] = useState(initialAttachments)
  const key = composerDraftKey(draftKey, live)
  const imageDraft = useImageDraft(key)
  const images = imageDraft.images
  const fileDraft = useFileDraft(key)
  const textFiles = fileDraft.files
  // 浏览器面板「发给会话」放进来的网页批注卡（docs/ui/element-annotation.md）
  const annotationDraft = useAnnotationDraft(key)
  const [reading, setReading] = useState(0)
  // 正在往目标机器传的文件（远程会话、没有本机路径的文件），显示进度、可以取消
  const [upload, setUpload] = useState<{ name: string; sent: number; total: number } | null>(null)
  const uploadAbort = useRef<AbortController | null>(null)
  // 上传一个一个来（远端按块顺序写）；读文本照样并行
  const uploads = useRef<Promise<unknown>>(Promise.resolve())
  const adding = useRef(Promise.resolve())
  const pendingReads = useRef(0)
  // 这一批读附件的取消开关：点「取消」后排着的不再读，正在读的结果丢掉
  const readAbort = useRef<AbortController | null>(null)
  const [draggingImages, setDraggingImages] = useState(false)
  /** 焦点在输入框卡片里（docs/ui/composer-grow.md）：收着 / 展开看它 */
  const [focused, setFocused] = useState(false)
  const shellRef = useRef<HTMLDivElement>(null)
  // 焦点没去别的控件（点了弹层里不能聚焦的地方、切到别的窗口）时 blur 拿不到去向：不在 blur 里收，
  // 改成按下鼠标时看点在哪——点在卡片和它的弹层以外才收（ChatGPT 风格收起会藏掉弹层的按钮，弹层就没了位置）
  useEffect(() => {
    if (!focused) return
    const onDown = (e: PointerEvent): void => {
      const target = e.target as Element | null
      if (!target || shellRef.current?.contains(target) || target.closest?.(POPUP)) return
      setFocused(false)
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [focused])
  const fileInput = useRef<HTMLInputElement>(null)
  const [text, setText] = useComposerDraft(key)
  const optimizer = usePromptOptimize({ text, setText, sessionId: live?.sessionId ?? null })
  const submission = useRef<{ text: string; images: string; id: string } | null>(null)
  const submitting = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ref = useRef<ComposerInputHandle>(null)
  useEffect(() => {
    if (!live) return
    const onKey = (e: KeyboardEvent): void => {
      const main = shellRef.current?.closest('main')
      if (!main || !CYCLE_PERMISSION.match(e) || !keyForConversation(main, e)) return
      e.preventDefault()
      live.setPermissionMode(nextPermissionMode(live.permissionMode, live.permissionModes))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [live])
  const composerHeight = useLayoutSize('composerHeight')
  const autoHeight = useComposerAutoHeight()
  const [maxHeight, setMaxHeight] = useState(LINE_HEIGHT * MAX_ROWS + paddingY)
  /** 输入框内容的高度（含内边距），输入框报上来 */
  const [contentHeight, setContentHeight] = useState(56)
  /** 只是文字那几行的高度（不含内边距） */
  const [linesHeight, setLinesHeight] = useState(LINE_HEIGHT)
  // 引擎 / 额度来源 / 模型菜单；已开始的会话切换平台 ↔ 自有前先确认（docs/ui/source-switch.md §3.4）
  const [menuOpen, setMenuOpen] = useState(false)
  const [addMenu, setAddMenu] = useState(false)
  // 云端生图（docs/ui/image-gen.md §6）：打开时输入框上方是选项，发送走生图、不发给 AI。只在本机、登录了平台、有能生图的分组时给
  const [cloudImage, setCloudImage] = useState<CloudImageOptions | null>(null)
  const platformCatalog = usePlatformCatalog()
  const cloudGroups = useMemo(() => imageGroups(platformCatalog.groups), [platformCatalog.groups])
  const canCloudImage =
    !isDemo &&
    !!live?.sessionId &&
    machineOf(live.sessionId) === 'local' &&
    !!platformCatalog.email &&
    cloudGroups.length > 0
  useEffect(() => {
    if (cloudImage && (!canCloudImage || !cloudGroups.some(g => g.id === cloudImage.groupId))) setCloudImage(null)
  }, [cloudImage, canCloudImage, cloudGroups])
  const [confirmSource, setConfirmSource] = useState<SourceSwitch | null>(null)
  const account = useAccount()
  const settings = useSettings()
  const demoSource = useDemoSourceController()
  const demoEffort = useDemoEffortController(demoSource)
  const commands = useCommands(live?.sessionId, live?.engine?.id),
    listId = useId()
  // 扩展提示词跟技能命令一起出现在「/」菜单里；要选中内容的提示词只在编辑器里有选中时才列出
  const promptCommands = usePromptCommands(!!activeEditorSelection())
  // 「/resume」是像素星空自己的命令（接着终端里的 Claude Code / Codex 会话）：执行者是 Claude Code 或 Codex 才有；引擎哪天也给了同名命令就丢掉它的
  const resumeWorkspace = composerWorkspace(live?.sessionId, status, draftKey)
  const resumeEngineId = (live ?? demoSource).engine?.id
  // 聊天没有项目目录：只有 Codex 能接，列的是项目外的会话（codex-resume.md §12）；Claude 不给
  const resumeCommand = useResumeCommand(
    isChatProject(status?.project?.id) && resumeEngineId !== 'codex' ? null : resumeEngineId,
    resumeWorkspace?.sessionId ?? resumeWorkspace?.projectId,
  )
  // 像素星空自己处理的命令（docs/ui/codex-flow-slash-feedback.md B，D277、D452）：选了打开已有的功能，不发给引擎
  const sessionActions = useSessionActions()
  const appMode = useAppMode()
  const [effortOpen, setEffortOpen] = useState(false)
  const appContext: AppCommandContext | null = live
    ? {
        live,
        newChat: () => paneActions.open(null),
        fork: () => live.sessionId && openBranchDialog(live.sessionId),
        openSide: onOpenSide ?? null,
        archive: sessionTarget(live.sessionId)
          ? () => void sessionActions.requestResult('archive', sessionTarget(live.sessionId)!)
          : null,
        openModelMenu: () => setMenuOpen(true),
        openEffortMenu: () => setEffortOpen(true),
        openOverview: appMode === 'code' ? null : () => openRightTab('overview'),
        openFeedback: () => settings.openSettings('feedback'),
      }
    : null
  // 引擎自己报的同名命令（技能不算，它们用「$」）：Codex 之外让给引擎的
  const nativeNames = useMemo(
    () => new Set(commands.filter(c => c.invocation !== 'skill').map(c => c.name)),
    [commands],
  )
  const appList = appContext ? appCommandsFor(live?.engine?.id, appContext, nativeNames) : []
  // 只在列表（名字、说明）变了时换新数组：上下文每次渲染都是新的
  const appKey = appList.map(c => `${c.name}:${c.description}`).join('|')
  const appCommands = useMemo(() => appList, [appKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const menuCommands = useMemo(() => {
    // 引擎哪天也给了同名命令就丢掉它的（同 /resume）
    const taken = new Set([...(resumeCommand ? ['resume'] : []), ...appCommands.map(c => c.name)])
    return [
      ...commands.filter(c => !(c.invocation !== 'skill' && taken.has(c.name))),
      ...promptCommands,
      ...(resumeCommand ? [resumeCommand] : []),
      ...appCommands,
    ]
  }, [commands, promptCommands, resumeCommand, appCommands])
  const [commandIndex, setCommandIndex] = useState(0),
    [commandDismissed, setCommandDismissed] = useState(false)
  const commandQuery = /^[/$]([^\s]*)$/.exec(text)?.[1].toLowerCase()
  const commandPrefix = text[0]
  const commandMatches = useMemo(
    () =>
      commandQuery !== undefined && !commandDismissed
        ? menuCommands.filter(
            command =>
              (commandPrefix === '$' ? command.invocation === 'skill' : command.invocation !== 'skill') &&
              (command.name.toLowerCase().includes(commandQuery) ||
                (command.invocation === 'prompt' && command.prompt.title.toLowerCase().includes(commandQuery))),
          )
        : [],
    [menuCommands, commandQuery, commandDismissed, commandPrefix],
  )
  const activeCommandIndex = Math.min(commandIndex, Math.max(0, commandMatches.length - 1))
  // 输入 @ 引用项目文件（docs/ui/workbench-ux-3.md §2.6）：光标前是 @ 词时弹出文件列表
  const canMention = !!live && !!window.pixelsky?.files
  const mentionListId = useId()
  const [caret, setCaret] = useState<number | null>(null)
  const [mentionDismissed, setMentionDismissed] = useState(false)
  const [mentionIndex, setMentionIndex] = useState(0)
  const mentionTarget = canMention ? folderWorkspace(live?.sessionId, status, draftKey) : null
  const mention =
    mentionTarget && caret !== null && commandQuery === undefined && !mentionDismissed ? mentionAt(text, caret) : null
  const mentions = useMentionEntries(mentionTarget, mention?.query ?? null)
  // 「对话」一节：引用别的会话（docs/ui/at-session.md §2），排在文件后面
  const allSessions = useEngineState(s => s.sessions)
  const allProjects = useEngineState(s => s.projects)
  const quoted = textFiles.flatMap(file => quoteInfo(file.id)?.sessionId ?? [])
  const projectId = status?.project?.id ?? null
  const sessionChoices: SessionChoice[] =
    !mention || quoted.length >= QUOTE_LIMIT
      ? []
      : rankSessions(
          allSessions.map(s => s.record),
          mention.query,
          projectId,
          live?.sessionId ? [...quoted, live.sessionId] : quoted,
        ).map(r => {
          const machine = machineOf(r.id)
          return {
            id: r.id,
            title: r.title || tr('export.file.untitled'),
            meta: [
              relativeTime(r.updatedAt),
              r.projectId !== projectId && allProjects.find(p => p.id === r.projectId)?.name,
              machine !== 'local' && (getMachines().machines.find(m => m.id === machine)?.name || machine),
            ]
              .filter(Boolean)
              .join(' · '),
          }
        })
  const sessionNote = !mention
    ? null
    : quoted.length >= QUOTE_LIMIT
      ? tr('composer.mention.quoteFull', { n: QUOTE_LIMIT })
      : mention.query && !mention.query.includes('/') && !sessionChoices.length
        ? tr('composer.mention.noSessions')
        : null
  const mentionCount = mentions.entries.length + sessionChoices.length
  const activeMentionIndex = Math.min(mentionIndex, Math.max(0, mentionCount - 1))
  useEffect(() => {
    setCommandIndex(0)
    setCommandDismissed(false)
    setMentionIndex(0)
    setMentionDismissed(false)
  }, [text])
  useEffect(() => {
    setCommandIndex(index => Math.min(index, Math.max(0, commandMatches.length - 1)))
  }, [commandMatches])
  // 选择框选中时才取输入框的设置：打开时输入框可能还没准备好（刚启动），模型目录也可能还在加载
  const liveRef = useRef(live)
  liveRef.current = live
  const executorRef = useRef(resumeEngineId)
  executorRef.current = resumeEngineId
  /** 打开「接着 Claude Code / Codex 会话」选择框（列当前执行者的）；关掉回到这个输入框，打开了新对话就清掉输入框里的 /resume */
  const openResume = (parsed: { id: string | null; query: string } = { id: null, query: '' }): void => {
    setCommandDismissed(true)
    openResumePicker({
      engine: resumeEngineId === 'codex' ? 'codex' : 'claude',
      projectId: status?.project?.id ?? (isDemo ? 'demo' : null),
      query: parsed.query,
      id: parsed.id,
      settingsFor: sessionModel => liveRef.current?.resumeSettings(sessionModel),
      executorNow: () => executorRef.current,
      onOpened: () => setText(''),
      onClosed: () => ref.current?.focus(),
    })
  }
  const chooseCommand = (index: number): void => {
    const command = commandMatches[index]
    if (command?.invocation === 'app') {
      // 菜单里选中：输入框里只有刚敲的「/resu」这一个词（commandQuery 的正则要求整段文字就是它），清掉，回到敲「/」之前
      setText('')
      if (command.name === 'resume') openResume()
      else if (appContext) {
        setCommandDismissed(true)
        const refused = runAppCommand(command.name, appContext)
        if (refused) setError(refused)
      }
    } else if (command?.invocation === 'prompt') {
      setCommandDismissed(true)
      const selected = activeEditorSelection()
      const file = getFiles().tabs.find(t => t.id === getFiles().active)?.path ?? ''
      void loadPromptBody(command.prompt)
        .then(body => {
          const filled = fillPrompt(body, {
            selection: selected?.text ?? '',
            file,
            language: file ? fileLanguage(file) : '',
            project:
              (status?.project?.path ?? '')
                .replace(/[\\/]+$/, '')
                .split(/[\\/]/)
                .pop() ?? '',
          })
          setText(filled)
          placeCaret(filled.length)
        })
        .catch((e: unknown) => toast(tr('prompts.loadFailed', { error: (e as Error).message })))
    } else if (command) {
      setText((command.invocation === 'skill' ? '$' : '/') + command.name + ' ')
      setCommandDismissed(true)
      ref.current?.focus()
    }
  }

  /** 改了文字后把光标放到指定位置（等这次渲染把新文字写进输入框） */
  const placeCaret = (at: number): void => {
    requestAnimationFrame(() => {
      if (!ref.current) return
      ref.current.setCaret(at)
      setCaret(at)
    })
  }
  // 语音输入（docs/ui/voice-input.md）：识别出的文字放到光标处，不自动发送
  const voice = useVoiceInput({
    onText: spoken => {
      const sel = ref.current?.selection() ?? { from: text.length, to: text.length }
      const next = insertSpoken(text, sel.from, sel.to, spoken)
      setText(next.text)
      placeCaret(next.caret)
    },
    onError: setError,
    onSetup: () =>
      toast(tr('voice.setup'), {
        action: { label: tr('voice.openSettings'), run: () => settings.openSettings('assist') },
      }),
  })
  // 快捷键（默认 Alt+V）和点麦克风一样：按一次开始、再按一次结束并识别；只在这个对话区生效
  const voiceToggle = useRef(voice.toggle)
  voiceToggle.current = voice.toggle
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const main = shellRef.current?.closest('main')
      if (!main || !TOGGLE_VOICE.match(e) || !keyForConversation(main, e)) return
      e.preventDefault()
      voiceToggle.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  /** 读一个会话最后几轮放进附件（replace：改轮数，原地换掉这个会话的卡片，卡片已删就不加回）；await 之后按最新的草稿改，按会话找（连改两次时第一次已换掉了旧 id） */
  const addQuote = async (sessionId: string, count: number, replace = false): Promise<void> => {
    const bridge = window.pixelsky?.engine
    if (!bridge) return
    const quote = await bridge.quoteSession(sessionId, count)
    if (!quote.turns) throw new Error(tr('composer.quote.empty'))
    const file = quoteAttachment({ sessionId, count, at: Date.now() }, quote)
    await fileDraft.update(current =>
      replace
        ? current.map(f => (quoteInfo(f.id)?.sessionId === sessionId ? file : f))
        : [...current.filter(f => quoteInfo(f.id)?.sessionId !== sessionId), file],
    )
  }
  const chooseMention = (index: number): void => {
    if (!mention || caret === null) return
    const session = sessionChoices[index - mentions.entries.length]
    if (session) {
      // 去掉 @词，会话放进附件区的卡片
      setText(text.slice(0, mention.start) + text.slice(caret))
      placeCaret(mention.start)
      void addQuote(session.id, QUOTE_DEFAULT).catch((err: Error) => setError(err.message))
      return
    }
    const entry = mentions.entries[index]
    if (!entry) return
    const next = applyMention(text, mention, caret, entry)
    setText(next.text)
    placeCaret(next.caret)
  }

  const requestSource = (next: CreditSource): void => {
    if (!live || next === live.source) return
    if (live.started) setConfirmSource({ source: next, choice: null })
    else void live.setSource(next).catch((e: unknown) => setError((e as Error).message))
  }
  /**
   * 模型菜单里换到别的通道 / 引擎：已开始的对话先确认（换通道会重启引擎并接上原对话，换引擎会把之前的对话交接过去，
   * docs/ui/model-channels.md §2.3）。已记着「下一条消息换引擎」时选回原来的引擎只是撤销，同通道就不用确认
   */
  const requestChoice = (choice: ChannelChoice): void => {
    if (!live) return
    const undoEngine =
      !!live.pendingEngine && choice.engine === live.sessionEngine?.id && choice.channel === live.channel
    if (live.started && !undoEngine) setConfirmSource({ source: sourceOfChannel(choice.channel), choice })
    else void live.applyChoice(choice).catch((e: unknown) => setError((e as Error).message))
  }

  // 换会话时收起确认
  const sessionId = live?.sessionId ?? null
  useEffect(() => setConfirmSource(null), [sessionId])

  // 对话流里错误卡片的按钮（features/engine/sourceActions.ts）：只处理发给这个会话的
  const actionRef = useRef<(a: SourceAction) => void>(() => undefined)
  const retrying = useRef(false)
  actionRef.current = a => {
    // 重试：用输入框现在选的模型和线路发一条「继续」，接着出错前的上下文做；连点只发一次
    if (a === 'retry') {
      if (!live || live.running || retrying.current) return
      retrying.current = true
      setError(null)
      void live
        .submit(tr('session.live.NoticeActions.retryMessage'))
        .catch((e: unknown) => setError((e as Error).message))
        .finally(() => (retrying.current = false))
    } else if (a === 'compact-retry') {
      // 上下文超限：先把 /compact 排进队列，再发「继续」——它排在压缩后面，压缩完才轮到；压缩发不出去（引擎不支持、正忙）就不发了
      if (!live || live.running || retrying.current || !live.sessionId) return
      retrying.current = true
      setError(null)
      const id = live.sessionId
      const b = bridge
      void compactThenRetry(b ? () => b.compact(id) : undefined, () =>
        live.submit(tr('session.live.NoticeActions.retryMessage')),
      )
        .catch((e: unknown) => setError(translateMessage((e as Error).message)))
        .finally(() => (retrying.current = false))
    } else if (a === 'open-menu') setMenuOpen(true)
    else if (a === 'use-self') requestSource('self')
    else if (a === 'use-platform') requestSource('platform')
    else if (a === 'open-account') settings.openSettings('account')
    else if (a === 'sign-in') void account.login()
    else if (a === 'edit-provider') settings.openSettings('models')
  }
  useEffect(() => {
    if (!sessionId) return
    const on = (e: Event): void => {
      const d = (e as CustomEvent<{ sessionId?: string; action?: SourceAction }>).detail
      if (d?.sessionId !== sessionId || !d.action) return
      // 侧栏悬停卡同时记了一份「打开后再做」，这里接住了就不再重复执行
      takePendingSourceAction(sessionId)
      actionRef.current(d.action)
    }
    // 侧栏悬停卡里的「重试」「改线路」：先打开会话，输入框挂上后在这里执行
    const waiting = takePendingSourceAction(sessionId)
    if (waiting) actionRef.current(waiting)
    window.addEventListener(SOURCE_ACTION_EVENT, on)
    return () => window.removeEventListener(SOURCE_ACTION_EVENT, on)
  }, [sessionId])

  useLayoutEffect(() => {
    const shell = shellRef.current
    const pane = shell?.closest('main')
    if (!shell || !pane) return
    const measure = (): void => {
      if (!shell.clientWidth || !pane.clientHeight) return
      // 工具行可能和输入区同行，操作按钮也可能另起一行，按整块的实际高度扣除。
      const overhead = shell.offsetHeight - (ref.current?.dom?.offsetHeight ?? 56)
      setMaxHeight(Math.max(56, Math.floor(pane.clientHeight / 2) - overhead))
    }
    measure()
    // 窗格过渡期间不量，结束后补一次（不然每帧重渲染输入框）
    const observer = settledResizeObserver(measure)
    observer.observe(shell)
    observer.observe(pane)
    return () => observer.disconnect()
  }, [style])

  const attachmentCount = items.length + images.length + textFiles.length + (annotationDraft ? 1 : 0)
  // 用到才长高（docs/ui/composer-grow.md）：没点进去、没有字时收成一行；极简模式、拖过高度的不收
  const collapsed = composerCollapsed({
    minimal,
    focused,
    text,
    composerHeight,
    autoHeight,
    dragging: draggingImages,
    reading: !!reading,
  })
  // 高度：没拖过时跟着内容长，最多 MAX_ROWS 行（再不超过窗格一半）；拖过就用拖的高度；关了自动高度且没拖过就停在默认行数
  const automaticMax = Math.min(LINE_HEIGHT * MAX_ROWS + paddingY, maxHeight)
  // 方案 D 的附件：平时收成「N 项」，点它或新加了附件才展开；输入框收起时跟着收
  const [tray, setTray] = useState(false)
  const lastCount = useRef(attachmentCount)
  useEffect(() => {
    if (collapsed) setTray(false)
    else if (attachmentCount > lastCount.current) setTray(true)
    lastCount.current = attachmentCount
  }, [collapsed, attachmentCount])
  const folded = collapsed || (lean && !tray)
  // 方案 D 只有一行时（docs/ui/composer-align.md 方案 B）：字和「＋」、麦克风在框里竖直居中，拖高过的框也不再字在顶上、按钮在底边。
  // 方案 D 的高度和行数只看文字那几行（linesHeight）再加平常的边距：居中时边距跟着框变大，拿含边距的内容高度算框高会
  // 框高 → 边距 → 框高越喂越高（行高量出 24.3 这种小数、向上取整后每次 +1 长到上限，拖高再恢复自动高度也停在原处）
  const leanHeight = Math.ceil(linesHeight) + COMPACT_PADDING_Y
  const textHeight = Math.max(
    collapsed || lean
      ? LINE_HEIGHT + COMPACT_PADDING_Y
      : minimal
        ? 56
        : Math.min(LINE_HEIGHT * OPEN_ROWS + paddingY, maxHeight),
    composerHeight !== null
      ? Math.min(composerHeight, maxHeight)
      : autoHeight
        ? Math.min(lean ? leanHeight : contentHeight, automaticMax)
        : 0,
  )

  const oneLine = lean && Math.round(linesHeight / LINE_HEIGHT) <= 1
  // 按这一行实际多高居中（带粘贴标签、emoji 的行可能比 24 高），文字区正好放得下，不冒「第几行」
  const linePad = oneLine ? Math.max(COMPACT_PADDING_Y / 2, (textHeight - linesHeight) / 2) : COMPACT_PADDING_Y / 2
  // 拖过高度时的「恢复自动高度」：方案 D 放在下面一排，其余照旧骑在卡片上边
  const autoHeightButton = composerHeight !== null && autoHeight && (
    <button
      type="button"
      data-composer-auto-height
      title={tr('composer.autoHeightHint')}
      onClick={() => setLayoutSize('composerHeight', null, true)}
      className={
        lean
          ? 'press inline-flex shrink-0 items-center text-fg-muted hover:bg-hover hover:text-fg'
          : 'composer-auto-height press absolute -top-2.5 right-5 z-10 inline-flex h-5 items-center rounded-full border border-line-card bg-popover px-2 text-label text-fg-muted hover:text-fg focus-visible:opacity-100'
      }
    >
      {lean && <MoveVertical size={13} strokeWidth={1.5} aria-hidden />}
      {tr('composer.autoHeight')}
    </button>
  )

  const remove = (id: string) => setItems(list => list.filter(a => a.id !== id))
  const files = items.filter(a => a.kind !== 'mode')
  const modes = items.filter(a => a.kind === 'mode')
  const hasText = text.trim().length > 0
  const running = !!live?.running
  const stopWithMain = useStopBackgroundAgents()
  const providers = useProviders()
  const hasContent = hasText || images.length > 0 || textFiles.length > 0 || !!annotationDraft
  // 带了音频：Codex、模型能听才发；别的引擎照普通文件按路径发（docs/ui/codex-audio-input.md §3）
  const withAudio = textFiles.some(file => file.audio)
  const audioEngine = !!live?.engine?.caps.audioInput
  const audioModel = live?.model ?? null
  const audioProviderModel = providers.providers
    .find(p => p.id === live?.providerId)
    ?.models.find(m => m.id === audioModel)
  const audioOk = hearsAudio({
    engineAudio: audioEngine,
    source: live?.source ?? 'self',
    model: audioModel,
    // 没手动指定时先按模型资料（docs/magpie-learn.md 第 1 条），和主进程写进 Codex 目录的一致
    explicit: audioProviderModel?.audio ?? audioProviderModel?.info?.audio,
    groupAudio: platformCatalog.groups.find(g => g.id === live?.groupId)?.audio_input === true,
  })
  const audioNote: AudioNote | null = !withAudio
    ? null
    : !audioEngine
      ? { tone: 'info', text: tr('composer.audio.otherEngine') }
      : audioOk
        ? { tone: 'ok', text: tr('composer.audio.hears', { p0: audioModel ?? '' }) }
        : {
            tone: 'warn',
            text:
              live?.source === 'platform'
                ? tr('composer.audio.platform')
                : tr('composer.audio.cannot', { p0: audioModel ?? tr('composer.audio.thisModel') }),
          }
  // 听不了只提示，音频按路径发（引擎那边兜底），不拦发送
  const canSend = hasContent && !busy && !reading && !imageDraft.loading && !fileDraft.loading

  /** 读附件排队进行，读的时候发送键不可用；取消时不等卡住的那个，队列照样往下走 */
  const read = (work: (signal: AbortSignal) => Promise<void>): void => {
    const controller = (readAbort.current ??= new AbortController())
    const { signal } = controller
    setReading(n => n + 1)
    pendingReads.current++
    adding.current = adding.current.then(async () => {
      try {
        if (signal.aborted) return
        const cancelled = new Promise<never>((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        )
        await Promise.race([work(signal), cancelled])
        setError(null)
      } catch (error) {
        if (!signal.aborted) setError((error as Error).message)
      } finally {
        pendingReads.current--
        setReading(n => n - 1)
        if (!pendingReads.current && readAbort.current === controller) readAbort.current = null
      }
    })
    void adding.current
  }
  const cancelReading = (): void => {
    readAbort.current?.abort()
    readAbort.current = null
  }

  /** 拖进来、粘贴、从「+」选的文件：可解析的文字照常附上，其余用目标机器可读的路径引用 */
  const addFiles = (files: FileList | File[]): void => {
    const list = [...files]
    const imageFiles = list.filter(isImageFile)
    const pathImages = imageFiles.filter(isOversizeImage)
    const pictures = imageFiles.filter(file => !pathImages.includes(file))
    const others = [...list.filter(file => !isImageFile(file)), ...pathImages]
    if (pictures.length) addImages(pictures)
    if (!others.length) return
    if (textFiles.length + others.length > MAX_FILE_COUNT) {
      setError(tr('composer.file.tooMany'))
      return
    }
    const workspace = composerWorkspace(live?.sessionId, status, draftKey)
    const local = machineOf(workspace?.sessionId ?? workspace?.projectId) === 'local'
    const controller = new AbortController()
    /** 把文件传到目标机器的暂存目录；排队，一次只传一个，界面显示当前这个的进度 */
    const send = (file: File): Promise<string> => {
      if (!workspace) return Promise.reject(new Error(tr('composer.file.stageUnavailable')))
      const run = async (): Promise<string> => {
        setUpload({ name: file.name || 'attachment', sent: 0, total: file.size })
        try {
          return await stageFile(file, workspace, {
            signal: controller.signal,
            onProgress: sent => setUpload({ name: file.name || 'attachment', sent, total: file.size }),
          })
        } finally {
          setUpload(null)
        }
      }
      const next = uploads.current.then(run, run)
      uploads.current = next.catch(() => undefined)
      return next
    }
    const reference = async (file: File, path: string): Promise<FileAttachment> =>
      pathReference(file, path || (await send(file)), !path)
    const withPath = async (file: File): Promise<FileAttachment> => {
      const path = local ? (window.pixelsky?.pathForFile(file) ?? '') : ''
      // 音频：按路径引用，另外解码出时长和波形；解码不了就是普通文件（docs/ui/codex-audio-input.md §3）
      if (isAudioFile(file)) {
        const doc = await reference(file, path)
        const audio = await audioInfo(file).catch(() => null)
        if (!audio) return doc
        audioUrls.set(doc.id, URL.createObjectURL(file))
        return { ...doc, audio }
      }
      const doc = await readOrReference(file, () => reference(file, path))
      if (doc.pathOnly) return doc
      if (path) return { ...doc, path }
      if (doc.tail === undefined && doc.omitted === undefined) return doc
      // 远程会话（或没有本机路径）的大文本：照旧内联开头和结尾，另外把全文暂存到目标机器，智能体按路径读省略的部分；
      // 传不上去时退回只带开头结尾（取消照样算取消）
      try {
        return { ...doc, path: await send(file), staged: true }
      } catch (error) {
        if ((error as Error).name === 'AbortError') throw error
        return doc
      }
    }
    read(async signal => {
      uploadAbort.current = controller
      signal.addEventListener('abort', () => controller.abort(), { once: true })
      try {
        // 读文本并行；上传在 send 里排队。一个失败不耽误别的：成的照常加进来，失败的说原因（只是取消的不算错）
        const results = await Promise.allSettled(others.map(withPath))
        if (signal.aborted) {
          // 取消了：已经传到目标机器暂存目录的副本删掉
          for (const r of results)
            if (r.status === 'fulfilled' && r.value.staged && r.value.path) void discardStaged(r.value.path, workspace)
          return
        }
        const loaded = results.flatMap(r => (r.status === 'fulfilled' ? [r.value] : []))
        if (loaded.length) await updateFiles(key, current => [...current, ...loaded])
        const failed = results.find(
          (r): r is PromiseRejectedResult => r.status === 'rejected' && (r.reason as Error)?.name !== 'AbortError',
        )
        if (failed) throw failed.reason
      } finally {
        if (uploadAbort.current === controller) uploadAbort.current = null
      }
    })
  }

  const addImages = (list: File[]): void => {
    if (list.length === 0) return
    if (live?.engine && live.engine.caps.imageInput !== true) {
      setError(tr('composer.attachment.unsupportedEngine'))
      return
    }
    if (images.length + list.length > MAX_IMAGE_COUNT) {
      setError(tr('composer.attachment.tooMany'))
      return
    }
    // 要转成 PNG 的（BMP 这类）原文件大小不算数，转完再算
    const already = images.reduce((sum, image) => sum + image.bytes, 0)
    if (already + list.reduce((sum, file) => sum + (needsConversion(file) ? 0 : file.size), 0) > MAX_IMAGE_TOTAL) {
      setError(tr('composer.attachment.totalTooLarge'))
      return
    }
    read(async signal => {
      // 和文件一样：一张读不了（HEIC 这类）不耽误别的
      const results = await Promise.allSettled(list.map(readImage))
      if (signal.aborted) return
      const loaded = results.flatMap(r => (r.status === 'fulfilled' ? [r.value] : []))
      if (already + loaded.reduce((sum, image) => sum + image.bytes, 0) > MAX_IMAGE_TOTAL)
        throw new Error(tr('composer.attachment.totalTooLarge'))
      if (loaded.length) await updateImages(key, current => [...current, ...loaded])
      const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')
      if (failed) throw failed.reason
    })
  }

  /** 拖进来 / 粘贴的东西里分出文件夹（GitHub #15）：文件夹插成 @路径，其余照常当附件。要在事件里同步读 */
  const splitFolders = (transfer: DataTransfer): { folders: string[]; files: File[] } => {
    const folders: string[] = [],
      files: File[] = []
    const items = [...transfer.items].filter(item => item.kind === 'file')
    if (!items.length) return { folders, files: [...transfer.files] }
    for (const item of items) {
      const file = item.getAsFile()
      if (!file) continue
      if (item.webkitGetAsEntry()?.isDirectory) folders.push(window.pixelsky?.pathForFile(file) ?? '')
      else files.push(file)
    }
    return { folders, files }
  }

  /** 文件夹写成 @路径 插到光标处：工作目录里的用相对路径；远程机器上的会话看不到本机文件夹 */
  const addFolders = (paths: string[]): void => {
    if (!paths.length) return
    const workspace = composerWorkspace(live?.sessionId, status, draftKey)
    if (machineOf(workspace?.sessionId ?? workspace?.projectId) !== 'local') {
      setError(tr('composer.folder.remote'))
      return
    }
    if (paths.some(path => !path)) {
      setError(tr('composer.folder.noPath'))
      return
    }
    const insert = paths.map(path => folderMention(path, status?.project?.path)).join('')
    const sel = ref.current?.selection() ?? { from: text.length, to: text.length }
    const next = insertAt(text, sel.from, sel.to, insert)
    setText(next.text)
    setError(null)
    placeCaret(next.caret)
  }

  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    setDraggingImages(false)
    const { folders, files } = splitFolders(event.dataTransfer)
    addFolders(folders)
    addFiles(files)
  }

  const submitCloudImage = async (options: CloudImageOptions): Promise<void> => {
    const prompt = text.trim()
    if (!prompt) {
      setError(tr('cloudImage.needPrompt'))
      return
    }
    if (!live?.sessionId || submitting.current || pendingReads.current) return
    const group = cloudGroups.find(g => g.id === options.groupId)
    if (
      costCheck(group, options, images.length, account.account?.balance ?? null, account.account?.currency ?? 'USD')
        .short
    ) {
      setError(tr('cloudImage.short', { balance: String(account.account?.balance ?? 0) }))
      return
    }
    submitting.current = true
    setBusy(true)
    setError(null)
    try {
      await window.pixelsky!.image.generate({
        sessionId: live.sessionId,
        groupId: options.groupId,
        groupName: group?.name ?? '',
        prompt,
        size: options.size,
        n: images.length ? 1 : options.n,
        quality: options.quality,
        references: images,
      })
      setText(current => (current === text ? '' : current))
      if (images.length) {
        const used = new Set(images.map(image => image.id))
        await updateImages(key, current => current.filter(image => !used.has(image.id)))
      }
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
      submitting.current = false
      ref.current?.focus()
    }
  }
  /** jump：运行中发出后马上插队（docs/ui/queue-ctrl-enter.md）；空闲时和普通发送一样 */
  const submit = async (jump = false): Promise<void> => {
    if (cloudImage && canCloudImage) return submitCloudImage(cloudImage)
    const side = onSideQuestion ? /^\/btw\s+([\s\S]+)$/.exec(text.trim()) : null
    if (side) {
      const refused = onSideQuestion!(side[1].trim())
      if (refused) setError(refused)
      else setText('')
      return
    }
    // oh-my-pi 的 /export：打开导出对话框，不让它悄悄写进项目目录（docs/omp-engine.md §13.3）
    if (live?.engine?.id === 'omp' && live.sessionId && /^\/export(\s|$)/.test(text.trim())) {
      openExport({ sessionId: live.sessionId, format: 'omp' })
      setText('')
      return
    }
    // 手打 /resume [关键词 | 完整 id] 回车：打开选择框，不发给 Claude
    const resume = resumeCommand ? parseResumeCommand(text) : null
    if (resume) {
      openResume(resume)
      return
    }
    // 手打整段 /fast、/plan 这类回车：像素星空自己处理，不发给引擎；带参数的、表里没有的、让给引擎的照旧发
    const typed = appContext ? typedAppCommand(text) : null
    if (typed && appCommands.some(c => c.name === typed)) {
      const refused = runAppCommand(typed, appContext!)
      if (refused) setError(refused)
      else setText('')
      return
    }
    if (!live) {
      if (hasContent) comingSoon(translate('发送'))
      return
    }
    // Codex、oh-my-pi 的 /goal（docs/ui/codex-goal.md §2）：进程在跑时直接改目标，不排队、不发给模型；
    // 不是这两种会话、进程没在跑、带了附件时照普通消息发（会话启动后由会话自己处理，Claude Code 有自己的 /goal）
    const goal = images.length || textFiles.length ? null : parseGoalCommand(text)
    if (goal && canSend && !submitting.current && !pendingReads.current) {
      const typed = text
      submitting.current = true
      setBusy(true)
      setError(null)
      let handled = true
      try {
        const done = await live.goal(goal)
        if (done) {
          setText(current => (current === typed ? '' : current))
          toast(goalResultText(goal, done.goal, live.engine?.id))
        } else handled = false
      } catch (err) {
        setError((err as Error).message)
      } finally {
        setBusy(false)
        submitting.current = false
      }
      if (handled) {
        ref.current?.focus()
        return
      }
    }
    if (!canSend || submitting.current || pendingReads.current) return
    submitting.current = true
    const sent = text
    // 网页批注卡：文字块和截图并进这条消息；斜杠命令原样发（composeWithAnnotations）
    const message = composeWithAnnotations(sent, images, annotationDraft)
    const imageSignature = [...message.images, ...textFiles].map(attachment => attachment.id).join(',')
    if (submission.current?.text !== message.text || submission.current.images !== imageSignature)
      submission.current = { text: message.text, images: imageSignature, id: crypto.randomUUID() }
    // 队列项的 id 就是这次发送的 id；在 await 之前定好要不要插队
    const jumpId = jump && running ? submission.current.id : null
    setBusy(true)
    setError(null)
    try {
      await live.submit(message.text, submission.current.id, message.images, textFiles)
      // 插队没成（正在停止等）：消息已经在队列里，输入框照常清空，原因显示出来
      // shortcut: 入队后这一轮刚好结束、消息已自己发出时也会报「已经开始交付」，常见了再按回执区分
      if (jumpId) void live.runQueuedNow(jumpId).catch((err: Error) => setError(err.message))
      if (message.sent) setAnnotationDraft(key, null)
      // 发出去的暂存副本归消息了：之后分叉、回退放回输入框再移除，不能删它
      releaseStaged(textFiles.flatMap(file => (file.staged && file.path ? [file.path] : [])))
      setText(current => (current === sent ? '' : current))
      const sentIds = new Set([...images, ...textFiles].map(attachment => attachment.id))
      if (images.length) await updateImages(key, current => current.filter(image => !sentIds.has(image.id)))
      if (textFiles.length) await updateFiles(key, current => current.filter(file => !sentIds.has(file.id)))
      submission.current = null
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
      submitting.current = false
      ref.current?.focus()
    }
  }

  const prediction = usePrediction(
    live,
    !isDemo &&
      !cloudImage &&
      !optimizer.running &&
      !live?.awaitingApproval &&
      !images.length &&
      !textFiles.length &&
      !annotationDraft &&
      !!live &&
      predictionQueueReady(live.queue) &&
      machineOf(resumeWorkspace?.sessionId ?? resumeWorkspace?.projectId) === 'local',
    text === '',
  )
  const suggestion = live && !running && text === '' ? live.suggestion || prediction.suggestion : null
  const stop = (): void => void live?.stop().catch((err: Error) => setError(err.message))

  // 输入框是 CodeMirror（composerInput/ComposerInput.tsx），这里拿到的是原生键盘事件，先于编辑器自己的按键处理
  const onKeyDown = (e: KeyboardEvent): void => {
    if (isComposingKey(e)) return
    if (e.key === 'Enter' && e.repeat && !e.shiftKey) {
      e.preventDefault()
      return
    }
    // 优化提示词（docs/ui/prompt-optimize.md）：Ctrl+Shift+E 开始，改写中 Esc 停下
    if (live && optimizer.enabled && (e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'KeyE') {
      e.preventDefault()
      optimizer.start()
      return
    }
    // 语音输入的 Esc 取消在 useVoiceInput 里（窗口级，焦点不在输入框也算），到不了这里
    if (optimizer.running && e.key === 'Escape') {
      e.preventDefault()
      optimizer.stop()
      return
    }
    if (commandQuery !== undefined && !commandDismissed) {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setCommandDismissed(true)
        return
      }
      if (commandMatches.length && ['ArrowDown', 'ArrowUp', 'Tab', 'Enter'].includes(e.key) && !e.shiftKey) {
        e.preventDefault()
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          setCommandIndex(
            index =>
              (Math.min(index, commandMatches.length - 1) + (e.key === 'ArrowDown' ? 1 : -1) + commandMatches.length) %
              commandMatches.length,
          )
        } else chooseCommand(activeCommandIndex)
        return
      }
    }
    if (mention) {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setMentionDismissed(true)
        return
      }
      // 列表还是上一次查询的结果（新的正在找）时，Enter / Tab 先不选，免得选中旧结果
      if (mentionCount && ['ArrowDown', 'ArrowUp', 'Tab', 'Enter'].includes(e.key) && !e.shiftKey) {
        e.preventDefault()
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          const n = mentionCount
          setMentionIndex(index => (Math.min(index, n - 1) + (e.key === 'ArrowDown' ? 1 : -1) + n) % n)
        } else if (!mentions.loading) chooseMention(activeMentionIndex)
        return
      }
    }
    // 回复进行中按 Esc 停止，和停止按钮一样（docs/ui/conversation-ux.md §2.5）
    if (escapeStops(e, running)) {
      e.preventDefault()
      stop()
      return
    }
    // 输入建议：输入框为空时按 Tab 填入（docs/engines.md §15.5）
    if (e.key === 'Escape' && prediction.suggestion) {
      e.preventDefault()
      e.stopPropagation()
      prediction.dismiss()
      return
    }
    if (e.key === 'Tab' && !e.shiftKey && suggestion) {
      e.preventDefault()
      setText(suggestion)
      return
    }
    // 输入法正在选字时的回车不是发送
    const kind = enterKind(e, running)
    if (!kind) return
    e.preventDefault()
    void submit(kind === 'jump')
  }
  const mod = isMac ? '⌘' : 'Ctrl'

  // 方案一（docs/ui/composer-style.md）：两种风格共用按钮顺序。停止始终在最右，和前面的输入操作隔开。
  const sendControls = (
    <div className={cn('composer-send-controls flex shrink-0 items-center gap-1', chatgpt ? 'pr-3 pb-2.5' : 'pr-2')}>
      <VoiceButton voice={voice} size={lean || minimal ? 24 : 32} stopOnly />
      {hasContent && running && live && (
        <button
          key="jump"
          type="button"
          data-composer-jump
          aria-label={tr('session.QueuedMessages.runNext')}
          aria-disabled={!canSend}
          title={tr('session.Composer.jumpEnter', { mod })}
          onClick={() => void submit(true)}
          className={cn(
            'no-drag inline-flex size-8 shrink-0 items-center justify-center rounded-md',
            canSend ? 'press text-fg-muted hover:bg-hover hover:text-fg' : 'text-fg-muted opacity-40',
          )}
        >
          <FastForward size={16} strokeWidth={1.5} />
        </button>
      )}
      {hasContent && (
        <button
          key="send"
          type="button"
          data-composer-send
          aria-label={running ? translate('加入队列') : translate('发送')}
          aria-disabled={!canSend}
          title={running ? translate('加入队列（Enter）') : translate('发送（Enter）')}
          onClick={() => void submit()}
          className={cn(
            'no-drag inline-flex size-8 shrink-0 items-center justify-center rounded-md',
            canSend ? 'press text-accent-fg hover:bg-hover' : 'text-fg-muted opacity-40',
          )}
        >
          <CornerDownLeft size={16} strokeWidth={1.5} />
        </button>
      )}
      {running && (
        <>
          <span aria-hidden className="mx-[3px] h-3.5 w-px shrink-0 bg-line-composer" />
          <button
            key="stop"
            type="button"
            aria-label={translate('停止')}
            title={
              live?.backgroundAgents && stopWithMain
                ? tr('subagentStop.stopTooltip', { n: live.backgroundAgents })
                : translate('停止当前任务并暂停队列（Esc）')
            }
            onClick={stop}
            className="press no-drag inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-selected text-fg-secondary hover:text-fg"
          >
            <Square size={12} strokeWidth={0} fill="currentColor" />
          </button>
        </>
      )}
    </div>
  )

  // 「＋」和它的菜单：平时在工具行最左，极简模式在输入行最左
  const addControl = (
    <span className="relative">
      <IconButton
        icon={Plus}
        label={tr('composer.menu.add')}
        size={inRow ? 24 : 32}
        active={addMenu}
        onClick={() => setAddMenu(value => !value)}
      />
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={event => {
          if (event.currentTarget.files) addFiles(event.currentTarget.files)
          event.currentTarget.value = ''
          setAddMenu(false)
        }}
      />
      {/* 「+」菜单：图片或文件 / 引用文件（@）/ 命令（/），docs/ui/workbench-ux-3.md §2.6 */}
      <Popover open={addMenu} onClose={() => setAddMenu(false)} side="top" offset={8} className="w-52">
        <PopoverItem
          icon={<Paperclip size={15} strokeWidth={1.5} />}
          onClick={() => {
            setAddMenu(false)
            fileInput.current?.click()
          }}
        >
          {tr('composer.file.add')}
        </PopoverItem>
        {canCloudImage && (
          <PopoverItem
            icon={<ImageIcon size={15} strokeWidth={1.5} />}
            onClick={() => {
              setAddMenu(false)
              setCloudImage(initialOptions(cloudGroups))
              ref.current?.focus()
            }}
          >
            {tr('cloudImage.menu')}
          </PopoverItem>
        )}
        {canMention && (
          <PopoverItem
            icon={<AtSign size={15} strokeWidth={1.5} />}
            hint="@"
            onClick={() => {
              setAddMenu(false)
              const sel = ref.current?.selection() ?? { from: text.length, to: text.length }
              const next = insertMention(text, sel.from, sel.to)
              setText(next.text)
              placeCaret(next.caret)
            }}
          >
            {tr('composer.menu.file')}
          </PopoverItem>
        )}
        {menuCommands.length > 0 && (
          <PopoverItem
            icon={<SquareSlash size={15} strokeWidth={1.5} />}
            hint="/"
            disabled={!!text.trim()}
            title={text.trim() ? tr('composer.menu.commandAtStart') : undefined}
            onClick={() => {
              setAddMenu(false)
              setText('/')
              placeCaret(1)
            }}
          >
            {tr('composer.menu.command')}
          </PopoverItem>
        )}
      </Popover>
    </span>
  )

  return (
    <>
      {/* 语音输入时的悬浮胶囊（时长、音量条、提示、取消）：按 ComposerArea 的 .composer-area 定位，浮在整个输入区（状态栏、排队消息）上面，不压住它们（docs/ui/voice-aura.md §6） */}
      <VoiceBars voice={voice} />
      {live && (
        <GoalBar
          sessionId={live.sessionId}
          onAction={action => live.goal(action)}
          // Claude Code 的目标栏按钮发 /goal 命令，和在输入框里打一样（对话里看得到，正在运行时排在这一轮后面）
          onCommand={text => live.submit(text)}
        />
      )}
      {live && <SessionCheckBar sessionId={live.sessionId} />}
      {(live ?? demoQueue) && (
        <QueuedMessages
          live={(live ?? demoQueue)!}
          sessionId={live?.sessionId ?? null}
          onPrepareRecall={async recalled => {
            if (!recalled.attachments?.length && !recalled.files?.length) return
            const restored = new Set<string>()
            if (recalled.attachments?.length)
              await updateImages(key, current => {
                const added = recalled.attachments!.filter(image => !current.some(existing => existing.id === image.id))
                added.forEach(image => restored.add(image.id))
                return [...current, ...added]
              })
            if (recalled.files?.length)
              await updateFiles(key, current => {
                const added = recalled.files!.filter(file => !current.some(existing => existing.id === file.id))
                added.forEach(file => restored.add(file.id))
                return [...current, ...added]
              })
            return async () => {
              await updateImages(key, current => current.filter(image => !restored.has(image.id)))
              await updateFiles(key, current => current.filter(file => !restored.has(file.id)))
            }
          }}
          onRecall={recalled => {
            setText(current => (current && recalled ? `${current}\n${recalled}` : current || recalled))
            ref.current?.focus()
          }}
        />
      )}
      {live?.sessionId && <McpLoginNotice key={live.sessionId} sessionId={live.sessionId} />}
      {!minimal && (
        <ComposerStatusBar
          live={status}
          extra={statusExtra}
          git={live ? folderWorkspace(live.sessionId, status, draftKey) : null}
          isolatedTab={newTask && !live?.sessionId ? key : undefined}
        />
      )}
      <div
        data-composer-style={style}
        data-planning={live?.planning || undefined}
        data-composer-collapsed={collapsed || undefined}
        data-composer-folded={folded || undefined}
        data-composer-lean={lean || undefined}
        style={chatgpt ? artStyle : undefined}
        className={cn('composer-shell relative', chatgpt && CARD_STYLE)}
        ref={shellRef}
        onFocus={e => {
          // 点上边的拖动条不算点进来：不然收着的输入框一按下就展开，上边跑到上面去，双击的第二下就点空了
          if (!(e.target as HTMLElement).closest('.composer-resize-top')) setFocused(true)
        }}
        onBlur={e => {
          const next = e.relatedTarget as HTMLElement | null
          // 焦点去了卡片外面别的控件（Tab 出去、点了别的输入框）才收；还在卡片里、去了它的弹层、去向不明的不在这里收
          if (!next || e.currentTarget.contains(next) || next.closest(POPUP)) return
          setFocused(false)
        }}
      >
        {minimal && (
          <ComposerStatusBar
            live={status}
            extra={statusExtra}
            git={live ? folderWorkspace(live.sessionId, status, draftKey) : null}
            isolatedTab={newTask && !live?.sessionId ? key : undefined}
            float
          />
        )}
        <div
          onDragEnter={e => {
            if (e.dataTransfer.types.includes('Files')) {
              e.preventDefault()
              setDraggingImages(true)
            }
          }}
          onDragOver={e => {
            if (e.dataTransfer.types.includes('Files')) e.preventDefault()
          }}
          onDragLeave={e => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setDraggingImages(false)
          }}
          onDrop={onDrop}
          onContextMenu={e => {
            // 只接卡片留白，编辑器、图片和工具按钮各自处理。
            const el = e.target
            if (e.defaultPrevented || !(el instanceof Element) || !e.currentTarget.contains(el)) return
            if (
              el !== e.currentTarget &&
              !el.matches('.composer-input-row, [data-composer-attachments], [data-image-attachments]')
            )
              return
            e.preventDefault()
            ref.current?.openMenu(e.clientX, e.clientY)
          }}
          data-planning={live?.planning || undefined}
          style={chatgpt ? undefined : artStyle}
          className={cn('composer-core relative', !chatgpt && CARD_STYLE, draggingImages && 'ring-2 ring-accent')}
        >
          {draggingImages && (
            <div className="pointer-events-none absolute inset-1 z-20 flex items-center justify-center rounded-xl border-2 border-dashed border-accent-line bg-accent-soft/80 text-ui font-medium text-accent-fg">
              {tr('composer.file.drop')}
            </div>
          )}
          {commandQuery !== undefined && !commandDismissed && (
            <CommandMenu
              id={listId}
              commands={commandMatches}
              selected={activeCommandIndex}
              onChoose={chooseCommand}
              onSettings={() => {
                setCommandDismissed(true)
                settings.openSettings('skills')
              }}
            />
          )}
          {mention && (
            <MentionMenu
              id={mentionListId}
              entries={mentions.entries}
              loading={mentions.loading}
              selected={activeMentionIndex}
              onChoose={chooseMention}
              sessions={sessionChoices}
              sessionNote={sessionNote}
            />
          )}
          <ResizeHandle
            label={translate('调整输入框高度')}
            axis="y"
            className="composer-resize-top"
            scale={-1}
            value={textHeight}
            min={56}
            max={maxHeight}
            onChange={v => setLayoutSize('composerHeight', v)}
            onCommit={v => setLayoutSize('composerHeight', v, true)}
            onCancel={() => setLayoutSize('composerHeight', composerHeight, true)}
            onReset={() => setLayoutSize('composerHeight', null, true)}
          />
          {/* 拖过之后高度不再跟着内容变：给一个看得见的恢复入口（双击上边也行，但只有悬停提示里写着） */}
          {!lean && autoHeightButton}
          {live && live.permissionMode === 'full' && <FullAccessStrip live={live} />}
          {live?.planning && <PlanReadyBar live={live} />}
          {live && (
            <SourceHintBar
              live={live}
              confirm={confirmSource}
              onCancelConfirm={() => setConfirmSource(null)}
              onRequestSource={requestSource}
              onOpenMenu={() => setMenuOpen(true)}
            />
          )}
          {items.length > 0 && (
            <div data-composer-attachments className="flex flex-col gap-2 px-4 pt-3.5">
              {[files, modes]
                .filter(row => row.length > 0)
                .map((row, i) => (
                  <div key={i} className="flex flex-wrap gap-2">
                    {row.map(a => (
                      <AttachmentChip key={a.id} attachment={a} onRemove={() => remove(a.id)} />
                    ))}
                  </div>
                ))}
            </div>
          )}
          {annotationDraft && (
            <div data-composer-attachments className="px-4 pt-3.5">
              <AnnotationCard
                draft={annotationDraft}
                slash={isSlashCommand(text)}
                onReplace={(id, next) =>
                  setAnnotationDraft(key, {
                    ...annotationDraft,
                    shots: annotationDraft.shots.map(shot => (shot.id === id ? next : shot)),
                  })
                }
                onRemove={() => removeAnnotationDraft(key)}
              />
            </div>
          )}
          {images.length > 0 && (
            <div data-composer-attachments className={lean ? 'px-2.5 pt-2' : 'px-4 pt-3.5'}>
              <ImageAttachments
                images={images}
                chip={lean}
                onRemove={id => {
                  void imageDraft
                    .update(current => current.filter(image => image.id !== id))
                    .catch(error => setError((error as Error).message))
                }}
                onReplace={(id, next) => {
                  void imageDraft
                    .update(current => current.map(image => (image.id === id ? next : image)))
                    .catch(error => setError((error as Error).message))
                }}
              />
            </div>
          )}
          {textFiles.some(file => quoteInfo(file.id)) && (
            <div data-composer-attachments className="px-4 pt-3.5">
              <QuoteCards
                files={textFiles.filter(file => quoteInfo(file.id))}
                onCount={(id, count) => {
                  const info = quoteInfo(id)
                  if (info) void addQuote(info.sessionId, count, true).catch((err: Error) => setError(err.message))
                }}
                onRemove={id =>
                  void fileDraft
                    .update(current => current.filter(file => file.id !== id))
                    .catch(error => setError((error as Error).message))
                }
              />
            </div>
          )}
          {textFiles.some(file => !quoteInfo(file.id)) && (
            <div data-composer-attachments className="px-4 pt-3.5">
              <FileAttachments
                files={textFiles.filter(file => !quoteInfo(file.id))}
                audioNote={audioNote}
                onRemove={id => {
                  // 这个输入框自己传的、还没发出去的副本跟着删；分叉 / 回退放回来的指向原消息的副本，不删（discardStaged）
                  const removed = textFiles.find(file => file.id === id)
                  if (removed?.staged && removed.path)
                    void discardStaged(removed.path, composerWorkspace(live?.sessionId, status, draftKey))
                  void fileDraft
                    .update(current => current.filter(file => file.id !== id))
                    .catch(error => setError((error as Error).message))
                }}
              />
            </div>
          )}
          {!!reading && (
            <p role="status" className="flex min-w-0 items-center gap-2 px-4 pt-2 text-meta text-fg-muted">
              <span className="min-w-0 truncate">
                {upload
                  ? tr('composer.file.uploading', {
                      p0: upload.name,
                      p1: upload.total ? Math.floor((upload.sent / upload.total) * 100) : 100,
                      p2: fileSize(upload.sent),
                      p3: fileSize(upload.total),
                    })
                  : tr('composer.attachment.loading')}
              </span>
              <button
                type="button"
                className="press shrink-0 rounded px-1 text-fg-secondary hover:bg-hover hover:text-fg"
                onClick={() => (upload ? uploadAbort.current?.abort() : cancelReading())}
              >
                {tr(upload ? 'composer.file.cancelUpload' : 'composer.attachment.cancelReading')}
              </button>
            </p>
          )}
          {(imageDraft.error || fileDraft.error) && (
            <p role="status" className="px-4 pt-2 text-meta text-danger">
              {translateMessage(imageDraft.error ?? fileDraft.error)}
            </p>
          )}

          {cloudImage && canCloudImage && (
            <div className="px-3 pt-2">
              <CloudImageBar
                groups={cloudGroups}
                options={cloudImage}
                onChange={setCloudImage}
                onClose={() => setCloudImage(null)}
                references={images.length}
                balance={account.account?.balance ?? null}
                currency={account.account?.currency ?? 'USD'}
                onTopUp={() => settings.openSettings('account')}
              />
            </div>
          )}
          <div
            className="composer-input-row flex min-w-0 items-end"
            data-one-line={oneLine || undefined}
            style={oneLine ? ({ '--ci-center': `${linePad}px` } as CSSProperties) : undefined}
          >
            {inRow && <div className="composer-add-controls flex shrink-0 items-center">{addControl}</div>}
            {/* 收着时附件收成一个小按钮，点了展开（docs/ui/composer-grow.md）；方案 D 点进去也收着，点它才展开 */}
            {folded && attachmentCount > 0 && (
              <button
                type="button"
                data-composer-attachments-folded
                onClick={() => {
                  setTray(true)
                  ref.current?.focus()
                }}
                className="press mb-[7px] ml-3 inline-flex h-7 shrink-0 items-center rounded-md bg-hover px-2 text-meta text-fg-secondary hover:text-fg"
              >
                {tr(lean ? 'composer.attachmentsFoldedShort' : 'composer.attachmentsFolded', { n: attachmentCount })}
              </button>
            )}
            {/* 粘贴的长文本在这里折成标签（docs/ui/composer-paste-fold.md） */}
            <ComposerInput
              codexEffects={live?.engine?.id === 'codex'}
              ref={ref}
              composerKey={key}
              ariaControls={commandMatches.length ? listId : mention ? mentionListId : undefined}
              ariaActiveDescendant={
                commandMatches.length
                  ? `${listId}-${activeCommandIndex}`
                  : mention && mentionCount
                    ? `${mentionListId}-${activeMentionIndex}`
                    : undefined
              }
              value={text}
              autoFocus={autoFocus}
              completion={
                busy || mention || commandQuery !== undefined || menuOpen || addMenu ? null : prediction.inline
              }
              onChange={value => {
                setText(value)
                if (error) setError(null)
              }}
              onCaret={setCaret}
              onKeyDown={onKeyDown}
              onPasteFiles={data => {
                const { folders, files } = splitFolders(data)
                if (!files.length && !folders.length) return false
                addFolders(folders)
                addFiles(files)
                return true
              }}
              placeholder={
                cloudImage && canCloudImage
                  ? tr('cloudImage.placeholder')
                  : live?.awaitingApproval
                    ? tr('approvals.composerHint')
                    : running
                      ? tr('session.Composer.addMoreInstructionsEnter', { mod })
                      : suggestion
                        ? `${suggestion}（${translate('按 Tab 填入')}）`
                        : live?.planning
                          ? tr('planMode.placeholder')
                          : translate(composer.placeholder)
              }
              height={textHeight}
              auto={composerHeight === null && autoHeight}
              onContentHeight={(height, lines) => {
                setContentHeight(height)
                setLinesHeight(lines)
              }}
              tight={chatgpt}
              compact={collapsed || lean}
              className="text-prose text-fg"
            />
            {!chatgpt && sendControls}
          </div>

          {error && (
            <div className="px-4 pb-1.5 text-meta whitespace-pre-wrap text-danger">{translateMessage(error)}</div>
          )}
          <PromptOptimizeNote po={optimizer} />
        </div>

        <div
          className={cn(
            'composer-toolbar flex flex-wrap items-center gap-1',
            chatgpt ? 'pr-1 pb-2.5 pl-2.5' : 'px-1 pt-1.5',
          )}
        >
          {!inRow && addControl}
          {live ? (
            // 外包一层 contents：窄宽时 composerCompact.css 靠它把权限按钮收成只剩图标
            <span data-composer-permission data-composer-fold className="contents">
              <PermissionMenu
                mode={live.level}
                modes={live.permissionModes}
                onSelect={live.setLevel}
                planning={live.planning}
                onPlanning={live.setPlanning}
                engine={live.engine?.id}
                defaultMode={live.defaultPermissionMode}
                started={live.started}
              />
            </span>
          ) : (
            <button
              type="button"
              data-composer-fold
              title={translate('权限模式')}
              aria-label={translate('权限模式')}
              onClick={() => comingSoon(translate('权限模式'))}
              className="press no-drag inline-flex size-8 shrink-0 items-center justify-center rounded-md text-warn hover:bg-hover"
            >
              <ShieldOff size={16} strokeWidth={1.5} />
            </button>
          )}

          {live && optimizer.enabled && (
            <span data-composer-optimize data-composer-fold className="contents">
              <PromptOptimizeButton po={optimizer} text={text} />
            </span>
          )}
          {lean && autoHeightButton}

          {live ? (
            <>
              <ModelSourceMenu
                live={live}
                newTask={newTask}
                open={menuOpen}
                onOpenChange={setMenuOpen}
                onRequestChoice={requestChoice}
              />
              <span data-composer-fold className="contents">
                <EffortMenu live={live} open={effortOpen} onOpenChange={setEffortOpen} />
              </span>
            </>
          ) : (
            <>
              <ModelSourceMenu
                live={demoSource}
                newTask={newTask}
                open={menuOpen}
                onOpenChange={setMenuOpen}
                onRequestChoice={c => void demoSource.applyChoice(c)}
              />
              <span data-composer-fold className="contents">
                <EffortMenu live={demoEffort} open={effortOpen} onOpenChange={setEffortOpen} />
              </span>
            </>
          )}
          {/* 窄宽时 composerCompact.css 靠 data-composer-quota 把额度按钮收成只剩图标 */}
          <span data-composer-quota data-composer-fold className="contents">
            <QuotaButton
              controller={live ?? demoSource}
              sessionId={sessionId}
              onOpenChannels={() => setMenuOpen(true)}
            />
          </span>
          <span data-composer-fold className="contents">
            <AgnesChip sessionId={sessionId} />
            <ContextWindowButton sessionId={sessionId} engine={(live ?? demoSource).engine?.id ?? 'claude'} />
          </span>
        </div>
        {chatgpt && sendControls}
      </div>
    </>
  )
}
