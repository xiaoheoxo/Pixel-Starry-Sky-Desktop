import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron'
import { nativeMemoryFrom } from '../shared/nativeMemory'
import { Durations, idleCapture, type CaptureState } from '../shared/performance'
import type { HostEvent, IpcChannelName } from '@pixelsky/protocol'
import type { AccountState, PayWindowEvent } from '../shared/types/account'
import type { PlatformKeyMode } from '../shared/types/platform-catalog'
import type { AccountBridge } from './account'
import type { AppInfoBridge } from './app-info'
import type { UpdateBridge } from './update'
import type { UpdateState } from '../shared/types/update'
import type { EngineBridge } from './engine'
import type { FilesBridge, EditorBridge } from './workspace'
import type { WindowState } from '../shared/types/window'
import type { WindowBridge } from './window'
import type { ExtensionsBridge } from './extensions'
import type { ExtPacksBridge } from './extpacks'
import type { ExtCommandsBridge } from './extcommands'
import type { ExtCommandApiCall } from '../shared/types/ext-commands'
import type { ExtStoreBridge } from './extstore'
import type { TerminalBridge } from './terminal'
import type { ProjectToolsBridge } from './project-tools'
import type { NotificationClick } from '../shared/types/notifications'
import type { NotificationsBridge } from './notifications'
import type { ArtifactsBridge } from './artifacts'
import type { ExportBridge } from './export'
import type { LogBridge } from './log'
import type { TrayBridge } from './tray'
import type { PrivacyBridge } from './privacy'
import type { PrivacyState } from '../shared/privacy'
import type { MobileBridge } from './mobile'
import type { MobileState } from '../shared/types/mobile'
import type { ImBridgeApi } from './im'
import type { ImState } from '../shared/types/im'
import type { SettingsSyncBridge } from './settings-sync'
import type { FeedbackBridge } from './feedback'
import type { FeedbackChange } from '../shared/types/feedback'
import type { TrayCommand } from '../shared/types/tray'
import type { SettingsWindowBridge } from './settings-window'
import type { MainWindowAction, SettingsTarget, SettingsWindowState } from '../shared/types/settings-window'
import type { ChannelsBridge } from './channels'
import type { ChannelMessagePush, ChannelsSnapshot } from '../shared/types/channels'
import type { CheckRun } from '../shared/types/checks'

// 通道名一律用契约键约束：拼错或未登记的通道在这里就是类型错误
type Listener = Parameters<typeof ipcRenderer.on>[1]
let capture = idleCapture
let trips: Durations | undefined
let lastTrips: ReturnType<Durations['summary']> | undefined
const invoke = <T = unknown>(channel: IpcChannelName, ...args: unknown[]): Promise<T> => {
  const samples = trips
  if (!samples || channel === 'log:probe' || channel === 'log:profile') return ipcRenderer.invoke(channel, ...args)
  const start = performance.now()
  return ipcRenderer.invoke(channel, ...args).finally(() => samples.add(performance.now() - start))
}
const send = (channel: IpcChannelName, ...args: unknown[]): void => ipcRenderer.send(channel, ...args)
const sendSync = (channel: IpcChannelName, ...args: unknown[]): unknown => ipcRenderer.sendSync(channel, ...args)
const on = (channel: IpcChannelName, listener: Listener): void => {
  ipcRenderer.on(channel, listener)
}

// 启动配置由主进程同步提供（沙箱里的 preload 拿不到命令行参数）
const config = sendSync('app:config') as { demo: boolean; privacy: PrivacyState }

// 账号登录与额度：所有网络请求都在主进程，这里只转发 IPC（规格见 docs/ui/account.md §4.2）
const account: AccountBridge = {
  listCalls: query => invoke('account:calls', query),
  summary: query => invoke('account:summary', query),
  getState: () => invoke('account:get'),
  login: () => invoke('account:login'),
  cancelLogin: () => invoke('account:cancel'),
  logout: () => invoke('account:logout'),
  refresh: () => invoke('account:refresh'),
  setCloudRoute: mode => invoke('account:setCloudRoute', mode),
  store: () => invoke('account:store'),
  openStore: (kind, params) => invoke('account:openStore', kind, params),
  checkoutCreate: input => invoke('account:checkoutCreate', input),
  checkoutGet: orderId => invoke('account:checkoutGet', orderId),
  checkoutVerify: orderId => invoke('account:checkoutVerify', orderId),
  checkoutCancel: orderId => invoke('account:checkoutCancel', orderId),
  checkoutPending: () => invoke('account:checkoutPending'),
  checkoutOpenPayUrl: orderId => invoke('account:checkoutOpenPayUrl', orderId),
  checkoutOpenPayWindow: orderId => invoke('account:checkoutOpenPayWindow', orderId),
  checkoutClosePayWindow: orderId => invoke('account:checkoutClosePayWindow', orderId),
  onPayWindow: cb => {
    const listener = (_event: Electron.IpcRendererEvent, e: PayWindowEvent): void => cb(e)
    on('account:payWindow', listener)
    return () => {
      ipcRenderer.removeListener('account:payWindow', listener)
    }
  },
  panelStatus: () => invoke('account:panelStatus'),
  panelVerify: () => invoke('account:panelVerify'),
  onChange: cb => {
    const listener = (_event: Electron.IpcRendererEvent, s: AccountState): void => cb(s)
    on('account:changed', listener)
    return () => {
      ipcRenderer.removeListener('account:changed', listener)
    }
  },
}

/** invoke 抛出的错误带着「Error invoking remote method 'xxx': Error: 」前缀，去掉后只留给用户看的那句话 */
async function call<T>(channel: IpcChannelName, ...args: unknown[]): Promise<T> {
  try {
    return (await invoke(channel, ...args)) as T
  } catch (err) {
    const message = String((err as Error)?.message ?? err).replace(
      /^Error invoking remote method '[^']+': (\w*Error: )?/,
      '',
    )
    throw new Error(message)
  }
}

