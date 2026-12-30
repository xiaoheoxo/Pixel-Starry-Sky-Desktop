import { IPC_CONTRACT, type IpcChannelSpec } from '@pixelsky/protocol'
import { argumentMachine, machineOf } from './identity'

/** What `Machines.invoke` should do with one IPC call. Pure data: no electron, no I/O. */
export type Route =
  | { kind: 'aggregate'; what: 'projects' | 'sessions' }
  | { kind: 'local' }
  | { kind: 'copyPath' }
  | { kind: 'target' }
  | { kind: 'usageExport'; machine: string }
  | { kind: 'picker' }
  | { kind: 'remote'; machine: string }

const contract: Readonly<Record<string, IpcChannelSpec>> = IPC_CONTRACT

/**
 * Decide which machine one call goes to, from the channel's IPC contract entry (route / picker / special).
 * The checks run in a fixed order; keep it. Most channels route by argument 0 (sessionId / projectId / id).
 * A channel the contract does not list behaves like a plain `selected` one.
 */
export function resolveRoute(channel: string, args: unknown[], currentId: string): Route {
  const spec: Partial<IpcChannelSpec> = Object.hasOwn(contract, channel) ? contract[channel] : {}
  if (spec.route === 'aggregate')
    return { kind: 'aggregate', what: channel === 'engine:projects' ? 'projects' : 'sessions' }
  // 两种搜索共用项目筛选。任务搜索的首参是用户输入，即使像完整的资源 ID 也不能拿来选机器。
  if (channel === 'engine:search' || channel === 'projectTools:searchTasks') {
    const projectId = channel === 'engine:search' ? (args[0] as { projectId?: unknown } | null)?.projectId : args[1]
    const machine = projectId == null ? currentId : machineOf(projectId)
    return machine === 'local' ? { kind: 'local' } : { kind: 'remote', machine }
  }
  // 撤销期间可能切换机器；按项目本身路由，去掉远端前缀前先确认整批属于同一台机器。
  if (channel === 'engine:removeProjects' && Array.isArray(args[0])) {
    const machine = machineOf(args[0][0]?.id)
    if (args[0].some(item => machineOf(item?.id) !== machine)) throw new Error('项目必须属于同一台机器')
    return machine === 'local' ? { kind: 'local' } : { kind: 'remote', machine }
  }
  const explicit = argumentMachine(args)
  const localRef = !!args[0] && typeof args[0] === 'object' && ('projectId' in args[0] || 'sessionId' in args[0])
  const id = explicit ?? (localRef || spec.route === 'resource' ? 'local' : currentId)
  if (id === 'local' || spec.route === 'hostOnly') return { kind: 'local' }
  if (spec.special === 'copyPath') return { kind: 'copyPath' }
  if (spec.special === 'target') return { kind: 'target' }
  if (spec.special === 'usageExport') return { kind: 'usageExport', machine: id }
  if (spec.picker) return { kind: 'picker' }
  return { kind: 'remote', machine: id }
}
