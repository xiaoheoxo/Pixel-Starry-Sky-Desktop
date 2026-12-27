// 直播隐私模式的遮挡器（docs/ui/stream-privacy.md §2）：开着时盯住整个页面，文字和悬停提示在画出来之前换成占位。
// - 密钥、邮箱、IP、用户文件夹按格式认，任何页面都管，新加的页面不用另外处理；
// - 认不出格式的（余额、账号名、机器名、别的对话的名称）由组件标 data-private="哪一项"，整个元素的文字都换掉；
//   只有 title / aria-label 里有的标 data-private-label；标了 data-peek 的点两次显示 10 秒；
// - 值已知的（余额、机器地址、别的对话的名称）用 setKnown 登记，不用逐处标。
// 换的是文字节点的内容，不增删节点：React 只在自己的值变了时才写，写了这里再换一次；关掉时放回原文。
// MutationObserver 的回调在绘制之前跑，不会闪出原文。模糊是画在固定占位上的，不是把原文糊掉（糊掉的看得出长度，可能被还原）。
// 可编辑的区域（输入框、代码编辑器）不能改内容，改了会存回去：文字盖成实心色块。
import { tr } from '../../i18n/core'
import {
  isHidden,
  mergeRanges,
  PRIVACY_KINDS,
  privateRanges,
  type PrivateRange,
  type PrivacyTopic,
} from '../../../../shared/privacy'
import { getPrivacy, subscribePrivacy } from './store'

const MASK = '••••••'
const PEEK_MS = 10_000
const ARM_MS = 3_000
const LABELS = ['title', 'aria-label', 'placeholder', 'alt'] as const
/** 终端原画面和打码副本由终端自己处理；mermaid 临时节点改了会把占位画进图里、还存进缓存 */
const SKIP = 'script,style,noscript,.terminal-xterm,[data-tui-mirror],[id^="dmermaid-"]'
/** 代码编辑器不管能不能编辑都算（只读副本是 contenteditable=false）：它发现文字被改会写回来，两边互相改就卡死 */
const EDITABLE = '.cm-content,[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]'
/** 这些标签里的文字和旁边的连成一句：高亮把 KEY=值 切成了几个 span，要合起来认 */
const INLINE = new Set(
  'A ABBR B BDI BDO CITE CODE EM FONT I INS DEL KBD MARK Q S SAMP SMALL SPAN STRONG SUB SUP U VAR'.split(' '),
)
/** 只在这些里合起来认：别处并排的 span 多半是两样东西（邮箱 + 套餐标签），连起来会多吃 */
const JOINED = 'pre,code,.cm-content'
/** 一段太长就不合起来认，只逐个节点认 */
const JOIN_MAX = 200_000

interface Rec {
  orig: string
  shown: string
}
const texts = new Map<Text, Rec>()
const labels = new Map<Element, Map<string, { orig: string | null; shown: string }>>()
const marks = new Map<Text, AbstractRange[]>()
const peeking = new Map<Element, number>()
let armed: { el: Element; timer: number } | null = null

const supported = typeof Highlight !== 'undefined' && typeof CSS !== 'undefined' && 'highlights' in CSS
const blur = supported ? new Highlight() : null
const solid = supported ? new Highlight() : null

/** 已知的私密文字（features/privacy/PrivacyHost.tsx 登记）。anywhere：出现在哪儿都藏；
 * exact：名称这类可能是普通词的，只有一段文字正好等于它时才藏（提示文字里带着它也算） */
interface Known {
  topic: PrivacyTopic
  anywhere?: readonly string[]
  exact?: readonly string[]
}
const known = new Map<string, Known & { names: Set<string> }>()
const knownListeners = new Set<() => void>()
export function subscribeKnown(fn: () => void): () => void {
  knownListeners.add(fn)
  return () => knownListeners.delete(fn)
}
export function setKnown(source: string, value: Known): void {
  const before = known.get(source)
  if (before && String(before.anywhere) === String(value.anywhere) && String(before.exact) === String(value.exact))
    return
  known.set(source, { ...value, names: new Set(value.exact) })
  for (const fn of knownListeners) fn()
  if (observer) refresh(document.body)
}
function knownRanges(text: string, label = false): PrivateRange[] {
  const out: PrivateRange[] = []
  const state = getPrivacy()
  const all = (needle: string): void => {
    for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length))
      out.push({ start: at, end: at + needle.length, to: MASK })
  }
  for (const k of known.values()) {
    if (!isHidden(state, k.topic)) continue
    k.anywhere?.forEach(all)
    if (label) for (const name of k.names) all(name)
    else if (k.names.has(text.trim())) out.push({ start: 0, end: text.length, to: MASK })
  }
  return out
}
export const rangesOf = (text: string, label = false): PrivateRange[] =>
  mergeRanges([...knownRanges(text, label), ...privateRanges(getPrivacy(), text)])

