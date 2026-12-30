// 真实挂载两种提问卡和设置页。使用内存账号桥，禁止接入用户账号和引擎。
import React from 'react'
import { reduce } from '@pixelsky/protocol'
import { useNow } from '@/features/session/live/stepClock'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { I18nProvider } from '@/i18n/I18nProvider'
import { AsyncQuestionCard } from '@/features/session/live/AsyncQuestionCard'
import { SESSION_REMOVED_EVENT } from '@/features/engine/sessionLifecycle'
import { keepMounted } from '@/features/panes/keepAlive'
import { Leaving } from '@/ui/Leaving'
import { ApprovalCard } from '@/features/session/live/ApprovalCard'
import { UsageSection } from '@/features/usage/settings/UsageSection'

const el = document.querySelector('#root')
const root = createRoot(el, {
  onUncaughtError(error) {
    console.error(String(error))
  },
})
const pause = () => new Promise(resolve => setTimeout(resolve, 12))
const check = (condition, message) => {
  if (!condition) throw new Error(message)
}
async function until(predicate, reason) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return
    await pause()
  }
  throw new Error(reason)
}
function mount(key, child) {
  flushSync(() => root.render(<I18nProvider key={key}>{child}</I18nProvider>))
}
function click(selector) {
  const button = el.querySelector(selector)
  check(button && !button.disabled, '无法操作 ' + selector)
  flushSync(() => button.click())
}
function type(text) {
  const input = el.querySelector('input')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text)
  flushSync(() => input.dispatchEvent(new InputEvent('input', { bubbles: true, data: text })))
}
const question = (question, label) => ({
  question,
  header: question,
  multiSelect: false,
  options: label ? [{ label, description: '' }] : [],
})

async function questions(asyncMode, scenario) {
  const sent = []
  const dismissed = []
  const questions = scenario === 'single' ? [question('要求')] : [question('方案', 'old-choice'), question('要求')]
  const key = String(asyncMode) + scenario
  mount(
    key,
    asyncMode ? (
      <AsyncQuestionCard
        sessionId={key}
        active={{ itemId: key, questions }}
        onSubmit={async text => {
          sent.push(text)
        }}
        onDismiss={id => dismissed.push(id)}
      />
    ) : (
      <ApprovalCard
        request={{ requestId: key, itemId: null, alwaysScopes: [], kind: 'question', title: '提问', questions }}
        onAnswer={answer => {
          sent.push(answer)
        }}
      />
    ),
  )
  if (scenario !== 'single') {
    click('[data-question-option]')
    click('[data-question-skip]')
    type('old-input')
    click('[data-question-skip]')
    if (scenario === 'edit') {
      click('[data-question-tab="1"]')
      check(el.querySelector('input').value === '', '跳过后还保留原草稿')
      type('new-input')
      click('[data-question-next]')
    }
  } else type('new-input')
  const review = el.textContent
  if (scenario === 'edit') {
    flushSync(() =>
      el
        .querySelector('[data-question-submit]')
        .dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', ctrlKey: true })),
    )
  } else click('[data-question-submit]')
  await pause()
  check(!/old-choice|old-input/.test(JSON.stringify(sent)), '提交仍含跳过的草稿')
  check(!/old-choice|old-input/.test(review), '确认页仍含跳过的草稿')
  if (scenario === 'skip') {
    check(
      asyncMode ? !sent.length && dismissed.length === 1 : sent.length === 1 && sent[0].type === 'deny',
      '全跳过没有走拒绝或关闭',
    )
  } else {
    check(sent.length === 1 && JSON.stringify(sent[0]).includes('new-input'), '新答案未正确提交')
    if (scenario === 'edit') check(JSON.stringify(sent[0]).includes('跳过'), '缺少逐题跳过标记')
  }
}

