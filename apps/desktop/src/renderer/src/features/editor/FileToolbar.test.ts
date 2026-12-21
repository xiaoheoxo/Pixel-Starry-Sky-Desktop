import { describe, expect, it } from 'vitest'
import { toolbarPosition } from './FileToolbar'

describe('右栏文件工具组', () => {
  it('限制在可移动范围内', () => {
    expect(toolbarPosition(-10, 500, 200, 300)).toEqual({ x: 0, y: 1 })
    expect(toolbarPosition(350, -20, 200, 300)).toEqual({ x: 1, y: 0 })
  })
  it('按比例记住位置，面板缩小时不产生无效坐标', () => {
    expect(toolbarPosition(50, 150, 200, 300)).toEqual({ x: 0.25, y: 0.5 })
    expect(toolbarPosition(10, 0, 0, 0)).toEqual({ x: 0, y: 0 })
  })
})
