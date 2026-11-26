import { forwardRef, useEffect, useRef } from 'react'
import { machine, overColorEdit, type Orientation } from './machine'
import styles from './Screen.module.css'

/** The canvas stays mounted for good, because the running machine holds on to it. */
const Screen = forwardRef<HTMLCanvasElement, { orientation: Orientation }>(function Screen({ orientation }, ref): JSX.Element {
  // Command belongs to the browser, as it does to the host on a desktop. SDL would cancel those keys, which
  // also stops the paste event, and that's the only way the driver gets the clipboard here.
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.metaKey || (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'v')) e.stopImmediatePropagation()
    }
    const paste = (e: ClipboardEvent): void => {
      if (document.activeElement?.id !== 'canvas') return
      const text = e.clipboardData?.getData('text/plain')
      if (text) machine.paste(text)
    }
    addEventListener('keydown', key, true)
    addEventListener('paste', paste)
    return () => {
      removeEventListener('keydown', key, true)
      removeEventListener('paste', paste)
    }
  }, [])

  // A phone only shows its keyboard for a text field, so a touch on Color Edit focuses a hidden one and what's typed
  // there goes in through paste. The canvas still gets the touch, for the tablet. A mouse or a pen never does this.
  // SDL's own listeners on the canvas stop the touch, so this listens on the window, ahead of them.
  const typing = useRef<HTMLTextAreaElement>(null)
  const typed = useRef('')
  const view = useRef(orientation)
  view.current = orientation

  // The browser's mouse events for the touch come after, and focus the canvas again, so the click focuses the field too.
  useEffect(() => {
    let tapped = 0
    const tap = (e: PointerEvent): void => {
      const canvas = e.target
      if (e.pointerType !== 'touch' || !machine.running || !(canvas instanceof HTMLCanvasElement) || canvas.id !== 'canvas') return
      const rect = canvas.getBoundingClientRect()
      if (!overColorEdit(view.current, (e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height)) return
      tapped = e.timeStamp
      typing.current?.focus()
    }
    const click = (e: MouseEvent): void => {
      if (tapped && e.timeStamp - tapped < 1000) typing.current?.focus()
      tapped = 0
    }
    addEventListener('pointerup', tap, true)
    addEventListener('click', click, true)
    return () => {
      removeEventListener('pointerup', tap, true)
      removeEventListener('click', click, true)
    }
  }, [])

  // Keyboards that suggest words edit the field in place, so this sends the difference: a Backspace for each
  // character taken off the end, then what was added. Once a word is done the field is emptied.
  const input = (e: React.FormEvent<HTMLTextAreaElement>): void => {
    const field = e.currentTarget
    const now = field.value
    const before = typed.current
    let same = 0
    while (same < before.length && same < now.length && before[same] === now[same]) same++
    const text = '\b'.repeat(before.length - same) + now.slice(same)
    if (text) machine.paste(text)
    typed.current = now
    if (!(e.nativeEvent as InputEvent).isComposing) {
      field.value = ''
      typed.current = ''
    }
  }

  // Return is NEW LINE. An empty field has nothing to delete, so Backspace makes no input there.
  const keyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === 'Enter' || (e.key === 'Backspace' && e.currentTarget.value === '')) {
      e.preventDefault()
      machine.paste(e.key === 'Enter' ? '\n' : '\b')
    }
  }

  return (
    <div className={styles.frame}>
      <canvas
        id="canvas"
        ref={ref}
        className={`${styles.canvas} ${styles[orientation]}`}
        tabIndex={0}
        onContextMenu={(e) => e.preventDefault()}
        onMouseEnter={(e) => e.currentTarget.focus()}
      />
      <textarea
        ref={typing}
        className={styles.typing}
        aria-label="Type on the MAXINE!"
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        onInput={input}
        onKeyDown={keyDown}
        onCompositionEnd={(e) => {
          e.currentTarget.value = ''
          typed.current = ''
        }}
      />
    </div>
  )
})

export default Screen
