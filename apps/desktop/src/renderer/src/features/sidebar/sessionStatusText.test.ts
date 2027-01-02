import { afterEach, describe, expect, it } from 'vitest'
import { setCurrentLocale } from '@/i18n/core'
import { describeTopic } from './sessionStatusText'
import type { StatusKind } from './sessionStatusModel'

const KINDS: StatusKind[] = [
  'approve',
  'question',
  'auth',
  'balance',
  'route',
  'busy',
  'failed',
  'folder',
  'offline',
  'paused',
  'limit',
  'running',
  'unread',
  'pr-conflict',
  'pr',
]

describe('describeTopic', () => {
  // 以前 PR 落到出错的分支，拼出不存在的文案键，悬停 PR 图标整个界面崩掉
  it('每种状态都不抛错，问题类有标题', () => {
    for (const kind of KINDS) {
      const text = describeTopic(kind, { card: null, record: undefined, error: '' })
      if (kind === 'pr' || kind === 'pr-conflict' || kind === 'running' || kind === 'unread')
        expect(text.title).toBe('')
      else expect(text.title, kind).not.toBe('')
    }
  })
  it('Codex、oh-my-pi 留下的原文：认得出原因的换成短语（docs/ui/error-phrases.md）', () => {
    const raw =
      'unexpected status 429: {"type":"error","error":{"type":"USAGE_LIMIT_EXCEEDED","message":"daily usage limit exceeded"}}'
    expect(describeTopic('balance', { card: null, record: undefined, error: raw }).detail).toBe(
      '今日额度已用完，换一条线路或等恢复',
    )
    expect(describeTopic('failed', { card: null, record: undefined, error: '工作目录不存在' }).detail).toBe(
      '工作目录不存在',
    )
  })
  afterEach(() => setCurrentLocale('zh-CN'))

  it('平台会话的 Key 无效：先按来源换说法再翻译，英文界面也换（以前翻成英文后就认不出）', () => {
    const record = { platform: { groupId: '1', account: 'a@b.c' }, provider: null } as never
    const error = 'API Key 无效，请检查设置'
    expect(describeTopic('auth', { card: null, record, error }).detail).toBe('平台登录已失效，请重新登录')
    setCurrentLocale('en-US')
    expect(describeTopic('auth', { card: null, record, error }).detail).toBe('Platform sign-in expired. Sign in again')
    expect(describeTopic('auth', { card: null, record: undefined, error }).detail).toBe(
      'Invalid API key. Check your settings',
    )
  })
})
