// 代码编辑器里跳定义、查引用（docs/ui/feature-gaps-batch2.md §3）：按住 Ctrl（macOS 为 ⌘）悬停名字出下划线，点击或 F12 跳定义，
// Shift+F12 查引用。轻量做法，不起语言服务：先在当前文件里找声明（symbolsModel + definitionPatterns），再用 files:grep
// 按声明模式在项目里搜；一个直接打开，几个在光标下弹小列表。点在 import 路径上直接打开那个文件。
// 查引用交给全局搜索的「项目文件」列表（整词、区分大小写）。只装在代码编辑器上，差异视图、只读预览没有
import { Facet, Prec, StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  ViewPlugin,
  keymap,
  showTooltip,
  type DecorationSet,
  type Tooltip,
  type ViewUpdate,
} from '@codemirror/view'
import { tr, translateMessage } from '@/i18n/core'
import { isDemo } from '@/data'
import { demo } from '@/data/demo'
import { openFile } from '@/features/files/store'
import { isMac } from '@/features/layout/keybindings'
import { openSearchWith } from '@/features/search/openWith'
import type { ToastOptions } from '@/ui/ComingSoon'
import type { GrepMatch, WorkspaceRef } from '../../../../../../shared/types/workspace'
import {
  declarationLinesIn,
  definitionLanguage,
  definitionPatterns,
  identifierAt,
  isKeyword,
  nameColumn,
  type DefinitionLanguage,
} from './definitionPatterns'
import {
  dirOf,
  importCandidates,
  importSpecAt,
  importSpecs,
  importTail,
  pickByTail,
  rankDefinitionHits,
  tailName,
  type ImportLanguage,
} from './importPaths'
import { declarations } from './symbolsModel'

export interface GotoTarget {
  ref: WorkspaceRef
  path: string
}
export interface GotoContext {
  /** 这个编辑器当前的文件（改名后是新路径）；标签关掉了为 null */
  target(): GotoTarget | null
  toast(message: string, options?: ToastOptions): void
}

interface DefinitionHit {
  path: string
  line: number
  column: number
  text: string
}

/** 列表里最多列几处 */
const PICKER_MAX = 50

const contextFacet = Facet.define<GotoContext, GotoContext | null>({ combine: values => values[0] ?? null })

const importLanguage = (lang: DefinitionLanguage | null): ImportLanguage | null =>
  lang === 'js' || lang === 'py' ? lang : null

/** 按住的是不是「跳定义」的修饰键：Windows / Linux 是 Ctrl，macOS 是 ⌘；带 Alt / Shift 的是别的操作 */
const modHeld = (e: { ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }): boolean =>
  (isMac ? e.metaKey : e.ctrlKey) && !e.altKey && !e.shiftKey

/** pos 处能点的东西（import 路径或名字）的范围；只在认得声明模式的语言里有 */
function linkAt(state: EditorState, pos: number, path: string): { from: number; to: number } | null {
  const lang = definitionLanguage(path)
  if (!lang) return null
  const line = state.doc.lineAt(pos)
  const imports = importLanguage(lang)
  const spec = imports ? importSpecAt(line.text, pos - line.from, imports) : null
  if (spec) return { from: line.from + spec.from, to: line.from + spec.to }
  const id = identifierAt(line.text, pos - line.from)
  return id && !isKeyword(id.name, path) ? { from: line.from + id.from, to: line.from + id.to } : null
}

/** 鼠标真的在这段文字上（posAtCoords 在行尾空白处也会给最近的位置） */
function over(view: EditorView, range: { from: number; to: number }, x: number, y: number): boolean {
  const start = view.coordsAtPos(range.from, 1)
  const end = view.coordsAtPos(range.to, -1)
  if (!start || !end) return false
  return y >= start.top && y <= end.bottom && (start.top !== end.top || (x >= start.left && x <= end.right))
}

/** pos 处的名字（查引用、右键菜单用）；不在名字上为 null */
export function symbolAt(state: EditorState, pos: number): string | null {
  const line = state.doc.lineAt(pos)
  return identifierAt(line.text, pos - line.from)?.name ?? null
}

/** 右键菜单里「转到定义」能不能点 */
export function canGoToDefinition(state: EditorState, pos: number): boolean {
  const target = state.facet(contextFacet)?.target()
  return !!target && !!linkAt(state, pos, target.path)
}

// ---- Ctrl 悬停的下划线 ----

