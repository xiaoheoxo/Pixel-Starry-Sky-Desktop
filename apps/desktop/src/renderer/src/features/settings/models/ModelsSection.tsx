import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../../i18n/core'
// 设置 › 模型通道（docs/ui/model-channels.md §2.1）：最上面四张通道卡和「新对话用」（model-channels/ChannelsSettings.tsx，
// 自定义 API 的接口列在第四张卡里，docs/ui/custom-api.md）；下面是平台线路一览、菜单里显示的模型。AI 写提交信息、语音输入在「AI 辅助」，请求重试在「本机引擎」（docs/ui/settings-reorg.md）。
import type { EngineId } from '@pixelsky/protocol'
import { useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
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
import { MenuModels } from './MenuModels'
import { GroupTitle, SectionTitle } from '../SettingRow'
import { takeModelsScroll } from './scroll'
import { ChannelsSettings } from '@/features/model-channels/ChannelsSettings'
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
import { scrollInPane } from '@/ui/scrollInPane'

/** 把平台模型的窗口写进各引擎的设置；写不进去的报给界面 */
function writeWindows(
  list: Array<{ engine: EngineId; model: string; value: number | null }>,
  onError: (message: string) => void,
): void {
  Promise.all(list.map(w => setContextWindow(w.engine, 'platform', w.model, w.value))).catch((e: unknown) =>
    onError((e as Error).message),
  )
}

export function ModelsSection() {
  useI18n()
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
    if (takeModelsScroll() && visibilityRef.current) scrollInPane(visibilityRef.current, 'start')
  }, [])

  // 子页面「模型通道 › ChatGPT 账号」（docs/ui/engine-accounts.md §6）
  if (accountsPage) return <AccountsPage channel={accountsPage} />
  return (
    <section>
      <SectionTitle>{tr('modelChannels.title')}</SectionTitle>
      <p className="-mt-2 mb-5 text-meta text-fg-muted">{tr('modelChannels.intro')}</p>

      <ChannelsSettings />

      {/* 平台线路一览（登录了像素星空才有） */}
      {/* 刷新放在节标题右端，不再单独漂一行（docs/ui/settings-page-templates.md §8） */}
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
          {tr('session.ModelSourceMenu.platform')}
        </GroupTitle>
      )}
      {platform.email && (
        <div>
          <KeyModeRow />
          {platform.groups.some(g => g.key) && (
            <p className="mb-2 text-meta text-fg-muted">{tr('platformKey.routesHint')}</p>
          )}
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
              {platform.groups.map(g => {
                const problem = groupProblem(g, account.account?.balance ?? null)
                return (
                  <div
                    key={g.id}
                    className="relative flex items-center gap-3 px-5 py-3 first:[&>.route-row-divider]:hidden"
                  >
                    <span
                      aria-hidden
                      className="route-row-divider pointer-events-none absolute top-0 right-5 left-5 h-px bg-line-subtle/55"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-ui text-fg">{g.name}</span>
                      <span className={cn('block text-meta', problem ? 'text-danger' : 'truncate text-fg-muted')}>
                        {billingLabel(g)} ·{' '}
                        {problem ?? tr('settings.models.ModelsSection.models', { p0: g.models.length })}
                      </span>
                    </span>
                    <KeyChip value={g.key} mode={keyMode} />
                    <span className="min-w-11 shrink-0 text-right text-ui text-fg-secondary tabular-nums">
                      {formatMultiplier(g.rate_multiplier)}
                    </span>
                  </div>
                )
              })}
            </div>
          )}
          {platform.groups.some(g => g.key) && <KeyLegend mode={keyMode} />}
        </div>
      )}

      {/* 菜单里显示的模型（docs/ui/menu-models.md）：只记隐藏的，线路新加的模型默认显示 */}
      {platform.email && models.length > 0 && (
        <div ref={visibilityRef} data-setting-title="菜单里显示的模型" className="mt-5 scroll-mt-4">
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

      {/* 服务方换了模型时怎么办（docs/ui/feature-gaps-batch3.md §3） */}
      <ModelSwapSetting />

      {/* 联网公开目录开关与按通道模型明细编辑（docs/ui/agnes-model-guide-plan.md §4） */}
      <ModelDetailsSection />
    </section>
  )
}
