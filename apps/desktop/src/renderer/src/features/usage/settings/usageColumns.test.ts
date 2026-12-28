import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { isUsageRecordView, type RemoteCall, type UsageRecord } from '@pixelsky/protocol'
import { COLUMNS } from './CallsTable'
import { groupCells, type UsageColumn } from './UsageTable'

const shown = (c: { from?: number; to?: number }, w: number): boolean =>
  (c.from === undefined || w >= c.from) && (c.to === undefined || w < c.to)

describe('组名那一行', () => {
  it('不同宽度下分布表的分组跨度与可见列数一致', () => {
    const columns: Array<UsageColumn<never>> = [
      { key: 'model', label: '模型', render: () => null },
      { key: 'output', group: 'Token', label: '输出', render: () => null },
      { key: 'input', group: 'Token', label: '输入', hideBelow: 50, render: () => null },
      { key: 'speed', group: '性能', label: '速度', hideBelow: 56, render: () => null },
    ]
    const cells = groupCells(columns)
    for (let w = 20; w <= 100; w += 0.5) {
      const visible = columns.filter(c => !c.hideBelow || w >= c.hideBelow).length
      const span = cells.filter(c => shown(c, w)).reduce((sum, c) => sum + c.colSpan, 0)
      expect(span, `${w}em`).toBe(visible)
    }
  })

  it('一组的列全部隐藏时不留空格子；相邻不同组分开', () => {
    const col = (key: string, group?: string, hideBelow?: UsageColumn<never>['hideBelow']): UsageColumn<never> => ({
      key,
      label: key,
      group,
      hideBelow,
      render: () => null,
    })
    const cells = groupCells([col('a'), col('b', 'X', 50), col('c', 'X', 64), col('d', '')])
    expect(cells.map(c => [c.label, c.colSpan, c.from, c.to])).toEqual([
      ['', 1, undefined, undefined],
      ['X', 1, 50, 64],
      ['X', 2, 64, undefined],
      ['', 1, undefined, undefined],
    ])
    expect(cells.map(c => c.gap)).toEqual([false, true, true, true])
  })
})

describe('调用明细', () => {
  it('优先显示 HTTP 原码，缺码时显示结果，WebSocket 握手和用户中断均不推算响应码', () => {
    const col = COLUMNS.find(c => c.key === 'status')!
    const render = (outcome: UsageRecord['outcome'], httpStatus?: number) =>
      renderToStaticMarkup(col.render({ requestIndex: 1, outcome, httpStatus } as UsageRecord))
    expect(render('interrupted', 200)).toContain('200')
    expect(render('failed', 401)).toContain('401')
    expect(render('interrupted', 499)).toContain('499')
    expect(render('completed', 101)).toContain('完成')
    expect(render('interrupted')).toContain('中断')
    expect(render('failed')).toContain('失败')
  })

  it('速度列用数字排序，缺少首字时解释原因', () => {
    const col = COLUMNS.find(c => c.key === 'speed')!
    const row = { status: 'success', stream: true, output: 200, firstTokenMs: null, durationMs: 2500 } as RemoteCall
    expect(col.value(row)).toBeNull()
    expect(col.title?.(row)).toBe('未记录首字时间')
    const valid = { ...row, firstTokenMs: 500 }
    expect(col.value(valid)).toBe(100)
    expect(col.title?.(valid)).toBe('100.00 tok/s')
  })

  it('共享的排序列均能作为本机记录查询参数', () => {
    for (const { key } of COLUMNS) expect(isUsageRecordView({ sort: key, dir: -1, status: 'all' }), key).toBe(true)
  })
})
