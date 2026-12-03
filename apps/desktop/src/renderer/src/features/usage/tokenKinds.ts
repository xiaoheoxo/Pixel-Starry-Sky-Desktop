// 四类 Token：用量页的构成条、分项图、分布表和「本次对话用量」弹层共用同一份顺序、颜色、名字。
// 顺序是定好的：缓存写的紫色和缓存读的蓝色挨着时色弱分不开（dataviz 校验脚本），中间隔着新增输入
import { tr } from '../../i18n/core'

export type TokenKind = 'cacheRead' | 'input' | 'cacheWrite' | 'output'
export type TokenCounts = Record<TokenKind, number>

export const TOKEN_KINDS: readonly { key: TokenKind; color: string; label: () => string }[] = [
  { key: 'cacheRead', color: 'var(--chart-cache)', label: () => tr('session.turnStatsData.cacheRead') },
  { key: 'input', color: 'var(--chart-input)', label: () => tr('usageColumns.freshInput') },
  { key: 'cacheWrite', color: 'var(--chart-write)', label: () => tr('session.turnStatsData.cacheWrite') },
  { key: 'output', color: 'var(--chart-output)', label: () => tr('session.live.SessionStrips.output') },
]

/** 「缓存读 1.2M · 新增输入 3.4K · …」：悬停提示、复制统计用 */
export function tokenMixText(n: TokenCounts, format: (n: number) => string, separator = ' · '): string {
  return TOKEN_KINDS.map(k => `${k.label()} ${format(n[k.key])}`).join(separator)
}