const setLink = StateEffect.define<{ from: number; to: number } | null>()
const linkMark = Decoration.mark({ class: 'cm-goto-link' })
const linkField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const e of tr.effects)
      if (e.is(setLink)) return e.value ? Decoration.set([linkMark.range(e.value.from, e.value.to)]) : Decoration.none
    return tr.docChanged ? Decoration.none : value
  },
  provide: f => EditorView.decorations.from(f),
})

const hoverPlugin = ViewPlugin.fromClass(
  class {
    mouse: { x: number; y: number } | null = null
    held = false
    link: { from: number; to: number } | null = null
    constructor(readonly view: EditorView) {
      window.addEventListener('keydown', this.onKey, true)
      window.addEventListener('keyup', this.onKey, true)
      window.addEventListener('blur', this.onBlur)
    }
    onKey = (e: KeyboardEvent): void => {
      const held = modHeld(e)
      if (held === this.held) return
      this.held = held
      this.refresh()
    }
    onBlur = (): void => {
      this.held = false
      this.refresh()
    }
    refresh(): void {
      // 不在界面上（点了跳到别的标签）：下划线清掉，切回来时不会留着
      const shown = this.view.dom.isConnected
      if (!shown) this.mouse = null
      let next: { from: number; to: number } | null = null
      const target = shown && this.held && this.mouse ? this.view.state.facet(contextFacet)?.target() : null
      if (this.mouse && target) {
        const pos = this.view.posAtCoords(this.mouse)
        const range = pos === null ? null : linkAt(this.view.state, pos, target.path)
        if (range && over(this.view, range, this.mouse.x, this.mouse.y)) next = range
      }
      if (next?.from === this.link?.from && next?.to === this.link?.to) return
      this.link = next
      this.view.dispatch({ effects: setLink.of(next) })
    }
    update(u: ViewUpdate): void {
      if (u.docChanged) this.link = null
    }
    destroy(): void {
      window.removeEventListener('keydown', this.onKey, true)
      window.removeEventListener('keyup', this.onKey, true)
      window.removeEventListener('blur', this.onBlur)
    }
  },
  {
    eventHandlers: {
      mousemove(e) {
        this.mouse = { x: e.clientX, y: e.clientY }
        this.held = modHeld(e)
        this.refresh()
      },
      mouseleave() {
        this.mouse = null
        this.refresh()
      },
    },
  },
)

// ---- 几处定义时的小列表 ----

interface Picker {
  items: DefinitionHit[]
  ref: WorkspaceRef
  selected: number
  /** 同一次弹出一直用同一个对象，CodeMirror 才会复用弹层、只调 update */
  tooltip: Tooltip
}
const setPicker = StateEffect.define<Picker | null>()
const pickerField = StateField.define<Picker | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setPicker)) return e.value
    // 改了内容、挪了光标（点到别处）就收起
    return value && (tr.docChanged || tr.selection) ? null : value
  },
  provide: f => showTooltip.from(f, picker => picker?.tooltip ?? null),
})

function openHit(ref: WorkspaceRef, hit: DefinitionHit, toast: GotoContext['toast']): void {
  void openFile(ref, hit.path, hit.line, hit.column).catch((err: Error) =>
    toast(tr('coding.goto.failed', { message: translateMessage(err.message) })),
  )
}

function acceptPicker(view: EditorView, index?: number): boolean {
  const picker = view.state.field(pickerField, false)
  if (!picker) return false
  const hit = picker.items[index ?? picker.selected]
  view.dispatch({ effects: setPicker.of(null) })
  const ctx = view.state.facet(contextFacet)
  if (hit && ctx) openHit(picker.ref, hit, ctx.toast)
  return true
}

function movePicker(view: EditorView, step: number): boolean {
  const picker = view.state.field(pickerField, false)
  if (!picker) return false
  const selected = (picker.selected + step + picker.items.length) % picker.items.length
  view.dispatch({ effects: setPicker.of({ ...picker, selected }) })
  return true
}

