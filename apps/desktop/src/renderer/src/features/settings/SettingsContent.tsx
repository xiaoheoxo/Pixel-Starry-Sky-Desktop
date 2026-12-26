import { ENGINES } from '@pixelsky/protocol'
import { Button, IconButton, cn } from '@/ui'
import { tr } from '../../i18n/core'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowUpToLine,
  ArrowDownToLine,
  Maximize2,
  Minimize2,
  Moon,
  Sun,
  ArrowLeft,
  ArrowRight,
  Bell,
  Bot,
  ChartColumn,
  CodeXml,
  Cpu,
  FolderOpen,
  HardDrive,
  Info,
  Keyboard,
  Menu,
  MessageCircle,
  MessageSquareText,
  MessagesSquare,
  Monitor,
  Network,
  Palette,
  Plug,
  Puzzle,
  Route,
  ScrollText,
  Search,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  SquareArrowOutUpRight,
  Star,
  TerminalSquare,
  UserRound,
  Waypoints,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useEngineState } from '@/features/engine'
import { openAccountsPage, useAccountsPage } from '@/features/model-channels/accountsStore'
import { AboutSection } from './AboutSection'
import { AccountSection } from '../account/settings/AccountSection'
import { AppearanceSection } from './AppearanceSection'
import { findSettingRow, takeSettingsRow } from './settingsJump'
import { scrollInPane } from '@/ui/scrollInPane'
import { runMainAction } from './windowBridge'
import { useTheme } from '../appearance/ThemeProvider'
import { UsageSection } from '../usage/settings/UsageSection'
import { RouteSection } from './RouteSection'
import { ModelsSection } from './models/ModelsSection'
import { EnginesSection } from './engines/EnginesSection'
import { openEngineDetail, useEngineDetail } from './engines/nav'
import { openExtTab } from '@/features/extstore/nav'
import { EditorSection } from '../editor/settings/EditorSection'
import { McpSection } from './mcp/McpSection'
import { PluginsSection } from './plugins/PluginsSection'
import { SettingsTabs } from './SettingsTabs'
import { ExtensionsSection } from './extensions/ExtensionsSection'
import { searchSettings, type SearchEntry } from './searchIndex'
import { SectionTitle, SettingGroup, SettingsPaneProvider } from './SettingRow'
import { useI18n } from '@/i18n/I18nProvider'
import { TerminalSection } from './TerminalSection'
import { NotificationsSection } from './NotificationsSection'
import { ShortcutsSettings } from './ShortcutsSettings'
import { LogsSection } from '../logs/LogsSection'
import { FeedbackSection } from '../feedback/FeedbackSection'
import { useFeedbackUnread } from '../feedback/store'
import { MobileSection } from '../mobile/settings/MobileSection'
import { ImSection } from '../im/ImSection'
import { GeneralSection } from './GeneralSection'
import { ChatSection } from './ChatSection'
import { AssistSection } from './AssistSection'
import { ProjectsSection } from './projects/ProjectsSection'
import { StorageSection } from '../storage/StorageSection'
import { DataLocationRow } from '../storage/DataLocationRow'
import { SubagentsSection } from './SubagentsSection'
import { requestSubagentsPlace } from '@/features/session/subagentButtonPrefs'
import { AgentsSection } from './AgentsSection'
import { leaveSettings, UnsavedLeaveDialog } from './unsavedEdits'
import { isExtensionSection, type SectionId } from './sectionId'

export type { SectionId } from './sectionId'

