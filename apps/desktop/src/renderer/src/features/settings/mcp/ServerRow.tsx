import { useState } from 'react'
import {
  ChevronRight,
  Copy,
  Ellipsis,
  FolderClosed,
  FolderOpen,
  Globe,
  Info,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  Wrench,
} from 'lucide-react'
import { Button, cn, IconButton, Switch } from '@/ui'
import { ActionMenu, type MenuAction } from '@/ui/ActionMenu'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { tr } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { ServerIcon } from './ServerIcon'
import type { ConnectorActions } from '@/features/panel/connectors/useConnectors'
import { McpServers } from '@/features/extpacks/McpServers'
import { PackIcon } from '../extensions/PackList'
import { usePluginText } from '../plugins/text'
import { engineName, managed, statusLabels, type Server } from './servers'

export type RowAction = 'detail' | 'edit' | 'duplicate' | 'remove' | 'submit' | 'check' | 'toggle' | 'reveal'
type Props = { row: Server; busy: boolean; session: ConnectorActions; act: (action: RowAction) => void }

function Identity({ row }: { row: Server }) {
  const t = usePluginText()
  const project = row.scope === 'project'
  const ScopeIcon = project ? FolderClosed : Globe
  const engines = row.engines.map(engineName).join(' / ')
  const tag = row.config?.type
  return (
    <>
      <ServerIcon name={row.name} fallback={row.pack ? <PackIcon pack={row.pack.source} size={40} /> : undefined} />
      <span className="block min-w-0">
        <span className="flex items-center gap-2">
          <span className="truncate text-[calc(15px*var(--font-scale,1))] font-semibold text-fg" title={row.name}>
            {row.name}
          </span>
          {tag && (
            <span className="shrink-0 rounded bg-subtle px-1.5 py-0.5 font-mono text-label text-fg-muted">
              {tag === 'stdio' ? tag : tag.toUpperCase()}
            </span>
          )}
        </span>
        <span className="mt-1 flex min-w-0 items-center gap-1.5 text-meta text-fg-muted">
          <ScopeIcon size={13} className="shrink-0" />
          <span className="shrink-0">{t(project ? '当前项目' : '全局')}</span> ·{' '}
          <span className="truncate" title={engines}>
            {engines}
          </span>
        </span>
      </span>
    </>
  )
}
function Status({ row }: { row: Server }) {
  const t = usePluginText()
  const s = row.status
  const check = row.entry?.check
  const hint = row.live
    ? t('本次会话')
    : check
      ? t('上次检测') + ' · ' + new Date(check.at).toLocaleString()
      : undefined
  return (
    <span
      title={hint}
      className={cn(
        'inline-flex items-center gap-2 text-list whitespace-nowrap text-fg-muted',
        s === 'connected' || s === 'passed'
          ? 'text-success'
          : s === 'failed'
            ? 'text-danger'
            : s === 'auth' || s === 'approval'
              ? 'text-warn-text'
              : '',
      )}
    >
      <i className={cn('size-[7px] shrink-0 rounded-full bg-current', s === 'pending' && 'animate-pulse')} />
      {t(statusLabels[s])}
    </span>
  )
}
export function ServerRow({ row, act, busy, session }: Props) {
  const t = usePluginText()
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null)
  const entry = managed(row)
  const items: MenuAction[] = [{ icon: Info, label: t('服务器详情'), run: () => act('detail') }]
  if (entry) {
    items.push(
      { icon: Pencil, label: t('编辑'), run: () => act('edit') },
      { icon: Copy, label: t('复制为新配置'), run: () => act('duplicate') },
      { icon: RefreshCw, label: t('测试连接'), run: () => act('check') },
    )
  }
  if (row.entry) {
    items.push({ icon: FolderOpen, label: t('查看位置'), run: () => act('reveal') })
    if (row.entry.kind === 'mcp')
      items.push({ icon: Upload, label: tr('plugins.market.open'), run: () => act('submit') })
  }
  if (entry) items.push({ icon: Trash2, label: t('移除'), danger: true, separator: true, run: () => act('remove') })
  const liveName = row.live?.name
  const canLogin = liveName && row.status === 'auth' && session.ops.includes('login')
  const canReconnect = liveName && row.status === 'failed' && session.ops.includes('reconnect')
  const tools = tr('connectors.toolCount', { count: row.tools.length })
  return (
    <li className="mcp-row" data-mcp-row={row.key}>
      <button
        type="button"
        className="mcp-name flex min-w-0 items-center gap-3.5 rounded-lg text-left"
        onClick={() => act('detail')}
      >
        <Identity row={row} />
      </button>
      <div className="mcp-status">
        <Status row={row} />
      </div>
      <div className="mcp-tools">
        {canLogin || canReconnect ? (
          <Button
            variant="ghost"
            disabled={!!session.busy}
            className="h-7 px-1 text-meta text-accent-fg"
            onClick={() => (canLogin ? session.login(liveName!) : session.reconnect(liveName!))}
          >
            {tr(canLogin ? 'connectors.login' : 'connectors.reconnect')}
          </Button>
        ) : row.status === 'connected' || row.status === 'passed' ? (
          <button
            type="button"
            onClick={() => act('detail')}
            className="flex items-center gap-1.5 rounded-md p-1 text-meta whitespace-nowrap text-fg-muted hover:bg-hover hover:text-fg"
          >
            <Wrench size={14} />
            {tools}
            <ChevronRight size={12} />
          </button>
        ) : entry && row.status !== 'disabled' ? (
          <Button
            className="h-7 px-1 text-meta text-accent-fg"
            icon={RefreshCw}
            variant="ghost"
            disabled={busy}
            onClick={() => act('check')}
          >
            {row.status === 'pending' ? t('检测中…') : t('测试连接')}
          </Button>
        ) : null}
      </div>
      <div className="mcp-actions flex shrink-0 items-center justify-end gap-3">
        {entry ? (
          <Switch
            label={entry.name + ' · ' + t('已启用')}
            checked={entry.enabled}
            disabled={busy}
            onChange={() => act('toggle')}
          />
        ) : (
          <span className="text-meta text-fg-muted">
            {t(row.pack ? '扩展' : row.entry?.kind === 'plugin' ? '随插件启用' : '只读')}
          </span>
        )}
        {row.pack ? (
          <Button variant="ghost" className="h-7 px-1.5 text-meta" onClick={() => act('detail')}>
            {t('管理')}
          </Button>
        ) : (
          <IconButton
            icon={Ellipsis}
            size={30}
            iconSize={19}
            label={row.name + ' · ' + tr('connectors.more')}
            disabled={busy}
            aria-haspopup="menu"
            aria-expanded={!!point}
            onClick={e => {
              const rect = e.currentTarget.getBoundingClientRect()
              setPoint({ x: rect.right - 192, y: rect.bottom + 3 })
            }}
          />
        )}
        {point && <ActionMenu {...point} actions={items} label={row.name} onClose={() => setPoint(null)} />}
      </div>
    </li>
  )
}

