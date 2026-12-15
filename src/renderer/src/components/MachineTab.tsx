import { useCallback, useEffect, useRef, useState } from 'react'
import {
  EXPORT_NATIVE_KEY,
  EXPORT_SQUARE_KEY,
  FIRST_SHIFT_KEY,
  PANEL_BOX,
  PANEL_KEYS,
  POINTER_KEY,
  POINTER_LABELS,
  PROMPTS_BOX,
  SECOND_BOX,
  SECOND_SCREEN_KEY,
  SECOND_SCREEN_LABELS,
  VIEW
} from '@shared/maxineKeys'
import type { PanelKey } from '@shared/maxineKeys'
import type { EmulatorConfig, EmulatorStatus, MachineScreen, MachineStatus } from '@shared/types'
import { errorMessage } from '../format'
import ui from './ui.module.css'
import styles from './MachineTab.module.css'

const api = window.maxine

interface Props {
  settings: EmulatorConfig
  /** This is the tab showing. */
  active: boolean
}

// The pointer as pointer_w in maxine.cpp takes it: in the raster's pixels over each screen
const NO_POINTER = 0xffffffff
const OVER_SECOND = 0x40000000
const PROMPTS_AREA = { left: 92, top: 20, width: 520, height: 452, flag: 0 }
const SECOND_AREA = { left: 0, top: 0, width: 720, height: 486, flag: OVER_SECOND }

const HOST_KEYS = new Map(PANEL_KEYS.filter((key) => key.host).map((key) => [key.host!, key.index]))
// What MAXINE! calls CHAR, PAGE and ROW are held on these, and Shift moves further
const HELD_KEYS: Record<string, number> = { Delete: 1, End: 2, PageDown: 4, ShiftLeft: 8, ShiftRight: 8 }
const NEW_LINE = 0xce
const ESC = 0xfe
const TAB = 0xe5
const BACK_TAB = 0xe6
const BACKSPACE = 0x5e
const NAMED_KEYS: Record<string, number> = { Enter: NEW_LINE, Escape: ESC, Backspace: BACKSPACE }

const STATUS_IDLE: MachineStatus = { shift: -1, pointerMode: 0, secondScreen: 0, pointerHidden: false }

/** The MAXINE key code for what was typed, or null if it types nothing. */
function typedCode(e: KeyboardEvent): number | null {
  if (e.code === 'Tab') return e.shiftKey ? BACK_TAB : TAB
  if (e.key in NAMED_KEYS) return NAMED_KEYS[e.key]
  // CNTL and ALT are keys of their own here, so a letter typed with one held is still that letter. A Mac's Option
  // would otherwise turn it into a symbol. AltGr isn't the MAXINE's ALT, and types what's on the key.
  if ((e.ctrlKey || e.altKey) && !e.getModifierState('AltGraph')) {
    const plain = /^(?:Key|Digit)(.)$/.exec(e.code)
    if (plain) return (e.shiftKey ? plain[1] : plain[1].toLowerCase()).charCodeAt(0)
  }
  if (e.key.length !== 1) return null
  const code = e.key.charCodeAt(0)
  return code >= 0x20 && code < 0x7f ? code : null
}

const isPaste = (e: KeyboardEvent): boolean => e.code === 'KeyV' && (e.metaKey || (e.ctrlKey && e.shiftKey) || e.getModifierState('AltGraph'))

const place = ([x, y, width, height]: readonly [number, number, number, number]): React.CSSProperties => ({
  left: `${(x / VIEW.width) * 100}%`,
  top: `${(y / VIEW.height) * 100}%`,
  width: `${(width / VIEW.width) * 100}%`,
  height: `${(height / VIEW.height) * 100}%`
})

function labelOf(key: PanelKey, status: MachineStatus): string[] {
  if (key.index === POINTER_KEY) return POINTER_LABELS[status.pointerMode] ?? key.label
  if (key.index === SECOND_SCREEN_KEY) return SECOND_SCREEN_LABELS[status.secondScreen] ?? key.label
  return key.label
}

function isLit(key: PanelKey, status: MachineStatus): boolean {
  if (key.index === POINTER_KEY) return status.pointerMode > 0
  if (key.index === SECOND_SCREEN_KEY) return status.secondScreen > 0
  return status.shift >= 0 && key.index === FIRST_SHIFT_KEY + status.shift
}

