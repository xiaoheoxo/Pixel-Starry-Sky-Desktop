// 文件树里直接打字就搜（docs/orca-learn.md 第四轮 14）；Ctrl+F 用 layout/shortcuts 的 FIND_IN_CONVERSATION

interface KeyLike {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
  isComposing?: boolean
}

/** 焦点在文件树行上按下这个键时，要不要打开搜索并把它当成第一个字：返回这个字，不是就 null。
 *  空格、回车、方向键留给树自己；带 Ctrl / Alt / ⌘ 的是快捷键；输入法组字中不管 */
export function typedSearchChar(e: KeyLike): string | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return null
  if ([...e.key].length !== 1 || e.key.trim() === '') return null
  return e.key
}

/** 事件来自输入框（重命名、新建文件名、搜索框本身）时不接管 */
export function fromTextInput(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).tagName !== 'string') return false
  const el = target as HTMLElement
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable === true
}
