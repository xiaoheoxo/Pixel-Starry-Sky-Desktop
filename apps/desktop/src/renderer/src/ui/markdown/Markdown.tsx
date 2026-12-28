import { useI18n } from '@/i18n/I18nProvider'
import { memo, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, type RefObject } from 'react'
import { RunCommandContext, runnableCommand } from '@/ui/code/runCommand'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkCjkFriendly from 'remark-cjk-friendly'
import remarkGfm from 'remark-gfm'
import { cn } from '@/ui'
import { enterIn, motionEnabled } from '@/ui/motion'
import { CodeBlock } from '@/ui/code/CodeBlock'
import { codexMarkdownParts, replaceCodexDirectives } from '@pixelsky/protocol'
import { InlineCode, MarkdownLink, PathLinksContext, citationLink, keepLocalPaths } from './pathLinks'
import { MarkdownGalleryContext, MarkdownImage } from './MarkdownImage'
import { HtmlBlock } from './HtmlBlock'
import { Callout, isAlertKind, remarkAlerts } from './alerts'
import { hasMath, normalizeMath, useMathPlugins, type PluggableList } from './math'
import { SvgBlock } from './SvgBlock'
import { MermaidBlock, StreamingContext } from './MermaidBlock'
import { createStreamSplitter, type StreamBlocks } from './streamBlocks'
import { createTailThrottle, type TailThrottle } from './tailThrottle'
import { rehypeHeadingIds, rehypeSourceLines, textOf } from './document'
import { VisualTable } from './VisualTable'
import { InlineVisual, VisualizeBlock } from './VisualizeBlock'
import type { Element } from 'hast'

/** ```lang 围起来的代码块 → <pre><code class="language-lang">；取出语言和原文交给 CodeBlock 高亮 */
function fencedCode(pre: Element | undefined): { code: string; lang: string | null } {
  const code = pre?.children.find((c): c is Element => c.type === 'element' && c.tagName === 'code')
  const classes = code?.properties?.className
  const langClass = Array.isArray(classes) ? classes.map(String).find(c => c.startsWith('language-')) : undefined
  return { code: code ? textOf(code) : '', lang: langClass ? langClass.slice('language-'.length) : null }
}

/** 文档模式的 data-line（对话里没有，返回 undefined 不输出属性） */
const lineOf = (node: Element | undefined): number | undefined => {
  const line = node?.properties?.dataLine
  return typeof line === 'number' ? line : undefined
}

/** 一段里只有图片（中间只隔空格、换行）且至少两张：排成图廊（docs/ui/chat-images.md §2） */
function onlyImages(node: Element | undefined): boolean {
  let images = 0
  for (const child of node?.children ?? []) {
    if (child.type === 'element' && child.tagName === 'img') images++
    else if (child.type === 'element' && child.tagName === 'br') continue
    else if (child.type === 'text' && !child.value.trim()) continue
    else return false
  }
  return images >= 2
}

const MarkdownTable: NonNullable<Components['table']> = ({ node, ...props }) => (
  <div data-line={lineOf(node)} className="my-3 max-w-full overflow-x-auto rounded-lg border border-line-card">
    <table {...{ ...props, 'data-line': undefined }} />
  </div>
)

