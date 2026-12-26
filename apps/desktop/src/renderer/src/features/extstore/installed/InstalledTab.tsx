import { useMemo, useState } from 'react'
import type { ExtPackInfo, ExtStoreUpdates } from '@pixelsky/protocol'
import { ArrowDownToLine, Check, ChevronDown, ChevronRight, Cpu, Search, ShieldCheck } from 'lucide-react'
import { Button, cn, PopoverItem } from '@/ui'
import { GroupTitle } from '@/features/settings/SettingRow'
import { ExtensionFilters } from '@/features/settings/extensions/ExtensionFilters'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { useI18n } from '@/i18n/I18nProvider'
import { packTitle } from '@/features/settings/extensions/model'
import { InstalledRow } from './InstalledRow'
import {
  INSTALLED_KINDS,
  blocklistLine,
  filterInstalled,
  installedCounts,
  sortInstalled,
  updateCandidates,
  type InstalledCategory,
  type InstalledFilter,
} from './installedModel'

export interface InstalledTabProps {
  /** 全部扩展（含内置、商店、文件夹）；这里自己排序和筛选 */
  packs: ExtPackInfo[]
  /** extstore.state().updates（checkUpdates 的结果也并进来） */
  updates: ExtStoreUpdates
  /** 当前连的站点（extstore.state().site）；null = 还不知道，不判断「别的站点」 */
  site: string | null
  /** extstore.state().blocklistAt */
  blocklistAt: string | null
  /** 当前时间（毫秒）；测试传假的 */
  now: number
  /** 正在装（更新 / 换回）的扩展 id：extstore.state().installing 的键 */
  installingIds: ReadonlySet<string>
  /** 有操作在跑（全部更新、开关、卸载）：禁用按钮 */
  busy: boolean
  /** 全部更新结束后的汇总「更新了 N 个，M 个失败」；没有就不显示 */
  summary: string | null
  installErrors: Readonly<Record<string, string>>
  onOpen(key: string): void
  onToggle(key: string, enabled: boolean): void
  onPlugins(): void
  onReload(key: string): void
  /** 参数就是 updateCandidates 的结果；接线处用 runUpdateAll 逐个装 */
  onUpdateAll(candidates: ExtPackInfo[]): void
  onUpdate(pack: ExtPackInfo): void
  onRollback(pack: ExtPackInfo, version: string): void
  /** 确认框点了「卸载」之后（商店和文件夹的都走 extpacks:remove） */
  onUninstall(pack: ExtPackInfo): void
}

