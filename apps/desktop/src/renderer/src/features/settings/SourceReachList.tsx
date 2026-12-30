// 设置卡下面的「每个来源用不用得上」（docs/ui/codex-subagent-model.md §10）：自有账号、像素星空平台、各自定义接口一行
import { tr } from '@/i18n/core'
import { cn } from '@/ui'
import type { SourceReach } from './codexSources'

const sourceName = (r: SourceReach): string =>
  r.kind === 'self'
    ? tr('subagentRoute.reach.self')
    : r.kind === 'platform'
      ? tr('subagentRoute.reach.platform')
      : tr('subagentRoute.reach.custom', { name: r.name })

export function SourceReachList({
  title,
  rows,
  agnes = false,
}: {
  title: string
  rows: SourceReach[]
  /** Agnes 卡：写「有候选 / 不给建议」；子智能体卡写「生效 / 跟着主会话」 */
  agnes?: boolean
}) {
  if (!rows.length) return null
  const text = (r: SourceReach): string =>
    r.state === 'all'
      ? tr(agnes ? 'subagentRoute.reach.agnesOk' : 'subagentRoute.reach.ok')
      : r.state === 'some'
        ? tr(agnes ? 'subagentRoute.reach.agnesSome' : 'subagentRoute.reach.some', {
            groups: (r.groups ?? []).join(tr('subagentRoute.reach.sep')),
          })
        : tr(agnes ? 'subagentRoute.reach.agnesNone' : 'subagentRoute.reach.none')
  return (
    <div data-source-reach className="mx-4 mb-3 border-t border-line-subtle/60 pt-2 [overflow-wrap:anywhere]">
      <div className="mb-1 text-label text-fg-muted">{title}</div>
      <ul className="grid gap-1">
        {rows.map(r => (
          <li key={`${r.kind}:${r.name}`} data-reach={r.state} className="flex items-start gap-2 text-label">
            <span
              aria-hidden
              className={cn(
                'mt-px inline-flex size-4 flex-none items-center justify-center rounded-full text-[10px] font-semibold',
                r.state === 'none' ? 'bg-warn/15 text-warn' : 'bg-success/15 text-success',
              )}
            >
              {r.state === 'none' ? '!' : '✓'}
            </span>
            <div className="flex min-w-0 flex-1 flex-wrap gap-x-2 gap-y-0.5">
              <span className="min-w-0 font-medium text-fg">{sourceName(r)}</span>
              <span className="min-w-0 flex-1 basis-40 text-fg-muted">{text(r)}</span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}