// 引擎系统：会话都在主进程里跑，这里只转发 IPC（规格见 docs/engines.md §5）
const engine: EngineBridge = {
  search: query => call('engine:search', query),
  cancelSearch: id => call('engine:cancelSearch', id),
  config: () => call('engine:config'),
  setConfig: (engine, patch) => call('engine:setConfig', engine, patch),
  setDefaultEngine: engine => call('engine:setDefaultEngine', engine),
  catalog: (engine, force, account) =>
    account === undefined ? call('engine:catalog', engine, force) : call('engine:catalog', engine, force, account),
  modelMetadata: () => call('modelMetadata:get'),
  setModelDetail: patch => call('modelMetadata:setDetail', patch),
  setCloudModelCatalog: enabled => call('modelMetadata:setCloudCatalog', enabled),
  setModelSwap: mode => call('modelMetadata:setModelSwap', mode),
  modelDisplayReferences: (ids, force) => call('modelDisplay:references', ids, force),
  updateEngine: engine => call('engine:update', engine),
  installEngine: engine => call('engine:install', engine),
  running: () => call('engine:running'),
  loginEngine: (engine, method) => call('engine:login', engine, method),
  loginInput: (engine, text) => call('engine:loginInput', engine, text),
  cancelLogin: engine => call('engine:loginCancel', engine),
  logoutEngine: engine => call('engine:logout', engine),
  accounts: engine => call('engine:accounts', engine),
  accountsQuota: (engine, force) => call('engine:accountsQuota', engine, force),
  magpieAccounts: () => call('engine:magpieAccounts'),
  importMagpieAccounts: (emails, namesOnly) => call('engine:magpieImport', emails, namesOnly),
  importCodexAccounts: () => call('engine:accountImport'),
  exportCodexAccounts: ids => call('engine:accountExport', ids),
  addAccount: (engine, method) => call('engine:accountAdd', engine, method),
  reloginAccount: (engine, id, method) => call('engine:accountRelogin', engine, id, method),
  switchAccount: (engine, id) => call('engine:accountSwitch', engine, id),
  removeAccount: (engine, id) => call('engine:accountRemove', engine, id),
  updateAccount: (engine, id, patch) => call('engine:accountUpdate', engine, id, patch),
  showDefaultAccount: engine => call('engine:accountShowDefault', engine),
  setAccountAuto: (engine, patch) => call('engine:accountAuto', engine, patch),
  retrySettings: () => call('engine:retrySettings'),
  setClaudeGuard: enabled => call('engine:setClaudeGuard', enabled),
  systemProxy: () => call('engine:systemProxy'),
  setSystemProxy: enabled => call('engine:setSystemProxy', enabled),
  autoVisuals: () => call('engine:autoVisuals'),
  setAutoVisuals: enabled => call('engine:setAutoVisuals', enabled),
  idleRelease: () => call('engine:idleRelease'),
  setIdleRelease: minutes => call('engine:setIdleRelease', minutes),
  releaseSessions: ids => call('engine:releaseSessions', ids),
  retainHistories: ids => send('engine:retainHistories', ids),
  setKeepProcess: (id, keep) => call('engine:setKeepProcess', id, keep),
  setRetrySettings: maxRetries => call('engine:setRetrySettings', maxRetries),
  engines: force => call('engine:engines', !!force),
  defaults: () => call('engine:defaults'),
  projects: () => call('engine:projects'),
  addProject: () => call('engine:addProject'),
  addProjects: paths => call('engine:addProjects', paths),
  importCandidates: () => call('engine:importCandidates'),
  scanProjectImports: () => call('projectImport:scan'),
  importCodexSessions: () => call('projectImport:codexSessions'),
  pickProjectImports: kind => call('projectImport:choose', kind),
  previewProjectPaths: text => call('projectImport:paths', text),
  removeProject: id => call('engine:removeProject', id),
  removeProjects: items => call('engine:removeProjects', items),
  renameProject: (id, name) => call('engine:renameProject', id, name),
  setProjectFolders: (id, folders) => call('engine:setProjectFolders', id, folders),
  pickFolders: () => call('engine:pickFolders'),
  sessions: () => call('engine:sessions'),
  createSession: opts => call('engine:createSession', opts),
  openSession: (id, paged) => (paged ? call('engine:openSession', id, true) : call('engine:openSession', id)),
  sessionPage: request => call('engine:sessionPage', request),
  image: (id, itemId, imageId) => call('engine:image', id, itemId, imageId),
  item: (id, itemId) => call('engine:item', id, itemId),
  send: (id, text) => call('engine:send', id, text),
  context: (id, detail) => call('engine:context', id, detail),
  compact: id => call('engine:compact', id),
  cancelQueued: (id, queueId) => call('engine:cancelQueued', id, queueId),
  dismissQueued: (id, queueId) => call('engine:dismissQueued', id, queueId),
  moveQueued: (id, queueId, to) => call('engine:moveQueued', id, queueId, to),
  mergeQueued: (id, queueIds) => call('engine:mergeQueued', id, queueIds),
  runQueuedNow: (id, queueId) => call('engine:runQueuedNow', id, queueId),
  steerQueued: (id, queueId, turnId) => call('engine:steerQueued', id, queueId, turnId),
  resumeQueue: id => call('engine:resumeQueue', id),
  pauseReconnect: id => call('engine:pauseReconnect', id),
  rewindPreview: (id, itemId) => call('engine:rewindPreview', id, itemId),
  rewind: (id, itemId, options) => call('engine:rewind', id, itemId, options),
  undoRewind: id => call('engine:undoRewind', id),
  checkpoints: id => call('engine:checkpoints', id),
  prepareCheckpoints: id => call('engine:prepareCheckpoints', id),
  revertFiles: (id, itemId, paths, force) => call('engine:revertFiles', id, itemId, paths, force),
  restoreFiles: (id, revertId, paths) => call('engine:restoreFiles', id, revertId, paths),
  fork: (id, itemId, title) => call('engine:fork', id, itemId, title),
  branchPrepare: id => call('engine:branchPrepare', id),
  branch: (id, itemId, input) => call('engine:branch', id, itemId, input),
  branchStatus: id => call('engine:branchStatus', id),
  branchMerge: (id, opts) => call('engine:branchMerge', id, opts),
  branchSummary: (id, language) => call('engine:branchSummary', id, language),
  dropPendingMerge: id => call('engine:dropPendingMerge', id),
  nativeSessions: (projectId, engine, opts) => call('engine:nativeSessions', projectId, engine, opts),
  nativeSessionDetails: (projectId, engine, ids) => call('engine:nativeSessionDetails', projectId, engine, ids),
  importNativeSession: (projectId, engine, nativeId, opts) =>
    call('engine:importNativeSession', projectId, engine, nativeId, opts),
  cancelNativeImport: token => call('engine:cancelNativeImport', token),
  nativeSessionAction: (id, kind) => call('engine:nativeSessionAction', id, kind),
  sideQuestion: (id, question, history, extra) => call('engine:sideQuestion', id, question, history, extra),
  cancelSideQuestion: id => call('engine:cancelSideQuestion', id),
  handoffCodexToMobile: sessionId => call('engine:handoffCodexToMobile', sessionId),
  approvalRules: () => call('engine:approvalRules'),
  removeApprovalRule: id => call('engine:removeApprovalRule', id),
  tuiCheck: (sessionId, takeRestore) => call('engine:tuiCheck', sessionId, takeRestore),
  tuiOpen: sessionId => call('engine:tuiOpen', sessionId),
  tuiClose: (sessionId, opts) => call('engine:tuiClose', sessionId, opts),
  interrupt: (id, opts) => call('engine:interrupt', id, ...(opts ? [opts] : [])),
  interruptTurn: (id, turnId) => call('engine:interruptTurn', id, turnId),
  answer: (id, requestId, decision) => call('engine:answer', id, requestId, decision),
  approveReview: (id, itemId) => call('engine:approveReview', id, itemId),
  updateSession: (id, patch) => call('engine:updateSession', id, patch),
  deleteSession: id => call('engine:deleteSession', id),
  archiveSession: (id, archived, stopRunning) => call('engine:archiveSession', id, archived, stopRunning),
  renameSession: (id, title) => call('engine:renameSession', id, title),
  setSessionBottom: (id, bottomed) => call('engine:setSessionBottom', id, bottomed),
  setSessionPinned: (id, pinned) => call('engine:setSessionPinned', id, pinned),
  stopTask: (id, taskId) => call('engine:stopTask', id, taskId),
  goal: (id, action) => call('engine:goal', id, action),
  exportHtml: id => call('engine:exportHtml', id),
  quoteSession: (id, count) => call('engine:quoteSession', id, count),
  taskOutput: (id, taskId) => call('engine:taskOutput', id, taskId),
  mcp: (id, op) => call('engine:mcp', id, op),
  subagentTranscript: (id, agentId) => call('engine:subagentTranscript', id, agentId),
  subagentUsage: id => call('engine:subagentUsage', id),
  usageSummary: q => call('engine:usageSummary', q),
  usageList: q => call('engine:usageList', q),
  usageDaily: q => call('engine:usageDaily', q),
  usageExport: q => call('engine:usageExport', q),
  usageClear: () => call('engine:usageClear'),
  onEvent: cb => {
    const listener = (_event: Electron.IpcRendererEvent, e: HostEvent): void => cb(e)
    on('engine:event', listener)
    return () => {
      ipcRenderer.removeListener('engine:event', listener)
    }
  },
}

