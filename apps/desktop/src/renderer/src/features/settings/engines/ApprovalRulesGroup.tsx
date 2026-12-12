// 设置 › 本机引擎 › 某个引擎：像素星空替它记的「始终允许」规则（docs/ui/always-allow-scopes.md）。只能看和删，规则在审批卡片上加
import { useEffect, useState } from 'react'
import { Trash2 } from 'lucide-react'
import type { ApprovalRule, EngineId } from '@pixelsky/protocol'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../../i18n/core'
import { IconButton } from '@/ui'
import { bridge, isLive, useEngineState } from '@/features/engine'
import { demo, isDemo } from '@/data/demo'
import { GroupTitle } from '../SettingRow'

/** 用这套规则的引擎（和宿主 host/approval-rules.ts 的名单一致） */
export const APPROVAL_RULE_ENGINES: readonly EngineId[] = ['codex', 'antigravity', 'pixel', 'omp']

export function ApprovalRulesGroup({ engine, onError }: { engine: EngineId; onError: (message: string) => void }) {
  useI18n()
  const [rules, setRules] = useState<ApprovalRule[]>(isDemo ? demo().engines.approvalRules : [])
  const projects = useEngineState(s => s.projects)
  useEffect(() => {
    if (!isLive || !bridge) return
    // 拉列表期间来了推送：推送的更新，不用拉回来的旧列表盖掉
    let alive = true
    let pushed = false
    void bridge
      .approvalRules()
      .then(list => alive && !pushed && setRules(list))
      .catch(() => {})
    const off = bridge.onEvent(e => {
      if (e.kind !== 'approval_rules') return
      pushed = true
      setRules(e.rules)
    })
    return () => {
      alive = false
      off()
    }
  }, [])
  const mine = rules.filter(r => r.engine === engine)
  const remove = (id: string): void => {
    if (!isLive || !bridge) return setRules(list => list.filter(r => r.id !== id))
    void bridge
      .removeApprovalRule(id)
      .then(setRules)
      .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)))
  }
  return (
    <div className="mt-8" data-approval-rules>
      <GroupTitle>{tr('approvals.rules.title')}</GroupTitle>
      <p className="-mt-1 mb-3 text-meta text-fg-faint">{tr('approvals.rules.note')}</p>
      <div className="rounded-xl bg-surface px-5 shadow-sm">
        {mine.length === 0 ? (
          <p className="py-4 text-ui text-fg-faint">{tr('approvals.rules.empty')}</p>
        ) : (
          mine.map(rule => (
            <div key={rule.id} className="flex items-center gap-3 border-b border-line-subtle py-2.5 last:border-b-0">
              <span className="shrink-0 rounded-sm bg-subtle px-1.5 text-label text-fg-muted">
                {tr(rule.kind === 'command' ? 'approvals.rules.kindCommand' : 'approvals.rules.kindTool')}
              </span>
              <code title={rule.value} className="min-w-0 flex-1 truncate font-mono text-meta text-fg">
                {rule.value}
              </code>
              <span className="max-w-40 shrink-0 truncate text-meta text-fg-muted">
                {rule.scope === 'user'
                  ? tr('approvals.rules.allProjects')
                  : (projects.find(p => p.id === rule.projectId)?.name ?? tr('approvals.rules.projectGone'))}
              </span>
              <IconButton icon={Trash2} label={tr('approvals.rules.remove')} onClick={() => remove(rule.id)} />
            </div>
          ))
        )}
      </div>
    </div>
  )
}
