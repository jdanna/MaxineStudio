import { AddressInfo, createServer, Server, Socket } from 'net'
import type { MachineScreen, MachineStatus } from '@shared/types'

// What the driver sends: screen_link::header in screenlink.h, then the picture as bytes of R, G, B, 255
const MAGIC = 'MXSC'
const VERSION = 1
const HEADER_BYTES = 24
const MAX_PIXEL_BYTES = 720 * 486 * 4
const SCREENS = ['prompts', 'second'] as const

interface Delivery {
  /** The tab hasn't finished drawing the last one. */
  busy: boolean
  next: MachineScreen | null
}

/**
 * Passes the emulator's two screens to the MAXINE! tab while it's showing. The driver connects to a port here and
 * sends a screen when its picture changes. If the tab is behind, it gets the newest picture next and skips the rest.
 */
export class ScreenLink {
  private server: Server | null = null
  private driver: Socket | null = null
  private shown = false
  private deliveries: Record<MachineScreen['screen'], Delivery> = { prompts: { busy: false, next: null }, second: { busy: false, next: null } }

  constructor(
    private command: (line: string) => void,
    private log: (line: string) => void,
    private draw: (picture: MachineScreen) => void,
    private report: (status: MachineStatus) => void
  ) {}

  async show(on: boolean): Promise<void> {
    this.shown = on
    if (!on) {
      this.command('screen off')
      return
    }
    for (const screen of SCREENS) this.deliveries[screen] = { busy: false, next: null }
    if (!this.server) {
      const server = createServer((socket) => this.receive(socket))
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', resolve)
      })
      this.server = server
    }
    this.request()
  }

  /** Asks the emulator for its screens if the tab is showing. Call it when the emulator starts, too. */
  request(): void {
    if (this.shown && this.server) this.command(`screen ${(this.server.address() as AddressInfo).port}`)
  }

  /** The tab has drawn a screen and can take another. */
  drawn(screen: MachineScreen['screen']): void {
    const delivery = this.deliveries[screen]
    if (!delivery) return
    const { next } = delivery
    this.deliveries[screen] = { busy: next !== null, next: null }
    if (next) this.draw(next)
  }

  private deliver(picture: MachineScreen): void {
    const delivery = this.deliveries[picture.screen]
    if (delivery.busy) {
      delivery.next = picture
      return
    }
    delivery.busy = true
    this.draw(picture)
  }

  /** The newest connection is the live one, because the emulator connects again after a restart. */
  private receive(socket: Socket): void {
    this.driver?.destroy()
    this.driver = socket
    let header = Buffer.alloc(HEADER_BYTES)
    let pixels: Buffer | null = null
    let filled = 0
    socket.on('data', (chunk) => {
      for (let from = 0; from < chunk.length && this.driver === socket; ) {
        const target = pixels ?? header
        const count = Math.min(chunk.length - from, target.length - filled)
        chunk.copy(target, filled, from, from + count)
        from += count
        filled += count
        if (filled < target.length) return
        filled = 0
        if (pixels) {
          this.deliver({ screen: SCREENS[header[16]], width: header.readUInt16LE(12), height: header.readUInt16LE(14), pixels })
          pixels = null
          header = Buffer.alloc(HEADER_BYTES)
          continue
        }
        const size = header.readUInt32LE(8)
        if (header.toString('latin1', 0, 4) !== MAGIC || header.readUInt16LE(4) !== VERSION || size > MAX_PIXEL_BYTES) {
          this.log("The emulator doesn't match this app, so the MAXINE! tab has no picture. Rebuild it with emulator/build.sh.")
          socket.destroy()
          return
        }
        this.report({ shift: header.readInt8(17), pointerMode: header[18], secondScreen: header[19], pointerHidden: header[20] !== 0 })
        if (size > 0 && header[16] < SCREENS.length) pixels = Buffer.allocUnsafeSlow(size)
      }
    })
    socket.on('error', () => {}) // the emulator stopped, which its own exit reports
    socket.on('close', () => {
      if (this.driver === socket) this.driver = null
    })
  }
}
