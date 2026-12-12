import type { AlwaysScope } from './base'
import type { CommandWrapper, FileChange } from './item'

export interface QuestionOption {
  label: string
  description: string
}

export interface Question {
  allowOther?: boolean
  secret?: boolean
  id?: string
  question: string
  header: string
  options: QuestionOption[]
  multiSelect: boolean
}

export interface ApprovalRequest {
  formSchema?: unknown
  /** 原生请求限制；省略时兼容既有 Claude 决策。 */
  canAllow?: boolean
  canDeny?: boolean
  /** 可切换为本会话完全放行；与只允许同类操作的 alwaysScopes 区分。 */
  canAllowAll?: boolean
  requestId: string
  /** 对应的工具条目（如果有） */
  itemId: string | null
  kind: 'command' | 'file_change' | 'tool' | 'question' | 'plan'
  /** 卡片标题，例如「运行命令」「修改文件」「使用 WebFetch」 */
  title: string
  command?: string
  /** Codex 命令显示时去掉了外层 shell：原始整行和外壳信息 */
  wrapper?: CommandWrapper
  /** 命令说明 */
  description?: string
  changes?: FileChange[]
  toolName?: string
  /** 其他工具的原始参数（JSON） */
  input?: unknown
  questions?: Question[]
  /** 计划模式下要用户确认的计划（Markdown） */
  plan?: string
  /** 「始终允许」能选的范围；空数组表示没有「始终允许」（问答、计划确认） */
  alwaysScopes: AlwaysScope[]
  /** 点「始终允许」会记住的规则（设置文件里的写法，如 Bash(npm test:*)，多条用换行隔开）；给界面写明用，没有时不写 */
  alwaysRule?: string
  /** 「本项目 / 所有项目」的规则存在哪：'app' = 像素星空自己记（设置 › 本机引擎里能删）；不写 = 引擎自己的设置文件 */
  alwaysStore?: 'app'
}

/**
 * 像素星空自己记的「始终允许」规则（docs/ui/always-allow-scopes.md）：Claude Code 之外的引擎不存长期规则，
 * 由宿主存、下次同样的请求直接回允许。规则分引擎；命令只认完全相同的一条，工具只认 MCP 工具
 */
export interface ApprovalRule {
  id: string
  engine: import('./base').EngineId
  scope: 'project' | 'user'
  /** scope 是 project 时的项目；user 时为 null */
  projectId: string | null
  kind: 'command' | 'tool'
  /** 比对用的原文：整条命令，或工具名 */
  value: string
  createdAt: number
}

/** 条目上的「按规则允许」：宿主命中规则、没问用户就放行的那一次 */
export interface AutoAllowed {
  scope: 'project' | 'user'
  rule: string
}

export type ApprovalDecision =
  | { type: 'form'; content: Record<string, unknown> }
  | { type: 'allow' }
  /** 允许当前请求，并将本会话切换为完全放行。 */
  | { type: 'allow_all' }
  /** 允许，并且以后同类操作都允许（范围见 AlwaysScope） */
  | { type: 'allow_always'; scope: AlwaysScope }
  | { type: 'deny'; message?: string }
  /** 回答问题：键是问题原文，值是选中的选项（多选用「, 」连接） */
  | { type: 'answer'; answers: Record<string, string> }
