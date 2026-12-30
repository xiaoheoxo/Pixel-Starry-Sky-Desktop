// 项目 / 会话 → 工作目录：远端机器的由 machines.target 解析，本机的交给 core（docs/restructure.md §8.3 P6）
import { isChatProject } from '@pixelsky/protocol'
import { allMessages } from '../../shared/i18n/translate'
import type { WorkspaceRef, WorkspaceTarget } from '../../shared/types/workspace'
import type { WorkspaceChoice } from '../../shared/types/machines'
import type { AppContext } from '../app/context'
import { windowLocale } from '../app/ui-language'
import { createToolsHost } from '../core/project-tools/tools'
import { listWorkspaces } from '../core/project-tools/ops'
import type { ToolsHost } from '../core/project-tools/common'
import { resolveLocalWorkspace } from '../core/workspace/resolve'
import { machineOf, remoteMethod } from '../machines/identity'
import type { TerminalTarget } from '../terminal/manager'

/** 「对话」（不用项目的会话）按界面语言的显示名 */
export const chatName = (): string => allMessages['sidebar.Sidebar.chat'][windowLocale() === 'en-US' ? 'en' : 'zh']

/** 桌面文件、编辑器、扩展、项目工具共用的工作区解析 */
export function resolveWorkspace(ctx: AppContext, ref: WorkspaceRef): WorkspaceTarget {
  if (machineOf(ref.projectId ?? ref.sessionId) !== 'local') {
    const target = ctx.machines?.target(ref)
    if (target) return target
    throw new Error('SSH_NOT_CONNECTED')
  }
  if (!ctx.engine) throw new Error('项目尚未加载')
  return resolveLocalWorkspace(ctx.engine, ref, chatName())
}

/** Project tools only create sessions in worktrees already validated by their manager. */
export function workspaceToolsHost(ctx: AppContext): ToolsHost {
  return createToolsHost({
    host: () => ctx.engine,
    resolve: ref => resolveWorkspace(ctx, ref),
    record: id => (machineOf(id) === 'local' ? ctx.engine?.record(id) : ctx.machines?.record(id)),
  })
}

/** 工作区选择器和手机工具都按项目所在机器查，和窗口当前选中的机器无关。 */
export function workspaceChoices(ctx: AppContext, projectId: string): Promise<WorkspaceChoice[]> {
  const machine = machineOf(projectId)
  if (machine !== 'local') {
    if (!ctx.machines) throw new Error('SSH_NOT_CONNECTED')
    return ctx.machines.call(machine, remoteMethod('machines:workspaces'), [projectId])
  }
  if (!ctx.projectTools) throw new Error('项目尚未加载')
  return listWorkspaces({ host: workspaceToolsHost(ctx), tools: ctx.projectTools }, projectId)
}

/** 本机终端的工作目录：会话用会话目录，名称用项目名 */
export function resolveTerminalTarget(ctx: AppContext, ref: WorkspaceRef): TerminalTarget {
  const host = ctx.engine
  if (!host) throw new Error('项目尚未加载')
  // 在多文件夹项目的附加文件夹里开终端（docs/ui/multi-root-projects.md §3.4）
  if (ref.folder) {
    const target = resolveLocalWorkspace(host, ref)
    const projectId = ref.projectId ?? host.record(ref.sessionId!)?.projectId
    const project = host.projects().find(item => item.id === projectId)
    if (!project) throw new Error('项目已不存在')
    return { projectId: project.id, projectName: project.name, cwd: target.path }
  }
  if ('projectId' in ref) {
    const project = host.projects().find(item => item.id === ref.projectId)
    if (!project) throw new Error('项目已不存在')
    return { projectId: project.id, projectName: project.name, cwd: project.path }
  }
  const record = host.record(ref.sessionId)
  if (!record) throw new Error('会话已不存在')
  // 不用项目的对话：终端开在这个对话自己的文件夹里
  if (isChatProject(record.projectId)) return { projectId: record.projectId, projectName: chatName(), cwd: record.cwd }
  const project = host.projects().find(item => item.id === record.projectId)
  if (!project) throw new Error('项目已不存在')
  return { projectId: project.id, projectName: project.name, cwd: record.cwd }
}
