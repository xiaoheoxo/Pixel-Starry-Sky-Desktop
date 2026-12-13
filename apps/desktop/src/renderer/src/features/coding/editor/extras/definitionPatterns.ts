// 跳定义的声明模式（docs/ui/feature-gaps-batch2.md §3）：语言 → 正则表，纯函数，不起语言服务。
// 模式交给 files:grep 的正则搜索：Git 仓库里是 git grep -P（PCRE），不是仓库时主进程用 JS RegExp 逐行跑，
// 所以只用两边都认的写法（(?:…)、(?!…)、定长的 (?<!…)、\s \w）；每条不超过主进程 grepQuery 的 200 字。
// 当前文件里也用同一套模式逐行找（见 declarationLinesIn）。
import { maskSource } from './symbolsModel'

export type DefinitionLanguage = 'js' | 'py' | 'go' | 'rust' | 'jvm'

const EXTENSIONS: ReadonlyArray<readonly [DefinitionLanguage, RegExp]> = [
  ['js', /\.(?:[cm]?[jt]sx?|vue|svelte)$/i],
  ['py', /\.py[iw]?$/i],
  ['go', /\.go$/i],
  ['rust', /\.rs$/i],
  ['jvm', /\.(?:java|kts?)$/i],
]

/** 文件按哪套声明模式找；表里没有的语言为 null */
export function definitionLanguage(path: string): DefinitionLanguage | null {
  for (const [lang, re] of EXTENSIONS) if (re.test(path)) return lang
  return null
}

/** files:grep 查询的长度上限（主进程 workspace-grep.ts 的 grepQuery） */
export const GREP_TEXT_MAX = 200

export const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// 各语言的保留字：点在它们上面不找定义、不画下划线。按语言分开：fn、mod、delete、val 在别的语言里是普通名字；
// 常当变量名用的 type、data、self 之类（在那种语言里能当名字的）不算
const words = (list: string): ReadonlySet<string> => new Set(list.split(' '))
const KEYWORDS: Record<Exclude<DefinitionLanguage, 'jvm'> | 'java' | 'kotlin', ReadonlySet<string>> = {
  js: words(
    'if else for while do switch case default break continue return function class const let var new delete typeof ' +
      'instanceof void this super import export async await yield try catch finally throw extends implements ' +
      'interface enum public private protected static override null true false undefined in as with',
  ),
  py: words(
    'False None True and as assert async await break class continue def del elif else except finally for from ' +
      'global if import in is lambda nonlocal not or pass raise return try while with yield',
  ),
  go: words(
    'break case chan const continue default defer else fallthrough for func go goto if import interface map ' +
      'package range return select struct switch type var nil true false',
  ),
  rust: words(
    'as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod ' +
      'move mut pub ref return self Self static struct super trait true type unsafe use where while',
  ),
  java: words(
    'abstract assert boolean break byte case catch char class const continue default do double else enum extends ' +
      'final finally float for goto if implements import instanceof int interface long native new package private ' +
      'protected public return short static strictfp super switch synchronized this throw throws transient try ' +
      'void volatile while null true false',
  ),
  kotlin: words(
    'as break class continue do else false for fun if in interface is null object package return super this ' +
      'throw true try typealias typeof val var when while import catch finally override public private protected ' +
      'internal abstract final const enum companion suspend',
  ),
}
/** name 在 path 这种文件里是不是保留字；Java 和 Kotlin 共用声明模式，保留字分开（Java 里 in、is、val 是普通名字） */
export function isKeyword(name: string, path: string): boolean {
  const lang = definitionLanguage(path)
  if (!lang) return false
  return KEYWORDS[lang === 'jvm' ? (/\.kts?$/i.test(path) ? 'kotlin' : 'java') : lang].has(name)
}

/** 标识符里的字符（$ 是 JS 的；其它语言没有 $，多认一个不碍事） */
const IDENT_CHAR = /[\p{L}\p{N}_$]/u

export interface Identifier {
  name: string
  /** 行内偏移（0 起），to 不含 */
  from: number
  to: number
}

/** 行里 column（0 起，光标在这个字符前面）处的标识符；光标刚好在名字末尾也算。数字开头（数字字面量）不算 */
export function identifierAt(line: string, column: number): Identifier | null {
  const isChar = (i: number): boolean => i >= 0 && i < line.length && IDENT_CHAR.test(line[i])
  let at = column
  if (!isChar(at)) {
    if (!isChar(at - 1)) return null
    at -= 1
  }
  let from = at
  let to = at + 1
  while (isChar(from - 1)) from--
  while (isChar(to)) to++
  const name = line.slice(from, to)
  return /^\p{N}/u.test(name) ? null : { name, from, to }
}

/** 名字在这一行里第一次作为整词出现的列（1 起）；找不到为 null */
export function nameColumn(line: string, name: string): number | null {
  const found = new RegExp(`(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`).exec(line)
  return found ? found.index + 1 : null
}

