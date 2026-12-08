// 子智能体多了怎么看（docs/ui/subagent-list-nav.md）：顶部任务条收起、列表按钮、最后动作、详情里的切换和摘要
export const subagentNavMessages = {
  'subagentNav.lastAt': { zh: '最后动作 {ago}', en: 'Last activity {ago}' },
  'subagentNav.quiet': { zh: '{n} 分钟没动静', en: 'Quiet for {n} min' },
  'subagentNav.quietTip': {
    zh: '{n} 分钟没有新的动作：可能在等一个很久的命令，也可能卡住了；需要时可以停掉它',
    en: 'No activity for {n} min: it may be waiting on a long command, or it may be stuck. You can stop it if needed.',
  },
  'subagentNav.stripLatest': { zh: '最近动作 {ago}', en: 'latest activity {ago}' },
  'subagentNav.stripQuiet': { zh: '{n} 个 2 分钟以上没动静', en: '{n} quiet for 2+ min' },
  'subagentNav.list': { zh: '列表', en: 'List' },
  'subagentNav.listTip': { zh: '打开子智能体列表', en: 'Open the subagent list' },
  'subagentNav.expand': { zh: '展开后台任务', en: 'Show background tasks' },
  'subagentNav.collapse': { zh: '收起后台任务', en: 'Hide background tasks' },
  'subagentNav.all': { zh: '全部（总览）', en: 'All (overview)' },
  'subagentNav.prev': { zh: '上一个（[）', en: 'Previous ([)' },
  'subagentNav.next': { zh: '下一个（]）', en: 'Next (])' },
  'subagentNav.toTop': { zh: '回到顶部', en: 'Back to top' },
  'subagentNav.usage': { zh: '用量', en: 'Usage' },
  'subagentNav.lastRequest': { zh: '最后一次请求', en: 'Last request' },
} as const
