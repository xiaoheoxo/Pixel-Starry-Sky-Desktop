import { cn } from '@/ui'
import { formatTokens } from './format'
import { TOKEN_KINDS, type TokenCounts } from './tokenKinds'

/**
 * 四类 Token 的分段条：宽度按真实比例，段之间留 2px；很小的一段也留最小宽度，免得看不见。
 * 数值不写在条上（写不下），调用的地方在旁边列出来。
 */
export function TokenMix({ counts, className }: { counts: TokenCounts; className?: string }) {
  const shown = TOKEN_KINDS.filter(k => counts[k.key] > 0)
  if (!shown.length) return null
  return (
    <div aria-hidden className={cn('flex gap-0.5 overflow-hidden rounded-full', className)}>
      {shown.map(k => (
        <i
          key={k.key}
          title={`${k.label()} ${formatTokens(counts[k.key])}`}
          style={{ flexGrow: counts[k.key], background: k.color }}
          className="min-w-1 basis-0"
        />
      ))}
    </div>
  )
}
