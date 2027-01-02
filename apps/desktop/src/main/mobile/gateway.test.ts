import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import {
  FrameType,
  Initiator,
  LINK_VERSION,
  PROLOGUE,
  RpcCore,
  SecureChannel,
  decodeFrame,
  decodeJson,
  decodeOffer,
  encodeFrame,
  encodeJson,
  fingerprint,
  fromBase64Url,
  generateKeypair,
  pairRequest,
  type Codec,
  type Keypair,
} from '@pixelsky/link'
import {
  type AccountQuota,
  codedError,
  ENGINES,
  type ImageAttachment,
  type Item,
  type SearchResult,
  type SessionSummary,
} from '@pixelsky/protocol'
import { imageOf } from '../core/engine/desktop-images'
import { bindOps } from '../core/ops'
import { git, type ToolsHost } from '../core/project-tools/common'
import { listWorkspaces, PROJECT_TOOL_OPS } from '../core/project-tools/ops'
import { ProjectTools } from '../core/project-tools/tools'
import { WorkspaceFiles } from '../core/workspace-files'
import { FILE_OPS } from '../core/workspace/ops'
import type { ProjectCopy } from '../../shared/types/project-tools'
import {
  DELTA_BATCH,
  checkSettings,
  IMAGE_INLINE,
  MobileGateway,
  PAIRING_TTL,
  CHANNEL_TEXT_LIMIT,
  PHONE_TEXT_LIMIT,
  phoneAccount,
  phoneRewind,
  phoneSessions,
  phoneSettings,
  PR_REFRESH_GAP,
  sanitize,
  type DesktopSources,
  type GatewayDeps,
  type PhoneSearch,
} from './gateway'
import { sameLan, type LanConnection } from './lan'
import type { StoredDevice } from './store'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { reviewFixRequest } from '../../shared/types/ai'
import { ReviewStore } from '../reviews/store'
import { prConflictRequest, type SessionPr, type SessionStatusState } from '../../shared/types/session-status'

const codec: Codec = {
  deflate: b => new Uint8Array(deflateRawSync(b)),
  inflate: (b, max) => new Uint8Array(inflateRawSync(b, { maxOutputLength: max })),
}
const wait = (ms = 0) => new Promise(r => setTimeout(r, ms))

const summary = (id: string, updatedAt: number, archivedAt: number | null = null): SessionSummary =>
  ({ record: { id, title: id, updatedAt, archivedAt }, state: 'idle' }) as unknown as SessionSummary

class Phone {
  readonly key: Keypair = generateKeypair()
  lan?: LanConnection
  readonly results: unknown[] = []
  readonly events: unknown[] = []
  rpc: RpcCore | null = null
  private channel: SecureChannel | null = null
  private handshake: ((body: Uint8Array) => void) | null = null
  constructor(
    public id: string,
    private readonly gateway: () => MobileGateway,
  ) {}
  deliver(frame: Uint8Array): void {
    const { type, body } = decodeFrame(frame)
    if (type === FrameType.PairResult) this.results.push(decodeJson(body))
    else if (type === FrameType.Handshake2) this.handshake?.(body)
    else if (type === FrameType.Data) this.channel?.receive(body)
  }
  pair(offerText: string, name = '测试手机'): void {
    const offer = decodeOffer(offerText)
    this.gateway().receive(
      this.id,
      encodeFrame(FrameType.Pair, encodeJson(pairRequest(offer, this.key.publicKey, name))),
      this.lan,
    )
  }
  async connect(desktop: Uint8Array): Promise<boolean> {
    const initiator = new Initiator({ local: this.key, remote: desktop, prologue: PROLOGUE })
    const done = new Promise<boolean>(resolve => {
      this.handshake = body => {
        const { result } = initiator.readMessage2(body)
        let rpc: RpcCore | null = null
        const channel = new SecureChannel(
          result,
          f => this.gateway().receive(this.id, f, this.lan),
          v => rpc?.receive(v),
          () => rpc?.close(),
          codec,
        )
        rpc = new RpcCore(m => void channel.send(m))
        rpc.onEvent = (_c, data) => this.events.push(data)
        this.channel = channel
        this.rpc = rpc
        resolve(true)
      }
      setTimeout(() => resolve(false), 50)
    })
    this.gateway().receive(this.id, encodeFrame(FrameType.Handshake1, initiator.writeMessage1()), this.lan)
    return done
  }
  call(method: string, ...args: unknown[]): Promise<unknown> {
    return this.rpc!.call(method, args, 2000)
  }
}

const picture = (dataBase64: string): ImageAttachment => ({
  id: 'img',
  name: 'a.png',
  mediaType: 'image/png',
  bytes: 3,
  width: 4000,
  height: 3000,
  dataBase64,
})
/** 会话里一条带两张图的用户消息（一小一大）和一条带图的工具结果 */
const withImages = [
  { kind: 'user', id: 'u1', text: '', attachments: [picture('QUJD'), picture('A'.repeat(IMAGE_INLINE + 4))] },
  { kind: 'tool', id: 't1', images: [picture('REVG')] },
] as Item[]

function setup(extra: Partial<GatewayDeps> = {}) {
  const desktop = generateKeypair()
  const devices: StoredDevice[] = []
  const calls: [string, unknown[], string][] = []
  const phones = new Map<string, Phone>()
  const cloudCalls: string[] = []
  let now = 1_000_000
  const deps: GatewayDeps = {
    store: {
      desktopId: 'desk-1',
      keypair: () => desktop,
      device: id => devices.find(d => d.id === id),
      devices,
      addDevice: d => {
        const stored = { ...d, lastSeenAt: null }
        devices.push(stored)
        return stored
      },
      touch: () => {},
    },
    desktopName: () => '测试电脑',
    relay: () => 'ws://127.0.0.1:1',
    call: async (channel, args, owner) => {
      calls.push([channel, args, owner])
      if (channel === 'engine:sessions') return [summary('old', 1), summary('archived', 9, 5), summary('new', 3)]
      if (channel === 'engine:openSessionTail') return { snapshot: { items: [] }, seq: 1 }
      if (channel === 'engine:image') return imageOf(withImages.find(i => i.id === args[1]) ?? null, args[2] as number)
      return { ok: channel }
    },
    send: (phone, frame) => phones.get(phone)?.deliver(frame),
    codec,
    cloud: {
      pairing: async () => (cloudCalls.push('pairing'), { code: 'cloud-code', expiresAt: now + 60_000 }),
      confirm: async phone => void cloudCalls.push('confirm ' + phone),
      remove: async phone => void cloudCalls.push('remove ' + phone),
      push: async (phone, payload) =>
        void cloudCalls.push(
          `push ${phone} ${payload.kind} ${payload.count} ${payload.session ?? '-'} ${payload.badge}`,
        ),
    },
    changed: () => {},
    now: () => now,
    pushTiming: { delay: 10, gap: 0 },
    ...extra,
  }
  const gateway = new MobileGateway(deps)
  const phone = (id: string) => {
    const p = new Phone(id, () => gateway)
    phones.set(id, p)
    return p
  }
  return { gateway, desktop, devices, calls, cloudCalls, phone, tick: (ms: number) => (now += ms) }
}

/** 配对并连上的手机 */
async function paired(t: ReturnType<typeof setup>, id = 'p1') {
  const p = t.phone(id)
  p.pair((await t.gateway.startPairing()).offer)
  await t.gateway.decide(true)
  expect(await p.connect(t.desktop.publicKey)).toBe(true)
  return p
}

const gateways: MobileGateway[] = []
afterEach(() => gateways.splice(0).forEach(g => g.close()))

describe('局域网直连', () => {
  const endpoint = 'ws://192.168.1.2:47836/lan'
  function direct(p: Phone) {
    let closed = false
    const socket: LanConnection = {
      send: f => p.deliver(f),
      close: () => {
        closed = true
      },
      waitForApproval() {},
      authenticated() {},
    }
    p.lan = socket
    return { socket, closed: () => closed }
  }
  it('按所选网卡的真实掩码限定私网来源', () => {
    expect(sameLan('10.1.2.3', '255.255.0.0', '10.1.100.5')).toBe(true)
    expect(sameLan('192.168.1.1', '255.255.255.128', '192.168.1.254')).toBe(false)
    for (const ip of ['8.8.8.8', '127.0.0.1', '::1', '172.32.0.1', '10.1.2.3'])
      expect(sameLan('172.31.1.2', '255.255.255.0', ip)).toBe(false)
  })
  it('直连不调用云配对和推送，中转断开不影响手机，撤销时关闭连接', async () => {
    const t = setup({ lanEndpoint: () => endpoint })
    const g = t.gateway
    gateways.push(g)
    const p = t.phone('temp')
    p.id = 'lan-' + fingerprint(p.key.publicKey).replaceAll('·', '')
    const route = direct(p)
    const offer = await g.startPairing(true)
    expect(decodeOffer(offer.offer).code).toBeUndefined()
    p.pair(offer.offer)
    expect(g.pairingState()?.status).toBe('confirm')
    g.dropRelay()
    await g.decide(true)
    expect(t.devices[0]?.lanOnly).toBe(true)
    expect(await p.connect(t.desktop.publicKey)).toBe(true)
    expect(g.online(p.id)).toBe(false)
    expect(await p.call('hello', { lan: true })).toMatchObject({ lanEndpoint: endpoint })
    expect(await p.call('away', false, true)).toEqual({ lanEndpoint: endpoint })
    expect(await p.call('away', false)).toBeNull()
    expect(g.viaLan(p.id)).toBe(true)
    g.phoneLeft(p.id)
    g.dropRelay()
    t.devices[0].access = 'view'
    await expect(p.call('engine:send', 's', { text: 'x' })).rejects.toThrow('MOBILE_FORBIDDEN')
    // 新连接只知道设备号，不能影响已有加密连接。
    const impostor = t.phone(p.id)
    const other = direct(impostor)
    g.receive(p.id, encodeFrame(FrameType.Data, new Uint8Array([1])), other.socket)
    g.phoneLeft(p.id, other.socket)
    expect(await p.call('hello')).toMatchObject({ access: 'view' })
    expect(route.closed()).toBe(false)
    g.revoke(p.id, true)
    await wait()
    expect(p.events).toContain(p.id)
    expect(route.closed()).toBe(true)
    expect(t.cloudCalls).toEqual([])
  })
  it('等待确认时允许原手机重连，别的手机和迟到的关闭事件不替换请求', async () => {
    const t = setup({ lanEndpoint: () => endpoint })
    const g = t.gateway
    gateways.push(g)
    const p = t.phone('temp')
    p.id = 'lan-' + fingerprint(p.key.publicKey).replaceAll('·', '')
    const original = direct(p)
    const { offer } = await g.startPairing(true)
    p.pair(offer)
    g.phoneLeft(p.id, original.socket)
    expect(g.pairingState()?.status).toBe('confirm')
    const other = t.phone('other')
    other.id = 'lan-' + fingerprint(other.key.publicKey).replaceAll('·', '')
    direct(other)
    other.pair(offer)
    expect(other.results).toEqual([{ status: 'expired' }])
    direct(p)
    p.pair(offer)
    g.phoneLeft(p.id, original.socket)
    await g.decide(true)
    expect(p.results).toEqual([{ status: 'pending' }, { status: 'pending' }, { status: 'accepted' }])
    expect(t.devices.map(d => d.id)).toEqual([p.id])
    expect(t.cloudCalls).toEqual([])
  })
  it('未获云设备授权时不接管中转连接，授权收回后直连失效', async () => {
    let allowed = false
    const t = setup({ lanEndpoint: () => endpoint, allowLan: () => allowed })
    gateways.push(t.gateway)
    const phone = await paired(t)
    const blocked = direct(phone)
    t.gateway.receive(phone.id, encodeFrame(FrameType.Handshake1, new Uint8Array()), blocked.socket)
    expect(blocked.closed()).toBe(true)
    expect(t.gateway.online(phone.id)).toBe(true)
    allowed = true
    const route = direct(phone)
    expect(await phone.connect(t.desktop.publicKey)).toBe(true)
    await phone.call('hello')
    t.gateway.phoneLeft(phone.id)
    expect(t.gateway.viaLan(phone.id)).toBe(true)
    allowed = false
    t.gateway.refreshLan()
    expect(route.closed()).toBe(true)
    expect(t.gateway.online(phone.id)).toBe(false)
  })
  it('过期或已取消的配对不能批准，拒绝不调用云端移除', async () => {
    const t = setup({ lanEndpoint: () => endpoint })
    gateways.push(t.gateway)
    const p = t.phone('temp')
    p.id = 'lan-' + fingerprint(p.key.publicKey).replaceAll('·', '')
    direct(p)
    p.pair((await t.gateway.startPairing(true)).offer)
    t.tick(PAIRING_TTL + 1)
    expect(t.gateway.pairingState()?.status).toBe('expired')
    await t.gateway.decide(true)
    expect(t.devices).toEqual([])
    p.pair((await t.gateway.startPairing(true)).offer)
    t.gateway.cancelPairing()
    await expect(t.gateway.decide(true)).rejects.toThrow('MOBILE_NO_PAIRING')
    expect(t.cloudCalls).toEqual([])
  })
})

