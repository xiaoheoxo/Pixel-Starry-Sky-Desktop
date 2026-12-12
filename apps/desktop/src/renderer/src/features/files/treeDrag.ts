// 文件树拖动移动（drag-move.plan.md §4.1）：数据格式和「放下后进哪个文件夹」的纯函数
import type { WorkspaceRef } from '../../../../shared/types/workspace'

export const FILE_DRAG_TYPE = 'application/x-pixelsky-file'

export interface DragSource {
  ref: WorkspaceRef
  /** 相对项目的路径 */
  path: string
  kind: 'file' | 'directory'
  name: string
}

/** 鼠标悬停的位置：项目名行、文件夹行或文件行 */
export type DragOver =
  | { ref: WorkspaceRef; kind: 'root' }
  | { ref: WorkspaceRef; kind: 'file' | 'directory'; path: string; linked?: boolean }

export const refKey = (ref: WorkspaceRef): string => ref.projectId ?? ref.sessionId ?? ''
export const parentOf = (path: string): string => path.split('/').slice(0, -1).join('/')
export const join2 = (parent: string, name: string): string => (parent ? `${parent}/${name}` : name)

/** 悬停位置对应的文件夹（'' 是项目根目录，文件行是它所在的文件夹）；符号链接文件夹可能指到项目外面，返回 null */
export function dropFolder(over: DragOver): string | null {
  if (over.kind === 'root') return ''
  if (over.kind === 'directory') return over.linked ? null : over.path
  return parentOf(over.path)
}

/** 树里拖动放下后进哪个文件夹（'' 是项目根目录）；不能放返回 null */
export function dropTarget(source: DragSource, over: DragOver): { folder: string } | null {
  // 不同项目可能在不同机器上，第一版不做跨项目
  if (refKey(source.ref) !== refKey(over.ref)) return null
  const folder = dropFolder(over)
  if (folder === null) return null
  // 放回原来的文件夹等于没动
  if (folder === parentOf(source.path)) return null
  // 文件夹不能放进自己或子孙；按 '/' 分段比，src 和 src2 不是父子
  if (source.kind === 'directory' && (folder === source.path || folder.startsWith(source.path + '/'))) return null
  return { folder }
}

/** 复制粘贴进哪个文件夹（docs/ui/feature-gaps-batch1.md §3）：和移动一样不跨项目、不进自己里面，但放回原文件夹可以（另起名字） */
export function copyTarget(source: DragSource, over: DragOver): { folder: string } | null {
  if (refKey(source.ref) !== refKey(over.ref)) return null
  const folder = dropFolder(over)
  if (folder === null) return null
  if (source.kind === 'directory' && (folder === source.path || folder.startsWith(source.path + '/'))) return null
  return { folder }
}

/**
 * 复制出来的名字，按顺序试：放到别的文件夹先用原名；同一个文件夹里是「名字 copy.扩展名」「名字 copy 2.扩展名」…
 * 扩展名只认最后一个点后面的（.env 这种点开头的整个算名字）；文件夹不拆扩展名
 */
export function copyNames(name: string, kind: DragSource['kind'], sameFolder: boolean, count = 20): string[] {
  const dot = kind === 'file' ? name.lastIndexOf('.') : -1
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  const names = sameFolder ? [] : [name]
  for (let n = 1; names.length < count; n++) names.push(`${stem} copy${n === 1 ? '' : ` ${n}`}${ext}`)
  return names
}

/** 放下后的新路径 */
export const movedPath = (source: DragSource, folder: string): string => join2(folder, source.name)

/** 写进 dataTransfer：自定义类型给树自己用，text/plain 的相对路径给别的程序用 */
export function writeDragData(data: DataTransfer, source: DragSource): void {
  data.setData(FILE_DRAG_TYPE, JSON.stringify(source))
  data.setData('text/plain', source.path)
  data.effectAllowed = 'move'
}

export const hasFileDrag = (data: DataTransfer): boolean => data.types.includes(FILE_DRAG_TYPE)

/** 剪切 / 粘贴要用到的树操作（FileTree 的 TreeOps 里的一部分） */
export interface CutPasteOps {
  cut: DragSource | null
  /** 剪切或清掉（null 时复制的那一项也清掉） */
  setCut(source: DragSource | null): void
  /** 复制的那一项（docs/ui/feature-gaps-batch1.md §3），和剪切互斥 */
  copied?: DragSource | null
  setCopied?(source: DragSource | null): void
  /** 同目录创建副本 */
  duplicate?(source: DragSource): void
  paste(over: DragOver): void
}

/** 只用到的按键字段，测试里直接传对象 */
type KeyLike = Pick<
  KeyboardEvent,
  'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'preventDefault' | 'stopPropagation'
>

/**
 * 剪切 / 复制 / 粘贴的快捷键（焦点在树的某一行上时）：Ctrl+X 剪切这一项，Ctrl+C 复制，Ctrl+D 创建副本，
 * Ctrl+V 粘贴到这里（文件行等于它所在的文件夹），Esc 取消剪切 / 复制。
 * source 为 null 的行（项目名）不能剪切、复制；over 为 null 的行（过滤结果里的文件）不能粘贴
 */
export function cutPasteKeys(e: KeyLike, ops: CutPasteOps, source: DragSource | null, over: DragOver | null): void {
  const mod = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey
  const key = e.key.toLowerCase()
  if (mod && key === 'x' && source) {
    e.preventDefault()
    ops.setCut(source)
  } else if (mod && key === 'c' && source && ops.setCopied) {
    e.preventDefault()
    ops.setCopied(source)
  } else if (mod && key === 'd' && source && ops.duplicate) {
    e.preventDefault()
    ops.duplicate(source)
  } else if (mod && key === 'v' && (ops.cut || ops.copied) && over) {
    e.preventDefault()
    ops.paste(over)
  } else if (e.key === 'Escape' && (ops.cut || ops.copied)) {
    e.preventDefault()
    e.stopPropagation()
    ops.setCut(null)
  }
}
