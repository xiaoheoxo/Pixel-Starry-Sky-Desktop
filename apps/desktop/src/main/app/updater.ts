// 自动更新（docs/release-update.md §7）：更新源是 GitHub Releases。
// 安装版：启动 10 秒后查一次、之后每 4 小时一次，有新版就后台下载，下好提示「重启以更新」，点了才装；
// 不点就留着，下次启动再提示（D481：退出时看不见的静默安装被关机打断，应用就没了）。
// 便携版：只检查，有新版提示去下载页。开发模式不检查（PIXELSKY_UPDATE_FEED 指向本机静态服务器时除外，用来测完整流程）。
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, shell } from 'electron'
import { autoUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater'
import type { UpdateState } from '../../shared/types/update'
import * as ipc from '../ipc/guard'
import type { AppContext } from './context'
import { channel, REPO_URL } from './info'
import { isNoRelease, notesText, updateError } from './update-notes'

const FIRST_CHECK_DELAY = 10_000
const CHECK_EVERY = 4 * 60 * 60 * 1000
/** 点了「重启以更新」后这么久没退出（有没保存的文件时选了返回）：不再在退出时打开安装程序，按钮恢复 */
const INSTALL_WAIT = 15_000
let installTimer: NodeJS.Timeout | undefined
let onInstallReset = (): void => {}
function armInstallReset(): void {
  clearTimeout(installTimer)
  installTimer = setTimeout(() => {
    installOnQuit = false
    onInstallReset()
  }, INSTALL_WAIT)
  installTimer.unref()
}

/** 点了「重启以更新」：退出流程（未保存确认、关终端、shutdown）走完后再打开安装程序 */
let installOnQuit = false
/** 点过「重启以更新」、还没取消：确认框开得比 INSTALL_WAIT 久，之后才确认退出时接着装（同托盘「重启」的 relaunchPending） */
let installRequested = false
/** 退出流程的最后一步（index.ts 的 before-quit）：点过「重启以更新」就打开安装程序，装完自动打开新版本。
 * 不能在点按钮时直接 quitAndInstall：安装程序一启动，几秒内就会强制结束应用，未保存确认和退出清理都来不及
 * （审查报告 2026-10-14 第 3 条）。没点过就不装。
 * 返回是否打开了安装程序（安装完会自己重新打开像素星空） */
export function runPendingInstall(): boolean {
  if (!installOnQuit) return false
  installOnQuit = false
  autoUpdater.quitAndInstall(false, true)
  return true
}

/** 退出流程里关的窗口，确认框开得久、最后确认了退出：计时复位过的「重启以更新」接着算，计时重新开始（后面还要关终端、关引擎） */
export function rearmPendingInstall(): void {
  if (!installRequested) return
  installOnQuit = true
  armInstallReset()
}

/** 新的一次退出开始（before-quit 关窗口前）：不是「重启以更新」刚发起的，就不再接着之前点过、被「返回保存」拦下的那次 */
export function forgetStaleInstall(): void {
  if (!installOnQuit) installRequested = false
}

/** 退出被取消（确认框里选了返回）：之后的退出不再打开安装程序 */
export function cancelPendingInstall(): void {
  installRequested = installOnQuit = false
}

const [OWNER, REPO] = new URL(REPO_URL).pathname.slice(1).split('/')

/** 「接收测试版」开关存在 userData/update.json，默认开（现在只有测试版） */
const settingsFile = (): string => join(app.getPath('userData'), 'update.json')
function readBeta(): boolean {
  try {
    const saved = JSON.parse(readFileSync(settingsFile(), 'utf8')) as { beta?: unknown }
    return typeof saved.beta === 'boolean' ? saved.beta : true
  } catch {
    return true
  }
}
function saveBeta(beta: boolean): void {
  writeFileSync(settingsFile(), JSON.stringify({ beta }, null, 2))
}

export function initUpdater(ctx: AppContext): void {
  // 测试源只在开发版认：安装包没有签名，正式包里认它的话，能改环境变量的人就能把更新指到任意地址（docs/security-hardening.md §2）
  const feed = app.isPackaged ? undefined : process.env.PIXELSKY_UPDATE_FEED
  const supported = app.isPackaged || !!feed
  const runAs = channel()
  // 便携版没法替换自己；macOS 版没有签名，系统不让自动更新替换：都只检查、提示去下载
  const portable = runAs === 'portable' || process.platform === 'darwin'
  let state: UpdateState = {
    status: supported ? 'idle' : 'unsupported',
    channel: runAs,
    manual: portable,
    beta: readBeta(),
  }
  const set = (patch: Partial<UpdateState>): void => {
    state = { ...state, ...patch }
    ctx.events.broadcast('update:changed', state)
  }

  const check = (): void => {
    if (!supported || state.status === 'checking' || state.status === 'downloading' || state.status === 'ready') return
    set({ status: 'checking', error: undefined })
    // 失败会走 error 事件，这里只防止未处理的 Promise
    autoUpdater.checkForUpdates().catch(() => undefined)
  }

  if (supported) {
    autoUpdater.autoDownload = !portable
    autoUpdater.autoInstallOnAppQuit = false
    autoUpdater.allowPrerelease = state.beta
    autoUpdater.logger = null
    if (feed) {
      autoUpdater.forceDevUpdateConfig = true
      autoUpdater.setFeedURL({ provider: 'generic', url: feed })
    } else {
      // 直接指定源，不依赖安装包里的 app-update.yml（便携版没有这个文件）
      autoUpdater.setFeedURL({ provider: 'github', owner: OWNER, repo: REPO })
    }

    const found = (info: UpdateInfo): Partial<UpdateState> => ({
      version: info.version,
      notes: notesText(info.releaseNotes),
    })
    autoUpdater.on('update-available', (info: UpdateInfo) =>
      set({ ...found(info), status: portable ? 'available' : 'downloading', percent: 0, checkedAt: Date.now() }),
    )
    autoUpdater.on('update-not-available', () =>
      set({ status: 'latest', version: undefined, notes: undefined, checkedAt: Date.now() }),
    )
    autoUpdater.on('download-progress', (p: ProgressInfo) =>
      set({ status: 'downloading', percent: Math.floor(p.percent) }),
    )
    autoUpdater.on('update-downloaded', (info: UpdateInfo) => set({ ...found(info), status: 'ready', percent: 100 }))
    autoUpdater.on('error', (err: Error) => {
      const message = String(err?.message ?? err)
      // 下载中途失败：回到可以重新检查的状态
      if (isNoRelease(message)) set({ status: 'latest', version: undefined, notes: undefined, checkedAt: Date.now() })
      else set({ status: 'error', error: updateError(message), percent: undefined, checkedAt: Date.now() })
    })

    setTimeout(check, FIRST_CHECK_DELAY)
    setInterval(check, CHECK_EVERY)
  }

  const deny = { deny: '不允许的调用方' }
  ipc.handle('update:state', () => state, deny)
  ipc.handle(
    'update:check',
    () => {
      check()
      return state
    },
    deny,
  )
  ipc.handle(
    'update:install',
    () => {
      if (state.status !== 'ready') throw new Error('新版本还没有下载好')
      if (state.installing) return
      // 先让按钮变成「正在重启…」再退出。显示安装程序的进度条（不静默），装完自动打开新版本：
      // 原来静默安装的十几秒里什么都看不见，像是没反应（docs/release-update.md §11）。
      // 带 --updated 时安装程序不问安装方式、不停在完成页（build/installer.nsh）
      // 先走正常退出，安装程序在退出流程最后才打开（runPendingInstall）
      set({ installing: true })
      installOnQuit = installRequested = true
      setTimeout(() => app.quit(), 150)
      // 退出被拦下（有没保存的文件时选了返回）：过一会儿按钮恢复，之后退出时不再重启
      onInstallReset = () => set({ installing: false })
      armInstallReset()
    },
    deny,
  )
  ipc.handle(
    'update:download',
    () => shell.openExternal(state.version ? `${REPO_URL}/releases/tag/v${state.version}` : `${REPO_URL}/releases`),
    deny,
  )
  ipc.handle(
    'update:setBeta',
    (_event, beta: unknown) => {
      if (typeof beta !== 'boolean') throw new Error('参数错误')
      saveBeta(beta)
      autoUpdater.allowPrerelease = beta
      set({ beta })
      // 换了渠道重新查一次（检查中 / 下载中 / 已下载时 check 自己会跳过）
      check()
      return state
    },
    deny,
  )
}