/** The machine itself: both screens and the panel, as the emulator's own window has them. */
export default function MachineTab({ settings, active }: Props): JSX.Element {
  const [emulator, setEmulator] = useState<EmulatorStatus | null>(null)
  const [machine, setMachine] = useState(STATUS_IDLE)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState('')
  const prompts = useRef<HTMLCanvasElement>(null)
  const second = useRef<HTMLCanvasElement>(null)
  const pressed = useRef(new Set<number>())
  const held = useRef(new Set<string>())

  const refresh = useCallback(async () => setEmulator(await api.emulatorStatus(settings)), [settings])
  useEffect(() => {
    refresh()
  }, [refresh, active])
  useEffect(
    () =>
      api.onEmulatorState(() => {
        setMachine(STATUS_IDLE)
        refresh()
      }),
    [refresh]
  )

  const live = !!emulator?.running && emulator.inTab

  // The emulator only sends its screens while they can be seen
  useEffect(() => {
    if (!active) return
    const show = (): void => {
      api.machineShow(document.visibilityState === 'visible').catch((err) => setError(errorMessage(err)))
    }
    show()
    document.addEventListener('visibilitychange', show)
    return () => {
      document.removeEventListener('visibilitychange', show)
      api.machineShow(false)
    }
  }, [active])

  useEffect(() => api.onMachineStatus(setMachine), [])
  useEffect(
    () =>
      api.onMachineScreen(({ screen, width, height, pixels }: MachineScreen) => {
        const canvas = (screen === 'prompts' ? prompts : second).current
        if (canvas) {
          if (canvas.width !== width) canvas.width = width
          if (canvas.height !== height) canvas.height = height
          const bytes = new Uint8ClampedArray(pixels.buffer as ArrayBuffer, pixels.byteOffset, pixels.byteLength)
          canvas.getContext('2d')!.putImageData(new ImageData(bytes, width, height), 0, 0)
        }
        api.machineDrawn(screen)
      }),
    []
  )

  const press = useCallback((index: number, down: boolean) => {
    if (pressed.current.has(index) === down) return
    if (down) pressed.current.add(index)
    else pressed.current.delete(index)
    api.machineInput({ kind: 'key', index, down })
  }, [])

  const hold = useCallback((code: string, down: boolean) => {
    if (held.current.has(code) === down) return
    if (down) held.current.add(code)
    else held.current.delete(code)
    api.machineInput({ kind: 'hold', mask: [...held.current].reduce((mask, key) => mask | HELD_KEYS[key], 0) })
  }, [])

  // The whole window's keyboard is the MAXINE's while the tab shows a running machine. Command stays with this computer.
  useEffect(() => {
    if (!active || !live) return
    const down = (e: KeyboardEvent): void => {
      if (isPaste(e)) {
        e.preventDefault()
        if (!e.repeat) api.machineInput({ kind: 'paste' })
        return
      }
      if (e.metaKey) return
      e.preventDefault()
      e.stopPropagation()
      if (e.code === 'ControlRight') return press(e.shiftKey ? EXPORT_SQUARE_KEY : EXPORT_NATIVE_KEY, true)
      if (e.code in HELD_KEYS) return hold(e.code, true)
      const index = HOST_KEYS.get(e.code)
      if (index !== undefined) return press(index, true) // the driver repeats the cursor keys itself
      const code = typedCode(e)
      if (code !== null) api.machineInput({ kind: 'type', code })
    }
    const up = (e: KeyboardEvent): void => {
      if (e.code === 'ControlRight') {
        press(EXPORT_NATIVE_KEY, false)
        press(EXPORT_SQUARE_KEY, false)
      } else if (e.code in HELD_KEYS) hold(e.code, false)
      else if (HOST_KEYS.has(e.code)) press(HOST_KEYS.get(e.code)!, false)
      else if (e.metaKey) return
      e.preventDefault()
      e.stopPropagation()
    }
    // A key let go in another window never says so here. Nor does one let go while Command is down, on a Mac.
    const release = (): void => {
      for (const index of [...pressed.current]) press(index, false)
      for (const code of [...held.current]) hold(code, false)
      api.machineInput({ kind: 'pointer', value: NO_POINTER })
    }
    const commandUp = (e: KeyboardEvent): void => {
      if (e.key === 'Meta') release()
    }
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    window.addEventListener('keyup', commandUp, true)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
      window.removeEventListener('keyup', commandUp, true)
      window.removeEventListener('blur', release)
      release()
    }
  }, [active, live, press, hold])

  const point = (e: React.PointerEvent<HTMLCanvasElement>, area: typeof PROMPTS_AREA): void => {
    if (!live) return
    // A finger or a pen would otherwise keep sending here after it has moved off
    if (e.type === 'pointerdown' && e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    const box = e.currentTarget.getBoundingClientRect()
    const u = (e.clientX - box.left) / box.width
    const v = (e.clientY - box.top) / box.height
    if (u < 0 || u >= 1 || v < 0 || v >= 1) return leave()
    const x = area.left + Math.floor(u * area.width)
    const y = area.top + Math.floor(v * area.height)
    api.machineInput({ kind: 'pointer', value: (area.flag | (x << 16) | ((e.buttons & 3) << 12) | y) >>> 0 })
  }
  const leave = (): void => api.machineInput({ kind: 'pointer', value: NO_POINTER })

  const screenProps = (area: typeof PROMPTS_AREA): React.CanvasHTMLAttributes<HTMLCanvasElement> => ({
    onPointerMove: (e) => point(e, area),
    onPointerDown: (e) => point(e, area),
    onPointerUp: (e) => point(e, area),
    onPointerLeave: leave,
    onPointerCancel: leave,
    onContextMenu: (e) => e.preventDefault()
  })

  const start = async (): Promise<void> => {
    setStarting(true)
    setError('')
    try {
      await api.emulatorStart(settings)
    } catch (err) {
      setError(errorMessage(err))
    }
    setStarting(false)
  }

  if (!live) {
    return (
      <div className={styles.stopped}>
        {emulator?.running ? (
          <span>The emulator is in its own window. To see it here, stop it and turn on Show in the MAXINE! tab on the Emulator tab.</span>
        ) : settings.inTab ? (
          <button className={ui.btnPrimary} disabled={starting || !emulator || !!emulator.missing} onClick={start}>
            {starting ? 'Starting…' : 'Run emulator'}
          </button>
        ) : (
          <span>The emulator opens in its own window. To see it here, turn on Show in the MAXINE! tab on the Emulator tab.</span>
        )}
        {(error || emulator?.missing) && <span className={ui.hintWarn}>{error || emulator?.missing}</span>}
      </div>
    )
  }

  const screenClass = `${styles.screen} ${machine.pointerHidden ? styles.noPointer : ''}`
  return (
    <div className={styles.frame}>
      <div className={styles.machine}>
        <canvas ref={prompts} className={screenClass} style={place(PROMPTS_BOX)} {...screenProps(PROMPTS_AREA)} />
        <canvas ref={second} className={screenClass} style={place(SECOND_BOX)} {...screenProps(SECOND_AREA)} />
        <div className={styles.panel} style={place(PANEL_BOX)} />
        {PANEL_KEYS.map(
          (key) =>
            key.box && (
              <button
                key={key.index}
                tabIndex={-1}
                className={`${styles.key} ${isLit(key, machine) ? styles.lit : ''}`}
                style={place(key.box)}
                aria-label={key.label.join(' ')}
                onMouseDown={(e) => e.preventDefault()} // or it would take the focus, and a ring with the next key typed
                onPointerDown={(e) => e.button === 0 && press(key.index, true)}
                onPointerUp={() => press(key.index, false)}
                onPointerLeave={() => press(key.index, false)}
                onPointerCancel={() => press(key.index, false)}
                onContextMenu={(e) => e.preventDefault()}
              >
                {key.arrow !== undefined ? (
                  <svg viewBox="0 0 52 30">
                    <path transform={`rotate(${key.arrow} 26 15)`} d="M16 13h11V7l10 8-10 8v-6H16z" />
                  </svg>
                ) : (
                  labelOf(key, machine).map((line) => <span key={line}>{line}</span>)
                )}
              </button>
            )
        )}
      </div>
    </div>
  )
}