function pickerTooltip(pos: number, items: DefinitionHit[]): Tooltip {
  return {
    pos,
    above: false,
    create(view) {
      const dom = document.createElement('div')
      dom.className = 'cm-goto-picker'
      const title = document.createElement('div')
      title.className = 'cm-goto-picker-title'
      title.textContent = tr('coding.goto.pickerTitle', { n: items.length })
      const list = document.createElement('div')
      list.setAttribute('role', 'listbox')
      list.setAttribute('aria-label', tr('coding.goto.pickerLabel'))
      list.className = 'cm-goto-picker-list'
      const rows = items.map((hit, i) => {
        const row = document.createElement('button')
        row.type = 'button'
        row.setAttribute('role', 'option')
        row.setAttribute('aria-selected', 'false')
        row.className = 'cm-goto-picker-item'
        const where = document.createElement('span')
        where.className = 'cm-goto-picker-path'
        const dir = dirOf(hit.path)
        const name = document.createElement('strong')
        name.textContent = hit.path.slice(hit.path.lastIndexOf('/') + 1)
        where.append(dir ? `${dir.replace(/\/$/, '')}/` : '', name, `:${hit.line}`)
        const code = document.createElement('span')
        code.className = 'cm-goto-picker-code'
        code.textContent = hit.text.trim()
        row.append(where, code)
        // mousedown 拦掉：焦点留在编辑器里，列表不会因为失焦先收起
        row.addEventListener('mousedown', e => e.preventDefault())
        row.addEventListener('click', () => acceptPicker(view, i))
        return row
      })
      list.append(...rows)
      dom.append(title, list)
      let shown = -1
      const paint = (state: EditorState): void => {
        const selected = state.field(pickerField, false)?.selected ?? 0
        if (selected === shown) return
        rows[shown]?.setAttribute('aria-selected', 'false')
        rows[selected]?.setAttribute('aria-selected', 'true')
        rows[selected]?.scrollIntoView({ block: 'nearest' })
        shown = selected
      }
      return {
        dom,
        mount: () => paint(view.state),
        update: u => paint(u.state),
      }
    },
  }
}

// ---- 找定义 ----

/** 编辑器 → 最近一次请求的序号：晚到的旧结果丢掉 */
const requests = new WeakMap<EditorView, number>()

/** 在项目里按模式搜（正则、区分大小写）；演示版在演示文件里找 */
async function grep(ref: WorkspaceRef, pattern: string): Promise<GrepMatch[]> {
  if (isDemo) {
    const re = new RegExp(pattern)
    return Object.entries(demo().files.contents).flatMap(([path, body]) =>
      body.split(/\r?\n/).flatMap((text, i) => (re.test(text) ? [{ path, line: i + 1, column: 1, text }] : [])),
    )
  }
  const result = await window.pixelsky!.files.grep(ref, { text: pattern, regex: true, caseSensitive: true })
  return result.matches
}

/** 项目里 name 的声明（同一种语言的文件，不含当前文件：当前文件已经按编辑器里的内容找过） */
async function projectDefinitions(
  target: GotoTarget,
  lang: DefinitionLanguage,
  name: string,
): Promise<DefinitionHit[]> {
  const results = await Promise.all(definitionPatterns(lang, name).map(p => grep(target.ref, p)))
  const seen = new Set<string>()
  const hits: DefinitionHit[] = []
  for (const match of results.flat()) {
    const key = `${match.path}:${match.line}`
    if (match.path === target.path || definitionLanguage(match.path) !== lang || seen.has(key)) continue
    seen.add(key)
    hits.push({ ...match, column: nameColumn(match.text, name) ?? match.column })
  }
  return hits
}

/** 当前文件里 name 的声明所在行：符号识别（函数、类、方法，签名跨行也认得）加声明模式（类型、常量……） */
function fileDeclarations(text: string, path: string, lang: DefinitionLanguage, name: string): number[] {
  const lines = new Set(declarationLinesIn(text, lang, name))
  for (const d of declarations(text, path)) if (d.name === name) lines.add(d.line)
  return [...lines].sort((a, b) => a - b)
}

/** 在编辑器里跳到第 line 行的名字上 */
function jumpTo(view: EditorView, line: number, name: string): void {
  const at = view.state.doc.line(Math.min(line, view.state.doc.lines))
  const pos = at.from + (nameColumn(at.text, name) ?? 1) - 1
  view.dispatch({
    selection: { anchor: pos },
    effects: EditorView.scrollIntoView(pos, { y: 'center' }),
    userEvent: 'select',
  })
  view.focus()
}

/** 按候选顺序找第一个存在的文件：每个文件夹列一次；列表被截断的再单独问 */
async function firstExisting(ref: WorkspaceRef, candidates: readonly string[]): Promise<string | null> {
  if (isDemo) return candidates.find(c => c in demo().files.contents) ?? null
  const files = window.pixelsky!.files
  const dirs = [...new Set(candidates.map(dirOf))]
  const listed = await Promise.all(dirs.map(dir => files.listExisting(ref, dir).catch(() => null)))
  const byDir = new Map(dirs.map((dir, i) => [dir, listed[i]]))
  for (const candidate of candidates) {
    const listing = byDir.get(dirOf(candidate))
    if (!listing) continue
    const name = candidate.slice(candidate.lastIndexOf('/') + 1)
    if (listing.entries.some(e => e.kind === 'file' && e.name === name)) return candidate
    if (listing.truncated && (await files.kind(ref, candidate).catch(() => null)) === 'file') return candidate
  }
  return null
}