// 「关于」页：版本、运行环境，打开数据目录等（docs/ui/settings.md §5）
const appInfo: AppInfoBridge = {
  getInfo: () => call('app:info'),
  open: link => call('app:open', link),
  whatsNew: () => call('app:whatsNew'),
  setWhatsNew: patch => call('app:whatsNewSet', patch),
  ready: () => call('app:ready'),
}

// 本机日志（docs/ui/logging.md §4.7）：实时条目只在有页面订阅时才让主进程推过来
const logListeners = new Set<(entry: import('@pixelsky/protocol').LogEntry) => void>()
const profileListeners = new Set<(state: CaptureState) => void>()
let profileTimer: ReturnType<typeof setTimeout> | undefined
function updateProfile(state: CaptureState): CaptureState {
  if (state.revision <= capture.revision) return capture
  // 先让旧采样结算，随后才释放这一段的往返分布。
  capture = state
  clearTimeout(profileTimer)
  for (const listener of profileListeners) listener(state)
  trips = undefined
  lastTrips = undefined
  const left = state.until - Date.now()
  if (!state.paused && left > 0) {
    trips = new Durations()
    profileTimer = setTimeout(() => {
      lastTrips = trips?.summary()
      trips = undefined
    }, left)
  }
  return capture
}
on('log:profileChanged', (_event, state: CaptureState) => updateProfile(state))
const log: LogBridge = {
  profile: enabled => invoke<CaptureState>('log:profile', enabled).then(updateProfile),
  onProfile: callback => {
    profileListeners.add(callback)
    return () => {
      profileListeners.delete(callback)
    }
  },
  probe: () => invoke('log:probe'),
  roundTrips: () => trips?.summary() ?? lastTrips,
  read: query => call('log:read', query),
  onEntry: callback => {
    if (logListeners.size === 0) {
      on('log:entry', logEntryListener)
      void invoke('log:watch', true)
    }
    logListeners.add(callback)
    return () => {
      logListeners.delete(callback)
      if (logListeners.size > 0) return
      ipcRenderer.removeListener('log:entry', logEntryListener)
      void invoke('log:watch', false)
    }
  },
  settings: () => call('log:settings'),
  setVerbose: enabled => call('log:setVerbose', enabled),
  openFolder: () => call('log:open'),
  exportDiagnostics: () => call('log:export'),
  write: (level, message, fields) => send('log:write', { level, message, fields }),
  uncaught: () => send('log:uncaught'),
  frames: report => send('log:frames', report),
  // 内存分项只有 preload 拿得到（界面主世界没有 process / webFrame）：转发前附上（docs/memory-tier2.md §2）
  sample: sample =>
    call('log:sample', {
      ...sample,
      native: nativeMemoryFrom({
        heap: () => process.getHeapStatistics(),
        blink: () => process.getBlinkMemoryInfo(),
        usage: () => webFrame.getResourceUsage(),
      }),
    }),
}
function logEntryListener(_e: Electron.IpcRendererEvent, entry: import('@pixelsky/protocol').LogEntry): void {
  for (const listener of logListeners) listener(entry)
}

// 自动更新（docs/release-update.md §7）
const update: UpdateBridge = {
  state: () => call('update:state'),
  check: () => call('update:check'),
  install: () => call('update:install'),
  download: () => call('update:download'),
  setBeta: beta => call('update:setBeta', beta),
  onChange: callback => {
    const listener = (_e: Electron.IpcRendererEvent, state: UpdateState): void => callback(state)
    on('update:changed', listener)
    return () => {
      ipcRenderer.removeListener('update:changed', listener)
    }
  },
}

// 文件树目录监听：一个 files:changed 监听按订阅编号分发
let treeWatchId = 0
const treeWatchers = new Map<number, (change: import('../shared/types/workspace').TreeChange) => void>()
function treeChangeListener(
  _e: Electron.IpcRendererEvent,
  id: number,
  change: import('../shared/types/workspace').TreeChange,
): void {
  treeWatchers.get(id)?.(change)
}

