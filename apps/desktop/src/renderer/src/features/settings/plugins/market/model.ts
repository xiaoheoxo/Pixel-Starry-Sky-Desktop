// 插件配置里的 MCP、技能「提交到市场」（docs/ui/feature-gaps-batch4.md §4）：从本机配置生成扩展包草稿，
// 查出要改的地方（密钥、本机路径、没写死的版本、来源），拼成清单 + README + LICENSE 交给主进程打包、走现有的上传检查。
import {
  EXT_MCP_COMMANDS,
  EXT_MCP_MIN_APP,
  isExtId,
  isExtVersion,
  mcpServerProblems,
  type ExtMcpInput,
  type ExtMcpServer,
  type ExtPackManifest,
  type ExtensionEntry,
  type ExtensionSkillFiles,
} from '@pixelsky/protocol'
import { getLocale, tr } from '@/i18n/core'
import { scanSecrets } from '../../../../../../shared/secrets/scan'

export interface DraftInput {
  name: string
  description: string
  secret: boolean
  required: boolean
}

export interface SubmitDraft {
  kind: 'mcp' | 'skill'
  /** 扩展 id 里发布者名后面那段 */
  slug: string
  name: string
  description: string
  version: string
  /** SPDX 标识；MIT 时 LICENSE 全文自动生成 */
  license: string
  licenseText: string
  /** 公开的源码地址（MCP 必填，写进 repository） */
  source: string
  // ---- MCP ----
  type: 'stdio' | 'http' | 'sse'
  command: string
  args: string[]
  url: string
  headers: Record<string, string>
  inputs: DraftInput[]
  // ---- 技能 ----
  files: ExtensionSkillFiles['files']
  skipped: string[]
}

export interface DraftProblem {
  text: string
  /** 第几个参数（本机路径，界面在这一行给「改成要填的值」「删掉」） */
  arg?: number
}

const INPUT_RE = /^[A-Z][A-Z0-9_]{0,63}$/

/** 名字 → 扩展 id 的后半段：小写字母、数字、-，2–48 个字符 */
export function slugOf(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/, '')
  return s.length >= 2 ? s : s ? `${s}-mcp` : ''
}

/** 本机绝对路径（C:\、\\server、/home、~/）；--flag=路径 看等号后面 */
export function isLocalPath(arg: string): boolean {
  const value = /^--?[\w-]+=/.test(arg) ? arg.slice(arg.indexOf('=') + 1) : arg
  return /^(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|\/(?![/\s])[^\s]*[\\/])/.test(value)
}

/** 本机装的 npx.cmd、C:\…\uvx.exe → npx / uvx；别的原样 */
export const commandName = (command: string): string => {
  const base = command.split(/[\\/]/).pop() ?? command
  const short = base.replace(/\.(cmd|exe|bat|ps1)$/i, '')
  return EXT_MCP_COMMANDS.includes(short) ? short : command
}

/** 名字转成环境变量风格：Authorization → AUTHORIZATION，x-api-key → X_API_KEY */
const inputName = (raw: string, taken: Set<string>): string => {
  let base =
    raw
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'VALUE'
  if (!/^[A-Z]/.test(base)) base = `V_${base}`
  base = base.slice(0, 60)
  let name = base
  for (let i = 2; taken.has(name); i++) name = `${base}_${i}`
  return name
}

/** 从插件配置的一项生成草稿：MCP 的环境变量、请求头一律只留名字（变成要填的值），不带本机的值 */
export function draftOf(entry: ExtensionEntry, files?: ExtensionSkillFiles): SubmitDraft {
  const mcp = entry.mcp
  const source = /^https:\/\//.test(entry.source.location) ? entry.source.location.replace(/\.git$/, '') : ''
  const inputs: DraftInput[] = []
  const taken = new Set<string>()
  for (const key of Object.keys(mcp?.env ?? {})) {
    const name = INPUT_RE.test(key) && !taken.has(key) ? key : inputName(key, taken)
    taken.add(name)
    inputs.push({ name, description: '', secret: true, required: true })
  }
  const headers: Record<string, string> = {}
  for (const [key, value] of Object.entries(mcp?.headers ?? {})) {
    const name = inputName(key, taken)
    taken.add(name)
    // 「Bearer xxx」留前缀，只把后面换成要填的值
    const prefix = /^(Bearer|Basic|Token)\s+/i.exec(value)?.[0] ?? ''
    headers[key] = `${prefix}\${${name}}`
    inputs.push({ name, description: '', secret: true, required: true })
  }
  return {
    kind: entry.kind === 'skill' ? 'skill' : 'mcp',
    slug: slugOf(entry.name),
    name: entry.name,
    description: entry.description,
    version: '1.0.0',
    license: 'MIT',
    licenseText: '',
    source,
    type: mcp?.type ?? 'stdio',
    command: commandName(mcp?.command ?? ''),
    args: [...(mcp?.args ?? [])],
    url: mcp?.url ?? '',
    headers,
    inputs,
    files: files?.files ?? [],
    skipped: files?.skipped ?? [],
  }
}

