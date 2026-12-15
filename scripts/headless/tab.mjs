#!/usr/bin/env node
// Checks the MAXINE! tab: runs the built app and its emulator with no window, and uses the machine through the tab
// with real key and pointer events, as an operator would. Takes about two minutes.
//
//   npm run test:tab [-- <folder for screenshots>]

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launch } from './driver.mjs'

const PASTED = 'Pasted'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ok = (text) => console.log(`ok  ${text}`)
const shots = process.argv[2]
if (shots) mkdirSync(shots, { recursive: true })

const exports = mkdtempSync(join(tmpdir(), 'maxine-exports-'))
process.env.HEADLESS_PICK_FOLDERS = exports
process.env.HEADLESS_CLIPBOARD = `${PASTED}’`
const app = await launch()
const { cdp, evaluate } = app

const shot = (name) => shots && app.screenshot(join(shots, `${name}.png`))
const until = async (what, test, seconds = 30) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(50)) if (await test()) return
  await shot('timeout')
  throw new Error(`Timed out waiting for ${what}`)
}

// 0 is Prompts, 1 the second screen
const canvas = (i) => `document.querySelectorAll('canvas')[${i}]`
/** A number that changes with the picture, and how many pixels aren't black. */
const look = (i) =>
  evaluate(`(() => {
    const c = ${canvas(i)}
    const p = new Uint32Array(c.getContext('2d').getImageData(0, 0, c.width, c.height).data.buffer)
    let hash = 0, lit = 0
    for (const v of p) { hash = (hash * 31 + v) | 0; if (v & 0xffffff) lit++ }
    return { hash, lit }
  })()`)
const changes = async (what, i, act, seconds = 5) => {
  const before = (await look(i)).hash
  await act()
  await until(what, async () => (await look(i)).hash !== before, seconds)
}
/** Waits for a picture that has stopped changing. The text cursor doesn't blink. */
const settled = async (i, seconds = 40) => {
  let last = null
  let since = Date.now()
  await until('the picture to settle', async () => {
    const { hash } = await look(i)
    if (hash !== last) since = Date.now()
    last = hash
    return Date.now() - since > 1500
  }, seconds)
}

const at = (i, u, v) => evaluate(`(() => { const b = ${canvas(i)}.getBoundingClientRect(); return [b.left + b.width * ${u}, b.top + b.height * ${v}] })()`)
const mouse = (type, [x, y], options = {}) => cdp('Input.dispatchMouseEvent', { type, x, y, ...options })
const down = (point, button = 'left') => mouse('mousePressed', point, { button, buttons: button === 'left' ? 1 : 2, clickCount: 1 })
const up = (point, button = 'left') => mouse('mouseReleased', point, { button, buttons: 0, clickCount: 1 })

const MODIFIERS = { alt: 1, ctrl: 2, meta: 4, shift: 8 }
const keyDown = (key, code, modifiers = 0) => cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, modifiers })
const keyUp = (key, code, modifiers = 0) => cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers })
// No pause between, so this is quicker than any finger
const tap = async (key, code, modifiers) => {
  await keyDown(key, code, modifiers)
  await keyUp(key, code, modifiers)
}
const type = async (text) => {
  for (const c of text) await tap(c, `Key${c.toUpperCase()}`, c === c.toUpperCase() ? MODIFIERS.shift : 0)
}
const panel = async (label) => {
  const point = await evaluate(`(() => {
    const b = [...document.querySelectorAll('[class*="_key_"]')].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(label)}).getBoundingClientRect()
    return [b.left + b.width / 2, b.top + b.height / 2]
  })()`)
  await mouse('mouseMoved', point)
  await down(point)
  await up(point)
}
const lit = () => evaluate(`[...document.querySelectorAll('[class*="_lit_"]')].map((b) => b.getAttribute('aria-label'))`)
const label = (name) => evaluate(`[...document.querySelectorAll('[class*="_key_"]')].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(name)}).innerText.replace(/\\s+/g, ' ')`)
const log = () => evaluate(`[...document.querySelectorAll('[class*="logLine"]')].map((e) => e.textContent)`)
const draws = () => evaluate('window.draws.length')

