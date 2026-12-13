// 第一次进工作台的分步引导（docs/ui/feature-gaps-batch4.md §2，样稿 feature-gaps/system.html「tour」）：
// 新手指导走完后第一次看到输入框时出现一次；每一步一个气泡指向界面上的东西，找不到的那步跳过

const KEY = 'pixelsky.workbench-tour.v1'
/** 设置、命令面板里「重看工作台引导」 */
export const OPEN_TOUR_EVENT = 'pixelsky:open-workbench-tour'

export type TourStepId = 'composer' | 'model' | 'isolated' | 'panel' | 'palette'

export interface TourStep {
  id: TourStepId
  /** 按顺序找，第一个找到、看得见的就是这一步指的东西 */
  selectors: readonly string[]
  /** 找到后再往上取最近的这个（比如模型名所在的按钮） */
  closest?: string
  /** 气泡放在哪一边 */
  side: 'top' | 'bottom' | 'left'
}

export const TOUR_STEPS: readonly TourStep[] = [
  { id: 'composer', selectors: ['.composer-shell'], side: 'top' },
  { id: 'model', selectors: ['[data-model-name]'], closest: 'button', side: 'top' },
  // 只在还没发消息的新任务页有
  { id: 'isolated', selectors: ['[data-composer-isolated]'], side: 'top' },
  // 右栏开着指右栏，关着指标题栏上展开它的按钮
  { id: 'panel', selectors: ['[data-right-workspace]', '[data-tour="panel"]'], side: 'left' },
  // 代码模式顶栏有命令中心按钮；对话模式没有按钮，指回输入框，说快捷键
  { id: 'palette', selectors: ['[data-command-center-button]', '.composer-shell'], side: 'top' },
]

const read = (): string | null => {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return 'done'
  }
}
const write = (value: string): void => {
  try {
    localStorage.setItem(KEY, value)
  } catch {
    // 存不了就下次再说
  }
}

/** 新手指导走完时调用：只有走过新手指导的新用户才会自动看到；看过的不再排 */
export function armTour(): void {
  if (read() !== 'done') write('pending')
}

/** 排着、还没看过（读不到存储时按看过算，不打扰） */
export function tourPending(): boolean {
  return read() === 'pending'
}

/** 走完或跳过 */
export function finishTour(): void {
  write('done')
}

export function openWorkbenchTour(): void {
  window.dispatchEvent(new Event(OPEN_TOUR_EVENT))
}

/** 看得见：收起、display: none 的没有矩形 */
const visible = (el: Element): el is HTMLElement => el.getClientRects().length > 0

/** 这一步现在指向哪个元素；找不到为 null */
export function findTarget(step: TourStep, root: ParentNode = document): HTMLElement | null {
  for (const selector of step.selectors) {
    for (const el of root.querySelectorAll(selector)) {
      if (!visible(el)) continue
      const target = step.closest ? el.closest(step.closest) : el
      if (target && visible(target)) return target
    }
  }
  return null
}

/** 要走的几步：现在找得到的（开始时算一次，「n / 共几步」按它） */
export function tourPlan(present: (step: TourStep) => boolean, steps: readonly TourStep[] = TOUR_STEPS): TourStep[] {
  return steps.filter(present)
}
