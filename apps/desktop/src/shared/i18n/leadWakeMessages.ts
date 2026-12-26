// 牵头唤醒和同一目录排队（docs/multica-learn.md §5、§10、§11.2）
export const leadWakeMessages = {
  'channels.wake.from': { zh: '牵头接手 · {name} 交回了结果', en: 'Lead taking over · {name} handed back a result' },
  'channels.wake.merged': {
    zh: '牵头接手 · {name} 等 {count} 个结果已并入',
    en: 'Lead taking over · {count} results merged ({name} and others)',
  },
  'channels.dirWait.text': {
    zh: '等 {name} 改完「{title}」（同一个目录）',
    en: 'Waiting for {name} to finish "{title}" in the same folder',
  },
  'channels.dirWait.copyNow': { zh: '改用副本马上开始', en: 'Use a copy and start now' },
  'channels.dialog.leadWake': {
    zh: '成员交回结果时叫牵头',
    en: 'Call the lead when a member hands back a result',
  },
  'channels.dialog.leadWakeHint': {
    zh: '主 Agent 已结束本轮时，让成员的结果、失败或停止通知回到原会话。无需开启成员互派。',
    en: 'Resume the original lead conversation when an assigned task finishes, fails or stops. Member handoffs are optional.',
  },
  'channels.dialog.leadDispatchOnly': { zh: '牵头只派活不动手', en: 'Lead only assigns, never edits' },
  'channels.dialog.leadDispatchOnlyHint': {
    zh: '牵头只分派和协调，不自己改代码或文件',
    en: 'The lead only assigns and coordinates; it does not change code or files itself',
  },
  'channels.dialog.leadRules': {
    zh: '主 Agent 可以独立完成任务，也可以随时请成员协助。派活仍遵循你的审批和用量设置。',
    en: 'The lead can work independently or ask members for help. Your approval and usage settings still apply.',
  },
  'channels.agent.sameDir': { zh: '同一目录有活在做时', en: 'When the same folder is busy' },
  'channels.agent.sameDirHint': {
    zh: '同一台电脑、同一个项目目录里别的成员正在做活时。用副本要项目是 Git 仓库',
    en: 'When another member is working in the same project folder on this computer. A copy needs a Git repository',
  },
  'channels.agent.sameDir.queue': { zh: '排队等', en: 'Wait' },
  'channels.agent.sameDir.copy': { zh: '用 Git 副本并行', en: 'Use a Git copy' },
  'channels.agent.sameDir.together': { zh: '照常一起跑', en: 'Run anyway' },
} as const
