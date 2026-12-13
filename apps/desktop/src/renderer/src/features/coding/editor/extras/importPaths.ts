// 跳定义用到的 import 路径（docs/ui/feature-gaps-batch2.md §3），纯函数：光标下的 import 路径、按扩展名和 index.* 补全的
// 候选文件、找不到时按路径结尾搜的尾巴、当前文件 import 了哪些（多个定义时排前面）。
// 路径都相对项目、用 /；附加文件夹里的带「::N/」前缀（docs/ui/multi-root-projects.md §3.4），算相对路径时原样留着
export type ImportLanguage = 'js' | 'py'

export interface ImportSpec {
  spec: string
  /** 行内偏移（0 起），to 不含：只是路径本身，不含引号 */
  from: number
  to: number
}

const FOLDER = /^::\d+\//
const JS_EXTS = ['.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.svelte', '.json']
const INDEX_EXTS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']
/** TS 的 ESM 写法 import './a.js' 实际文件是 a.ts */
const TS_FOR_JS: Record<string, string[]> = {
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts'],
}
/** 字符串前面是这些时它是 import 路径：from '…'、import '…'、import('…')、require('…') */
const JS_BEFORE = /(?:\bfrom|\bimport|\bimport\s*\(|\brequire\s*\()\s*$/

/** 行里 column（0 起）处的 import 路径；不在 import 路径上为 null */
export function importSpecAt(line: string, column: number, lang: ImportLanguage): ImportSpec | null {
  if (lang === 'js') {
    for (const m of line.matchAll(/(['"])((?:\\.|(?!\1)[^\\])*)\1/g)) {
      const start = m.index
      const end = start + m[0].length
      if (column < start || column > end) continue
      if (!m[2] || !JS_BEFORE.test(line.slice(0, start))) return null
      return { spec: m[2], from: start + 1, to: end - 1 }
    }
    return null
  }
  // from a.b import c：模块名；import a.b, c as d：每个模块名
  const from = /^(\s*from\s+)([.\w]+)\s+import\b/.exec(line)
  if (from) {
    const start = from[1].length
    const end = start + from[2].length
    return column >= start && column <= end ? { spec: from[2], from: start, to: end } : null
  }
  const head = /^\s*import\s+/.exec(line)
  if (!head) return null
  // 行尾注释不算：只截掉后面，前面的偏移不变
  for (const m of line
    .slice(head[0].length)
    .replace(/#.*/, '')
    .matchAll(/([\w.]+)(?:\s+as\s+\w+)?/g)) {
    const start = head[0].length + m.index
    const end = start + m[1].length
    if (column >= start && column <= end) return { spec: m[1], from: start, to: end }
  }
  return null
}

/** 文件里所有 import 的路径 / 模块名（注释里的也会算进来，只用来排序，不碍事） */
export function importSpecs(text: string, lang: ImportLanguage): string[] {
  if (lang === 'js')
    return [...text.matchAll(/(?:\bfrom|\bimport|\bimport\s*\(|\brequire\s*\()\s*(['"])([^'"\n]+)\1/g)].map(m => m[2])
  const specs: string[] = []
  for (const m of text.matchAll(/^\s*from\s+([.\w]+)\s+import\b/gm)) specs.push(m[1])
  for (const m of text.matchAll(/^\s*import\s+([^\n#]+)/gm))
    for (const part of m[1].split(',')) {
      const name = /^\s*([\w.]+)/.exec(part)?.[1]
      if (name) specs.push(name)
    }
  return specs
}

const splitFolder = (path: string): [string, string] => {
  const prefix = FOLDER.exec(path)?.[0] ?? ''
  return [prefix, path.slice(prefix.length)]
}
/** 路径所在的文件夹（保留前缀）；在根上时是前缀本身（主文件夹为空串） */
export function dirOf(path: string): string {
  const [prefix, rest] = splitFolder(path)
  const at = rest.lastIndexOf('/')
  return prefix + (at < 0 ? '' : rest.slice(0, at))
}
const baseOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
/** 文件夹下的名字；文件夹是根（空串、只有前缀）时不多加 / */
const child = (dir: string, name: string): string => (!dir || dir.endsWith('/') ? dir + name : `${dir}/${name}`)

/** 从 fromPath 所在文件夹按相对路径走；走出项目根时为 null */
function resolveFrom(fromPath: string, rel: string): string | null {
  const [prefix, rest] = splitFolder(fromPath)
  const parts = rest.split('/').slice(0, -1)
  for (const seg of rel.split('/')) {
    if (!seg || seg === '.') continue
    if (seg !== '..') parts.push(seg)
    else if (!parts.length) return null
    else parts.pop()
  }
  return prefix + parts.join('/')
}

/** 从项目根（主文件夹为空串，附加文件夹是前缀）到 fromPath 所在文件夹的每一层，根在前 */
function ancestors(fromPath: string): string[] {
  const [prefix, rest] = splitFolder(fromPath)
  const parts = rest.split('/').slice(0, -1)
  return [prefix, ...parts.map((_, i) => prefix + parts.slice(0, i + 1).join('/'))]
}

const isRelative = (spec: string): boolean => /^\.\.?(?:\/|$)/.test(spec)

/** Python 的 .a.b / ..a：按点数往上走，返回模块所在的路径（不带扩展名）；不是相对写法为 null */
function pythonRelative(spec: string, fromPath: string): string | null {
  const dots = /^\.*/.exec(spec)![0].length
  if (!dots) return null
  const dir = resolveFrom(
    fromPath,
    dots === 1
      ? '.'
      : Array(dots - 1)
          .fill('..')
          .join('/'),
  )
  if (dir === null) return null
  const rest = spec.slice(dots).split('.').filter(Boolean).join('/')
  return rest ? child(dir, rest) : dir
}

/**
 * import 路径可能对应的文件，按优先顺序；包名（react）返回空。
 * 别名（@/x、~/x、src/x）和 Python 的绝对 import 不读配置：从项目根往下到当前文件夹，每层都当根试一遍（根在前）
 */
export function importCandidates(spec: string, fromPath: string, lang: ImportLanguage): string[] {
  const list: string[] = []
  if (lang === 'js') {
    if (!isRelative(spec)) {
      const tail = importTail(spec, lang)
      for (const base of tail ? ancestors(fromPath).map(root => child(root, tail)) : [])
        list.push(base, ...JS_EXTS.map(e => base + e), ...INDEX_EXTS.map(e => child(base, 'index' + e)))
      return [...new Set(list)]
    }
    const base = resolveFrom(fromPath, spec)
    if (base === null) return []
    const folderOnly = spec.endsWith('/') || /(?:^|\/)\.\.?$/.test(spec)
    if (!folderOnly) {
      list.push(base)
      const ext = /\.[cm]?jsx?$/.exec(base)?.[0]
      if (ext) list.push(...TS_FOR_JS[ext].map(e => base.slice(0, -ext.length) + e))
      list.push(...JS_EXTS.map(e => base + e))
    }
    list.push(...INDEX_EXTS.map(e => child(base, 'index' + e)))
    return [...new Set(list)]
  }
  const module = (target: string): string[] => [target + '.py', target + '.pyi', child(target, '__init__.py')]
  const relative = pythonRelative(spec, fromPath)
  if (relative !== null) return /^\.+$/.test(spec) ? [child(relative, '__init__.py')] : module(relative)
  const rest = spec.split('.').filter(Boolean).join('/')
  if (!rest) return []
  // 项目根、src/，再往下每层到当前文件所在的文件夹（子项目的根、同目录的脚本互相 import）
  const [root, ...below] = ancestors(fromPath)
  for (const dir of [root, child(root, 'src'), ...below]) list.push(...module(child(dir, rest)))
  return [...new Set(list)]
}

/**
 * 候选文件都不在时，按路径结尾在项目里搜：@/features/x → features/x，a.b.c → a/b/c。
 * 相对路径（候选已经全列了）、包名（react、@scope/pkg，在 node_modules 里，搜不到）为 null
 */
export function importTail(spec: string, lang: ImportLanguage): string | null {
  if (lang === 'py') return /^\./.test(spec) ? null : spec.split('.').filter(Boolean).join('/') || null
  if (isRelative(spec)) return null
  const alias = /^(?:[@~#]\/|~)/.exec(spec)
  if (!alias && (spec.startsWith('@') || !spec.includes('/'))) return null
  const tail = spec
    .slice(alias?.[0].length ?? 0)
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\.[cm]?[jt]sx?$/, '')
  return tail || null
}

/** 去掉扩展名和结尾的 /index、/__init__：a/b/index.ts、a/b.ts 都是 a/b */
export function pathStem(path: string): string {
  return path
    .replace(/\.d\.ts$/, '')
    .replace(/\.[^./]+$/, '')
    .replace(/\/(?:index|__init__)$/, '')
}

/** 文件是不是按尾巴找的那个：去掉扩展名后等于尾巴，或以「/尾巴」结尾 */
export function matchesTail(path: string, tail: string): boolean {
  const stem = pathStem(splitFolder(path)[1])
  return stem === tail || stem.endsWith('/' + tail)
}

/** 两个路径开头有几层相同的文件夹 */
function sharedDepth(a: string, b: string): number {
  const x = dirOf(a).split('/')
  const y = dirOf(b).split('/')
  let n = 0
  while (n < x.length && n < y.length && x[n] === y[n]) n++
  return n
}

/** import 能指到的文件：同名的样式表、YAML 之类不算 */
const MODULE_FILE: Record<ImportLanguage, RegExp> = { js: /\.(?:[cm]?[jt]sx?|vue|svelte|json)$/i, py: /\.pyi?$/i }

/** 按尾巴搜到的几个文件里挑离当前文件最近的；都对不上为 null */
export function pickByTail(
  paths: readonly string[],
  tail: string,
  fromPath: string,
  lang: ImportLanguage,
): string | null {
  let best: string | null = null
  for (const path of paths) {
    if (!MODULE_FILE[lang].test(path) || !matchesTail(path, tail)) continue
    if (best === null || sharedDepth(path, fromPath) > sharedDepth(best, fromPath)) best = path
  }
  return best
}

/** 搜文件名用的关键字：尾巴的最后一段 */
export const tailName = (tail: string): string => baseOf(tail)

/**
 * 几个定义的先后：被当前文件 import 的、同文件夹的排前面，其余按离当前文件远近；同一档里保持原来的顺序
 */
export function rankDefinitionHits<T extends { path: string }>(
  hits: readonly T[],
  fromPath: string,
  specs: readonly string[],
  lang: ImportLanguage | null,
): T[] {
  const exact = new Set<string>()
  const tails: string[] = []
  if (lang)
    for (const spec of specs) {
      const relative =
        lang === 'js' ? (isRelative(spec) ? resolveFrom(fromPath, spec) : null) : pythonRelative(spec, fromPath)
      if (relative !== null) exact.add(pathStem(relative))
      else {
        const tail = importTail(spec, lang)
        if (tail) tails.push(tail)
      }
    }
  const imported = (path: string): boolean => exact.has(pathStem(path)) || tails.some(t => matchesTail(path, t))
  const dir = dirOf(fromPath)
  const tier = (path: string): number => (imported(path) ? 0 : dirOf(path) === dir ? 1 : 2)
  return hits
    .map((hit, index) => ({ hit, index, tier: tier(hit.path), depth: sharedDepth(hit.path, fromPath) }))
    .sort((a, b) => a.tier - b.tier || b.depth - a.depth || a.index - b.index)
    .map(x => x.hit)
}
