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
  'onboarding.guide.steps': { zh: '步骤', en: 'Steps' },
  'onboarding.guide.stepView': { zh: '打开方式', en: 'View' },
  'onboarding.guide.stepEngine': { zh: '引擎', en: 'Engine' },
  'onboarding.guide.stepSource': { zh: '模型', en: 'Models' },
  'onboarding.guide.stepProject': { zh: '项目', en: 'Project' },
  'onboarding.guide.stepStart': { zh: '开始', en: 'Start' },
  'onboarding.guide.stepNotReady': { zh: '这一步还没准备好', en: 'This step isn’t ready yet' },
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
  'onboarding.guide.whatClaude': {
    zh: 'Anthropic 出的 · 用 Claude 订阅或接口',
    en: 'By Anthropic · Claude plan or API',
  },
  'onboarding.guide.whatCodex': { zh: 'OpenAI 出的 · 用 ChatGPT 订阅或接口', en: 'By OpenAI · ChatGPT plan or API' },
  'onboarding.guide.whatPixel': {
    zh: '自带 · 配平台账号或自定义接口用',
    en: 'Built in · works with the platform or a custom API',
  },
  'onboarding.guide.whatOmp': { zh: '开源命令行 · 模型自己配', en: 'Open-source CLI · bring your own models' },
  'onboarding.guide.whatAntigravity': {
    zh: 'Google 出的 · 用 Google 账号或 Gemini Key',
    en: 'By Google · Google account or Gemini key',
  },
  'onboarding.guide.stSignedIn': { zh: '已登录', en: 'Signed in' },
  'onboarding.guide.stInstalled': { zh: '已安装', en: 'Installed' },
  'onboarding.guide.stSignedOut': { zh: '装了，还没登录', en: 'Installed, not signed in' },
  'onboarding.guide.stMissing': { zh: '没装 · 点开安装', en: 'Not installed · click to install' },
  'onboarding.guide.noneReady': {
    zh: '都还没登录也没关系：下一步选模型来源时可以当场登录。',
    en: 'Not signed in anywhere yet? That’s fine — you can sign in on the next step.',
  },
  'onboarding.guide.builtIn': { zh: '自带，不用安装', en: 'Built in, nothing to install' },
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
  'onboarding.guide.sourceTitleFor': { zh: '给 {name} 用谁的模型？', en: 'Which models should {name} use?' },
  'onboarding.guide.sourceSub': {
    zh: '引擎要连到模型才能干活。三种方式可以同时用，每种下面写着现在能不能用。',
    en: 'Engines need a model to work. You can use all three; each one shows whether it works right now.',
  },
  'onboarding.guide.usable': { zh: '现在就能用', en: 'Ready now' },
  'onboarding.guide.needEngine': { zh: '{name} 现在用不了', en: '{name} can’t run right now' },
  'onboarding.guide.needLogin': { zh: '要先登录 {name}', en: 'Sign in to {name} first' },
  'onboarding.guide.needSelf': { zh: '{name} 没有自己的登录', en: '{name} has no sign-in of its own' },
  'onboarding.guide.needSignin': { zh: '要先登录平台账号', en: 'Sign in to the platform first' },
  'onboarding.guide.needEmpty': { zh: '要先添加一个接口', en: 'Add an endpoint first' },
  'onboarding.guide.needProtocol': { zh: '有接口，但 {name} 用不了', en: 'Endpoints exist, but {name} can’t use them' },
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
  'onboarding.guide.ready': { zh: '可以直接用', en: 'Ready to use' },
  'onboarding.guide.platformSignIn': { zh: '登录像素星空账号', en: 'Sign in to Pixel Starry Sky' },
  'onboarding.guide.platformSignInDesc': {
    zh: '会在浏览器里打开授权页，授权完自动回来。',
    en: 'An authorization page opens in your browser and returns here when done.',
  },
  'onboarding.guide.signedInAs': { zh: '已登录：{email}', en: 'Signed in: {email}' },
  'onboarding.guide.signedIn': { zh: '登录好了', en: 'Signed in' },
  'onboarding.guide.cancel': { zh: '取消', en: 'Cancel' },
  'onboarding.guide.ownConfigured': { zh: '{name}：已经配好', en: '{name}: configured' },
  'onboarding.guide.ownOkDesc': { zh: '新任务直接用它的额度。', en: 'New tasks use its quota directly.' },
  'onboarding.guide.loginTitle': { zh: '{name} 还没登录', en: '{name} isn’t signed in' },
  'onboarding.guide.loginDesc': {
    zh: '点右边当场登录，登录好这一项会变绿。也可以先跳过，发第一条消息时再登录。',
    en: 'Sign in right here and this turns green. Or skip it and sign in when you send your first message.',
  },
  'onboarding.guide.loginButton': { zh: '登录 {name}', en: 'Sign in to {name}' },
  'onboarding.guide.selfDesc': {
    zh: '它用平台账号或自定义接口，选一个：',
    en: 'It works with the platform or a custom API — pick one:',
  },
  'onboarding.guide.usePlatform': { zh: '用平台', en: 'Use the platform' },
  'onboarding.guide.useCustom': { zh: '用自定义接口', en: 'Use a custom API' },
  'onboarding.guide.engineBadDesc': {
    zh: '回上一步换一个引擎，或者先把它装好。',
    en: 'Go back and pick another engine, or install this one first.',
  },
  'onboarding.guide.customAddTitle': { zh: '添加一个接口', en: 'Add an endpoint' },
  'onboarding.guide.customAddDesc': {
    zh: '看接口地址长什么样，选对应的协议（{name} 只认 {protocols} 协议）：',
    en: 'Match the protocol to what the URL looks like ({name} only speaks {protocols}):',
  },
  'onboarding.guide.hintChat': {
    zh: '地址以 /v1 结尾，多数中转站和本地 router',
    en: 'URL ends in /v1 — most relays and local routers',
  },
  'onboarding.guide.hintAnthropic': {
    zh: '地址以 /anthropic 结尾，或 Anthropic 官方',
    en: 'URL ends in /anthropic, or Anthropic itself',
  },
  'onboarding.guide.hintGemini': {
    zh: 'Google AI Studio，或带 /v1beta 的 Gemini 中转',
    en: 'Google AI Studio, or a Gemini relay with /v1beta',
  },
  'onboarding.guide.customAddNow': { zh: '现在添加接口', en: 'Add endpoint now' },
  'onboarding.guide.customAddAnother': { zh: '再加一个接口', en: 'Add another endpoint' },
  'onboarding.guide.customOkTitle': { zh: '{name} · {protocol} · {n} 个模型', en: '{name} · {protocol} · {n} models' },
  'onboarding.guide.customOkDesc': {
    zh: '新任务用这个接口。再加接口、改模型在「设置 › 模型通道」。',
    en: 'New tasks use this endpoint. Add more or edit models in Settings › Model channels.',
  },
  'onboarding.guide.customMismatchTitle': {
    zh: '{provider} 是 {protocol} 协议，{name} 用不了',
    en: '{provider} speaks {protocol}, which {name} can’t use',
  },
  'onboarding.guide.customMismatchDesc': {
    zh: '{name} 只认 {protocols} 协议的接口。',
    en: '{name} only works with {protocols} endpoints.',
  },
  'onboarding.guide.customMismatchEngines': {
    zh: '能用它的引擎：{engines}。',
    en: 'Engines that can use it: {engines}.',
  },
  'onboarding.guide.customSwitchEngine': { zh: '默认引擎改成 {name}', en: 'Make {name} the default engine' },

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

  // ---- 5 开始 ----
  'onboarding.guide.finalReadyTitle': { zh: '都准备好了，可以开始', en: 'All set — ready to start' },
  'onboarding.guide.finalReadySub': {
    zh: '下面是你的选择，随时能在设置里改。',
    en: 'Here’s what you picked. Change any of it in Settings.',
  },
  'onboarding.guide.finalPendingTitle': { zh: '还差一项，也可以先开始', en: 'One thing left — or start anyway' },
  'onboarding.guide.finalPendingSub': {
    zh: '标黄的那一项没准备好：现在去解决，或者先开始，发第一条消息时会再提示。',
    en: 'The highlighted item isn’t ready. Fix it now, or start and you’ll be reminded on your first message.',
  },
  'onboarding.guide.sumView': { zh: '新任务打开在', en: 'New tasks open in' },
  'onboarding.guide.sumEngine': { zh: '默认引擎', en: 'Default engine' },
  'onboarding.guide.sumSource': { zh: '模型', en: 'Models' },
  'onboarding.guide.sumProject': { zh: '项目', en: 'Project' },
  'onboarding.guide.noProject': { zh: '先不打开，之后从左边栏打开', en: 'Not yet — open one from the sidebar later' },
  'onboarding.guide.rowEdit': { zh: '改', en: 'Change' },
  'onboarding.guide.rowFix': { zh: '去解决', en: 'Fix' },
  'onboarding.guide.rowPick': { zh: '去选', en: 'Choose' },
  'onboarding.guide.starterTitle': {
    zh: '先试一个任务（点一个，开始后会填进输入框，不会自动发）',
    en: 'Try a first task (pick one — it’s placed in the composer, not sent)',
  },
  'onboarding.guide.starter1': {
    zh: '这个项目是做什么的？带我过一遍目录结构',
    en: 'What does this project do? Walk me through its layout.',
  },
  'onboarding.guide.starter2': {
    zh: '找一个小问题修掉，改完告诉我改了哪些地方',
    en: 'Find one small problem, fix it, and tell me what you changed.',
  },
  'onboarding.guide.starter3': {
    zh: '给 README 补上「怎么在本地跑起来」',
    en: 'Add a “how to run locally” section to the README.',
  },
  'onboarding.guide.starterNeedProject': {
    zh: '还没选项目：选一个文件夹后，这里会给三个可以直接试的任务。',
    en: 'No project yet: choose a folder and three ready-to-try tasks appear here.',
  },
  'onboarding.guide.lookLabel': { zh: '外观', en: 'Look' },
  'onboarding.guide.lookLater': { zh: '之后在「设置 › 外观」里改', en: 'Change it later in Settings › Appearance' },
  'onboarding.guide.light': { zh: '浅色', en: 'Light' },
  'onboarding.guide.dark': { zh: '深色', en: 'Dark' },
  'onboarding.guide.system': { zh: '跟随系统', en: 'System' },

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
  // ---- 第一次进工作台的分步引导（docs/ui/feature-gaps-batch4.md §2）----
  'onboarding.tour.label': { zh: '工作台引导', en: 'Workbench tour' },
  'onboarding.tour.progress': { zh: '{p0} / {p1}', en: '{p0} / {p1}' },
  'onboarding.tour.skip': { zh: '跳过', en: 'Skip' },
  'onboarding.tour.next': { zh: '下一步', en: 'Next' },
  'onboarding.tour.done': { zh: '完成', en: 'Done' },
  'onboarding.tour.reopen': { zh: '重看工作台引导', en: 'Replay workbench tour' },
  'onboarding.tour.composer.title': { zh: '说要做什么', en: 'Say what to do' },
  'onboarding.tour.composer.body': {
    zh: '在这里写要做的事，Enter 发送；可以拖图片、文件进来，@ 引用文件。',
    en: 'Describe the task here and press Enter to send. Drop in images or files, or use @ to mention a file.',
  },
  'onboarding.tour.model.title': { zh: '选模型和额度来源', en: 'Model and billing' },
  'onboarding.tour.model.body': {
    zh: '在这里换模型；用自己的账号还是像素星空的额度也在这个菜单里。',
    en: 'Switch models here. This menu also picks whether to use your own account or PixelSky credits.',
  },
  'onboarding.tour.isolated.title': { zh: '独立副本', en: 'Separate copy' },
  'onboarding.tour.isolated.body': {
    zh: '开着时先建一个 Git 副本，AI 在副本里改，不碰你正在用的文件夹。',
    en: 'When on, a Git copy is made first and the AI works there, leaving your working folder untouched.',
  },
  'onboarding.tour.panel.title': { zh: '右栏', en: 'Side panel' },
  'onboarding.tour.panel.body': {
    zh: '文件、Git 改动、内置浏览器都在右栏，边聊边看 AI 改了什么。',
    en: 'Files, Git changes and the built-in browser live in the side panel, so you can follow what the AI changes.',
  },
  'onboarding.tour.palette.title': { zh: '命令面板', en: 'Command palette' },
  'onboarding.tour.palette.body': {
    zh: '按 {p0} 打开命令面板，所有操作都能搜到，包括重看这个引导。',
    en: 'Press {p0} to open the command palette. Every action is searchable there, including this tour.',
  },
} as const