describe('MobileGateway pairing', () => {
  it('pairs a phone that scanned the QR code after the user confirms', async () => {
    const t = setup()
    const p = t.phone('p1')
    const offer = await t.gateway.startPairing()
    expect(decodeOffer(offer.offer)).toMatchObject({ desktop: 'desk-1', name: '测试电脑', relay: 'ws://127.0.0.1:1' })
    expect(fromBase64Url(decodeOffer(offer.offer).key)).toEqual(t.desktop.publicKey)
    p.pair(offer.offer, 'Pixel 9')
    expect(t.gateway.pairingState()).toMatchObject({ status: 'confirm', request: { name: 'Pixel 9' } })
    expect(p.results).toEqual([{ status: 'pending' }])
    // 等确认时第二部手机扫同一个码：不理
    const other = t.phone('p2')
    other.pair(offer.offer)
    expect(other.results).toEqual([])
    await t.gateway.decide(true)
    expect(p.results).toEqual([{ status: 'pending' }, { status: 'accepted' }])
    expect(t.devices).toMatchObject([{ id: 'p1', name: 'Pixel 9', access: 'act' }])
    // 二维码里带云端配对码；确认先经过云端
    expect(decodeOffer(offer.offer).code).toBe('cloud-code')
    expect(t.cloudCalls).toEqual(['pairing', 'confirm p1'])
  })

  it('ignores forged, expired and rejected requests', async () => {
    const t = setup()
    const p = t.phone('p1')
    const offer = (await t.gateway.startPairing()).offer
    const forged = decodeOffer(offer)
    forged.secret = 'AAAAAAAAAAAAAAAAAAAAAA'
    t.gateway.receive('p1', encodeFrame(FrameType.Pair, encodeJson(pairRequest(forged, p.key.publicKey, 'x'))))
    expect(t.gateway.pairingState()?.status).toBe('waiting')
    t.tick(PAIRING_TTL + 1)
    expect(t.gateway.pairingState()?.status).toBe('expired')
    p.pair(offer)
    expect(p.results).toEqual([])
    await t.gateway.startPairing()
    p.pair(t.gateway.pairingState()!.offer)
    await t.gateway.decide(false)
    expect(p.results).toEqual([{ status: 'pending' }, { status: 'rejected' }])
    expect(t.devices).toEqual([])
    expect(t.cloudCalls.at(-1)).toBe('remove p1')
  })

  it('tells an unknown phone it is not paired here (a hint, not a removal) instead of shaking hands', async () => {
    const t = setup()
    const p = t.phone('stranger')
    expect(await p.connect(t.desktop.publicKey)).toBe(false)
    expect(p.results).toEqual([{ status: 'unknown' }])
    expect(t.gateway.online('stranger')).toBe(false)
  })

  it('answers a handshake it cannot read with handshake_failed and its link version', async () => {
    const t = setup()
    const p = await paired(t)
    t.gateway.receive(p.id, encodeFrame(FrameType.Handshake1, new Uint8Array(10)))
    expect(p.results.at(-1)).toEqual({ status: 'handshake_failed', v: LINK_VERSION })
  })
})

