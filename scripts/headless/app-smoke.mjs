#!/usr/bin/env node
// Starts a packaged app with a new profile, converts a font through its Python, runs the emulator in the MAXINE! tab
// until the Loader shows, takes a picture and quits it:
//
//   node scripts/headless/app-smoke.mjs [<the app's program> <picture.png>]
//
// With no arguments it starts this system's package in dist/ and writes dist/<mac|windows|linux>.png.
// Its window is a real one. For a machine nobody is at (.github/workflows/package.yml), and `npm run test:package`.
// Twin: scripts/headless/app-smoke.mjs in https://github.com/jdanna/BVE9100. The two check different apps.

import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launch } from './driver.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const DIST = join(ROOT, 'dist')
const OS = { darwin: 'mac', win32: 'windows', linux: 'linux' }[process.platform]
const LAUNCH_TIMEOUT_MS = 90000
const LOADER_TIMEOUT_S = 240
const QUIT_TIMEOUT_MS = 60000
// The Loader screen lights this many Prompts pixels or more (scripts/headless/tab.mjs)
const LOADER_PIXELS = 20000
// Fonts that every runner has one of, with all of ASCII. Any other font is the fallback.
const FONTS = /^(Arial|DejaVu Sans|Helvetica|Liberation Sans|Noto Sans)( Bold)?$/i

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ok = (text) => console.log(`ok  ${text}`)

/** The newest file in dist/ for this system, as electron-builder names it. */
function findPackage() {
  const newest = (names) => names.map((name) => join(DIST, name)).filter(existsSync).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]
  const found = {
    mac: () => newest(['mac-arm64/MAXINE Studio.app/Contents/MacOS/MAXINE Studio']),
    windows: () => newest(['win-unpacked/MaxineStudio.exe']),
    linux: () => newest(readdirSync(DIST).filter((name) => name.endsWith('.AppImage')))
  }[OS]()
  if (!found) throw new Error(`No package for this system in ${DIST}. Run npm run package first.`)
  return found
}

const [program = findPackage(), picture = join(DIST, `${OS}.png`)] = process.argv.slice(2)
console.log(`Starting ${program}`)
mkdirSync(dirname(resolve(picture)), { recursive: true })

// Folder names can have spaces and any letter, so the profile has both
const app = await launch({ binary: program, profileName: 'maxine studio ü-', keepProfile: true, timeout: LAUNCH_TIMEOUT_MS })
const { evaluate } = app
let failed = null
let exited = false
app.exited.then((code) => {
  exited = true
  console.log(`the app exited (${code})`)
})

async function until(what, seconds, check) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end && !exited; await sleep(250)) {
    const found = await Promise.resolve().then(check).catch(() => null)
    if (found) return found
  }
  throw new Error(`${what}: not within ${seconds} s`)
}

try {
  ok(`the window shows (${await evaluate('document.title')})`)

  // Python: the bundled interpreter with numpy, Pillow and fontTools converts a system font
  const fonts = await evaluate('window.maxine.systemFonts()')
  const font = fonts.find((f) => FONTS.test(f.name) && /\.(ttf|otf)$/i.test(f.path)) ?? fonts.find((f) => /\.(ttf|otf)$/i.test(f.path))
  if (!font) throw new Error(`No font to convert among ${fonts.length}`)
  // Converted fonts go to the system's temp folder, so the test takes a code nobody uses there, and deletes its font
  const used = new Set((await evaluate('window.maxine.outputs()')).files.map((f) => f.file))
  const code = ['9990', '9991', '9992', '9993', '9994', '9995', '9996', '9997', '9998', '9999'].find((c) => !used.has(`.${c}`))
  if (!code) throw new Error('Fonts .9990 to .9999 all exist in the temp folder')
  const settings = { scanlines: 46, code, masterId: code, edge: 'border', lines: 3, aspect: 1.17, spacing: 0.95, kern: true, master: false }
  const preview = await evaluate(`window.maxine.sourcePreview(${JSON.stringify({ ttf: font.path, index: font.index, ...settings })})`)
  if (!preview.image.startsWith('data:image/png') || preview.ascii === 0) throw new Error(`No preview of ${font.name}: ${preview.ascii} ASCII characters`)
  await evaluate(`window.maxine.convert(${JSON.stringify({ ttf: font.path, index: font.index, name: font.name, ...settings, batchAbove: 0, batchBelow: 0, batchStep: 4 })})`)
  const converted = (await evaluate('window.maxine.outputs()')).files.find((f) => f.file === `.${code}`)
  await evaluate(`window.maxine.deleteFont('.${code}')`)
  if (!converted?.glyphs) throw new Error(`The conversion of ${font.name} wrote no font: ${JSON.stringify(converted)}`)
  ok(`Python converts ${font.name} to .${code} (${converted.glyphs} glyphs, ${preview.ascii} of 94 ASCII)`)

  // The emulator and its ffmpeg are in the package
  const { emulator } = await evaluate('window.maxine.loadSettings()')
  const status = await evaluate(`window.maxine.emulatorStatus(${JSON.stringify(emulator)})`)
  for (const problem of [status.missing, status.captureMissing, status.imageFound ? null : `no disk image at ${status.image}`]) {
    if (problem) throw new Error(problem)
  }
  ok('the emulator, its ffmpeg and its disk image are in the package')

  await app.click('Run emulator')
  await until('the MAXINE! tab', 30, () => evaluate(`document.querySelectorAll('canvas').length === 2`))
  const lit = () =>
    evaluate(`(() => {
      const c = document.querySelectorAll('canvas')[0]
      const p = new Uint32Array(c.getContext('2d').getImageData(0, 0, c.width, c.height).data.buffer)
      let lit = 0
      for (const v of p) if (v & 0xffffff) lit++
      return lit
    })()`)
  await until('the Loader', LOADER_TIMEOUT_S, async () => (await lit()) > LOADER_PIXELS)
  await sleep(3000) // the rest of the screen
  ok('the emulator boots to the Loader in the MAXINE! tab')

  await app.screenshot(picture)
  ok(`picture ${picture}`)

  // Quitting waits for the emulator, which saves its NVRAM as it exits
  void evaluate('window.close()').catch(() => {})
  await Promise.race([app.exited, sleep(QUIT_TIMEOUT_MS)])
  if (!exited) throw new Error('The app did not quit')
  if (!existsSync(join(app.profile, 'emulator', 'nvram', 'maxine', 'nvram'))) throw new Error('The emulator did not save its NVRAM')
  ok('the app quits, and the emulator saves its NVRAM first')
} catch (err) {
  failed = err
  console.error(`stderr of the app:\n${app.stderr()}`)
  await app.screenshot(picture.replace(/\.png$/, '-failed.png')).catch(() => {})
} finally {
  if (!exited) await app.close()
  await sleep(500)
  rmSync(app.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
if (failed) {
  console.error(failed)
  process.exit(1)
}
console.log('ok')
process.exit()
