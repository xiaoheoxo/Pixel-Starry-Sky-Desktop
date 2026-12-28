import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nProvider } from '@/i18n/I18nProvider'
import { Markdown } from './Markdown'
import { hasMath, loadMath, normalizeMath } from './math'
import { FOLD_HIGHLIGHT, foldSplit, shouldFold } from '../code/CodeBlock'
import { MarkdownImageContext } from './MarkdownImage'

const html = (text: string, streaming = false): string =>
  renderToStaticMarkup(
    <I18nProvider>
      <Markdown text={text} streaming={streaming} />
    </I18nProvider>,
  )

describe('中文加粗', () => {
  it.each([false, true])('中文标点后面紧跟文字也算加粗（流式 %s）', streaming => {
    for (const [text, bold] of [
      ['**提前刷新：**到期前换新令牌', '提前刷新：'],
      ['这是**「重点」**内容', '「重点」'],
      ['结果**很好。**下一步', '很好。'],
    ]) {
      const out = html(text, streaming)
      expect(out).toContain(`<strong>${bold}</strong>`)
      expect(out).not.toContain('**')
    }
  })

  it('普通写法和不该加粗的不受影响', () => {
    expect(html('**abc**def')).toContain('<strong>abc</strong>')
    expect(html('2*3*4 和 a ** b')).toContain('2<em>3</em>4')
    expect(html('a ** b')).toContain('a ** b')
    expect(html('`**不是加粗：**到`')).toContain('**不是加粗：**到')
    expect(html('```\n**代码块：**里\n```')).toContain('**代码块：**里')
  })

  it('单个星号按标准规则：乘法、通配符挨着中文标点不变成斜体', () => {
    for (const text of [
      '5*（3+2）*2',
      '单价*（1-折扣）和数量*（1+税）',
      '支持*.ts和*.js',
      '用*号，*号',
      '注*：见下*',
    ]) {
      expect(html(text)).not.toContain('<em>')
    }
    expect(html('中文*斜体*中文')).toContain('<em>斜体</em>')
    expect(html('foo_bar_baz')).not.toContain('<em>')
    expect(html('***重点：***后')).toContain('<strong>重点：</strong>')
  })
})

describe('可视化回答', () => {
  const data = '|月份|本期|上期|\n|---|---|---|\n|一月|12%|0%|\n|二月|**15%**|−3%|'
  const render = (text: string, options = {}) =>
    renderToStaticMarkup(
      <I18nProvider>
        <Markdown text={text} assistantReply visualTables {...options} />
      </I18nProvider>,
    )

  it('仅开启后的完整回答增强表格，保留百分号和负号，流式、文档和默认显示不变', () => {
    const chart = render(data)
    expect(chart).toContain('data-visual-table')
    expect(chart).toContain('aria-valuetext="二月 · 本期 15%, 上期 −3%"')
    for (const original of [
      html(data),
      render(data, { visualTables: false }),
      render(data, { streaming: true }),
      render(data, { document: true }),
    ]) {
      expect(original).not.toContain('data-visual-table')
      expect(original).toContain('<table')
    }
  })

  it('关闭自动配图仍能显示手动和历史图表，普通代码、文档和未闭合片段不进入沙盒', () => {
    const partial = '```visualize\n<script>viz.compare({rows:[["A",3]]})</script>\n'
    const text = partial + '```'
    const pending = render(partial, { streaming: true })
    expect(pending).not.toContain('viz.compare')
    expect(pending).not.toContain('<iframe')
    for (const streaming of [true, false]) {
      const out = render(text, { streaming, visualTables: false })
      expect(out).toContain('src="pixelsky-visual://sandbox/inline.html"')
      expect(out).toContain('sandbox="allow-scripts"')
      expect(out).not.toContain('viz.compare')
    }
    for (const out of [
      html(text),
      render(text, { document: true }),
      render(partial),
      render(text.replace('visualize', 'html')),
    ])
      expect(out).not.toContain('allow-scripts')
  })

  it('单位冲突、缺项、链接、超长表格不猜测或丢失内容', () => {
    for (const text of [
      data.replace('12%', '12'),
      data.replace('本期|上期', '延时(ms)|占用(MB)'),
      data.replaceAll('%', '').replace('本期|上期', '延时 [ms]|占用 [MB]'),
      data.replace('本期|上期', '本期（秒）|上期（秒）'),
      data.replace('12%', ''),
      data.replace('一月', '[一月](https://example.org)'),
      data + Array.from({ length: 47 }, (_, i) => '\n|' + i + '|0%|0%|').join(''),
    ])
      expect(render(text)).toBe(html(text))
  })
})

