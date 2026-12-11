import { cn } from '@/ui'

/**
 * 侧栏「在跑 N」前面的呼吸光晕（docs/ui/running-pill-mockup.html 选 B）：实心小点不动，外圈往外扩散淡掉。
 * 用在项目行、频道收起行、底部运行中；动画只动 transform / opacity（globals.css .running-halo），关动画时只剩实心点。
 */
export function RunningHalo({ className }: { className?: string }) {
  return <span aria-hidden className={cn('running-halo', className)} />
}