const components: Components = {
  // 链接：项目里的文件在软件里打开，其余在新窗口打开（主进程交给系统浏览器，只放行 http / https）
  a: ({ node: _node, ...props }) => <MarkdownLink {...props} />,
  p: ({ node, ...props }) =>
    onlyImages(node) ? (
      <MarkdownGalleryContext.Provider value={true}>
        <div {...props} data-markdown-gallery="" className="my-2.5 flex flex-wrap gap-2 [&>br]:hidden" />
      </MarkdownGalleryContext.Provider>
    ) : (
      <p {...props} />
    ),
  img: ({ src, alt, title }) => (
    <MarkdownImage src={typeof src === 'string' ? src : undefined} alt={alt} title={title} />
  ),
  // 行内代码（代码块由下面的 pre 整个接管）：项目里的文件变成可点击的路径（docs/ui/content-highlight.md §2 A）
  code: ({ node: _node, className, children }) => <InlineCode className={className}>{children}</InlineCode>,
  // 引用块：带 [!NOTE] 等标记的画成提示块（docs/ui/content-highlight.md §2 G）
  blockquote: ({ node, children }) => {
    const kind = node?.properties?.dataAlert
    const line = lineOf(node)
    if (isAlertKind(kind))
      return line === undefined ? (
        <Callout kind={kind}>{children}</Callout>
      ) : (
        <div data-line={line}>
          <Callout kind={kind}>{children}</Callout>
        </div>
      )
    return <blockquote data-line={line}>{children}</blockquote>
  },
  // 表格（docs/ui/markdown-table.md）：圆角外框占满整行，列宽按内容分；内容更宽时在框里横向滚动
  table: MarkdownTable,
  // 代码块：语言标题栏 + 复制按钮 + 语法高亮（docs/ui/code-highlight.md）
  pre: ({ node }) => {
    const { code, lang } = fencedCode(node)
    const line = lineOf(node)
    // mermaid 代码块画成图（docs/ui/mermaid.md）；文件预览（文档模式）不画
    // ```svg 也画成图（ui/markdown/SvgBlock.tsx），```html 在沙盒里画成预览（HtmlBlock.tsx）
    const block =
      lang === 'mermaid' && line === undefined ? (
        <MermaidBlock code={code} />
      ) : lang === 'svg' && line === undefined ? (
        <SvgBlock code={code} />
      ) : lang === 'html' && line === undefined ? (
        <HtmlBlock code={code} />
      ) : (
        <ChatCodeBlock code={code} lang={lang} />
      )
    return line === undefined ? block : <div data-line={line}>{block}</div>
  },
}

const visualComponents: Components = {
  ...components,
  table: props => (
    <VisualTable node={props.node}>
      <MarkdownTable {...props} />
    </VisualTable>
  ),
}

/** 正文 Markdown：14px / 1.7；行内代码偏暖色（参考 Mirasim / Claude）；代码块见 CodeBlock；表格圆角外框、只留横线。只用设计变量 */
const PROSE = [
  'text-prose text-fg-body break-words',
  '[&>*:first-child]:mt-0 [&>*:last-child]:mb-0',
  '[&_p]:my-2.5',
  '[&_ul]:my-2.5 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:my-2.5 [&_ol]:list-decimal [&_ol]:pl-6',
  '[&_li]:my-1 [&_li]:pl-1 [&_li]:marker:text-fg-faint',
  '[&_h1]:mt-5 [&_h1]:mb-2 [&_h1]:text-[1.2857em] [&_h1]:leading-[1.4] [&_h1]:font-semibold [&_h1]:text-fg',
  '[&_h2]:mt-5 [&_h2]:mb-2 [&_h2]:text-section [&_h2]:font-semibold [&_h2]:text-fg',
  '[&_h3]:mt-4 [&_h3]:mb-1.5 [&_h3]:font-semibold [&_h3]:text-fg',
  '[&_strong]:font-semibold [&_strong]:text-fg',
  '[&_a]:text-accent-fg [&_a]:underline [&_a]:underline-offset-2',
  '[&_:not(pre)>code]:rounded-sm [&_:not(pre)>code]:bg-code-inline-bg [&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-[0.9em] [&_:not(pre)>code]:text-code-inline',
  // 可点的路径（项目里的文件、文件夹、项目外的路径都是 role=link）
  '[&_code[role=link]]:text-code-path [&_code[role=link]]:underline [&_code[role=link]]:decoration-dotted [&_code[role=link]]:underline-offset-2',
  '[&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:border-line-strong [&_blockquote]:pl-3 [&_blockquote]:text-fg-muted',
  '[&_table]:w-full [&_table]:border-collapse [&_table]:text-list [&_table]:tabular-nums',
  '[&_th]:border-b [&_th]:border-line [&_th]:bg-subtle [&_th]:px-3 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-medium [&_th]:whitespace-nowrap [&_th]:text-fg-secondary',
  '[&_td]:border-b [&_td]:border-line-subtle [&_td]:px-3 [&_td]:py-1.5 [&_td]:align-top',
  '[&_tbody_tr:last-child_td]:border-b-0 [&_tbody_tr:hover]:bg-hover',
  '[&_hr]:my-4 [&_hr]:border-line',
].join(' ')

