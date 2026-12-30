import { createServer, type Server } from 'node:http'
import { isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'
import { WebSocketServer, WebSocket } from 'ws'
import { MAX_FRAME } from '@pixelsky/link'

export const LAN_PORT = 47836
export interface LanConnection {
  waitForApproval(remainingMs: number): void
  authenticated(): void
  send(frame: Uint8Array): void
  close(flush?: boolean): void
}

function privateAddress(ip: string): boolean {
  return isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)
}
export function lanNetworks() {
  return Object.values(networkInterfaces()).flatMap(rows =>
    (rows ?? []).filter(n => !n.internal && n.family === 'IPv4' && privateAddress(n.address)),
  )
}
export function sameLan(local: string, mask: string, remote: string): boolean {
  if (!privateAddress(local) || !privateAddress(remote) || !isIPv4(mask) || mask === '0.0.0.0') return false
  const subnet = (ip: string) =>
    ip
      .split('.')
      .map((v, i) => Number(v) & Number(mask.split('.')[i]))
      .join('.')
  return subnet(local) === subnet(remote)
}

interface Handlers {
  changed(): void
  frame(id: string, bytes: Uint8Array, socket: LanConnection): void
  left(id: string, socket: LanConnection): void
}

/** 只暴露一条 WebSocket 路径。设备号用于找到配对公钥，授权由网关的加密握手完成。 */
export class LanListener {
  private server?: Server
  private ws?: WebSocketServer
  private binding = ''
  endpoint: string | null = null
  error: string | null = null
  constructor(private readonly handlers: Handlers) {}

  bind(address: string, networks = lanNetworks(), port = LAN_PORT): void {
    // 互通测试仅在回环地址用系统分配的临时端口，正常网卡列表不包含回环。
    const loopback = address === '127.0.0.1' && port === 0
    const net = networks.find(n => n.address === address)
    const binding = address && address + '/' + net?.netmask
    if (binding === this.binding) return
    this.close()
    if (!address) return
    this.binding = binding
    if (!net) {
      this.error = 'MOBILE_LAN_ADDRESS'
      return
    }
    const server = (this.server = createServer(
      { headersTimeout: 5000, requestTimeout: 5000, maxHeaderSize: 4096 },
      (_req, res) => res.writeHead(404, { Connection: 'close' }).end(),
    ))
    server.maxConnections = 24
    server.setTimeout(10000, s => s.destroy())
    const wss = (this.ws = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: MAX_FRAME }))
    let windowStart = 0,
      attempts = 0
    server.on('upgrade', (req, socket, head) => {
      const id = /^\/lan\/([a-zA-Z0-9_-]{1,64})$/.exec(req.url ?? '')?.[1]
      if (
        this.server !== server ||
        !id ||
        req.headers.origin !== undefined ||
        req.headers['sec-websocket-protocol'] !== undefined ||
        !(loopback
          ? req.socket.remoteAddress === address
          : sameLan(address, net.netmask, req.socket.remoteAddress ?? '')) ||
        wss.clients.size >= 16
      )
        return socket.destroy()
      if (Date.now() - windowStart > 10000) {
        windowStart = Date.now()
        attempts = 0
      }
      if (++attempts > 40) return socket.destroy()
      wss.handleUpgrade(req, socket, head, ws => {
        req.socket.setTimeout(0)
        let verified = false,
          frames = 0
        let deadline = setTimeout(() => ws.terminate(), 10000)
        const connection: LanConnection = {
          waitForApproval: remainingMs => {
            clearTimeout(deadline)
            deadline = setTimeout(() => ws.terminate(), remainingMs)
          },
          authenticated: () => {
            verified = true
            clearTimeout(deadline)
          },
          send: frame => {
            if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > MAX_FRAME * 4) return ws.terminate()
            ws.send(frame)
          },
          close: flush => (flush ? ws.close() : ws.terminate()),
        }
        let alive = true
        const tick = setInterval(() => {
          if (!alive || ws.readyState !== WebSocket.OPEN) return ws.terminate()
          alive = false
          ws.ping()
          ws.send(JSON.stringify({ type: 'tick' }))
        }, 15000)
        ws.on('pong', () => {
          alive = true
        })
        ws.on('error', () => ws.terminate())
        ws.on('close', () => {
          clearTimeout(deadline)
          clearInterval(tick)
          this.handlers.left(id, connection)
        })
        ws.on('message', (data, binary) => {
          if (this.server !== server || !binary || !Buffer.isBuffer(data)) return ws.terminate()
          if (!verified && (++frames > 6 || data.length > 8192)) return ws.terminate()
          try {
            this.handlers.frame(id, data, connection)
          } catch {
            ws.terminate()
          }
        })
      })
    })
    server.on('error', () => {
      if (this.server !== server) return
      this.close()
      this.error = 'MOBILE_LAN_LISTEN'
      this.handlers.changed()
    })
    server.listen({ host: address, port, exclusive: true }, () => {
      if (this.server !== server) return
      const bound = server.address()
      if (!bound || typeof bound === 'string') return
      this.endpoint = 'ws://' + address + ':' + bound.port + '/lan'
      this.handlers.changed()
    })
  }

  close(): void {
    this.binding = ''
    this.endpoint = this.error = null
    this.server?.close()
    this.server?.closeAllConnections()
    this.server = undefined
    if (this.ws) {
      for (const socket of this.ws.clients) socket.terminate()
      this.ws.close()
      this.ws = undefined
    }
  }
}
