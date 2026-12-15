import { powerSaveBlocker } from 'electron'
import { createServer as createHttpServer, IncomingMessage, Server as HttpServer, ServerResponse } from 'http'
import { AddressInfo, createServer, Server, Socket } from 'net'
import { GPI_UDP_PORT, LIVE_FEED_PORT } from '@shared/types'
import type { FeedState } from '@shared/types'

// What the driver sends for each frame: field_capture::header in fieldcapture.h, then 720x486 pixels of
// $KKRRGGBB, which are the bytes B, G, R, key. docs/live-link.md describes it for other programs.
const PROTOCOL = 1
const MAGIC = 'MXVF'
const HEADER_BYTES = 48
const WIDTH = 720
const HEIGHT = 486
const PIXEL_BYTES = WIDTH * HEIGHT * 4
const MESSAGE_BYTES = HEADER_BYTES + PIXEL_BYTES
const FRAME_NUMBER_OFFSET = 24
const REPORT_MS = 1000

const LOCAL_NAMES = new Set(['127.0.0.1', 'localhost', '[::1]'])

export const feedIdle = (): FeedState => ({ listening: false, readers: 0, dropped: 0, error: null })

/**
 * Websites can make requests to this computer too, and shouldn't get the picture. A browser names the page a
 * request comes from in Origin, or says cross-site in Sec-Fetch-Site when it leaves that out. Programs send
 * neither. Checking Host stops a website whose own name has been pointed at 127.0.0.1.
 */
function allowed(request: IncomingMessage): boolean {
  const { host, origin } = request.headers
  try {
    if (!host || !LOCAL_NAMES.has(new URL(`http://${host}`).hostname)) return false
    if (origin !== undefined) return LOCAL_NAMES.has(new URL(origin).hostname)
  } catch {
    return false // an Origin of "null" ends here
  }
  const site = request.headers['sec-fetch-site']
  return site === undefined || site === 'none' || site === 'same-origin'
}

/**
 * Passes the running emulator's Video and Key to other programs on this computer, over HTTP. The driver
 * connects to a port here, as it does for a capture, and only while someone is reading. A reader that falls
 * behind misses frames, so it never slows the machine or another reader.
 */
export class Feed {
  private http: HttpServer | null = null
  private source: Server | null = null
  private driver: Socket | null = null
  private readers = new Set<ServerResponse>()
  private state = feedIdle()
  private reportTimer: NodeJS.Timeout | null = null
  private lastFrame = -1
  private awake: number | null = null

  constructor(
    private version: string,
    private machineRunning: () => boolean,
    private command: (line: string) => void,
    private log: (line: string) => void,
    private report: (state: FeedState) => void
  ) {}

  private set(change: Partial<FeedState>): void {
    this.state = { ...this.state, ...change }
    this.report(this.state)
  }

  get current(): FeedState {
    return this.state
  }

