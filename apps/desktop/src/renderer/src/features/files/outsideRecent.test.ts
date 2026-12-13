import { describe, expect, it } from 'vitest'
import { OUTSIDE_LIMIT, outsideKey, parseOutside, pushOutside } from './outsideRecent'

describe('项目外的文件列表', () => {
  it('项目键统一斜杠、去掉结尾斜杠，盘符路径不分大小写', () => {
    expect(outsideKey('D:\\Work\\App\\')).toBe('d:/work/app')
    expect(outsideKey('/home/Me/app/')).toBe('/home/Me/app')
  })

  it('同一个文件挪到最前、不重复，Windows 路径大小写不同也算同一个', () => {
    const list = pushOutside(['C:\\Users\\me\\a.yml', 'C:\\b.log'], 'c:\\users\\ME\\a.yml')
    expect(list).toEqual(['c:\\users\\ME\\a.yml', 'C:\\b.log'])
  })

  it(`最多 ${OUTSIDE_LIMIT} 个，旧的丢掉`, () => {
    let list: string[] = []
    for (let i = 0; i < OUTSIDE_LIMIT + 5; i++) list = pushOutside(list, `/tmp/f${i}.txt`)
    expect(list).toHaveLength(OUTSIDE_LIMIT)
    expect(list[0]).toBe(`/tmp/f${OUTSIDE_LIMIT + 4}.txt`)
  })

  it('坏数据当空，非字符串和重复的项丢掉', () => {
    expect(parseOutside(null)).toEqual({})
    expect(parseOutside([1, 2])).toEqual({})
    expect(parseOutside({ 'd:/app': ['D:\\x.txt', 3, '', 'd:\\X.TXT', '/y'], bad: 'nope' })).toEqual({
      'd:/app': ['D:\\x.txt', '/y'],
    })
  })
})
