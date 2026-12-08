import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AntigravityAdapter } from '../src/antigravity'
import { waitBgUpdaters } from '../src/antigravity/updater'
import { makeTmp, removeTmp } from './helpers/tmp'

// agy 自己的后台更新占着更新锁时，检查更新只报 update already in progress：补一句中文提示

let root: string
let preload: string
beforeAll(() => {
  root = makeTmp('agy-update')
  // 把 node 当成 agy：预加载脚本按 FAKE_SAY / FAKE_EXIT 输出、退出
  preload = join(root, 'fake.cjs')
  writeFileSync(
    preload,
    `
if (process.env.FAKE_SAY) console.log(process.env.FAKE_SAY)
process.exit(Number(process.env.FAKE_EXIT ?? 0))
`,
  )
})
afterAll(() => removeTmp(root))
// NODE_OPTIONS 里带引号的路径会吃掉反斜杠
const requireFake = (): string => `--require "${preload.replaceAll('\\', '/')}"`

const adapter = (
  extra: Record<string, string> = {},
  bgUpdaters = async (): Promise<number[]> => [],
): AntigravityAdapter =>
  new AntigravityAdapter({
    overridePath: () => process.execPath,
    env: { ...process.env, ...extra },
    bgUpdaters,
  })

describe('Antigravity 检查更新', () => {
  it('正常更新：原样算成功，不补提示', async () => {
    const r = await adapter({ NODE_OPTIONS: requireFake(), FAKE_SAY: 'Updated to 1.5.26' }).update()
    expect(r).toMatchObject({ ok: true, output: 'Updated to 1.5.26' })
  })

  it('撞上后台更新的锁：算没成功，最后一行是中文提示', async () => {
    const r = await adapter({
      NODE_OPTIONS: requireFake(),
      FAKE_SAY: 'Error: update already in progress',
      FAKE_EXIT: '1',
    }).update()
    expect(r.ok).toBe(false)
    expect(r.output.split('\n').pop()).toBe('Antigravity CLI 正在后台自己更新，等一两分钟再点检查更新')
  })
})

describe('等后台更新结束', () => {
  it('还在跑：提示一次，结束了就返回；都不在：不等不提示；等满了也返回', async () => {
    const lines: string[] = []
    let ticks = 0
    const alive = (pid: number): boolean => pid === 1 && ticks++ < 2
    expect(await waitBgUpdaters([1, 2], l => lines.push(l), { isAlive: alive, pollMs: 5 })).toBe(true)
    expect(lines).toEqual(['Antigravity CLI 正在后台自己更新，等它结束（最多 3 分钟）…'])
    expect(ticks).toBe(3)
    expect(await waitBgUpdaters([1, 2], l => lines.push(l), { isAlive: () => false })).toBe(false)
    expect(lines).toHaveLength(1)
    const start = Date.now()
    expect(await waitBgUpdaters([1], () => undefined, { isAlive: () => true, maxMs: 30, pollMs: 5 })).toBe(true)
    expect(Date.now() - start).toBeLessThan(1_000)
  })
})
