#!/usr/bin/env node
/**
 * Puts what a package needs beside the app, for this system or the one given: the Python interpreter in
 * resources/python/<platform>-<arch>/, its packages, and the emulator with ffmpeg in resources/emulator/<platform>-<arch>/.
 * electron-builder copies both in. `npm run vendor` runs it.
 *
 *   node scripts/vendor.mjs                 # this system
 *   node scripts/vendor.mjs win32 x64       # darwin arm64 | win32 x64 | linux x64
 *
 * vendor-emulator.mjs builds the emulator and ffmpeg if they aren't built yet. Read it for where each system builds.
 */

import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const [platform = process.platform, arch = process.arch] = process.argv.slice(2)

for (const script of ['download-python.mjs', 'vendor-python-packages.mjs', 'vendor-emulator.mjs']) {
  execFileSync(process.execPath, [join(SCRIPTS, script), platform, arch], { stdio: 'inherit' })
}
