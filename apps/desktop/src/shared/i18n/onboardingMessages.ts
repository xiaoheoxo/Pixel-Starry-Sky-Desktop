// 新手指导（renderer features/onboarding，docs/ui/onboarding-guide.md）和「新任务打开在」设置
export const onboardingMessages = {
  // ---- 平台登录（第 3 步，沿用原来欢迎页的浏览器授权流程）----
  'onboarding.signInBrowser': { zh: '在浏览器里登录', en: 'Sign in with browser' },
  'onboarding.noAccount': { zh: '还没有账号？', en: 'No account yet?' },
  'onboarding.register': { zh: '注册', en: 'Sign up' },
  'onboarding.waitSub': {
    zh: '确认浏览器里的核对码和下面一致，再点「授权」。',
    en: 'Check that the code in your browser matches the one below, then click Authorize.',
  },
  'onboarding.codeLabel': { zh: '核对码', en: 'Verification code' },
  'onboarding.waiting': { zh: '等待授权', en: 'Waiting for authorization' },
  'onboarding.reopen': { zh: '重新打开浏览器', en: 'Open browser again' },
  'onboarding.copyLink': { zh: '复制登录链接', en: 'Copy sign-in link' },
  'onboarding.copied': { zh: '已复制', en: 'Copied' },
  'onboarding.balance': { zh: '余额 {amount}', en: 'Balance {amount}' },
  'onboarding.timeoutTitle': { zh: '登录超时了', en: 'Sign-in timed out' },
  'onboarding.timeoutBody': { zh: '5 分钟内没有收到授权。', en: 'No authorization was received within 5 minutes.' },
  'onboarding.deniedTitle': { zh: '没有授权', en: 'Not authorized' },
  'onboarding.deniedBody': { zh: '你在浏览器里取消了登录。', en: 'You cancelled sign-in in the browser.' },
  'onboarding.networkTitle': { zh: '连不上登录服务', en: 'Can’t reach the sign-in service' },
  'onboarding.networkBody': { zh: '检查网络或代理后重试。', en: 'Check your network or proxy and try again.' },
  'onboarding.failedTitle': { zh: '登录没成功', en: 'Sign-in didn’t complete' },
  'onboarding.retry': { zh: '重试', en: 'Try again' },

  // ---- 外框 ----
  'onboarding.guide.step': { zh: '第 {n} / {total} 步', en: 'Step {n} of {total}' },
  'onboarding.guide.language': { zh: '界面语言', en: 'Language' },
  'onboarding.guide.later': { zh: '稍后再设置', en: 'Set up later' },
  'onboarding.guide.back': { zh: '上一步', en: 'Back' },
  'onboarding.guide.next': { zh: '继续', en: 'Continue' },
  'onboarding.guide.finish': { zh: '开始使用', en: 'Get started' },

  // ---- 1 打开方式 ----
  'onboarding.guide.welcome': { zh: '欢迎使用像素星空', en: 'Welcome to Pixel Starry Sky' },
  'onboarding.guide.viewTitle': { zh: '你想怎么和 AI 一起写代码？', en: 'How do you want to work with AI?' },
  'onboarding.guide.viewSub': { zh: '选新任务默认在哪里打开。', en: 'Choose where new tasks open.' },
  'onboarding.guide.recommended': { zh: '推荐', en: 'Recommended' },
  'onboarding.guide.chatDesc': {
    zh: '回复、改动、审批都显示成卡片，能排队、插话、回退到某一轮。',
    en: 'Replies, edits and approvals show as cards. Queue messages, steer mid-turn, or rewind to any turn.',
  },
  'onboarding.guide.terminalDesc': {
    zh: '直接打开各引擎自己的命令行界面，和在终端里用一样。',
    en: 'Opens each engine’s own CLI, exactly as in your terminal.',
  },
  'onboarding.guide.terminalNote': {
    zh: 'Codex、oh-my-pi 的新对话照旧用输入框，聊过一轮后再切。',
    en: 'New Codex and oh-my-pi chats still start in the chat view; switch after the first turn.',
  },
  'onboarding.guide.viewNote': {
    zh: '不是定死的：每个会话都能在「⋯ › 界面 / 终端」里切换，默认值在「设置 › 对话」里改。',
    en: 'Not permanent: switch any conversation from ⋯ › Chat / Terminal, and change the default in Settings › Chat.',
  },
  'onboarding.guide.demoAsk': { zh: '给 fetchUser 加上失败重试', en: 'Add retry to fetchUser' },
  'onboarding.guide.demoEdited': { zh: '改了', en: 'Edited' },
  'onboarding.guide.demoDone': { zh: '请求失败时最多重试 3 次。', en: 'Failed requests now retry up to 3 times.' },
  'onboarding.guide.demoFollow': { zh: '接着说点什么…', en: 'Ask a follow-up…' },

  // ---- 2 默认引擎和权限 ----
  'onboarding.guide.engineTitle': { zh: '选默认引擎', en: 'Pick your default engine' },
  'onboarding.guide.engineSub': {
    zh: '新任务交给谁来做。在这台电脑上找到了这些：',
    en: 'Who handles new tasks. Here’s what we found on this computer:',
  },
  'onboarding.guide.installed': { zh: '已安装 · {version}', en: 'Installed · {version}' },
  'onboarding.guide.installedNoVersion': { zh: '已安装', en: 'Installed' },
  'onboarding.guide.signedOut': { zh: '没登录', en: 'Not signed in' },
  'onboarding.guide.builtIn': { zh: '自带，不用安装', en: 'Built in, nothing to install' },
  'onboarding.guide.missing': { zh: '没找到 · 点开看安装', en: 'Not found · click to install' },
  'onboarding.guide.missingTitle': { zh: '{name} 还没装', en: '{name} isn’t installed' },
  'onboarding.guide.install': { zh: '安装', en: 'Install' },
  'onboarding.guide.installing': { zh: '正在安装…', en: 'Installing…' },
  'onboarding.guide.installFailed': { zh: '没装上：{p0}', en: 'Install failed: {p0}' },
  'onboarding.guide.permTitle': { zh: 'AI 动手前要不要先问你', en: 'Should AI ask before acting?' },
  'onboarding.guide.fullWarn': {
    zh: '完全放行时 AI 会直接运行命令、改文件，有的引擎还会跳过沙箱。只在你信任的项目里用；输入框上方会一直提示。',
    en: 'With full access, AI runs commands and edits files without asking, and some engines skip their sandbox. Use it only in projects you trust; a banner stays above the composer.',
  },
  'onboarding.guide.engineNote': {
    zh: '每个引擎、每个会话都能单独改，在「设置 › 本机引擎」里。没装的引擎随时可以装，装好会自动出现。',
    en: 'Each engine and conversation can be changed separately in Settings › Engines. Install missing engines any time and they show up automatically.',
  },

  // ---- 3 模型来源 ----
  'onboarding.guide.sourceTitle': { zh: '模型用谁的？', en: 'Where do models come from?' },
  'onboarding.guide.sourceSub': {
    zh: '引擎要连到模型才能干活。三种方式可以同时用，先选新任务最常用的。',
    en: 'Engines need a model to work. You can use all three; pick the one new tasks use most.',
  },
  'onboarding.guide.ownTitle': { zh: '用引擎自己的登录', en: 'Engine’s own sign-in' },
  'onboarding.guide.ownDesc': {
    zh: '已经在 Claude Code、Codex 里登录过就直接能用。',
    en: 'Works right away if you’re signed in to Claude Code or Codex.',
  },
  'onboarding.guide.chipClaude': { zh: 'Claude 订阅', en: 'Claude plan' },
  'onboarding.guide.chipChatgpt': { zh: 'ChatGPT 订阅', en: 'ChatGPT plan' },
  'onboarding.guide.chipGoogle': { zh: 'Google 账号', en: 'Google account' },
  'onboarding.guide.platformTitle': { zh: '像素星空平台', en: 'Pixel Starry Sky platform' },
  'onboarding.guide.platformDesc': {
    zh: '登录像素星空账号，一个余额用各家模型，不用自己办订阅。',
    en: 'Sign in to use models from every vendor with one balance — no separate plans.',
  },
  'onboarding.guide.chipBalance': { zh: '按余额扣费', en: 'Pay from balance' },
  'onboarding.guide.customTitle': { zh: '自定义接口', en: 'Custom API' },
  'onboarding.guide.customDesc': {
    zh: '填自己的接口地址和 Key，适合公司内网或中转。',
    en: 'Use your own endpoint and key — for company networks or relays.',
  },
  'onboarding.guide.chipCompatible': { zh: 'OpenAI 兼容', en: 'OpenAI-compatible' },
  'onboarding.guide.chipRelay': { zh: '中转', en: 'Relay' },
  'onboarding.guide.ownSignedIn': { zh: '{name}：已登录', en: '{name}: signed in' },
  'onboarding.guide.ownSignedInPlan': { zh: '{name}：已登录（{plan}）', en: '{name}: signed in ({plan})' },
  'onboarding.guide.ownSignedOut': {
    zh: '{name}：没登录，用的时候会提示你登录。',
    en: '{name}: not signed in — you’ll be asked when you use it.',
  },
  'onboarding.guide.ownNone': {
    zh: '没找到 Claude Code 或 Codex。可以用 Pixel 引擎配合平台或自定义接口。',
    en: 'Claude Code and Codex weren’t found. Use the Pixel engine with the platform or a custom API.',
  },
  'onboarding.guide.ready': { zh: '可以直接用', en: 'Ready to use' },
  'onboarding.guide.platformSignIn': { zh: '登录像素星空账号', en: 'Sign in to Pixel Starry Sky' },
  'onboarding.guide.platformSignInDesc': {
    zh: '会在浏览器里打开授权页，授权完自动回来。',
    en: 'An authorization page opens in your browser and returns here when done.',
  },
  'onboarding.guide.signedInAs': { zh: '已登录：{email}', en: 'Signed in: {email}' },
  'onboarding.guide.signedIn': { zh: '登录好了', en: 'Signed in' },
  'onboarding.guide.cancel': { zh: '取消', en: 'Cancel' },
  'onboarding.guide.customLater': { zh: '接口稍后在设置里填', en: 'Add the endpoint in Settings' },
  'onboarding.guide.customLaterDesc': {
    zh: '走完指导会打开「设置 › 模型通道」，填好地址、Key 和模型就能选。',
    en: 'When you finish, Settings › Model channels opens so you can add the URL, key and models.',
  },

  // ---- 4 第一个项目 ----
  'onboarding.guide.projectTitle': { zh: '打开第一个项目', en: 'Open your first project' },
  'onboarding.guide.projectSub': {
    zh: '选一个代码文件夹，AI 就在这里面干活。也可以先跳过，之后从左边栏打开。',
    en: 'Choose a code folder for AI to work in. You can skip this and open one from the sidebar later.',
  },
  'onboarding.guide.drop': { zh: '把文件夹拖到这里，或者', en: 'Drop a folder here, or' },
  'onboarding.guide.pickFolder': { zh: '选择文件夹…', en: 'Choose folder…' },
  'onboarding.guide.change': { zh: '换一个…', en: 'Change…' },
  'onboarding.guide.found': { zh: '在这台电脑上还找到了这些', en: 'Also found on this computer' },
  'onboarding.guide.resumeNote': {
    zh: '打开后能在输入框的「接着之前的会话」里，把 Claude Code / Codex 以前的对话接过来继续。',
    en: 'After opening, use “Resume a previous session” in the composer to continue earlier Claude Code / Codex chats.',
  },

  // ---- 5 外观 ----
  'onboarding.guide.lookTitle': { zh: '挑一个顺眼的样子', en: 'Pick a look' },
  'onboarding.guide.lookSub': {
    zh: '外观随时能在「设置 › 外观」里改。',
    en: 'Change it any time in Settings › Appearance.',
  },
  'onboarding.guide.light': { zh: '浅色', en: 'Light' },
  'onboarding.guide.dark': { zh: '深色', en: 'Dark' },
  'onboarding.guide.system': { zh: '跟随系统', en: 'System' },
  'onboarding.guide.default': { zh: '默认', en: 'Default' },
  'onboarding.guide.accent': { zh: '强调色', en: 'Accent color' },
  'onboarding.guide.summary': { zh: '就这些，确认一下', en: 'Here’s what you picked' },
  'onboarding.guide.sumView': { zh: '新任务打开在', en: 'New tasks open in' },
  'onboarding.guide.sumEngine': { zh: '默认引擎', en: 'Default engine' },
  'onboarding.guide.sumPermission': { zh: '动手前', en: 'Before acting' },
  'onboarding.guide.sumSource': { zh: '模型', en: 'Models' },
  'onboarding.guide.sumProject': { zh: '项目', en: 'Project' },
  'onboarding.guide.sumLook': { zh: '外观', en: 'Look' },
  'onboarding.guide.noProject': { zh: '先不打开', en: 'Not yet' },

  // ---- 设置里重新打开 ----
  'onboarding.guide.settingTitle': { zh: '新手指导', en: 'Getting started guide' },
  'onboarding.guide.settingDesc': {
    zh: '把第一次打开时的设置向导再走一遍。',
    en: 'Walk through the first-run setup again.',
  },
  'onboarding.guide.reopen': { zh: '重新打开', en: 'Open again' },
  'onboarding.guide.searchKeywords': {
    zh: '新手 指导 引导 向导 欢迎 入门 第一次 onboarding guide welcome setup',
    en: 'onboarding guide welcome setup getting started first run',
  },

  // ---- 新任务打开在（设置 › 对话）----
  'newTaskView.title': { zh: '新任务打开在', en: 'Open new tasks in' },
  'newTaskView.hint': {
    zh: '选终端时，「新建任务」直接在终端里打开引擎自己的界面。Codex、oh-my-pi 的新对话和远程机器上的照旧用输入框。',
    en: 'With Terminal, New task opens the engine’s own CLI right away. New Codex and oh-my-pi chats and remote machines still use the composer.',
  },
  'newTaskView.chat': { zh: '对话界面', en: 'Chat' },
  'newTaskView.terminal': { zh: '终端', en: 'Terminal' },
  'newTaskView.failed': { zh: '没能在终端里打开：{p0}', en: 'Couldn’t open in the terminal: {p0}' },
  'newTaskView.searchKeywords': {
    zh: '新任务 终端 对话 打开 默认 命令行 tui terminal chat new task open default',
    en: 'new task terminal chat open default cli tui',
  },
} as const