/** 按路径结尾搜文件名，挑离当前文件最近的 */
async function findByTail(
  ref: WorkspaceRef,
  tail: string,
  fromPath: string,
  lang: ImportLanguage,
): Promise<string | null> {
  const paths = isDemo
    ? Object.keys(demo().files.contents)
    : (await window.pixelsky!.files.search(ref, tailName(tail))).entries.filter(e => e.kind === 'file').map(e => e.path)
  return pickByTail(paths, tail, fromPath, lang)
}

async function openImport(
  ctx: GotoContext,
  target: GotoTarget,
  spec: string,
  lang: ImportLanguage,
  stale: () => boolean,
): Promise<void> {
  let found: string | null
  try {
    found = await firstExisting(target.ref, importCandidates(spec, target.path, lang))
    const tail = found ? null : importTail(spec, lang)
    if (tail) found = await findByTail(target.ref, tail, target.path, lang)
  } catch (err) {
    if (!stale()) ctx.toast(tr('coding.goto.failed', { message: translateMessage((err as Error).message) }))
    return
  }
  if (stale()) return
  if (found) openHit(target.ref, { path: found, line: 1, column: 1, text: '' }, ctx.toast)
  else ctx.toast(tr('coding.goto.importNotFound', { spec }))
}

/**
 * 查引用：全局搜索的「项目文件」，填好名字，整词、区分大小写。
 * 先把焦点放回编辑器：从右键菜单、提示条按钮来的，搜索框记下的「关掉后回到哪」是马上要消失的按钮
 */
function referencesFor(view: EditorView, target: GotoTarget, name: string): void {
  view.focus()
  openSearchWith({
    text: name,
    scope: 'files',
    options: { caseSensitive: true, wholeWord: true, regex: false },
    ref: target.ref,
  })
}

/** 查引用（Shift+F12、右键菜单）：pos 不给时用光标位置 */
export function findReferences(view: EditorView, pos = view.state.selection.main.head): void {
  const ctx = view.state.facet(contextFacet)
  const target = ctx?.target()
  if (!ctx || !target) return
  const name = symbolAt(view.state, pos)
  if (name) referencesFor(view, target, name)
  else ctx.toast(tr('coding.goto.noSymbol'))
}

/** 跳定义（Ctrl+点击、F12、右键菜单）：pos 不给时用光标位置 */
export async function goToDefinition(view: EditorView, pos = view.state.selection.main.head): Promise<void> {
  const ctx = view.state.facet(contextFacet)
  const target = ctx?.target()
  if (!ctx || !target) return
  const seq = (requests.get(view) ?? 0) + 1
  requests.set(view, seq)
  // 等结果期间又发起了一次、或者编辑器已经不在界面上（切走了标签）：这次的结果不要了
  const stale = (): boolean => requests.get(view) !== seq || !view.dom.isConnected
  const lang = definitionLanguage(target.path)
  const line = view.state.doc.lineAt(pos)
  const imports = importLanguage(lang)
  const spec = imports ? importSpecAt(line.text, pos - line.from, imports) : null
  if (spec && imports) return openImport(ctx, target, spec.spec, imports, stale)
  const id = identifierAt(line.text, pos - line.from)
  if (!id || isKeyword(id.name, target.path)) {
    ctx.toast(tr('coding.goto.noSymbol'))
    return
  }
  const name = id.name
  const notFound = (): void =>
    ctx.toast(tr('coding.goto.notFound', { name }), {
      action: { label: tr('coding.goto.references'), run: () => referencesFor(view, target, name) },
    })
  if (!lang) return notFound()
  // 1. 当前文件里：有就直接跳（几处时挑光标上面最近的那处，局部变量多半就是它）；光标所在的这行就是声明时不算
  const text = view.state.doc.toString()
  const local = fileDeclarations(text, target.path, lang, name)
  const others = local.filter(n => n !== line.number)
  if (others.length) {
    jumpTo(view, others.filter(n => n < line.number).at(-1) ?? others[0], name)
    return
  }
  // 2. 项目里
  view.dom.classList.add('cm-goto-busy')
  let hits: DefinitionHit[]
  try {
    hits = await projectDefinitions(target, lang, name)
  } catch (err) {
    if (!stale()) ctx.toast(tr('coding.goto.failed', { message: translateMessage((err as Error).message) }))
    return
  } finally {
    view.dom.classList.remove('cm-goto-busy')
  }
  if (stale()) return
  const ranked = rankDefinitionHits(hits, target.path, imports ? importSpecs(text, imports) : [], imports)
  if (!ranked.length) {
    // 点的就是声明本身、项目里也没有别处：直接查引用
    if (local.includes(line.number)) referencesFor(view, target, name)
    else notFound()
    return
  }
  if (ranked.length === 1) return openHit(target.ref, ranked[0], ctx.toast)
  // 等的期间文档可能变短了：位置按现在的文档收一下
  const at = Math.min(pos, view.state.doc.length)
  const items = ranked.slice(0, PICKER_MAX)
  view.dispatch({ effects: setPicker.of({ items, ref: target.ref, selected: 0, tooltip: pickerTooltip(at, items) }) })
}

