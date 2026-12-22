// 直播隐私模式（docs/ui/stream-privacy.md）：主进程和界面共用的状态、规则和文字处理
import { MASK, scanSecrets } from './secrets/scan'

/** 可以逐项关的；密钥、二维码始终隐藏，不在这里 */
export const PRIVACY_KINDS = ['account', 'host', 'path', 'terminal', 'browser', 'notify', 'titles', 'images'] as const
export type PrivacyKind = (typeof PRIVACY_KINDS)[number]
/** 始终隐藏的两项：密钥和敏感文件、二维码 / 配对码 / 登录码 */
export type PrivacyTopic = PrivacyKind | 'secret' | 'code'
/** 可以「这次直播都显示」的 */
export type PrivacyAllow = 'terminal' | 'browser'
/** 严格档才藏的 */
const STRICT_ONLY: readonly PrivacyKind[] = ['titles', 'images']

export interface PrivacyState {
  on: boolean
  /** 检测到直播软件时自动打开 */
  auto: boolean
  hide: Record<PrivacyKind, boolean>
  allow: Record<PrivacyAllow, boolean>
  /** 正在运行的直播软件名；没有为 null */
  live: string | null
  /** 要给用户看的提示：found 刚自动打开，gone 直播软件退出了 */
  notice: { kind: 'found' | 'gone'; app: string } | null
}
export interface PrivacyPatch {
  on?: boolean
  auto?: boolean
  hide?: Partial<Record<PrivacyKind, boolean>>
  allow?: Partial<Record<PrivacyAllow, boolean>>
  notice?: null
}

export type PrivacyLevel = 'standard' | 'strict'
export const levelHide = (level: PrivacyLevel): Record<PrivacyKind, boolean> =>
  Object.fromEntries(PRIVACY_KINDS.map(k => [k, level === 'strict' || !STRICT_ONLY.includes(k)])) as Record<
    PrivacyKind,
    boolean
  >
/** 现在的选择正好是哪一档；自己改过、都不是时为 null */
export const levelOf = (hide: PrivacyState['hide']): PrivacyLevel | null =>
  (['standard', 'strict'] as const).find(l => PRIVACY_KINDS.every(k => levelHide(l)[k] === hide[k])) ?? null

export const DEFAULT_PRIVACY: PrivacyState = {
  on: false,
  auto: true,
  hide: levelHide('standard'),
  allow: { terminal: false, browser: false },
  live: null,
  notice: null,
}

export function isHidden(s: PrivacyState, topic: PrivacyTopic): boolean {
  if (!s.on) return false
  if (topic === 'secret' || topic === 'code') return true
  return s.hide[topic] && !((topic === 'terminal' || topic === 'browser') && s.allow[topic])
}

/** 只收认得的字段和类型；整个不是对象时报错 */
export function parsePrivacyPatch(raw: unknown): PrivacyPatch {
  if (!raw || typeof raw !== 'object') throw new Error('参数错误')
  const v = raw as Record<string, unknown>
  const flags = <K extends string>(value: unknown, keys: readonly K[]): Partial<Record<K, boolean>> => {
    const from = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    return Object.fromEntries(keys.filter(k => typeof from[k] === 'boolean').map(k => [k, from[k]])) as Partial<
      Record<K, boolean>
    >
  }
  return {
    ...(typeof v.on === 'boolean' && { on: v.on }),
    ...(typeof v.auto === 'boolean' && { auto: v.auto }),
    ...(v.hide !== undefined && { hide: flags(v.hide, PRIVACY_KINDS) }),
    ...(v.allow !== undefined && { allow: flags(v.allow, ['terminal', 'browser']) }),
    ...(v.notice === null && { notice: null }),
  }
}

