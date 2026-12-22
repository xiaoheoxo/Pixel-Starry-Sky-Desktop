// 直播隐私模式的状态（docs/ui/stream-privacy.md）：主进程一份，推给所有窗口，托盘、系统通知、内置浏览器也读它。
// 检测到直播软件自动打开；软件退出只提醒，不自动关。
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { app } from 'electron'
import { DEFAULT_PRIVACY, parsePrivacyPatch, type PrivacyPatch, type PrivacyState } from '../../shared/privacy'
import * as ipc from '../ipc/guard'
import type { AppContext } from './context'
import { mergeWindowFile, readWindowFile } from './windowFile'

const DETECT_EVERY = 15_000

/** 进程名（小写、不带 .exe）→ 显示的名字。会议软件平时就在后台，判断不出是否在共享，不放进来 */
const LIVE_APPS: Readonly<Record<string, string>> = {
  obs: 'OBS',
  obs32: 'OBS',
  obs64: 'OBS',
  'streamlabs obs': 'Streamlabs',
  'streamlabs desktop': 'Streamlabs',
  'xsplit.core': 'XSplit',
  livehime: '哔哩哔哩直播姬',
  直播伴侣: '抖音直播伴侣',
}

/** 从 tasklist（CSV）或 ps（一行一个路径）的输出里认直播软件 */
export function findLiveApp(output: string): string | null {
  for (const line of output.split(/\r?\n/)) {
    const raw = line.startsWith('"') ? line.slice(1, line.indexOf('"', 1)) : line.trim()
    const name = raw
      .slice(raw.lastIndexOf('/') + 1)
      .replace(/\.exe$/i, '')
      .toLowerCase()
    if (Object.hasOwn(LIVE_APPS, name)) return LIVE_APPS[name]
  }
  return null
}

/** 读不到进程列表时返回 undefined：不当成「没在直播」 */
function detect(): Promise<string | null | undefined> {
  const [file, args] =
    process.platform === 'win32'
      ? [join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tasklist.exe'), ['/FO', 'CSV', '/NH']]
      : ['ps', ['-Axo', 'comm=']]
  return new Promise(resolve => {
    execFile(
      file,
      args,
      { encoding: 'buffer', windowsHide: true, timeout: 10_000, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => {
        if (error) return resolve(undefined)
        // 中文系统的 tasklist 按 GBK 输出，开了 UTF-8 选项的按 UTF-8：两种都认一遍
        resolve(findLiveApp(stdout.toString('utf8')) ?? findLiveApp(new TextDecoder('gbk').decode(stdout)))
      },
    )
  })
}

export class Privacy {
  state: PrivacyState
  readonly listeners = new Set<(state: PrivacyState) => void>()

  constructor(
    saved: unknown,
    private readonly save: (saved: Pick<PrivacyState, 'on' | 'auto' | 'hide'>) => void,
  ) {
    let patch: PrivacyPatch = {}
    try {
      patch = parsePrivacyPatch(saved)
    } catch {
      /* 第一次用：都按默认 */
    }
    // 开着时退出再打开仍是开着：直播中重启应用不能露出来
    this.state = {
      ...DEFAULT_PRIVACY,
      on: patch.on ?? DEFAULT_PRIVACY.on,
      auto: patch.auto ?? DEFAULT_PRIVACY.auto,
      hide: { ...DEFAULT_PRIVACY.hide, ...patch.hide },
    }
  }

  private update(next: PrivacyState): void {
    this.state = next
    this.save({ on: next.on, auto: next.auto, hide: next.hide })
    for (const fn of this.listeners) fn(next)
  }

  set(patch: PrivacyPatch): PrivacyState {
    const s = this.state
    // 空的：界面订阅好后来取一次现在的状态
    if (!Object.keys(patch).length) return s
    const next: PrivacyState = {
      ...s,
      ...patch,
      hide: { ...s.hide, ...patch.hide },
      allow: { ...s.allow, ...patch.allow },
    }
    // 关掉、重新打开：放行失效，提示也收起
    if (patch.on !== undefined && patch.on !== s.on) {
      next.allow = DEFAULT_PRIVACY.allow
      next.notice = null
    }
    this.update(next)
    return next
  }

  /** 看到（或看不到）直播软件：只在变化的那一下处理，用户关掉后同一次直播里不再自动打开 */
  seen(live: string | null): void {
    const s = this.state
    if (live === s.live) return
    if (live && !s.live && s.auto && !s.on)
      return this.update({
        ...s,
        live,
        on: true,
        allow: DEFAULT_PRIVACY.allow,
        notice: { kind: 'found', app: live },
      })
    if (!live && s.live) return this.update({ ...s, live, notice: s.on ? { kind: 'gone', app: s.live } : null })
    this.update({ ...s, live, notice: null })
  }
}

export function initPrivacy(ctx: AppContext): Privacy {
  const file = join(app.getPath('userData'), 'window.json')
  const privacy = new Privacy(readWindowFile(file).privacy, saved => mergeWindowFile(file, { privacy: saved }))
  privacy.listeners.add(state => ctx.events.broadcast('privacy:changed', state))
  ipc.handle('privacy:set', (_event, patch: unknown) => privacy.set(parsePrivacyPatch(patch)), {
    deny: '不允许的调用方',
  })
  let busy = false
  const check = async (): Promise<void> => {
    // 关了自动打开、现在也没开：不用查进程
    if (busy || !(privacy.state.auto || privacy.state.on)) return
    busy = true
    const live = await detect()
    busy = false
    if (live !== undefined) privacy.seen(live)
  }
  void check()
  setInterval(() => void check(), DETECT_EVERY).unref()
  return privacy
}