  async setEnabled(on: boolean): Promise<void> {
    if (on === (this.http !== null)) return
    if (!on) {
      this.command('feed off')
      this.http?.closeAllConnections()
      this.http?.close()
      this.source?.close()
      this.driver?.destroy()
      this.http = this.source = this.driver = null
      this.readers.clear()
      this.keepAwake(false)
      this.set(feedIdle())
      return
    }

    const source = (this.source = createServer((socket) => this.receive(socket)))
    const http = (this.http = createHttpServer((request, response) => this.answer(request, response)))
    const listen = (server: Server | HttpServer, port: number): Promise<void> =>
      new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, '127.0.0.1', resolve)
      })
    try {
      await listen(source, 0)
      await listen(http, LIVE_FEED_PORT)
      if (this.http === http) this.set({ ...feedIdle(), listening: true })
    } catch (err) {
      source.close()
      if (this.http !== http) return
      this.http = this.source = null
      const busy = (err as NodeJS.ErrnoException).code === 'EADDRINUSE'
      const error = busy ? `Port ${LIVE_FEED_PORT} is taken, perhaps by another copy of this app.` : (err as Error).message
      this.log(`Live feed: ${error}`)
      this.set({ ...feedIdle(), error })
    }
  }

  /** Asks the emulator for frames if someone wants them. Call it when the emulator starts, too. */
  request(): void {
    if (this.source && this.readers.size > 0) this.command(`feed ${(this.source.address() as AddressInfo).port}`)
  }

  /** This app's windows are behind the reader's, and macOS slows apps nobody can see. */
  private keepAwake(on: boolean): void {
    if (on) this.awake ??= powerSaveBlocker.start('prevent-app-suspension')
    else if (this.awake !== null) {
      powerSaveBlocker.stop(this.awake)
      this.awake = null
    }
  }

  private answer(request: IncomingMessage, response: ServerResponse): void {
    const { origin } = request.headers
    const path = (request.url ?? '').split('?')[0]
    const refuse = (code: number, why: string): void => {
      response.writeHead(code, { 'Content-Type': 'text/plain' }).end(`${why}\n`)
    }
    if (!allowed(request)) return refuse(403, 'Only programs and pages on this computer can read this.')
    if (origin) response.setHeader('Access-Control-Allow-Origin', origin)
    response.setHeader('Vary', 'Origin')
    response.setHeader('Cache-Control', 'no-store')
    if (request.method !== 'GET') return refuse(405, 'Only GET works here.')

    if (path === '/status') {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(this.describe()))
    } else if (path === '/video') {
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' })
      response.flushHeaders()
      this.add(response)
    } else refuse(404, 'There is /status and /video.')
  }

  private describe(): object {
    return {
      app: 'MAXINE! Studio',
      version: this.version,
      protocol: PROTOCOL,
      running: this.machineRunning(),
      readers: this.readers.size,
      video: {
        width: WIDTH,
        height: HEIGHT,
        frameRate: [30000, 1001],
        fieldOrder: 'bottom-first',
        pixelAspect: [10, 11],
        pixelFormat: 'bgra',
        premultiplied: true,
        headerBytes: HEADER_BYTES,
        pixelBytes: PIXEL_BYTES
      },
      gpi: { udpPort: GPI_UDP_PORT, inputs: 8 }
    }
  }

  private add(reader: ServerResponse): void {
    this.readers.add(reader)
    this.set({ readers: this.readers.size })
    if (this.readers.size === 1) {
      this.lastFrame = -1
      this.keepAwake(true)
      this.request()
    }
    reader.on('error', () => {}) // it went away, which 'close' reports
    reader.on('close', () => {
      if (!this.readers.delete(reader)) return
      this.set({ readers: this.readers.size })
      if (this.readers.size > 0) return
      this.command('feed off')
      this.keepAwake(false)
    })
  }

  /** The emulator connects again after a hard reset or a restart, and the newest connection is the live one. */
  private receive(socket: Socket): void {
    this.driver?.destroy()
    this.driver = socket
    this.lastFrame = -1
    let message = Buffer.allocUnsafe(MESSAGE_BYTES)
    let filled = 0
    socket.on('data', (chunk) => {
      for (let from = 0; from < chunk.length && this.driver === socket; ) {
        const count = Math.min(chunk.length - from, MESSAGE_BYTES - filled)
        chunk.copy(message, filled, from, from + count)
        from += count
        filled += count
        if (filled < MESSAGE_BYTES) return
        this.pass(message)
        message = Buffer.allocUnsafe(MESSAGE_BYTES) // readers may still be sending the last one
        filled = 0
      }
    })
    // A frame cut short by the emulator stopping goes no further, so readers only ever get whole ones
    socket.on('error', () => {})
    socket.on('close', () => {
      if (this.driver === socket) this.driver = null
    })
  }

  private pass(message: Buffer): void {
    if (message.toString('latin1', 0, 4) !== MAGIC) {
      this.log("Live feed: the emulator doesn't match this app, so there's no picture. Rebuild it with emulator/build.sh.")
      this.driver?.destroy()
      return
    }
    const frame = Number(message.readBigUInt64LE(FRAME_NUMBER_OFFSET))
    if (this.lastFrame >= 0 && frame > this.lastFrame + 1) this.drop(frame - this.lastFrame - 1)
    this.lastFrame = frame
    for (const reader of this.readers) {
      if (reader.writableLength >= MESSAGE_BYTES) this.drop(1)
      else reader.write(message)
    }
  }

  private drop(frames: number): void {
    this.state = { ...this.state, dropped: this.state.dropped + frames }
    this.reportTimer ??= setTimeout(() => {
      this.reportTimer = null
      this.report(this.state)
    }, REPORT_MS)
  }
}