// 渲染进程能用的能力只通过这里暴露，统一挂在 window.pixelsky 上
const files: FilesBridge = {
  target: ref => call('files:target', ref),
  list: (ref, path) => call('files:list', ref, path),
  listExisting: (ref, path) => call('files:list', ref, path, true),
  kind: (ref, path) => call('files:kind', ref, path),
  search: (ref, name) => call('files:search', ref, name),
  grep: (ref, query, requestId) => call('files:grep', ref, query, requestId),
  cancelGrep: requestId => call('files:cancelGrep', requestId),
  create: (ref, path, kind) => call('files:create', ref, path, kind),
  rename: (ref, from, to) => call('files:rename', ref, from, to),
  copy: (ref, from, to) => call('files:copy', ref, from, to),
  import: (ref, folder, sources, confirmed) => call('files:import', ref, folder, sources, confirmed),
  remove: (ref, path) => call('files:remove', ref, path),
  status: ref => call('files:status', ref),
  read: (ref, path) => call('files:read', ref, path),
  headContent: (ref, path) => call('files:headContent', ref, path),
  save: (ref, path, text, version) => call('files:save', ref, path, text, version),
  stage: (ref, request) => call('files:stage', ref, request),
  reveal: (ref, path) => call('files:reveal', ref, path),
  openDefault: (ref, path) => call('files:openDefault', ref, path),
  copyPath: (ref, path) => call('files:copyPath', ref, path),
  onBeforeClose: cb => {
    const listener = (): void => cb()
    on('files:beforeClose', listener)
    return () => ipcRenderer.removeListener('files:beforeClose', listener)
  },
  watch: (ref, onChange) => {
    const id = ++treeWatchId
    if (treeWatchers.size === 0) on('files:changed', treeChangeListener)
    treeWatchers.set(id, onChange)
    void invoke('files:watch', id, ref).catch(() => {})
    return () => {
      if (!treeWatchers.delete(id)) return
      void invoke('files:watch', id, null).catch(() => {})
      if (treeWatchers.size === 0) ipcRenderer.removeListener('files:changed', treeChangeListener)
    }
  },
  finishClose: () => call('files:finishClose'),
}
const editor: EditorBridge = {
  state: force => call('editor:state', force),
  preferences: patch => call('editor:preferences', patch),
  choose: (kind, name, mode) => call('editor:choose', kind, name, mode),
  remove: id => call('editor:remove', id),
  onChanged: cb => {
    const listener = (): void => cb()
    on('editor:changed', listener)
    return () => ipcRenderer.removeListener('editor:changed', listener)
  },
  open: (ref, id, path, line, col) => call('editor:open', ref, id, path, line, col),
  openMemory: (sessionId, path, action) => call('editor:openMemory', sessionId, path, action),
  statOutside: path => call('editor:statOutside', path),
  revealOutside: path => call('editor:revealOutside', path),
  pickOutside: () => call('editor:pickOutside'),
}
const windowControls: WindowBridge = {
  getState: () => call('window:getState'),
  minimize: () => call('window:minimize'),
  toggleMaximize: () => call('window:toggleMaximize'),
  snap: (layout, zone) => call('window:snap', layout, zone),
  snapOptions: () => call('window:snapOptions'),
  restoreSnap: () => call('window:restoreSnap'),
  close: () => call('window:close'),
  glassMaterials: () => call('window:glassMaterials'),
  setGlass: (material, base) => call('window:setGlass', material, base),
  onState: cb => {
    const listener = (_event: Electron.IpcRendererEvent, state: WindowState): void => cb(state)
    on('window:state', listener)
    return () => ipcRenderer.removeListener('window:state', listener)
  },
}
const projectTools: ProjectToolsBridge = {
  searchTasks: (text, id) => call('projectTools:searchTasks', text, id),
  pinTask: (id, pinned) => call('projectTools:pinTask', id, pinned),
  pinnedTasks: () => call('projectTools:pinnedTasks'),
  allTasks: () => call('projectTools:allTasks'),
  tasks: id => call('projectTools:tasks', id),
  createTask: (id, input) => call('projectTools:createTask', id, input),
  updateTask: (id, patch) => call('projectTools:updateTask', id, patch),
  deleteTask: id => call('projectTools:deleteTask', id),
  reorderTasks: (id, ids) => call('projectTools:reorderTasks', id, ids),
  environment: (ref, force) => call('projectTools:environment', ref, force),
  runTasks: (ref, templates) => call('projectTools:runTasks', ref, templates),
  checkPlan: ref => call('projectTools:checkPlan', ref),
  saveCheckConfig: (ref, config) => call('projectTools:saveCheckConfig', ref, config),
  runChecks: (ref, opts) => call('projectTools:runChecks', ref, opts),
  sessionChecks: ref => call('projectTools:sessionChecks', ref),
  setSessionChecks: (ref, on) => call('projectTools:setSessionChecks', ref, on),
  runSchedule: id => call('schedule:runNow', id),
  lastSessionCheck: sessionId => call('checks:last', sessionId),
  onSessionCheck: cb => {
    const listener = (_e: unknown, push: { sessionId: string; run: CheckRun | null }): void => cb(push)
    on('checks:session', listener)
    return () => ipcRenderer.removeListener('checks:session', listener)
  },
  gradleTasks: (ref, buildDir) => call('projectTools:gradleTasks', ref, buildDir),
  gradleTasksCancel: (ref, buildDir) => call('projectTools:gradleTasksCancel', ref, buildDir),
  services: ref => call('projectTools:services', ref),
  saveService: (ref, input) => call('projectTools:saveService', ref, input),
  deleteService: id => call('projectTools:deleteService', id),
  startService: id => call('projectTools:startService', id),
  stopService: (id, force) => call('projectTools:stopService', id, force),
  restartService: id => call('projectTools:restartService', id),
  portStatus: port => call('projectTools:portStatus', port),
  copies: id => call('projectTools:copies', id),
  branches: id => call('projectTools:branches', id),
  previewCopy: (id, input) => call('projectTools:previewCopy', id, input),
  createCopy: (id, input) => call('projectTools:createCopy', id, input),
  openCopy: id => call('projectTools:openCopy', id),
  removeCopy: (id, force, deleteBranch) => call('projectTools:removeCopy', id, force, deleteBranch),
  forgetCopy: id => call('projectTools:forgetCopy', id),
  chooseDirectory: () => call('projectTools:chooseDirectory'),
  openPath: ref => call('projectTools:openPath', ref),
  revealCopy: id => call('projectTools:revealCopy', id),
  openExternal: url => call('projectTools:openExternal', url),
  gitStatus: (ref, opts) => call('projectTools:gitStatus', ref, opts),
  gitDiff: (ref, input) => call('projectTools:gitDiff', ref, input),
  gitBranches: ref => call('projectTools:gitBranches', ref),
  gitStage: (ref, paths) => call('projectTools:gitStage', ref, paths),
  gitUnstage: (ref, paths) => call('projectTools:gitUnstage', ref, paths),
  gitDiscard: (ref, input) => call('projectTools:gitDiscard', ref, input),
  gitModules: ref => call('projectTools:gitModules', ref),
  gitIgnore: (ref, entries) => call('projectTools:gitIgnore', ref, { entries }),
  gitCommit: (ref, input) => call('projectTools:gitCommit', ref, input),
  gitPull: (ref, mode) => call('projectTools:gitPull', ref, mode),
  gitPush: (ref, input) => call('projectTools:gitPush', ref, input),
  gitFetch: ref => call('projectTools:gitFetch', ref),
  gitSwitch: (ref, input) => call('projectTools:gitSwitch', ref, input),
  gitCreateBranch: (ref, input) => call('projectTools:gitCreateBranch', ref, input),
  gitOperation: (ref, action) => call('projectTools:gitOperation', ref, action),
  gitLog: (ref, query) => call('projectTools:gitLog', ref, query),
  gitRefs: ref => call('projectTools:gitRefs', ref),
  gitShow: (ref, hash) => call('projectTools:gitShow', ref, hash),
  gitCompare: (ref, kind) => call('projectTools:gitCompare', ref, kind),
  gitHistoryAction: (ref, action) => call('projectTools:gitHistoryAction', ref, action),
  onChange: cb => {
    const listener = (_event: unknown, payload?: { kind?: unknown } | null): void =>
      cb(payload?.kind === 'output' ? 'output' : 'state')
    on('projectTools:changed', listener)
    return () => ipcRenderer.removeListener('projectTools:changed', listener)
  },
}
const projectBrowser: import('./project-browser').BrowserBridge = {
  state: ref => call('projectBrowser:state', ref),
  navigate: (ref, id, url) => call('projectBrowser:navigate', ref, id, url),
  select: (ref, id) => call('projectBrowser:select', ref, id),
  action: (ref, id, action) => call('projectBrowser:action', ref, id, action),
  viewport: (ref, bounds, opts) => call('projectBrowser:viewport', ref, bounds, opts),
  annotate: (ref, id, text, extra) => call('projectBrowser:annotate', ref, id, text, extra),
  pick: (ref, id, on, config) => call('projectBrowser:pick', ref, id, on, config),
  removeAnnotation: (ref, id, annotationId) => call('projectBrowser:removeAnnotation', ref, id, annotationId),
  issues: (ref, id) => call('projectBrowser:issues', ref, id),
  clearIssues: (ref, id) => call('projectBrowser:clearIssues', ref, id),
  find: (ref, id, text, opts) => call('projectBrowser:find', ref, id, text, opts),
  stopFind: (ref, id) => call('projectBrowser:stopFind', ref, id),
  zoom: (ref, id, move) => call('projectBrowser:zoom', ref, id, move),
  devtools: (ref, id) => call('projectBrowser:devtools', ref, id),
  capture: (ref, id, full) => call('projectBrowser:capture', ref, id, full),
  clearSiteData: (ref, id) => call('projectBrowser:clearSiteData', ref, id),
  preview: (ref, preview) => call('projectBrowser:preview', ref, preview),
  onChange: cb => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      state: import('../shared/types/project-browser').BrowserState,
    ): void => cb(state)
    on('projectBrowser:changed', listener)
    return () => ipcRenderer.removeListener('projectBrowser:changed', listener)
  },
  onKey: cb => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      event: Parameters<Parameters<import('./project-browser').BrowserBridge['onKey']>[0]>[0],
    ): void => cb(event)
    on('projectBrowser:key', listener)
    return () => ipcRenderer.removeListener('projectBrowser:key', listener)
  },
}
const terminal: TerminalBridge = {
  state: force => call('terminal:state', force),
  setDefaultProfile: id => call('terminal:setDefaultProfile', id),
  setEncoding: encoding => call('terminal:setEncoding', encoding),
  saveProfile: profile => call('terminal:saveProfile', profile),
  removeProfile: id => call('terminal:removeProfile', id),
  resetProfiles: () => call('terminal:resetProfiles'),
  chooseProgram: () => call('terminal:chooseProgram'),
  create: (ref, profileId, requestId) => call('terminal:create', ref, profileId, requestId),
  write: (id, gen, data) => call('terminal:write', id, gen, data),
  resize: (id, gen, cols, rows) => call('terminal:resize', id, gen, cols, rows),
  ack: (id, gen, seq) => send('terminal:ack', id, gen, seq),
  focused: value => send('terminal:focused', value),
  rename: (id, title) => call('terminal:rename', id, title),
  close: (id, force) => call('terminal:close', id, force),
  restart: (id, force) => call('terminal:restart', id, force),
  clipboardRead: () => call('terminal:clipboardRead'),
  paste: () => call('terminal:paste'),
  clipboardWrite: value => call('terminal:clipboardWrite', value),
  openLink: url => call('terminal:openLink', url),
  onEvent: cb => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      value: Parameters<TerminalBridge['onEvent']>[0] extends (event: infer E) => void ? E : never,
    ): void => cb(value)
    on('terminal:event', listener)
    return () => ipcRenderer.removeListener('terminal:event', listener)
  },
}
// 产物面板（docs/ui/artifacts-panel.md）：读取经过引擎核对改动记录；打开 / 显示只在本机
const artifacts: ArtifactsBridge = {
  list: input => call('engine:artifacts', input),
  change: input => call('engine:artifactChange', input),
  read: target => call('engine:artifactRead', target),
  open: target => call('artifacts:open', target),
  reveal: target => call('artifacts:reveal', target),
}
// 导出对话（docs/ui/conversation-export.md）：内容在渲染层写好，主进程弹保存对话框、写文件
const conversationExport: ExportBridge = {
  save: input => call('export:save', input),
}
// 系统通知：要不要提醒由渲染层判断，主进程负责弹出（docs/ui/notifications.md）
const notifications: NotificationsBridge = {
  supported: () => call('notify:supported'),
  show: input => call('notify:show', input),
  onClick: cb => {
    const listener = (_event: Electron.IpcRendererEvent, value: NotificationClick): void => cb(value)
    on('notify:clicked', listener)
    return () => ipcRenderer.removeListener('notify:clicked', listener)
  },
}
// 系统托盘：托盘菜单的命令、勿扰状态、关闭主窗口时的行为（docs/ui/tray.md）
const tray: TrayBridge = {
  onCommand: cb => {
    const listener = (_event: Electron.IpcRendererEvent, value: TrayCommand): void => cb(value)
    on('tray:command', listener)
    return () => ipcRenderer.removeListener('tray:command', listener)
  },
  reportDnd: until => send('tray:dnd', until),
  prefs: () => call('tray:prefs'),
  setPrefs: patch => call('tray:setPrefs', patch),
}
// 设置独立窗口（docs/ui/settings-window.md）
const settingsWindow: SettingsWindowBridge = {
  open: (section, row, hints) => call('settingsWindow:open', section, row, hints),
  dock: section => call('settingsWindow:dock', section),
  setPinned: on => call('settingsWindow:setPinned', on),
  state: () => call('settingsWindow:state'),
  reportWorkspace: workspace => send('settingsWindow:reportWorkspace', workspace),
  runInMain: action => call('mainWindow:run', action),
  onChange: cb => {
    const listener = (_event: Electron.IpcRendererEvent, value: SettingsWindowState): void => cb(value)
    on('settingsWindow:changed', listener)
    return () => ipcRenderer.removeListener('settingsWindow:changed', listener)
  },
  onNavigate: cb => {
    const listener = (_event: Electron.IpcRendererEvent, value: SettingsTarget): void => cb(value)
    on('settingsWindow:navigate', listener)
    return () => ipcRenderer.removeListener('settingsWindow:navigate', listener)
  },
  onOpenDialog: cb => {
    const listener = (_event: Electron.IpcRendererEvent, value: SettingsTarget): void => cb(value)
    on('settings:openDialog', listener)
    return () => ipcRenderer.removeListener('settings:openDialog', listener)
  },
  onMainAction: cb => {
    const listener = (_event: Electron.IpcRendererEvent, value: MainWindowAction): void => cb(value)
    on('mainWindow:action', listener)
    return () => ipcRenderer.removeListener('mainWindow:action', listener)
  },
}
// 协作频道（docs/ui/channels-phase-b.md §11）
const channels: ChannelsBridge = {
  state: () => call('channels:state'),
  messages: (id, before, beforeId) => call('channels:messages', id, before, beforeId),
  create: input => call('channels:create', input),
  update: (id, patch) => call('channels:update', id, patch),
  delete: id => call('channels:delete', id),
  share: (id, input) => call('channels:share', id, input),
  unshare: id => call('channels:unshare', id),
  side: id => call('channels:side', id),
  post: (id, input) => call('channels:post', id, input),
  postSnapshot: (id, input) => call('channels:postSnapshot', id, input),
  route: (id, input) => call('channels:route', id, input),
  attachments: (id, messageId) => call('channels:attachments', id, messageId),
  generateImage: input => call('channels:generateImage', input),
  cancelImage: id => call('channels:cancelImage', id),
  dismissImage: id => call('channels:dismissImage', id),
  markRead: id => call('channels:markRead', id),
  pin: (id, messageId, pinned) => call('channels:pin', id, messageId, pinned),
  proposal: (id, messageId, accept) => call('channels:proposal', id, messageId, accept),
  proposalAll: (id, messageId, accept) => call('channels:proposalAll', id, messageId, accept),
  memberChange: (id, messageId, action) => call('channels:memberChange', id, messageId, action),
  alert: (id, messageId, action) => call('channels:alert', id, messageId, action),
  markNeeds: (items, done) => call('channels:markNeeds', items, done),
  flow: (id, action) => call('channels:flow', id, action),
  dispatchIssue: (id, issue) => call('channels:dispatchIssue', id, issue),
  wakeup: (id, op) => call('channels:wakeup', id, op),
  runners: () => call('channels:runners'),
  runnerInstall: machineId => call('channels:runnerInstall', machineId),
  runnerRemove: machineId => call('channels:runnerRemove', machineId),
  bindRunner: (memberId, on) => call('channels:bindRunner', memberId, on),
  search: (text, opts) => call('channels:search', text, opts),
  saveMember: (channelId, input) => call('channels:saveMember', channelId, input),
  addMember: (channelId, memberId) => call('channels:addMember', channelId, memberId),
  removeMember: (channelId, memberId) => call('channels:removeMember', channelId, memberId),
  deleteMember: memberId => call('channels:deleteMember', memberId),
  liftCap: memberId => call('channels:liftCap', memberId),
  joinSession: input => call('channels:joinSession', input),
  leaveSession: (sessionId, channelId) => call('channels:leaveSession', sessionId, channelId),
  linkSessions: (channelId, sessionIds) => call('channels:linkSessions', channelId, sessionIds),
  unlinkSession: (channelId, sessionId) => call('channels:unlinkSession', channelId, sessionId),
  task: (taskId, action, memberId) => call('channels:task', taskId, action, memberId),
  queueControl: (taskId, action) => call('channels:queueControl', taskId, action),
  approveTask: (taskId, approve) => call('channels:approveTask', taskId, approve),
  setAgentPolicy: (channelId, memberId, policy, allow) =>
    call('channels:agentPolicy', channelId, memberId, policy, allow),
  setTeammate: rules => call('channels:teammate', rules),
  setLeadAutoPolicy: policy => call('channels:leadAutoPolicy', policy),
  patchInbox: (teamId, key, patch) => call('channels:inbox', teamId, key, patch),
  createTeam: name => call('teams:create', name),
  updateTeam: (teamId, patch) => call('teams:update', teamId, patch),
  deleteTeam: teamId => call('teams:delete', teamId),
  setDisplayName: (teamId, name) => call('teams:rename', teamId, name),
  invite: (teamId, email, role) => call('teams:invite', teamId, email, role),
  revokeInvite: (teamId, inviteId) => call('teams:revokeInvite', teamId, inviteId),
  respondInvite: (inviteId, accept) => call('teams:respond', inviteId, accept),
  setRole: (teamId, userId, role) => call('teams:setRole', teamId, userId, role),
  removeTeamMember: (teamId, userId) => call('teams:removeMember', teamId, userId),
  refreshTeams: () => call('teams:refresh'),
  onChange: cb => {
    const listener = (_e: Electron.IpcRendererEvent, state: ChannelsSnapshot): void => cb(state)
    on('channels:changed', listener)
    return () => ipcRenderer.removeListener('channels:changed', listener)
  },
  onMessage: cb => {
    const listener = (_e: Electron.IpcRendererEvent, push: ChannelMessagePush): void => cb(push)
    on('channels:message', listener)
    return () => ipcRenderer.removeListener('channels:message', listener)
  },
}
// 手机远程连接：设置 › 手机（docs/mobile-remote.md §5.4）
const mobile: MobileBridge = {
  state: () => call('mobile:state'),
  setPrefs: patch => call('mobile:setPrefs', patch),
  pairStart: lan => call('mobile:pairStart', lan),
  pairCancel: () => call('mobile:pairCancel'),
  pairDecide: accept => call('mobile:pairDecide', accept),
  revoke: id => call('mobile:revoke', id),
  setAccess: (id, access) => call('mobile:setAccess', id, access),
  seats: () => call('mobile:seats'),
  removeCloudDevice: id => call('mobile:removeCloudDevice', id),
  onChange: cb => {
    const listener = (_event: Electron.IpcRendererEvent, value: MobileState): void => cb(value)
    on('mobile:changed', listener)
    return () => ipcRenderer.removeListener('mobile:changed', listener)
  },
}
// 消息通道：设置 › 消息通道（docs/ui/one-click-connectors.md）
const im: ImBridgeApi = {
  state: () => call('im:state'),
  connect: (platform, input) => call('im:connect', platform, input),
  disconnect: platform => call('im:disconnect', platform),
  forget: platform => call('im:forget', platform),
  pairStart: platform => call('im:pairStart', platform),
  pairCancel: platform => call('im:pairCancel', platform),
  unbind: platform => call('im:unbind', platform),
  setProject: projectId => call('im:setProject', projectId),
  setTarget: (target, channelId) => call('im:setTarget', target, channelId),
  setChat: input => call('im:setChat', input),
  onChange: cb => {
    const listener = (_event: Electron.IpcRendererEvent, value: ImState): void => cb(value)
    on('im:changed', listener)
    return () => ipcRenderer.removeListener('im:changed', listener)
  },
}
// 设置云同步（docs/ui/settings-sync.md §5.1）
const settingsSync: SettingsSyncBridge = {
  pull: () => call('settings:pull'),
  push: changes => call('settings:push', changes),
  engine: () => call('settings:engine'),
  applyEngine: (key, value) => call('settings:applyEngine', key, value),
}
// 设置 › 反馈（docs/ui/feedback.md §5）
const feedback: FeedbackBridge = {
  state: () => call('feedback:state'),
  refresh: () => call('feedback:refresh'),
  list: before => call('feedback:list', before),
  get: id => call('feedback:get', id),
  create: input => call('feedback:create', input),
  reply: (id, input) => call('feedback:reply', id, input),
  close: id => call('feedback:close', id),
  preview: query => call('feedback:preview', query),
  attachment: (threadId, attachmentId) => call('feedback:attachment', threadId, attachmentId),
  pending: () => call('feedback:pending'),
  ack: ids => call('feedback:ack', ids),
  markAllRead: () => call('feedback:markAllRead'),
  onChange: cb => {
    const listener = (_event: Electron.IpcRendererEvent, value: FeedbackChange): void => cb(value)
    on('feedback:changed', listener)
    return () => ipcRenderer.removeListener('feedback:changed', listener)
  },
}
// 直播隐私模式（docs/ui/stream-privacy.md）：状态在主进程，几个窗口共用
const privacy: PrivacyBridge = {
  initial: config.privacy,
  set: patch => call('privacy:set', patch),
  onChange: cb => {
    const listener = (_event: Electron.IpcRendererEvent, value: PrivacyState): void => cb(value)
    on('privacy:changed', listener)
    return () => ipcRenderer.removeListener('privacy:changed', listener)
  },
}
contextBridge.exposeInMainWorld('pixelsky', {
  tray,
  privacy,
  settingsWindow,
  dotChat: {
    open: (key?: string) => invoke<void>('dotChat:open', key),
    catalog: (refresh?: boolean) => invoke('dotChat:catalog', refresh),
    snapshot: (key: string) => invoke('dotChat:snapshot', key),
    send: (key: string, id: string, text: string, files?: string[], requestId?: string) =>
      invoke<void>('dotChat:send', key, id, text, files, requestId),
    read: (
      key: string,
      options?: { before?: string; after?: string; overview?: boolean; overviewOnly?: boolean; seen?: boolean },
    ) => invoke('dotChat:read', key, options),
    readReceipt: (key: string) => invoke('dotChat:readReceipt', key),
    previewSelectedImage: (key: string, id: string) => invoke('dotChat:previewSelectedImage', key, id),
    pickFiles: (key: string) => invoke('dotChat:pickFiles', key),
    addFiles: (key: string, files: import('../shared/types/dot-chat').DotDroppedFile[]) =>
      invoke('dotChat:addFiles', key, files),
    onChange: (callback: (change: import('../shared/types/dot-chat').DotChatChange) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, change: import('../shared/types/dot-chat').DotChatChange) =>
        callback(change)
      on('dotChat:changed', listener)
      return () => ipcRenderer.removeListener('dotChat:changed', listener)
    },
    file: (key: string, fileId: string) => invoke('dotChat:file', key, fileId),
    saveFile: (key: string, fileId: string) => invoke<boolean>('dotChat:saveFile', key, fileId),
    computerOffer: (key: string, offer: string) => invoke<string>('dotChat:computerOffer', key, offer),
  },
  feedback,
  channels,
  mobile,
  im,
  settingsSync,
  machines: {
    state: () => call('machines:state'),
    save: input => call('machines:save', input),
    connect: (id, fingerprint) => call('machines:connect', id, fingerprint),
    disconnect: id => call('machines:disconnect', id),
    remove: id => call('machines:remove', id),
    select: id => call('machines:select', id),
    chooseKey: () => call('machines:chooseKey'),
    directories: (id, path) => call('machines:directories', id, path),
    addProject: (id, path) => call('machines:addProject', id, path),
    wslList: () => call('machines:wslList'),
    wslCheck: id => call('machines:wslCheck', id),
    wslSetNode: (id, path) => call('machines:wslSetNode', id, path),
    wslTerminal: id => call('machines:wslTerminal', id),
    workspaces: id => call('machines:workspaces', id),
    openWorkspace: choice => call('machines:openWorkspace', choice),
    onChange: callback => {
      const listener = (_e: Electron.IpcRendererEvent, state: import('../shared/types/machines').MachineState) =>
        callback(state)
      on('machines:changed', listener)
      return () => ipcRenderer.removeListener('machines:changed', listener)
    },
  } satisfies import('./machines').MachineBridge,
  platform: process.platform,
  /** 拖进来 / 粘贴的文件在磁盘上的路径（GitHub #15）；不是本机文件时为空字符串 */
  pathForFile: (file: File) => {
    try {
      return webUtils.getPathForFile(file)
    } catch {
      return ''
    }
  },
  /** 演示模式：显示照参考图写的演示数据，而不是空界面 */
  demo: config.demo,
  /** 同步窗口底色；transparent 仅供其他平台的原生覆盖层使用。Windows 按钮自绘。 */
  setTheme: (theme: 'light' | 'dark', transparent = false, background?: string) =>
    send('theme:set', theme, transparent, background),
  setLocale: (locale: 'zh-CN' | 'en-US') => call('ui:locale', locale),
  account,
  platformCatalog: {
    groups: () => call('platform:groups'),
    models: (id: string) => call('platform:models', id),
    keyMode: () => call('platform:keyMode'),
    setKeyMode: (mode: PlatformKeyMode) => call('platform:setKeyMode', mode),
  },
  providers: {
    list: () => call('providers:list'),
    save: input => call('providers:save', input),
    remove: id => call('providers:remove', id),
    test: input => call('providers:test', input),
    models: input => call('providers:models', input),
    billing: input => call('providers:billing', input),
    ccSwitch: () => call('providers:ccSwitch'),
    ccSwitchImport: refs => call('providers:ccSwitchImport', refs),
    onChange: callback => {
      const listener = (_e: Electron.IpcRendererEvent, state: import('../shared/types/providers').ProvidersState) =>
        callback(state)
      on('providers:changed', listener)
      return () => ipcRenderer.removeListener('providers:changed', listener)
    },
  } satisfies import('./providers').ProvidersBridge,
  voice: {
    get: () => call('voice:get'),
    save: input => call('voice:save', input),
    transcribe: input => call('voice:transcribe', input),
  } satisfies import('../shared/types/voice').VoiceBridge,
  subagents: {
    get: () => call('subagents:get'),
    set: settings => call('subagents:set', settings),
    onChange: callback => {
      const listener = (
        _e: Electron.IpcRendererEvent,
        settings: import('../shared/types/subagents').SubagentSettings,
      ) => callback(settings)
      on('subagents:changed', listener)
      return () => ipcRenderer.removeListener('subagents:changed', listener)
    },
  } satisfies import('../shared/types/subagents').SubagentsBridge,
  sessionStatus: {
    get: () => call('sessionStatus:get'),
    refresh: sessionId => call('sessionStatus:refresh', sessionId),
    mergeOptions: url => call('sessionStatus:mergeOptions', url),
    mergePr: (sessionId, url, method, deleteBranch) =>
      call('sessionStatus:mergePr', sessionId, url, method, deleteBranch),
    setAutofix: patch => call('sessionStatus:setAutofix', patch),
    onChange: callback => {
      const listener = (
        _e: Electron.IpcRendererEvent,
        state: import('../shared/types/session-status').SessionStatusState,
      ) => callback(state)
      on('sessionStatus:changed', listener)
      return () => ipcRenderer.removeListener('sessionStatus:changed', listener)
    },
  } satisfies import('../shared/types/session-status').SessionStatusBridge,
  prs: {
    list: (projectId, filter) => call('prs:list', projectId, filter),
    runSteps: url => call('prs:runSteps', url),
    checkout: (projectId, pr) => call('prs:checkout', projectId, pr),
    merge: (url, method, deleteBranch) => call('prs:merge', url, method, deleteBranch),
  } satisfies import('../shared/types/prs').PrsBridge,
  storage: {
    usage: force => call('storage:usage', force === true),
    open: () => call('storage:open'),
    clearCache: () => call('storage:clearCache'),
    deleteSessions: ids => call('storage:deleteSessions', ids),
    restoreSession: id => call('storage:restoreSession', id),
    clearCheckpoints: () => call('storage:clearCheckpoints'),
  } satisfies import('../shared/types/storage').StorageBridge,
  dataLocation: {
    info: () => call('dataLocation:info'),
    choose: () => call('dataLocation:choose'),
    move: path => call('dataLocation:move', path),
    use: path => call('dataLocation:use', path),
    cancelMove: () => call('dataLocation:cancelMove'),
    removeOld: () => call('dataLocation:removeOld'),
    dismiss: () => call('dataLocation:dismiss'),
  } satisfies import('../shared/types/data-location').DataLocationBridge,
  quota: {
    get: (provider, accountId) => call('quota:get', provider, accountId),
    refresh: (provider, opts, accountId) => call('quota:refresh', provider, opts, accountId),
    useResetCredit: () => call('quota:useResetCredit'),
    onChange: callback => {
      const listener = (_e: Electron.IpcRendererEvent, quota: import('@pixelsky/protocol').AccountQuota) =>
        callback(quota)
      on('quota:changed', listener)
      return () => ipcRenderer.removeListener('quota:changed', listener)
    },
  } satisfies import('../shared/types/quota').QuotaBridge,
  ai: {
    commitMessage: request => call('ai:commitMessage', request),
    optimizePrompt: request => call('ai:optimizePrompt', request),
    inlineEdit: request => call('ai:inlineEdit', request),
    memberDraft: request => call('ai:memberDraft', request),
    review: request => call('ai:review', request),
    cancel: requestId => call('ai:cancel', requestId),
    commitCharge: requestId => call('ai:commitCharge', requestId),
  } satisfies import('./ai').AiBridge,
  reviews: {
    load: legacy => call('reviews:load', legacy),
    set: (sessionId, turnKey, review) => call('reviews:set', sessionId, turnKey, review),
    onChange: callback => {
      const listener = (_e: Electron.IpcRendererEvent, change: import('../shared/types/ai').ReviewsChange) =>
        callback(change)
      on('reviews:changed', listener)
      return () => ipcRenderer.removeListener('reviews:changed', listener)
    },
  } satisfies import('./ai').ReviewsBridge,
  image: {
    generate: request => call('image:generate', request),
    cancel: itemId => call('image:cancel', itemId),
  } satisfies import('./image').ImageBridge,
  engine,
  app: appInfo,
  log,
  update,
  files,
  editor,
  window: windowControls,
  projectTools,
  projectBrowser,
  terminal,
  notifications,
  artifacts,
  conversationExport,
  extensions: {
    state: ref => call('extensions:state', ref),
    save: data => call('extensions:save', data),
    import: data => call('extensions:import', data),
    importMcp: (json, scope) => call('extensions:importMcp', json, scope),
    scanApps: ref => call('extensions:scanApps', ref ?? null),
    importApp: (ref, app, keys, scope) => call('extensions:importApp', ref ?? null, app, keys, scope),
    toggle: (id, enabled) => call('extensions:toggle', id, enabled),
    remove: id => call('extensions:remove', id),
    check: (id, ref) => call('extensions:check', id, ref),
    checkMcpDraft: (config, ref, id) => call('extensions:checkMcpDraft', config, ref, id),
    update: (id, apply) => call('extensions:update', id, apply),
    skillText: (id, ref) => call('extensions:skillText', id, ref),
    skillFiles: (id, ref) => call('extensions:skillFiles', id, ref),
    choose: kind => call('extensions:choose', kind),
    reveal: (id, ref) => call('extensions:reveal', id, ref),
    commands: ref => call('extensions:commands', ref),
    onChange: callback => {
      const listener = (): void => callback()
      on('extensions:changed', listener)
      return () => ipcRenderer.removeListener('extensions:changed', listener)
    },
  } satisfies ExtensionsBridge,
  extCommands: {
    run: (key, commandId, token) => call('extCommands:run', key, commandId, token),
    apiReply: (callId, reply) => call('extCommands:apiReply', callId, reply),
    grant: (key, permissions) => call('extCommands:grant', key, permissions),
    revoke: (key, permission) => call('extCommands:revoke', key, permission),
    onApi: callback => {
      const listener = (_e: Electron.IpcRendererEvent, c: ExtCommandApiCall): void => callback(c)
      on('extCommands:api', listener)
      return () => {
        ipcRenderer.removeListener('extCommands:api', listener)
      }
    },
    onFinished: callback => {
      const listener = (_e: Electron.IpcRendererEvent, token: string): void => callback(token)
      on('extCommands:finished', listener)
      return () => {
        ipcRenderer.removeListener('extCommands:finished', listener)
      }
    },
  } satisfies ExtCommandsBridge,
  extpacks: {
    state: () => call('extpacks:state'),
    addFolder: path => call('extpacks:addFolder', path ?? null),
    onigWasm: () => call('extpacks:onigWasm'),
    setEnabled: (key, enabled) => call('extpacks:setEnabled', key, enabled),
    remove: key => call('extpacks:remove', key),
    reload: key => call('extpacks:reload', key ?? null),
    setOptions: (key, patch) => call('extpacks:setOptions', key, patch),
    setMcp: (key, name, approved, values) => call('extpacks:setMcp', key, name, approved, values),
    readJson: (key, path) => call('extpacks:readJson', key, path),
    readText: (key, path) => call('extpacks:readText', key, path),
    reveal: key => call('extpacks:reveal', key),
    onChange: callback => {
      const listener = (): void => callback()
      on('extpacks:changed', listener)
      return () => ipcRenderer.removeListener('extpacks:changed', listener)
    },
  } satisfies ExtPacksBridge,
  extstore: {
    catalog: query => call('extstore:catalog', query),
    detail: id => call('extstore:detail', id),
    install: (id, version, options) => call('extstore:install', id, version, options ?? {}),
    cancel: id => call('extstore:cancel', id),
    checkUpdates: options => call('extstore:checkUpdates', options ?? {}),
    state: () => call('extstore:state'),
    refreshBlocklist: () => call('extstore:refreshBlocklist'),
    report: (id, input) => call('extstore:report', id, input),
    publisher: () => call('extstore:publisher'),
    register: name => call('extstore:register', name),
    pickUpload: input => call('extstore:pickUpload', input),
    upload: token => call('extstore:upload', token),
    withdraw: (id, version) => call('extstore:withdraw', id, version),
    delist: id => call('extstore:delist', id),
    relist: id => call('extstore:relist', id),
    publishCheck: (id, version) => call('extstore:publishCheck', id, version),
    onChange: callback => {
      const listener = (): void => callback()
      on('extstore:changed', listener)
      return () => ipcRenderer.removeListener('extstore:changed', listener)
    },
  } satisfies ExtStoreBridge,
})