// 每种语言的声明写法；n 是转义过的名字。git grep 按行匹配，签名跨行的只认得第一行
const RULES: Record<DefinitionLanguage, (n: string) => string[]> = {
  js: n => [
    // function；class / interface / type / enum / namespace（分两条：合成一条太长，长名字就放不下了）
    String.raw`^\s*(?:(?:export|default|declare|async)\s+)*function(?:\s*\*\s*|\s+)${n}(?![\w$])`,
    String.raw`^\s*(?:(?:export|default|declare|abstract)\s+)*(?:class|interface|type|(?:const\s+)?enum|namespace)\s+${n}(?![\w$])`,
    // const / let / var 名 =（带类型注解的也算）
    String.raw`^\s*(?:export\s+)?(?:declare\s+)?(?:const|let|var)\s+${n}\s*[!:=]`,
    // 方法 名(…) { / 名(…): 类型（接口里的签名、重载）；参数里最多再套一层括号。调用后面不会跟 { 或 :
    String.raw`^\s*(?:\w+\s+)*\*?\s*${n}\??\s*(?:<[^>]*>)?\((?:[^;()]|\([^()]*\))*\)\s*[:{]`,
    // 带修饰词的方法，参数换行写的（修饰词得点名：return / await / new 后面的是调用）
    String.raw`^\s*(?:(?:public|private|protected|static|async|override|abstract|get|set)\s+)+\*?\s*${n}\s*[<(]`,
    // 类字段 / 对象属性是函数：名 = (…) => / 名: function
    String.raw`^\s*(?:\w+\s+)*${n}\s*[?!]?\s*(?::[^=]*)?[:=]\s*(?:async\s+)?(?:function\b|\([^)]*\)[^=]*=>|[\w$]+\s*=>)`,
    // export { 名 }
    String.raw`^\s*export\s+(?:type\s+)?\{[^}]*(?<![\w$])${n}(?![\w$])`,
  ],
  py: n => [
    String.raw`^\s*(?:async\s+)?def\s+${n}(?!\w)`,
    String.raw`^\s*class\s+${n}(?!\w)`,
    // 模块顶层赋值（不缩进）
    String.raw`^${n}\s*(?::[^=]*)?=(?!=)`,
  ],
  go: n => [
    String.raw`^func\s+${n}\s*[(\[]`,
    String.raw`^func\s*\([^)]*\)\s*${n}\s*[(\[]`,
    String.raw`^\s*type\s+${n}(?!\w)`,
    // type ( … ) 组里的
    String.raw`^\s+${n}\s+(?:struct|interface)\s*\{`,
    String.raw`^(?:var|const)\s+${n}(?!\w)`,
  ],
  rust: n => [
    String.raw`^\s*(?:pub(?:\([^)]*\))?\s+)?(?:(?:async|const|unsafe|extern(?:\s+"[^"]*")?)\s+)*fn\s+${n}(?!\w)`,
    String.raw`^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|type|union|mod|const|static(?:\s+mut)?)\s+${n}(?!\w)`,
    String.raw`^\s*macro_rules!\s*${n}(?!\w)`,
  ],
  jvm: n => [
    // class / interface / enum / record / object（Kotlin 的 data class、sealed interface 之类前面的修饰词都放过）
    String.raw`^\s*(?:[\w@-]+\s+)*(?:class|interface|enum|record|object|@interface|typealias)\s+${n}(?!\w)`,
    // Kotlin：fun 名(、fun 类型.名(
    String.raw`^\s*(?:[\w@]+\s+)*fun\s+(?:<[^>]*>\s*)?(?:\S+\.)?${n}\s*[(<]`,
    // Java：行首几个空白隔开的词（修饰词、注解、<T>、返回类型）再接 名(；构造函数是「public 名(」。
    // 不点名修饰词，模式短，长名字也放得下；return / new / throw 后面的是调用，= 、( 、? 隔开的也是
    String.raw`^\s*(?:(?!(?:return|new|throw|else|case|yield|assert)\b)[\w@<][\w@<>,.$?\[\]]*\s+)+${n}\s*\(`,
  ],
}

/**
 * 把几条模式拼成尽量少的几条（每条不超过 max）：每条一次 git grep，少一条少扫一遍项目。
 * 从长到短往第一条放得下的里塞；单条就超长的丢掉
 */
export function packAlternatives(parts: readonly string[], max = GREP_TEXT_MAX): string[] {
  const joined = (list: readonly string[]): string => (list.length === 1 ? list[0] : `(?:${list.join('|')})`)
  const groups: string[][] = []
  for (const part of [...parts].sort((a, b) => b.length - a.length)) {
    if (part.length > max) continue
    const fit = groups.find(g => joined([...g, part]).length <= max)
    if (fit) fit.push(part)
    else groups.push([part])
  }
  return groups.map(joined)
}

/** name 在这种语言里的声明模式（给 files:grep 的正则，区分大小写）；空名字没有。保留字由调用方按文件先挡掉（isKeyword） */
export function definitionPatterns(lang: DefinitionLanguage, name: string): string[] {
  if (!name) return []
  return packAlternatives(RULES[lang](escapeRegExp(name)))
}

/** text 里 name 的声明所在行（1 起，从小到大）；js / py 先把注释和字符串抹掉 */
export function declarationLinesIn(text: string, lang: DefinitionLanguage, name: string): number[] {
  const patterns = definitionPatterns(lang, name).map(p => new RegExp(p))
  if (!patterns.length) return []
  const source = lang === 'js' || lang === 'py' ? maskSource(text, lang) : text
  const found: number[] = []
  source.split('\n').forEach((raw, i) => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (patterns.some(re => re.test(line))) found.push(i + 1)
  })
  return found
}