/** label 用在页面标题和搜索结果；nav 是左侧导航里的短名（英文放不下时才给），没有就用 label */
const SECTIONS: Array<{ id: SectionId; label: string; nav?: string; icon: LucideIcon }> = [
  {
    id: 'machines',
    get label() {
      return tr('machines.title')
    },
    get nav() {
      return tr('settings.SettingsDialog.nav.machines')
    },
    icon: Monitor,
  },
  {
    id: 'mobile',
    get label() {
      return tr('mobile.title')
    },
    icon: Smartphone,
  },
  {
    id: 'im',
    get label() {
      return tr('im.title')
    },
    icon: MessagesSquare,
  },
  {
    id: 'mcp',
    get label() {
      return tr('extensions.settingsTitle')
    },
    icon: Plug,
  },
  {
    id: 'extensions',
    get label() {
      return tr('extensions.settingsTitle')
    },
    icon: Puzzle,
  },
  {
    id: 'plugins',
    get label() {
      return tr('extensions.settingsTitle')
    },
    icon: Cpu,
  },
  {
    id: 'skills',
    get label() {
      return tr('extensions.settingsTitle')
    },
    icon: Star,
  },
  {
    id: 'terminal',
    get label() {
      return tr('settingsNav.terminal')
    },
    get nav() {
      return tr('settingsNav.terminal')
    },
    icon: TerminalSquare,
  },
  {
    id: 'general',
    get label() {
      return tr('settingsNav.general')
    },
    icon: SlidersHorizontal,
  },
  {
    id: 'chat',
    get label() {
      return tr('settingsNav.chat')
    },
    icon: MessageCircle,
  },
  {
    id: 'assist',
    get label() {
      return tr('settingsNav.assist')
    },
    icon: Sparkles,
  },
  {
    id: 'account',
    get label() {
      return tr('settings.AboutSection.account')
    },
    icon: UserRound,
  },
  {
    id: 'appearance',
    get label() {
      return tr('settings.SettingsDialog.appearance')
    },
    icon: Palette,
  },
  {
    id: 'notifications',
    get label() {
      return tr('notifications.title')
    },
    icon: Bell,
  },
  {
    id: 'shortcuts',
    get label() {
      return tr('settings.searchIndex.shortcuts')
    },
    icon: Keyboard,
  },
  {
    id: 'editor',
    get label() {
      return tr('settings.editor.EditorSection.editor')
    },
    icon: CodeXml,
  },
  {
    id: 'projects',
    get label() {
      return tr('projects.title')
    },
    icon: FolderOpen,
  },
  {
    id: 'storage',
    get label() {
      return tr('storage.title')
    },
    icon: HardDrive,
  },
  {
    id: 'models',
    get label() {
      return tr('modelChannels.title')
    },
    get nav() {
      return tr('modelChannels.title')
    },
    icon: Route,
  },
  {
    id: 'subagents',
    get label() {
      return tr('subagentRoute.title')
    },
    icon: Network,
  },
  {
    id: 'agents',
    get label() {
      return tr('agentsSettings.title')
    },
    icon: Bot,
  },
  {
    id: 'usage',
    get label() {
      return tr('nav.TopNav.usage')
    },
    icon: ChartColumn,
  },
  {
    id: 'route',
    get label() {
      return tr('projectTools.pick.route')
    },
    icon: Waypoints,
  },
  {
    id: 'engines',
    get label() {
      return tr('settings.engines.EnginesSection.localEngines')
    },
    icon: Cpu,
  },
  {
    id: 'logs',
    get label() {
      return tr('logs.title')
    },
    icon: ScrollText,
  },
  {
    id: 'feedback',
    get label() {
      return tr('feedback.title')
    },
    icon: MessageSquareText,
  },
  {
    id: 'about',
    get label() {
      return tr('settings.searchIndex.about')
    },
    icon: Info,
  },
]

/** 左侧主导航 5 个分组（18 项）；低频三项「日志 / 反馈 / 关于」固定在左栏底栏，默认高度一屏零滚动 */
const MAIN_NAV_GROUPS: Array<{ label: string; ids: SectionId[] }> = [
  {
    get label() {
      return tr('settingsNav.group.account')
    },
    ids: ['account', 'usage', 'route'],
  },
  {
    get label() {
      return tr('settings.SettingsDialog.application')
    },
    ids: ['general', 'appearance', 'chat', 'notifications', 'shortcuts'],
  },
  {
    get label() {
      return tr('settingsNav.group.workspace')
    },
    ids: ['projects', 'editor', 'terminal', 'storage'],
  },
  {
    get label() {
      return tr('settingsNav.group.ai')
    },
    ids: ['models', 'engines', 'subagents', 'assist'],
  },
  {
    get label() {
      return tr('settingsNav.group.connect')
    },
    ids: ['extensions', 'mobile', 'im'],
  },
]

const FOOTER_NAV_IDS: readonly SectionId[] = ['logs', 'feedback', 'about']

/** 需要宽容器展示图表、多列表格、商店网格或双栏预览的页面；其余表单页限制在 920px × 字号的阅读宽度内 */
const WIDE_SECTIONS = new Set<SectionId>(['projects', 'models', 'subagents', 'logs'])

const sectionInfo = (id: SectionId) => SECTIONS.find(s => s.id === id)!
const sectionLabel = (id: SectionId): string => sectionInfo(id)?.label ?? id

/** 高亮搜索命中子串（忽略大小写） */
function HighlightMatch({ value, query }: { value: string; query: string }) {
  const q = query.trim()
  if (!q) return <>{value}</>
  const idx = value.toLowerCase().indexOf(q.toLowerCase())
  if (idx < 0) return <>{value}</>
  return (
    <>
      {value.slice(0, idx)}
      <mark className="rounded-xs bg-accent-soft px-0.5 font-medium text-accent-fg">
        {value.slice(idx, idx + q.length)}
      </mark>
      {value.slice(idx + q.length)}
    </>
  )
}

