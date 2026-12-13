import { useMemo } from 'react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { DiffStat, IconButton, cn, useToast } from '@/ui'
import { FilePlus2 } from 'lucide-react'
import { FileTree } from '@/features/files/FileTree'
import { useOutsideFiles } from '@/features/files/outsideRecent'
import { isDemo } from '@/data'
import { demo } from '@/data/demo'
import { useCodingSessionId, useCodingWorkspace } from '../../workspace'
import { useTurnChanges } from '../../ai/useTurnChanges'
import { openCodeDiff } from '../../editor'
import { PanelHeader } from '../../shell/PanelHeader'
import { Section } from '../../shell/Section'
import { demoStatuses, kindTone, sortTurnFiles } from './filesModel'
import { OutsideSection } from './OutsideSection'
import { outsideBlocked, pickOutsideFiles } from './openOutside'

/** 左栏「文件」：AI 这一轮改的 + 项目文件树 */
export function FilesView({ visible }: { visible: boolean }) {
  useI18n()
  const ws = useCodingWorkspace()
  const sessionId = useCodingSessionId()
  const turn = useTurnChanges(sessionId)
  const files = useMemo(() => (turn ? sortTurnFiles(turn.files) : []), [turn])
  const statuses = useMemo(() => (isDemo ? demoStatuses(demo().git.status) : undefined), [])
  const ref = ws.ref
  const toast = useToast()
  const outside = useOutsideFiles(ref ? ws.path : null)
  // 远端项目、演示版：按钮照样能点（置灰的按钮没有悬停提示），点了说明原因（docs/ui/scratch-files.md §0.4）
  const blocked = ref && !isDemo ? outsideBlocked(ref) : null
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelHeader
        title={ws.name || tr('coding.files.title')}
        actions={
          ref ? (
            <IconButton
              icon={FilePlus2}
              label={blocked ?? tr('coding.files.open')}
              className={cn(blocked && 'opacity-40')}
              onClick={() => void pickOutsideFiles(ref).then(error => error && toast(error))}
            />
          ) : undefined
        }
      />
      {/* 两节各自滚动（AI 改动多时原来会压扁、溢出盖住下面的文件树）：AI 改动最多占四成高度，文件树占剩下的 */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {ref && turn && files.length > 0 ? (
          <Section
            id="ai-turn"
            className="max-h-[40%] shrink-0"
            title={tr('coding.files.aiTurn')}
            extra={
              turn.running ? (
                <span className="flex items-center gap-1 text-label font-normal text-fg-muted normal-case">
                  <span aria-hidden className="size-1.5 rounded-full bg-active" />
                  {tr('coding.files.aiTurnRunning')}
                </span>
              ) : undefined
            }
          >
            <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
              {files.map(f => (
                <li key={f.path}>
                  <button
                    type="button"
                    title={f.path}
                    aria-label={tr('coding.files.aiTurnOpen', { name: f.name })}
                    onClick={() => void openCodeDiff(ref, f.path)}
                    className="press no-drag flex min-h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-meta hover:bg-hover"
                  >
                    <span className={cn('min-w-0 flex-1 truncate', kindTone(f.kind))}>{f.name}</span>
                    <DiffStat added={f.added} removed={f.removed} className="text-label" />
                  </button>
                </li>
              ))}
            </ul>
          </Section>
        ) : null}
        {ref && outside.length > 0 ? <OutsideSection target={ref} root={ws.path} paths={outside} /> : null}
        <Section id="tree" title={ws.name || tr('coding.files.title')} className="min-h-0 flex-1">
          {ref ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <FileTree
                requested={ref}
                scoped
                heading={false}
                visible={visible}
                sessionId={sessionId}
                statusColors="vscode"
                statuses={statuses}
              />
            </div>
          ) : (
            <p className="px-4 py-6 text-meta text-fg-muted">{tr('coding.files.noProject')}</p>
          )}
        </Section>
      </div>
    </div>
  )
}