describe('提示块', () => {
  it('五种标记画成提示块，标记本身不显示', () => {
    for (const kind of ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION']) {
      const out = html(`> [!${kind}]\n> 内容 **加粗**`)
      expect(out).toContain(`data-alert="${kind.toLowerCase()}"`)
      expect(out).not.toContain(`[!${kind}]`)
      expect(out).toContain('<strong>加粗</strong>')
    }
  })

  it('标记大小写不敏感，和正文写在同一行也认', () => {
    expect(html('> [!tip] 直接写在后面')).toContain('data-alert="tip"')
  })

  it('普通引用块、标记不在开头的不变', () => {
    expect(html('> 普通引用')).toContain('<blockquote>')
    const out = html('> 说明 [!NOTE] 不在开头')
    expect(out).toContain('<blockquote>')
    expect(out).not.toContain('data-alert')
  })
})

describe('公式标记', () => {
  it('\\( \\) 换成行内 $$，\\[ \\] 换成独占几行的 $$ 块', () => {
    expect(normalizeMath('面积 \\(\\pi r^2\\) 结束')).toBe('面积 $$\\pi r^2$$ 结束')
    expect(normalizeMath('\\[ E = mc^2 \\]')).toBe('\n$$\nE = mc^2\n$$\n')
  })

  it('代码块和行内代码里的不换', () => {
    const text = '`\\(x\\)` 和\n```\n\\[y\\]\n```\n以及 \\(z\\)'
    expect(normalizeMath(text)).toBe('`\\(x\\)` 和\n```\n\\[y\\]\n```\n以及 $$z$$')
  })

  it('加载后渲染成 KaTeX，写错的公式不报错', async () => {
    await loadMath()
    const out = html('行内 \\(a^2+b^2\\) 和\n\n$$\n\\frac{1}{2}\n$$\n\n错的 $$\\frac{$$')
    expect(out).toContain('class="katex"')
    expect(out).toContain('katex-display')
    expect(out).not.toContain('\\(a^2')
  })

  it('流式渲染已闭合的块和尾段公式，半截分数等到结束标记再排版', async () => {
    await loadMath()
    const prefix = '\\[\nR=B\\log_2(1+S)\n\\]\n\n系数 \\(\\alpha\\) 和 $x_i$，'
    const tail = '$$\n\\frac{1}{'
    for (const text of [prefix, prefix + '\n' + tail, prefix + '\n' + tail + '2}\n$']) {
      const partial = html(text, true)
      expect(partial.match(/class="katex"/g)).toHaveLength(3)
      expect(partial).not.toContain('katex-error')
    }
    const complete = prefix + '\n' + tail + '2}\n$$'
    const streamed = html(complete, true)
    const formulas = (markup: string) => markup.match(/<math\b[^>]*>[\s\S]*?<\/math>/g)
    expect(formulas(streamed)).toHaveLength(4)
    expect(formulas(streamed)).toEqual(formulas(html(complete)))
    expect(streamed.match(/class="katex-display"/g)).toHaveLength(2)
  })

  it('KaTeX 样式和 rehype-katex 渲染用的是同一版（0.19 改了类名，混用时字号、分数线、框线全乱）', () => {
    const require = createRequire(import.meta.url)
    const renderer = createRequire(require.resolve('rehype-katex'))
    expect(require('katex').version).toBe(renderer('katex').version)
  })

  it('单个 $ 包起来的公式也显示', async () => {
    await loadMath()
    for (const text of [
      '质能方程 $E = mc^2$ 结束',
      '设$x$、$y$为正数',
      '| a |\n|---|\n| $x_1$ |',
      '费用 $\\$5 + x$。',
      '$a_1$ 和 *$b_1$*',
    ]) {
      expect(hasMath(text)).toBe(true)
      const out = html(text)
      expect(out).toContain('class="katex"')
      expect(out).not.toContain('katex-error')
    }
  })

  it('价格、环境变量、转义的 $、代码里的 $ 不算公式', () => {
    for (const text of [
      '价格 $5 和 $10',
      '$5/$10',
      '$5-$10，$20',
      'US$5、HK$6',
      '5$ 或 10$',
      '$HOME/$USER',
      '$PATH、$HOME',
      '\\$x\\$',
    ]) {
      expect(hasMath(text)).toBe(false)
      expect(normalizeMath(text)).toBe(text)
    }
    for (const code of ['`$x$`', '``a ` $x$``', '```sh\necho $x$\n```']) expect(normalizeMath(code)).toBe(code)
  })

  it('$$ 和公式写在同一行、公式跨几行时也显示成独立公式', async () => {
    await loadMath()
    for (const text of ['前\n$$E = mc^2\n+ 1$$\n后', '前\n$$\nE = mc^2\n+ 1$$\n后', '1. 甲\n   $$a\n   + b$$\n2. 乙']) {
      const out = html(text)
      expect(out).toContain('katex-display')
      expect(out).not.toContain('katex-error')
    }
    // 本来就认的写法、隔了空行的两处 $$ 都不动
    for (const text of ['$$\nx\n$$', '$$x$$', '> $$\n> x\n> $$', '进程号 $$ 一\n\n二 $$ 三'])
      expect(normalizeMath(text)).toBe(text)
  })

  it('有公式标记才加载', () => {
    expect(hasMath('$$x$$')).toBe(true)
    expect(hasMath('\\(x\\)')).toBe(true)
  })
})

