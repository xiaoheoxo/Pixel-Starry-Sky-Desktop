// PR 检查没过时自动让 AI 修（docs/ui/feature-gaps-batch2.md §4）：设置 › 项目一行、PR 卡片的开关、对话里的「自动」标签、系统通知
export const prAutofixMessages = {
  'prAutofix.setting': { zh: 'PR 检查没过时自动让 AI 修', en: 'Let AI fix failed PR checks automatically' },
  'prAutofix.settingDesc': {
    zh: '对话自己建的 PR 检查没过时，自动把没过的检查发给这个对话去修（在跑时排队）。同一个提交只发一次，每个 PR 最多 3 轮。会花额度',
    en: 'When checks fail on a PR the conversation opened itself, send the failed checks to that conversation to fix (queued if it is running). Once per commit, at most 3 rounds per PR. Uses credits.',
  },
  'prAutofix.settingKeywords': {
    zh: 'PR 检查 CI 没过 失败 自动 修 GitHub',
    en: 'pr pull request checks ci failed auto fix github',
  },
  'prAutofix.saveFailed': { zh: '没能保存：{error}', en: 'Could not save: {error}' },
  'prAutofix.prOff': { zh: '这个 PR 不自动修', en: 'Don’t auto-fix this PR' },
  'prAutofix.rounds': { zh: '已自动修 {count} 轮', en: 'Auto-fixed {count}×' },
  'prAutofix.stopped': { zh: '自动修已停（{count} 轮）', en: 'Auto-fix stopped after {count} rounds' },
  'prAutofix.label': { zh: '自动 · PR 检查没过', en: 'Auto · PR checks failed' },
  'prAutofix.stoppedTitle': {
    zh: 'PR #{number} 检查还是没过，自动修已停',
    en: 'PR #{number} checks still failing — auto-fix stopped',
  },
  'prAutofix.stoppedBody': {
    zh: '已经自动让 AI 修了 {count} 轮。要接着修，在 PR 卡片上点「让 AI 修检查」',
    en: 'AI already tried {count} rounds automatically. To keep going, click “Ask AI to fix checks” on the PR card.',
  },
} as const
