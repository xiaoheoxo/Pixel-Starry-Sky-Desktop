// 新手指导各步共用的小件：标题、选择卡片、单选圆点、底部说明（docs/ui/onboarding-guide.md）
import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cn } from '@/ui'

export function StepTitle({ children, sub }: { children: ReactNode; sub: ReactNode }) {
  return (
    <>
      <h1 id="guide-title" className="m-0 text-[26px] font-semibold leading-tight tracking-[-0.3px]">
        {children}
      </h1>
      <p className="mb-5 mt-1.5 text-ui text-fg-muted">{sub}</p>
    </>
  )
}

/** 能点选的卡片：上面可选一块预览，下面是标题和说明；选中时主色描边加淡外圈 */
export function ChoiceCard({
  selected,
  onSelect,
  preview,
  previewHeight = 196,
  dim = false,
  className,
  children,
}: {
  selected: boolean
  onSelect: () => void
  preview?: ReactNode
  previewHeight?: number
  /** 没装的引擎：淡一些，仍能点（点开看怎么装） */
  dim?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        'flex flex-col overflow-hidden rounded-xl border bg-surface text-left transition-[border-color,box-shadow]',
        selected ? 'border-accent-line ring-[3px] ring-accent/15' : 'border-line-card hover:border-line-strong',
        dim && !selected && 'opacity-60',
        className,
      )}
    >
      {preview && (
        <div className="w-full border-b border-line-card bg-subtle p-3.5" style={{ height: previewHeight }}>
          {preview}
        </div>
      )}
      <div className="w-full px-3.5 py-3">{children}</div>
    </button>
  )
}

export function Radio({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        'ml-auto flex size-4 shrink-0 items-center justify-center rounded-full border-[1.5px]',
        on ? 'border-accent bg-accent' : 'border-line-strong',
      )}
    >
      {on && <span className="size-1.5 rounded-full bg-accent-on" />}
    </span>
  )
}

export function Note({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <p className="mt-3.5 flex items-start gap-2 text-meta text-fg-muted">
      <Icon size={14} strokeWidth={1.7} className="mt-[3px] shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  )
}