/** micromark 内部的几样（库没导出类型），只用到这些字段 */
type Code = number | null
interface Token {
  start: { offset: number }
  end: { offset: number }
  _open?: boolean
  _close?: boolean
}
interface Ctx {
  previous: Code
  events: [string, Token][]
  sliceSerialize(t: Token): string
  parser: { constructs: { attentionMarkers: { null?: Code[] } } }
}
interface Construct {
  tokenize(this: Ctx, effects: unknown, ok: (code: Code) => unknown, nok: unknown): unknown
}
/** CommonMark 的字符分类：0 其它，1 空白，2 标点 */
const kind = (c: Code): number =>
  c === null || c < 0 || /\s/.test(String.fromCharCode(c)) ? 1 : /[\p{P}\p{S}]/u.test(String.fromCharCode(c)) ? 2 : 0

/**
 * remark-cjk-friendly 只用于 ** 加粗：标准规则认不出 **加粗：**这样（中文标点挨着星号），星号会原样显示；
 * 单个 * / _ 仍按 CommonMark 判断左右，免得 5*（3+2）*2、支持*.ts和*.js 被吃成斜体。手机端 apps/mobile/src/ui/Markdown.tsx 同一份
 */
export function remarkCjkStrong(this: { data(): object }): void {
  remarkCjkFriendly.call(this)
  const ext = (this.data() as { micromarkExtensions: { text: Record<number, Construct> }[] }).micromarkExtensions.at(
    -1,
  )!
  const friendly = ext.text[42]!
  const attention: Construct = {
    ...friendly,
    tokenize(effects, ok, nok) {
      const previous = this.previous
      return friendly.tokenize.call(
        this,
        effects,
        code => {
          const token = this.events.at(-1)![1]
          if (token.end.offset - token.start.offset !== 1) return ok(code)
          const before = kind(previous)
          const after = kind(code)
          const markers = this.parser.constructs.attentionMarkers.null ?? []
          const open = !after || (after === 2 && before > 0) || markers.includes(code)
          const close = !before || (before === 2 && after > 0) || markers.includes(previous)
          const star = this.sliceSerialize(token) === '*'
          token._open = star ? open : open && (before > 0 || !close)
          token._close = star ? close : close && (after > 0 || !open)
          return ok(code)
        },
        nok,
      )
    },
  }
  ext.text = { 42: attention, 95: attention }
}

/** 对话里的代码块：一行的 shell 命令带「在终端里运行」（docs/ui/code-run-button.md） */
function ChatCodeBlock({ code, lang }: { code: string; lang: string | null }) {
  const streaming = useContext(StreamingContext)
  const onRun = useContext(RunCommandContext)
  const command = onRun && !streaming ? runnableCommand(lang, code) : null
  return <CodeBlock code={code} lang={lang} run={command && onRun ? { command, onRun } : undefined} />
}

const BASE_PLUGINS: PluggableList = [remarkAlerts, remarkGfm, remarkCjkStrong]
const CHAT_PLUGINS: PluggableList = [...BASE_PLUGINS, remarkBreaks]

/**
 * 流式时一块（空行之间的一段）超过这个长度就不解析 Markdown，按纯文字显示。
 * 没有空行的退化输出（一行重复几千遍）整段是一块，每来一点字都重新解析会卡死界面；
 * 正常的一段话远不到这个长度，这条回复完成后整条按 Markdown 重画。
 */
const STREAM_MARKDOWN_LIMIT = 8000

/** 流式按块、完成后按全文共用同一套公式规则。已写完的块只在 KaTeX 首次加载完成时需要重画。 */
const MarkdownChunk = memo(function MarkdownChunk({
  text,
  streaming = false,
  document,
  visualTables,
}: {
  text: string
  streaming?: boolean
  document?: boolean
  visualTables?: boolean
}) {
  const plain = streaming && text.length > STREAM_MARKDOWN_LIMIT
  const math = useMathPlugins(!plain && hasMath(text))
  if (plain) return <p className="whitespace-pre-wrap">{text}</p>
  const remark = math
    ? [...BASE_PLUGINS, ...math.remark, ...(document ? [] : [remarkBreaks])]
    : document
      ? BASE_PLUGINS
      : CHAT_PLUGINS
  const rehype = document ? [...(math?.rehype ?? []), rehypeSourceLines, rehypeHeadingIds] : math?.rehype
  return (
    <ReactMarkdown
      remarkPlugins={remark}
      rehypePlugins={rehype}
      components={visualTables && !document ? visualComponents : components}
      urlTransform={keepLocalPaths}
    >
      {math ? normalizeMath(text, streaming) : text}
    </ReactMarkdown>
  )
})

