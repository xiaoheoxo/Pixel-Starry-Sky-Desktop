// 同一窗口的顶栏和窗格共用。只在标签挂载、改名、换项目或关闭时核对同名项，
// 不随会话流式更新反复遍历引擎里的全部会话。
type Listener = (showProject: boolean) => void
const groups = new Map<string, Map<Listener, string>>()

export function watchTabProject(title: string, project: string | null, update: Listener): () => void {
  if (!project) {
    update(false)
    return () => {}
  }
  const group = groups.get(title) ?? new Map<Listener, string>()
  groups.set(title, group)
  const refresh = () => {
    const multiple = new Set(group.values()).size > 1
    for (const notify of group.keys()) notify(multiple)
  }
  group.set(update, project)
  refresh()
  return () => {
    group.delete(update)
    if (group.size === 0) groups.delete(title)
    else refresh()
  }
}