describe('MobileGateway calls', () => {
  it('serves allowed calls over the encrypted channel', async () => {
    const t = setup()
    gateways.push(t.gateway)
    const p = await paired(t)
    expect(t.gateway.online('p1')).toBe(true)
    expect(await p.call('hello')).toEqual({
      version: 1,
      name: '测试电脑',
      access: 'act',
      tools: true,
      queueMoveBefore: true,
    })
    const sessions = (await p.call('engine:sessions')) as SessionSummary[]
    expect(sessions.map(s => s.record.id)).toEqual(['new', 'old'])
    await p.call('engine:createSession', { projectId: 'proj', engine: 'codex', platform: {}, provider: {}, fast: true })
    await p.call('engine:send', 's1', { text: 'hi', clientMessageId: 'c1', settings: { model: 'x' } })
    expect(t.calls.slice(-2)).toEqual([
      ['engine:createSession', [{ projectId: 'proj', engine: 'codex', fast: true }], 'mobile:p1'],
      ['engine:send', ['s1', { text: 'hi', clientMessageId: 'c1' }], 'mobile:p1'],
    ])
    await expect(p.call('engine:deleteSession', 's1')).rejects.toThrow('MOBILE_UNSUPPORTED')
    await expect(p.call('sendStatus', 's1', 'c1')).rejects.toThrow('MOBILE_UNSUPPORTED')
    await expect(p.call('engine:updateSession', 's1', { permissionMode: 'full' })).rejects.toThrow(
      'MOBILE_BAD_ARGUMENT',
    )
    await expect(p.call('projectTools:gitDiscard', { projectId: 'proj' }, 'all')).rejects.toThrow('MOBILE_UNSUPPORTED')
  })

  it('sendStatus only checks a local send with current pairing and act access', async () => {
    const checked: string[][] = []
    const t = setup({
      local: {
        defaultEngine: () => 'codex',
        search: async () => ({}) as never,
        sendStatus: (sessionId, queueId) => {
          checked.push([sessionId, queueId])
          return sessionId === 's1' ? { queueId, status: 'cancelled' } : null
        },
      },
    })
    gateways.push(t.gateway)
    const p = await paired(t)
    expect(await p.call('hello')).toMatchObject({ sendStatus: true })
    expect(await p.call('sendStatus', 's1', 'q-1_2')).toEqual({ queueId: 'q-1_2', status: 'cancelled' })
    expect(await p.call('sendStatus', 's2', 'q-1_2')).toBeNull()
    expect(await p.call('sendStatus', 'ssh-ab~s1', 'q-1_2')).toBeNull()
    for (const args of [
      ['', 'q'],
      ['s'.repeat(201), 'q'],
      ['s1'],
      ['s1', ''],
      ['s1', 1],
      ['s1', 'a/b'],
      ['s1', 'q'.repeat(129)],
    ])
      await expect(p.call('sendStatus', ...args)).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    t.devices[0].access = 'view'
    await expect(p.call('sendStatus', 's1', 'q-1_2')).rejects.toThrow('MOBILE_FORBIDDEN')
    t.devices.splice(0)
    await expect(p.call('sendStatus', 's1', 'q-1_2')).rejects.toThrow('MOBILE_REVOKED')
    expect(checked).toEqual([
      ['s1', 'q-1_2'],
      ['s2', 'q-1_2'],
    ])
    expect(t.calls).toEqual([])
  })

  it('git image diffs: both sides shrunk to half a frame each; unavailable sides pass through (§15.17)', async () => {
    const big = 'data:image/png;base64,' + 'B'.repeat(IMAGE_INLINE)
    const t = setup({
      call: async channel =>
        channel === 'projectTools:gitDiff'
          ? {
              path: 'logo.png',
              original: null,
              modified: null,
              binary: true,
              tooLarge: false,
              images: {
                original: { dataUrl: 'data:image/png;base64,AAAA', bytes: 3 },
                modified: { dataUrl: big, bytes: 9 },
              },
            }
          : null,
      shrinkImage: image => ({ ...image, mediaType: 'image/jpeg', dataBase64: 'SMALL' }),
    })
    gateways.push(t.gateway)
    const p = await paired(t)
    expect(
      await p.call('projectTools:gitDiff', { projectId: 'proj' }, { path: 'logo.png', area: 'unstaged' }),
    ).toMatchObject({
      binary: true,
      images: {
        original: { dataUrl: 'data:image/png;base64,AAAA', bytes: 3 },
        modified: { dataUrl: 'data:image/jpeg;base64,SMALL', bytes: 9 },
      },
    })
  })

  it('fileImage: markdown image paths inside the session workspace only, shrunk to a frame (§15.17)', async () => {
    const calls: [string, unknown[]][] = []
    const t = setup({
      call: async (channel, args) => {
        calls.push([channel, args])
        if (channel === 'files:target') return { ref: args[0], name: 'app', path: '/home/me/app' }
        if (channel === 'files:read')
          return args[1] === 'out/shot.png'
            ? { kind: 'image', path: 'out/shot.png', dataUrl: 'data:image/png;base64,QUJD', bytes: 3 }
            : { kind: 'text', path: String(args[1]), content: 'x', version: 'v', bytes: 1, bom: false, newline: 'lf' }
        return null
      },
    })
    gateways.push(t.gateway)
    const p = await paired(t)
    expect(await p.call('fileImage', 's1', './out/shot.png')).toMatchObject({
      name: 'shot.png',
      mediaType: 'image/png',
      dataBase64: 'QUJD',
    })
    expect(await p.call('fileImage', 's1', '/home/me/app/out/shot.png')).toMatchObject({ dataBase64: 'QUJD' })
    // 项目外、::0、不是图片：不读或报不在
    await expect(p.call('fileImage', 's1', '/etc/passwd')).rejects.toThrow('MOBILE_NOT_FOUND')
    await expect(p.call('fileImage', 's1', '::0/etc/passwd')).rejects.toThrow('MOBILE_NOT_FOUND')
    await expect(p.call('fileImage', 's1', 'README.md')).rejects.toThrow('MOBILE_NOT_FOUND')
    expect(calls.filter(c => c[0] === 'files:read').map(c => c[1])).toEqual([
      [{ sessionId: 's1' }, 'out/shot.png'],
      [{ sessionId: 's1' }, 'out/shot.png'],
      [{ sessionId: 's1' }, 'README.md'],
    ])
  })

  it('fileImage: svg as text, missing vs offline told apart (§16.3)', async () => {
    let offline = false
    const t = setup({
      call: async (channel, args) => {
        if (channel === 'files:target') {
          if (offline) throw new Error('机器「box」连不上')
          return { ref: args[0], name: 'app', path: '/home/me/app' }
        }
        if (channel === 'files:read') {
          if (args[1] === 'gone.png') throw new Error('PIXELSKY_ERR:{"code":"files.notFound"}')
          if (args[1] === 'flaky.png') throw new Error('SSH 连接断开')
          const content = args[1] === 'logo.svg' ? '<svg xmlns="http://www.w3.org/2000/svg"></svg>' : 'not svg'
          return {
            kind: 'text',
            path: String(args[1]),
            content,
            version: 'v',
            bytes: content.length,
            bom: false,
            newline: 'lf',
          }
        }
        return null
      },
    })
    gateways.push(t.gateway)
    const p = await paired(t)
    const svg = (await p.call('fileImage', 's1', './logo.svg')) as { mediaType: string; dataBase64: string }
    expect(svg.mediaType).toBe('image/svg+xml')
    expect(Buffer.from(svg.dataBase64, 'base64').toString()).toContain('<svg')
    // 叫 .svg 但不是 SVG：照旧不给
    await expect(p.call('fileImage', 's1', './fake.svg')).rejects.toThrow('MOBILE_NOT_FOUND')
    await expect(p.call('fileImage', 's1', './gone.png')).rejects.toThrow('MOBILE_NOT_FOUND')
    await expect(p.call('fileImage', 's1', './flaky.png')).rejects.toThrow('MOBILE_OFFLINE')
    offline = true
    await expect(p.call('fileImage', 's1', './logo.svg')).rejects.toThrow('MOBILE_OFFLINE')
  })

  it('queueImage: a queued message image from the host snapshot (§16.3)', async () => {
    const t = setup({
      call: async channel =>
        channel === 'engine:openSession'
          ? {
              queue: [
                {
                  id: 'q1',
                  text: 'look',
                  attachments: [
                    {
                      id: 'a',
                      name: 'a.png',
                      mediaType: 'image/png',
                      bytes: 3,
                      width: 1,
                      height: 1,
                      dataBase64: 'QUJD',
                    },
                  ],
                },
              ],
            }
          : null,
    })
    gateways.push(t.gateway)
    const p = await paired(t)
    expect(await p.call('queueImage', 's1', 'q1', 0)).toMatchObject({ dataBase64: 'QUJD' })
    await expect(p.call('queueImage', 's1', 'q1', 1)).rejects.toThrow('MOBILE_NOT_FOUND')
    await expect(p.call('queueImage', 's1', 'nope', 0)).rejects.toThrow('MOBILE_NOT_FOUND')
    await expect(p.call('queueImage', 's1', 'q1', -1)).rejects.toThrow('MOBILE_BAD_ARGUMENT')
  })

  it('serves the tools with rebuilt arguments and phone-sized results', async () => {
    const calls: [string, unknown[], string][] = []
    const long = Array.from({ length: 40_000 }, (_, i) => `${i} ${'x'.repeat(20)}`).join('\n')
    const t = setup({
      call: async (channel, args, owner) => {
        calls.push([channel, args, owner])
        if (channel === 'projectTools:gitDiff')
          return { path: 'a.ts', original: 'a\nb\nc\n', modified: 'a\nB\nc\n', binary: false, tooLarge: false }
        if (channel === 'files:read')
          return args[1] === 'big.txt'
            ? {
                kind: 'text',
                path: 'big.txt',
                content: long,
                version: 'v',
                bytes: long.length,
                bom: false,
                newline: 'lf',
              }
            : {
                kind: 'image',
                path: 'p.png',
                dataUrl: 'data:image/png;base64,' + 'A'.repeat(IMAGE_INLINE + 10),
                bytes: 1,
              }
        if (channel === 'engine:artifacts')
          return { requestId: 1, turns: Array.from({ length: 120 }, () => ({})), delivered: [], truncated: false }
        return { ok: channel }
      },
      shrinkImage: image => ({ ...image, mediaType: 'image/jpeg', dataBase64: 'SMALL' }),
    })
    gateways.push(t.gateway)
    const p = await paired(t)
    const ref = { projectId: 'proj', extra: 'x' }
    expect(await p.call('projectTools:gitDiff', ref, { path: 'a.ts', area: 'unstaged', to: 'HEAD' })).toEqual({
      path: 'a.ts',
      binary: false,
      tooLarge: false,
      diff: '@@ -1,3 +1,3 @@\n a\n-b\n+B\n c',
      added: 1,
      removed: 1,
      cut: false,
    })
    const big = (await p.call('files:read', ref, 'big.txt')) as { content: string; cut?: boolean; readonly?: boolean }
    expect(big).toMatchObject({ cut: true, readonly: true })
    expect(big.content.length).toBeLessThanOrEqual(PHONE_TEXT_LIMIT)
    expect(big.content.endsWith('\n')).toBe(true)
    expect(await p.call('files:read', { sessionId: 's1' }, 'p.png')).toMatchObject({
      kind: 'image',
      dataUrl: 'data:image/jpeg;base64,SMALL',
    })
    const artifacts = (await p.call('engine:artifacts', { projectId: 'proj', days: 99, workspace: 'C:/' })) as {
      turns: unknown[]
      truncated: boolean
    }
    expect(artifacts.turns).toHaveLength(100)
    expect(artifacts.truncated).toBe(true)
    await p.call('projectTools:gitCommit', ref, { message: '修复', all: true, push: true, amend: true })
    await p.call('projectTools:gitPush', ref, { publish: true, force: true })
    await p.call('projectTools:gitStage', ref, ['a.ts'])
    await p.call('projectTools:createTask', 'proj', { title: '写测试', status: 'pending', order: 5, projectId: 'x' })
    await p.call('projectTools:updateTask', 't1', { status: 'completed', pinnedAt: 1 })
    expect(calls.map(c => [c[0], c[1]])).toEqual([
      ['projectTools:gitDiff', [{ projectId: 'proj' }, { path: 'a.ts', area: 'unstaged' }]],
      ['files:read', [{ projectId: 'proj' }, 'big.txt']],
      ['files:read', [{ sessionId: 's1' }, 'p.png']],
      ['engine:artifacts', [{ projectId: 'proj', days: 30, requestId: 1 }]],
      ['projectTools:gitCommit', [{ projectId: 'proj' }, { message: '修复', all: true, push: true }]],
      ['projectTools:gitPush', [{ projectId: 'proj' }, { publish: true }]],
      ['projectTools:gitStage', [{ projectId: 'proj' }, ['a.ts']]],
      ['projectTools:createTask', ['proj', { title: '写测试', status: 'pending' }]],
      ['projectTools:updateTask', ['t1', { status: 'completed' }]],
    ])
    expect(calls.every(c => c[2] === 'mobile:p1')).toBe(true)
    // 只能看的手机：能看，不能写
    t.devices[0].access = 'view'
    expect(await p.call('projectTools:gitStatus', ref)).toEqual({ ok: 'projectTools:gitStatus' })
    await expect(p.call('projectTools:gitCommit', ref, { message: 'x' })).rejects.toThrow('MOBILE_FORBIDDEN')
    await expect(p.call('projectTools:createTask', 'proj', { title: 'x' })).rejects.toThrow('MOBILE_FORBIDDEN')
    // 压缩上下文（mobile-app.md §18）也要「可以操作」
    await expect(p.call('engine:compact', 's1')).rejects.toThrow('MOBILE_FORBIDDEN')
    // 参数不对的不发给电脑
    await expect(p.call('projectTools:gitDiff', ref, { path: 'a', area: 'commit' })).rejects.toThrow(
      'MOBILE_BAD_ARGUMENT',
    )
    await expect(p.call('files:list', {}, '')).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    // 项目外的完整路径（::0/）：不能读、不能列
    await expect(p.call('files:read', ref, '::0/C:/Users/me/.ssh/id_rsa')).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    await expect(p.call('files:list', ref, '::0\\C:\\')).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    await expect(p.call('files:list', ref, '::0')).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    expect(calls).toHaveLength(10)
  })

  it('同名文件、分支和 Git 差异只从选中的工作树读取，副本失效不降级', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pixelsky-mobile-worktrees-'))
    const project = join(root, 'project')
    const copy = join(root, 'copy')
    try {
      await mkdir(project)
      await git(project, ['init', '-q', '-b', 'main'])
      await writeFile(join(project, 'same.txt'), 'initial\n')
      await git(project, ['add', 'same.txt'])
      await git(project, [
        '-c',
        'user.name=test',
        '-c',
        'user.email=test@example.invalid',
        'commit',
        '--no-gpg-sign',
        '-qm',
        'init',
      ])
      await git(project, ['worktree', 'add', '-q', '-b', 'feature', copy])
      await writeFile(join(project, 'same.txt'), 'primary\n')
      await writeFile(join(copy, 'same.txt'), 'secondary\n')
      let session: string | null = copy
      let deleteDuringRead = false
      const host: ToolsHost = {
        resolve: ref => {
          if (ref.projectId === 'other') return { projectId: 'other', name: '另一项目', path: project }
          const path = ref.projectId === 'p' ? project : ref.sessionId === 's' ? session : null
          if (!path) throw new Error('已删除')
          return { projectId: 'p', name: '项目', path }
        },
        sessions: () => [],
        plans: () => [],
        create: () => {
          throw new Error('只读')
        },
        withStopped: async (_path, run) => run(),
      }
      const tools = new ProjectTools(root, host, () => {})
      tools.copies.store.data.copies.push({ path: copy, projectId: 'p', id: 'c', name: '副本' } as ProjectCopy)
      const files = new WorkspaceFiles(ref => ({ ref, ...host.resolve(ref) }))
      const ops: Record<string, (...args: unknown[]) => unknown> = {
        ...bindOps(FILE_OPS, { files }),
        ...bindOps(PROJECT_TOOL_OPS, { tools, host }),
      }
      const reads: unknown[] = []
      const t = setup({
        workspaces: {
          resolve: host.resolve,
          choices: id => listWorkspaces({ tools, host }, id),
          machine: () => 'Linux',
        },
        call: async (method, args) => {
          if (method !== 'files:kind') reads.push(args[0])
          const result = await ops[method](...args)
          if (deleteDuringRead && method === 'files:read') session = null
          return result
        },
      })
      gateways.push(t.gateway)
      const p = await paired(t)
      t.devices[0].access = 'view'
      expect(await p.call('hello')).toMatchObject({ workspaceRead: true })
      const main = { projectId: 'p', sessionId: 's' }
      const tree = { ...main, copyId: 'c' }
      const read = (target: object, method = 'files:read', arg: unknown = 'same.txt') =>
        p.call('workspaceRead', target, method, arg)
      expect(await read(main)).toMatchObject({
        workspace: { path: project, branch: 'main', copyId: 'c', machine: 'Linux' },
        result: { content: 'primary\n' },
      })
      expect(await read(tree)).toMatchObject({
        workspace: { path: copy, branch: 'feature' },
        result: { content: 'secondary\n' },
      })
      expect(await read(tree, 'files:list', '')).toMatchObject({ result: { entries: [{ path: 'same.txt' }] } })
      expect(await read(tree, 'projectTools:gitStatus')).toMatchObject({ result: { branch: 'feature' } })
      expect(await read(tree, 'projectTools:gitDiff', { path: 'same.txt', area: 'unstaged' })).toMatchObject({
        result: { diff: expect.stringContaining('+secondary') },
      })
      await expect(read({ ...tree, path: project })).rejects.toThrow('MOBILE_BAD_ARGUMENT')
      await expect(read(tree, 'projectTools:gitStage', ['same.txt'])).rejects.toThrow('MOBILE_BAD_ARGUMENT')
      await expect(read(tree, 'files:read', '::1/same.txt')).rejects.toThrow('MOBILE_BAD_ARGUMENT')
      await expect(read({ ...tree, projectId: 'other' })).rejects.toThrow('MOBILE_WORKSPACE_GONE')
      await expect(read({ ...tree, copyId: 'other' })).rejects.toThrow('MOBILE_WORKSPACE_GONE')
      await expect(read({ projectId: 'p', copyId: 'c' })).rejects.toThrow('MOBILE_BAD_ARGUMENT')
      session = project
      expect(await read(main)).toMatchObject({ workspace: { copyId: null } })
      await expect(read(tree)).rejects.toThrow('MOBILE_WORKSPACE_GONE')
      session = copy
      deleteDuringRead = true
      await expect(read(tree)).rejects.toThrow('MOBILE_WORKSPACE_GONE')
      await expect(read(tree)).rejects.toThrow('MOBILE_WORKSPACE_GONE')
      session = copy
      await rm(copy, { recursive: true, force: true })
      await expect(read(tree)).rejects.toThrow('MOBILE_WORKSPACE_GONE')
      expect(reads).toEqual([
        { projectId: 'p' },
        ...Array(4).fill({ sessionId: 's' }),
        { projectId: 'p' },
        { sessionId: 's' },
      ])
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5 })
    }
  }, 20_000)

  it('手机能操作时也不能暂存、提交或推送会话副本', async () => {
    const t = setup()
    gateways.push(t.gateway)
    const p = await paired(t)
    for (const method of ['gitStage', 'gitUnstage', 'gitCommit', 'gitPush']) {
      for (const ref of [{ sessionId: 's' }, { projectId: 'p', sessionId: 's' }, { projectId: 'p', copyId: 'c' }]) {
        await expect(p.call('projectTools:' + method, ref, 'all')).rejects.toThrow('MOBILE_FORBIDDEN')
      }
    }
    await expect(p.call('files:list', { projectId: 'p', sessionId: 's' }, '')).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    expect(t.calls).toEqual([])
  })

  it('lists folders and adds projects on this computer for phones that can act', async () => {
    const listed: (string | null)[] = []
    const t = setup({
      local: {
        defaultEngine: () => 'claude',
        search: async () => ({ requestId: 1, results: [], truncated: false, partial: false, sessionCount: 0 }),
        directories: async path => (
          listed.push(path),
          { path: path ?? 'C:/Users/me', parent: null, directories: ['code'] }
        ),
        addProject: path => ({ id: 'proj-2', name: 'code', path, addedAt: 1 }),
      },
    })
    gateways.push(t.gateway)
    const p = await paired(t)
    expect(await p.call('directories')).toMatchObject({ path: 'C:/Users/me', directories: ['code'] })
    expect(await p.call('directories', 'C:/Users/me/code')).toMatchObject({ path: 'C:/Users/me/code' })
    expect(listed).toEqual([null, 'C:/Users/me/code'])
    expect(await p.call('addProject', 'C:/Users/me/code')).toMatchObject({ id: 'proj-2' })
    t.devices[0].access = 'view'
    await expect(p.call('directories')).rejects.toThrow('MOBILE_FORBIDDEN')
    await expect(p.call('addProject', 'C:/x')).rejects.toThrow('MOBILE_FORBIDDEN')
  })

  it('answers its own calls: default engine, content search (newest cancels the last), images', async () => {
    const searched: [string, string | null][] = []
    const signals: AbortSignal[] = []
    const t = setup({
      local: {
        defaultEngine: () => 'codex',
        search: async (text, projectId, signal) => {
          searched.push([text, projectId])
          signals.push(signal)
          if (text === '慢') await wait(30)
          const results = Array.from({ length: 40 }, (_, i) => ({ id: 'r' + i }) as SearchResult)
          return { requestId: 1, results, truncated: false, partial: false, sessionCount: 3 }
        },
      },
      // 1600 以下才缩到放得下一帧
      shrinkImage: (image, edge) => ({
        ...image,
        mediaType: 'image/jpeg',
        dataBase64: edge <= 1600 ? 'R0hJ' : image.dataBase64,
      }),
    })
    gateways.push(t.gateway)
    const p = await paired(t)
    t.devices[0].access = 'view'
    expect(await p.call('defaults')).toEqual({ engine: 'codex', allowFull: false })
    const slow = p.call('search', '慢')
    const found = (await p.call('search', '  登录页  ', 'proj-1')) as PhoneSearch
    await slow
    expect(searched).toEqual([
      ['慢', null],
      ['登录页', 'proj-1'],
    ])
    expect(signals[0].aborted).toBe(true)
    expect(found.results).toHaveLength(30)
    expect(found.truncated).toBe(true)
    expect(await p.call('search', '   ')).toEqual({ results: [], truncated: false })
    expect(await p.call('image', 's1', 'u1', 0)).toMatchObject({ mediaType: 'image/png', dataBase64: 'QUJD' })
    expect(await p.call('image', 's1', 'u1', 1)).toMatchObject({ mediaType: 'image/jpeg', dataBase64: 'R0hJ' })
    expect(await p.call('image', 's1', 't1', 0)).toMatchObject({ dataBase64: 'REVG' })
    // 只取那一张，不再整份 openSession
    expect(t.calls.at(-1)).toEqual(['engine:image', ['s1', 't1', 0], 'mobile:p1'])
    expect(t.calls.some(([channel]) => channel === 'engine:openSession')).toBe(false)
    await expect(p.call('image', 's1', 'u1', 2)).rejects.toThrow('MOBILE_NOT_FOUND')
    await expect(p.call('image', 's1', 'u1', -1)).rejects.toThrow('MOBILE_BAD_ARGUMENT')
  })

  const acct = { name: 'Ann', balance: 3.5, currency: 'USD', plan: null, updatedAt: 7, rateLimits: [] }
  it('account: slim object, unsupported without local.account, allowed for a view-only phone', async () => {
    const t = setup({ local: { defaultEngine: () => 'codex', search: async () => ({}) as never, account: () => acct } })
    gateways.push(t.gateway)
    const p = await paired(t)
    t.devices[0].access = 'view'
    expect(await p.call('account')).toEqual(acct)
    const none = setup({ local: { defaultEngine: () => 'codex', search: async () => ({}) as never } })
    gateways.push(none.gateway)
    await expect((await paired(none)).call('account')).rejects.toThrow('MOBILE_UNSUPPORTED')
    const out = setup({
      local: { defaultEngine: () => 'codex', search: async () => ({}) as never, account: async () => null },
    })
    gateways.push(out.gateway)
    expect(await (await paired(out)).call('account')).toBeNull()
  })

  // 反馈（docs/mobile-app.md §8.5）：看要「只看」，提交 / 补充 / 关闭要「可操作」；长日志截短、大图缩小；未读变化只说数
  it('feedback: view-only phones read, only act phones write; big logs cut, big images shrunk', async () => {
    const calls: unknown[][] = []
    const detail = { thread: { id: 't1' }, messages: [] } as never
    const feedback = {
      state: () =>
        ({
          status: 'ready',
          signedIn: true,
          unreadCount: 1,
          threads: [],
          nextBefore: null,
          error: null,
          checkedAt: 1,
        }) as never,
      list: async (before: unknown) => (calls.push(['list', before]), { threads: [], nextBefore: null }) as never,
      get: async (id: unknown) => (calls.push(['get', id]), detail),
      attachment: async (_t: unknown, id: unknown) =>
        (id === 1
          ? { kind: 'log', text: 'x'.repeat(PHONE_TEXT_LIMIT + 10) }
          : { kind: 'image', mediaType: 'image/png', data: 'y'.repeat(IMAGE_INLINE + 1) }) as never,
      preview: async (w: unknown) => (calls.push(['preview', w]), { diagnosticsText: 'd', logs: null }),
      create: async (input: unknown) => (calls.push(['create', input]), detail),
      reply: async (id: unknown, input: unknown) => (calls.push(['reply', id, input]), detail),
      close: async (id: unknown) => (calls.push(['close', id]), detail),
      markAllRead: async () => void calls.push(['markAllRead']),
    }
    const t = setup({
      local: { defaultEngine: () => 'codex', search: async () => ({}) as never, feedback: () => feedback },
      shrinkImage: image => ({ ...image, dataBase64: 'small' }),
    })
    gateways.push(t.gateway)
    const p = await paired(t)
    t.devices[0].access = 'view'
    expect(await p.call('feedback:state')).toMatchObject({ signedIn: true, unreadCount: 1 })
    expect(JSON.stringify(await p.call('feedback:state'))).not.toContain('@')
    await p.call('feedback:list', null)
    await p.call('feedback:get', 't1')
    await p.call('feedback:markAllRead')
    await p.call('feedback:preview', { since: 1 })
    await expect(p.call('feedback:create', { type: 'bug' })).rejects.toThrow('MOBILE_FORBIDDEN')
    await expect(p.call('feedback:reply', 't1', { body: 'x' })).rejects.toThrow('MOBILE_FORBIDDEN')
    await expect(p.call('feedback:close', 't1')).rejects.toThrow('MOBILE_FORBIDDEN')
    const log = (await p.call('feedback:attachment', 't1', 1)) as { text: string; cut?: boolean }
    expect(log.text.length).toBe(PHONE_TEXT_LIMIT)
    expect(log.cut).toBe(true)
    expect(await p.call('feedback:attachment', 't1', 2)).toEqual({
      kind: 'image',
      mediaType: 'image/png',
      data: 'small',
    })
    t.devices[0].access = 'act'
    await p.call('feedback:create', { type: 'bug' })
    await p.call('feedback:reply', 't1', { body: 'x' })
    await p.call('feedback:close', 't1')
    expect(calls.map(c => c[0])).toEqual(['list', 'get', 'markAllRead', 'preview', 'create', 'reply', 'close'])
    expect(calls[4]).toEqual(['create', { type: 'bug' }])
    // 未读变化：只发未读数，不带反馈内容和邮箱
    t.gateway.hostEvent('feedback:changed', [
      { state: { email: 'a@b.c', unreadCount: 2, threads: [{ title: 'secret' }] } },
    ])
    await wait(20)
    expect(p.events.at(-1)).toEqual({ kind: 'feedback', unread: 2 })
    // 电脑上反馈模块还没起来：说不支持
    const none = setup({
      local: { defaultEngine: () => 'codex', search: async () => ({}) as never, feedback: () => null },
    })
    gateways.push(none.gateway)
    await expect((await paired(none)).call('feedback:state')).rejects.toThrow('MOBILE_UNSUPPORTED')
  })

  it('checkout: view phones see the store and orders; only act phones order / cancel; coded errors become phone codes', async () => {
    const order = {
      orderId: 9,
      kind: 'balance',
      status: 'pending',
      method: 'alipay',
      methodLabel: '支付宝',
      payAmount: 72,
      payCurrency: 'CNY',
      feeRate: 0,
      credited: 10,
      bonus: 0,
      plan: null,
      qrContent: 'https://pay.example.com/cashier?o=1',
      qrSource: 'provider',
      payUrl: null,
      createdAt: 'x',
      expiresAt: 'y',
      paidAt: null,
      completedAt: null,
      serverTime: 'z',
      reused: false,
    } as const
    const log: unknown[] = []
    const checkout = {
      store: async () =>
        ({
          enabled: true,
          currency: 'CNY',
          plans: [],
          recharge: {},
          methods: [],
          helpText: '',
          purchaseUrl: '/buy',
          redeemUrl: '/r',
        }) as never,
      create: async (input: unknown) => {
        log.push(input)
        if ((input as { amount?: number }).amount === 1)
          throw codedError('checkout.AMOUNT_OUT_OF_RANGE', { min: 5, max: 500 })
        if ((input as { amount?: number }).amount === 2) throw codedError('checkout.PANEL_REAUTH_REQUIRED')
        return order as never
      },
      get: async () => order as never,
      verify: async () => order as never,
      cancel: async () => ({ ...order, status: 'cancelled', qrContent: null }) as never,
      pending: async () => [order] as never,
      panelVerify: async () => void log.push('verify'),
    }
    const t = setup({ local: { defaultEngine: () => 'codex', search: async () => ({}) as never, checkout } })
    gateways.push(t.gateway)
    const p = await paired(t)
    t.devices[0].access = 'view'
    const store = (await p.call('store')) as Record<string, unknown>
    expect(store.purchaseUrl).toBeUndefined()
    expect(store.redeemUrl).toBeUndefined()
    const got = (await p.call('checkoutGet', 9)) as Record<string, unknown>
    expect(got).toMatchObject({ orderId: 9, qrContent: order.qrContent, payAmount: 72 })
    expect(got.qrSource).toBeUndefined()
    expect(((await p.call('checkoutPending')) as unknown[]).length).toBe(1)
    await expect(p.call('checkoutCreate', { amount: 10 })).rejects.toThrow('MOBILE_FORBIDDEN')
    await expect(p.call('checkoutCancel', 9)).rejects.toThrow('MOBILE_FORBIDDEN')
    await expect(p.call('panelVerify')).rejects.toThrow('MOBILE_FORBIDDEN')
    t.devices[0].access = 'act'
    expect(await p.call('checkoutCreate', { amount: 10 })).toMatchObject({ orderId: 9 })
    await expect(p.call('checkoutCreate', { amount: 1 })).rejects.toThrow('MOBILE_CHECKOUT_AMOUNT_OUT_OF_RANGE:5:500')
    await expect(p.call('checkoutCreate', { amount: 2 })).rejects.toThrow('MOBILE_CHECKOUT_PANEL_REAUTH_REQUIRED')
    expect(await p.call('checkoutCancel', 9)).toMatchObject({ status: 'cancelled' })
    await p.call('panelVerify')
    expect(log.at(-1)).toBe('verify')

    const none = setup({ local: { defaultEngine: () => 'codex', search: async () => ({}) as never } })
    gateways.push(none.gateway)
    await expect((await paired(none)).call('store')).rejects.toThrow('MOBILE_UNSUPPORTED')
  })

  it('reviews: view phones read; act phones ignore and send to fix with desktop-built text; changes pushed to watchers', async () => {
    const file = join(tmpdir(), 'gw-reviews-' + process.pid + '.json')
    const store = new ReviewStore(file)
    const item = (id: string, status = 'open') =>
      ({ id, status, severity: 'high', file: 'a.ts', line: 3, title: 'bug ' + id, detail: '' }) as never
    store.set('s1', 't1', {
      at: 1,
      model: 'm',
      files: 1,
      items: [item('a'), item('b'), item('c', 'ignored')],
      fix: null,
      rechecked: false,
    })
    const t = setup({
      local: { defaultEngine: () => 'codex', search: async () => ({}) as never, reviews: () => store },
    })
    gateways.push(t.gateway)
    const p = await paired(t)
    t.devices[0].access = 'view'
    expect(Object.keys((await p.call('reviews', 's1')) as object)).toEqual(['t1'])
    expect(await p.call('reviews', 'other')).toEqual({})
    await expect(p.call('reviewItem', 's1', 't1', 'a', 'ignored')).rejects.toThrow('MOBILE_FORBIDDEN')
    await expect(p.call('reviewFix', 's1', 't1', null)).rejects.toThrow('MOBILE_FORBIDDEN')
    t.devices[0].access = 'act'
    await p.call('reviewItem', 's1', 't1', 'a', 'ignored')
    await expect(p.call('reviewItem', 's1', 't1', 'a', 'fixed')).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    await expect(p.call('reviewItem', 's1', 't1', 'zz', 'open')).rejects.toThrow('MOBILE_NOT_FOUND')
    // 全部修复：没处理的那些（a 刚忽略、c 早忽略了，只剩 b）
    await p.call('reviewFix', 's1', 't1', null)
    const sent = t.calls.find(c => c[0] === 'engine:send')!
    expect((sent[1][1] as { text: string }).text).toBe(reviewFixRequest([item('b')]))
    const r = store.session('s1').t1
    expect(r.items.map(i => i.status)).toEqual(['ignored', 'sent', 'ignored'])
    expect(r.fix?.ids).toEqual(['b'])
    await expect(p.call('reviewFix', 's1', 't1', ['c'])).rejects.toThrow('MOBILE_NOT_FOUND')

    // 推给开着这个会话的手机
    await p.call('engine:openSessionTail', 's1')
    t.gateway.hostEvent('reviews:changed', [{ sessionId: 's1', turns: store.session('s1') }])
    t.gateway.hostEvent('reviews:changed', [{ sessionId: 's2', turns: {} }])
    await wait(20)
    expect(p.events.at(-1)).toMatchObject({ kind: 'reviews', sessionId: 's1' })
    await store.flush()
    await rm(file, { force: true })
  })

  it('channels: local and team, read-only for view phones; text cut, thread / flow hidden; new messages pushed to the open channel', async () => {
    const msg = (id: string, extra: object = {}) =>
      ({ id, channelId: 'c1', at: 1, kind: 'message', authorId: 'me', text: 'hi', format: 'plain', ...extra }) as never
    const messages = [
      msg('m1', {
        text: 'x'.repeat(CHANNEL_TEXT_LIMIT + 50),
        attached: { images: [{ name: 'a' }], files: [{ name: 'f.txt' }] },
      }),
      msg('m2', { threadId: 'm1' }),
      {
        id: 't1',
        channelId: 'c1',
        at: 2,
        kind: 'task',
        authorId: 'me',
        assigneeId: 'a1',
        title: '拆分登录页',
        status: 'done',
        sessionId: 's9',
      },
    ] as never[]
    const channels = {
      state: () =>
        ({
          self: { id: 'me' },
          channels: [
            { id: 'c1', name: '前端', topic: null, scope: 'local', memberIds: ['me', 'a1'], unread: 2, createdAt: 1 },
            { id: 'team1', name: '团队', topic: null, scope: 'team', memberIds: [], unread: 0, createdAt: 1 },
            // 团队频道的「我的协作」（docs/ui/channels-unify.md §7.2）：挂着的团队频道还在的不单独列，不在了的照常列
            {
              id: 'side1',
              name: '团队',
              topic: null,
              scope: 'local',
              sideOf: 'team1',
              memberIds: [],
              unread: 0,
              createdAt: 1,
            },
            {
              id: 'side2',
              name: '旧的',
              topic: null,
              scope: 'local',
              sideOf: 'gone',
              memberIds: [],
              unread: 0,
              createdAt: 1,
            },
          ],
          members: [
            { id: 'me', kind: 'human', name: '我', you: true },
            {
              id: 'a1',
              kind: 'agent',
              name: 'Codex',
              engine: 'codex',
              status: 'idle',
              avatar: { style: 'letter', color: '#2d6151', text: 'C' },
              config: { secret: 1 },
            },
          ],
        }) as never,
      page: (id: string) => {
        if (id !== 'c1') throw new Error('频道不存在')
        return { messages, more: false }
      },
      attachments: () => ({ images: [picture('big'.repeat(IMAGE_INLINE))], files: [] }) as never,
    }
    const t = setup({
      local: { defaultEngine: () => 'codex', search: async () => ({}) as never, channels: () => channels },
      shrinkImage: image => ({ ...image, dataBase64: 'small' }),
    })
    gateways.push(t.gateway)
    const p = await paired(t)
    t.devices[0].access = 'view'
    const list = (await p.call('channels')) as { channels: { id: string; last: unknown }[]; members: object[] }
    // 团队频道也列出来（§16.2）；这里它的一页取不到（离线），最后一条就不写
    expect(list.channels.map(c => c.id)).toEqual(['c1', 'team1', 'side2'])
    await expect(p.call('channelMessages', 'side1')).rejects.toThrow('MOBILE_NOT_FOUND')
    expect(list.channels[0].last).toEqual({ authorId: 'me', text: '拆分登录页' })
    expect(list.channels[1]).toMatchObject({ scope: 'team', last: null })
    expect(list.members[1]).toEqual({
      id: 'a1',
      kind: 'agent',
      name: 'Codex',
      engine: 'codex',
      status: 'idle',
      color: '#2d6151',
      text: 'C',
    })
    const page = (await p.call('channelMessages', 'c1')) as { messages: Record<string, unknown>[] }
    expect(page.messages.map(m => m.id)).toEqual(['m1', 't1'])
    expect((page.messages[0].text as string).length).toBe(CHANNEL_TEXT_LIMIT + 1)
    expect(page.messages[0]).toMatchObject({ images: 1, files: ['f.txt'] })
    expect(page.messages[1]).toMatchObject({ kind: 'task', status: 'done', sessionId: 's9' })
    await expect(p.call('channelMessages', 'nope')).rejects.toThrow('MOBILE_NOT_FOUND')
    expect(await p.call('channelImage', 'c1', 'm1', 0)).toMatchObject({ dataBase64: 'small' })

    // 新消息只推给开着这个频道的手机；关了就不推
    t.gateway.hostEvent('channels:message', [{ channelId: 'c1', message: msg('m3') }])
    await wait(20)
    expect(p.events.at(-1)).toMatchObject({ kind: 'channelMessage', channelId: 'c1', message: { id: 'm3' } })
    await p.call('channelUnwatch', 'c1')
    const before = p.events.length
    t.gateway.hostEvent('channels:message', [{ channelId: 'c1', message: msg('m4') }])
    t.gateway.hostEvent('channels:changed', [{}])
    t.gateway.hostEvent('channels:changed', [{}])
    await wait(600)
    expect(p.events.slice(before)).toEqual([{ kind: 'channels' }])

    const none = setup({
      local: { defaultEngine: () => 'codex', search: async () => ({}) as never, channels: () => null },
    })
    gateways.push(none.gateway)
    await expect((await paired(none)).call('channels')).rejects.toThrow('MOBILE_UNSUPPORTED')
  })

  it('local channels: post, flow and task actions from the phone (im-channel-ease §2 C)', async () => {
    const calls: unknown[][] = []
    const flow = {
      id: 'f1',
      channelId: 'c1',
      at: 2,
      kind: 'message',
      authorId: 'a1',
      text: '',
      flow: {
        title: '拆分登录页',
        status: 'running',
        maxRejects: 2,
        paused: null,
        steps: [
          {
            id: 's1',
            title: '拆组件',
            memberId: 'a1',
            deps: [],
            kind: 'work',
            taskId: 't1',
            status: 'running',
            rejects: 0,
          },
          {
            id: 's2',
            title: '审查',
            memberId: 'a1',
            deps: ['s1'],
            kind: 'review',
            taskId: 't2',
            status: 'gated',
            rejects: 0,
            gate: true,
            result: { summary: '没问题', files: [] },
          },
        ],
        questions: [{ q: '校验放哪？', options: ['表单', '页面'] }],
      },
    }
    const task = {
      id: 't1',
      channelId: 'c1',
      at: 3,
      kind: 'task',
      authorId: 'me',
      assigneeId: 'a1',
      title: '拆组件',
      status: 'waiting',
      sessionId: 's9',
      flow: { messageId: 'f1', stepId: 's1' },
      request: {
        requestId: 'r1',
        itemId: null,
        kind: 'command',
        title: '运行命令',
        command: 'pnpm test',
        alwaysScopes: [],
      },
      waitingCount: 2,
    }
    const channels = {
      state: () =>
        ({
          self: { id: 'me' },
          channels: [
            { id: 'c1', name: '前端', topic: null, scope: 'local', memberIds: ['me', 'a1'], unread: 0, createdAt: 1 },
            {
              id: 'old',
              name: '旧',
              topic: null,
              scope: 'local',
              memberIds: [],
              unread: 0,
              createdAt: 1,
              archivedAt: 5,
            },
            { id: 'tc', name: '团队', topic: null, scope: 'team', memberIds: [], unread: 0, createdAt: 1 },
          ],
          members: [{ id: 'me', kind: 'human', name: '我', you: true }],
          needs: [
            { key: 'n1', kind: 'flow', pause: 'gate', sig: 'x', channelId: 'c1', at: 4, memberId: 'a1', text: '审查' },
            { key: 'n2', kind: 'flow', pause: null, sig: 'y', channelId: 'tc', at: 4, memberId: null, text: '团队的' },
          ],
        }) as never,
      page: async () => ({ messages: [flow, task] as never[], more: false }),
      attachments: () => ({ images: [], files: [] }) as never,
      post: async (...a: unknown[]) => void calls.push(['post', ...a]),
      flowAction: async (...a: unknown[]) => void calls.push(['flow', ...a]),
      taskAction: async (...a: unknown[]) => void calls.push(['task', ...a]),
      taskChannel: (id: string) => (id === 't1' ? 'c1' : null),
    }
    const t = setup({
      local: { defaultEngine: () => 'codex', search: async () => ({}) as never, channels: () => channels },
    })
    gateways.push(t.gateway)
    const p = await paired(t)
    const page = (await p.call('channelMessages', 'c1')) as { messages: Record<string, unknown>[] }
    // 流程卡也给手机：步骤、等你确认的交付、拟计划的问题
    expect(page.messages[0]).toMatchObject({
      kind: 'flow',
      title: '拆分登录页',
      status: 'running',
      steps: [
        { id: 's1', status: 'running', gate: false, summary: null },
        { id: 's2', status: 'gated', gate: true, summary: '没问题' },
      ],
      questions: [{ q: '校验放哪？', options: ['表单', '页面'], answer: null }],
    })
    expect(page.messages[1]).toMatchObject({
      kind: 'task',
      request: { requestId: 'r1', kind: 'command', title: '运行命令', command: 'pnpm test', files: [] },
      waitingCount: 2,
      held: false,
      flowStep: true,
    })
    expect(await p.call('channelNeeds')).toEqual({
      needs: [
        {
          key: 'n1',
          sig: 'x',
          kind: 'flow',
          pause: 'gate',
          channelId: 'c1',
          messageId: null,
          taskId: null,
          memberId: 'a1',
          text: '审查',
          at: 4,
        },
      ],
    })

    await p.call('channelPost', 'c1', { text: '@Codex 开始', clientId: 'k1', secret: 1 })
    await p.call('channelFlow', 'c1', { type: 'start', messageId: 'f1', steps: [] })
    await p.call('channelFlow', 'c1', {
      type: 'gate',
      messageId: 'f1',
      stepId: 's2',
      decision: 'reject',
      note: ' 再改 ',
    })
    await p.call('channelFlow', 'c1', { type: 'answers', messageId: 'f1', answers: ['表单'] })
    await p.call('channelFlow', 'c1', { type: 'land', messageId: 'f1' })
    await p.call('channelFlow', 'c1', { type: 'setMember', messageId: 'f1', stepId: 's1', memberId: 'a1' })
    await p.call('channelFlow', 'c1', { type: 'setReviewers', messageId: 'f1', stepId: 's1', memberIds: ['a1', 'a2'] })
    await p.call('channelTask', 'c1', 't1', 'stop')
    expect(calls).toEqual([
      ['post', 'c1', { text: '@Codex 开始', replyToId: null, clientId: 'mobile:k1' }],
      ['flow', 'c1', { type: 'start', messageId: 'f1' }],
      ['flow', 'c1', { type: 'gate', messageId: 'f1', stepId: 's2', decision: 'reject', note: '再改' }],
      ['flow', 'c1', { type: 'answers', messageId: 'f1', answers: ['表单'] }],
      ['flow', 'c1', { type: 'land', messageId: 'f1' }],
      ['flow', 'c1', { type: 'setMember', messageId: 'f1', stepId: 's1', memberId: 'a1' }],
      ['flow', 'c1', { type: 'setReviewers', messageId: 'f1', stepId: 's1', memberIds: ['a1', 'a2'] }],
      ['task', 't1', 'stop'],
    ])
    // 改计划、打回不写原因、空消息、别的频道的卡、不认的操作都不行
    await expect(p.call('channelFlow', 'c1', { type: 'update', messageId: 'f1' })).rejects.toThrow(
      'MOBILE_BAD_ARGUMENT',
    )
    await expect(
      p.call('channelFlow', 'c1', { type: 'gate', messageId: 'f1', stepId: 's2', decision: 'reject' }),
    ).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    await expect(
      p.call('channelFlow', 'c1', { type: 'setReviewers', messageId: 'f1', stepId: 's1', memberIds: 'a1' }),
    ).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    await expect(p.call('channelPost', 'c1', { text: '  ', clientId: 'k2' })).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    await expect(p.call('channelTask', 'c1', 't9', 'stop')).rejects.toThrow('MOBILE_NOT_FOUND')
    await expect(p.call('channelTask', 'c1', 't1', 'merge')).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    // 团队频道、归档的频道不能发；只看的手机不能操作
    await expect(p.call('channelPost', 'tc', { text: 'hi', clientId: 'k3' })).rejects.toThrow('MOBILE_FORBIDDEN')
    await expect(p.call('channelPost', 'old', { text: 'hi', clientId: 'k4' })).rejects.toThrow('MOBILE_FORBIDDEN')
    t.devices[0].access = 'view'
    await expect(p.call('channelPost', 'c1', { text: 'hi', clientId: 'k5' })).rejects.toThrow('MOBILE_FORBIDDEN')
    expect(calls).toHaveLength(8)
  })

  it('team: inbox, inbox patch and approve go through the desktop; act needed to change (§16.2)', async () => {
    const calls: unknown[][] = []
    const card = (extra: object) =>
      ({
        id: 'k1',
        channelId: 'tc',
        at: 3,
        kind: 'task',
        authorId: 'u2',
        assigneeId: 'ta_1',
        title: '修登录',
        ...extra,
      }) as never
    let cards = [
      card({ status: 'approval', ownerId: 'u1' }),
      card({ id: 'k2', status: 'failed', ownerId: 'u9', reason: 'machine_offline', runs: [{}, {}] }),
    ]
    const channels = {
      state: () =>
        ({
          self: { id: 'me' },
          channels: [
            {
              id: 'tc',
              name: '后端',
              topic: null,
              scope: 'team',
              teamId: 'T1',
              memberIds: ['u1', 'u2'],
              unread: 0,
              createdAt: 1,
            },
          ],
          members: [
            { id: 'me', kind: 'human', name: '我', you: true },
            { id: 'u1', kind: 'human', name: '我（团队）', you: true },
          ],
          teams: [{ id: 'T1', name: '星空组' }],
          inboxSupported: true,
          inbox: [
            {
              teamId: 'T1',
              key: 'k1',
              channelId: 'tc',
              kind: 'approval',
              actor: 'u2',
              text: '修登录',
              count: 1,
              at: 5,
              read: false,
              archived: false,
              snoozeUntil: null,
              muted: false,
            },
          ],
        }) as never,
      page: async () => ({ messages: cards, more: false }),
      attachments: () => ({ images: [], files: [] }) as never,
      patchInbox: async (...a: unknown[]) => void calls.push(['patch', ...a]),
      approveTask: async (...a: unknown[]) => void calls.push(['approve', ...a]),
    }
    const t = setup({
      local: { defaultEngine: () => 'codex', search: async () => ({}) as never, channels: () => channels },
    })
    gateways.push(t.gateway)
    const p = await paired(t)
    const list = (await p.call('channels')) as { channels: Record<string, unknown>[]; teams: unknown[] }
    expect(list.channels[0]).toMatchObject({ id: 'tc', scope: 'team', teamId: 'T1', last: { text: '修登录' } })
    expect(list.teams).toEqual([{ id: 'T1', name: '星空组' }])
    const page = (await p.call('channelMessages', 'tc')) as { messages: Record<string, unknown>[]; selfId: string }
    // 这个频道里的「我」是团队成员 id；只有我是主人的那张能点同意
    expect(page.selfId).toBe('u1')
    expect(page.messages[0]).toMatchObject({ status: 'approval', canApprove: true })
    expect(page.messages[1]).toMatchObject({ canApprove: false, reason: 'machine_offline', runs: 2 })
    expect(await p.call('teamInbox')).toEqual({
      supported: true,
      items: [
        {
          teamId: 'T1',
          key: 'k1',
          channelId: 'tc',
          kind: 'approval',
          actor: 'u2',
          text: '修登录',
          count: 1,
          at: 5,
          read: false,
          snoozeUntil: null,
          muted: false,
        },
      ],
    })
    await p.call('teamInboxPatch', 'T1', 'k1', { read: true, secret: 1 })
    await p.call('teamApprove', 'k1', true)
    expect(calls).toEqual([
      ['patch', 'T1', 'k1', { read: true }],
      ['approve', 'k1', true],
    ])
    await expect(p.call('teamInboxPatch', 'T1', 'k1', {})).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    await expect(p.call('teamInboxPatch', 'T1', 'k1', { read: 'yes' })).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    await expect(p.call('teamApprove', 'k1', 'yes')).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    // 只看的手机：能看收件箱，不能改、不能同意
    t.devices[0].access = 'view'
    expect(((await p.call('teamInbox')) as { items: unknown[] }).items).toHaveLength(1)
    await expect(p.call('teamApprove', 'k1', true)).rejects.toThrow('MOBILE_FORBIDDEN')
    await expect(p.call('teamInboxPatch', 'T1', 'k1', { read: true })).rejects.toThrow('MOBILE_FORBIDDEN')
    cards = []
  })

  it('PRs: only the session own PRs; fix text built on the desktop; act needed to fix / merge; changes pushed to watchers', async () => {
    const pr = {
      repo: 'o/r',
      number: 7,
      url: 'https://github.com/o/r/pull/7',
      title: 'Fix login',
      state: 'open',
      ci: 'fail',
      ciFailed: 1,
      conflict: true,
      additions: 3,
      deletions: 1,
      head: 'fix',
      base: 'main',
      closedAt: null,
      checks: Array.from({ length: 25 }, (_, i) => ({ name: 'c' + i, state: i ? 'pass' : 'fail', url: 'u' + i })),
    } as const
    const log: unknown[][] = []
    let state = { missingFolders: {}, prs: { s1: [pr] }, mentioned: {}, gh: 'ready' } as never as SessionStatusState
    const prs = {
      state: () => state,
      refresh: async (id: string) => void log.push(['refresh', id]),
      mergeOptions: async (url: string) =>
        (log.push(['options', url]), { methods: ['squash'], deleteBranch: true }) as never,
      merge: async (...a: unknown[]) => void log.push(['merge', ...a]),
    }
    const t = setup({ local: { defaultEngine: () => 'codex', search: async () => ({}) as never, prs: () => prs } })
    gateways.push(t.gateway)
    const p = await paired(t)
    t.devices[0].access = 'view'
    const list = (await p.call('prs', 's1')) as SessionPr[]
    expect(list[0].checks).toHaveLength(20)
    expect(await p.call('prs', 'other')).toEqual([])
    await p.call('prRefresh', 's1')
    await p.call('prRefresh', 's1')
    expect(log).toEqual([['refresh', 's1']])
    t.tick(PR_REFRESH_GAP)
    await p.call('prRefresh', 's1')
    expect(log).toHaveLength(2)
    expect(await p.call('prMergeOptions', 's1', pr.url)).toEqual({ methods: ['squash'], deleteBranch: true })
    await expect(p.call('prMergeOptions', 's1', 'https://github.com/o/r/pull/8')).rejects.toThrow('MOBILE_NOT_FOUND')
    await expect(p.call('prFix', 's1', pr.url, 'checks')).rejects.toThrow('MOBILE_FORBIDDEN')
    await expect(p.call('prMerge', 's1', pr.url, 'squash', true)).rejects.toThrow('MOBILE_FORBIDDEN')
    t.devices[0].access = 'act'
    await p.call('prFix', 's1', pr.url, 'conflict')
    const sent = t.calls.find(c => c[0] === 'engine:send')!
    expect(sent[1][0]).toBe('s1')
    expect((sent[1][1] as { text: string }).text).toBe(prConflictRequest(pr))
    expect(sent[2]).toBe('mobile:p1')
    await expect(p.call('prFix', 's1', pr.url, 'other')).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    await expect(p.call('prMerge', 's1', pr.url, 'fast', true)).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    await p.call('prMerge', 's1', pr.url, 'squash', true)
    expect(log.at(-1)).toEqual(['merge', 's1', pr.url, 'squash', true])

    // 变了的才推，只推开着的会话
    await p.call('engine:openSessionTail', 's1')
    const before = p.events.length
    t.gateway.hostEvent('sessionStatus:changed', [state])
    await wait(600)
    expect(p.events.length).toBe(before)
    state = { ...state, prs: { s1: [{ ...pr, state: 'merged' }], s2: [pr] } } as never
    t.gateway.hostEvent('sessionStatus:changed', [state])
    await wait(600)
    expect(p.events.slice(before)).toMatchObject([{ kind: 'prs', sessionId: 's1', prs: [{ state: 'merged' }] }])

    const none = setup({ local: { defaultEngine: () => 'codex', search: async () => ({}) as never, prs: () => null } })
    gateways.push(none.gateway)
    await expect((await paired(none)).call('prs', 's1')).rejects.toThrow('MOBILE_UNSUPPORTED')
  })

  // 订阅额度（docs/mobile-app.md §17）：只认三种账号，view 能读；不带邮箱、点数、重置卡
  it('quota: view-only phones read a slim snapshot; unknown provider refused', async () => {
    const asked: string[] = []
    const quota = {
      provider: 'claude',
      status: 'ok',
      plan: 'max',
      account: 'a@b.c',
      windows: [{ id: 'five_hour', durationMins: 300, usedPercent: 62, resetsAt: 9 }],
      extras: {
        models: [{ name: 'Opus', durationMins: 10080, usedPercent: 40, resetsAt: null, rejected: true }],
        credits: { hasCredits: true, unlimited: false, balance: 5 },
      },
      blocked: null,
      observedAt: 3,
      fetchedAt: 3,
      source: 'usage',
    } as unknown as AccountQuota
    const t = setup({
      local: {
        defaultEngine: () => 'codex',
        search: async () => ({}) as never,
        quota: async provider => (asked.push(provider), quota),
      },
    })
    gateways.push(t.gateway)
    const p = await paired(t)
    t.devices[0].access = 'view'
    const got = (await p.call('quota', 'claude')) as Record<string, unknown>
    expect(asked).toEqual(['claude'])
    expect(got).toEqual({
      provider: 'claude',
      status: 'ok',
      plan: 'max',
      windows: [{ id: 'five_hour', durationMins: 300, usedPercent: 62, resetsAt: 9, rejected: false }],
      models: [{ name: 'Opus', durationMins: 10080, usedPercent: 40, resetsAt: null, rejected: true }],
      blocked: null,
      observedAt: 3,
    })
    expect(JSON.stringify(got)).not.toContain('a@b.c')
    await expect(p.call('quota', 'platform')).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    const none = setup({ local: { defaultEngine: () => 'codex', search: async () => ({}) as never } })
    gateways.push(none.gateway)
    await expect((await paired(none)).call('quota', 'claude')).rejects.toThrow('MOBILE_UNSUPPORTED')
  })

  it('phoneAccount keeps name, balance, currency, plan name, updatedAt and the platform quota windows', () => {
    const info = {
      email: 'a@b.c',
      name: 'Ann',
      balance: 3.5,
      currency: 'USD',
      group: { name: 'g', billingSource: 'balance_only' },
      plan: { name: 'Pro', expiresAt: null, daily: null, weekly: null, monthly: null },
      rateLimits: [{ window: '5h', used: 1, limit: 2 }],
      updatedAt: 7,
    }
    expect(phoneAccount(info)).toEqual({
      name: 'Ann',
      balance: 3.5,
      currency: 'USD',
      plan: 'Pro',
      updatedAt: 7,
      rateLimits: [{ window: '5h', used: 1, limit: 2 }],
    })
    expect(phoneAccount({ ...info, plan: null })?.plan).toBeNull()
    expect(phoneAccount(null)).toBeNull()
  })

  it('without local queries or a shrinker: no default engine, no content search, big images refused', async () => {
    const t = setup()
    gateways.push(t.gateway)
    const p = await paired(t)
    expect(await p.call('defaults')).toEqual({ engine: null, allowFull: false })
    await expect(p.call('search', '登录页')).rejects.toThrow('MOBILE_UNSUPPORTED')
    await expect(p.call('image', 's1', 'u1', 1)).rejects.toThrow('MOBILE_TOO_LARGE')
  })

  it('lets a view-only phone read but not act, and cuts off a revoked phone', async () => {
    const t = setup()
    gateways.push(t.gateway)
    const p = await paired(t)
    t.devices[0].access = 'view'
    await expect(p.call('engine:send', 's1', 'hi')).rejects.toThrow('MOBILE_FORBIDDEN')
    await expect(p.call('engine:answer', 's1', 'r1', { kind: 'allow' })).rejects.toThrow('MOBILE_FORBIDDEN')
    expect(await p.call('engine:openSessionTail', 's1')).toEqual({ snapshot: { items: [] }, seq: 1 })
    expect(t.gateway.historyReferences('s1')).toBe(1)
    t.devices.splice(0)
    await expect(p.call('engine:sessions')).rejects.toThrow('MOBILE_REVOKED')
    await wait()
    expect(t.gateway.historyReferences('s1')).toBe(0)
    expect(t.gateway.online('p1')).toBe(false)
  })

  it('pushes events only for watched sessions, throttles the session list and passes on tool changes', async () => {
    const t = setup()
    gateways.push(t.gateway)
    const p = await paired(t)
    await p.call('engine:openSessionTail', 's1')
    const event = (sessionId: string, text: string) => ({
      kind: 'session',
      sessionId,
      seq: 2,
      event: { kind: 'item_delta', itemId: 'a', delta: text },
    })
    t.gateway.hostEvent('engine:event', [event('s1', 'x'.repeat(10_000))])
    t.gateway.hostEvent('engine:event', [event('s2', 'not watched')])
    t.gateway.hostEvent('machines:changed', [{}])
    for (let i = 0; i < 5; i++)
      t.gateway.hostEvent('engine:event', [{ kind: 'sessions', sessions: [summary('a', i), summary('b', 9, 1)] }])
    await wait(20)
    expect(p.events).toHaveLength(1)
    expect(JSON.stringify(p.events[0]).length).toBeLessThan(5000)
    await wait(550)
    expect(p.events).toHaveLength(2)
    expect(p.events[1]).toMatchObject({ kind: 'sessions', sessions: [{ record: { id: 'a', updatedAt: 4 } }] })
    await p.call('unwatch', 's1')
    expect(t.gateway.historyReferences('s1')).toBe(0)
    t.gateway.hostEvent('engine:event', [event('s1', 'y')])
    await wait(20)
    expect(p.events).toHaveLength(2)
    // 任务、Git 变了：只说一声，手机上开着的工具页重新取
    t.gateway.hostEvent('projectTools:changed', [])
    await wait(20)
    expect(p.events).toHaveLength(3)
    expect(p.events[2]).toEqual({ kind: 'tools' })
  })

  it('把被截断的命令输出标给手机，图片占位单独处理', async () => {
    const t = setup()
    gateways.push(t.gateway)
    const p = await paired(t)
    await p.call('engine:openSessionTail', 's1')
    const send = (seq: number, item: unknown) =>
      t.gateway.hostEvent('engine:event', [
        { kind: 'session', sessionId: 's1', seq, event: { type: 'item_completed', item } },
      ])
    send(2, { kind: 'command', id: 'cmd', output: 'x'.repeat(6000) })
    send(3, { kind: 'tool', id: 'shot', images: [{ dataBase64: 'y'.repeat(6000), width: 10 }] })
    await wait(20)
    expect(p.events).toMatchObject([
      { event: { truncated: ['cmd'], item: { output: 'x'.repeat(4096) } } },
      { event: { item: { images: [{ dataBase64: '', width: 10 }] } } },
    ])
    expect(p.events[1]).not.toHaveProperty('event.truncated')
  })

  it('packs streaming deltas into one frame for phones that can unpack them, keeping order', async () => {
    const t = setup()
    gateways.push(t.gateway)
    const p = await paired(t)
    await p.call('hello', { batch: true })
    await p.call('engine:openSessionTail', 's1')
    let seq = 1
    const session = (event: unknown) => ({ kind: 'session', sessionId: 's1', seq: ++seq, event })
    const delta = (text: string) => session({ type: 'item_delta', itemId: 'a', field: 'text', delta: text })
    for (let i = 0; i < 30; i++) t.gateway.hostEvent('engine:event', [delta('x')])
    await wait(20)
    expect(p.events).toHaveLength(0)
    await wait(DELTA_BATCH + 20)
    expect(p.events).toHaveLength(1)
    expect(p.events[0]).toMatchObject({ kind: 'batch' })
    const first = (p.events[0] as { events: { seq: number }[] }).events
    expect(first.map(e => e.seq)).toEqual(Array.from({ length: 30 }, (_, i) => i + 2))
    // 审批到了：先发攒着的增量（只有一条时照旧一条一帧），再单独发它
    t.gateway.hostEvent('engine:event', [delta('y')])
    t.gateway.hostEvent('engine:event', [session({ type: 'approval_resolved', requestId: 'r1' })])
    await wait(0)
    expect(p.events.slice(1)).toMatchObject([
      { kind: 'session', seq: 32 },
      { kind: 'session', seq: 33 },
    ])
  })

  it('pushes reminders to phones that are offline or in the background, not to one looking at the page', async () => {
    const t = setup()
    gateways.push(t.gateway)
    const p = await paired(t)
    const sessions = (state: string, lastOutcome: string | null = null) =>
      t.gateway.hostEvent('engine:event', [
        {
          kind: 'sessions',
          sessions: [{ record: { id: 's1', title: 's1', updatedAt: 1, archivedAt: null, lastOutcome }, state }],
        },
      ])
    const pushes = () => t.cloudCalls.filter(c => c.startsWith('push'))
    sessions('running')
    sessions('waiting')
    await wait(30)
    expect(pushes()).toEqual([])
    // 页面切到后台：照样推
    await p.call('away', true)
    sessions('running')
    sessions('idle', 'completed')
    await wait(30)
    expect(pushes()).toEqual(['push p1 completed 1 s1 0'])
    // 回到前台：攒着的不推
    sessions('running')
    sessions('idle', 'failed')
    await p.call('away', false)
    await wait(30)
    expect(pushes()).toEqual(['push p1 completed 1 s1 0'])
    // 断开了：推，几种同时有时取最要紧的
    t.gateway.phoneLeft('p1')
    sessions('running')
    sessions('idle', 'completed')
    sessions('waiting')
    await wait(30)
    expect(pushes()).toEqual(['push p1 completed 1 s1 0', 'push p1 waiting 1 s1 1'])
  })

  it('names the session in a push that concerns only one, and carries the number of sessions waiting on this computer as the badge', async () => {
    const t = setup()
    gateways.push(t.gateway)
    await paired(t)
    const row = (id: string, state: string, lastOutcome: string | null = null, archivedAt: number | null = null) => ({
      record: { id, title: id, updatedAt: 1, archivedAt, lastOutcome },
      state,
    })
    const list = (...rows: ReturnType<typeof row>[]) =>
      t.gateway.hostEvent('engine:event', [{ kind: 'sessions', sessions: rows }])
    const pushes = () => t.cloudCalls.filter(c => c.startsWith('push'))
    // 别的会话本来就在等（含一个归档的）：不算新提醒，但算角标
    list(row('a', 'running'), row('b', 'waiting'), row('c', 'running'), row('z', 'waiting', null, 5))
    t.tick(46_000)
    list(
      row('a', 'idle', 'completed'),
      row('b', 'waiting'),
      row('c', 'idle', 'completed'),
      row('z', 'waiting', null, 5),
    )
    await wait(30)
    // 两个完成：不带会话；角标是 b 一个
    expect(pushes()).toEqual(['push p1 completed 2 - 1'])
    list(row('a', 'running'), row('b', 'waiting'), row('c', 'idle'), row('z', 'waiting', null, 5))
    list(row('a', 'waiting'), row('b', 'waiting'), row('c', 'idle'), row('z', 'waiting', null, 5))
    await wait(30)
    expect(pushes().at(-1)).toBe('push p1 waiting 1 a 2')
  })

  it('treats a phone it has not heard from for a while as not looking, and drops queued pushes when it reconnects', async () => {
    const t = setup()
    gateways.push(t.gateway)
    const p = await paired(t)
    const sessions = (state: string) =>
      t.gateway.hostEvent('engine:event', [
        { kind: 'sessions', sessions: [{ record: { id: 's1', title: 's1', updatedAt: 1, archivedAt: null }, state }] },
      ])
    const pushes = () => t.cloudCalls.filter(c => c.startsWith('push'))
    sessions('running')
    t.tick(46_000)
    sessions('waiting')
    await wait(30)
    expect(pushes()).toEqual(['push p1 waiting 1 s1 1'])
    // 断开时排上的，还没到点手机就从前台连回来了：不推
    t.gateway.phoneLeft('p1')
    sessions('running')
    sessions('waiting')
    expect(await p.connect(t.desktop.publicKey)).toBe(true)
    await p.call('hello', { batch: true })
    await wait(30)
    expect(pushes()).toEqual(['push p1 waiting 1 s1 1'])
  })

  it('tells a removed phone before disconnecting it', async () => {
    const t = setup()
    gateways.push(t.gateway)
    const p = await paired(t)
    t.devices.splice(0)
    t.gateway.revoke('p1')
    expect(p.results.at(-1)).toEqual({ status: 'rejected' })
    expect(t.gateway.online('p1')).toBe(false)
  })

  it('drops the phone when a frame does not decrypt', async () => {
    const t = setup()
    gateways.push(t.gateway)
    await paired(t)
    t.gateway.receive('p1', encodeFrame(FrameType.Data, new Uint8Array(64)))
    await wait()
    expect(t.gateway.online('p1')).toBe(false)
  })
})