export function InstalledTab(p: InstalledTabProps) {
  const { locale, t } = useI18n()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<InstalledFilter>('all')
  const [category, setCategory] = useState<InstalledCategory>('all')
  const [confirm, setConfirm] = useState<ExtPackInfo | null>(null)

  const sorted = useMemo(() => sortInstalled(p.packs), [p.packs])
  const q = { query, filter, category, updates: p.updates, site: p.site, locale }
  const shown = filterInstalled(sorted, q)
  const counts = installedCounts(sorted, q)
  const candidates = updateCandidates(sorted, p.updates, p.site)
  const blocklist = blocklistLine(p.blocklistAt, p.now)

  const [folded, setFolded] = useState<Record<string, boolean>>({})
  const groups = new Map<ExtPackInfo['source'], ExtPackInfo[]>()
  for (const pack of shown) {
    const list = groups.get(pack.source)
    if (list) list.push(pack)
    else groups.set(pack.source, [pack])
  }
  const filtering = !!query.trim() || filter !== 'all' || category !== 'all'
  const reset = () => {
    setQuery('')
    setCategory('all')
    setFilter('all')
  }
  const filters: Record<InstalledFilter, string> = {
    all: t('extstore.installed.filter.all'),
    updates: t('extstore.installed.filter.updates', { n: counts.updates }),
    disabled: t('extstore.installed.filter.disabled', { n: counts.disabled }),
  }
  const chips = []
  if (filter !== 'all') chips.push({ label: filters[filter], clear: () => setFilter('all') })
  if (category !== 'all')
    chips.push({ label: t(`extstore.installed.category.${category}`), clear: () => setCategory('all') })

  const folder = confirm?.source === 'folder'
  return (
    <div data-installed-tab className="contents">
      <ExtensionFilters
        search={t('extstore.installed.search')}
        query={query}
        onQuery={setQuery}
        chips={chips}
        onReset={reset}
      >
        <div>
          <h5>{t('extensions.statusFilter')}</h5>
          {(['all', 'updates', 'disabled'] as const).map(value => (
            <PopoverItem
              key={value}
              role="menuitemradio"
              checked={filter === value}
              selected={filter === value}
              icon={<Check size={14} className={cn(filter !== value && 'invisible')} />}
              onClick={() => setFilter(value)}
            >
              {value === 'all' ? filters.all + ' ' + counts.all : filters[value]}
            </PopoverItem>
          ))}
        </div>
        <div>
          <h5>{t('extstore.installed.categories')}</h5>
          {(['all', ...INSTALLED_KINDS] as const).map(value => (
            <PopoverItem
              key={value}
              role="menuitemradio"
              checked={category === value}
              selected={category === value}
              icon={<Check size={14} className={cn(category !== value && 'invisible')} />}
              hint={String(value === 'all' ? counts.categoryAll : counts.kinds[value])}
              onClick={() => setCategory(value)}
            >
              {t(`extstore.installed.category.${value}`)}
            </PopoverItem>
          ))}
        </div>
      </ExtensionFilters>
      <div className="flex min-w-0 flex-col gap-5">
        {candidates.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-accent-soft px-3 py-2 text-list text-accent-fg">
            <ArrowDownToLine size={15} />
            <button
              type="button"
              className="mr-auto hover:underline"
              onClick={() => {
                reset()
                setFilter('updates')
                setFolded(prev => ({ ...prev, 'search-store': false }))
              }}
            >
              {t('extensions.updatesAvailable', { n: candidates.length })}
            </button>
            <button
              type="button"
              className="font-medium hover:underline disabled:opacity-50"
              disabled={p.busy || !!p.installingIds.size}
              onClick={() => p.onUpdateAll(candidates)}
            >
              {t('extstore.installed.updateAll')}
            </button>
          </div>
        )}
        {p.summary && (
          <p role="status" className="text-ui text-fg-muted">
            {p.summary}
          </p>
        )}
        {[...groups].map(([source, packs]) => {
          // 筛选结果默认展开，不改变用户在完整列表里的折叠状态。
          const key = filtering ? 'search-' + source : source
          const open = !folded[key]
          const Chevron = open ? ChevronDown : ChevronRight
          return (
            <section key={source} data-installed-group={source}>
              <GroupTitle>
                <button
                  type="button"
                  aria-expanded={open}
                  className="flex items-center gap-2 hover:text-accent-fg"
                  onClick={() => setFolded(prev => ({ ...prev, [key]: open }))}
                >
                  <Chevron size={14} className="text-fg-muted" />
                  {t(`extensions.group.${source}`)}
                  <span className="text-meta font-normal text-fg-muted tabular-nums">{packs.length}</span>
                </button>
              </GroupTitle>
              {open && (
                <ul className="overflow-hidden rounded-xl border border-line-card bg-surface shadow-sm">
                  {packs.map(pack => (
                    <InstalledRow
                      key={pack.key}
                      pack={pack}
                      update={pack.id ? p.updates[pack.id] : undefined}
                      site={p.site}
                      installing={!!pack.id && p.installingIds.has(pack.id)}
                      busy={p.busy}
                      error={pack.id ? p.installErrors[pack.id] : undefined}
                      onReload={p.onReload}
                      onOpen={p.onOpen}
                      onToggle={p.onToggle}
                      onUpdate={p.onUpdate}
                      onRollback={p.onRollback}
                      onUninstall={setConfirm}
                    />
                  ))}
                </ul>
              )}
            </section>
          )
        })}
        {!shown.length && (
          <div className="flex flex-col items-center gap-3 rounded-xl border border-line-card bg-surface py-9 text-ui text-fg-muted">
            <Search size={22} />
            {t('extstore.installed.empty')}
            {filtering && <Button onClick={reset}>{t('settings.usage.UsageSection.clearFilters')}</Button>}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {blocklist && (
            <p
              data-blocklist-line
              className={cn(
                'flex items-center gap-2 text-meta',
                blocklist.kind === 'stale' ? 'text-warn' : 'text-fg-faint',
              )}
            >
              <ShieldCheck size={14} />
              {blocklist.kind === 'stale'
                ? t('extstore.installed.blocklist.stale')
                : t('extstore.installed.blocklist.at', { at: blocklist.at })}
            </p>
          )}
          <Button className="ml-auto" variant="ghost" icon={Cpu} onClick={p.onPlugins}>
            {t('extensions.managePlugins')}
          </Button>
        </div>
      </div>
      {confirm && (
        <ConfirmDialog
          title={t(folder ? 'extensions.removeTitle' : 'extstore.installed.uninstallTitle', {
            name: packTitle(confirm, locale),
          })}
          description={t(folder ? 'extensions.detail.removeConfirm' : 'extstore.installed.uninstallConfirm')}
          confirmLabel={t(folder ? 'extensions.detail.removeYes' : 'extstore.installed.uninstallYes')}
          cancelLabel={t('extstore.installed.uninstallNo')}
          busy={p.busy}
          danger
          onConfirm={() => {
            const target = confirm
            setConfirm(null)
            p.onUninstall(target)
          }}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  )
}
