#!/bin/bash
# Sets up an Apple Silicon Mac to develop MAXINE! Studio, from a clone of this repo:
#   - Xcode command line tools, Homebrew, SDL2 and nasm
#   - the app's packages (npm ci)
#   - Python for the font converter in .venv, from the pinned python-build-standalone (npm run download-python),
#     with resources/requirements-prod.txt
#   - the emulator in emulator/mame (npm run build:emulator; the first build takes a long time)
#   - ffmpeg for captures in build-ffmpeg/darwin-arm64 (npm run build:ffmpeg)
# Run it again at any time. It skips what is already done.
#
#   npm run setup            (or, with no Node yet: scripts/setup/mac.sh)
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT"
NODE_MIN=22

step() { printf '\n==> %s\n' "$*"; }
node_ok() { command -v node >/dev/null && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge "$NODE_MIN" ]; }
brew_env() {
  for brew in /opt/homebrew/bin/brew /usr/local/bin/brew; do
    if [ -x "$brew" ]; then eval "$("$brew" shellenv)"; return 0; fi
  done
  return 1
}

if [ "$(uname -m)" != arm64 ]; then
  echo "MAXINE! Studio builds on Apple Silicon Macs only." >&2
  exit 1
fi

step "Xcode command line tools"
if ! xcode-select -p >/dev/null 2>&1; then
  xcode-select --install || true
  echo "Finish the install in the window that opened, then run this script again."
  exit 1
fi

step "Homebrew"
if ! brew_env; then
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
  brew_env
fi

step "Build tools: SDL2, nasm, python"
# SDL2: the emulator. nasm: ffmpeg. python: MAME's build scripts.
brew install sdl2 nasm python

step "Node $NODE_MIN or newer"
if ! node_ok; then brew install node; fi
echo "node $(node --version), npm $(npm --version)"

step "App packages (node_modules)"
npm ci

step "Python for the font converter (.venv)"
npm run download-python
[ -x .venv/bin/python ] || resources/python/darwin-arm64/python/bin/python3 -m venv .venv
.venv/bin/python -m pip install --upgrade pip
.venv/bin/python -m pip install -r resources/requirements-prod.txt

step "Emulator (emulator/mame)"
npm run build:emulator

step "ffmpeg for captures (build-ffmpeg/darwin-arm64)"
npm run build:ffmpeg

cat <<'EOF'

==> Done. Start the app from the source:

  source .venv/bin/activate     # the app runs python3 from PATH
  npm run dev

Optional:
  - Network to the emulated MAXINE, once after each reboot: sudo emulator/net-up.sh
  - The DeckLink output needs Blackmagic Desktop Video.
  - Docker Desktop, to build the Linux and Windows emulators for packages (npm run vendor -- linux x64).
EOF