/** 设置的内容：左侧通顶分区导航 + 底栏三项固定，右侧吸顶页头 + 阅读宽度分档内容区 */
export function SettingsContent({
  section,
  onSectionChange,
  standalone,
  onClose,
  onEscape,
  onPopOut,
  onStartMove,
  onResetSize,
  jumpToken = 0,
}: {
  /** 与入口共享当前分类，内部导航与搜索跳转也同步更新。 */
  section: SectionId
  onSectionChange: (section: SectionId) => void
  /** 在独立窗口里：要主窗口做的事（管理机器、打开会话）交给主窗口，设置窗口不关 */
  standalone: boolean
  /** 浮层里：做完要主窗口做的事后关掉设置 */
  onClose: () => void
  /** Esc：搜索框里有字时先清空；没有字了再调它。独立窗口不传（Esc 不关窗口，只清空搜索） */
  onEscape?: () => void
  /** 浮层里「在独立窗口中打开」 */
  onPopOut?: () => void
  /** 浮层里按住吸顶页头或侧栏空白拖动设置窗口 */
  onStartMove?: (e: React.MouseEvent) => void
  /** 双击吸顶栏空白处恢复默认尺寸并居中 */
  onResetSize?: () => void
  /** 数字变一次，就再取一次要跳到的那一行（takeSettingsRow）：设置已经开着，又从别处要求跳到某一行 */
  jumpToken?: number
}) {
  const { text, t } = useI18n()
  const feedbackUnread = useFeedbackUnread()
  const engineDetailId = useEngineDetail()
  const liveEngines = useEngineState(s => s.engines)
  const accountsPage = useAccountsPage()
  const [selectedHitIdx, setSelectedHitIdx] = useState(0)
  const [scrolled, setScrolled] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLButtonElement>(null)
  const [compact, setNarrow] = useState(false)
  const [usageWide, setUsageWide] = useState(false)
  const hasChartTools = section === 'usage' || section === 'route'
  const extensions = isExtensionSection(section)
  const [actions, setActions] = useState<HTMLDivElement | null>(null)
  const narrow = compact || (hasChartTools && usageWide)
  const [navOpen, setNavOpen] = useState(false)
  useLayoutEffect(() => {
    const active = containerRef.current?.querySelector<HTMLElement>('nav [aria-current="page"]')
    active?.scrollIntoView?.({ block: 'nearest' })
  }, [section, navOpen, narrow])

  // 浮层可单独拖窄，按设置容器的实际宽度决定是否收起导航。
  useLayoutEffect(() => {
    const node = containerRef.current
    if (!node) return
    const measure = () => setNarrow(node.clientWidth <= (section === 'usage' ? 1200 : 860))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [section])

  const setSection = (id: SectionId): void => {
    setQuery('')
    setNavOpen(false)
    if (id === section) {
      if (id === 'engines' && engineDetailId) openEngineDetail(null)
      if (id === 'models' && accountsPage) openAccountsPage(null)
      onSectionChange(id)
      return
    }
    leaveSettings(() => onSectionChange(id))
  }

  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const searching = query.trim().length > 0
  const drawer = narrow && navOpen && !searching
  useLayoutEffect(() => {
    if (drawer) searchRef.current?.focus()
  }, [drawer])
  useEffect(() => setNavOpen(false), [section, jumpToken, narrow])
  const contentRef = useRef<HTMLDivElement>(null)
  const [jump, setJump] = useState<{ title: string; n: number } | null>(null)
  const hits = searchSettings(query, id => text(sectionLabel(id)))
  const safeHitIdx = hits.length > 0 ? Math.min(selectedHitIdx, hits.length - 1) : 0

  const openHit = (hit: SearchEntry): void => {
    const go = (): void => {
      if (hit.section === 'engines') openEngineDetail(hit.engine ?? null)
      if (hit.section === 'models') openAccountsPage(null)
      if (hit.extTab) openExtTab(hit.extTab)
      if (hit.subagentsPlace) requestSubagentsPlace(hit.subagentsPlace)
      setQuery('')
      setNavOpen(false)
      onSectionChange(hit.section)
      setJump(j => ({ title: hit.title, n: (j?.n ?? 0) + 1 }))
    }
    if (hit.section === section) go()
    else leaveSettings(go)
  }

  useEffect(() => {
    const title = takeSettingsRow()
    if (title) setJump(j => ({ title, n: (j?.n ?? 0) + 1 }))
  }, [section, jumpToken])

  // 切换分区或进出二级页时回到顶部，并复位吸顶阴影
  useEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0
    setScrolled(false)
  }, [section, engineDetailId, accountsPage])

  useEffect(() => {
    if (!jump) return
    const timer = setTimeout(() => {
      const root = contentRef.current
      const el = (root && findSettingRow(root, jump.title)) ?? (actions && findSettingRow(actions, jump.title))
      const target = el ?? root?.querySelector<HTMLElement>('section')
      if (extensions && (!el || el.matches('section') || actions?.contains(el))) root?.scrollTo({ top: 0 })
      else if (target) scrollInPane(target, 'center', { behavior: 'smooth' })
      el?.animate([{ boxShadow: '0 0 0 2px var(--color-accent)' }, { boxShadow: '0 0 0 2px transparent' }], {
        duration: 1600,
        easing: 'ease-out',
      })
      // 跳一次就清掉：留着的话，以后每次切到有这一行的分区都会再滚过去、再闪一下
      setJump(null)
    }, 60)
    return () => clearTimeout(timer)
  }, [jump, section, actions, extensions])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        if (narrow) setNavOpen(true)
        searchRef.current?.focus()
        searchRef.current?.select()
        return
      }
      // 页面里的弹层（菜单、费用明细）已经用这次 Esc 关了自己
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return
      // 搜索结果盖着整页：有字时不管焦点在哪都先清空
      if (query.trim()) {
        setQuery('')
        return
      }
      if (drawer) {
        setNavOpen(false)
        menuRef.current?.focus()
        return
      }
      if (onEscape) leaveSettings(onEscape)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onEscape, query, narrow, drawer])

  const dragBlank = (e: React.MouseEvent) => {
    if (!onStartMove) return
    if ((e.target as HTMLElement).closest('button, input, label, a, select, textarea, [role="button"]')) return
    onStartMove(e)
  }

  const resetBlank = (e: React.MouseEvent) => {
    if (!onResetSize) return
    if ((e.target as HTMLElement).closest('button, input, label, a, select, textarea, [role="button"]')) return
    onResetSize()
  }

  const engineSubTitle =
    section === 'engines' && engineDetailId
      ? (liveEngines.find(e => e.id === engineDetailId)?.name ?? ENGINES[engineDetailId]?.name ?? engineDetailId)
      : null
  const modelsSubTitle =
    section === 'models' && accountsPage
      ? tr('accounts.pageTitle', { channel: tr(`modelChannels.tab.${accountsPage}`) })
      : null
  // 搜索结果和分区页共用一个滚动区：开始搜索时回到顶部，清空后回到原来的位置
  const pageScroll = useRef(0)
  useLayoutEffect(() => {
    const el = contentRef.current
    if (!el) return
    if (!searching) {
      el.scrollTop = pageScroll.current
      return
    }
    pageScroll.current = el.scrollTop
    el.scrollTop = 0
  }, [searching])
  useEffect(() => {
    if (searching) contentRef.current?.querySelector('[data-hit-selected]')?.scrollIntoView({ block: 'nearest' })
  }, [searching, safeHitIdx])
  const openSession = (sessionId: string) => {
    runMainAction({ kind: 'openSession', sessionId })
    if (!standalone) onClose()
  }
  const extensionTabs = extensions && (
    <SettingsTabs<typeof section>
      items={[
        { id: 'mcp', label: 'MCP', icon: Plug },
        { id: 'extensions', label: t('extensions.title'), icon: Puzzle },
        { id: 'plugins', label: t('extensions.enginePlugins'), icon: Cpu },
        { id: 'skills', label: t('plugins.import.skills'), icon: Star },
      ]}
      active={section}
      select={setSection}
    />
  )
  // 阅读宽度跟着字号放大（docs/ui/settings-page-templates.md §2）：100% 时和原来一样，150% 时不会被挤成窄栏
  const contentWidthClass =
    hasChartTools && !searching
      ? 'max-w-[1790px]'
      : extensions && !searching
        ? 'max-w-[calc(956px*var(--font-scale,1))]'
        : WIDE_SECTIONS.has(section) && !searching
          ? 'max-w-[calc(1160px*var(--font-scale,1))]'
          : 'max-w-[calc(920px*var(--font-scale,1))]'

  return (
    <div ref={containerRef} className={cn('relative flex min-h-0 flex-1', narrow && 'flex-col')}>
      <UnsavedLeaveDialog />
      {drawer && <div aria-hidden className="absolute inset-0 z-20 bg-scrim" onClick={() => setNavOpen(false)} />}
      <nav
        aria-label={t('sidebar.SidebarFooter.settings')}
        onMouseDown={dragBlank}
        className={cn(
          // 尺寸跟着字号（docs/ui/settings-nav-scale.md）：100% 时宽 228px、行高 29px 和原来一样，字变大时只加字变高的部分
          'shrink-0 flex-col bg-sidebar p-2.5 select-none',
          narrow && !navOpen && !searching ? 'hidden' : 'flex',
          narrow && searching
            ? 'w-full [&>div]:hidden [&>label]:mb-0'
            : hasChartTools && !narrow
              ? 'w-[clamp(188px,15%,253px)]'
              : 'w-[calc(196px+32px*var(--font-scale,1))]',
          drawer && 'absolute inset-y-0 left-0 z-30 shadow-popover',
          onStartMove && 'cursor-grab active:cursor-grabbing',
        )}
      >
        <label className="group mb-2.5 flex h-[calc(14.6px+17.4px*var(--font-scale,1))] shrink-0 cursor-text items-center gap-2 rounded-lg border border-transparent bg-hover/70 px-2.5 transition-colors focus-within:border-accent-line focus-within:bg-surface">
          <Search size={14} className="size-[calc(14px*var(--font-scale,1))] shrink-0 text-fg-muted" />
          <input
            ref={searchRef}
            value={query}
            onChange={e => {
              setQuery(e.target.value)
              setSelectedHitIdx(0)
            }}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'ArrowDown' && hits.length > 0) {
                e.preventDefault()
                setSelectedHitIdx(i => (i + 1) % hits.length)
              } else if (e.key === 'ArrowUp' && hits.length > 0) {
                e.preventDefault()
                setSelectedHitIdx(i => (i - 1 + hits.length) % hits.length)
              } else if (e.key === 'Enter' && hits[safeHitIdx]) {
                e.preventDefault()
                openHit(hits[safeHitIdx])
              }
            }}
            placeholder={tr('settings.SettingsDialog.nav.search')}
            aria-label={`${text('搜索设置')}（Ctrl+F）`}
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-ui text-fg outline-none placeholder:text-fg-faint"
          />
          {query ? (
            <button
              type="button"
              aria-label={tr('settings.SettingsDialog.clearSearch')}
              onClick={() => setQuery('')}
              className="shrink-0 text-fg-faint hover:text-fg"
            >
              <X size={13} />
            </button>
          ) : (
            <kbd className="shrink-0 rounded bg-subtle px-1 font-mono text-[10px] leading-4 text-fg-faint group-focus-within:hidden">
              Ctrl+F
            </kbd>
          )}
        </label>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {MAIN_NAV_GROUPS.map((g, gi) => (
            <div key={gi}>
              {/* 第一组（账号、用量）不写标题：标题和第一项重名。其余组标题和图标左边对齐，后面一条细线拉到右边隔开各组
                  （docs/ui/settings-nav-scale.md §8 第 2 种）；用 fg-secondary 是为了小字对比度够 4.5:1（fg-faint / fg-muted 在浅色左栏上不够） */}
              {gi > 0 && (
                <div className="flex items-center gap-2 px-2.5 pt-[calc(8px+6px*var(--font-scale,1))] pb-1 text-label font-semibold whitespace-nowrap text-fg-secondary after:h-px after:flex-1 after:bg-line after:content-['']">
                  {text(g.label)}
                </div>
              )}
              {g.ids.map(id => {
                const { label, nav, icon: Icon } = sectionInfo(id)
                const active = !searching && (id === section || (id === 'extensions' && extensions))
                return (
                  <button
                    key={id}
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    title={text(label)}
                    onClick={() => setSection(id)}
                    className={cn(
                      // 焦点框往里收：列表会滚动，全局外扩 2px 的描边左右会被裁掉
                      'press flex h-[calc(11.6px+17.4px*var(--font-scale,1))] w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-ui transition-colors focus-visible:outline-offset-[-2px]',
                      active ? 'bg-accent-soft font-medium text-accent-fg' : 'text-fg-secondary hover:bg-hover',
                    )}
                  >
                    <Icon
                      size={15}
                      strokeWidth={1.6}
                      className={cn(
                        'size-[calc(15px*var(--font-scale,1))] shrink-0',
                        active ? 'text-accent-fg' : 'text-fg-muted',
                      )}
                    />
                    <span className="min-w-0 truncate">{text(nav ?? label)}</span>
                  </button>
                )
              })}
            </div>
          ))}
        </div>

        {/* 底栏固定三格：日志 / 反馈（图标右上角未读红点，不挤压文字） / 关于。上图标、下文字，字号再大也不截断 */}
        <div className="mt-2 grid shrink-0 grid-cols-3 gap-1 pt-2">
          {FOOTER_NAV_IDS.map(id => {
            const { label, nav, icon: Icon } = sectionInfo(id)
            const active = !searching && id === section
            const unread = id === 'feedback' ? feedbackUnread : 0
            return (
              <button
                key={id}
                type="button"
                aria-current={active ? 'page' : undefined}
                title={unread > 0 ? `${text(label)} (${unread})` : text(label)}
                onClick={() => setSection(id)}
                className={cn(
                  'press group/foot flex h-[calc(20px+20px*var(--font-scale,1))] min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg p-1 text-meta whitespace-nowrap transition-colors focus-visible:outline-offset-[-2px]',
                  active
                    ? 'bg-accent-soft font-medium text-accent-fg'
                    : 'text-fg-secondary hover:bg-hover hover:text-fg',
                )}
              >
                <span
                  className={cn('relative inline-flex shrink-0', !active && 'text-fg-muted group-hover/foot:text-fg')}
                >
                  <Icon size={14} strokeWidth={1.6} className="size-[calc(14px*var(--font-scale,1))]" />
                  {unread > 0 && (
                    <span
                      aria-label={String(unread)}
                      className="absolute -top-0.5 -right-1 size-1.5 rounded-full bg-notify ring-2 ring-sidebar"
                    />
                  )}
                </span>
                <span className="max-w-full truncate">{text(nav ?? label)}</span>
              </button>
            )
          })}
        </div>
      </nav>

      {/* @container/pane：页头和滚动区的窄窗内边距查它（滚动区自己的 @container 查不到自己的类） */}
      <div inert={drawer} className="@container/pane flex min-h-0 min-w-0 flex-1 flex-col bg-app">
        {/* 右侧吸顶页头：静止无边框融于底色，滚动后才浮现细线柔影；双击空白还原默认尺寸 */}
        <header
          onMouseDown={dragBlank}
          onDoubleClick={resetBlank}
          className={cn(
            // 右边多留滚动区的滚动条宽（10px），标题和内容按同一个宽度居中
            'relative z-10 flex shrink-0 items-center border-b bg-app pr-[42px] pl-8 transition-[border-color,box-shadow] select-none @max-[640px]/pane:pr-[30px] @max-[640px]/pane:pl-5',
            extensions && !searching
              ? 'py-1 @min-[641px]/pane:pt-[clamp(12px,3vh,30px)]'
              : standalone
                ? 'h-[calc(28px+16px*var(--font-scale,1))]'
                : 'h-[calc(32px+16px*var(--font-scale,1))]',
            scrolled ? 'border-line-layout shadow-xs' : 'border-transparent',
            onStartMove && 'cursor-grab active:cursor-grabbing',
          )}
        >
          <div
            className={cn(
              'mx-auto flex w-full min-w-0 items-center gap-3',
              contentWidthClass,
              !standalone && 'pr-16',
              extensions && !searching && 'flex-wrap gap-y-2 py-1 @max-[640px]/pane:pr-0',
            )}
          >
            {narrow && !searching && (
              <IconButton
                ref={menuRef}
                icon={Menu}
                label={t('settings.SettingsDialog.toggleSidebar')}
                aria-expanded={drawer}
                onClick={() => setNavOpen(true)}
              />
            )}
            {searching ? (
              <h2 className={cn('truncate text-section font-semibold text-fg', !narrow && 'mr-28')}>
                {tr('settingsLayout.searchResults', { n: hits.length })}
              </h2>
            ) : engineSubTitle ? (
              <div className="flex min-w-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => openEngineDetail(null)}
                  className="press -ml-2 inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-ui text-fg-muted hover:bg-hover hover:text-fg"
                >
                  <ArrowLeft size={14} />
                  {text(sectionLabel('engines'))}
                </button>
                <span className="text-fg-faint">/</span>
                <h2 className="truncate text-section font-semibold text-fg">{engineSubTitle}</h2>
              </div>
            ) : modelsSubTitle ? (
              <div className="flex min-w-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => openAccountsPage(null)}
                  className="press -ml-2 inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-ui text-fg-muted hover:bg-hover hover:text-fg"
                >
                  <ArrowLeft size={14} />
                  {text(sectionLabel('models'))}
                </button>
                <span className="text-fg-faint">/</span>
                <h2 className="truncate text-section font-semibold text-fg">{modelsSubTitle}</h2>
              </div>
            ) : (
              <h2
                className={cn(
                  'truncate font-semibold text-fg',
                  extensions
                    ? 'flex-auto text-[length:calc(23px*var(--font-scale,1))] leading-snug tracking-tight @max-[640px]/pane:text-section'
                    : 'text-section',
                )}
              >
                {text(sectionLabel(section))}
              </h2>
            )}
            {extensions && !searching && (
              <div
                ref={setActions}
                className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2 empty:hidden @max-[640px]/pane:basis-full @max-[640px]/pane:justify-start @max-[480px]/pane:[&>button]:flex-1 @max-[480px]/pane:[&>button]:justify-center"
              />
            )}
          </div>

          <div
            className={cn(
              'absolute right-2.5 flex shrink-0 items-center gap-1',
              extensions && !searching && '@max-[640px]/pane:top-2',
            )}
          >
            {hasChartTools && !searching && (
              <UsageTools
                pane={contentRef}
                scrolled={scrolled}
                compact={compact}
                wide={usageWide}
                onWide={() => setUsageWide(!usageWide)}
              />
            )}
            {searching && !narrow && (
              <Button className="h-7 px-2.5 text-meta" onClick={() => setQuery('')}>
                {tr('settingsLayout.clearSearch')}
              </Button>
            )}
            {!standalone && onPopOut && (
              <IconButton icon={SquareArrowOutUpRight} label={tr('settingsWindow.popOutTip')} onClick={onPopOut} />
            )}
            {!standalone && <IconButton icon={X} label={text('关闭（Esc）')} onClick={() => leaveSettings(onClose)} />}
          </div>
        </header>

        <SettingsPaneProvider jump={jump} actions={actions}>
          <div
            ref={contentRef}
            data-settings-pane=""
            data-usage-pane={hasChartTools && !searching ? '' : undefined}
            onScroll={event => setScrolled(event.currentTarget.scrollTop > 4)}
            className={cn(
              'min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-8 py-6 [scrollbar-gutter:stable] @max-[640px]/pane:px-5',
              !hasChartTools && '@container',
              !searching && 'has-[[data-settings-tabs]]:pt-1',
            )}
          >
            {/* 用量按内容宽度响应，避免滚动区只改变高度时也重新计算整张表的容器查询。 */}
            <div
              className={cn(
                'mx-auto w-full [&_[data-section-title]+p]:mt-0',
                contentWidthClass,
                hasChartTools && '@container',
              )}
            >
              {searching && (
                <SettingGroup title={tr('settingsLayout.searchHint')}>
                  {hits.length === 0 ? (
                    <div className="px-4 py-6 text-center text-meta text-fg-muted">
                      {tr('settingsLayout.searchEmpty', { query: query.trim() })}
                    </div>
                  ) : (
                    hits.map((h, idx) => {
                      const info = sectionInfo(h.section)
                      const Icon = info?.icon ?? SlidersHorizontal
                      const itemTitle = text(h.title)
                      const catLabel = text(sectionLabel(h.section))
                      const selected = idx === safeHitIdx
                      return (
                        <button
                          key={`${h.section}-${h.title}-${h.engine ?? ''}-${h.extTab ?? ''}`}
                          type="button"
                          data-hit-selected={selected || undefined}
                          onMouseMove={() => setSelectedHitIdx(idx)}
                          onClick={() => openHit(h)}
                          className={cn(
                            'relative flex w-full cursor-pointer items-center gap-3 px-5 py-3 text-left transition-colors first:[&>.search-hit-divider]:hidden',
                            selected ? 'bg-accent-soft/55' : 'hover:bg-hover',
                          )}
                        >
                          <span
                            aria-hidden
                            className="search-hit-divider pointer-events-none absolute top-0 right-5 left-5 h-px bg-line-subtle/55"
                          />
                          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-subtle text-fg-muted">
                            <Icon size={15} strokeWidth={1.6} />
                          </span>
                          <span className="min-w-0 flex-1 text-ui font-medium text-fg">
                            <HighlightMatch value={itemTitle} query={query} />
                          </span>
                          <span className="inline-flex max-w-[45%] items-center gap-1 rounded-md bg-subtle px-2 py-0.5 text-label text-fg-secondary">
                            <HighlightMatch value={catLabel} query={query} />
                            {h.engine && ' › ' + (ENGINES[h.engine]?.name ?? h.engine)}
                            <ArrowRight size={11} />
                          </span>
                        </button>
                      )
                    })
                  )}
                </SettingGroup>
              )}
              {/* 搜索时分区页只藏起来、不卸载：卸载会把没保存的改动（子智能体、自定义接口……）丢掉，也不会问 */}
              <div className={cn(searching && 'hidden', extensions && '[--density:1]')}>
                {section === 'account' ? (
                  <AccountSection />
                ) : section === 'editor' ? (
                  <EditorSection />
                ) : section === 'projects' ? (
                  <ProjectsSection jump={jump} />
                ) : section === 'storage' ? (
                  <>
                    <StorageSection onOpenSession={openSession} />
                    <SettingGroup className="mt-5">
                      <DataLocationRow />
                    </SettingGroup>
                  </>
                ) : section === 'general' ? (
                  <GeneralSection />
                ) : section === 'chat' ? (
                  <ChatSection />
                ) : section === 'assist' ? (
                  <AssistSection />
                ) : section === 'models' ? (
                  <ModelsSection jump={jump} />
                ) : section === 'agents' ? (
                  <AgentsSection />
                ) : section === 'subagents' ? (
                  <SubagentsSection openChannels={() => setSection('models')} />
                ) : extensions ? (
                  section === 'extensions' ? (
                    <ExtensionsSection navigation={extensionTabs} />
                  ) : (
                    <>
                      {extensionTabs}
                      {section === 'mcp' ? <McpSection /> : <PluginsSection section={section} />}
                    </>
                  )
                ) : section === 'machines' ? (
                  <section>
                    <SectionTitle>{t('machines.title')}</SectionTitle>
                    <p className="mb-4 text-meta text-fg-muted">{t('machines.requirements')}</p>
                    <Button
                      onClick={() => {
                        if (!standalone) onClose()
                        runMainAction({ kind: 'manageMachines' })
                      }}
                    >
                      {t('machines.title')}
                    </Button>
                  </section>
                ) : section === 'mobile' ? (
                  <MobileSection />
                ) : section === 'im' ? (
                  <ImSection />
                ) : section === 'terminal' ? (
                  <TerminalSection />
                ) : section === 'engines' ? (
                  <EnginesSection />
                ) : section === 'usage' ? (
                  <UsageSection onOpenSession={openSession} />
                ) : section === 'route' ? (
                  <RouteSection onOpenSession={openSession} />
                ) : section === 'notifications' ? (
                  <NotificationsSection />
                ) : section === 'appearance' ? (
                  <AppearanceSection />
                ) : section === 'shortcuts' ? (
                  <ShortcutsSettings />
                ) : section === 'feedback' ? (
                  <FeedbackSection />
                ) : section === 'logs' ? (
                  <LogsSection />
                ) : (
                  <AboutSection />
                )}
              </div>
            </div>
          </div>
        </SettingsPaneProvider>
      </div>
    </div>
  )
}