/** 第 i 个参数（本机路径）改成要填的值 ${NAME}，--flag= 前缀留着 */
export function argToInput(draft: SubmitDraft, i: number): SubmitDraft {
  const arg = draft.args[i]
  if (arg === undefined) return draft
  const flag = /^--?[\w-]+=/.exec(arg)?.[0] ?? ''
  const name = inputName(flag ? flag.replace(/^-+|=$/g, '') : 'LOCAL_PATH', new Set(draft.inputs.map(x => x.name)))
  return {
    ...draft,
    args: draft.args.map((a, k) => (k === i ? `${flag}\${${name}}` : a)),
    inputs: [...draft.inputs, { name, description: '', secret: false, required: true }],
  }
}

export const removeArg = (draft: SubmitDraft, i: number): SubmitDraft => ({
  ...draft,
  args: draft.args.filter((_, k) => k !== i),
})

/** 连接器名：清单里 mcpServers[].name 的规则（小写、数字、-，最多 32） */
const serverName = (slug: string): string => slug.slice(0, 32).replace(/-+$/, '') || 'server'

export function mcpServer(draft: SubmitDraft): ExtMcpServer {
  const inputs: ExtMcpInput[] = draft.inputs.map(x => ({
    name: x.name,
    description: x.description.trim(),
    ...(x.secret ? { secret: true } : {}),
    ...(x.required ? { required: true } : {}),
  }))
  return {
    name: serverName(draft.slug),
    ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
    type: draft.type,
    ...(draft.type === 'stdio'
      ? { command: draft.command, args: draft.args }
      : { url: draft.url, ...(Object.keys(draft.headers).length ? { headers: draft.headers } : {}) }),
    ...(inputs.length ? { inputs } : {}),
    source: draft.source.trim(),
  }
}

/** 技能文件夹在包里的位置 */
export const skillDir = (draft: SubmitDraft): string => `skills/${draft.slug || 'skill'}`

export function manifestOf(draft: SubmitDraft, publisher: string): ExtPackManifest {
  const source = draft.source.trim()
  return {
    id: `${publisher}.${draft.slug}`,
    name: draft.name.trim(),
    version: draft.version.trim(),
    publisher,
    description: draft.description.trim(),
    license: draft.license.trim(),
    ...(source ? { repository: source } : {}),
    engines: { pixelsky: `>=${EXT_MCP_MIN_APP}` },
    contributes: draft.kind === 'mcp' ? { mcpServers: [mcpServer(draft)] } : { skills: [{ path: skillDir(draft) }] },
    // 没有脚本、不收费：商店第一期这三项必须这么写
    main: null,
    permissions: [],
    price: null,
  }
}

const MIT = (year: number, holder: string): string => `MIT License

Copyright (c) ${year} ${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`

/** README：名字、说明、要填的值、会运行的命令（审核和要装的人都看它） */
function readmeOf(draft: SubmitDraft): string {
  const lines = [`# ${draft.name.trim()}`, '', draft.description.trim(), '']
  if (draft.kind === 'mcp') {
    lines.push(
      '## MCP',
      '',
      draft.type === 'stdio'
        ? `\`${[draft.command, ...draft.args].join(' ')}\``
        : `${draft.type.toUpperCase()} ${draft.url}`,
      '',
    )
    if (draft.inputs.length)
      lines.push(
        ...draft.inputs.map(x => `- \`${x.name}\`${x.required ? '' : ' (optional)'}: ${x.description.trim()}`),
        '',
      )
    if (draft.source.trim()) lines.push(`Source: ${draft.source.trim()}`, '')
  }
  return lines.join('\n')
}

