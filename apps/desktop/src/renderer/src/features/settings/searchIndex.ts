// 设置搜索的索引（docs/ui/plan-search-panes-compact.md §1，参考 JuCode settings/nav.ts）：
// 每个设置项的标题、说明里的关键词、在哪一页。title 要和页面上 SettingRow / GroupTitle 的标题一致
// （它们会带 data-setting-title），点搜索结果时按标题找到那一行、滚过去并高亮。改设置页时同步改这里。
import { ENGINES, type EngineId } from '@pixelsky/protocol'
import type { SectionId } from './SettingsDialog'
import { allMessages, tr, translateText } from '../../i18n/core'
import { PRIVACY_KINDS } from '../../../../shared/privacy'
import { getWallpaper } from '@/features/appearance/wallpaper'
import { getActiveExtTheme } from '@/features/appearance/customTheme'
import { getPackState } from '@/features/extpacks/store'
import { iconThemesAvailable } from '@/features/files/icons/store'
import { editorThemesAvailable } from '@/features/editor/code/colorTheme/store'
import type { SubagentsPlace } from '@/features/session/subagentButtonPrefs'

export interface SearchEntry {
  section: SectionId
  title: string
  /** 搜索时也匹配的词（同义词、说明里的关键词） */
  keywords: string
  /** 在本机引擎的哪个引擎详情页里（点结果时先打开详情） */
  engine?: EngineId
  /** 在设置 › 子智能体的哪张入口卡里（点结果时先切过去） */
  subagentsPlace?: SubagentsPlace
  /** 在设置 › 扩展的哪个页签里（点结果时先切到那个页签） */
  extTab?: 'discover' | 'installed' | 'publish'
  /** 这一行现在显不显示（随扩展启停的设置）；不显示时搜不到 */
  available?: () => boolean
}

