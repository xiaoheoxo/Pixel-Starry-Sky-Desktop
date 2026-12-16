// 对话里点文件「用电脑上的程序打开」能放行哪些文件（docs/ui/panel-close-open-with.md §4）：
// 只认白名单里的扩展名，能直接运行的（.exe .bat .cmd .ps1 .js .py …）一个都不在里面，守 D129。
// 主进程打开前按同一张表再查一遍，不信界面传来的

export type SystemOpenKind = 'media' | 'document' | 'archive' | 'image'

const KINDS: Record<SystemOpenKind, readonly string[]> = {
  media: [
    'mp4',
    'mov',
    'mkv',
    'avi',
    'webm',
    'wmv',
    'flv',
    'm4v',
    'mp3',
    'wav',
    'flac',
    'ogg',
    'oga',
    'm4a',
    'aac',
    'opus',
    'wma',
  ],
  document: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf'],
  archive: ['zip', '7z', 'rar', 'tar', 'gz', 'tgz', 'bz2', 'xz'],
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'ico', 'psd'],
}
const BY_EXT = new Map<string, SystemOpenKind>(
  (Object.keys(KINDS) as SystemOpenKind[]).flatMap(kind => KINDS[kind].map(ext => [ext, kind] as const)),
)

/** 能交给系统默认程序打开时是哪一类；不在白名单里（代码、文本、能运行的文件）是 null */
export function systemOpenKind(path: string): SystemOpenKind | null {
  const name = path.replaceAll('\\', '/').split('/').pop() ?? ''
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return null
  return BY_EXT.get(name.slice(dot + 1).toLowerCase()) ?? null
}

/** 点对话里的文件：侧栏打开 / 电脑上的程序 / 按类型（默认） */
export type ChatFileOpen = 'panel' | 'system' | 'type'

export const parseChatFileOpen = (value: unknown): ChatFileOpen =>
  value === 'panel' || value === 'system' ? value : 'type'

/**
 * 这次点击怎么打开：
 * - panel：照旧在右侧打开；
 * - default：交给系统默认程序（只有白名单里的）；
 * - editor：代码、文本用外部编辑器（「电脑上的程序」时），不经系统默认程序，不会被执行。
 * 「按类型」只把视频、音频、文档、压缩包交给电脑，图片和代码留在侧栏（侧栏本来就能看）
 */
export function chatFileTarget(mode: ChatFileOpen, path: string, remote: boolean): 'panel' | 'default' | 'editor' {
  if (remote || mode === 'panel') return 'panel'
  const kind = systemOpenKind(path)
  if (mode === 'system') return kind ? 'default' : 'editor'
  return kind && kind !== 'image' ? 'default' : 'panel'
}
