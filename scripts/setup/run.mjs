#!/usr/bin/env node
// npm run setup: runs the setup script for this system (mac.sh, linux.sh or windows.ps1 in this folder).
// On a computer with no Node yet, run that script directly: it installs Node too.
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const commands = {
  darwin: ['bash', [join(HERE, 'mac.sh')]],
  linux: ['bash', [join(HERE, 'linux.sh')]],
  win32: ['powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(HERE, 'windows.ps1')]]
}
const command = commands[process.platform]
if (!command) {
  console.error(`There is no setup script for ${process.platform}.`)
  process.exit(1)
}
const result = spawnSync(command[0], command[1], { stdio: 'inherit' })
if (result.error) {
  console.error(result.error.message)
  process.exit(1)
}
process.exit(result.status ?? 1)
