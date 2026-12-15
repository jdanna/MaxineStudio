const path = require('path')
const fs = require('fs')

// On Linux the Electron binary becomes <name>-bin, and <name> is a shell script that starts it. An AppImage can't have
// a setuid chrome-sandbox, so inside one ($APPIMAGE is set) the script adds --no-sandbox. The deb keeps the sandbox:
// its install script makes chrome-sandbox setuid where needed, and build/apparmor-profile.tpl names <name>-bin.
// The deb starts the script through a link in /usr/bin, so it finds its folder with readlink.
exports.default = async function(context) {
  if (context.electronPlatformName !== 'linux') return

  const appOutDir = context.appOutDir
  const name = context.packager.executableName
  const binPath = path.join(appOutDir, name)
  const realBinPath = path.join(appOutDir, `${name}-bin`)

  fs.renameSync(binPath, realBinPath)

  const wrapper = `#!/bin/sh
here=$(dirname "$(readlink -f "$0")")
if [ -n "$APPIMAGE" ]; then
  exec "$here/${name}-bin" --no-sandbox "$@"
fi
exec "$here/${name}-bin" "$@"
`
  fs.writeFileSync(binPath, wrapper, { mode: 0o755 })
}
