import type { ReactNode } from 'react'
import { cn } from '@/ui'
import { ConnectorAvatar } from '@/features/panel/connectors/ConnectorsPanel'
import playwright from '../../../../../../../../extensions/official/material-icons/icons/playwright.svg'
import figma from '../../../../../../../../extensions/official/material-icons/icons/figma.svg'

// 本地标志随应用打包，自定义名称仍然沿用会话面板的首字母头像。
const marks = new Map<string, ReactNode>(
  Object.entries({
    github: (
      <svg viewBox="0 0 24 24">
        <path
          fill="currentColor"
          d="M12 .5C5.37.5 0 5.87 0 12.5c0 5.3 3.44 9.8 8.21 11.38.6.11.82-.26.82-.58 0-.29-.01-1.23-.02-2.23-3.34.72-4.04-1.42-4.04-1.42-.55-1.38-1.33-1.75-1.33-1.75-1.09-.74.08-.73.08-.73 1.21.09 1.84 1.24 1.84 1.24 1.07 1.83 2.8 1.3 3.49.99.11-.78.42-1.3.76-1.6-2.66-.3-5.46-1.33-5.46-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.24 2.88.12 3.18.77.84 1.23 1.91 1.23 3.22 0 4.61-2.8 5.62-5.47 5.92.43.37.81 1.1.81 2.22v3.29c0 .32.22.7.83.58A12 12 0 0 0 24 12.5C24 5.87 18.63.5 12 .5Z"
        />
      </svg>
    ),
    context7: (
      <svg viewBox="0 0 32 32">
        <path fill="#15966b" d="M4 5h24v5L14 28H6l14-17H4z" />
        <rect x="4" y="14" width="9" height="5" rx="1.5" fill="#48c89a" />
        <rect x="4" y="22" width="5" height="6" rx="1.5" fill="#75dcb3" />
      </svg>
    ),
    blockbench: (
      <svg viewBox="0 0 32 32">
        <path fill="#2c78bc" d="M16 1 30 9v15l-14 8-14-8V9Z" />
        <path fill="#63b8ec" d="m2 9 14-8 14 8-14 8Z" />
        <path fill="#17558e" d="M16 17v15l14-8V9Z" />
        <path
          fill="#fff"
          fillRule="evenodd"
          d="m7 9 9-5 9 5-9 5zm5 0 4 2.2L20 9l-4-2.2zM5 12l9.5 5.4v10.5L5 22.5zm2.5 4.2v1.3l4.5 2.6v-1.3zm0 3.3V21l4.5 2.6v-1.5zM17.5 17.4 27 12v10.5l-9.5 5.4zm2.4 1.4v1.3l4.6-2.6v-1.3zm0 3.3v1.5l4.6-2.6v-1.5z"
        />
      </svg>
    ),
    notion: (
      <svg viewBox="0 0 32 32">
        <g stroke="currentColor" strokeWidth="2" strokeLinejoin="round" fill="var(--bg-surface)">
          <path d="m3 5 19-2 7 5v20L9 30l-6-6Z" />
          <path d="m3 5 6 5 20-2M9 10v20" />
        </g>
        <path
          fill="currentColor"
          d="m12 14 5-.6 6 8.1v-7l-1.6-.2v-1.1l5-.6v1.1l-1.3.5v11l-2.8.6-6.7-8.9v8l2 .3v1l-5.5.6v-1l1.5-.7v-10L12 15z"
        />
      </svg>
    ),
    linear: (
      <svg viewBox="0 0 32 32">
        <g fill="#6268d9">
          <path d="M2 11A15 15 0 1 1 21 30Z" />
          <path d="m1.4 13 17.7 17.7a15 15 0 0 1-5.5.1L1.2 18.4a15 15 0 0 1 .2-5.4ZM2 22l8 8a14 14 0 0 1-8-8Z" />
        </g>
      </svg>
    ),
    feishu: (
      <svg viewBox="0 0 32 32">
        <path fill="#00cebd" d="M3 3q7 1 13 7l4 4q-6 3-10 1L3 6z" />
        <path fill="#3478f6" d="m3 9 6 6q5 4 12-2l7-7-1 9q-3 10-12 14L5 18Z" />
        <path fill="#18baf4" d="m7 20 4 4q6 1 13-6l6-7-1 5q-3 10-16 14Z" />
        <path fill="#1451c8" d="m7 20 4 4q6 1 12-5-6 9-10 11Z" />
      </svg>
    ),
    playwright: <img alt="" src={playwright} />,
    figma: <img alt="" src={figma} />,
  }),
)
export function ServerIcon({
  name,
  compact = false,
  fallback,
}: {
  name: string
  compact?: boolean
  fallback?: ReactNode
}) {
  const key = name.toLowerCase()
  const mark = marks.get(key)
  if (!mark) return fallback ?? <ConnectorAvatar name={name} size={compact ? 'md' : 'lg'} />
  return (
    <span
      aria-hidden
      className={cn(
        'grid shrink-0 place-items-center text-fg [&>img]:size-8 [&>svg]:size-7',
        compact ? 'size-8' : 'size-10 rounded-[10px] border border-line-layout bg-surface shadow-sm',
      )}
    >
      {mark}
    </span>
  )
}
