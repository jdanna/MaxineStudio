#!/bin/bash
# Sets up Linux (Debian or Ubuntu) to develop MAXINE! Studio, from a clone of this repo:
#   - the build tools from apt, the same list as the Linux CI job, and Node from NodeSource if Node is missing or too old
#   - the app's packages (npm ci)
#   - Python for the font converter in .venv, from the pinned python-build-standalone (npm run download-python) on x64,
#     with resources/requirements-prod.txt
#   - the emulator in emulator/mame (npm run build:emulator; the first build takes a long time)
#   - ffmpeg for captures in build-ffmpeg/linux-<arch> (npm run build:ffmpeg)
# Run it again at any time. It skips what is already done. It asks for your password for apt.
#
#   npm run setup            (or, with no Node yet: scripts/setup/linux.sh)
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT"
NODE_MIN=22
NODE_INSTALL=24

step() { printf '\n==> %s\n' "$*"; }
node_ok() { command -v node >/dev/null && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge "$NODE_MIN" ]; }
SUDO=
[ "$(id -u)" -eq 0 ] || SUDO=sudo

if ! command -v apt-get >/dev/null; then
  echo "This script uses apt-get (Debian or Ubuntu). On another system, install the packages listed below by hand." >&2
  exit 1
fi

step "Build tools"
$SUDO apt-get update
$SUDO apt-get install -y --no-install-recommends \
  build-essential git curl ca-certificates python3 python3-venv nasm \
  libfontconfig-dev libgl-dev libpcap-dev libsdl2-dev libsdl2-ttf-dev libx11-dev libxext-dev libxi-dev libxinerama-dev

step "Node $NODE_MIN or newer"
if ! node_ok; then
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_INSTALL}.x" | $SUDO -E bash -
  $SUDO apt-get install -y nodejs
fi
echo "node $(node --version), npm $(npm --version)"

step "App packages (node_modules)"
npm ci

step "Python for the font converter (.venv)"
# python-build-standalone is pinned for x64 only. Another architecture uses the system's Python.
if [ "$(uname -m)" = x86_64 ]; then
  npm run download-python
  PYTHON=resources/python/linux-x64/python/bin/python3
else
  PYTHON=python3
fi
[ -x .venv/bin/python ] || "$PYTHON" -m venv .venv
# Python 3.13 and newer write this file; an older system Python does not
[ -f .venv/.gitignore ] || echo '*' > .venv/.gitignore
.venv/bin/python -m pip install --upgrade pip
.venv/bin/python -m pip install -r resources/requirements-prod.txt

step "Emulator (emulator/mame)"
npm run build:emulator

step "ffmpeg for captures (build-ffmpeg)"
npm run build:ffmpeg

cat <<'EOF'

==> Done. Start the app from the source:

  source .venv/bin/activate     # the app runs python3 from PATH
  npm run dev

Optional:
  - Network to the emulated MAXINE, once after each reboot: sudo emulator/net-up.sh
  - The DeckLink output needs Blackmagic Desktop Video.
  - Docker, to build the emulators for packages (npm run vendor; npm run vendor -- win32 x64).
EOF
