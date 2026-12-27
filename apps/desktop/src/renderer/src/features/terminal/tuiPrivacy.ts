// 会话终端直播画面（docs/ui/stream-privacy.md §4）。只读 xterm 已解析的缓冲区，协议、选区、复制仍用原终端。
import type { IBuffer, IBufferLine } from '@xterm/xterm'
import { isSecretFile, levelOf, mergeRanges, type PrivacyState, type PrivateRange } from '../../../../shared/privacy'
import { MASK } from '../../../../shared/secrets/scan'

export function tuiPrivacyMode(state: PrivacyState, remote: boolean): 'open' | 'masked' | 'covered' {
  // allow.terminal 是普通终端的临时放行，不能把会话终端一起放出去。
  if (!state.on || !state.hide.terminal) return 'open'
  return !remote && levelOf(state.hide) === 'standard' ? 'masked' : 'covered'
}

interface SafeRow {
  text: string
  ranges: PrivateRange[]
  file?: 'start' | 'more'
}
export type TuiFrame = { rows: SafeRow[]; count: number } | 'code' | 'unsafe'

// 分批写进来的值不能等满足完整密钥规则的长度再遮。也处理终端常用的无引号表格、短密码、登录码。
const ASSIGN =
  /(?:\b[\w.-]{0,48}(?:key|token|password|passwd|secret|credential|authorization|login[_-]?code|pairing[_-]?code)|验证码|配对码|登录码|密钥|密码)["']?\s*(?:[:=：]\s*|\s{2,})(?:bearer\s+|basic\s+)?["']?([^\s"'&,;]+)/gi
const PREFIX = /\b(?:sk-|gh[pousr]_|github_pat_|glpat-|xox[baprs]-|AKIA|ASIA|AIza|eyJ)[\w.+/-]+/g
const ARG = /(?:^|\s)(?:--?(?:token|api-key|password|secret)|bearer|basic)\s+["']?([^\s"',;]+)/gi
const EMAIL = /[\w.+-]{1,64}@[\w.-]*/g
const CODE =
  /(?:扫码登录|扫描.{0,8}二维码|(?:scan|login|sign in).{0,36}qr[ -]?code|qr[ -]?code.{0,30}(?:login|sign in|scan))/i
// 进度条常是单色连在一起的 █，不能一条就把整个会话盖掉。
const BLOCKS = /(?:[█▀▄▌▐■⬛⬜][ \t]*){8}/u
const TOOL =
  /(?:\b(?:Read|Edit|Write|Update|cat|type|Get-Content|less|more|head|tail|bat|printenv|source)\b|读取|查看|打开)[\s(:"'：]/i
const BOUNDARY = /^\s*(?:[●⏺•❯›]\s+|[─━]{8,})/u
const PEM = /-----BEGIN [A-Z ]*PRIVATE KEY-----/

function readsSecret(text: string): boolean {
  if (PEM.test(text) || /\b(?:printenv\b|Get-ChildItem\s+Env:)/i.test(text)) return true
  if (!TOOL.test(text)) return false
  return text.split(/[\s(),:"'<>|=]+/).some(name => isSecretFile(name))
}

// 有的命令行二维码只打印不同底色的空格，纯文本匹配看不到。
function alternatingBackgrounds(line: IBufferLine): boolean {
  let changes = 0
  let last = -1
  for (let x = 0; x < line.length; x++) {
    const bg = line.getCell(x)?.getBgColor() ?? -1
    if (bg !== last && ++changes >= 6) return true
    last = bg
  }
  return false
}

function valueRanges(text: string, parts: string[]): PrivateRange[] {
  const out: PrivateRange[] = []
  for (const pattern of [ASSIGN, PREFIX, ARG, EMAIL]) {
    for (const m of text.matchAll(pattern)) {
      const end = m.index + m[0].length
      out.push({ start: end - (m[1] ?? m[0]).length, end, to: MASK })
    }
  }
  // xterm 缩窄时可能直接截掉光标所在逻辑行每一行的右半边（包括 KEY= 前缀），
  // 保留 isWrapped。遇到这种跨行的混合标识符，宁可多遮一个词也不单独放出尾段。
  if (parts.length > 1) {
    let row = 0
    let next = parts[0].length
    for (const m of text.matchAll(/[\w./+@-]+/g)) {
      while (row + 1 < parts.length && next <= m.index) next += parts[++row].length
      const end = m.index + m[0].length
      if (next < end && /[_@\d]|[a-z][A-Z]|[A-Z][a-z]/.test(m[0])) out.push({ start: m.index, end, to: MASK })
    }
  }
  return out
}

/** 屏幕上下都可能从折行中间截断。取得整条逻辑行做匹配，再按 UTF-16 下标切回物理行。 */
export function tuiFrame(
  buffer: Pick<IBuffer, 'viewportY' | 'getLine'>,
  height: number,
  rangesOf: (text: string) => PrivateRange[],
): TuiFrame {
  const top = buffer.viewportY
  const end = top + height
  const rows: SafeRow[] = []
  let count = 0
  let blockRows = 0
  let file = false
  let firstFileRow = true
  // 回滚到敏感输出中间时，找上一条工具边界。限制极长行/无边界输出的同步工作量。
  let start = top
  while (start > 0) {
    const line = buffer.getLine(start)
    if (!line) return 'unsafe'
    if (!line.isWrapped && BOUNDARY.test(line.translateToString(true))) break
    if (top - start >= 512) return 'unsafe'
    start--
  }
  if (buffer.getLine(start)?.isWrapped) return 'unsafe'
  for (let i = start; i < end; ) {
    const first = i
    const parts: string[] = []
    let text = ''
    do {
      const line = buffer.getLine(i)
      if (!line) return 'unsafe'
      i++
      const part = line.translateToString(!buffer.getLine(i)?.isWrapped)
      if (i > top && part.length >= 8 && !part.trim() && alternatingBackgrounds(line)) return 'code'
      text += part
      if (text.length > 16384) return 'unsafe'
      parts.push(part)
    } while (buffer.getLine(i)?.isWrapped)

    if (BOUNDARY.test(text)) file = false
    const reading = readsSecret(text)
    // 独立的工具标题仍可读，内容从下一行起隐藏。边界不清时连标题一起遮住。
    const heading = reading && /^\s*[●⏺•]?\s*Read\([^()]+\)\s*$/i.test(text)
    if (reading) file = true
    if (!file) firstFileRow = true
    if (i <= top) continue
    if (CODE.test(text)) return 'code'
    if (BLOCKS.test(text) && (++blockRows >= 2 || /[▀▄▌▐⬛⬜]|█ +█/u.test(text))) return 'code'
    const ranges = file && !heading ? [] : mergeRanges([...rangesOf(text), ...valueRanges(text, parts)])
    let at = 0
    for (const [index, part] of parts.entries()) {
      const y = first + index
      const offset = at
      at += part.length
      if (y < top || y >= end) continue
      if (file && !heading) {
        if (firstFileRow) count++
        rows.push({ text: '', ranges: [], file: firstFileRow ? 'start' : 'more' })
        firstFileRow = false
        continue
      }
      const cuts: PrivateRange[] = []
      for (const r of ranges) {
        if (r.start >= at || r.end <= offset) continue
        const begins = r.start >= offset || y === top
        if (begins) count++
        cuts.push({
          start: Math.max(0, r.start - offset),
          end: Math.min(part.length, r.end - offset),
          to: begins ? r.to : '',
        })
      }
      rows.push({ text: part, ranges: cuts })
    }
  }
  return { rows, count }
}