export const SETTINGS_INDEX: SearchEntry[] = [
  {
    section: 'mcp',
    get title() {
      return tr('connectors.settingsTitle')
    },
    keywords:
      'MCP 服务器 连接器 工具 添加 导入 配置 检测连接 stdio HTTP SSE JSON model context protocol connector server',
  },
  {
    section: 'notifications',
    title: allMessages['notifications.title'].zh,
    keywords: '通知 提醒 系统通知 notification notify alert',
  },
  {
    section: 'im',
    title: allMessages['im.title'].zh,
    keywords: `${allMessages['im.title'].zh} ${allMessages['im.wechat.name'].zh} ${allMessages['im.pair'].zh} QQ wechat clawbot bot chat channel pair`,
  },
  { section: 'mobile', title: '手机', keywords: '手机 远程 扫码 配对 中转 mobile phone remote pair qr relay' },
  { section: 'mobile', title: '允许手机远程连接', keywords: '手机 远程 连接 开关 mobile phone remote enable' },
  {
    section: 'general',
    get title() {
      return tr('notifications.keepAwake.title')
    },
    keywords: '手机 睡眠 休眠 待机 唤醒 sleep awake keep',
  },
  {
    section: 'notifications',
    title: allMessages['notifications.completed.title'].zh,
    keywords: '通知 完成 回复 done finished notification',
  },
  {
    section: 'notifications',
    title: allMessages['notifications.failed.title'].zh,
    keywords: '通知 出错 失败 错误 error failed notification',
  },
  {
    section: 'notifications',
    title: allMessages['notifications.waiting.title'].zh,
    keywords: '通知 审批 批准 提问 等待 approval waiting notification',
  },
  {
    section: 'notifications',
    title: allMessages['notifications.unfocused.title'].zh,
    keywords: '通知 前台 后台 窗口 焦点 focus background',
  },
  {
    section: 'notifications',
    title: allMessages['notifications.quotaReminder.title'].zh,
    keywords: '周额度 重置 提醒 quota reset',
  },
  {
    section: 'notifications',
    title: allMessages['notifications.sound.title'].zh,
    keywords: '通知 声音 音量 提示音 静音 sound mute volume',
  },
  {
    section: 'notifications',
    title: allMessages['notifications.dnd.title'].zh,
    keywords: '勿扰 免打扰 静音 安静 do not disturb dnd quiet',
  },
  {
    section: 'notifications',
    title: allMessages['notifications.schedule.title'].zh,
    keywords: '勿扰 定时 每天 夜间 schedule quiet hours dnd',
  },
  {
    section: 'notifications',
    title: allMessages['notifications.test.title'].zh,
    keywords: '通知 测试 test notification',
  },
  {
    section: 'projects',
    title: allMessages['projects.manage'].zh,
    keywords: '批量 移出 分区 无会话 未分区 排序 项目管理 manage projects move remove',
  },
  {
    section: 'projects',
    title: allMessages['checks.settings.title'].zh,
    keywords: '自动检查 检查命令 文本检查 页面地址 checks',
  },
  {
    section: 'projects',
    title: allMessages['projectImport.migration'].zh,
    keywords: '导入与迁移 旧会话 选择记录 迁移旧会话 Codex import legacy sessions',
  },
  {
    section: 'projects',
    get title() {
      return tr('projectImport.fromTools')
    },
    get keywords() {
      return tr('projects.keywords')
    },
  },
  {
    section: 'projects',
    get title() {
      return tr('prAutofix.setting')
    },
    get keywords() {
      return `${allMessages['prAutofix.settingKeywords'].zh} ${allMessages['prAutofix.settingKeywords'].en}`
    },
  },
  {
    section: 'appearance',
    title: allMessages['sidebar.layout.title'].zh,
    keywords:
      '浏览器 MCP 连接器 手机 远程 browser mobile 侧边栏 图标 拖动 位置 排序 上下 底部 顶栏 右上角 工具栏 不显示 隐藏 Git git sidebar icons drag position reorder bottom toolbar top bar header hidden hide 自定义 替换 恢复 样式 右键 新建任务 添加项目 设置 插件 用量 customize replace reset new task add project settings plugins usage',
  },
  { section: 'terminal', title: '终端', keywords: '终端 shell powershell cmd git bash 交互 terminal' },
  {
    section: 'terminal',
    title: allMessages['terminal.defaultShell'].zh,
    keywords: '默认 shell powershell cmd git bash',
  },
  {
    section: 'plugins',
    get title() {
      return tr('extensions.enginePlugins')
    },
    keywords: `${allMessages['plugins.title'].zh} ${allMessages['plugins.cli'].zh} ${allMessages['extensions.enginePlugins'].zh} CLI engine plugins extension`,
  },
  {
    section: 'skills',
    get title() {
      return tr('plugins.import.skills')
    },
    keywords: `${allMessages['plugins.manageSkills'].zh} ${allMessages['plugins.createSkill'].zh} ${allMessages['plugins.newSkill'].zh} Skills SKILL.md`,
  },
  {
    section: 'extensions',
    extTab: 'installed',
    get title() {
      return tr('extensions.title')
    },
    get keywords() {
      return tr('extensions.keywords')
    },
  },
  {
    section: 'extensions',
    extTab: 'discover',
    get title() {
      return tr('extstore.tab.discover')
    },
    get keywords() {
      return tr('extstore.search.keywords')
    },
  },
  {
    section: 'extensions',
    extTab: 'publish',
    get title() {
      return tr('extstore.tab.publish')
    },
    get keywords() {
      return tr('extstore.publish.keywords')
    },
  },
  {
    section: 'extensions',
    extTab: 'installed',
    get title() {
      return tr('extensions.loadFolder')
    },
    get keywords() {
      return tr('extensions.loadFolderKeywords')
    },
  },
  {
    section: 'appearance',
    get title() {
      return tr('extensions.appearance.fileIcons')
    },
    get keywords() {
      return tr('extensions.appearance.fileIconsKeywords')
    },
    available: () => iconThemesAvailable(getPackState()),
  },
  {
    section: 'appearance',
    get title() {
      return tr('glass.title')
    },
    get keywords() {
      return tr('glass.keywords')
    },
    available: () => !!getActiveExtTheme()?.glass,
  },
  {
    section: 'appearance',
    get title() {
      return tr('extensions.appearance.editorTheme')
    },
    get keywords() {
      return tr('extensions.appearance.editorThemeKeywords')
    },
    available: () => editorThemesAvailable(getPackState()),
  },
  {
    section: 'general',
    title: '界面语言',
    keywords: '语言 中文 英文 简体 language Chinese English locale localization',
  },
  {
    section: 'chat',
    title: allMessages['longConversation.setting'].zh,
    keywords: '长对话 最近 轮 折叠 隐藏 更早 显示全部 conversation long recent turns fold hide',
  },
  // 用 tr() 取标题和关键词（getter，随界面语言），不新增写死的中文
  {
    section: 'chat',
    get title() {
      return tr('subagent.setting')
    },
    get keywords() {
      return tr('subagent.searchKeywords')
    },
  },
  {
    section: 'chat',
    get title() {
      return tr('subagentStop.setting')
    },
    get keywords() {
      return tr('subagentStop.searchKeywords')
    },
  },
  {
    section: 'chat',
    get title() {
      return tr('newTaskView.title')
    },
    get keywords() {
      return tr('newTaskView.searchKeywords')
    },
  },
  {
    section: 'chat',
    get title() {
      return tr('onboarding.guide.settingTitle')
    },
    get keywords() {
      return tr('onboarding.guide.searchKeywords')
    },
  },
  {
    section: 'chat',
    title: allMessages['settings.ComposerStyleSettings.composerStyle'].zh,
    keywords: '输入框 风格 样式 布局 chatgpt claude 工具框内 框外',
  },
  {
    section: 'editor',
    title: '默认外部编辑器',
    keywords: '编辑器 Cursor VS Code Windsurf Trae TraeCode CN 打开项目 默认',
  },
  { section: 'editor', title: '打开窗口', keywords: '编辑器 复用窗口 新窗口' },
  {
    section: 'editor',
    get title() {
      return tr('editor.autoSave.title')
    },
    get keywords() {
      return tr('editor.autoSave.keywords')
    },
  },
  {
    section: 'editor',
    get title() {
      return tr('editor.complete.title')
    },
    get keywords() {
      return tr('editor.complete.keywords')
    },
  },
  { section: 'editor', title: '指定程序路径', keywords: '编辑器 程序 路径 exe 检测' },
  { section: 'editor', title: '自定义编辑器', keywords: '编辑器 文件夹 参数 添加' },
  { section: 'account', title: '账号', keywords: '登录 退出登录 余额 套餐 订阅 充值 额度 限额' },
  {
    section: 'account',
    title: '设置云同步',
    keywords: '同步 云端 多台电脑 换电脑 备份 偏好 sync cloud settings',
  },

  {
    section: 'models',
    get title() {
      return tr('modelChannels.title')
    },
    keywords: '账号与接口 通道 像素星空账号 额度来源 默认引擎 平台 自有 自定义 channels credit source engine',
  },
  {
    section: 'models',
    get title() {
      return tr('modelChannels.channel.claude')
    },
    keywords: '授权 登录 claude pro max 订阅 切换账号 取消授权 claude auth login sign in',
  },
  {
    section: 'models',
    get title() {
      return tr('modelChannels.channel.chatgpt')
    },
    keywords: '授权 登录 chatgpt codex plus pro 设备码 切换账号 取消授权 codex login sign in',
  },
  {
    section: 'models',
    title: allMessages['modelChannels.channel.google'].zh,
    keywords: 'Google 账号 备注账号 Antigravity 登录 授权',
  },
  {
    section: 'models',
    get title() {
      return tr('modelChannels.newTask.title')
    },
    keywords: '默认模型 默认线路 接着上次 固定 新任务 新对话 default model new task',
  },
  { section: 'models', title: '平台', keywords: '平台线路 线路 分组 倍率 余额计费 订阅额度 刷新' },
  {
    section: 'subagents',
    subagentsPlace: 'pixel',
    get title() {
      return tr('subagentRoute.types')
    },
    get keywords() {
      return tr('subagentRoute.searchKeywords')
    },
  },
  {
    section: 'subagents',
    subagentsPlace: 'pixel',
    get title() {
      return tr('subagentRoute.fallback')
    },
    get keywords() {
      return tr('subagentRoute.searchKeywords')
    },
  },
  {
    section: 'subagents',
    subagentsPlace: 'pixel',
    get title() {
      return tr('subagentRoute.concurrency')
    },
    get keywords() {
      return tr('subagentRoute.searchKeywords')
    },
  },
  {
    section: 'models',
    title: '菜单里显示的模型',
    keywords: '隐藏模型 管理模型 模型列表 显示 隐藏旧版 旧版本 模型菜单',
  },
  { section: 'engines', title: '请求重试', keywords: '重试 失败 临时错误 自动重试 retry' },
  {
    section: 'engines',
    title: allMessages['idleRelease.title'].zh,
    get keywords() {
      return tr('idleRelease.searchKeywords')
    },
  },
  {
    section: 'assist',
    title: allMessages['voice.settings.title'].zh,
    keywords: '语音 麦克风 录音 听写 转写 识别 whisper voice mic microphone dictation speech transcribe',
  },
  {
    section: 'models',
    title: allMessages['settings.models.ModelsSection.customApi'].zh,
    keywords: '自定义 API byok key 地址 openai anthropic 兼容 批量删除 管理接口',
  },
  {
    section: 'models',
    title: allMessages['modelDetails.title'].zh,
    keywords: '明细与价格 参考价格 模型用途 公开目录 Agnes price',
  },
  { section: 'models', title: allMessages['modelSwap.setting.title'].zh, keywords: '替换 换模型 提醒' },
  { section: 'models', title: allMessages['contextWindow.customTitle'].zh, keywords: '上下文 窗口 context window' },

  {
    section: 'engines',
    title: 'Claude Code',
    keywords: '引擎 版本 路径 重新检测 claude',
    engine: 'claude',
  },
  { section: 'engines', title: 'Codex', keywords: '引擎 openai codex' },
  { section: 'engines', title: ENGINES.pixel.name, keywords: 'engine pixel pixelsky starry px pi cli agent' },
  { section: 'engines', title: '检查更新', keywords: '升级 更新 版本 claude update 新版本', engine: 'claude' },
  { section: 'engines', title: '新会话默认值', keywords: '默认 新任务 新会话', engine: 'claude' },
  { section: 'engines', title: '推理强度', keywords: 'effort 思考 强度 默认 low high max', engine: 'claude' },
  { section: 'engines', title: '权限', keywords: '询问 自动编辑 计划模式 完全放行 bypass 默认权限', engine: 'claude' },
  { section: 'engines', title: 'Fast 模式', keywords: 'fast 快速 默认', engine: 'claude' },
  { section: 'engines', title: 'Ultracode', keywords: 'ultracode 子智能体 编排 默认', engine: 'claude' },
  { section: 'engines', title: '显示思考过程', keywords: '思考 摘要 thinking 默认', engine: 'claude' },
  {
    section: 'engines',
    title: '输出风格',
    keywords: 'output style 风格 行文 explanatory learning proactive concise',
    engine: 'claude',
  },
  {
    section: 'engines',
    title: '允许中途向我提问',
    keywords: '提问 问题 askuserquestion 打断 自己拿主意',
    engine: 'claude',
  },
  {
    section: 'engines',
    get title() {
      return tr('settings.engines.EngineDetail.peekSessions')
    },
    get keywords() {
      return tr('settings.engines.EngineDetail.peekSessionsKeywords')
    },
    engine: 'claude',
  },
  {
    section: 'engines',
    get title() {
      return tr('settings.engines.EngineDetail.peerSend')
    },
    get keywords() {
      return tr('settings.engines.EngineDetail.peerSendKeywords')
    },
    engine: 'claude',
  },
  {
    section: 'engines',
    get title() {
      return tr('settings.engines.EngineDetail.browserTools')
    },
    get keywords() {
      return tr('settings.engines.EngineDetail.browserToolsKeywords')
    },
    engine: 'claude',
  },
  {
    section: 'engines',
    get title() {
      return tr('settings.engines.EngineDetail.autoPlan')
    },
    get keywords() {
      return tr('settings.engines.EngineDetail.autoPlanKeywords')
    },
    engine: 'claude',
  },
  {
    section: 'engines',
    get title() {
      return tr('settings.engines.EngineDetail.peerMessages')
    },
    get keywords() {
      return tr('settings.engines.EngineDetail.peerMessagesKeywords')
    },
    engine: 'claude',
  },
  {
    section: 'engines',
    title: '自动压缩触发点',
    keywords: '压缩 compact 阈值 百分比 上下文 窗口 autocompact',
    engine: 'claude',
  },
  { section: 'engines', title: '压缩上下文用的模型', keywords: '压缩 compact 摘要 上下文 压缩模型', engine: 'claude' },
  { section: 'engines', title: '在引擎菜单中显示', keywords: '隐藏 引擎 菜单 显示', engine: 'claude' },
  {
    section: 'engines',
    title: '启动',
    keywords: '启动方式 命令 参数 可执行文件 路径 claude.exe PATH 替换 自带程序 自动查找 launch command arguments flag',
    engine: 'claude',
  },
  {
    section: 'engines',
    title: '环境变量',
    keywords: 'env 代理 proxy https_proxy key=value 启动方式',
    engine: 'claude',
  },

  { section: 'usage', title: '用量', keywords: '调用记录 token 费用 导出 csv 账号调用 本机记录 统计' },
  {
    section: 'route',
    title: allMessages['projectTools.pick.route'].zh,
    keywords: '并行调用 单路调用 智能体 账号 调用路径 Codex Claude Gemini route routing',
  },
  {
    section: 'usage',
    title: '用量图表样式',
    keywords: '图表 折线 节点 柱状 堆叠 趋势 图例 隐藏系列 chart line bar trend legend',
  },

  {
    section: 'appearance',
    title: allMessages['settings.searchIndex.theme'].zh,
    keywords: allMessages['settings.searchIndex.lightDarkSystemTheme'].zh,
  },
  {
    section: 'appearance',
    title: '配色主题',
    keywords:
      '自定义主题 我的主题 新建主题 贴图 遮罩 对比度 导入主题 导出主题 custom theme 配色 主题 皮肤 颜色 暖灰 极夜 纯黑 midnight black factory github solarized nord catppuccin gruvbox tokyo night rose pine rosé palette color scheme skin',
  },
  {
    section: 'appearance',
    title: '强调色',
    keywords: '主色 主题色 颜色 跟随配色 墨绿 海蓝 靛紫 青碧 琥珀 玫红 石墨 accent color blue purple orange pink',
  },
  {
    section: 'appearance',
    title: '极简模式',
    keywords: '极简 简洁 紧凑 安静 阴影 密度 factory minimal compact clean density',
  },
  {
    section: 'appearance',
    title: '工作区边框',
    keywords: '边框 两块独立 一条线 分割线 缝 圆角 面板 外框 frame border panel divider',
  },
  {
    section: 'appearance',
    title: allMessages['settings.searchIndex.motion'].zh,
    keywords: allMessages['settings.searchIndex.motionTransitionReducedAnimation'].zh,
  },
  {
    section: 'appearance',
    title: allMessages['settings.searchIndex.paneSwitching'].zh,
    keywords: allMessages['settings.searchIndex.paneSplitHighlightSlide'].zh,
  },
  {
    section: 'appearance',
    get title() {
      return tr('coding.shell.transition.setting')
    },
    get keywords() {
      return tr('coding.shell.transition.keywords')
    },
  },
  {
    section: 'editor',
    get title() {
      return tr('coding.gitOpen.setting')
    },
    get keywords() {
      return tr('coding.gitOpen.keywords')
    },
  },
  {
    section: 'general',
    title: '关闭主窗口时',
    keywords: '托盘 通知区域 后台 最小化 隐藏 退出 关闭 tray background minimize close quit',
  },
  {
    section: 'appearance',
    title: allMessages['sidebar.settings.title'].zh,
    keywords: '侧栏 历史 最近任务 图标 sidebar history recent icons toolbar',
  },
  {
    section: 'appearance',
    title: allMessages['sidebar.settings.showRecent'].zh,
    keywords: '侧栏 历史 隐藏 展开 折叠 sidebar history recent tasks hide collapse expand',
  },
  {
    section: 'chat',
    get title() {
      return tr('quota.settings.title')
    },
    get keywords() {
      return tr('quota.settings.keywords')
    },
  },
  {
    section: 'chat',
    get title() {
      return tr('composer.autoHeightSetting.title')
    },
    get keywords() {
      return tr('composer.autoHeightSetting.keywords')
    },
  },
  {
    section: 'chat',
    title: allMessages['settingsChat.autoVisuals'].zh,
    keywords: allMessages['settingsChat.autoVisualsKeywords'].zh,
  },
  {
    section: 'chat',
    title: allMessages['settings.ReplyStatsSettings.statisticsBelowReplies'].zh,
    keywords: allMessages['settings.searchIndex.statisticsDurationTokensCost'].zh,
  },
  {
    section: 'chat',
    title: allMessages['messageActions.setting'].zh,
    keywords: allMessages['settingsChat.messageActionsKeywords'].zh,
  },
  {
    section: 'chat',
    get title() {
      return tr('fullAccess.setting.title')
    },
    get keywords() {
      return tr('fullAccess.setting.keywords')
    },
  },
  { section: 'chat', title: '缓存未命中提醒', keywords: '缓存 命中率 提醒 停止' },
  {
    section: 'chat',
    get title() {
      return tr('portTip.setting.title')
    },
    get keywords() {
      return tr('portTip.setting.keywords')
    },
  },
  {
    section: 'chat',
    get title() {
      return tr('terminal.pills.settingTitle')
    },
    get keywords() {
      return tr('terminal.pills.settingKeywords')
    },
  },
  {
    section: 'chat',
    get title() {
      return tr('tips.setting.title')
    },
    get keywords() {
      return tr('tips.setting.keywords')
    },
  },
  {
    section: 'chat',
    get title() {
      return tr('session.fold.setting.title')
    },
    get keywords() {
      return tr('session.fold.setting.keywords')
    },
  },
  {
    section: 'appearance',
    title: allMessages['settings.FontSettings.interfaceFont'].zh,
    keywords: allMessages['settings.searchIndex.font'].zh,
  },
  {
    section: 'appearance',
    title: allMessages['settings.FontSettings.codeFont'].zh,
    keywords: allMessages['settings.searchIndex.monospaceFont'].zh,
  },
  {
    section: 'appearance',
    title: allMessages['settings.FontSettings.fontSize'].zh,
    keywords: allMessages['settings.searchIndex.textSizeScaleFont'].zh,
  },
  {
    section: 'appearance',
    title: allMessages['settings.FontSettings.serifConversationText'].zh,
    keywords: allMessages['settings.searchIndex.serifSongtiReading'].zh,
  },
  {
    section: 'appearance',
    title: allMessages['sidebar.settings.showModel'].zh,
    keywords: '会话 侧栏 模型 sidebar model',
  },
  {
    section: 'appearance',
    title: allMessages['settings.searchIndex.wallpaper'].zh,
    keywords: [
      allMessages['settings.searchIndex.backgroundImageVideoWallpaper'].zh,
      allMessages['settings.searchIndex.wallpaperTransparencyOpacity'].zh,
      allMessages['settings.searchIndex.wallpaperBlur'].zh,
      allMessages['settings.searchIndex.opacity'].zh,
      allMessages['settings.searchIndex.blur'].zh,
      'opacity',
    ].join(' '),
  },
  {
    section: 'appearance',
    title: allMessages['settings.searchIndex.opacity'].zh,
    keywords: allMessages['settings.searchIndex.wallpaperTransparencyOpacity'].zh,
    available: () => !!getWallpaper().name,
  },
  {
    section: 'appearance',
    title: allMessages['settings.searchIndex.blur'].zh,
    keywords: allMessages['settings.searchIndex.wallpaperBlur'].zh,
    available: () => !!getWallpaper().name,
  },

  { section: 'shortcuts', title: '快捷键', keywords: '键盘 ctrl 分屏 侧边栏 面板 搜索' },
  {
    section: 'storage',
    get title() {
      return tr('storage.title')
    },
    get keywords() {
      return tr('storage.keywords')
    },
  },
  { section: 'logs', title: '日志', keywords: '日志 诊断 排查 报错 错误 导出 log logs diagnostics debug' },
  { section: 'logs', title: '详细日志', keywords: '日志 调试 详细 verbose debug stderr' },
  {
    section: 'logs',
    title: allMessages['logs.performance'].zh,
    keywords: `${allMessages['logs.performance'].en} ${allMessages['logs.performanceDesc'].zh} ${allMessages['logs.performanceDesc'].en}`,
  },
  {
    section: 'feedback',
    title: '提交反馈',
    keywords: '反馈 问题 bug 建议 报错 联系 客服 意见 提交 feedback issue suggestion contact support',
  },
  { section: 'feedback', title: '我的反馈', keywords: '反馈 回复 团队 问题 建议 bug feedback reply ticket' },
  { section: 'about', title: '关于', keywords: '版本 更新 运行环境 链接' },
  // 原来搜不到的（docs/ui/settings-reorg.md §5）
  { section: 'general', title: allMessages['settingsNav.general'].zh, keywords: allMessages['settingsSearch.k1'].zh },
  ...(['privacy.title', 'privacy.auto', 'privacy.level'] as const).map(key => ({
    section: 'general' as const,
    title: allMessages[key].zh,
    keywords: `${allMessages[key].zh} ${allMessages[key].en} ${allMessages['privacy.searchWords'].zh}`,
  })),
  ...(['secret', 'code', ...PRIVACY_KINDS] as const).map(kind => {
    const key = `privacy.kind.${kind}` as const
    return {
      section: 'general' as const,
      get title() {
        return tr(key)
      },
      keywords: `${allMessages['privacy.group'].zh} ${allMessages['privacy.items'].zh} ${allMessages[key].zh} ${allMessages[key].en}`,
    }
  }),
  { section: 'general', title: allMessages['whatsNew.setting'].zh, keywords: allMessages['settingsSearch.k2'].zh },
  { section: 'general', title: allMessages['update.beta'].zh, keywords: allMessages['settingsSearch.k3'].zh },
  { section: 'chat', title: allMessages['settingsNav.chat'].zh, keywords: allMessages['settingsSearch.k4'].zh },
  {
    section: 'chat',
    title: allMessages['messageTime.setting'].zh,
    keywords: allMessages['settingsChat.messageTimeKeywords'].zh,
  },
  {
    section: 'chat',
    title: allMessages['path.openSetting'].zh,
    keywords: allMessages['settingsChat.openFileKeywords'].zh,
  },
  { section: 'chat', title: allMessages['turnRail.setting'].zh, keywords: allMessages['settingsSearch.k5'].zh },
  { section: 'assist', title: allMessages['settingsNav.assist'].zh, keywords: allMessages['settingsSearch.k6'].zh },
  {
    section: 'assist',
    title: allMessages['aiCommit.settings.source'].zh,
    keywords: allMessages['settingsSearch.k7'].zh,
  },
  {
    section: 'assist',
    title: allMessages['aiCommit.settings.enabled'].zh,
    keywords: allMessages['settingsSearch.k8'].zh,
  },
  {
    section: 'assist',
    title: allMessages['promptOptimize.settings.enabled'].zh,
    keywords: allMessages['settingsSearch.k9'].zh,
  },
  {
    section: 'models',
    title: allMessages['modelChannels.menu.layout'].zh,
    keywords: allMessages['settingsSearch.k10'].zh,
  },
  { section: 'models', title: allMessages['platformKey.title'].zh, keywords: allMessages['settingsSearch.k11'].zh },
  {
    section: 'engines',
    engine: 'codex',
    title: allMessages['subagentRoute.codex.title'].zh,
    keywords: allMessages['settingsSearch.k12'].zh,
  },
  {
    section: 'subagents',
    subagentsPlace: 'pixel',
    title: allMessages['subagentRoute.templates'].zh,
    keywords: allMessages['settingsSearch.k13'].zh,
  },
  { section: 'terminal', title: allMessages['terminal.cursor'].zh, keywords: '光标 样式 cursor' },
  { section: 'terminal', title: allMessages['terminal.fontSize'].zh, keywords: '字体 终端 terminal font size' },
  {
    section: 'terminal',
    title: allMessages['settingsLayout.terminal.profiles'].zh,
    keywords: '自定义 Shell 配置 profiles',
  },
  { section: 'terminal', title: allMessages['terminal.scrollback'].zh, keywords: allMessages['settingsSearch.k14'].zh },
  {
    section: 'terminal',
    title: allMessages['terminal.screenReader'].zh,
    keywords: allMessages['settingsSearch.k15'].zh,
  },
  { section: 'terminal', title: allMessages['terminal.encoding'].zh, keywords: allMessages['settingsSearch.k16'].zh },
]

/** 搜索：标题、关键词、页面名都参与，忽略大小写和空格；标题命中的排前面 */
export function searchSettings(query: string, sectionLabel: (s: SectionId) => string): SearchEntry[] {
  const q = query.trim().toLowerCase().replace(/\s+/g, '')
  if (!q) return []
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, '')
  const scored = SETTINGS_INDEX.filter(e => e.available?.() !== false).map(e => {
    const titles = [norm(e.title), norm(translateText(e.title))]
    const score = titles.some(title => title.startsWith(q))
      ? 3
      : titles.some(title => title.includes(q))
        ? 2
        : norm(`${e.keywords}${translateText(e.keywords)}${sectionLabel(e.section)}`).includes(q)
          ? 1
          : 0
    return { e, score }
  })
  return scored
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map(x => x.e)
}
