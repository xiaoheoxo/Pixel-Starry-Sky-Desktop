import { ENGINE_ORDER } from './engines'
export type ExtensionKind = 'plugin' | 'mcp' | 'cli' | 'skill'
export type ExtensionScope = { kind: 'global' } | { kind: 'project'; path: string }
/** 扩展适用的引擎；Antigravity 只接 MCP 连接器（技能没有可指定的目录，docs/antigravity-engine.md §12） */
export type ExtensionEngine = 'claude' | 'codex' | 'pixel' | 'antigravity' | 'omp'
export interface McpConfig {
  type: 'stdio' | 'http' | 'sse'
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
}
/** Dot 的工具由 ChatGPT 管理，不接收应用传给本地引擎的 MCP。 */
export const MCP_ENGINES: readonly ExtensionEngine[] = ENGINE_ORDER.filter(id => id !== 'dot')
export function supportsMcpTransport(engine: ExtensionEngine, type: McpConfig['type']): boolean {
  return engine !== 'codex' || type !== 'sse'
}
export interface ExtensionComponent {
  kind: ExtensionKind
  name: string
  description: string
  path?: string
  mcp?: McpConfig
  invocable?: boolean
}
/** 插件自带的钩子：只展示，由 Claude Code 自己在对应事件执行 */
export interface ExtensionHook {
  event: string
  /** 匹配条件（工具名、会话来源等）；没写表示该事件每次都触发 */
  matcher: string
  type: string
  /** command 类型是命令行，http 是地址，prompt / agent 是提示词 */
  command: string
  timeout?: number
}
export interface ExtensionCheck {
  status: 'connected' | 'ready' | 'error' | 'auth'
  message: string
  tools?: Array<{ name: string; description: string }>
  at: number
}
export interface ExtensionEntry {
  engines?: ExtensionEngine[]
  id: string
  kind: ExtensionKind
  name: string
  description: string
  scope: ExtensionScope
  enabled: boolean
  origin: 'managed' | 'native'
  source: { kind: 'local' | 'git' | 'created' | 'native'; location: string; subdir?: string; revision?: string }
  path?: string
  version?: string
  components: ExtensionComponent[]
  /** 插件自带钩子，每次读取状态时现读（不落盘）；不是插件或没有时为空 */
  hooks?: ExtensionHook[]
  mcp?: McpConfig
  command?: string
  args?: string[]
  digest?: string
  sourceDigest?: string
  edited?: boolean
  revision?: number
  check?: ExtensionCheck
  error?: string
}
/** 技能文件夹里能放进扩展包的文件（提交到市场用，docs/ui/feature-gaps-batch4.md §4）：只带 .md，别的列在 skipped */
export interface ExtensionSkillFiles {
  /** 相对技能文件夹、用 / 分隔 */
  files: Array<{ path: string; text: string }>
  skipped: string[]
}
export interface ExtensionState {
  entries: ExtensionEntry[]
  warnings: string[]
  revision: number
  secretsPersistent: boolean
}
export interface ExtensionInput {
  engines?: ExtensionEngine[]
  id?: string
  kind: ExtensionKind
  name: string
  description?: string
  scope: ExtensionScope
  enabled?: boolean
  mcp?: McpConfig
  command?: string
  args?: string[]
  text?: string
  expectedVersion?: string
}
export interface ExtensionImport {
  engines?: ExtensionEngine[]
  kind: 'plugin' | 'skill'
  source: 'local' | 'git'
  location: string
  subdir?: string
  scope: ExtensionScope
  name?: string
}
/**
 * 应用传给 Codex 的 MCP 服务器名的后缀：-c 的配置会和用户 config.toml 里的同名服务合并，一个 stdio 一个 HTTP 时
 * Codex 整份配置都加载不了、会话开不起来，所以不能和用户的重名。名字里也只能有 Codex 认的字符；上报时引擎去掉后缀
 */
export const CODEX_MCP_SUFFIX = '_pixelsky'
export const codexMcpName = (name: string): string => name.replace(/[^A-Za-z0-9_-]/g, '_') + CODEX_MCP_SUFFIX

export interface ExtensionLaunch {
  codexConfig?: Record<string, unknown>
  /** 只加进引擎进程环境的变量（MCP 凭据），配置里按名字引用，不进命令行 */
  env?: Record<string, string>
  skillRoots?: string[]
  key: string
  pluginDirs: string[]
  mcpFile?: string
  /** 不用逐次审批的工具（Claude 的 permissions.allow 规则），例如只读的对话历史 MCP */
  allowTools?: string[]
  pathDirs: string[]
  /** 走会话参数的 MCP（Antigravity 的 session/new mcpServers）：own 是应用自己的只读服务（免审批） */
  acpMcp?: Array<McpConfig & { name: string; own?: boolean }>
  /** 应用自己的本机工具服务（频道、对话历史、查看其他会话），oh-my-pi 用扩展注册成普通工具（omp/tools-ext.ts） */
  ownTools?: Array<{ name: string; url: string; token: string }>
  /**
   * 只用项目自己的 MCP 配置、不带用户级的（队友派来的活，docs/multica-learn.md §8、§11.4）：
   * Claude 加 --strict-mcp-config 并只带项目的 .mcp.json；Codex 清空 mcp_servers（再加上面给的）
   */
  strictMcp?: boolean
  dispose?: () => void
}
export interface SkillCommand {
  invocation?: 'slash' | 'skill'
  path?: string
  name: string
  description: string
  source: 'engine' | 'configured'
  /** Claude initialize 的原生标记；不能仅凭命令名称判定，用户技能可能同名。 */
  builtin?: boolean
}

// 从本机其他软件导入（apps/desktop/src/main/extensions/import-apps.ts，docs/ui/extension-remaining-plan.md §H）
export const IMPORT_APPS = [
  'claude-code',
  'claude-desktop',
  'cursor',
  'codex',
  'antigravity',
  'grok',
  'vscode',
  'windsurf',
] as const
export type ImportApp = (typeof IMPORT_APPS)[number]

export const IMPORT_APP_NAMES: Record<ImportApp, string> = {
  'claude-code': 'Claude Code',
  'claude-desktop': 'Claude Desktop',
  cursor: 'Cursor',
  codex: 'Codex',
  antigravity: 'Antigravity',
  grok: 'Grok',
  vscode: 'VS Code',
  windsurf: 'Windsurf',
}

/** 界面上的一项：密钥只给名字 */
export interface ImportItem {
  key: string
  kind: 'mcp' | 'skill'
  name: string
  /** 命令行 / 地址 / 技能目录 */
  detail: string
  secrets: string[]
  /** 来自项目里的配置（.mcp.json、.cursor/mcp.json…） */
  project: boolean
  /** 有导入后要自己填的值（VS Code 的 ${input:…}） */
  needsInput: boolean
  /** 插件配置里已有同名的（界面默认不勾，导入时自动改名） */
  exists?: boolean
}
export interface ImportAppScan {
  app: ImportApp
  name: string
  /** 读的位置（给人看的） */
  places: string[]
  items: ImportItem[]
  errors: string[]
}
