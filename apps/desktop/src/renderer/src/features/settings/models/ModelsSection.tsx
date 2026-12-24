import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../../i18n/core'
import type { EngineId } from '@pixelsky/protocol'
import { useEffect, useRef, useState } from 'react'
import { ArrowRight, RefreshCw } from 'lucide-react'
import { Spinner, cn } from '@/ui'
import { useAccount } from '@/features/account/useAccount'
import {
  billingLabel,
  formatMultiplier,
  groupProblem,
  noRouteReason,
  platformModels,
  refreshPlatform,
  usePlatform,
} from '@/features/account/platform'
import { SettingsTabs } from '../SettingsTabs'
import { findSettingRow } from '../settingsJump'
import { MenuModels } from './MenuModels'
import { GroupTitle, SectionTitle } from '../SettingRow'
import { takeModelsScroll } from './scroll'
import { ChannelsSettings, NewTaskRow, MenuLayoutRow } from '@/features/model-channels/ChannelsSettings'
import { AccountsPage } from '@/features/model-channels/AccountsPage'
import { openAccountsPage, useAccountsPage } from '@/features/model-channels/accountsStore'
import { KeyChip, KeyLegend, KeyModeRow } from './PlatformKeyMode'
import { useKeyMode } from '@/features/account/keyMode'
import { CustomModelWindows } from './CustomModelWindows'
import { ModelDetailsSection } from './ModelDetailsSection'
import { ModelSwapSetting } from './ModelSwapSetting'
import { setContextWindow, useContextWindows } from './contextWindows'
import {
  backfillId,
  clearedBackfills,
  mergedModels,
  windowBackfill,
  windowEngines,
  type EngineModelLists,
  type EngineWindowMaps,
} from './modelWindows'
import { scrollInPane, scrollPaneOf } from '@/ui/scrollInPane'

/** 把平台模型的窗口写进各引擎的设置；写不进去的报给界面 */
function writeWindows(
  list: Array<{ engine: EngineId; model: string; value: number | null }>,
  onError: (message: string) => void,
): void {
  Promise.all(list.map(w => setContextWindow(w.engine, 'platform', w.model, w.value))).catch((e: unknown) =>
    onError((e as Error).message),
  )
}