describe('长代码块折叠', () => {
  it('超过 30 行才折叠', () => {
    expect(shouldFold(30)).toBe(false)
    expect(shouldFold(31)).toBe(true)
  })

  it('折叠时有展开按钮，复制的仍是全部代码', () => {
    const code = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n')
    const out = html('```\n' + code + '\n```')
    expect(out).toContain('aria-expanded="false"')
    expect(out).toContain('line 40')
  })

  it('折叠时只高亮前 25 行，后面是纯文字但仍在页面上（docs/memory-tier3.md §2.1）', () => {
    const code = Array.from({ length: 40 }, (_, i) => `const a${i + 1} = ${i + 1}`).join('\n')
    const out = html('```ts\n' + code + '\n```')
    // 高亮的行被 <span> 拆开，纯文字的行原样连在一起
    expect(out).not.toContain('const a5 = 5')
    expect(out).toContain('const a26 = 26\nconst a27 = 27')
    expect(out).toContain('const a40 = 40')
  })

  it('foldSplit：前 25 行一段，剩下的以换行开头；不够 25 行时整段都是前一段', () => {
    const text = Array.from({ length: 40 }, (_, i) => `l${i + 1}`).join('\n')
    const { head, tail } = foldSplit(text)
    expect(head.split('\n')).toHaveLength(FOLD_HIGHLIGHT)
    expect(tail.startsWith('\nl26')).toBe(true)
    expect(head + tail).toBe(text)
    expect(foldSplit('a\nb')).toEqual({ head: 'a\nb', tail: '' })
  })
})

describe('链接地址', () => {
  it('本地路径的链接保留地址（原来被当成 D: 协议清空、点了没反应）；不是项目里的文件时只显示文字', () => {
    const out = html(String.raw`[截图](D:\PixelSky\docs\a.png) 和 [文件](file:///D:/x/a.ts)`)
    expect(out).toContain(String.raw`title="D:\PixelSky\docs\a.png"`)
    expect(out).toContain('title="file:///D:/x/a.ts"')
    expect(out).not.toContain('<a')
  })

  it('网址照常是链接，危险的协议仍被清掉', () => {
    expect(html('[站点](https://example.com)')).toContain('href="https://example.com"')
    expect(html('[坏](javascript:alert(1))')).not.toContain('javascript:')
  })
})

