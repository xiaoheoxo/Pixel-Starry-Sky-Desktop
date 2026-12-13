import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../i18n/core'
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { OPEN_SEARCH } from '@/features/layout/shortcuts'
import { SearchDialog } from './SearchDialog'
import { getSearchShortcutOverride } from './shortcutOverride'
import { OPEN_SEARCH_WITH_EVENT, type SearchRequest } from './openWith'

const SearchContext = createContext<{ open: boolean; show(): void; toggle(): void } | null>(null)

/** 搜索弹窗每个窗口只有一个，分屏和标签切换共用。 */
export function SearchProvider({ children }: { children: ReactNode }) {
  useI18n()
  const [open, setOpen] = useState(false)
  /** 带着查询打开（openWith.ts，编辑器的「查引用」）；每次加一，弹窗按新的查询重新挂载 */
  const [request, setRequest] = useState<{ seq: number; value: SearchRequest | null }>({ seq: 0, value: null })
  const input = useRef<HTMLInputElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const start = useCallback((wanted: SearchRequest | null) => {
    if (document.querySelector('[aria-modal="true"]:not([data-global-search]):not([data-command-palette])')) return
    window.dispatchEvent(new Event('pixelsky:close-command-for-search'))
    // 已经开着时带着查询来：换个 key 重新挂载，填进新的查询
    if (wanted) setRequest(r => ({ seq: r.seq + 1, value: wanted }))
    if (input.current) {
      if (!wanted) {
        input.current.focus()
        input.current.select()
      }
      return
    }
    if (!wanted) setRequest(r => ({ seq: r.seq, value: null }))
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setOpen(true)
  }, [])
  const openSearch = useCallback(() => start(null), [start])
  const close = useCallback(() => {
    setOpen(false)
    requestAnimationFrame(() => {
      if (returnFocus.current?.isConnected) returnFocus.current.focus({ preventScroll: true })
    })
  }, [])
  useEffect(() => {
    const hide = (): void => setOpen(false)
    window.addEventListener('pixelsky:close-search-for-command', hide)
    const openWith = (e: Event): void => start((e as CustomEvent<SearchRequest>).detail)
    window.addEventListener(OPEN_SEARCH_WITH_EVENT, openWith)
    const onKey = (e: KeyboardEvent) => {
      if (!OPEN_SEARCH.match(e) || e.isComposing) return
      if (document.activeElement instanceof HTMLElement && document.activeElement.closest('[data-terminal-input]'))
        return
      e.preventDefault()
      e.stopPropagation()
      const override = getSearchShortcutOverride()
      if (override) {
        override()
        return
      }
      openSearch()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pixelsky:close-search-for-command', hide)
      window.removeEventListener(OPEN_SEARCH_WITH_EVENT, openWith)
    }
  }, [openSearch, start])
  return (
    <SearchContext.Provider
      value={{
        open,
        show: openSearch,
        toggle: () => {
          if (open) close()
          else openSearch()
        },
      }}
    >
      {children}
      {open && <SearchDialog key={request.seq} initial={request.value} inputRef={input} onClose={close} />}
    </SearchContext.Provider>
  )
}

export function useOpenSearch(): () => void {
  const open = useContext(SearchContext)
  if (!open) throw new Error(tr('search.SearchProvider.searchMustBeUsed'))
  return open.show
}