const originalOf = (node: Text): string => {
  const rec = texts.get(node)
  return rec && node.data === rec.shown ? rec.orig : node.data
}

function clearMarks(node: Text): void {
  for (const range of marks.get(node) ?? []) {
    blur?.delete(range)
    solid?.delete(range)
  }
  marks.delete(node)
}
function mark(node: Text, start: number, end: number, layer: Highlight | null): void {
  if (!layer || end <= start) return
  const range = new StaticRange({ startContainer: node, startOffset: start, endContainer: node, endOffset: end })
  layer.add(range)
  marks.set(node, [...(marks.get(node) ?? []), range])
}

function show(node: Text, orig: string, shown: string): void {
  if (node.data !== shown) node.data = shown
  if (orig === shown) texts.delete(node)
  else texts.set(node, { orig, shown })
}

/** 元素上标的是哪一项；没标、这一项不藏、正在临时显示时为 null */
function topicOf(el: Element, attr = 'data-private'): PrivacyTopic | null {
  const topic = el.getAttribute(attr) as PrivacyTopic | null
  return topic && isHidden(getPrivacy(), topic) && !peeking.has(el) ? topic : null
}
function markedAncestor(node: Node): Element | null {
  for (
    let el = node.parentElement?.closest('[data-private]') ?? null;
    el;
    el = el.parentElement?.closest('[data-private]') ?? null
  )
    if (topicOf(el)) return el
  return null
}

const blockOf = (node: Node): Element | null => {
  let el = node.parentElement
  while (el?.parentElement && INLINE.has(el.tagName)) el = el.parentElement
  return el
}

/** 一个块里直接连在一起的文字节点（里面别的块归它们自己） */
function textsIn(block: Element): Text[] {
  const out: Text[] = []
  const walk = (el: Node): void => {
    for (let c = el.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === Node.TEXT_NODE) out.push(c as Text)
      else if (c.nodeType === Node.ELEMENT_NODE && INLINE.has((c as Element).tagName)) walk(c)
    }
  }
  walk(block)
  return out
}

function veilBlock(block: Element): void {
  if (!block.isConnected || block.closest(SKIP)) return
  const editable = !!block.closest(EDITABLE)
  const nodes: { node: Text; orig: string; at: number }[] = []
  const covered = new Set<Element>()
  let joined = ''
  for (const node of textsIn(block)) {
    const orig = originalOf(node)
    const owner = editable ? null : markedAncestor(node)
    if (owner) {
      clearMarks(node)
      // 整个元素只留一段占位：看不出原来有几段、多长
      const first = !!orig.trim() && !covered.has(owner)
      if (first) covered.add(owner)
      const asking = first && armed?.el === owner
      show(node, orig, asking ? tr('privacy.confirm') : first ? MASK : '')
      if (first && !asking) mark(node, 0, MASK.length, blur)
      continue
    }
    nodes.push({ node, orig, at: joined.length })
    joined += orig
  }
  const ranges: PrivateRange[] = []
  for (const n of nodes)
    for (const r of rangesOf(n.orig)) ranges.push({ ...r, start: r.start + n.at, end: r.end + n.at })
  if (nodes.length > 1 && joined.length <= JOIN_MAX && block.closest(JOINED)) ranges.push(...rangesOf(joined))
  const merged = mergeRanges(ranges)
  for (const { node, orig, at } of nodes) {
    if (!merged.length && !texts.has(node) && !marks.has(node)) continue
    clearMarks(node)
    let shown = ''
    let from = 0
    const spots: [number, number][] = []
    for (const r of merged) {
      const start = Math.max(0, r.start - at)
      const end = Math.min(orig.length, r.end - at)
      if (end <= start) continue
      if (editable) {
        spots.push([start, end])
        continue
      }
      shown += orig.slice(from, start)
      // 一处跨了几个节点：占位写在第一个里，后面的删掉
      if (r.start >= at) {
        if (r.to !== '~') spots.push([shown.length, shown.length + r.to.length])
        shown += r.to
      }
      from = end
    }
    if (!editable) show(node, orig, shown + orig.slice(from))
    for (const [start, end] of spots) mark(node, start, end, editable ? solid : blur)
  }
}

