// 「从其他工具导入」那排工具卡片：设置 › 项目（数项目）和项目菜单「导入对话」选择框（数对话）共用
import type { ReactNode } from 'react'
import { Check } from 'lucide-react'
import { EngineIcon, cn } from '@/ui'

/** 没有图标的工具用首字母方块 */
const TOOL_LETTER: Record<string, string> = { zcode: 'Z', kimi: 'K', cursor: 'C', dsh: 'D' }

export function ToolMark({ id }: { id: string }) {
  if (id === 'claude' || id === 'codex' || id === 'antigravity' || id === 'omp')
    return <EngineIcon engine={id} size={18} />
  return (
    <span className="grid size-[18px] shrink-0 place-items-center rounded bg-fg-secondary text-[10px] font-bold text-surface">
      {TOOL_LETTER[id] ?? id[0].toUpperCase()}
    </span>
  )
}

/**
 * 一张工具卡片。没给 onPress 是不能点的一格：reading 时实线框写「正在读取…」，否则虚线框、名字变淡（没找到 / 不支持）；
 * 给了 onPress 是能点的开关，on 时主色描边 + 打勾。children 是第二行的说明
 */
export function ToolCard({
  id,
  name,
  reading = false,
  on = false,
  label,
  disabled,
  onPress,
  children,
}: {
  id: string
  name: string
  reading?: boolean
  on?: boolean
  label?: string
  disabled?: boolean
  onPress?: () => void
  children: ReactNode
}) {
  if (!onPress)
    return (
      <div
        data-tool-card={id}
        className={cn(
          'flex min-w-0 flex-col gap-0.5 rounded-lg border px-3 py-2.5',
          reading ? 'border-line' : 'border-dashed border-line-strong bg-subtle',
        )}
      >
        <span className={cn('flex items-center gap-2 text-ui font-medium', !reading && 'text-fg-muted')}>
          <span className={cn(!reading && 'opacity-50')}>
            <ToolMark id={id} />
          </span>
          {name}
        </span>
        <span className="truncate pl-[26px] text-label text-fg-muted">{children}</span>
      </div>
    )
  return (
    <div
      data-tool-card={id}
      className={cn(
        'relative flex min-w-0 flex-col gap-0.5 rounded-lg border px-3 py-2.5 transition-colors',
        on ? 'border-accent-line bg-accent-soft/45' : 'border-line hover:border-line-strong',
      )}
    >
      <button
        type="button"
        aria-pressed={on}
        aria-label={label ?? name}
        disabled={disabled}
        onClick={onPress}
        className="absolute inset-0 rounded-lg"
      />
      <span className="pointer-events-none flex items-center gap-2 text-ui font-medium">
        <ToolMark id={id} />
        <span className="min-w-0 flex-1 truncate">{name}</span>
        <span
          className={cn(
            'grid size-4 shrink-0 place-items-center rounded border-[1.5px]',
            on ? 'border-accent bg-accent text-accent-on' : 'border-line-strong',
          )}
        >
          {on && <Check size={11} strokeWidth={3.2} />}
        </span>
      </span>
      <span className="pointer-events-none truncate pl-[26px] text-label text-fg-muted">{children}</span>
    </div>
  )
}