// 手机改模式 / 模型 / 强度、重命名、置顶、归档（docs/mobile-remote.md §21.5、§21.7）
describe('MobileGateway session settings', () => {
  const record = (id: string, engine: string, permissionMode = 'ask', nextEngine: string | null = null) => ({
    record: { id, title: id, updatedAt: 1, archivedAt: null, engine, permissionMode, nextEngine },
    state: 'idle',
  })
  // 电脑上配好的来源（docs/mobile-app.md §14.4）
  const desktopSources = (account: string | null = 'me@x.com'): DesktopSources => ({
    account,
    platform: [
      { id: '34', name: '便宜线路', rate: 0.6, models: ['opus', 'gpt-6'] },
      { id: '35', name: '贵线路', rate: 1.5, models: ['opus'] },
    ],
    platformError: null,
    providers: [
      { id: 'p1', name: '中转', models: ['m1', 'm2'] },
      { id: 'p2', name: '没列模型', models: [] },
    ],
  })
  function settingsSetup(sources: DesktopSources | null = desktopSources(), allowFull = false) {
    const calls: [string, unknown[]][] = []
    const t = setup({
      call: async (channel, args) => {
        calls.push([channel, args])
        if (channel === 'engine:sessions')
          return [
            record('cc', 'claude'),
            record('cx', 'codex'),
            record('open', 'claude', 'full'),
            // 运行中选了 Codex、还没生效
            record('next', 'claude', 'ask', 'codex'),
            // 用自定义接口
            { ...record('api', 'claude'), record: { ...record('api', 'claude').record, provider: { id: 'p1' } } },
            // 用平台线路
            {
              ...record('plat', 'claude'),
              record: {
                ...record('plat', 'claude').record,
                platform: { groupId: '34', account: 'me@x.com' },
                model: 'gpt-6',
              },
            },
            // 平台线路上用的是 Claude 自己的型号
            {
              ...record('platc', 'claude'),
              record: {
                ...record('platc', 'claude').record,
                platform: { groupId: '34', account: 'me@x.com' },
                model: 'claude-opus-4-7',
              },
            },
          ]
        if (channel === 'engine:catalog' && args[0] === 'codex')
          return {
            models: [
              { id: 'openai/gpt-6.3-astra', efforts: ['low', 'max', 'ultra', 'persistent'], isDefault: true },
              { id: 'gpt-6', efforts: ['low', 'max'] },
            ],
            // Codex 的 config.toml 没设 model：引擎用目录里标默认的
            currentModel: null,
            outputStyles: [],
            currentOutputStyle: null,
          }
        if (channel === 'engine:catalog')
          return { models: [{ id: 'opus' }, { id: 'sonnet' }], outputStyles: [], currentOutputStyle: null }
        return { ok: channel }
      },
      local: {
        defaultEngine: () => 'codex',
        search: async () => ({}) as never,
        allowFull: () => allowFull,
        ...(sources ? { sources: async () => sources } : {}),
      },
    })
    gateways.push(t.gateway)
    return { t, calls, mutations: () => calls.filter(c => !['engine:sessions', 'engine:catalog'].includes(c[0])) }
  }

  it('passes only the permission mode, model, effort, thinking summaries and fast mode of an update, and marks it as from the phone', async () => {
    const { t, calls, mutations } = settingsSetup()
    const p = await paired(t)
    await p.call('engine:updateSession', 'cc', {
      permissionMode: 'edits',
      model: 'opus',
      effort: 'high',
      thinkingSummaries: true,
      engine: 'codex',
      platform: { groupId: 'g', account: 'a' },
      provider: { id: 'x' },
      fast: true,
      ultracode: true,
      title: '改名',
    })
    expect(mutations()).toEqual([
      [
        'engine:updateSession',
        [
          'cc',
          { permissionMode: 'edits', model: 'opus', effort: 'high', thinkingSummaries: true, fast: true },
          'mobile',
        ],
      ],
    ])
    // 模型对着这个会话的引擎查目录
    expect(calls.filter(c => c[0] === 'engine:catalog')).toEqual([['engine:catalog', ['claude']]])
    // null 是「用引擎默认的」，不用查目录
    await p.call('engine:updateSession', 'cc', { model: null, effort: null })
    expect(mutations().at(-1)).toEqual(['engine:updateSession', ['cc', { model: null, effort: null }, 'mobile']])
  })

  it('rejects full, unknown modes, bad values, unsupported options, models outside the catalog and empty updates', async () => {
    const { t, mutations } = settingsSetup()
    const p = await paired(t)
    const bad = (id: string, patch: unknown) =>
      expect(p.call('engine:updateSession', id, patch)).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    await bad('cc', { permissionMode: 'full' })
    await bad('cc', { permissionMode: 'full', model: 'opus' })
    await bad('cc', { permissionMode: 'bypass' })
    await bad('cc', { permissionMode: null })
    await bad('cc', { effort: 'ultra' }) // Claude 没有 ultra
    await bad('cc', { effort: 'turbo' })
    await bad('cc', { thinkingSummaries: 'yes' })
    await bad('cc', { model: 'gpt-x' })
    await bad('cc', { model: '' })
    await bad('cc', { model: 5 })
    await bad('cc', { fast: 'yes' })
    await bad('cc', { engine: 'codex', platform: null, ultracode: true })
    await bad('cc', undefined)
    await bad('', { model: 'opus' })
    await expect(p.call('engine:updateSession', 'nope', { model: 'opus' })).rejects.toThrow('MOBILE_NOT_FOUND')
    expect(mutations()).toEqual([])
    // Codex 能选 ultra
    await p.call('engine:updateSession', 'cx', { effort: 'ultra', permissionMode: 'plan' })
    expect(mutations()).toHaveLength(1)
    // 选了下一个引擎还没生效：按下一个引擎的能力核对（Codex 没有 Ultracode）
    await bad('next', { ultracode: true })
    // 自定义接口的会话：模型只能换成那个接口列着的（引擎目录对不上，docs/mobile-app.md §14.4），别的照常
    await bad('api', { model: 'opus' })
    await bad('api', { model: null })
    expect(mutations()).toHaveLength(1)
    await p.call('engine:updateSession', 'api', { permissionMode: 'plan' })
    expect(mutations()).toHaveLength(2)
    // Codex 支持速度设置，具体模型 / 通道由适配器核对。
    await p.call('engine:updateSession', 'next', { fast: true })
    expect(mutations().at(-1)).toEqual(['engine:updateSession', ['next', { fast: true }, 'mobile']])
  })

  it('persistent 只对本会话：要会话要用的模型在目录里报了（没选模型、配置也没设时按目录标默认的）', async () => {
    const { t, mutations } = settingsSetup()
    const p = await paired(t)
    const bad = (id: string, patch: unknown) =>
      expect(p.call('engine:updateSession', id, patch)).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    await p.call('engine:updateSession', 'cx', { effort: 'persistent' })
    await p.call('engine:updateSession', 'cx', { model: 'openai/gpt-6.3-astra', effort: 'persistent' })
    expect(mutations()).toHaveLength(2)
    await bad('cx', { model: 'gpt-6', effort: 'persistent' })
    await bad('cc', { effort: 'persistent' })
    // 新建：没指定引擎时用电脑上的默认（这里是 Codex）
    await p.call('engine:createSession', { projectId: 'proj', effort: 'persistent' })
    await expect(
      p.call('engine:createSession', { projectId: 'proj', model: 'gpt-6', effort: 'persistent' }),
    ).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    expect(mutations()).toHaveLength(3)
  })

  it('给手机电脑上配好的来源，不带平台账号；旧电脑没有这个方法', async () => {
    const p = await paired(settingsSetup().t)
    const list = (await p.call('sources', 'claude')) as Record<string, unknown>
    expect(list).not.toHaveProperty('account')
    expect(list.platform).toEqual(desktopSources().platform)
    expect(list.providers).toEqual(desktopSources().providers)
    await expect(p.call('sources', 'nope')).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    const old = await paired(settingsSetup(null).t)
    await expect(old.call('sources', 'claude')).rejects.toThrow('MOBILE_UNSUPPORTED')
    await expect(old.call('engine:updateSession', 'cc', { source: { kind: 'self' } })).rejects.toThrow(
      'MOBILE_UNSUPPORTED',
    )
  })

  it('换来源：核对后换成记录里的平台 / 接口和模型，带上给电脑记录的说法', async () => {
    const { t, mutations } = settingsSetup()
    const p = await paired(t)
    // 自己的账号 → 平台：会话没有模型，用那条线路的第一个；平台账号是电脑上登录的
    await p.call('engine:updateSession', 'cc', { source: { kind: 'platform', groupId: '35' } })
    expect(mutations().at(-1)).toEqual([
      'engine:updateSession',
      [
        'cc',
        { platform: { groupId: '35', account: 'me@x.com' }, provider: null, model: 'opus' },
        'mobile',
        '平台 · 贵线路',
      ],
    ])
    // 平台 → 自定义接口：原来的模型接口里没有，用接口的第一个
    await p.call('engine:updateSession', 'plat', { source: { kind: 'provider', id: 'p1' } })
    expect(mutations().at(-1)).toEqual([
      'engine:updateSession',
      ['plat', { platform: null, provider: { id: 'p1' }, model: 'm1' }, 'mobile', '自定义接口 · 中转'],
    ])
    // 换来源同时指定模型
    await p.call('engine:updateSession', 'api', { source: { kind: 'platform', groupId: '34' }, model: 'gpt-6' })
    expect(mutations().at(-1)?.[1]).toEqual([
      'api',
      { platform: { groupId: '34', account: 'me@x.com' }, provider: null, model: 'gpt-6' },
      'mobile',
      '平台 · 便宜线路',
    ])
    // 平台 → 自己的账号：原来的模型引擎目录里没有，用引擎默认
    await p.call('engine:updateSession', 'plat', { source: { kind: 'self' } })
    expect(mutations().at(-1)?.[1]).toEqual([
      'plat',
      { platform: null, provider: null, model: null },
      'mobile',
      '自己的账号',
    ])
    // 原来的是引擎自己的型号（claude-…）：和电脑上一样留着
    await p.call('engine:updateSession', 'platc', { source: { kind: 'self' } })
    expect(mutations().at(-1)?.[1]).toEqual([
      'platc',
      { platform: null, provider: null, model: 'claude-opus-4-7' },
      'mobile',
      '自己的账号',
    ])
    // 接口没列模型：原来的模型照用
    await p.call('engine:updateSession', 'plat', { source: { kind: 'provider', id: 'p2' } })
    expect(mutations().at(-1)?.[1]).toEqual([
      'plat',
      { platform: null, provider: { id: 'p2' }, model: 'gpt-6' },
      'mobile',
      '自定义接口 · 没列模型',
    ])
  })

  it('平台 / 接口的会话换模型：对着那条线路 / 接口的模型核对，不是引擎目录', async () => {
    const { t, mutations } = settingsSetup()
    const p = await paired(t)
    await p.call('engine:updateSession', 'plat', { model: 'opus', effort: 'high' })
    expect(mutations().at(-1)).toEqual(['engine:updateSession', ['plat', { model: 'opus', effort: 'high' }, 'mobile']])
    await p.call('engine:updateSession', 'api', { model: 'm2' })
    expect(mutations().at(-1)).toEqual(['engine:updateSession', ['api', { model: 'm2' }, 'mobile']])
    const before = mutations().length
    const bad = (id: string, patch: unknown) =>
      expect(p.call('engine:updateSession', id, patch)).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    await bad('plat', { model: 'sonnet' }) // 引擎目录里有，线路上没有
    await bad('plat', { model: null })
    await bad('api', { model: null })
    expect(mutations()).toHaveLength(before)
  })

  it('拒绝不在列表里的来源、线路、接口和模型，电脑没登录平台时不能换到平台', async () => {
    const { t, mutations } = settingsSetup()
    const p = await paired(t)
    const bad = (id: string, patch: unknown) =>
      expect(p.call('engine:updateSession', id, patch)).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    await bad('cc', { source: { kind: 'platform', groupId: '99' } })
    await bad('cc', { source: { kind: 'provider', id: 'gone' } })
    await bad('cc', { source: { kind: 'provider', id: 'p1', baseUrl: 'https://evil' }, model: 'opus' })
    await bad('cc', { source: { kind: 'platform', groupId: '34' }, model: 'm1' })
    await bad('cc', { source: { kind: 'mine' } })
    await bad('cc', { source: 'self' })
    await expect(
      p.call('engine:createSession', {
        projectId: 'proj',
        engine: 'claude',
        source: { kind: 'platform', groupId: '99' },
      }),
    ).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    expect(mutations()).toEqual([])
    const signedOut = await paired(settingsSetup(desktopSources(null)).t)
    await expect(
      signedOut.call('engine:updateSession', 'cc', { source: { kind: 'platform', groupId: '34' } }),
    ).rejects.toThrow('MOBILE_BAD_ARGUMENT')
  })

  it('新建时选来源：换成记录里的线路和账号，模型没给用线路上的第一个', async () => {
    const { t, mutations } = settingsSetup()
    const p = await paired(t)
    await p.call('engine:createSession', {
      projectId: 'proj',
      engine: 'claude',
      source: { kind: 'platform', groupId: '34' },
    })
    const created = mutations().at(-1)?.[1][0] as Record<string, unknown>
    expect(created).toMatchObject({
      projectId: 'proj',
      engine: 'claude',
      platform: { groupId: '34', account: 'me@x.com' },
      provider: null,
    })
    expect(typeof created.model).toBe('string')
    expect(created).not.toHaveProperty('source')
  })

  it('电脑上开了「允许手机开完全放行」：手机能切完全放行和自动审核；默认关着时拒绝，defaults 里带着开关', async () => {
    const off = await paired(settingsSetup().t)
    expect(await off.call('defaults')).toMatchObject({ allowFull: false })
    const { t, mutations } = settingsSetup(desktopSources(), true)
    const p = await paired(t)
    expect(await p.call('defaults')).toMatchObject({ allowFull: true })
    await p.call('engine:updateSession', 'cc', { permissionMode: 'full' })
    await p.call('engine:updateSession', 'cc', { permissionMode: 'auto' })
    expect(mutations().map(c => (c[1][1] as { permissionMode?: string }).permissionMode)).toEqual(['full', 'auto'])
    // 审批卡上的「这一次起完全放行」仍然不收：要切就走上面带确认的那条路
    await expect(p.call('engine:answer', 'cc', 'r1', { type: 'allow_all' })).rejects.toThrow('MOBILE_FORBIDDEN')
  })

  it('lets a session that is full on the desktop only come down, never go back up', async () => {
    const { t, mutations } = settingsSetup()
    const p = await paired(t)
    await expect(p.call('engine:updateSession', 'open', { permissionMode: 'full' })).rejects.toThrow(
      'MOBILE_BAD_ARGUMENT',
    )
    await p.call('engine:updateSession', 'open', { permissionMode: 'edits' })
    // 只改模型不动权限：照常
    await p.call('engine:updateSession', 'open', { model: 'sonnet' })
    expect(mutations().map(c => (c[1][1] as { permissionMode?: string }).permissionMode)).toEqual(['edits', undefined])
  })

  it('refuses setting changes from a view-only phone', async () => {
    const { t, mutations } = settingsSetup()
    const p = await paired(t)
    t.devices[0].access = 'view'
    await expect(p.call('engine:updateSession', 'cc', { permissionMode: 'edits' })).rejects.toThrow('MOBILE_FORBIDDEN')
    await expect(p.call('engine:renameSession', 'cc', 'x')).rejects.toThrow('MOBILE_FORBIDDEN')
    await expect(p.call('engine:setSessionPinned', 'cc', true)).rejects.toThrow('MOBILE_FORBIDDEN')
    await expect(p.call('engine:archiveSession', 'cc', true)).rejects.toThrow('MOBILE_FORBIDDEN')
    expect(mutations()).toEqual([])
    // 看得到模型目录
    expect(await p.call('engine:catalog', 'claude')).toMatchObject({ models: [{ id: 'opus' }, { id: 'sonnet' }] })
  })

  it('builds a new session from the same whitelist, pinning the engine it checked against', async () => {
    const { t, mutations } = settingsSetup()
    const p = await paired(t)
    await p.call('engine:createSession', {
      projectId: 'proj',
      engine: 'claude',
      permissionMode: 'plan',
      model: 'opus',
      effort: 'low',
      thinkingSummaries: false,
      platform: {},
      fast: true,
    })
    // 没指定引擎：用电脑上的默认引擎（这里是 codex），写进参数里
    await p.call('engine:createSession', { projectId: 'proj', permissionMode: 'edits', effort: 'ultra' })
    expect(mutations()).toEqual([
      [
        'engine:createSession',
        [
          {
            projectId: 'proj',
            engine: 'claude',
            permissionMode: 'plan',
            model: 'opus',
            effort: 'low',
            thinkingSummaries: false,
            fast: true,
          },
        ],
      ],
      ['engine:createSession', [{ projectId: 'proj', permissionMode: 'edits', effort: 'ultra', engine: 'codex' }]],
    ])
    await expect(p.call('engine:createSession', { projectId: 'proj', permissionMode: 'full' })).rejects.toThrow(
      'MOBILE_BAD_ARGUMENT',
    )
    await expect(p.call('engine:createSession', { projectId: 'proj', engine: 'claude', model: 'x' })).rejects.toThrow(
      'MOBILE_BAD_ARGUMENT',
    )
    await expect(
      p.call('engine:createSession', { projectId: 'proj', engine: 'claude', effort: 'ultra' }),
    ).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    expect(mutations()).toHaveLength(2)
  })

  it('手机能新建 oh-my-pi 的会话、读它的模型目录；权限照手机的规矩，没有完全放行', async () => {
    const { t, mutations } = settingsSetup()
    const p = await paired(t)
    await p.call('engine:createSession', {
      projectId: 'proj',
      engine: 'omp',
      permissionMode: 'plan',
      planReturn: 'edits',
      effort: 'max',
      thinkingSummaries: false,
      fast: true,
    })
    expect(mutations()).toEqual([
      [
        'engine:createSession',
        [
          {
            projectId: 'proj',
            engine: 'omp',
            permissionMode: 'plan',
            planReturn: 'edits',
            effort: 'max',
            thinkingSummaries: false,
            fast: true,
          },
        ],
      ],
    ])
    expect(sanitize('engine:catalog', ['omp'])).toEqual(['omp'])
    for (const bad of [{ permissionMode: 'full' }, { effort: 'ultra' }, { model: 'x' }])
      await expect(p.call('engine:createSession', { projectId: 'proj', engine: 'omp', ...bad })).rejects.toThrow(
        'MOBILE_BAD_ARGUMENT',
      )
    expect(mutations()).toHaveLength(1)
  })

  it('手机能新建 Antigravity 的会话；不认的引擎拒绝，不换成默认引擎', async () => {
    const { t, mutations } = settingsSetup()
    const p = await paired(t)
    await p.call('engine:createSession', { projectId: 'proj', engine: 'antigravity' })
    expect(mutations()).toEqual([['engine:createSession', [{ projectId: 'proj', engine: 'antigravity' }]]])
    for (const engine of ['dot', 'nope'])
      await expect(p.call('engine:createSession', { projectId: 'proj', engine })).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    expect(mutations()).toHaveLength(1)
  })

  it('checks rename, pin and archive arguments', async () => {
    const { t, mutations } = settingsSetup()
    const p = await paired(t)
    await p.call('engine:renameSession', 'cc', '  新名字  ')
    await p.call('engine:setSessionPinned', 'cc', true)
    await p.call('engine:archiveSession', 'cc', true)
    await p.call('engine:archiveSession', 'cc', true, true)
    expect(mutations()).toEqual([
      ['engine:renameSession', ['cc', '新名字']],
      ['engine:setSessionPinned', ['cc', true]],
      ['engine:archiveSession', ['cc', true, false]],
      ['engine:archiveSession', ['cc', true, true]],
    ])
    const bad = (method: string, ...args: unknown[]) =>
      expect(p.call(method, ...args)).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    await bad('engine:renameSession', 'cc', '   ')
    await bad('engine:renameSession', 'cc', 'a\nb')
    await bad('engine:renameSession', 'cc', 'x'.repeat(201))
    await bad('engine:renameSession', 'cc', 5)
    await bad('engine:renameSession', '', 'x')
    await bad('engine:setSessionPinned', 'cc', 'true')
    await bad('engine:setSessionPinned', 'cc')
    await bad('engine:archiveSession', 'cc', 1)
    await bad('engine:archiveSession', 'cc', true, 'yes')
    await bad('engine:archiveSession', 'cc', true, null)
    await p.call('engine:renameSession', 'cc', 'x'.repeat(200))
    expect(mutations()).toHaveLength(5)
  })

  it('only serves the model catalog of a real engine, without a refresh flag', async () => {
    const { t, calls } = settingsSetup()
    const p = await paired(t)
    await p.call('engine:catalog', 'codex', true)
    await expect(p.call('engine:catalog', 'nope')).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    await expect(p.call('engine:catalog')).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    expect(calls.filter(c => c[0] === 'engine:catalog')).toEqual([['engine:catalog', ['codex']]])
  })

  it('checks the engine capability table: permission modes, efforts, thinking summaries, fast mode', () => {
    const codex = ENGINES.codex.caps
    expect(() => checkSettings(codex, { permissionMode: 'plan', effort: 'ultra' })).not.toThrow()
    // 引擎没有计划模式（旧版 Codex 的情形）：不让选
    const noPlan = { ...codex, permissionModes: codex.permissionModes.filter(m => m !== 'plan') }
    expect(() => checkSettings(noPlan, { permissionMode: 'plan' })).toThrow('MOBILE_BAD_ARGUMENT')
    expect(() => checkSettings(noPlan, { permissionMode: 'edits' })).not.toThrow()
    expect(() => checkSettings(ENGINES.antigravity.caps, { thinkingSummaries: true })).toThrow('MOBILE_BAD_ARGUMENT')
    expect(() => checkSettings(ENGINES.claude.caps, { effort: 'ultra' })).toThrow('MOBILE_BAD_ARGUMENT')
    expect(() => checkSettings(ENGINES.omp.caps, { fast: true })).not.toThrow()
    expect(() => checkSettings({ ...ENGINES.omp.caps, fast: false }, { fast: true })).toThrow('MOBILE_BAD_ARGUMENT')
    expect(() => checkSettings(codex, { fast: true })).not.toThrow()
    expect(phoneSettings({ permissionMode: 'ask', fast: true, ultracode: true, engine: 'codex' })).toEqual({
      permissionMode: 'ask',
      fast: true,
    })
  })

  it('「先出计划」开关：批准后回到的档只能是手机能开的，引擎要认这一档', () => {
    expect(phoneSettings({ permissionMode: 'plan', planReturn: 'edits' })).toEqual({
      permissionMode: 'plan',
      planReturn: 'edits',
    })
    expect(phoneSettings({ planReturn: 'ask' })).toEqual({ planReturn: 'ask' })
    for (const bad of ['full', 'auto', 'plan', 1])
      expect(() => phoneSettings({ planReturn: bad })).toThrow('MOBILE_BAD_ARGUMENT')
    expect(sanitize('engine:updateSession', ['s', { planReturn: 'edits' }])[1]).toEqual({ planReturn: 'edits' })
    expect(() => checkSettings(ENGINES.claude.caps, { planReturn: 'edits' })).not.toThrow()
    const noEdits = {
      ...ENGINES.claude.caps,
      permissionModes: ['ask', 'plan'] as typeof ENGINES.claude.caps.permissionModes,
    }
    expect(() => checkSettings(noEdits, { planReturn: 'edits' })).toThrow('MOBILE_BAD_ARGUMENT')
  })
})

