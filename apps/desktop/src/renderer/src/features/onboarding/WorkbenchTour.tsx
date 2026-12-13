// 第一次进工作台的分步引导（docs/ui/feature-gaps-batch4.md §2）：气泡用现成的 Popover 锚到目标元素，
// 「跳过」、点外面、Esc 都算看过；设置 › 对话 › 提示、命令面板里能重看
import { useCallback, useEffect, useRef, useState } from 'react'
import { tr } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { COMMAND_PALETTE } from '@/features/layout/shortcuts'
import { Button, Popover } from '@/ui'
import {
  OPEN_TOUR_EVENT,
  TOUR_STEPS,
  findTarget,
  finishTour,
  tourPending,
  tourPlan,
  type TourStep,
  type TourStepId,
} from './tourSteps'

/** 自动出现前多久看一次输入框出来没有 */
const WAIT_MS = 1500

const TEXT: Record<TourStepId, { title: () => string; body: () => string }> = {
  composer: { title: () => tr('onboarding.tour.composer.title'), body: () => tr('onboarding.tour.composer.body') },
  model: { title: () => tr('onboarding.tour.model.title'), body: () => tr('onboarding.tour.model.body') },
  isolated: { title: () => tr('onboarding.tour.isolated.title'), body: () => tr('onboarding.tour.isolated.body') },
  panel: { title: () => tr('onboarding.tour.panel.title'), body: () => tr('onboarding.tour.panel.body') },
  palette: {
    title: () => tr('onboarding.tour.palette.title'),
    body: () => tr('onboarding.tour.palette.body', { p0: COMMAND_PALETTE.label }),
  },
}

export function WorkbenchTour() {
  useI18n()
  const [plan, setPlan] = useState<TourStep[] | null>(null)
  const [index, setIndex] = useState(0)
  const anchor = useRef<HTMLElement | null>(null)

  const start = useCallback((): boolean => {
    const steps = tourPlan(s => findTarget(s) !== null)
    if (!steps.length) return false
    setIndex(0)
    setPlan(steps)
    return true
  }, [])
  const close = useCallback((): void => {
    finishTour()
    setPlan(null)
  }, [])

  // 重看（演示模式也能开，方便截图）
  useEffect(() => {
    const open = (): void => void start()
    window.addEventListener(OPEN_TOUR_EVENT, open)
    return () => window.removeEventListener(OPEN_TOUR_EVENT, open)
  }, [start])

  // 新手指导走完后第一次看到输入框：自动出现一次（有弹窗开着时等它关掉）
  useEffect(() => {
    if (plan || !tourPending()) return
    const timer = window.setInterval(() => {
      if (!tourPending()) return window.clearInterval(timer)
      if (document.querySelector('[aria-modal="true"]')) return
      if (findTarget(TOUR_STEPS[0]) && start()) window.clearInterval(timer)
    }, WAIT_MS)
    return () => window.clearInterval(timer)
  }, [plan, start])

  const step = plan?.[index] ?? null
  const target = step ? findTarget(step) : null
  anchor.current = target
  const last = !!plan && index >= plan.length - 1
  const next = useCallback((): void => {
    if (!plan || index >= plan.length - 1) close()
    else setIndex(index + 1)
  }, [plan, index, close])

  // 走到这一步时它指的东西没了（收起了右栏、发了消息）：跳到下一步
  useEffect(() => {
    if (step && !target) next()
  }, [step, target, next])

  if (!plan || !step || !target) return null
  const text = TEXT[step.id]
  return (
    <Popover
      key={step.id}
      open
      onClose={close}
      anchor={anchor}
      side={step.side}
      offset={8}
      role="dialog"
      aria-label={tr('onboarding.tour.label')}
      className="w-72 p-3"
    >
      <div data-workbench-tour={step.id} className="flex flex-col gap-1.5">
        <div className="text-meta text-fg-muted tabular-nums">
          {tr('onboarding.tour.progress', { p0: index + 1, p1: plan.length })} · {text.title()}
        </div>
        <p className="text-ui leading-relaxed text-fg">{text.body()}</p>
        <div className="mt-1.5 flex items-center justify-end gap-2">
          {!last && (
            <Button variant="ghost" className="h-7 px-2.5 text-meta" onClick={close}>
              {tr('onboarding.tour.skip')}
            </Button>
          )}
          <Button variant="primary" className="h-7 px-3 text-meta" onClick={next} autoFocus>
            {last ? tr('onboarding.tour.done') : tr('onboarding.tour.next')}
          </Button>
        </div>
      </div>
    </Popover>
  )
}
