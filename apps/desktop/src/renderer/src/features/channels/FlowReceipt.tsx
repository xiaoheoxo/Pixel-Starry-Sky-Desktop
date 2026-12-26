// 流程里一步的交付回执（时间线上）：外露只留一句话（哪一步、做成了什么）和要你拍板的按钮行；
// 要点（最多 3 条）、没验证（最多 2 条）、文件、原话、进入对话、耗时与 token 全部折进「详情」
import { useState } from 'react'
import { Check, X } from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../i18n/core'
import { cn, Spinner } from '@/ui'
import { formatTokens } from '@/features/usage/format'
import type { ChannelMember, ChannelTask, ChannelTextMessage } from '@/data/types'
import { normalizeDecisions } from '../../../../shared/channels/decisions'
import { AuthorLine, MemberAvatar, MessageBody } from './ChannelMessage'
import { useFlowRun } from './ChannelFlowCard'
import { taskElapsed } from './taskActivity'
import { durText, usageBreakdownTitle, usageTotalTokens } from './format'
import { inlineParts, receiptText } from './receiptText'

const POINTS_MAX = 3
const OPEN_MAX = 2

/** 一行字：反引号里的、像类名方法名的显示成行内代码 */
function Inline({ text }: { text: string }) {
  return (
    <>
      {inlineParts(text).map((p, i) =>
        p.code ? (
          <code key={i} className="rounded bg-selected px-1 py-px font-mono text-[0.88em] break-all text-fg-secondary">
            {p.text}
          </code>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  )
}

export function FlowReceipt({
  message,
  task,
  flow,
  membersById,
  readOnly = false,
  highlight,
  onOpenSession,
}: {
  /** 成员发回的结果消息 */
  message: ChannelTextMessage
  /** 这一步的任务卡 */
  task: ChannelTask
  /** 流程卡消息 */
  flow: ChannelTextMessage
  membersById: ReadonlyMap<string, ChannelMember>
  /** 归档或只读频道不能点决策按钮 */
  readOnly?: boolean
  highlight: boolean
  onOpenSession?: (sessionId: string) => void
}) {
  useI18n()
  const [detailOpen, setDetailOpen] = useState(false)
  const [raw, setRaw] = useState(false)
  const [filesOpen, setFilesOpen] = useState(false)
  const { run, busy } = useFlowRun(message.channelId)
  const member = membersById.get(message.authorId)
  const steps = flow.flow?.steps ?? []
  const index = steps.findIndex(s => s.id === task.flow?.stepId)
  const step = index >= 0 ? steps[index] : undefined
  const target = step?.target ? steps.findIndex(s => s.id === step.target) : -1
  const result = step?.result
  const review = step?.kind === 'review'
  const verdict = review ? result?.verdict : undefined

  // 步号标签：✓ 第 N 步 / ✓ 审核第 N 步 / ✕ 审核第 N 步；还没交付时写「回复第 N 步」
  const stepBadge = !result
    ? tr('channels.receipt.reply', { n: index + 1 })
    : review
      ? `${verdict === 'reject' ? '✕' : '✓'} ${target >= 0 ? tr('channels.receipt.reviewStep', { n: target + 1 }) : tr('channels.receipt.pass')}`
      : `✓ ${tr('channels.receipt.step', { n: index + 1 })}`

  // 要点与导语：打回时 issues 就是详情列表；写了 headline 时如果 points 为空且 summary 和 headline 不同，把 summary 放进详情
  const { lead, points } =
    verdict === 'reject' && result?.issues?.length
      ? { lead: result.summary.trim(), points: result.issues }
      : receiptText(result?.summary ?? '', result?.points)
  const headlineText = result?.headline?.trim() || lead || (verdict === 'pass' ? tr('channels.canvas.rv.pass') : '')
  const detailPoints = (
    result?.headline?.trim() && !points.length && result.summary.trim() && result.summary.trim() !== headlineText
      ? [result.summary.trim()]
      : points
  ).slice(0, POINTS_MAX)

  const files = result?.files ?? []
  // 调研、写说明的步骤交的 files 是阅读清单，不是改了的文件
  const readOnlyStep = step?.role === 'research' || step?.role === 'brief'
  const elapsed = taskElapsed(task, Date.now())
  const elapsedText = elapsed !== null ? durText(elapsed) : ''
  const stepUsage = step?.usage
  const totalTok = stepUsage && stepUsage.records > 0 ? usageTotalTokens(stepUsage) : 0
  const tokenText =
    totalTok > 0 ? `${stepUsage?.unrecorded ? '≥ ' : ''}${formatTokens(totalTok)} ${tr('channels.canvas.tokUnit')}` : ''
  const metaTail = [elapsedText, tokenText].filter(Boolean).join(' · ')

  const checks = task.checks?.items.filter(i => i.kind === 'command') ?? []
  const decisions = normalizeDecisions(result)
  const open_ = (result?.open?.filter(Boolean) ?? []).slice(0, OPEN_MAX)
  const hasRaw = !!message.text.trim()
  const canOpenChat = !!(onOpenSession && task.sessionId)
  const hasDetails =
    detailPoints.length > 0 ||
    open_.length > 0 ||
    files.length > 0 ||
    task.checks?.status === 'running' ||
    checks.length > 0 ||
    hasRaw ||
    canOpenChat ||
    !!metaTail

  const decide = (i: number, choice: string) => {
    if (!step || readOnly || busy) return
    void run({ type: 'decide', messageId: flow.id, stepId: step.id, index: i, choice })
  }

  return (
    <div
      className="conversation-message channel-row flex gap-3"
      data-channel-message={message.id}
      data-flow-receipt={task.flow?.stepId}
    >
      <div className="w-8 shrink-0 pt-0.5">
        <MemberAvatar member={member} size={32} className="rounded-[10px]" />
      </div>
      <div className="flex min-w-0 flex-1 flex-col items-start">
        <AuthorLine member={member} at={message.at} />
        <div
          className={cn(
            'w-fit max-w-[min(100%,760px)] min-w-0 rounded-xl rounded-tl-md bg-subtle px-3 py-2 text-left text-prose leading-relaxed text-fg',
            highlight && 'search-hit',
          )}
        >
          {result ? (
            <>
              <div className="break-words">
                <span
                  className={cn(
                    'mr-1.5 text-meta font-medium whitespace-nowrap',
                    verdict === 'reject' ? 'text-danger' : 'text-success',
                  )}
                >
                  {stepBadge}
                </span>
                {headlineText && <Inline text={headlineText} />}
                {hasDetails && (
                  <button
                    type="button"
                    aria-expanded={detailOpen}
                    onClick={() => setDetailOpen(v => !v)}
                    className="ml-1.5 inline-flex cursor-pointer items-center text-meta whitespace-nowrap text-fg-faint select-none hover:text-fg"
                  >
                    {detailOpen ? `${tr('channels.receipt.collapse')} ▾` : `${tr('channels.receipt.details')} ▸`}
                  </button>
                )}
              </div>

              {decisions.length > 0 && (
                <div className="mt-1.5 flex flex-col gap-1">
                  {decisions.map((d, i) => (
                    <div
                      key={i}
                      data-flow-decide={i}
                      className="flex flex-wrap items-center gap-x-1 gap-y-1 text-list leading-relaxed"
                    >
                      <b className="font-semibold text-accent-fg">{tr('channels.receipt.askPrefix')}</b>
                      <span className="text-fg">
                        <Inline text={d.q} />
                      </span>
                      {d.options.length > 0 && (
                        <span className="inline-flex flex-wrap items-center gap-1">
                          {d.options.map((opt, j) => {
                            const chosen = d.answer === opt
                            const locked = !!d.answer || readOnly || busy
                            const primary = d.answer ? chosen : d.suggested === j
                            return (
                              <button
                                key={j}
                                type="button"
                                disabled={locked}
                                aria-pressed={chosen}
                                onClick={() => decide(i, opt)}
                                className={cn(
                                  'rounded-[7px] border px-2.5 py-px text-meta leading-snug transition-colors',
                                  primary
                                    ? 'border-accent bg-accent text-accent-on'
                                    : 'border-line bg-surface text-fg enabled:hover:bg-hover',
                                  d.answer && !chosen && 'opacity-45',
                                  !locked && 'cursor-pointer',
                                )}
                              >
                                {chosen ? `✓ ${opt}` : opt}
                              </button>
                            )
                          })}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {detailOpen && hasDetails && (
                <div
                  data-flow-receipt-detail
                  className="mt-2 border-t border-line-subtle pt-2 text-list leading-relaxed text-fg-secondary"
                >
                  {detailPoints.length > 0 &&
                    (review ? (
                      <ul className="mb-1.5 list-disc pl-5">
                        {detailPoints.map((p, i) => (
                          <li key={i} className="break-words">
                            <Inline text={p} />
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <ol className="mb-1.5 list-decimal pl-5">
                        {detailPoints.map((p, i) => (
                          <li key={i} className="break-words">
                            <Inline text={p} />
                          </li>
                        ))}
                      </ol>
                    ))}

                  {(task.checks?.status === 'running' || checks.length > 0) && (
                    <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                      {task.checks?.status === 'running' && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-surface px-1.5 text-label text-fg-muted">
                          <Spinner size={10} />
                          {tr('channels.receipt.checkRunning')}
                        </span>
                      )}
                      {checks.map((c, i) =>
                        c.kind === 'command' ? (
                          <span
                            key={i}
                            title={c.command}
                            className={cn(
                              'inline-flex items-center gap-1 rounded-md px-1.5 text-label',
                              c.status === 'pass' ? 'bg-success/10 text-success' : 'bg-danger/10 text-danger',
                            )}
                          >
                            {c.status === 'pass' ? (
                              <Check size={11} strokeWidth={2.25} />
                            ) : (
                              <X size={11} strokeWidth={2.25} />
                            )}
                            {c.label}
                          </span>
                        ) : null,
                      )}
                    </div>
                  )}

                  {open_.length > 0 && (
                    <div className="mb-1.5">
                      <div className="text-meta text-fg-faint">{tr('channels.receipt.unverified')}</div>
                      <ul className="list-disc pl-5 text-warn-fg">
                        {open_.map((o, i) => (
                          <li key={i} className="break-words">
                            <Inline text={o} />
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-meta text-fg-faint">
                    {files.length > 0 && (
                      <button
                        type="button"
                        aria-expanded={filesOpen}
                        onClick={() => setFilesOpen(v => !v)}
                        className="cursor-pointer hover:text-fg"
                      >
                        {tr(readOnlyStep ? 'channels.receipt.refs' : 'channels.receipt.files', { n: files.length })}{' '}
                        {filesOpen ? '▾' : '▸'}
                      </button>
                    )}
                    {hasRaw && (
                      <button
                        type="button"
                        aria-expanded={raw}
                        aria-label={tr('channels.receipt.full.label', { name: member?.name ?? '?' })}
                        onClick={() => setRaw(v => !v)}
                        className="cursor-pointer hover:text-fg"
                      >
                        {tr('channels.receipt.full')}
                      </button>
                    )}
                    {canOpenChat && (
                      <button
                        type="button"
                        aria-label={tr('channels.receipt.open.label', { name: member?.name ?? '?' })}
                        onClick={() => onOpenSession!(task.sessionId!)}
                        className="cursor-pointer hover:text-fg"
                      >
                        {tr('channels.receipt.open')}
                      </button>
                    )}
                    {metaTail && (
                      <span
                        className="tabular-nums"
                        title={stepUsage && stepUsage.records > 0 ? usageBreakdownTitle(stepUsage) : undefined}
                      >
                        {metaTail}
                      </span>
                    )}
                  </div>

                  {filesOpen && files.length > 0 && (
                    <ul className="mt-1.5 max-h-48 overflow-auto border-t border-line-subtle pt-1.5">
                      {files.map(f => (
                        <li key={f} title={f} className="truncate py-0.5 font-mono text-label text-fg-secondary">
                          {f}
                        </li>
                      ))}
                    </ul>
                  )}

                  {raw && hasRaw && (
                    <div className="mt-1.5 border-t border-line-subtle pt-2 text-list">
                      <MessageBody message={message} task={task} membersById={membersById} fade="from-subtle" />
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            // 没交付摘要（成员中途的回复）：标出回复第几步，原话直接显示
            <div>
              <span className="mr-1.5 text-meta font-medium whitespace-nowrap text-fg-muted">{stepBadge}</span>
              <div className="mt-1 text-prose">
                <MessageBody message={message} task={task} membersById={membersById} fade="from-subtle" />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