// 使用实际保活规则、离场动画和提问组件，等离场卸载完成后再恢复。
async function resumeDraft(mode) {
  const id = 'resume-' + mode
  const questions = [question('方案', '选择一'), question('要求'), { ...question('密码'), secret: true }]
  const sent = []
  const show = (state = 'visible', qs = questions, sessionId = id) => {
    const active = state === 'lightweight' ? 'other' : id
    const keep = keepMounted([{ active, tabs: [id, 'other'] }], new Map([[id, 1]]), {
      limit: 0,
      isSession: () => true,
      pinned: () => false,
    })
    mount(
      id,
      keep.has(id) && (
        <>
          {state === 'approval' && (
            <ApprovalCard
              sessionId={sessionId}
              request={{
                requestId: 'temporary',
                itemId: null,
                alwaysScopes: [],
                kind: 'question',
                title: '审批',
                questions: [question('其他')],
              }}
              onAnswer={() => {}}
            />
          )}
          <Leaving>
            {state !== 'approval' && (
              <AsyncQuestionCard
                sessionId={sessionId}
                active={{ itemId: 'item', questions: qs }}
                onSubmit={async text => {
                  sent.push(text)
                }}
                onDismiss={() => {}}
              />
            )}
          </Leaving>
        </>
      ),
    )
  }
  const hide = async () => {
    show(mode)
    // 无头窗口不一定推进合成动画，显式走到 Web Animations 的 finish 回调。
    for (const animation of el.getAnimations({ subtree: true })) animation.finish()
    await until(() => !el.querySelector('[data-async-questions]'), '提问卡未卸载')
  }
  show()
  click('[data-question-option]')
  click('[data-question-next]')
  type('暂存汉字')
  click('[data-question-next]')
  type('仅限本次')
  click('[data-question-tab="1"]')
  await hide()
  show()
  check(el.querySelector('input')?.value === '暂存汉字', '重挂时丢失页码或文字')
  click('[data-question-tab="0"]')
  check(el.querySelector('[data-question-option]').getAttribute('aria-checked') === 'true', '重挂时丢失选项')
  click('[data-question-tab="2"]')
  check(el.querySelector('input').value === '', '敏感题不应恢复')
  click('[data-question-skip]')
  click('[data-question-tab="1"]')
  click('[data-question-skip]')
  await hide()
  show()
  click('[data-question-tab="1"]')
  check(el.querySelector('input').value === '', '跳过后重挂仍带旧答案')
  type('新要求')
  click('[data-question-tab="review"]')
  click('[data-question-submit]')
  await pause()
  check(sent.length === 1 && sent[0].includes('新要求') && !/暂存汉字|仅限本次/.test(sent[0]), '提交内容错误')
  await hide()
  show()
  check(el.querySelector('[data-question-index="0"]'), '提交后草稿没清理')
  show('visible', [question('甲')])
  type('草稿')
  show('visible', [question('乙')])
  check(el.querySelector('input')?.value === '', '题目已变仍有草稿')
  type('第二份')
  await hide()
  window.dispatchEvent(new CustomEvent(SESSION_REMOVED_EVENT, { detail: { ids: [id] } }))
  show('visible', [question('乙')])
  check(el.querySelector('input')?.value === '', '删除会话后草稿没清理')
}

function inputGuard(asyncMode) {
  const id = 'ime-' + asyncMode
  const questions = [question('要求')]
  const sent = []
  const send = answer => {
    sent.push(answer)
  }
  mount(
    id,
    asyncMode ? (
      <AsyncQuestionCard
        sessionId={id}
        active={{ itemId: id, questions }}
        onSubmit={async a => send(a)}
        onDismiss={() => {}}
      />
    ) : (
      <ApprovalCard
        sessionId={id}
        request={{ requestId: id, itemId: null, kind: 'question', questions, alwaysScopes: [], title: '提问' }}
        onAnswer={send}
      />
    ),
  )
  const input = el.querySelector('input')
  type('输入')
  for (const props of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter', ...props })
    flushSync(() => input.dispatchEvent(event))
    check(!event.defaultPrevented && !sent.length, '输入中拦截回车 ' + JSON.stringify(props))
  }
}

// 生产 React 订阅回放。旧工作树缺少选择器时使用其原始直接读取方式。
const stream = Object.values(import.meta.glob('@/features/engine/itemStream.ts', { eager: true }))[0]
const visibility = Object.values(import.meta.glob('@/features/session/visibility.ts', { eager: true }))[0]
function splitStream() {
  const listeners = new Set()
  const subscribe = fn => {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }
  const ids = Array.from({ length: 7 }, (_, i) => String(i))
  const snapshots = Object.fromEntries(
    ids.map(id => [id, { items: [{ id: 'reply', kind: 'assistant', text: '', status: 'running' }] }]),
  )
  const commits = ids.map(() => 0)
  const Visible = visibility?.SessionVisible ?? React.createContext(true)
  function Session({ id }) {
    const visible = React.useContext(Visible)
    const read = React.useMemo(() => stream?.snapshotSelector(id, visible) ?? (s => s.snapshots[id]), [id, visible])
    const snapshot = React.useSyncExternalStore(subscribe, () => read({ snapshots }))
    useNow(true)
    React.useLayoutEffect(() => {
      commits[id]++
    })
    return <span data-probe={id}>{snapshot.items[0].text}</span>
  }
  const show = active =>
    mount(
      'split',
      ids.map(id => (
        <Visible.Provider key={id} value={active.includes(id)}>
          <Session id={id} />
        </Visible.Provider>
      )),
    )
  show(['0', '1'])
  commits.fill(0)
  const event = { type: 'item_delta', itemId: 'reply', field: 'text', delta: '字' }
  for (let i = 0; i < 100; i++)
    flushSync(() => {
      for (const id of ids) snapshots[id] = (stream?.reduceSession ?? reduce)(snapshots[id], event)
      for (const fn of listeners) fn()
    })
  const result = { visible: commits.slice(0, 2), hidden: commits.slice(2) }
  check(
    result.visible.every(n => n === 100),
    '分屏可见标签有漏更',
  )
  if (stream)
    check(
      result.hidden.every(n => n === 0),
      '隐藏标签逐字提交',
    )
  show(['1', '2'])
  check(el.querySelector('[data-probe="2"]').textContent === '字'.repeat(100), '切回来没有最新内容')
  mount('stop', null)
  check(!listeners.size, '卸载后订阅没有清理')
  return result
}