function setLabel(el: Element, attr: string, shown: string | null): void {
  const recs = labels.get(el)
  const rec = recs?.get(attr)
  const now = el.getAttribute(attr)
  const orig = rec && now === rec.shown ? rec.orig : now
  if (shown === null || shown === orig) {
    if (rec) {
      recs!.delete(attr)
      if (!recs!.size) labels.delete(el)
      if (now === rec.shown) {
        if (rec.orig === null) el.removeAttribute(attr)
        else el.setAttribute(attr, rec.orig)
      }
    }
    return
  }
  if (now !== shown) el.setAttribute(attr, shown)
  labels.set(el, (recs ?? new Map()).set(attr, { orig, shown }))
}

function veilLabels(el: Element): void {
  const topic = topicOf(el) ?? topicOf(el, 'data-private-label')
  for (const attr of LABELS) {
    const now = el.getAttribute(attr)
    const rec = labels.get(el)?.get(attr)
    if (now === null && !rec) continue
    const orig = rec && now === rec.shown ? rec.orig : now
    if (orig === null) continue
    if (topic) setLabel(el, attr, tr('privacy.cover.secret'))
    else {
      let shown = orig
      const ranges = rangesOf(orig, true)
      for (const r of ranges.reverse()) shown = shown.slice(0, r.start) + r.to + shown.slice(r.end)
      setLabel(el, attr, shown)
    }
  }
  if (el.hasAttribute('data-peek')) el.toggleAttribute('data-peeking', peeking.has(el))
  // 能临时显示的：不是按钮的元素也要能用键盘点
  if (el.hasAttribute('data-peek') && !el.matches('button,a')) {
    const can = topicOf(el) !== null
    setLabel(el, 'role', can ? 'button' : null)
    setLabel(el, 'tabindex', can ? '0' : null)
  }
  // 输入框的值不在页面文字里：像密钥、邮箱的用圆点显示（globals.css），不改值
  if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.type !== 'password')
    el.toggleAttribute('data-private-value', rangesOf(el.value).length > 0)
}

/** 收集一棵子树里要处理的块和元素 */
function collect(root: Node, blocks: Set<Element>, els: Set<Element>): void {
  const add = (node: Text): void => {
    // 这两种的文字就是它的值，改了会存回去：输入框由 globals.css 显示成圆点
    if (node.parentElement?.matches('textarea,option:not([value])')) return
    const block = blockOf(node)
    if (block) blocks.add(block)
  }
  if (root.nodeType === Node.TEXT_NODE) return add(root as Text)
  if (root.nodeType !== Node.ELEMENT_NODE || (root as Element).closest(SKIP)) return
  els.add(root as Element)
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, node =>
    node.nodeType === Node.ELEMENT_NODE && (node as Element).matches(SKIP)
      ? NodeFilter.FILTER_REJECT
      : NodeFilter.FILTER_ACCEPT,
  )
  for (let n = walker.nextNode(); n; n = walker.nextNode())
    if (n.nodeType === Node.TEXT_NODE) add(n as Text)
    else els.add(n as Element)
}

function run(blocks: Set<Element>, els: Set<Element>): void {
  for (const block of blocks) veilBlock(block)
  for (const el of els) if (el.isConnected) veilLabels(el)
  // 上面自己改出来的变化不用再处理一遍
  observer?.takeRecords()
}
function refresh(root: Node): void {
  const blocks = new Set<Element>(),
    els = new Set<Element>()
  collect(root, blocks, els)
  run(blocks, els)
}

/** 从页面拿掉的节点：放回原文再忘掉 */
function prune(): void {
  for (const [node, rec] of texts)
    if (!node.isConnected) {
      if (node.data === rec.shown) node.data = rec.orig
      texts.delete(node)
    }
  for (const node of marks.keys()) if (!node.isConnected) clearMarks(node)
  for (const el of labels.keys())
    if (!el.isConnected) for (const attr of [...labels.get(el)!.keys()]) setLabel(el, attr, null)
  for (const el of peeking.keys()) if (!el.isConnected) peeking.delete(el)
}

/** 元素里的原文：从页面读文字再拿去用（复制、发给 AI、存起来）的地方用它，不然拿到的是占位 */
export function originalText(el: Element): string {
  if (!texts.size) return el.textContent ?? ''
  let out = ''
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) out += originalOf(n as Text)
  return out
}
/** 选区里的原文；端点落在换过的文字里时取那一整段。同步换回去读完就放回来，不会画出来 */
export function originalSelection(range: Range): string {
  const nodes = [...texts].filter(([node]) => range.intersectsNode(node))
  const selection = window.getSelection()
  if (!nodes.length || !selection) return selection?.toString() ?? ''
  const { startContainer, startOffset, endContainer, endOffset } = range
  const changed = new Set<Node>(nodes.map(([node]) => node))
  const restore = selection.rangeCount ? selection.getRangeAt(0) : null
  const saved = restore && [restore.startContainer, restore.startOffset, restore.endContainer, restore.endOffset]
  for (const [node, rec] of nodes) node.data = rec.orig
  const full = document.createRange()
  full.setStart(startContainer, changed.has(startContainer) ? 0 : startOffset)
  full.setEnd(endContainer, changed.has(endContainer) ? (endContainer as Text).length : endOffset)
  selection.removeAllRanges()
  selection.addRange(full)
  const text = selection.toString()
  for (const [node, rec] of nodes) node.data = rec.shown
  selection.removeAllRanges()
  if (saved) {
    const back = document.createRange()
    back.setStart(saved[0] as Node, saved[1] as number)
    back.setEnd(saved[2] as Node, saved[3] as number)
    selection.addRange(back)
  }
  // 换来换去时标记的位置丢了：重画
  for (const [node] of nodes) {
    const block = blockOf(node)
    if (block) veilBlock(block)
  }
  observer?.takeRecords()
  return text
}