const tabs = ['accounts', 'routes', 'menu', 'details'] as const
type Tab = (typeof tabs)[number]
export function ModelsSection({ jump }: { jump?: { title: string } | null }) {
  useI18n()
  const [tab, setTab] = useState<Tab>('accounts')
  const section = useRef<HTMLElement>(null)
  const selectTab = (next: Tab) => {
    setTab(next)
    if (section.current) scrollPaneOf(section.current)?.scrollTo({ top: 0 })
  }
  // 设置搜索定位前先显示命中项所在页，保留其他页签尚未保存的输入。
  useEffect(() => {
    if (!jump || !section.current) return
    const target = findSettingRow(section.current, jump.title)
    const panel = target?.closest<HTMLElement>('[data-model-panel]')?.dataset.modelPanel
    setTab(tabs.find(t => t === panel) ?? 'accounts')
  }, [jump])
  const platform = usePlatform()
  const account = useAccount()
  const keyMode = useKeyMode().mode
  const codexPlatform = usePlatform('codex')
  const pixelPlatform = usePlatform('pixel')
  const ompPlatform = usePlatform('omp')
  const agyPlatform = usePlatform('antigravity')
  // 菜单里显示的模型和上下文窗口：各引擎的云端模型合在一起（GitHub #20），只有像素星空能跑的线路、
  // 只给 Antigravity 的 Gemini 分组也列出来（docs/ui/menu-models.md）
  const lists: EngineModelLists = {
    claude: platformModels(platform.groups),
    codex: platformModels(codexPlatform.groups),
    pixel: platformModels(pixelPlatform.groups),
    omp: platformModels(ompPlatform.groups),
    antigravity: platformModels(agyPlatform.groups),
  }
  const models = mergedModels(lists)
  const windows: EngineWindowMaps = {
    claude: useContextWindows('claude').platform,
    codex: useContextWindows('codex').platform,
    pixel: useContextWindows('pixel').platform,
    omp: useContextWindows('omp').platform,
  }
  const [windowError, setWindowError] = useState<string | null>(null)
  const backfilled = useRef(new Set<string>())
  // 一个模型一个值，写给每个能跑它的引擎（像素星空没填时按系列自动定，engine pixel/context-window.ts）
  const saveWindow = (model: string, value: number | null): void => {
    setWindowError(null)
    if (value === null) for (const id of clearedBackfills(model, lists, windows)) backfilled.current.add(id)
    writeWindows(
      windowEngines(model, lists).map(engine => ({ engine, model, value })),
      setWindowError,
    )
  }
  // 老版本只写了 Claude Code / Codex 的：补给同样能跑这个模型、却还没填的引擎，显示的和实际用的才一致
  const backfillKey = JSON.stringify(windowBackfill(models, lists, windows))
  useEffect(() => {
    const todo = (JSON.parse(backfillKey) as ReturnType<typeof windowBackfill>).filter(
      w => !backfilled.current.has(backfillId(w)),
    )
    if (!todo.length) return
    for (const w of todo) backfilled.current.add(backfillId(w))
    writeWindows(todo, setWindowError)
  }, [backfillKey])
  const accountsPage = useAccountsPage()
  // 离开模型通道（换到别的设置页、关掉设置）时回到通道页
  useEffect(() => () => openAccountsPage(null), [])
  const visibilityRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!takeModelsScroll()) return
    setTab('menu')
    requestAnimationFrame(() => {
      const el = visibilityRef.current
      if (!el) return
      scrollInPane(el, 'start')
      scrollPaneOf(el)?.scrollBy({ top: -64 })
    })
  }, [])

  // 子页面「模型通道 › ChatGPT 账号」（docs/ui/engine-accounts.md §6）
  if (accountsPage) return <AccountsPage channel={accountsPage} />
  return (
    <section ref={section}>
      <SectionTitle>{tr('modelChannels.title')}</SectionTitle>
      <SettingsTabs active={tab} select={setTab} items={tabs.map(id => ({ id, label: tr(`channelSettings.${id}`) }))} />
      <div data-model-panel="accounts" hidden={tab !== 'accounts'}>
        <ChannelsSettings />
      </div>
      <div
        data-model-panel="routes"
        hidden={tab !== 'routes'}
        data-setting-title={tr('session.ModelSourceMenu.platform')}
      >
        {!platform.email && (
          <p className="rounded-xl bg-surface p-5 text-ui text-fg-muted">
            {tr('channelSettings.login')}
            <button type="button" className="ml-3 text-accent-fg hover:underline" onClick={() => selectTab('accounts')}>
              {tr('channelSettings.accounts')}
            </button>
          </p>
        )}
        {platform.email && (
          <div className="rounded-xl bg-surface px-5 pt-2 shadow-sm">
            <KeyModeRow />
          </div>
        )}
        {platform.email && (
          <GroupTitle
            action={
              <button
                type="button"
                disabled={platform.loading}
                onClick={() => void refreshPlatform()}
                className="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-meta text-fg-muted hover:bg-hover hover:text-fg disabled:opacity-50"
              >
                <RefreshCw size={12} className={cn(platform.loading && 'animate-spin')} />
                {platform.loading ? tr('session.ModelSourceMenu.refreshing') : tr('account.AccountMenu.refresh')}
              </button>
            }
          >
            {tr('channelSettings.routes')} · {platform.groups.length}
          </GroupTitle>
        )}
        {platform.email && (
          <div>
            {platform.groups.length === 0 ? (
              <div className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-meta text-fg-muted">
                {platform.loading ? (
                  <span className="inline-flex items-center gap-2">
                    <Spinner />
                    {tr('session.ModelSourceMenu.loadingRoutes')}{' '}
                  </span>
                ) : (
                  noRouteReason(platform, account.account?.balance ?? null).message
                )}
              </div>
            ) : (
              <div className="overflow-hidden rounded-xl bg-surface shadow-sm">
                <div className="hidden grid-cols-[minmax(0,1fr)_18%_12%_24%_10%] bg-subtle px-5 py-2 text-meta text-fg-muted @min-[680px]:grid">
                  {(['route', 'billing', 'models', 'key', 'rate'] as const).map(k => (
                    <span key={k} className="last:text-right">
                      {tr(`channelSettings.${k}`)}
                    </span>
                  ))}
                </div>
                {platform.groups.map(g => {
                  const problem = groupProblem(g, account.account?.balance ?? null)
                  return (
                    <div
                      key={g.id}
                      className="flex items-center gap-2 border-t border-line-subtle px-5 py-3 @min-[680px]:grid @min-[680px]:grid-cols-[minmax(0,1fr)_18%_12%_24%_10%] @min-[680px]:gap-0"
                    >
                      <div className="min-w-0 flex-1 pr-2">
                        <div className="truncate text-ui text-fg" title={g.name}>
                          {g.name}
                        </div>
                        <span className="block text-meta text-fg-muted @min-[680px]:hidden">
                          {billingLabel(g)} · {tr('settings.models.ModelsSection.models', { p0: g.models.length })}
                        </span>
                        {problem && <div className="text-meta text-danger">{problem}</div>}
                      </div>
                      <span className="hidden text-meta text-fg-muted @min-[680px]:block">{billingLabel(g)}</span>
                      <span className="hidden text-ui text-fg @min-[680px]:block">{g.models.length}</span>
                      <span>{g.key ? <KeyChip value={g.key} mode={keyMode} /> : '—'}</span>
                      <span className="min-w-11 shrink-0 text-right text-ui text-fg-secondary tabular-nums">
                        {formatMultiplier(g.rate_multiplier)}
                      </span>
                    </div>
                  )
                })}
              </div>
            )}
            {platform.groups.some(g => g.key) && <KeyLegend mode={keyMode} />}
            <button
              className="mt-4 flex items-center gap-1.5 text-meta text-accent-fg hover:underline"
              onClick={() => selectTab('menu')}
            >
              {tr('channelSettings.configureMenu')} <ArrowRight size={14} />
            </button>
          </div>
        )}
      </div>
      <div
        data-model-panel="menu"
        data-setting-title={tr('settings.models.ModelsSection.modelsShownInMenu')}
        hidden={tab !== 'menu'}
      >
        <div className="flex flex-col gap-3">
          <NewTaskRow />
          <MenuLayoutRow />
          <ModelSwapSetting />
        </div>
        {/* 菜单里显示的模型（docs/ui/menu-models.md）：只记隐藏的，线路新加的模型默认显示 */}
        {platform.email && models.length > 0 && (
          <div ref={visibilityRef} className="mt-5 scroll-mt-4">
            <MenuModels
              models={models}
              lists={lists}
              groups={{
                claude: platform.groups,
                codex: codexPlatform.groups,
                pixel: pixelPlatform.groups,
                omp: ompPlatform.groups,
                antigravity: agyPlatform.groups,
              }}
              windows={windows}
              hidden={platform.hiddenModels}
              windowError={windowError}
              onWindow={saveWindow}
            />
          </div>
        )}

        {/* 自定义 API 的模型也能在这里填窗口（docs/ui/context-settings-branch-switch.md §2.3.1） */}
        <CustomModelWindows />
      </div>
      <div data-model-panel="details" hidden={tab !== 'details'}>
        <ModelDetailsSection active={tab === 'details'} lists={lists} windows={windows} />
      </div>
    </section>
  )
}
