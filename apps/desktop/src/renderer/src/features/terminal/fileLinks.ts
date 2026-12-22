// 终端路径链接要确认文件存在（docs/ui/files-search-terminal-pins.md §4.2）；查找和缓存与对话共用，见 features/files/pathLinks.ts
import type { TerminalRecord } from '../../../../shared/types/terminal'
import type { WorkspaceRef } from '../../../../shared/types/workspace'
import { workspaceFilePath } from '@/features/files/pathLinks'

/** 终端里的路径按哪个工作区认：会话的终端和对话里一样按会话（工作副本的目录和项目目录不同） */
export const terminalRef = (record: TerminalRecord): WorkspaceRef =>
  record.sessionId ? { sessionId: record.sessionId } : { projectId: record.projectId }

/** 终端里的一个路径 → 项目内存在的文件的相对路径；不存在、在项目外或解析不了时为 null */
export function terminalFilePath(record: TerminalRecord, raw: string): Promise<string | null> {
  return workspaceFilePath(terminalRef(record), raw, record.cwd)
}