/** 交给主进程打包的文件：清单、README、LICENSE，技能再加文件夹里的 .md */
export function packFiles(draft: SubmitDraft, publisher: string, year: number): Record<string, string> {
  const out: Record<string, string> = {
    'pixelsky-extension.json': `${JSON.stringify(manifestOf(draft, publisher), null, 2)}\n`,
    'README.md': readmeOf(draft),
    LICENSE: draft.license.trim() === 'MIT' ? MIT(year, publisher) : draft.licenseText,
  }
  if (draft.kind === 'skill') for (const f of draft.files) out[`${skillDir(draft)}/${f.path}`] = f.text
  return out
}

/** 会在别人电脑上运行的命令（第 3 步列出来） */
export const runsCommand = (draft: SubmitDraft): string | null =>
  draft.kind === 'mcp' && draft.type === 'stdio' ? [draft.command, ...draft.args].join(' ') : null

/** 第 1 步：检查。命中的都要改掉才能下一步 */
export function checkProblems(draft: SubmitDraft): DraftProblem[] {
  const out: DraftProblem[] = []
  const zh = getLocale() !== 'en-US'
  if (draft.kind === 'mcp') {
    draft.args.forEach((a, i) => {
      if (isLocalPath(a)) out.push({ text: tr('plugins.market.problem.localPath', { arg: a }), arg: i })
    })
    if (!draft.source.trim()) out.push({ text: tr('plugins.market.problem.source') })
    // 和商店检查同一套规则（命令白名单、版本写死、来源 https、占位都声明过）；说明留到第 2 步再查
    const server = mcpServer({ ...draft, inputs: draft.inputs.map(x => ({ ...x, description: x.description || '-' })) })
    for (const p of mcpServerProblems(server, new Set()))
      if (p.path !== 'source' || draft.source.trim()) out.push({ text: zh ? p.zh : p.en })
  } else {
    if (!draft.files.some(f => f.path === 'SKILL.md')) out.push({ text: tr('plugins.market.problem.noSkill') })
  }
  for (const hit of secretHits(draft)) out.push({ text: tr('plugins.market.problem.secret', { where: hit }) })
  return out
}

/** 疑似密钥在哪：参数、地址、请求头、技能文件 */
function secretHits(draft: SubmitDraft): string[] {
  const where: string[] = []
  const scan = (text: string, label: string): void => {
    if (scanSecrets(text).length) where.push(label)
  }
  if (draft.kind === 'mcp') {
    draft.args.forEach((a, i) => scan(a, `args[${i}]`))
    scan(draft.url, 'url')
    for (const [k, v] of Object.entries(draft.headers)) scan(`${k}: ${v}`, k)
  } else for (const f of draft.files) scan(f.text, f.path)
  return where
}

/** 技能正文里的本机路径：只提示，不拦 */
export const skillLocalPaths = (draft: SubmitDraft): string[] =>
  draft.kind === 'skill'
    ? draft.files.filter(f => /(?:[A-Za-z]:\\[\w.-]|\/(?:Users|home)\/[\w.-]+)/.test(f.text)).map(f => f.path)
    : []

/** 第 2 步：说明。publisher 为 null（还没注册发布者）时 id 不查 */
export function describeProblems(draft: SubmitDraft, publisher: string | null): DraftProblem[] {
  const out: DraftProblem[] = []
  if (!draft.name.trim()) out.push({ text: tr('plugins.market.problem.name') })
  if (!draft.description.trim()) out.push({ text: tr('plugins.market.problem.description') })
  if (publisher !== null && !isExtId(`${publisher}.${draft.slug}`)) out.push({ text: tr('plugins.market.problem.id') })
  if (!isExtVersion(draft.version.trim())) out.push({ text: tr('plugins.market.problem.version') })
  if (!/^[A-Za-z0-9.+-]{2,64}$/.test(draft.license.trim())) out.push({ text: tr('plugins.market.problem.license') })
  else if (draft.license.trim() !== 'MIT' && !draft.licenseText.trim())
    out.push({ text: tr('plugins.market.problem.licenseText') })
  for (const x of draft.inputs)
    if (!x.description.trim()) out.push({ text: tr('plugins.market.problem.input', { name: x.name }) })
  return out
}
