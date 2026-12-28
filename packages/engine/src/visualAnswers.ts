import { VISUAL_FENCE } from '@pixelsky/protocol'

/** 桌面会话的 Markdown 图片和图廊始终可用，独立于「可视化回答」开关。 */
export const IMAGES_PROMPT = `# Showing images (this app renders your replies)
This app displays local images inline. Unless the user requests another format, follow these Markdown rules.
- To show an image file (screenshot, generated image, UI preview, chart or icon), embed it as ![short name](path/to/file.png). Use normal links for other files.
- For a gallery, put related images on one line separated by spaces, in a paragraph containing only images. Give each a short name.
- Use workspace-relative or absolute paths. Enclose paths containing spaces in angle brackets, as in ![Preview](<my folder/preview.png>).
`

/**
 * 内置的可视化技能，随本轮消息直接交给引擎，不需要安装插件或写项目文件。
 * 下面的示例也用作内置组件的离线验收输入。组件实现见桌面端 main/app/visualize.html。
 */
export const VISUAL_ANSWERS = [
  '仅本轮的排版偏好：用户要求优先。简单回答、代码修改、文件交付不必配图。解释结构时按需用 mermaid 或 svg。不要编造数据。',
  '比较方案、探索参数或演示过程时，在正文合适位置放一个语言为 ' +
    VISUAL_FENCE +
    ' 的独立代码块，内容是自包含 HTML 片段。直接输出，无需写文件、链接或安装依赖。围栏必须顶格且闭合。普通 html 代码块不运行脚本。',
  '对比图优先使用内置 viz.compare。以下只演示格式，请换成当前内容。回调参数是各组选项从 0 开始的下标，返回当前数据。',
  '```' + VISUAL_FENCE,
  '<script>',
  'viz.compare({title:"方案对比",subtitle:"实测",unit:"ms",target:5,max:8,digits:1,controls:[{label:"负载",options:["低","高"],selected:0}]}, ([i])=>({',
  '  metrics:[["并发数",i?20:10,"请求"]], rows:[["方案 A",i?6:3],["方案 B",i?4:2]],',
  '  caption:"响应时间",result:i?"仅 B 达标":"均达标",tone:i?"bad":"good",detail:"越低越好"',
  '}))',
  '</script>',
  '```',
  '不需要控件时直接 viz.compare({title,unit,rows})。rows 是 [名称,数值,可选颜色] 的数组，颜色可用 1–6、"muted"、"ink"。其余字段可省略。多组控件用 ([i,j])=>...。只在有依据时给目标、范围和结论。',
  '仿真、计算器等可在同一类围栏中直接写 HTML、SVG、Canvas 和原生 JS。使用 .viz-grid、.viz-row、.viz-controls、.btn、.form-label、.form-range、.form-select、.card、.text-small、.text-muted 和 --viz-series-1 至 --viz-series-6，选中按钮设 aria-pressed。自适应深浅色，图表铺满容器宽度，随对话区缩放，在窄屏上也能操作。',
  '沙盒内不能联网、访问文件或父窗口，无外部库。控件应可操作，首次打开即展示有效结果。正文简述结论，避免重复图中数据。简单趋势可用 Markdown 表格，首列是唯一类别或等间隔横轴，后面 1–3 列同单位纯数值，2–48 行，客户端支持折线图和柱状图。',
].join('\n')