/** 尾巴节流（tailThrottle.ts）：尾巴很长时按动画档位和渲染耗时延后刷新显示的那一份，其余情况跟最新 */
function useThrottledBlocks(latest: StreamBlocks): StreamBlocks {
  const [, refresh] = useReducer((n: number) => n + 1, 0)
  const throttle = useRef<TailThrottle | null>(null)
  throttle.current ??= createTailThrottle(refresh)
  const shown = throttle.current.view(latest)
  // 每次提交后量渲染耗时、看要不要排定时器（layout effect：在绘制之前，量到的不含等下一帧的时间）；卸载（含开发模式的重新挂载）时清掉
  useLayoutEffect(() => throttle.current?.arm())
  useEffect(() => () => throttle.current?.dispose(), [])
  return shown
}

/** 流式新到的一段淡入的时长（docs/ui/motion-v2.md §1） */
const STREAM_FADE_MS = 280

/**
 * 流式新到的一段淡入（docs/ui/motion-v2.md §1）：每写完一块、下一块刚出现时，让它（容器里最后一个元素）淡入。
 * 第一块不动（整条回复作为新条目已经淡入了，§2）；代码块、表格不动（等宽内容淡入发虚）
 */
function useStreamFade(box: RefObject<HTMLDivElement | null>, done: number, tailShown: boolean): void {
  const faded = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (!tailShown) return
    if (faded.current === null || faded.current === done) {
      faded.current = done
      return
    }
    faded.current = done
    const el = box.current?.lastElementChild
    if (!el || el.matches('pre, table') || el.querySelector('pre, table') || document.hidden || !motionEnabled()) return
    if (typeof el.animate === 'function') enterIn(el, STREAM_FADE_MS, 0)
  }, [box, done, tailShown])
}

/**
 * 流式输出：已写完的块各自 memo，只有尾巴随新文字重新解析；切块接着上次的位置扫，每次的开销和新增文字成正比。
 * 尾巴超长时只显示最后一段（整段每次都排版也会拖慢），完成后显示全文
 */
function StreamingBody({ text, box }: { text: string; box: RefObject<HTMLDivElement | null> }) {
  const splitter = useRef<ReturnType<typeof createStreamSplitter> | null>(null)
  splitter.current ??= createStreamSplitter()
  const split = splitter.current
  const latest = useMemo(() => split(text), [split, text])
  const { completed, tail } = useThrottledBlocks(latest)
  useStreamFade(box, completed.length, tail.trim() !== '')
  return (
    <PathLinksContext.Provider value={null}>
      <StreamingContext.Provider value={true}>
        {completed.map((block, i) => (
          <MarkdownChunk key={i} text={block} streaming />
        ))}
        {tail.trim() === '' ? null : tail.length <= STREAM_MARKDOWN_LIMIT ? (
          <MarkdownChunk text={tail} streaming />
        ) : (
          <p className="whitespace-pre-wrap">…{tail.slice(-STREAM_MARKDOWN_LIMIT)}</p>
        )}
      </StreamingContext.Provider>
    </PathLinksContext.Provider>
  )
}

export const Markdown = memo(function Markdown({
  text: raw,
  className,
  streaming,
  document,
  assistantReply,
  visualTables,
}: {
  text: string
  className?: string
  /** 回复还在输出：按空行分块，公式闭合后就排版；路径链接等这条完成再查 */
  streaming?: boolean
  /** 文档模式（预览 .md 文件）：按标准 Markdown 不把单个换行当换行；块级元素带 data-line，标题带 id */
  document?: boolean
  /** 仅助手正文可解析专用可视化围栏，和自动生成偏好无关。 */
  assistantReply?: boolean
  visualTables?: boolean
}) {
  useI18n()
  const parts = useMemo(() => {
    if (document) return [raw]
    if (assistantReply) return codexMarkdownParts(raw, citationLink, streaming)
    return [replaceCodexDirectives(raw, citationLink)]
  }, [raw, document, assistantReply, streaming])
  const box = useRef<HTMLDivElement>(null)
  return (
    <div ref={box} className={cn(PROSE, className)}>
      {parts.map((part, i) => {
        if (typeof part !== 'string') {
          if ('html' in part) return <InlineVisual key={i} html={part.html} />
          return <VisualizeBlock key={i} {...part} />
        }
        return streaming ? (
          <StreamingBody key={i} text={part} box={box} />
        ) : (
          <MarkdownChunk key={i} text={part} document={document} visualTables={assistantReply && visualTables} />
        )
      })}
    </div>
  )
})