const gotoTheme = EditorView.theme({
  '.cm-goto-link': { textDecoration: 'underline', textUnderlineOffset: '2px', cursor: 'pointer' },
  '&.cm-goto-busy .cm-content': { cursor: 'progress' },
  '.cm-tooltip.cm-goto-picker': {
    minWidth: '280px',
    maxWidth: 'min(560px, 90vw)',
    padding: '4px',
    border: '1px solid var(--border-card)',
    borderRadius: 'var(--radius-md)',
    boxShadow: 'var(--shadow-popover)',
    fontFamily: 'var(--font-sans)',
  },
  '.cm-goto-picker-title': { padding: '2px 8px 4px', fontSize: 'var(--text-label)', color: 'var(--text-faint)' },
  '.cm-goto-picker-list': { maxHeight: '260px', overflowY: 'auto' },
  '.cm-goto-picker-item': {
    display: 'flex',
    flexDirection: 'column',
    gap: '1px',
    width: '100%',
    padding: '4px 8px',
    border: 'none',
    borderRadius: '6px',
    background: 'transparent',
    color: 'var(--text)',
    textAlign: 'left',
    cursor: 'pointer',
    font: 'inherit',
  },
  '.cm-goto-picker-item:hover': { background: 'var(--bg-hover)' },
  '.cm-goto-picker-item[aria-selected="true"]': { background: 'var(--accent-soft)' },
  '.cm-goto-picker-path': {
    fontSize: 'var(--text-meta)',
    color: 'var(--text-muted)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  '.cm-goto-picker-path strong': { fontWeight: '600', color: 'var(--text)' },
  '.cm-goto-picker-code': {
    fontFamily: 'var(--font-mono)',
    fontSize: 'var(--text-label)',
    color: 'var(--text-faint)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'pre',
  },
})

/** 装在代码编辑器上：Ctrl 悬停下划线、Ctrl+点击、F12 / Shift+F12、多处定义的小列表 */
export function gotoDefinition(ctx: GotoContext): Extension {
  return [
    contextFacet.of(ctx),
    linkField,
    pickerField,
    hoverPlugin,
    gotoTheme,
    // 失焦就收起列表（点列表本身不会失焦：mousedown 拦掉了）
    EditorView.focusChangeEffect.of((state, focusing) =>
      !focusing && state.field(pickerField, false) ? setPicker.of(null) : null,
    ),
    Prec.highest(
      keymap.of([
        { key: 'ArrowDown', run: view => movePicker(view, 1) },
        { key: 'ArrowUp', run: view => movePicker(view, -1) },
        { key: 'Enter', run: view => acceptPicker(view) },
        {
          key: 'Escape',
          run: view => {
            if (!view.state.field(pickerField, false)) return false
            view.dispatch({ effects: setPicker.of(null) })
            return true
          },
        },
      ]),
    ),
    Prec.high([
      keymap.of([
        {
          key: 'F12',
          run: view => {
            void goToDefinition(view)
            return true
          },
        },
        {
          key: 'Shift-F12',
          run: view => {
            findReferences(view)
            return true
          },
        },
      ]),
      // Ctrl+点击名字跳定义；点在别处（空白、符号上）照旧是加一个光标（clickAddsSelectionRange）
      EditorView.domEventHandlers({
        mousedown(e, view) {
          if (e.button !== 0 || !modHeld(e)) return false
          const target = view.state.facet(contextFacet)?.target()
          const pos = view.posAtCoords({ x: e.clientX, y: e.clientY })
          if (!target || pos === null) return false
          const range = linkAt(view.state, pos, target.path)
          if (!range || !over(view, range, e.clientX, e.clientY)) return false
          e.preventDefault()
          view.dispatch({ selection: { anchor: pos }, userEvent: 'select.pointer' })
          view.focus()
          void goToDefinition(view, pos)
          return true
        },
      }),
    ]),
  ]
}