async function accountSwitch() {
  let name = 'first'
  let push
  const requests = []
  const delayed = []
  const state = () =>
    name
      ? { status: 'signed-in', account: { name, email: name + '@example.test' }, refreshing: false }
      : { status: 'signed-out' }
  const request = (kind, q) => {
    const id = name
    requests.push({ id, kind, model: q.model, offset: q.offset })
    const stat = {
      requests: 1,
      input: 11,
      output: id === 'first' ? 51 : 71,
      cacheRead: 0,
      cacheWrite: 0,
      costUsd: 0.001,
    }
    const model = 'model-' + id
    const reply =
      kind === 'page'
        ? {
            total: 1,
            offset: 0,
            nextCursor: null,
            calls: [
              {
                ...stat,
                model,
                id,
                createdAt: q.now,
                client: 'codex',
                status: 'success',
                stream: true,
                durationMs: 1300,
                firstTokenMs: 150,
              },
            ],
          }
        : { total: stat, prevTotal: stat, models: [{ ...stat, model }], buckets: [{ ...stat, start: q.now }] }
    if (id === 'slow') return new Promise(resolve => delayed.push(() => resolve(reply)))
    if (id === 'empty' && kind === 'page') return Promise.resolve({ total: 0, offset: 0, calls: [], nextCursor: null })
    if (id === 'limited' && kind !== 'page') return Promise.reject(new Error('unavailable'))
    return Promise.resolve(reply)
  }
  window.pixelsky = {
    setLocale: async () => {},
    account: {
      getState: async () => state(),
      onChange: cb => {
        push = cb
        return () => {}
      },
      listCalls: q => request('page', q),
      summary: q => request(q.range === 'year' ? 'year' : 'summary', q),
    },
  }
  mount('usage', <UsageSection onOpenSession={() => {}} />)
  await until(() => !!push, '未订阅设置页的账号变化')
  const source = index => el.querySelectorAll('[role="radiogroup"]')[0].querySelectorAll('[role="radio"]')[index]
  const choose = index => flushSync(() => source(index).click())
  const change = id => {
    name = id
    flushSync(() => push(state()))
  }
  const loaded = id =>
    el.textContent
      .toLowerCase()
      .replaceAll('-', ' ')
      .includes('model ' + id)
  const complete = id => {
    const own = requests.filter(r => r.id === id)
    return (
      own.filter(r => r.kind === 'page').length >= 2 &&
      own.some(r => r.kind === 'summary') &&
      own.some(r => r.kind === 'year')
    )
  }
  choose(1)
  await until(() => loaded('first') && complete('first'), '初始账号页面未就绪')
  change('slow')
  check(!loaded('first'), '切号后仍显示旧明细或汇总')
  await until(() => complete('slow'), '同条件换号没有重新请求全部四种数据')
  change(null)
  await pause()
  check(!requests.some(r => !r.id), '退出账号仍查询远端')
  change('second')
  await until(() => loaded('second') && complete('second'), '退出重登后账号数据不完整')
  for (const resolve of delayed) resolve()
  await pause()
  check(!loaded('first') && !loaded('slow') && loaded('second'), '迟到的旧响应覆盖了新账号')
  change('limited')
  await until(() => loaded('limited'), '缺少汇总接口时未显示新账号明细')
  check(!loaded('second'), '没有汇总接口时残留旧内容')
  change('empty')
  await until(() => complete('empty'), '无记录账号未发起完整查询')
  await pause()
  check(!loaded('limited') && !loaded('second') && !loaded('empty'), '空账号错误展示调用记录')
  check(
    requests.every(r => r.model === null && (r.offset ?? 0) === 0),
    '换号后的筛选或页码错误',
  )
  choose(0)
  change('local')
  await pause()
  check(!requests.some(r => r.id === 'local'), '本机视图仍查询账号记录')
  choose(1)
  await until(() => loaded('local') && complete('local'), '切回账号视图未刷新')
  check(requests.filter(r => r.id === 'local' && r.kind === 'page').length === 2, '切回账号视图重复查询')
}

window.runPriorityChecks = async () => {
  localStorage.setItem('pixelsky.locale', 'zh-CN')
  const checks = []
  async function run(name, test) {
    try {
      const result = await test()
      checks.push({ name, passed: true, result })
    } catch (error) {
      checks.push({ name, passed: false, error: String(error) })
    }
  }
  for (const asyncMode of [false, true])
    for (const scenario of ['skip', 'edit', 'single']) {
      await run('B01-' + (asyncMode ? 'async' : 'sync') + '-' + scenario, () => questions(asyncMode, scenario))
    }
  for (const mode of ['lightweight', 'approval']) await run('B17-' + mode, () => resumeDraft(mode))
  for (const asyncMode of [false, true])
    await run('T1-input-' + (asyncMode ? 'async' : 'sync'), () => inputGuard(asyncMode))
  await run('T1-split-stream', splitStream)
  await run('B02-account-switch', accountSwitch)
  root.unmount()
  return checks
}