describe('helpers', () => {
  it('keeps only recent, unarchived sessions for the phone', () => {
    const list = Array.from({ length: 250 }, (_, i) => summary(String(i), i, i % 2 ? 1 : null))
    list[248] = { ...list[248], pending: { requestId: 'r1' } as never, pendingIds: ['r1'] }
    const out = phoneSessions(list)
    expect(out).toHaveLength(125)
    expect(out[0].record.id).toBe('248')
    expect(out[0]).not.toHaveProperty('pending')
    expect(out[0].pendingIds).toEqual(['r1'])
  })
  it('rejects bad arguments before they reach the engine', () => {
    expect(() => sanitize('engine:createSession', [{}])).toThrow('MOBILE_BAD_ARGUMENT')
    expect(() => sanitize('engine:send', ['s', { text: 'x' }])).toThrow('MOBILE_BAD_ARGUMENT')
    expect(sanitize('engine:interrupt', ['s'])).toEqual(['s'])
    expect(sanitize('engine:compact', ['s', 'extra'])).toEqual(['s'])
    // 调序：新形态 { before } 和旧手机的数字下标都原样放行（校验在电脑上的 engine:moveQueued）
    expect(sanitize('engine:moveQueued', ['s', 'q1', { before: 'q2' }])).toEqual(['s', 'q1', { before: 'q2' }])
    expect(sanitize('engine:moveQueued', ['s', 'q1', { before: null }])).toEqual(['s', 'q1', { before: null }])
    expect(sanitize('engine:moveQueued', ['s', 'q1', 2])).toEqual(['s', 'q1', 2])
    // 审批：手机不能借「允许并完全放行」把会话切成 full，别的答复原样放行
    expect(() => sanitize('engine:answer', ['s', 'r1', { type: 'allow_all' }])).toThrow('MOBILE_FORBIDDEN')
    expect(sanitize('engine:answer', ['s', 'r1', { type: 'allow' }])).toEqual(['s', 'r1', { type: 'allow' }, 'mobile'])
  })
  it('回退：手机只能回退对话，传了还原文件、指定文件也一律去掉（docs/mobile-app.md §14.3）', () => {
    expect(sanitize('engine:rewind', ['s', 'u1', { conversation: true, code: true, paths: ['a.txt'] }])).toEqual([
      's',
      'u1',
      { conversation: true, code: false },
    ])
    expect(sanitize('engine:rewind', ['s', 'u1'])).toEqual(['s', 'u1', { conversation: true, code: false }])
    expect(() => sanitize('engine:rewind', ['s', 7])).toThrow()
    // 旁聊：问题和历史只留文字，历史最多 10 轮
    const history = Array.from({ length: 25 }, (_, i) => ({ question: 'q' + i, answer: 'a' + i, extra: 1 }))
    const side = sanitize('engine:sideQuestion', ['s', '懒加载怎么写', history])
    expect(side[1]).toBe('懒加载怎么写')
    expect(side[2]).toHaveLength(10)
    expect((side[2] as unknown[])[0]).toEqual({ question: 'q15', answer: 'a15' })
    expect(sanitize('engine:sideQuestion', ['s', 'q'])[2]).toEqual([])
    expect(() => sanitize('engine:sideQuestion', ['s', ''])).toThrow('MOBILE_BAD_ARGUMENT')
    expect(() => sanitize('engine:sideQuestion', ['s', 'q', [{ question: 1 }]])).toThrow('MOBILE_BAD_ARGUMENT')
    expect(sanitize('engine:cancelSideQuestion', ['s', 'x'])).toEqual(['s'])
    expect(sanitize('engine:undoRewind', ['s', 'extra'])).toEqual(['s'])
  })
  it('回退的结果：手机发图上限内的图片带回，超了整组不带，文件附件不带，都算进 dropped', () => {
    const image = (bytes: number): ImageAttachment => ({
      id: String(bytes),
      name: 'a.png',
      mediaType: 'image/png',
      bytes,
      width: 1,
      height: 1,
      dataBase64: 'x',
    })
    expect(phoneRewind({ text: 'hi', undoable: true, attachments: [image(1000)] })).toEqual({
      text: 'hi',
      attachments: [image(1000)],
      dropped: 0,
      undoable: true,
    })
    expect(phoneRewind({ text: 'hi', attachments: [image(400_000), image(400_000)] })).toEqual({
      text: 'hi',
      dropped: 2,
      undoable: false,
    })
    const file = { id: 'f', name: 'a.pdf' } as never
    expect(phoneRewind({ text: '', files: [file], undoable: true }).dropped).toBe(1)
  })
})

