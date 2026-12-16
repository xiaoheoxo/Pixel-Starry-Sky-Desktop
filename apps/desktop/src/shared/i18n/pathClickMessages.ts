// 对话里的路径：单击打开、双击在文件夹中显示（docs/ui/path-click.md）
export const pathClickMessages = {
  'path.hint': { zh: '单击打开 · 双击在文件夹中显示', en: 'Click to open · double-click to show in folder' },
  'path.hintDiff': {
    zh: '单击展开对比 · 双击在文件夹中显示',
    en: 'Click to expand diff · double-click to show in folder',
  },
  'path.hintRemote': { zh: '单击打开', en: 'Click to open' },
  // 回复里的链接指向文件夹、项目外的路径（docs/ui/path-click.md）
  'path.hintFolder': {
    zh: '单击在文件树中显示 · 双击在文件夹中显示',
    en: 'Click to show in file tree · double-click to show in folder',
  },
  'path.hintFolderRemote': { zh: '单击在文件树中显示', en: 'Click to show in file tree' },
  'path.hintOutside': {
    zh: '不在项目里 · 单击在文件夹中显示',
    en: 'Outside the project · click to show in folder',
  },
  'path.revealRemote': {
    zh: '远程机器上的文件不能在本机文件夹中显示',
    en: 'Files on a remote machine cannot be shown in a local folder',
  },
  'path.revealDemo': { zh: '演示模式不能打开文件夹', en: 'Demo mode cannot open folders' },
  'path.revealFailed': { zh: '无法在文件夹中显示：{reason}', en: 'Cannot show in folder: {reason}' },
  // 点对话里的文件用什么打开（docs/ui/panel-close-open-with.md ①）
  'path.openSetting': { zh: '点对话里的文件', en: 'Clicking files in chat' },
  'path.openSettingHint': {
    zh: '按类型：视频、音频、文档、压缩包交给电脑上的程序，代码和图片在侧栏；选「电脑上的程序」时代码用外部编辑器。.exe 这类能运行的文件、远端机器上的文件始终在侧栏',
    en: 'By type: videos, audio, documents and archives open in your computer’s apps; code and images stay in the side panel. With “Computer app”, code opens in the external editor. Runnable files (.exe…) and remote files always open in the side panel',
  },
  'path.openPanel': { zh: '侧栏打开', en: 'Side panel' },
  'path.openSystem': { zh: '电脑上的程序', en: 'Computer app' },
  'path.openType': { zh: '按类型', en: 'By type' },
  'path.openFallback': {
    zh: '没能用电脑上的程序打开（{reason}），改在侧栏打开',
    en: 'Couldn’t open with a computer app ({reason}); opened in the side panel',
  },
  'path.groupConversation': { zh: '对话', en: 'Conversation' },
  'path.shortcutReveal': { zh: '在文件夹中显示（路径上）', en: 'Show path in folder (on a path)' },
} as const
