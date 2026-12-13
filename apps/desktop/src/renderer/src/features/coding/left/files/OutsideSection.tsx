import { useEffect, useState } from 'react'
import { Copy, FileText, FolderInput, FolderOpen, MessageSquareShare, X } from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '@/i18n/core'
import { cn, useToast } from '@/ui'
import { ActionMenu } from '@/ui/ActionMenu'
import { forgetOutside, nativePath } from '@/features/files/outsideRecent'
import { sendPathToChat } from '@/features/files/sendPath'
import type { WorkspaceRef } from '../../../../../../shared/types/workspace'
import { Section } from '../../shell/Section'
import { openOutsideFiles } from './openOutside'

const nameOf = (path: string): string =>
  path
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop() || path
const dirOf = (path: string): string => {
  const native = nativePath(path)
  const name = nameOf(native)
  return native.slice(0, native.length - name.length).replace(/[\\/]$/, '')
}

/**
 * 代码页文件栏「项目外的文件 · N」（docs/ui/scratch-files.md §0）：最近打开过的项目外文件，记的是路径。
 * 原文件删了、移走了灰显「找不到了」；右键放进项目、发路径到对话、复制路径、在文件夹中显示、从列表里去掉。
 */
export function OutsideSection({ target, root, paths }: { target: WorkspaceRef; root: string; paths: string[] }) {
  useI18n()
  const toast = useToast()
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set())
  const [menu, setMenu] = useState<{ x: number; y: number; path: string; trigger: HTMLElement } | null>(null)
  // 列表变了、窗口回到前台时查一遍原文件还在不在（只看存不存在，不读内容）
  useEffect(() => {
    let live = true
    const check = (): void => {
      void Promise.all(
        paths.map(async p => ((await window.pixelsky!.editor.statOutside(p).catch(() => null)) === 'file' ? null : p)),
      ).then(gone => {
        if (live) setMissing(new Set(gone.filter((p): p is string => !!p)))
      })
    }
    check()
    window.addEventListener('focus', check)
    return () => {
      live = false
      window.removeEventListener('focus', check)
    }
  }, [paths])
  const fail = (e: unknown): void => toast(translateMessage((e as Error).message))
  const importIntoProject = async (path: string): Promise<void> => {
    try {
      // 用户自己挑的一个文件：不再弹「文件很多 / 很大」的确认
      const result = await window.pixelsky!.files.import(target, '', [nativePath(path)], true)
      if ('paths' in result) toast(tr('coding.files.outsideImported', { name: nameOf(path) }))
    } catch (e) {
      fail(e)
    }
  }
  return (
    <Section id="outside" className="max-h-[30%] shrink-0" title={tr('coding.files.outside', { count: paths.length })}>
      <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {paths.map(path => {
          const gone = missing.has(path)
          return (
            <li key={path}>
              <button
                type="button"
                title={`${nativePath(path)}\n${tr('coding.files.outsideEdits')}`}
                aria-disabled={gone}
                onClick={() => {
                  if (!gone) void openOutsideFiles(target, [path]).then(error => error && toast(error))
                }}
                onContextMenu={e => {
                  e.preventDefault()
                  setMenu({ x: e.clientX, y: e.clientY, path, trigger: e.currentTarget })
                }}
                className={cn(
                  'press no-drag flex min-h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-meta hover:bg-hover',
                  gone && 'cursor-default text-fg-faint hover:bg-transparent',
                )}
              >
                <FileText size={14} strokeWidth={1.5} className="shrink-0 text-fg-muted" aria-hidden />
                <span className="min-w-0 shrink truncate">{nameOf(path)}</span>
                <span className="min-w-0 flex-1 truncate text-label text-fg-faint">
                  {gone ? tr('coding.files.outsideMissing') : dirOf(path)}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
      {menu && (
        <ActionMenu
          x={menu.x}
          y={menu.y}
          label={nameOf(menu.path)}
          onClose={() => {
            setMenu(null)
            menu.trigger.focus({ preventScroll: true })
          }}
          actions={[
            {
              label: tr('coding.files.outsideImport'),
              icon: FolderInput,
              disabled: missing.has(menu.path),
              run: () => void importIntoProject(menu.path),
            },
            {
              label: tr('workspace.sendPath'),
              icon: MessageSquareShare,
              run: () => {
                const error = sendPathToChat({ root: '', path: nativePath(menu.path) }, false)
                if (error) toast(error)
              },
            },
            {
              label: tr('coding.files.outsideCopyPath'),
              icon: Copy,
              run: () => void navigator.clipboard.writeText(nativePath(menu.path)).catch(fail),
            },
            {
              label: tr('coding.files.outsideReveal'),
              icon: FolderOpen,
              disabled: missing.has(menu.path),
              run: () => void window.pixelsky!.editor.revealOutside(menu.path).catch(fail),
            },
            {
              label: tr('coding.files.outsideForget'),
              icon: X,
              separator: true,
              run: () => forgetOutside(root, menu.path),
            },
          ]}
        />
      )}
    </Section>
  )
}