/** 文件名看起来装着密钥：AI 写提交信息时不发内容，隐私模式下整块遮住 */
const SECRET_FILES: readonly RegExp[] = [
  /^(.*\.)?env(\.(?!d\.ts$|[cm]?[jt]sx?$).+)?$/i,
  /^\.(envrc|dev\.vars)$/i,
  /\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk|asc|gpg)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /^\.(npmrc|pypirc|netrc|git-credentials|htpasswd)$/i,
  /^(credentials|secrets?)(\.[a-z]+)?$/i,
  /^secrets?\..+\.(ya?ml|json|toml|ini|env)$/i,
  /^service-?account.*\.json$/i,
]
export function isSecretFile(path: string): boolean {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
  return SECRET_FILES.some(re => re.test(name))
}

/** 一段要换掉的文字 [start, end) 和换成什么 */
export interface PrivateRange {
  start: number
  end: number
  to: string
}

// 用户文件夹：C:\Users\名字、C:\\Users\\名字（JSON 里）、/c/Users/名字、/Users/名字、/home/名字；名字可以带空格（后面还有分隔符时）。
// 小写的 users 只在盘符后面认：/users/42 多半是接口地址
const HOME =
  /(?:[A-Za-z]:[\\/]{1,2}[Uu]sers|(?<![\w.~-])\/(?:mnt\/)?[a-z]\/Users|(?<![\w.~-])\/Users|(?<![\w.~-])\/home|\\{2,4}wsl[\w.$]*\\{1,2}[^\\\s]+\\{1,2}home)[\\/]{1,2}(?:[^\\/:*?"'<>|\r\n]{1,64}(?=[\\/])|[^\\/\s:*?"'<>|,;)\]}]+)/g
// Claude 的项目记录文件夹把路径写成 C--Users-名字-…
const HOME_SLUG = /\b[A-Za-z]--Users-[^-\\/\s"']+|(?<![\w-])-(?:Users|home)-[^-\\/\s"']+/g

// 比导出用的扫描（secrets/scan.ts）多认几种：直播宁可多遮。第一组是留着的前缀
const EXTRA: readonly RegExp[] = [
  // 后面要像令牌（有数字、= 或大小写混排）：不然「basic knowledge」也中
  /(\b(?:[Bb]earer|BEARER|[Bb]asic|BASIC)\s+)(?=\S*(?:\d|=|[a-z][A-Z]))[A-Za-z0-9._~+/=-]{8,}/g,
  /(\bAuthorization["']?\s*[:=]\s*["']?\w{1,20}\s+)[^\s"']{6,}/gi,
  // 网址里的口令 user:password@
  /(\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s/:@]{0,100}:)[^\s/@]+(?=@)/gi,
  // 名字像密码的：KEY=值（等号两边没空格）、引号里的、YAML 一行一个的；短的、纯数字的也算
  /([\w.-]{0,40}(?:pass|password|passwd|pwd|secret)=)(?!\$|<|\{|process\.|os\.|env\.|(?:null|true|false|undefined)\b)[^\s"'`&,;(){}<>]{4,}/gi,
  /([\w.-]{0,40}(?:pass|password|passwd|pwd|secret)["']?\s*[:=]\s*)(?:"(?![$<{])[^"\r\n]{4,}"|'(?![$<{])[^'\r\n]{4,}')/gi,
  /(^\s*(?:-\s+)?[\w.-]{0,40}(?:pass|password|passwd|pwd|secret):[ \t]+)(?!(?:string|number|boolean|any|unknown|undefined|null|true|false|required)\b)[^\s,;(){}[\]<>|"'`$]{4,}(?=\s*$)/gim,
  /([\w.-]{0,40}(?:token|api[-_]?key|access[-_]?key|secret[-_]?key)["']?\s*:\s*)(?=\S*\d)[A-Za-z0-9._~+/=-]{8,}/gi,
  // 命令行参数
  /((?:^|\s)--?(?:password|passwd|token|api-key|secret)[ =])["']?[^\s"'-][^\s"']{3,}/g,
  /(\s-u\s+["']?[^\s:"']{1,64}:)[^\s"']+/g,
  // 短的 sk-、常见的几种令牌、JWT
  /(\bsk-)[A-Za-z0-9_-]{8,}/g,
  /(\b(?:gh[psur]_|glpat-|xox[abprs]-|AIza|hf_|npm_|[srp]k_(?:live|test)_|whsec_|gsk_|xai-|ASIA(?=[A-Z0-9]{16}\b)))[A-Za-z0-9_-]{10,}/g,
  /((?<![A-Za-z0-9_-])eyJ)[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]*)?/g,
  // 网址参数里的令牌
  /([?&][\w-]{0,40}(?:token|key|secret|password|sig|signature|code)=)[^\s&#"']+/gi,
]
/** 绝大多数文字没有密钥：先用一次便宜的检查挡掉 */
const MAYBE_SECRET =
  /key|token|secret|pass|pwd|bearer|basic|authorization|sk-|[srp]k_|gh[psuro]_|github_pat|glpat|xox|AIza|hf_|npm_|gsk_|xai-|eyJ|AKIA|ASIA|:\/\/|code=|sig|\s-u\s/i
/** 私钥正文：编辑器、差异一行一个块，看不到 BEGIN 那行，按整行 base64 认 */
const PEM_LINE = /^([+\- ]?\s*["']?)[A-Za-z0-9+/]{60,}={0,2}(?=["'\\,;]*\s*$)/gm

/** 邮箱、用户名@主机（主机要像域名或 IP）；git@ 是固定写法，不算 */
const EMAIL =
  /(?<![\w.@/+-])(?!git@)[\w.+*•-]{1,64}@(?:(?:[A-Za-z0-9-]{1,63}\.){1,8}[A-Za-z]{2,24}|(?:\d{1,3}\.){3}\d{1,3})(?![\w-])/g
const IP =
  /(?<![\w.-])(?!127\.|0\.0\.0\.0)(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\w-]|\.\d)/g

const matches = (text: string, re: RegExp, to: string, out: PrivateRange[]): void => {
  for (const m of text.matchAll(re)) out.push({ start: m.index + (m[1]?.length ?? 0), end: m.index + m[0].length, to })
}

/** 排好序、不重叠；重叠的并成一段，用先出现的那种换法 */
export function mergeRanges(ranges: PrivateRange[]): PrivateRange[] {
  const out: PrivateRange[] = []
  for (const r of ranges.sort((a, b) => a.start - b.start || b.end - a.end)) {
    const last = out.at(-1)
    if (last && r.start < last.end) last.end = Math.max(last.end, r.end)
    else out.push({ ...r })
  }
  return out
}

/** 一段文字里要藏的：密钥、邮箱、IP、用户文件夹。靠格式认，少见的格式会漏 */
export function privateRanges(s: PrivacyState, text: string): PrivateRange[] {
  if (!s.on || text.length < 5) return []
  const out: PrivateRange[] = []
  if (MAYBE_SECRET.test(text)) {
    for (const hit of scanSecrets(text)) out.push({ start: hit.maskFrom, end: hit.end, to: MASK })
    for (const re of EXTRA) matches(text, re, MASK, out)
  }
  if (text.length >= 60) matches(text, PEM_LINE, MASK, out)
  if (text.includes('@') && (s.hide.account || s.hide.host)) matches(text, EMAIL, MASK, out)
  if (s.hide.host && text.includes('.')) matches(text, IP, MASK, out)
  if (s.hide.path) {
    matches(text, HOME, '~', out)
    if (text.includes('-Users-') || text.includes('-home-')) matches(text, HOME_SLUG, '~', out)
  }
  return mergeRanges(out)
}

/** 文字里要藏的换掉（给不在页面里的字符串用） */
export function hideText(s: PrivacyState, text: string): string {
  let out = ''
  let at = 0
  for (const r of privateRanges(s, text)) {
    out += text.slice(at, r.start) + r.to
    at = r.end
  }
  return out + text.slice(at)
}
