import { createServer } from 'node:http'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Launcher } from '../adapter'
import { run } from '../exec'
import { array, object, string } from './process'

const AGNES_PLUGIN = 'pixelsky-agnes-dispatch'
const AGNES_MARKETPLACE = 'pixelsky-agnes-builtin'
const AGNES_PLUGIN_ID = `${AGNES_PLUGIN}@${AGNES_MARKETPLACE}`
const AGNES_DISPATCH_MATCHER = '^(collaboration[.:]?)?(spawn_agent|Agent)$'
const pending = new Map<string, Promise<RegisterResult>>()

/** Codex 里同名登记指向别处、又看不出是像素星空自带的：不悄悄覆盖，交给用户在设置卡上确认（docs/ui/codex-subagent-model.md §11） */
export class AgnesForeignRegistration extends Error {
  constructor(readonly location: string) {
    super(`Codex 里的 Agnes 组件登记指向 ${location}，不是像素星空自带的。`)
  }
}

/** replaced：这次把指向别处的旧登记换成了当前位置，值是旧位置 */
export interface RegisterResult {
  replaced: string | null
}

/** 旧登记的位置：本地来源写文件夹，Git 之类写来源地址 */
function registrationLocation(existing: Record<string, unknown>): string {
  const source = object(existing.marketplaceSource)
  return string(existing.root) || string(source.url) || string(source.source) || string(source.path) || '未知位置'
}

/**
 * 本地来源。Codex 0.169 的 `plugin marketplace list --json` 只给 name、root，不带 marketplaceSource：
 * 没写来源类型时按 root 判断（以前要求 sourceType === local，同一位置也被当成「指向另一位置」，Agnes 一直起不来）
 */
function localSource(existing: Record<string, unknown>): boolean {
  const type = object(existing.marketplaceSource).sourceType
  return type === undefined || type === 'local'
}

/** 旧位置已经没了，或那里放的就是像素星空的 Agnes 组件（另一份安装、开发版）：换掉是安全的 */
function ourOrGone(existing: Record<string, unknown>): boolean {
  if (!localSource(existing)) return false
  const old = string(existing.root)
  if (!old) return false
  try {
    realpathSync(old)
  } catch {
    return true
  }
  try {
    return (
      string(object(JSON.parse(readFileSync(join(old, '.codex-plugin', 'plugin.json'), 'utf8'))).name) === AGNES_PLUGIN
    )
  } catch {
    return false
  }
}

/**
 * Native CLI owns plugin state. PixelSky never installs third-party source or marks hooks trusted.
 * replace：用户在设置卡上同意替换的旧位置（和现在登记的完全一样才替换）
 */