// 「允许」结果帧只发一次，手机当时不在线就收不到（审查报告 2026-10-14）：手机重连后会重发配对请求，
// 已经记下这部手机（公钥一致）时直接回「已允许」
describe('MobileGateway pairing result after reconnect', () => {
  it('re-sent pair request from an accepted phone gets accepted again, even after the pairing is gone', async () => {
    const t = setup()
    const p = t.phone('p1')
    const offer = (await t.gateway.startPairing()).offer
    p.pair(offer)
    await t.gateway.decide(true)
    p.results.length = 0
    // 手机没收到 accepted，重连后重发
    p.pair(offer)
    expect(p.results).toEqual([{ status: 'accepted' }])
    // 电脑重启 / 配对面板关了（没有进行中的配对）也一样
    t.gateway.cancelPairing()
    p.pair(offer)
    expect(p.results).toEqual([{ status: 'accepted' }, { status: 'accepted' }])
  })
  it('a different key under the same phone id is not told anything', async () => {
    const t = setup()
    const p = t.phone('p1')
    const offer = (await t.gateway.startPairing()).offer
    p.pair(offer)
    await t.gateway.decide(true)
    t.gateway.cancelPairing()
    const impostor = t.phone('p1')
    impostor.pair(offer)
    expect(impostor.results).toEqual([])
  })
})

