import { afterEach, describe, expect, it, vi } from 'vitest'
import { TOUR_STEPS, armTour, findTarget, finishTour, tourPending, tourPlan } from './tourSteps'

function storage(initial: Record<string, string> = {}) {
  const data = { ...initial }
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data[k] ?? null,
    setItem: (k: string, v: string) => void (data[k] = v),
  })
  return data
}

/** 假元素：rects = 0 表示看不见；closest 按给的表找 */
function el(rects: number, closest: Record<string, unknown> = {}) {
  return { getClientRects: () => ({ length: rects }), closest: (s: string) => closest[s] ?? null }
}

afterEach(() => vi.unstubAllGlobals())

describe('工作台分步引导（docs/ui/feature-gaps-batch4.md §2）', () => {
  it('新手指导走完才排上；看过的不再排；读不到存储时当看过', () => {
    storage()
    expect(tourPending()).toBe(false)
    armTour()
    expect(tourPending()).toBe(true)
    finishTour()
    armTour()
    expect(tourPending()).toBe(false)
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {},
    })
    expect(tourPending()).toBe(false)
  })

  it('按顺序找第一个看得见的；模型那步取按钮；右栏关着时指展开按钮', () => {
    const button = el(1)
    const toggle = el(1)
    const root = {
      querySelectorAll: (s: string) =>
        (
          ({
            '.composer-shell': [el(0), el(1)],
            '[data-model-name]': [el(1, { button })],
            '[data-right-workspace]': [],
            '[data-tour="panel"]': [toggle],
          }) as Record<string, unknown[]>
        )[s] ?? [],
    } as unknown as ParentNode
    const step = (id: string) => TOUR_STEPS.find(s => s.id === id)!
    expect(findTarget(step('composer'), root)).not.toBeNull()
    expect(findTarget(step('model'), root)).toBe(button)
    expect(findTarget(step('isolated'), root)).toBeNull()
    expect(findTarget(step('panel'), root)).toBe(toggle)
    // 对话模式没有命令中心按钮：指回输入框
    expect(findTarget(step('palette'), root)).not.toBeNull()
    expect(tourPlan(s => findTarget(s, root) !== null).map(s => s.id)).toEqual([
      'composer',
      'model',
      'panel',
      'palette',
    ])
  })
})
