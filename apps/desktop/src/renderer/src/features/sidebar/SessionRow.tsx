import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  Archive,
  ArchiveRestore,
  ArrowDownToLine,
  ArrowUpFromLine,
  ChartNoAxesColumn,
  Check,
  ChevronRight,
  Circle,
  CircleDot,
  Columns2,
  Copy,
  FolderOpen,
  GitBranch,
  GitMerge,
  Hash,
  LogOut,
  PencilLine,
  Pin,
  PinOff,
  Power,
  Shield,
  ShieldCheck,
  Trash2,
  type LucideIcon,
} from 'lucide-react'
import { cn, useComingSoon, useToast } from '@/ui'
import { useI18n } from '@/i18n/I18nProvider'
import { isLive, useEngineState } from '@/features/engine'
import { markSessionUnread } from '@/features/engine/store'
import { paneActions } from '@/features/panes/store'
import { setPage } from '@/features/layout/page'
import { useSessionActions, type SessionTarget } from './SessionActions'
import { channelActions, channelsLive, useChannels, useSessionBindings } from '@/features/channels/store'
import { translateMessage } from '@/i18n/core'
import { isChatProject } from '@pixelsky/protocol'
import { machineOf } from '@/features/machines/store'
import {
  branchParent,
  branchReadOnly,
  canBranch,
  mergeLabel,
  openBranchDialog,
  openMergeDialog,
  sessionBusy,
  sessionRecord,
} from '@/features/session/branch/store'
import { SessionUsagePopover } from '@/features/session/SessionUsage'
import { copyableSessionId } from '@/features/session/copyableId'
export function SessionRow({
  target,
  selected,
  onSelect,
  children,
  trailing,
  className,
  flipKey,
  indent,
}: {
  /** 按钮左边距（px）：开分支的子会话按层缩进；不传用 className 里的 */
  indent?: number
  target: SessionTarget
  selected: boolean
  onSelect: (id: string) => void
  children: ReactNode
  trailing: ReactNode
  className?: string
  /** 换顺序时这一行滑动用的标记（useFlip 读 data-flip-key）；同一个列表里不重复，不传就不滑 */
  flipKey?: string
}) {
  const { t } = useI18n(),
    actions = useSessionActions(),
    row = useRef<HTMLDivElement>(null),
    button = useRef<HTMLButtonElement>(null),
    menu = useRef<HTMLDivElement>(null),
    subMenu = useRef<HTMLDivElement>(null),
    channelTrigger = useRef<HTMLButtonElement>(null)
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null),
    [coords, setCoords] = useState<{ x: number; y: number } | null>(null),
    [channelSub, setChannelSub] = useState(false),
    [subCoords, setSubCoords] = useState<{ x: number; y: number } | null>(null),
    [usageOpen, setUsageOpen] = useState(false)
  const close = (restore = true): void => {
    setPosition(null)
    setCoords(null)
    setChannelSub(false)
    setSubCoords(null)
    if (restore) button.current?.focus({ preventScroll: true })
  }
  const unread = useEngineState(s => !!s.unread[target.id])
  // 加入了哪些频道（docs/ui/import-collab.md 第 5 项②）：菜单里能退出
  const bindings = useSessionBindings(target.id),
    channels = useChannels(s => s.channels),
    toast = useToast(),
    comingSoon = useComingSoon()
  // 菜单打开时读一次会话记录（开分支 / 合并、顶上那行「主会话 · main / 分支 · 分支名」，docs/ui/branch-merge.md §2）
  const record = position ? sessionRecord(target.id) : null
  const busy = position ? sessionBusy(target.id) : false
  const branchable = !isLive || canBranch(record)
  const readOnly = branchReadOnly(record)
  // 自己定 id 的引擎（Codex 等）发第一条消息前没有会话 ID
  const copyable = !isLive || !record || copyableSessionId(record, target.id) !== null
  const parent = branchParent(record)
  // 不用项目的对话：能打开它自己的文件夹（只本机）；频道要项目，不给加入
  const chat = isChatProject(record?.projectId),
    remote = machineOf(target.id) !== 'local'
  const meta = !record?.branch
    ? t('branch.menu.metaMain')
    : record.branch.copyId
      ? t('branch.menu.metaCopy', { branch: record.branch.gitBranch ?? '' })
      : t('branch.menu.metaShared')
  // 菜单项点击：先关菜单（焦点不回到行内按钮，动作自己处理），再执行
  const run = (fn: () => void): void => {
    close(false)
    fn()
  }
  const show = (x?: number, y?: number): void => {
    const rect = row.current?.getBoundingClientRect()
    if (!rect) return
    setPosition({ x: x ?? rect.right - 180, y: y ?? rect.bottom + 4 })
  }
  useLayoutEffect(() => {
    if (!position || !menu.current) return
    const rect = menu.current.getBoundingClientRect()
    setCoords({
      x: Math.max(8, Math.min(position.x, window.innerWidth - rect.width - 8)),
      y: Math.max(8, Math.min(position.y, window.innerHeight - rect.height - 8)),
    })
    const down = (e: PointerEvent): void => {
      const targetNode = e.target as Node
      if (
        !menu.current?.contains(targetNode) &&
        !subMenu.current?.contains(targetNode) &&
        !row.current?.contains(targetNode)
      )
        close(false)
    }
    const scroll = (e: Event): void => {
      const targetNode = e.target as Node
      if (!menu.current?.contains(targetNode) && !subMenu.current?.contains(targetNode)) close(false)
    }
    const resize = (): void => close(false)
    document.addEventListener('pointerdown', down)
    document.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', resize)
    return () => {
      document.removeEventListener('pointerdown', down)
      document.removeEventListener('scroll', scroll, true)
      window.removeEventListener('resize', resize)
    }
  }, [position])
  useLayoutEffect(() => {
    if (coords)
      menu.current?.querySelector<HTMLButtonElement>('[role=menuitem]:not(:disabled)')?.focus({ preventScroll: true })
  }, [coords])
  useLayoutEffect(() => {
    if (!channelSub || !channelTrigger.current || !subMenu.current) {
      setSubCoords(null)
      return
    }
    const trig = channelTrigger.current.getBoundingClientRect()
    const subRect = subMenu.current.getBoundingClientRect()
    const x = trig.right + subRect.width + 8 <= window.innerWidth ? trig.right + 2 : trig.left - subRect.width - 2
    setSubCoords({
      x: Math.max(8, Math.min(x, window.innerWidth - subRect.width - 8)),
      y: Math.max(8, Math.min(trig.top - 4, window.innerHeight - subRect.height - 8)),
    })
  }, [channelSub, coords, channels.length])
  const localChannels = channels.filter(c => c.scope === 'local' && !c.archivedAt)
  const linkable = channelsLive && !target.archived && !remote && record?.engine !== 'dot'
  // 作为成员加入不限本机（远程机器上的对话也能加入）；关联只支持本机对话
  const joinable = channelsLive && !target.archived && !chat
  return (
    <div
      ref={row}
      data-session-row={target.id}
      data-flip-key={flipKey}
      data-archived={target.archived || undefined}
      onContextMenu={event => {
        event.preventDefault()
        show(event.clientX, event.clientY)
      }}
      onKeyDown={event => {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault()
          show()
        }
      }}
      className={cn(
        'group/session relative flex h-8 min-w-0 shrink-0 items-center gap-2 rounded-md pr-2.5 text-list transition-colors',
        selected ? 'bg-selected text-fg' : 'text-fg-secondary hover:bg-hover',
        target.archived && 'text-fg-muted',
        className,
      )}
    >
      <button
        ref={button}
        type="button"
        title={target.title}
        onClick={() => onSelect(target.id)}
        style={indent ? { paddingLeft: indent } : undefined}
        className="flex h-full min-w-0 flex-1 items-center gap-2.5 overflow-hidden rounded-md pl-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
      >
        {children}
      </button>
      {/* 悬停按钮浮在右边：悬停 / 菜单打开时让出两个按钮的宽度，标题省略而不是被按钮压住 */}
      <div
        className={cn(
          'relative flex h-full shrink-0 items-center justify-end',
          position
            ? 'min-w-[3.125rem]'
            : 'min-w-6 group-hover/session:min-w-[3.125rem] group-focus-within/session:min-w-[3.125rem]',
        )}
      >
        <span
          className={cn(
            'flex items-center gap-1.5 group-hover/session:invisible group-focus-within/session:invisible',
            position && 'invisible',
          )}
        >
          {trailing}
        </span>
        <div
          className={cn(
            'absolute right-0 flex items-center gap-0.5',
            position ? 'visible' : 'invisible group-hover/session:visible group-focus-within/session:visible',
          )}
        >
          {[
            {
              key: 'pin',
              label: t(target.pinned ? 'session.unpin' : 'session.pin'),
              icon: target.pinned ? PinOff : Pin,
              run: () => actions.request('pin', target),
            },
            {
              key: 'archive',
              label: t(target.archived ? 'session.restore' : 'session.archive'),
              icon: target.archived ? ArchiveRestore : Archive,
              run: () => actions.request(target.archived ? 'restore' : 'archive', target),
            },
          ].map(({ key, label, icon: Icon, run }) => (
            <button
              key={key}
              type="button"
              disabled={actions.busy}
              aria-label={label}
              title={label}
              onClick={event => {
                event.stopPropagation()
                run()
              }}
              className="flex size-6 items-center justify-center rounded-md text-fg-muted hover:bg-selected hover:text-fg focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40"
            >
              <Icon size={15} strokeWidth={1.5} />
            </button>
          ))}
        </div>
      </div>
      {position &&
        createPortal(
          <div
            ref={menu}
            role="menu"
            aria-label={t('session.menu')}
            data-session-menu
            className="pop-in no-drag fixed z-[70] w-56 rounded-xl border border-line-card bg-popover p-1 text-fg shadow-menu"
            style={{
              left: coords?.x ?? position.x,
              top: coords?.y ?? position.y,
              visibility: coords ? 'visible' : 'hidden',
            }}
            onKeyDown={event => {
              const items = [...menu.current!.querySelectorAll<HTMLButtonElement>('[role=menuitem]:not(:disabled)')],
                i = items.indexOf(document.activeElement as HTMLButtonElement)
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                close()
              }
              if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
                event.preventDefault()
                items[
                  event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? items.length - 1
                      : (i + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length
                ]?.focus({ preventScroll: true })
              }
              if (event.key === 'Tab') {
                event.preventDefault()
                close()
              }
            }}
          >
            <div data-session-menu-head className="mb-1 border-b border-line-subtle px-2.5 pt-1.5 pb-2">
              <div className="truncate text-meta font-semibold text-fg">{target.title}</div>
              <div className="truncate text-label text-fg-faint">{meta}</div>
            </div>
            <MenuItem
              icon={target.pinned ? PinOff : Pin}
              label={t(target.pinned ? 'session.unpin' : 'session.pin')}
              disabled={actions.busy}
              onClick={() => run(() => actions.request('pin', target))}
            />
            <MenuItem
              icon={target.bottomed ? ArrowUpFromLine : ArrowDownToLine}
              label={t(target.bottomed ? 'session.unbottom' : 'session.bottom')}
              disabled={actions.busy}
              onClick={() => run(() => actions.request('bottom', target))}
            />
            <MenuItem
              icon={unread ? Circle : CircleDot}
              label={t(unread ? 'session.markRead' : 'session.markUnread')}
              disabled={target.running}
              onClick={() => run(() => markSessionUnread(target.id, !unread))}
            />
            <MenuSeparator />
            <MenuItem
              icon={Columns2}
              label={t('session.openInSplit')}
              onClick={() =>
                run(() => {
                  const r = document.querySelector('.pane-area')?.getBoundingClientRect()
                  paneActions.openInSplit(target.id, { width: r?.width ?? 0, height: r?.height ?? 0 })
                })
              }
            />
            {branchable && (
              <MenuItem
                icon={GitBranch}
                label={t('branch.menu.fork')}
                data="branch"
                disabled={busy || readOnly}
                hint={
                  busy ? t('branch.menu.busy') : readOnly ? t('branch.menu.copyRemoved') : t('branch.menu.forkHint')
                }
                title={t('branch.menu.forkDesc')}
                onClick={() => run(() => (isLive ? openBranchDialog(target.id) : comingSoon(t('branch.menu.fork'))))}
              />
            )}
            {record && parent && !readOnly && (
              <MenuItem
                icon={GitMerge}
                label={t(mergeLabel(record, 'menu'))}
                data="merge"
                disabled={busy}
                hint={busy ? t('branch.menu.busy') : record.branch?.copyId ? undefined : t('branch.menu.carryNotes')}
                title={t('branch.menu.mergeDesc', { title: parent.title })}
                onClick={() =>
                  run(() => (isLive ? openMergeDialog(target.id) : comingSoon(t(mergeLabel(record, 'menu')))))
                }
              />
            )}
            <MenuSeparator />
            <MenuItem
              icon={PencilLine}
              label={t('session.rename')}
              disabled={actions.busy}
              onClick={() => run(() => actions.request('rename', target))}
            />
            {linkable && (
              <button
                ref={channelTrigger}
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={channelSub}
                data-menu-item="link-channel"
                onMouseEnter={() => setChannelSub(true)}
                onClick={() => setChannelSub(v => !v)}
                onKeyDown={e => {
                  if (e.key === 'ArrowRight') {
                    e.preventDefault()
                    e.stopPropagation()
                    setChannelSub(true)
                    requestAnimationFrame(() =>
                      subMenu.current
                        ?.querySelector<HTMLButtonElement>(
                          '[role=menuitem]:not(:disabled), [role=menuitemcheckbox]:not(:disabled)',
                        )
                        ?.focus({ preventScroll: true }),
                    )
                  }
                }}
                className={cn(
                  'group/item flex h-[30px] w-full items-center gap-2.5 rounded-md px-2.5 text-left text-list hover:bg-hover focus-visible:bg-hover focus-visible:outline-none',
                  channelSub && 'bg-hover',
                )}
              >
                <Hash size={15} strokeWidth={1.5} className="shrink-0 text-fg-muted group-hover/item:text-fg" />
                <span className="min-w-0 flex-1 truncate text-fg">{t('channels.link.menu')}</span>
                <ChevronRight size={14} className="shrink-0 text-fg-faint" />
              </button>
            )}
            {joinable && !linkable && (
              <MenuItem
                icon={Hash}
                label={t('channels.join.menu')}
                onClick={() => run(() => channelActions.openJoin(target.id, target.title))}
              />
            )}
            {bindings.map(b => (
              <MenuItem
                key={b.channelId}
                icon={LogOut}
                label={t('channels.join.leave', { name: channels.find(c => c.id === b.channelId)?.name ?? '?' })}
                onClick={() =>
                  run(
                    () =>
                      void channelActions
                        .leaveSession(target.id, b.channelId)
                        .catch(e =>
                          toast(t('channels.join.leaveFailed', { error: translateMessage((e as Error).message) })),
                        ),
                  )
                }
              />
            ))}
            <MenuItem
              icon={target.archived ? ArchiveRestore : Archive}
              label={t(target.archived ? 'session.restore' : 'session.archive')}
              disabled={actions.busy}
              onClick={() => run(() => actions.request(target.archived ? 'restore' : 'archive', target))}
            />
            <MenuSeparator />
            {/* 只管本机会话的引擎进程（docs/engine-idle-release.md）；进程开没开着界面不知道，没开着时确认后提示 */}
            {!remote && !target.archived && (
              <>
                <MenuItem
                  icon={Power}
                  label={t('session.releaseMenu')}
                  disabled={target.running}
                  hint={target.running ? t('session.releaseRunning') : undefined}
                  onClick={() => run(() => actions.release(target))}
                />
                <MenuItem
                  icon={record?.keepProcess ? ShieldCheck : Shield}
                  label={t('session.keepMenu')}
                  hint={record?.keepProcess ? t('session.keepOn') : undefined}
                  onClick={() => run(() => actions.toggleKeep(target))}
                />
              </>
            )}
            {chat && (
              <MenuItem
                icon={FolderOpen}
                label={t('project.reveal')}
                disabled={remote}
                title={remote ? t('path.revealRemote') : undefined}
                onClick={() =>
                  run(
                    () =>
                      void window
                        .pixelsky!.files.reveal({ sessionId: target.id })
                        .catch(e => toast(translateMessage((e as Error).message) || t('session.retry'))),
                  )
                }
              />
            )}
            <MenuItem
              icon={ChartNoAxesColumn}
              label={t('session.usage.menu')}
              data="usage"
              onClick={() => run(() => setUsageOpen(true))}
            />
            <MenuItem
              icon={Copy}
              label={t('session.copyId')}
              disabled={!copyable}
              hint={copyable ? undefined : t('session.copyIdPending')}
              onClick={() => run(() => actions.copyId(target))}
            />
            <MenuItem
              icon={Trash2}
              label={t('session.deleteMenu')}
              danger
              disabled={actions.busy}
              onClick={() => run(() => actions.request('delete', target))}
            />
          </div>,
          document.body,
        )}
      {position &&
        linkable &&
        channelSub &&
        createPortal(
          <div
            ref={subMenu}
            role="menu"
            aria-label={t('channels.link.menu')}
            data-session-channel-submenu
            className="pop-in no-drag fixed z-[71] max-h-[calc(100vh-16px)] w-56 overflow-y-auto rounded-xl border border-line-card bg-popover p-1 text-fg shadow-menu"
            style={{
              left: subCoords?.x ?? (coords?.x ?? position.x) + 220,
              top: subCoords?.y ?? coords?.y ?? position.y,
              visibility: subCoords ? 'visible' : 'hidden',
            }}
            onKeyDown={event => {
              const items = [
                  ...subMenu.current!.querySelectorAll<HTMLButtonElement>(
                    '[role=menuitem]:not(:disabled), [role=menuitemcheckbox]:not(:disabled)',
                  ),
                ],
                i = items.indexOf(document.activeElement as HTMLButtonElement)
              if (event.key === 'Escape' || event.key === 'ArrowLeft') {
                event.preventDefault()
                event.stopPropagation()
                setChannelSub(false)
                channelTrigger.current?.focus({ preventScroll: true })
              } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
                event.preventDefault()
                items[
                  event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? items.length - 1
                      : (i + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length
                ]?.focus({ preventScroll: true })
              } else if (event.key === 'Tab') {
                event.preventDefault()
                close()
              }
            }}
          >
            {localChannels.length === 0 ? (
              <div className="px-2.5 py-1.5 text-meta text-fg-faint">{t('channels.link.emptyChannels')}</div>
            ) : (
              localChannels.map(c => {
                const linked = !!c.linkedSessions?.includes(target.id)
                return (
                  <button
                    key={c.id}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={linked}
                    onClick={() => {
                      const op = linked
                        ? channelActions.unlinkSession(c.id, target.id)
                        : channelActions.linkSessions(c.id, [target.id])
                      void op
                        .then(() => {
                          if (linked) toast(t('channels.link.unlinked', { channel: c.name }))
                          else
                            toast(t('channels.link.linked', { channel: c.name }), {
                              action: {
                                label: t('channels.join.open'),
                                run: () => {
                                  setPage('channels')
                                  channelActions.openNeeds(false)
                                  channelActions.select(c.id)
                                },
                              },
                            })
                        })
                        .catch(e => toast(translateMessage((e as Error)?.message ?? String(e))))
                    }}
                    className="flex h-[30px] w-full items-center gap-2 rounded-md px-2.5 text-left text-list text-fg hover:bg-hover focus-visible:bg-hover focus-visible:outline-none"
                  >
                    <span className="flex w-3.5 shrink-0 justify-center text-accent-fg">
                      {linked && <Check size={13} strokeWidth={2.5} />}
                    </span>
                    <span className="min-w-0 flex-1 truncate"># {c.name}</span>
                  </button>
                )
              })
            )}
            {joinable && (
              <>
                <MenuSeparator />
                <MenuItem
                  icon={Hash}
                  label={t('channels.link.asMember')}
                  onClick={() => run(() => channelActions.openJoin(target.id, target.title))}
                />
              </>
            )}
          </div>,
          document.body,
        )}
      <SessionUsagePopover
        sessionId={target.id}
        title={target.title}
        open={usageOpen}
        onClose={() => setUsageOpen(false)}
        anchor={row}
        side="right"
      />
    </div>
  )
}