export function registerBundledDispatch(
  launcher: Launcher,
  env: NodeJS.ProcessEnv,
  bundle: string,
  exec: typeof run = run,
  replace: string | null = null,
): Promise<RegisterResult> {
  let root: string
  try {
    root = realpathSync(bundle)
  } catch {
    return Promise.reject(new Error('像素星空安装中缺少 Agnes 内置组件。'))
  }
  const version = () =>
    string(object(JSON.parse(readFileSync(join(root, '.codex-plugin', 'plugin.json'), 'utf8'))).version)
  const key = JSON.stringify([launcher, env.CODEX_HOME ?? join(homedir(), '.codex'), root])
  const earlier = pending.get(key)
  if (earlier) return earlier

  const parsed = (stdout: string): Record<string, unknown> => {
    try {
      return object(JSON.parse(stdout))
    } catch {
      throw new Error('当前 Codex 未返回可识别的插件状态。')
    }
  }
  const command = async (...args: string[]): Promise<Record<string, unknown>> => {
    const result = await exec(launcher, ['plugin', ...args, '--json'], env, 8_000, { cwd: dirname(root) })
    if (!result.ok) throw new Error('当前 Codex 无法注册内置组件，请更新 Codex 后重试。')
    return parsed(result.stdout)
  }
  const register = async (): Promise<RegisterResult> => {
    const add = async () => {
      const added = await command('marketplace', 'add', root)
      if (added.marketplaceName !== AGNES_MARKETPLACE) throw new Error('Agnes 内置市场标识不匹配。')
    }
    let replaced: string | null = null
    // 登记的文件夹被删了（换目录重装、删了开发版）：Codex 0.169 的 list 整个失败、点名我们这条。
    // 这条已经用不了，删掉重登到当前位置
    const first = await exec(launcher, ['plugin', 'marketplace', 'list', '--json'], env, 8_000, { cwd: dirname(root) })
    const broken = !first.ok ? new RegExp(`\`${AGNES_MARKETPLACE}\` at (.+?): `).exec(first.stderr) : null
    if (broken) {
      await command('marketplace', 'remove', AGNES_MARKETPLACE)
      replaced = broken[1].replace(/^\\\\\?\\/, '')
    }
    const listed = (broken || !first.ok ? await command('marketplace', 'list') : parsed(first.stdout)).marketplaces
    if (!Array.isArray(listed)) throw new Error('当前 Codex 未返回可识别的市场列表。')
    const existing = listed.map(object).find(m => m.name === AGNES_MARKETPLACE)
    if (!existing) await add()
    else {
      let location = ''
      try {
        location = realpathSync(string(existing.root))
      } catch {
        // 旧位置已经没了：下面按「没了」处理
      }
      if (!localSource(existing) || location !== root) {
        const old = registrationLocation(existing)
        // 别人的同名组件不悄悄覆盖；用户确认过的就是这一条，才替换
        if (!ourOrGone(existing) && old !== replace) throw new AgnesForeignRegistration(old)
        await command('marketplace', 'remove', AGNES_MARKETPLACE)
        await add()
        replaced = old
      }
    }
    const installed = (await command('list')).installed
    if (!Array.isArray(installed)) throw new Error('当前 Codex 未返回可识别的插件列表。')
    const plugin = installed.map(object).find(p => p.pluginId === AGNES_PLUGIN_ID)
    if (plugin && plugin.enabled !== true) throw new Error('Agnes 内置组件在 Codex 中已停用。')
    const expectedVersion = version()
    if (!plugin || plugin.version !== expectedVersion) {
      const added = await command('add', AGNES_PLUGIN_ID)
      if (added.pluginId !== AGNES_PLUGIN_ID || added.version !== expectedVersion)
        throw new Error('Agnes 内置组件标识或版本不匹配。')
    }
    return { replaced }
  }
  const work = register().finally(() => pending.delete(key))
  pending.set(key, work)
  return work
}
export type DispatchMode = 'suggest' | 'force'
export interface DispatchRequest {
  threadId: string
  turnId: string
  task: string
}
export type DispatchDecision = { model: string; effort?: string; marker?: string } | { reason: string }

export function trustedDispatchHook(value: unknown): boolean {
  return array(object(value).data).some(entry =>
    array(object(entry).hooks).some(raw => {
      const hook = object(raw)
      return (
        hook.source === 'plugin' &&
        hook.pluginId === AGNES_PLUGIN_ID &&
        hook.eventName === 'preToolUse' &&
        hook.enabled === true &&
        (hook.trustStatus === 'trusted' || hook.trustStatus === 'managed') &&
        hook.matcher === AGNES_DISPATCH_MATCHER
      )
    }),
  )
}

/** A per-session, loopback-only callback. No Codex credentials, transcript, or file access in the plugin. */
export async function startDispatchBridge(
  route: (input: DispatchRequest, signal: AbortSignal) => Promise<DispatchDecision>,
): Promise<{ env: NodeJS.ProcessEnv; close: () => void }> {
  const secret = Buffer.from('Bearer ' + randomUUID() + randomUUID())
  const server = createServer(async (req, res) => {
    const authorization = Buffer.from(req.headers.authorization ?? '')
    if (
      req.method !== 'POST' ||
      req.url !== '/agnes' ||
      authorization.length !== secret.length ||
      !timingSafeEqual(authorization, secret)
    ) {
      res.writeHead(403).end()
      return
    }
    const abort = new AbortController()
    res.once('close', () => abort.abort())
    const respond = (decision: DispatchDecision) => {
      if (!res.destroyed) res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(decision))
    }
    try {
      let body = ''
      for await (const chunk of req) {
        body += String(chunk)
        if (body.length > 20_000) {
          respond({ reason: 'Agnes dispatch payload is too large.' })
          return
        }
      }
      const data = object(JSON.parse(body))
      const threadId = string(data.threadId),
        turnId = string(data.turnId),
        task = string(data.task)
      if (!threadId || !turnId || !task.trim()) {
        respond({ reason: 'Agnes requires the native thread, turn, and delegated task.' })
        return
      }
      respond(await route({ threadId, turnId, task: task.slice(0, 4000) }, abort.signal))
    } catch {
      respond({ reason: 'Agnes could not evaluate this dispatch.' })
    }
  })
  server.requestTimeout = 20_000
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('Agnes could not open its local dispatch router')
  }
  server.unref()
  return {
    env: {
      PIXELSKY_AGNES_URL: `http://127.0.0.1:${address.port}/agnes`,
      PIXELSKY_AGNES_AUTH: secret.toString(),
    },
    close: () => {
      server.close()
      server.closeAllConnections()
    },
  }
}
