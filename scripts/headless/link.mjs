#!/usr/bin/env node
// Checks the link to other programs: runs the built app and its emulator with no window, reads the live feed
// as the BVE-9100 emulator would, and fires GPIs at it over UDP. Takes about a minute. See docs/live-link.md.
//
//   npm run test:link

import assert from 'node:assert/strict'
import { createSocket } from 'node:dgram'
import { request } from 'node:http'
import { launch } from './driver.mjs'

const PORT = 49101
const GPI_PORT = 49100
const HEADER_BYTES = 48
const PIXEL_BYTES = 720 * 486 * 4
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const get = (path, headers = {}) =>
  new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: PORT, path, headers }, (res) => resolve({ req, res }))
    req.on('error', reject)
    req.end()
  })

/** Reads /video and keeps each frame's header. */
async function read() {
  const { req, res } = await get('/video')
  assert.equal(res.statusCode, 200)
  const frames = []
  let parts = []
  let have = 0
  const feed = { frames, closed: false, stop: () => req.destroy() }
  res.on('data', (chunk) => {
    parts.push(chunk)
    have += chunk.length
    if (have < HEADER_BYTES + PIXEL_BYTES) return
    const all = Buffer.concat(parts)
    let at = 0
    for (; at + HEADER_BYTES + PIXEL_BYTES <= all.length; at += HEADER_BYTES + PIXEL_BYTES) {
      assert.equal(all.toString('latin1', at, at + 4), 'MXVF')
      assert.equal(all.readUInt16LE(at + 6), HEADER_BYTES)
      assert.equal(all.readUInt32LE(at + 8), PIXEL_BYTES)
      frames.push({
        closed: all[at + 16],
        closures: all.readUInt32LE(at + 20),
        number: Number(all.readBigUInt64LE(at + 24)),
        machine: Number(all.readBigUInt64LE(at + 32)) / 1000,
        sampled: Number(all.readBigUInt64LE(at + 40)) / 1000,
        arrived: performance.timeOrigin + performance.now()
      })
    }
    parts = [all.subarray(at)]
    have = all.length - at
  })
  res.on('close', () => (feed.closed = true))
  res.on('error', () => {})
  return feed
}

const until = async (what, test, seconds = 30) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(50)) if (await test()) return
  throw new Error(`Timed out waiting for ${what}`)
}
const gaps = (frames) => frames.slice(1).reduce((sum, f, i) => sum + (f.number - frames[i].number - 1), 0)
const ok = (text) => console.log(`ok  ${text}`)

process.env.MAXINE_EMULATOR_ARGS = '-video none -mouseprovider none -keyboardprovider none'
process.env.SDL_VIDEODRIVER = 'dummy'
const app = await launch()
const socket = createSocket('udp4')
const gpi = (text) => new Promise((r) => socket.send(text, GPI_PORT, '127.0.0.1', r))
try {
  await until('the feed', () => get('/status').then(() => true, () => false))
  const status = async () => {
    const { res } = await get('/status')
    let text = ''
    for await (const chunk of res) text += chunk
    return JSON.parse(text)
  }
  assert.equal((await status()).running, false)
  ok('/status answers before the emulator runs')

  const code = async (headers) => {
    const { req, res } = await get('/status', headers)
    req.destroy()
    return res.statusCode
  }
  assert.equal(await code({ Origin: 'https://example.com' }), 403)
  assert.equal(await code({ Origin: 'null' }), 403)
  assert.equal(await code({ 'Sec-Fetch-Site': 'cross-site' }), 403)
  assert.equal(await code({ Host: 'example.com:49101' }), 403)
  assert.equal(await code({ Origin: 'http://127.0.0.1:8090' }), 200)
  ok('websites are refused, and pages on this computer are not')

  const feed = await read()
  await app.click('Run emulator')
  await until('the first frames', () => feed.frames.length > 60)
  assert.equal((await status()).running, true)
  ok('a reader that was waiting gets frames when the emulator starts')

  await sleep(15000) // the firmware boots
  let from = feed.frames.length
  await sleep(10000)
  let some = feed.frames.slice(from)
  const rate = ((some.length - 1) * 1000) / (some.at(-1).arrived - some[0].arrived)
  const late = some.map((f) => f.arrived - f.sampled).sort((a, b) => a - b)
  assert.equal(gaps(some), 0)
  assert.ok(Math.abs(rate - 29.97) < 0.5, `${rate} frames a second`)
  ok(`${some.length} frames in order, ${rate.toFixed(2)} a second, read ${late[late.length >> 1].toFixed(1)} ms after they were sampled (worst ${late.at(-1).toFixed(1)})`)

  const { req: slow, res: stuck } = await get('/video')
  stuck.pause()
  from = feed.frames.length
  await sleep(5000)
  some = feed.frames.slice(from)
  assert.equal(gaps(some), 0)
  assert.ok(some.length > 140, `${some.length} frames in 5 s`)
  slow.destroy()
  ok('a reader that stops reading doesn\'t hold up another')

  const before = feed.frames.at(-1).closures
  from = feed.frames.length
  await gpi('gpi 4\ngpi 4\ngpi 1')
  await gpi('gpi 2\n')
  await sleep(1500)
  some = feed.frames.slice(from)
  assert.equal(some.at(-1).closures - before, 4)
  assert.equal(some.reduce((seen, f) => seen | f.closed, 0), 0b1011)
  assert.equal(some.at(-1).closed, 0)
  await gpi('gpi 8 on')
  await until('GPI 8 to close', () => feed.frames.at(-1).closed === 0x80, 2)
  await gpi('gpi 8 off')
  await until('GPI 8 to open', () => feed.frames.at(-1).closed === 0, 2)
  ok('GPIs that come together all close, and show in the frames')

  await app.click('Stop emulator')
  await until('the emulator to stop', async () => !(await status()).running)
  from = feed.frames.length
  await app.click('Run emulator')
  await until('frames after a restart', () => feed.frames.length > from + 30)
  assert.ok(feed.frames[from].number < feed.frames[from - 1].number)
  assert.equal(feed.closed, false)
  ok('the same reader carries on after the emulator restarts')

  feed.stop()
  await until('the reader to go', async () => (await status()).readers === 0)
  const again = await read()
  await until('frames for a new reader', () => again.frames.length > 30)
  await app.evaluate(`(() => {
    const select = [...document.querySelectorAll('label')].find((l) => l.textContent.startsWith('For other apps')).querySelector('select')
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'off')
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  await until('the feed to close', () => again.closed)
  await assert.rejects(get('/status'))
  ok('turning the feed off closes it')

  await app.click('Run when the app opens')
  await app.click('Stop emulator')
  const button = (text) => app.evaluate(`[...document.querySelectorAll('button')].some((b) => b.textContent === ${JSON.stringify(text)})`).catch(() => false)
  await until('the emulator to stop', () => button('Run emulator'))
  await sleep(1000) // settings save after a moment
  await app.cdp('Page.reload')
  await until('the emulator to run by itself', () => button('Stop emulator'))
  ok('the emulator runs when the app opens, if asked to')
} finally {
  socket.close()
  await app.close()
}