describe('正文图片', () => {
  it('本地路径不直接交给 Windows 浏览器加载，无会话时显示可读提示', () => {
    const out = html('![最新提示框](/home/me/repo/screen.png)')
    expect(out).not.toContain('<img')
    expect(out).toContain('data-markdown-image="unavailable"')
    expect(out).toContain('最新提示框')
  })

  it('流式正文也保留图片读取上下文，等待对应会话的图片数据', () => {
    for (const streaming of [false, true]) {
      const out = renderToStaticMarkup(
        <I18nProvider>
          <MarkdownImageContext.Provider value={async () => null}>
            <Markdown text="![截图](file:///home/me/repo/screen.png)" streaming={streaming} />
          </MarkdownImageContext.Provider>
        </I18nProvider>,
      )
      expect(out).toContain('data-markdown-image="loading"')
      expect(out).not.toContain('<img')
    }
  })
})

describe('Codex 文件引用', () => {
  it('未开启可视化时沿用文件引用，不执行脚本，不替换代码示例或远程地址', () => {
    const path = 'E:\\图表示例\\wave-form.html'
    const marker = (file: string) => '\uE200visualize\uE202' + JSON.stringify({ path: file, mode: 'wide' }) + '\uE201'
    const out = html(marker(path))
    expect(out).toContain(`<span title="${path}">wave-form.html</span>`)
    expect(out).not.toContain('<iframe')
    expect(html('```\n' + marker(path) + '\n```')).toContain('\uE200visualize')
    expect(html(marker('https://example.org/test.html'))).toContain('\uE200visualize')
  })

  it('换成链接，文字是文件名；路径里的 \\ _ % # 原样留在地址里', () => {
    const path = 'D:\\学习资料\\论文\\修改稿\\03_数值算例_修改稿06_润色 %1 #2.docx'
    const out = html(`原文件未修改。\n\n:codex-file-citation{path="${path}" purpose="output"}`)
    expect(out).not.toContain('codex-file-citation')
    // 没有路径上下文（测试里）时本地路径只显示文字，悬停提示是完整路径
    expect(out).toContain(`<span title="${path}">03_数值算例_修改稿06_润色 %1 #2.docx</span>`)
  })

  it('文件名里的 [ ] $ 不会在公式插件加载后变成公式，路径里的 & 不被当成字符引用', async () => {
    await loadMath()
    const path = 'D:\\a\\论文[终稿] $$x$$ R&copy;.docx'
    const out = html(`:codex-file-citation{path="${path}"}`)
    expect(out).not.toContain('katex')
    expect(out).toContain(`<span title="${path.replace('&', '&amp;')}">论文[终稿] $$x$$ R&amp;copy;.docx</span>`)
  })

  it('表格单元格里、文件名带 | 的引用不会把单元格切开', () => {
    const out = html('| 文件 |\n|---|\n| :codex-file-citation{path="/tmp/a|b.docx"} |')
    expect(out).toContain('<td><span title="/tmp/a|b.docx">a|b.docx</span></td>')
  })

  it('预览 .md 文件时按原文', () => {
    const out = renderToStaticMarkup(
      <I18nProvider>
        <Markdown document text=':codex-file-citation{path="a.md"}' />
      </I18nProvider>,
    )
    expect(out).toContain('codex-file-citation')
  })
})

describe('图廊和 ```html（docs/ui/chat-images.md）', () => {
  it('一段只有几张图时排成图廊，夹着文字或只有一张时不排', () => {
    expect(html('![a](https://x.test/a.png) ![b](https://x.test/b.png)')).toContain('data-markdown-gallery')
    expect(html('![a](https://x.test/a.png)\n![b](https://x.test/b.png)')).toContain('data-markdown-gallery')
    expect(html('看 ![a](https://x.test/a.png) ![b](https://x.test/b.png)')).not.toContain('data-markdown-gallery')
    expect(html('![a](https://x.test/a.png)')).not.toContain('data-markdown-gallery')
  })

  it('地址被过滤掉的图片：写「图片不可用」，alt 还在', () => {
    const out = html('![鱼](data:image/png;base64,AA)')
    expect(out).toContain('data-markdown-image="unavailable"')
    expect(out).toContain('鱼')
  })

  it('```html 先显示源码（预览在读完图片后才画）', () => {
    const out = html('```html\n<p>hi</p>\n```')
    expect(out).toContain('data-code-lang="html"')
    expect(out).not.toContain('<iframe')
  })
})