export { isSectionId } from './sectionId'

function UsageTools({
  pane,
  scrolled,
  compact,
  wide,
  onWide,
}: {
  pane: React.RefObject<HTMLDivElement | null>
  scrolled: boolean
  compact: boolean
  wide: boolean
  onWide: () => void
}) {
  const { resolved, setPreference } = useTheme()
  const dark = resolved === 'dark'
  const jump = (target: string, behavior: ScrollBehavior = 'smooth') =>
    scrollInPane(pane.current?.querySelector(target), 'start', { pane: pane.current, behavior })
  const label = tr(scrolled ? 'usageCalls.overview' : 'usageCalls.details')
  const Arrow = scrolled ? ArrowUpToLine : ArrowDownToLine
  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={label}
        className="flex h-7 items-center gap-1.5 rounded-md px-2 text-meta text-fg-muted hover:bg-hover hover:text-fg"
        onClick={() =>
          scrolled ? pane.current?.scrollTo({ top: 0, behavior: 'smooth' }) : jump('[data-usage-details]')
        }
      >
        <Arrow size={15} />
        <span className="@max-[485px]/pane:hidden">{label}</span>
      </button>
      <IconButton
        icon={dark ? Sun : Moon}
        label={tr(dark ? 'usageCalls.light' : 'usageCalls.dark')}
        onClick={() => setPreference(dark ? 'light' : 'dark')}
      />
      {!compact && (
        <IconButton
          icon={wide ? Minimize2 : Maximize2}
          label={tr(wide ? 'usageCalls.restoreWidth' : 'usageCalls.wide')}
          onClick={() => {
            onWide()
            if (scrolled)
              requestAnimationFrame(() => jump(wide ? '[data-usage-details]' : '[data-call-table]', 'instant'))
          }}
        />
      )}
    </>
  )
}
