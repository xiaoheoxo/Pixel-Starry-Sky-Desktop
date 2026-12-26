import { useState } from 'react'
import { ArrowRight, Check, Plus } from 'lucide-react'
import { Button } from '@/ui'
import { extensionTemplates } from '@/data/extensionTemplates'
import { storeIconSrc } from '@/features/extstore/storeModel'
import { ServerIcon } from './ServerIcon'
import { useConnectorInstall, useConnectors } from '../extensions/ConnectServices'
import { PackIcon } from '../extensions/PackList'
import { GroupTitle } from '../SettingRow'
import { useI18n } from '@/i18n/I18nProvider'
import type { FormTarget } from '../plugins/ExtensionForm'
import type { Server } from './servers'

export function Recommendations({
  servers,
  onAdd,
  onDetail,
}: {
  servers: Server[]
  onAdd: (target: FormTarget) => void
  onDetail: (row: Server) => void
}) {
  const { t } = useI18n()
  // 只调整商店中已有的官方服务的展示顺序和短文案。安装、授权和凭据仍走商店流程。
  const featured = new Map([
    ['pixelsky.notion', { index: 0, name: 'Notion', description: t('mcp.notionDescription') }],
    ['pixelsky.linear', { index: 1, name: 'Linear', description: t('mcp.linearDescription') }],
    ['pixelsky.feishu', { index: 2, name: t('mcp.feishu'), description: t('mcp.feishuDescription') }],
  ])

  const [all, setAll] = useState(false)
  const connectors = useConnectors()
  const { opening, errors, open, confirmation } = useConnectorInstall()
  const cards = [
    ...[...connectors]
      .sort((a, b) => (featured.get(a.id)?.index ?? 99) - (featured.get(b.id)?.index ?? 99))
      .map(item => {
        const short = featured.get(item.id)
        const server = servers.find(r => r.pack?.source.id === item.id)
        return {
          id: item.id,
          name: short?.name ?? item.name,
          description: short?.description ?? item.description,
          icon: (
            <ServerIcon
              compact
              name={item.id.replace(/^pixelsky\./, '')}
              fallback={<PackIcon src={storeIconSrc(item)} name={item.name} size={32} />}
            />
          ),
          server,
          run: () => (server?.pack?.active ? onDetail(server) : void open(item.id)),
        }
      }),
    ...extensionTemplates.map(({ descriptionKey, ...template }) => {
      const preset = { ...template, description: t(descriptionKey) }
      const server = servers.find(r => r.name.toLowerCase() === preset.name)
      return {
        id: preset.name,
        name: preset.name,
        description: preset.description,
        icon: <ServerIcon compact name={preset.name} />,
        server,
        run: () => (server ? onDetail(server) : onAdd({ kind: 'mcp', mode: 'save', preset })),
      }
    }),
  ]
  return (
    <div className="mt-6">
      <GroupTitle
        action={
          cards.length > 3 ? (
            <Button variant="ghost" className="h-7 px-2 text-meta" onClick={() => setAll(!all)}>
              {t(all ? 'mcp.showLess' : 'mcp.viewAll')}
              <ArrowRight size={14} />
            </Button>
          ) : null
        }
      >
        {t('mcp.recommended')}
      </GroupTitle>
      <div className="grid gap-3 @min-[690px]:grid-cols-3">
        {(all ? cards : cards.slice(0, 3)).map(card => (
          <div key={card.id} className="min-w-0">
            <button
              type="button"
              disabled={!!opening}
              title={card.description}
              onClick={card.run}
              className="flex h-full w-full items-center gap-3 rounded-xl border border-line-card bg-surface p-4 text-left shadow-sm hover:border-line-strong hover:shadow-sm disabled:opacity-60"
            >
              {card.icon}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui font-semibold">{card.name}</span>
                <span className="mt-1 block truncate text-meta text-fg-muted">{card.description}</span>
                {errors[card.id] && (
                  <span role="alert" className="block text-meta break-words text-danger">
                    {errors[card.id]}
                  </span>
                )}
              </span>
              <span className="grid size-7 shrink-0 place-items-center rounded-lg border border-line">
                {card.server ? <Check size={15} className="text-success" /> : <Plus size={15} />}
              </span>
            </button>
          </div>
        ))}
      </div>
      {confirmation}
    </div>
  )
}
