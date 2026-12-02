// CVP 账号怎么认（纯函数，测试不用加载引擎）；小标见 cvp.tsx
import type { EngineCatalog, SessionRecord } from '@pixelsky/protocol'

/** Claude Code 报的模型表里有 Mythos（实测 2.1.334：获批的账号才列 claude-mythos-*，接口里没有单独的 CVP 字段） */
export const offersMythos = (catalog: Pick<EngineCatalog, 'models'> | null | undefined): boolean =>
  !!catalog?.models?.some(m => /^claude-mythos-/.test(m.resolved ?? m.id))

/** 用自己订阅的 Claude 会话才算（平台线路、自定义接口不走这个账号） */
export const usesClaudeAccount = (r: Pick<SessionRecord, 'engine' | 'platform' | 'provider'>): boolean =>
  r.engine === 'claude' && !r.platform && !r.provider
