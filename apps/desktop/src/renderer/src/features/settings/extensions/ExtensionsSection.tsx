import { Activity, useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { Cpu, Ellipsis, FolderPlus, Package, RefreshCw } from 'lucide-react'
import type { ExtPackInfo } from '@pixelsky/protocol'
import { Button, IconButton, Popover, PopoverItem } from '@/ui'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { scrollPaneOf } from '@/ui/scrollInPane'
import { useI18n } from '@/i18n/I18nProvider'
import { translateMessage } from '@/i18n/core'
import { useMachines } from '@/features/machines/store'
import { refreshPacks, usePackState } from '@/features/extpacks/store'
import { openExtTab, trackExtPage, useExtDetail, useExtTab } from '@/features/extstore/nav'
import { StoreDetailPage } from '@/features/extstore/detail/StoreDetailPage'
import { PublishPage } from '@/features/extstore/publish/PublishPage'
import { checkExtUpdates, installExtension, touchExtStore, useExtStore } from '@/features/extstore/store'
import { InstalledTab } from '@/features/extstore/installed/InstalledTab'
import { runUpdateAll } from '@/features/extstore/installed/installedModel'
import { SettingsActions } from '../SettingRow'
import { PluginsSection } from '../plugins/PluginsSection'
import { DiscoverTab } from './DiscoverTab'
import { FilterTarget } from './ExtensionFilters'
import { ExtTabs } from './ExtTabs'
import { PackDetail } from './PackDetail'
import { packTitle } from './model'

/** 文件夹加载、重载和引擎配置在已安装与发现两页共用。 */
export function ExtensionsSection({
  navigation,
  pluginsOpen,
  onPluginsChange,
}: {
  navigation?: ReactNode
  pluginsOpen: boolean
  onPluginsChange(open: boolean): void
}) {
  const { t, locale } = useI18n()
  const machines = useMachines()
  const tab = useExtTab()
  const [filters, setFilters] = useState<HTMLDivElement | null>(null)
  const detail = useExtDetail()
  const state = usePackState()
  const store = useExtStore()
  const bridge = window.pixelsky?.extpacks
  const [selected, setSelected] = useState<string | null>(null)
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [summary, setSummary] = useState<string | null>(null)
  const selectedPack = state.packs.find(p => p.key === selected)
  const showPlugins = () => onPluginsChange(true)
  const closePlugins = () => onPluginsChange(false)

  useEffect(() => {
    touchExtStore()
    return trackExtPage()
  }, [])

  // 发现列表自行恢复浏览位置，其他视图从顶部开始。
  useLayoutEffect(() => {
    if (filters && (tab !== 'discover' || detail)) scrollPaneOf(filters)?.scrollTo({ top: 0 })
  }, [filters, tab, detail])

  const run = async <T,>(job: () => Promise<T> | undefined): Promise<T | undefined> => {
    if (busy) return undefined
    setBusy(true)
    setError(null)
    setSummary(null)
    try {
      const out = await job()
      await refreshPacks()
      return out
    } catch (e) {
      setError(translateMessage((e as Error)?.message ?? String(e)))
      return undefined
    } finally {
      setBusy(false)
    }
  }

  const addFolder = async (): Promise<void> => {
    const added = await run(() => bridge?.addFolder(null))
    if (added) {
      openExtTab('installed')
      setSelected(added.key)
    }
  }

  // 装 / 更新 / 换回：installExtension 失败不抛错而是把原因记在状态里（显示在对应的行 / 详情上），这里转成抛错好让 runUpdateAll 数失败
  // 提示里要用的名字和种类：这里都是已装的扩展，只会是更新或换回，不会是「已安装」
  const install = async (id: string, version: string, rollback = false): Promise<void> => {
    const pack = state.packs.find(p => p.id === id)
    const name = pack ? packTitle(pack, locale) : undefined
    if (!(await installExtension(id, version, { rollback, kind: 'update', name }))) throw new Error('install failed')
  }

  const update = (pack: ExtPackInfo, rollbackTo?: string) => {
    const id = pack.id
    const version = rollbackTo ?? (id && store.state.updates[id]?.latest)
    if (id && version) void run(() => install(id, version, !!rollbackTo).catch(() => undefined))
  }

  return (
    <section data-setting-title={t('extensions.title')}>
      {tab !== 'publish' && (
        <SettingsActions>
          {tab === 'installed' ? (
            <Button icon={RefreshCw} disabled={store.checking || busy} onClick={() => void checkExtUpdates()}>
              {t(store.checking ? 'extstore.installed.checking' : 'extstore.installed.checkUpdates')}
            </Button>
          ) : (
            <Button icon={Cpu} onClick={showPlugins}>
              {t('extensions.enginePlugins')}
            </Button>
          )}
          <div className="flex items-center gap-2 @max-[480px]/pane:flex-auto">
            <Button
              variant="primary"
              icon={FolderPlus}
              className="@max-[480px]/pane:flex-auto @max-[480px]/pane:justify-center"
              disabled={busy}
              data-setting-title={t('extensions.loadFolder')}
              onClick={() => void addFolder()}
            >
              {t('extensions.loadFolder')}
            </Button>
            <div>
              <IconButton
                icon={Ellipsis}
                size={32}
                className="border border-line bg-surface shadow-sm"
                label={t('extensions.more')}
                aria-haspopup="menu"
                aria-expanded={more}
                onClick={() => setMore(!more)}
              />
              <Popover role="menu" open={more} onClose={() => setMore(false)} align="end">
                <PopoverItem
                  icon={<RefreshCw size={15} />}
                  disabled={busy}
                  onClick={() => {
                    setMore(false)
                    void run(() => bridge?.reload(null))
                  }}
                >
                  {t('extensions.reloadAll')}
                </PopoverItem>
                {tab === 'installed' ? (
                  <PopoverItem
                    icon={<Cpu size={15} />}
                    onClick={() => {
                      setMore(false)
                      showPlugins()
                    }}
                  >
                    {t('extensions.managePlugins')}
                  </PopoverItem>
                ) : (
                  <PopoverItem
                    icon={<Package size={15} />}
                    onClick={() => {
                      setMore(false)
                      openExtTab('installed')
                    }}
                  >
                    {t('extstore.tab.installed')}
                  </PopoverItem>
                )}
              </Popover>
            </div>
          </div>
        </SettingsActions>
      )}
      <div className="contents @min-[640px]:sticky @min-[640px]:top-0 @min-[640px]:z-10 @min-[640px]:block @min-[640px]:bg-app">
        {navigation}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 pb-4">
          <ExtTabs value={tab} onChange={openExtTab} installedCount={state.packs.length} />
          <div ref={setFilters} className="min-w-0 flex-[1_1_260px] empty:hidden @max-[640px]:basis-full" />
        </div>
      </div>
      {error && (
        <p role="alert" className="mb-3 text-ui break-words text-danger">
          {error}
        </p>
      )}
      <FilterTarget.Provider value={filters}>
        {tab === 'discover' && (detail ? <StoreDetailPage key={detail} id={detail} /> : <DiscoverTab />)}
        {tab === 'publish' && <PublishPage />}
        <Activity mode={tab === 'installed' ? 'visible' : 'hidden'}>
          <InstalledTab
            packs={state.packs}
            updates={store.state.updates}
            site={store.state.site || null}
            blocklistAt={store.state.blocklistAt}
            now={Date.now()}
            installingIds={new Set(Object.keys(store.state.installing))}
            busy={busy}
            summary={summary}
            onOpen={setSelected}
            onToggle={(key, on) => void run(() => bridge?.setEnabled(key, on))}
            onPlugins={showPlugins}
            onReload={key => void run(() => bridge?.reload(key))}
            installErrors={store.installErrors}
            onUpdateAll={candidates =>
              void run(async () => {
                const r = await runUpdateAll(candidates, store.state.updates, (id, v) => install(id, v))
                setSummary(t('extstore.installed.updateAllDone', r))
              })
            }
            onUpdate={pack => update(pack)}
            onRollback={update}
            onUninstall={pack => void run(() => bridge?.remove(pack.key))}
          />
        </Activity>
      </FilterTarget.Provider>
      {selectedPack && (
        <ConfirmDialog
          wide
          hideConfirm
          title={t('extensions.viewDetails')}
          description={
            <PackDetail
              key={selectedPack.key}
              pack={selectedPack}
              all={state.packs}
              onClose={() => setSelected(null)}
            />
          }
          busy={false}
          confirmLabel=""
          cancelLabel={t('extensions.detail.close')}
          onConfirm={() => setSelected(null)}
          onCancel={() => setSelected(null)}
        />
      )}
      {pluginsOpen && (
        <ConfirmDialog
          wide
          hideConfirm
          title={t('extensions.enginePlugins')}
          description={machines.currentId === 'local' ? <PluginsSection /> : t('machines.remoteExtensions')}
          busy={false}
          confirmLabel=""
          cancelLabel={t('plugins.market.done')}
          onConfirm={closePlugins}
          onCancel={closePlugins}
        />
      )}
    </section>
  )
}