let observer: MutationObserver | null = null
function onMutations(records: MutationRecord[]): void {
  const blocks = new Set<Element>(),
    els = new Set<Element>()
  let removed = false
  for (const r of records) {
    if (r.type === 'attributes') {
      const el = r.target as Element
      if (r.attributeName === 'data-private') collect(el, blocks, els)
      else els.add(el)
    } else if (r.type === 'characterData') collect(r.target, blocks, els)
    else {
      for (const n of r.addedNodes) collect(n, blocks, els)
      if (r.removedNodes.length) {
        removed = true
        // 少了一段，剩下的连起来可能不一样
        const target = r.target as Element
        blocks.add(INLINE.has(target.tagName) ? (blockOf(target) ?? target) : target)
      }
    }
  }
  if (removed) prune()
  run(blocks, els)
}

const onInput = (e: Event): void => {
  if (e.target instanceof Element) veilLabels(e.target)
}

function peekAt(target: EventTarget | null): boolean {
  const el = target instanceof Element ? target.closest('[data-peek]') : null
  if (!el || !topicOf(el)) return false
  if (armed?.el === el) {
    disarm()
    peeking.set(
      el,
      window.setTimeout(() => hideAgain(el), PEEK_MS),
    )
  } else {
    disarm()
    armed = {
      el,
      timer: window.setTimeout(() => {
        disarm()
        refresh(el)
      }, ARM_MS),
    }
  }
  refresh(el)
  return true
}
function disarm(): void {
  if (!armed) return
  clearTimeout(armed.timer)
  const { el } = armed
  armed = null
  if (observer) refresh(el)
}
function hideAgain(el: Element): void {
  peeking.delete(el)
  if (observer) refresh(el)
}
const onClick = (e: MouseEvent): void => {
  if (!peekAt(e.target)) return
  e.preventDefault()
  e.stopPropagation()
}
const onKey = (e: KeyboardEvent): void => {
  if ((e.key !== 'Enter' && e.key !== ' ') || !(e.target instanceof Element) || !e.target.matches('[data-peek]')) return
  if (peekAt(e.target)) e.preventDefault()
}

/** 按现在的设置重来一遍：根元素上写明藏哪几项（globals.css 用），开着就盯住页面，关掉放回原文 */
function apply(): void {
  const state = getPrivacy()
  const root = document.documentElement
  for (const [, timer] of peeking) clearTimeout(timer)
  peeking.clear()
  if (armed) clearTimeout(armed.timer)
  armed = null
  if (!state.on) {
    root.removeAttribute('data-privacy')
    root.removeAttribute('data-hide-tui')
    if (!observer) return
    observer.disconnect()
    observer = null
    document.removeEventListener('input', onInput, true)
    document.removeEventListener('click', onClick, true)
    document.removeEventListener('keydown', onKey, true)
    refresh(document.body)
    return
  }
  root.setAttribute('data-privacy', ['secret', 'code', ...PRIVACY_KINDS.filter(k => isHidden(state, k))].join(' '))
  // 会话终端不跟着普通终端的临时放行走。同步盖住原画面，不等 React 挂好副本。
  root.toggleAttribute('data-hide-tui', state.hide.terminal)
  if (!observer) {
    observer = new MutationObserver(onMutations)
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [...LABELS, 'data-private', 'data-private-label'],
    })
    document.addEventListener('input', onInput, true)
    document.addEventListener('click', onClick, true)
    document.addEventListener('keydown', onKey, true)
  }
  refresh(document.body)
}

/** 每个窗口的入口调一次，在 React 渲染之前 */
export function startPrivacyVeil(): void {
  if (blur && solid) {
    CSS.highlights.set('privacy-blur', blur)
    CSS.highlights.set('privacy-solid', solid)
  }
  subscribePrivacy(apply)
  apply()
}
