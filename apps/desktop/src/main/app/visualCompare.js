// 以 ?raw 嵌入图表沙盒。面向模型的最小调用示例在 packages/engine/src/visualAnswers.ts。
// 用原生控件保留键盘焦点，回调只替换结果区。名称、单位和说明都按纯文本处理。
function element(tag, classes, text) {
  const node = document.createElement(tag)
  node.className = classes
  if (text != null) node.textContent = String(text)
  return node
}

function drawComparison(config, data) {
  if (!Array.isArray(data.rows) || !data.rows.length || data.rows.length > 100) throw new Error('Expected 1–100 rows')
  const values = data.rows.map(row => row[1])
  if (!values.every(Number.isFinite)) throw new Error('Expected finite values')
  const target = data.target ?? config.target
  const bounds = [...values, 0, config.min, config.max, target].filter(Number.isFinite)
  const low = Math.min(...bounds)
  const high = Math.max(...bounds) || (low < 0 ? 0 : 1)
  const span = high - low
  if (!Number.isFinite(span)) throw new Error('Chart range too large')
  const percent = value => (100 * (value - low)) / span
  const digits = config.digits
  const format = value => (Number.isInteger(digits) ? value.toFixed(Math.min(10, Math.max(0, digits))) : String(value))
  const plot = element('div', 'plot')
  const axis = element('div', 'axis text-small text-muted')
  plot.append(axis)
  const tick = (value, label, primary) => {
    const line = element('div', primary ? 'tick target' : 'tick')
    line.style.left = percent(value) + '%'
    const text = element('span', '', label)
    text.title = label
    line.append(text)
    axis.append(line)
  }
  // 目标线优先，窄窗口只隐藏与已有标签重叠的次要刻度。
  if (Number.isFinite(target)) {
    const name = config.targetLabel ?? (document.documentElement.lang.startsWith('zh') ? '目标' : 'Target')
    tick(target, name + ' ' + target, true)
  }
  const step = 10 ** Math.floor(Math.log10(span / 3))
  const stride = [1, 2, 5, 10].map(n => n * step).find(n => n >= span / 4)
  const ticks = new Set([low, high, 0])
  if (stride > 0) {
    for (let i = 0; i <= 4; i++) {
      const n = (Math.ceil(low / stride) + i) * stride
      if (Number.isFinite(target) && Math.abs(n - target) <= stride / 2) continue
      if (n > low && n < high) ticks.add(Number(n.toPrecision(12)))
    }
  }
  for (const n of ticks) if (n !== target) tick(n, Number(n.toPrecision(5)), false)
  data.rows.forEach(([label, value, color], i) => {
    const name = element('span', 'series-name text-small text-muted', label)
    const track = element('div', 'track')
    const bar = element('span', '')
    const series = Number.isInteger(color) && color >= 1 && color <= 6 ? color : (i % 6) + 1
    bar.style.background =
      color === 'muted'
        ? 'var(--muted-foreground)'
        : color === 'ink'
          ? 'var(--foreground)'
          : 'var(--viz-series-' + series + ')'
    bar.style.left = percent(Math.min(0, value)) + '%'
    bar.style.width = Math.abs(percent(value) - percent(0)) + '%'
    track.title = label + ' · ' + value + ' ' + (config.unit ?? '')
    track.append(bar)
    plot.append(name, track, element('span', 'series-value', format(value)))
  })
  return plot
}

function fitTicks(axis) {
  const occupied = []
  const bounds = axis.closest('.plot').getBoundingClientRect()
  const ticks = Array.from(axis.children, tick => {
    const label = tick.firstElementChild
    const width = label.getBoundingClientRect().width
    const start = tick.getBoundingClientRect().right - width / 2
    const left = Math.max(bounds.left, Math.min(bounds.right - width, start))
    return { tick, label, left, right: left + width, offset: left - start }
  })
  for (const { tick, label, left, right, offset } of ticks) {
    label.style.left = offset + 'px'
    const overlap = occupied.some(other => left < other.right + 10 && right > other.left - 10)
    tick.style.visibility = overlap ? 'hidden' : ''
    if (!overlap) occupied.push({ left, right })
  }
}

function compare(config, compute = () => config) {
  const panel = element('section', 'comparison')
  const heading = element('div', '')
  if (config.title) heading.append(element('h3', '', config.title))
  if (config.subtitle) heading.append(element('div', 'text-small text-muted', config.subtitle))
  if (heading.childElementCount) panel.append(heading)
  const filters = element('div', 'filters')
  const controls = config.controls ?? []
  const selected = controls.map(({ options, selected }) =>
    Number.isInteger(selected) && selected >= 0 && selected < options.length ? selected : 0,
  )
  const output = element('div', 'comparison')
  output.setAttribute('aria-live', 'polite')
  const observer = new ResizeObserver(entries => {
    for (const entry of entries) if (entry.target.isConnected) fitTicks(entry.target)
  })
  function update() {
    const data = compute([...selected])
    const content = document.createDocumentFragment()
    if (data.metrics?.length) {
      const metrics = element('div', 'viz-grid')
      for (const [name, value, context] of data.metrics) {
        const metric = element('div', 'metric')
        const line = element('div', 'viz-row')
        line.append(element('strong', '', name), element('span', '', value))
        metric.append(line)
        if (context != null) metric.append(element('div', 'text-small text-muted', context))
        metrics.append(metric)
      }
      content.append(metrics)
    }
    const chart = element('div', '')
    if (config.unit || data.caption) {
      const caption = element('div', 'viz-row text-small')
      if (config.unit) caption.append(element('span', '', config.unit))
      if (data.caption) caption.append(element('span', 'text-muted', data.caption))
      chart.append(caption)
    }
    const plot = drawComparison(config, data)
    chart.append(plot)
    content.append(chart)
    if (data.result || data.detail) {
      const summary = element('div', 'summary viz-row')
      const result = element('span', 'outcome', data.result)
      result.dataset.tone = data.tone ?? ''
      summary.append(result, element('span', 'text-small', data.detail))
      content.append(summary)
    }
    observer.disconnect()
    output.replaceChildren(content)
    observer.observe(plot.querySelector('.axis'))
  }
  controls.forEach(({ label, options }, index) => {
    const field = element('div', 'picker')
    const group = element('div', 'viz-controls')
    group.setAttribute('role', 'group')
    group.setAttribute('aria-label', label)
    options.forEach((option, choice) => {
      const button = element('button', 'btn', option)
      button.type = 'button'
      button.setAttribute('aria-pressed', String(choice === selected[index]))
      button.addEventListener('click', () => {
        if (selected[index] === choice) return
        const previous = selected[index]
        selected[index] = choice
        try {
          update()
        } catch (error) {
          selected[index] = previous
          throw error
        }
        for (const other of group.children) other.setAttribute('aria-pressed', String(button === other))
      })
      group.append(button)
    })
    field.append(element('div', 'text-small', label), group)
    filters.append(field)
  })
  if (controls.length) panel.append(filters)
  panel.append(output)
  update()
  if (document.currentScript) document.currentScript.after(panel)
  else document.body.append(panel)
}

window.viz = { compare }
