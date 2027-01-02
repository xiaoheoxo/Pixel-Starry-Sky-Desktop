import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SubagentSettingsStore } from './store'
import {
  DEFAULT_SUBAGENT_SETTINGS,
  ompPresetOf,
  parseSubagentSettings,
  withOmpPreset,
} from '../../shared/types/subagents'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixelsky-subagents-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('设置 › 子智能体', () => {
  it('oh-my-pi：认不出的回默认，一键设置只换强度', () => {
    const target = { kind: 'custom', providerId: 'p1', model: 'm' } as const
    const { omp } = parseSubagentSettings({
      omp: { types: { task: { target, effort: 'high' }, scout: { effort: 'nope' }, x: {} }, maxEffort: 'ultra' },
    })
    expect(omp.types.task).toEqual({ target, effort: 'high' })
    expect(omp.types.scout).toEqual({ target: null, effort: 'medium' })
    expect(omp.maxEffort).toBe('max')
    expect(ompPresetOf(omp)).toBeNull()
    const all = withOmpPreset(omp, 'follow')
    expect(ompPresetOf(all)).toBe('follow')
    expect(all.types.task.target).toEqual(target)
  })

  it('存盘、重开读回；文件坏了回到默认', () => {
    const store = new SubagentSettingsStore(dir)
    expect(store.get()).toEqual(DEFAULT_SUBAGENT_SETTINGS)
    const omp = withOmpPreset(DEFAULT_SUBAGENT_SETTINGS.omp, 'follow')
    const saved = store.set({ omp, types: [{ id: 'explore' }], maxConcurrent: 2, fallback: false })
    expect(saved).toEqual({ omp })
    expect(new SubagentSettingsStore(dir).get()).toEqual(saved)
    expect(JSON.parse(readFileSync(join(dir, 'subagents.json'), 'utf8'))).toEqual(saved)
    writeFileSync(join(dir, 'subagents.json'), '{oops')
    expect(new SubagentSettingsStore(dir).get()).toEqual(DEFAULT_SUBAGENT_SETTINGS)
  })
})