export function ServerDetail({
  row,
  busy,
  act,
  onClose,
  error,
}: {
  row: Server
  error: string
  busy: boolean
  act: Props['act']
  onClose: () => void
}) {
  const t = usePluginText()
  const { locale } = useI18n()
  const [query, setQuery] = useState('')
  const tools = row.tools.filter(tool =>
    (tool.name + ' ' + (tool.description ?? '')).toLowerCase().includes(query.toLowerCase().trim()),
  )
  const entry = managed(row),
    config = row.config
  const secrets = Object.keys(config?.type === 'stdio' ? (config.env ?? {}) : (config?.headers ?? {}))
  const message = row.live ? row.live.error : (row.entry?.error ?? row.entry?.check?.message)
  return (
    <ConfirmDialog
      error={error}
      wide
      title={t('服务器详情')}
      busy={busy}
      cancelLabel={t('关闭详情')}
      onCancel={onClose}
      hideConfirm={!entry}
      confirmLabel={t('编辑')}
      onConfirm={() => act('edit')}
      extra={entry ? { label: t('测试连接'), onClick: () => act('check') } : undefined}
      description={
        <div className="space-y-4">
          <div className="flex min-w-0 items-center gap-3">
            <Identity row={row} />
            <div className="ml-auto shrink-0">
              <Status row={row} />
            </div>
          </div>
          {row.pack ? (
            <>
              {!row.pack.active && (
                <p className="text-meta text-warn">{t('扩展未启用或此连接器不可用，请在扩展页检查。')}</p>
              )}
              <McpServers
                key={row.pack.source.revision}
                servers={[row.pack.server]}
                status={row.pack.source.mcp}
                packKey={row.pack.active ? row.pack.source.key : undefined}
              />
            </>
          ) : (
            <>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-lg bg-subtle p-3 text-list break-words [&>dt]:text-fg-muted">
                {row.description && (
                  <>
                    <dt>{t('描述')}</dt>
                    <dd>{row.description}</dd>
                  </>
                )}
                {config && (
                  <>
                    <dt>{t(config.type === 'stdio' ? '命令或程序路径' : '服务地址')}</dt>
                    <dd data-private="secret" className="selectable font-mono text-meta break-all">
                      {config.type === 'stdio' ? [config.command, ...(config.args ?? [])].join(' ') : config.url}
                    </dd>
                  </>
                )}
                {!!secrets.length && (
                  <>
                    <dt>{t(config?.type === 'stdio' ? '环境变量' : '请求头')}</dt>
                    <dd className="font-mono text-meta break-all">
                      {secrets.map(key => key + ' = ••••••••').join(', ')}
                    </dd>
                  </>
                )}
                <dt>{t('来源')}</dt>
                <dd className="break-all">{row.entry?.source.location || t('像素星空管理')}</dd>
                <dt>{t('作用范围')}</dt>
                <dd className="break-all">{row.entry?.scope.kind === 'project' ? row.entry.scope.path : t('全局')}</dd>
                <dt>{t('适用引擎')}</dt>
                <dd>{row.engines.map(engineName).join(' / ')}</dd>
              </dl>
              {row.entry?.origin === 'native' && (
                <p className="text-meta text-fg-muted">
                  {t('原生配置请在 Claude Code 中管理；导入副本后可在这里单独配置。')}
                </p>
              )}
              {entry && config?.type === 'stdio' && <p className="text-meta text-warn">{t('测试时会运行此命令。')}</p>}
            </>
          )}
          {(message || row.live) && (
            <p
              className={cn(
                'selectable text-meta break-words',
                row.status === 'failed' ? 'text-danger' : 'text-fg-muted',
              )}
            >
              {row.live
                ? t('本次会话')
                : row.entry?.check
                  ? t('上次检测') + ' · ' + new Date(row.entry.check.at).toLocaleString(locale)
                  : null}{' '}
              {message}
            </p>
          )}
          {row.tools.length > 0 && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b>
                  {t('可用工具')} · {row.tools.length}
                </b>
                <label className="flex items-center gap-2 rounded-md border border-line px-2 py-1.5 focus-within:border-accent-line">
                  <Search size={14} />
                  <input
                    type="search"
                    placeholder={t('搜索工具…')}
                    aria-label={t('搜索工具…')}
                    className="w-36 bg-transparent text-meta outline-none"
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                  />
                </label>
              </div>
              <ul className="selectable max-h-64 divide-y divide-line-subtle overflow-auto">
                {tools.map(tool => (
                  <li className="py-2 break-words" key={tool.name}>
                    <code className="font-mono text-meta font-semibold">{tool.name}</code>
                    <p className="text-meta whitespace-pre-wrap text-fg-muted">{tool.description}</p>
                  </li>
                ))}
              </ul>
              {!tools.length && <p>{t('没有匹配的工具')}</p>}
            </>
          )}
        </div>
      }
    />
  )
}
