// 改成员几项设置时给 saveMember 的输入：主进程的成员卡（member_update）和界面的快捷菜单共用
import type { AgentConfig, AgentInput, MemberChangeFields } from '../types/channels'

/** 把这几项合进成员现有的配置，给 saveMember（它每次从头重建，其它字段原样带上） */
export function inputWith(m: AgentConfig, fields: MemberChangeFields): AgentInput {
  const { createdAt: _c, sharedSessionId: _s, machineId: _m, ...rest } = m
  const settings = { ...m.settings }
  if ('model' in fields) {
    if (fields.model) settings.model = fields.model
    else delete settings.model
  }
  if ('effort' in fields) {
    if (fields.effort) settings.effort = fields.effort
    else delete settings.effort
  }
  return {
    ...rest,
    settings,
    ...(fields.instructions !== undefined ? { instructions: fields.instructions } : {}),
  }
}