describe('云端生图（imageRoutes / imageGenerate）', () => {
  const routes = [{ id: '7', name: '生图线路', rate: 1.5, prices: { '1k': 0.04, '2k': 0.08, '4k': 0.16 } }]
  function imageSetup(found: { routes: typeof routes | null; error: string | null } = { routes, error: null }) {
    const made: Record<string, unknown>[] = []
    const t = setup({
      local: {
        defaultEngine: () => 'claude',
        search: async () => ({}) as never,
        images: {
          routes: async () => found,
          generate: input => {
            made.push(input)
            return { itemId: 'cloudimg-1' }
          },
        },
      },
    })
    return { t, made }
  }

  it('线路给手机；生成时线路名用电脑的、质量固定、不带参考图，手机多带的字段不传', async () => {
    const { t, made } = imageSetup()
    const p = await paired(t)
    expect(await p.call('imageRoutes')).toEqual({ routes, error: null })
    expect(
      await p.call('imageGenerate', 's1', {
        groupId: '7',
        groupName: '假名字',
        prompt: '一只猫',
        size: '1024x1024',
        n: 2,
        quality: 'high',
        references: [{ dataBase64: 'x' }],
      }),
    ).toEqual({ itemId: 'cloudimg-1' })
    expect(made).toEqual([
      {
        sessionId: 's1',
        groupId: '7',
        groupName: '生图线路',
        prompt: '一只猫',
        size: '1024x1024',
        n: 2,
        quality: 'medium',
        references: [],
      },
    ])
  })

  it('不是电脑上的生图线路、只读的手机、电脑没线路、旧电脑：都不生成', async () => {
    const { t, made } = imageSetup()
    const p = await paired(t)
    await expect(p.call('imageGenerate', 's1', { groupId: '8', prompt: 'x' })).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    t.devices[0].access = 'view'
    await expect(p.call('imageGenerate', 's1', { groupId: '7', prompt: 'x' })).rejects.toThrow('MOBILE_FORBIDDEN')
    expect(await p.call('imageRoutes')).toMatchObject({ routes })
    const none = imageSetup({ routes: null, error: '电脑上还没登录像素星空账号' })
    const q = await paired(none.t)
    expect(await q.call('imageRoutes')).toEqual({ routes: null, error: '电脑上还没登录像素星空账号' })
    await expect(q.call('imageGenerate', 's1', { groupId: '7', prompt: 'x' })).rejects.toThrow('MOBILE_BAD_ARGUMENT')
    await expect((await paired(setup())).call('imageRoutes')).rejects.toThrow('MOBILE_UNSUPPORTED')
    expect(made).toEqual([])
  })
})