function MenuSeparator() {
  return <div role="separator" className="mx-1 my-1 border-t border-line-subtle" />
}

/** 菜单项：图标灰、悬停变深；右边小字提示（「带上对话」、不能用的原因） */
function MenuItem({
  icon: Icon,
  label,
  onClick,
  disabled,
  danger,
  hint,
  title,
  data,
}: {
  icon: LucideIcon
  label: string
  onClick: () => void
  disabled?: boolean
  danger?: boolean
  hint?: string
  title?: string
  data?: string
}) {
  return (
    <button
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      title={title}
      data-menu-item={data}
      className={cn(
        'group/item flex h-[30px] w-full items-center gap-2.5 rounded-md px-2.5 text-left text-list hover:bg-hover focus-visible:bg-hover focus-visible:outline-none disabled:cursor-default disabled:hover:bg-transparent',
        danger ? 'text-danger hover:bg-danger/10' : 'text-fg',
      )}
    >
      <Icon
        size={15}
        strokeWidth={1.5}
        className={cn(
          'shrink-0',
          danger ? 'text-danger' : 'text-fg-muted group-hover/item:text-fg group-disabled/item:text-fg-muted',
          disabled && 'opacity-40',
        )}
      />
      <span className={cn('min-w-0 flex-1 truncate', disabled && 'opacity-40')}>{label}</span>
      {hint && <span className="max-w-[45%] shrink-0 truncate text-label text-fg-faint">{hint}</span>}
    </button>
  )
}