try {
  await evaluate(`(() => {
    window.draws = []
    const real = CanvasRenderingContext2D.prototype.putImageData
    CanvasRenderingContext2D.prototype.putImageData = function (...args) {
      window.draws.push([this.canvas.width, performance.now()])
      return real.apply(this, args)
    }
  })()`)
  await app.click('Run emulator')
  await until('the tab to show', () => evaluate(`document.querySelectorAll('canvas').length === 2`))
  await until('the Loader', async () => (await look(0)).lit > 20000)
  await settled(0)
  await shot('loader')
  ok('Run shows the machine in the tab, and it boots to the Loader')

  // A click with no time between press and release, far from where the firmware's arrow is
  const compose = await at(0, 0.329, 0.378)
  await mouse('mouseMoved', compose)
  await down(compose)
  await up(compose)
  await until('Message Compose', async () => (await look(1)).lit > 1000)
  await settled(0)
  await settled(1)
  ok('a click as short as can be opens Message Compose')
  assert.equal(await evaluate(`getComputedStyle(${canvas(0)}).cursor`), 'none')
  await mouse('mouseMoved', await at(0, 0.5, 1.2))
  await until('the pointer to come back', () => evaluate(`getComputedStyle(${canvas(0)}).cursor !== 'none'`), 2)
  ok("the firmware's arrow takes over from the pointer on Prompts, and gives it back")

  const empty = (await look(1)).lit
  await changes('typing', 1, () => type('Maxine'))
  await settled(1)
  const typed = (await look(1)).lit
  assert.ok(typed > empty + 1500, `${typed - empty} pixels of text`)
  await changes('Backspace', 1, () => tap('Backspace', 'Backspace'))
  await settled(1)
  assert.ok((await look(1)).lit < typed)
  await changes('Return', 1, () => tap('Enter', 'Enter'))
  await settled(1)
  const line = (await look(1)).lit
  await changes('paste', 1, () => tap('v', 'KeyV', process.platform === 'darwin' ? MODIFIERS.meta : MODIFIERS.ctrl | MODIFIERS.shift))
  await settled(1)
  assert.ok((await look(1)).lit > line + 1500)
  await shot('typed')
  ok('typing, Backspace, Return and paste reach Color Edit')

  // The same cursor key moves differently with a shift held, so each ends up somewhere else
  await changes('a cursor key', 1, () => tap('ArrowLeft', 'ArrowLeft'))
  await settled(1)
  await keyDown('PageDown', 'PageDown')
  await until('SHIFT ROW to light', async () => (await lit()).includes('SHIFT ROW'), 2)
  await changes('SHIFT ROW with a cursor key', 1, () => tap('ArrowUp', 'ArrowUp'))
  await keyUp('PageDown', 'PageDown')
  await until('SHIFT ROW to go out', async () => !(await lit()).includes('SHIFT ROW'), 2)
  await panel('SHIFT PAGE')
  await until('SHIFT PAGE to latch', async () => (await lit()).includes('SHIFT PAGE'), 2)
  await panel('SHIFT PAGE')
  await until('SHIFT PAGE to clear', async () => !(await lit()).includes('SHIFT PAGE'), 2)
  await keyDown('End', 'End')
  await until('SHIFT PAGE to light', async () => (await lit()).includes('SHIFT PAGE'), 2)
  await evaluate(`window.dispatchEvent(new Event('blur'))`)
  await until('a held key to let go when the window loses focus', async () => !(await lit()).includes('SHIFT PAGE'), 2)
  await keyUp('End', 'End')
  ok('shifts hold from the keyboard, latch on the panel, and let go when the window loses focus')
  await settled(1)

  await panel('SECOND SCREEN')
  await until('Video', async () => (await label('SECOND SCREEN')) === 'VIDEO', 2)
  await tap('NumLock', 'NumLock')
  await until('Key', async () => (await label('SECOND SCREEN')) === 'KEY', 2)
  await shot('key')
  await panel('SECOND SCREEN')
  await until('Color Edit', async () => (await label('SECOND SCREEN')) === 'COLOR EDIT', 2)
  ok('SECOND SCREEN switches from the panel and the keyboard')

  await panel('EXPORT NATIVE')
  await until('the export', () => readdirSync(exports).length === 2, 5)
  assert.deepEqual(readdirSync(exports).sort(), ['key-0000.png', 'video-0000.png'])
  ok('EXPORT saves Video and Key to a folder the app asks for')

  // Both with the letter after CNTL and with CNTL held down
  await changes('Font Load', 0, async () => {
    await keyDown('Control', 'ControlLeft', MODIFIERS.ctrl)
    await tap('f', 'KeyF', MODIFIERS.ctrl)
    await keyUp('Control', 'ControlLeft')
  })
  await settled(0)
  await shot('font-load')
  await changes('Esc', 0, () => tap('Escape', 'Escape'))
  await settled(0)
  ok('CNTL held with a letter works, and Esc')

  // How closely the firmware's arrow follows, and how often the screen is drawn
  await mouse('mouseMoved', await at(0, 0.3, 0.8))
  await sleep(1000)
  const waits = []
  for (let i = 0; i < 20; i++) {
    const to = await at(0, 0.35 - (i % 2) * 0.05, 0.8)
    await evaluate(`window.draws.length = 0; window.moved = 0; addEventListener('pointermove', () => (window.moved = performance.now()), { once: true, capture: true })`)
    await mouse('mouseMoved', to)
    await until('the arrow to move', async () => (await draws()) > 0, 2)
    waits.push(await evaluate('window.draws[0][1] - window.moved'))
    await sleep(200)
  }
  waits.sort((a, b) => a - b)
  ok(`the arrow's first move is drawn ${waits[10].toFixed(0)} ms after the pointer's (worst ${waits.at(-1).toFixed(0)} ms)`)
  assert.ok(waits[10] < 120)

  // Image Tools' Paint, where the pointer is the tablet's pen
  const tools = async () => {
    await tap('Control', 'ControlLeft')
    await tap('g', 'KeyG')
  }
  await changes('Image Tools', 0, tools, 15)
  await settled(0)
  await shot('image-tools')
  await tap('F2', 'F2')
  await sleep(6000)
  await mouse('mouseMoved', await at(1, 0.3, 0.6))
  await sleep(1000)
  await shot('paint')
  const before = (await look(1)).lit
  await down(await at(1, 0.3, 0.6))
  await evaluate('window.draws.length = 0')
  const started = Date.now()
  for (let i = 0; i <= 120; i++) {
    const [x, y] = await at(1, 0.3 + (i / 120) * 0.4, 0.6 + Math.sin(i / 10) * 0.1)
    await mouse('mouseMoved', [x, y], { button: 'left', buttons: 1 })
    await sleep(15)
  }
  const seconds = (Date.now() - started) / 1000
  const painted = await evaluate('window.draws.filter(([width]) => width === 720).length')
  await up(await at(1, 0.7, 0.6))
  await sleep(1000)
  await shot('painted')
  assert.ok((await look(1)).lit > before + 300, `${(await look(1)).lit - before} pixels painted`)
  ok(`a drag paints a stroke in Image Tools, and Color Edit is drawn ${(painted / seconds).toFixed(1)} times a second`)

  // Nothing is sent for a tab nobody can see, and it catches up when it comes back
  await app.click('Convert')
  await sleep(500)
  await evaluate('window.draws.length = 0')
  await evaluate(`window.maxine.machineInput({ kind: 'key', index: 75, down: true })`)
  await evaluate(`window.maxine.machineInput({ kind: 'key', index: 75, down: false })`)
  await sleep(2000)
  assert.equal(await draws(), 0)
  await app.click('MAXINE!')
  await until('both screens again', async () => (await draws()) >= 2, 3)
  await until('the change made meanwhile', async () => (await label('SECOND SCREEN')) === 'VIDEO', 2)
  ok('a hidden tab gets no pictures, and the current ones when it shows again')

  await app.click('Emulator')
  await app.click('Stop emulator')
  await until('the emulator to stop', async () => (await log()).at(-1) === 'Stopped.', 15)
  await app.click('Run emulator')
  await until('the Loader again', async () => (await look(0).catch(() => ({ lit: 0 }))).lit > 20000)
  assert.equal(await label('SECOND SCREEN'), 'COLOR EDIT')
  ok('it stops cleanly and runs again')

  await app.click('Emulator')
  await app.click('Stop emulator')
  await until('the emulator to stop', async () => (await log()).at(-1) === 'Stopped.', 15)
  await app.click('Show in the MAXINE! tab')
  await app.click('MAXINE!')
  assert.match(await evaluate(`document.querySelector('[class*="stopped"]').innerText`), /opens in its own window/)
  ok('with the setting off, the tab says where the machine will be')
} finally {
  await app.close()
  rmSync(exports, { recursive: true, force: true })
}
