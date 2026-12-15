# Sets up Windows 10 or 11 (x64) to develop MAXINE! Studio, from a clone of this repo:
#   - Git, Node and Docker Desktop from winget
#   - the app's packages (npm ci)
#   - Python for the font converter in .venv, from the pinned python-build-standalone (scripts/download-python.mjs),
#     with resources\requirements-prod.txt
#   - the emulator in emulator\mame\maxine.exe and ffmpeg in build-ffmpeg\win32-x64, cross-compiled with mingw in
#     Docker (emulator\Dockerfile.windows), as a Mac or Linux builds them for the Windows package
# Run it again at any time. It skips what is already done. The first emulator build takes a long time, and longer
# than on a Mac or Linux, because Docker reaches the Windows folder through WSL.
#
#   npm.cmd run setup
#   or, with no Node yet: powershell -ExecutionPolicy Bypass -File scripts\setup\windows.ps1

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $Root

$NodeMin = 22
$Image = 'maxine-emulator-build-windows'

function Step([string]$Text) { Write-Host ''; Write-Host "==> $Text" -ForegroundColor Cyan }
function Check([string]$What) { if ($LASTEXITCODE -ne 0) { throw "$What failed (exit code $LASTEXITCODE)" } }
function Have([string]$Command) { [bool](Get-Command $Command -ErrorAction SilentlyContinue) }
function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}
function Node-Ok {
  if (-not (Have 'node')) { return $false }
  return ([int](& node -p "process.versions.node.split('.')[0]")) -ge $NodeMin
}
function Winget-Install([string]$Id) {
  winget install --exact --id $Id --silent --accept-source-agreements --accept-package-agreements
  # -1978335189: already installed, and no newer version
  if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne -1978335189) { throw "winget install $Id failed (exit code $LASTEXITCODE)" }
  Refresh-Path
}
# The OS type of Docker's containers ('linux' is the one that works), or nothing if Docker is not running
function Docker-OSType {
  if (-not (Have 'docker')) { return '' }
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue' # Windows PowerShell 5.1 stops on a native program's stderr when it is redirected
  try { $os = & docker info --format '{{.OSType}}' 2>$null } finally { $ErrorActionPreference = $previous }
  if ($LASTEXITCODE -ne 0) { return '' }
  return "$os".Trim()
}
function Docker-Run([string]$Script) {
  docker run --rm -e HOME=/tmp -e MAXINE_TARGET=windows -e MAXINE_MAME_DIR=/src/emulator/mame `
    -v "${Root}:/src" -w /src $Image sh $Script
  Check $Script
}

Step 'winget'
if (-not (Have 'winget')) { throw 'winget is missing. Install App Installer from the Microsoft Store, then run this script again.' }

Step 'Git'
if (-not (Have 'git')) { Winget-Install 'Git.Git' }
git --version

Step "Node $NodeMin or newer"
if (-not (Node-Ok)) { Winget-Install 'OpenJS.NodeJS.LTS' }
if (-not (Node-Ok)) { throw "Node $NodeMin or newer is still missing. Open a new PowerShell window and run this script again." }
Write-Host "node $(node --version)"

Step 'Line endings'
# The emulator's shell scripts run in Linux containers and fail with CRLF. A clone made with core.autocrlf=true has them.
if ((git ls-files --eol -- emulator/build.sh) -match 'w/crlf') {
  if (git status --porcelain) {
    throw 'This clone has CRLF line endings and uncommitted changes. Commit or stash them, then run this script again.'
  }
  git config core.autocrlf false
  git rm -r -q --cached .
  Check 'git rm --cached'
  git reset -q --hard
  Check 'git reset'
  Write-Host 'Checked out the files again with LF line endings.'
} else {
  Write-Host 'LF line endings: good'
}

Step 'App packages (node_modules)'
npm.cmd ci
Check 'npm ci'

Step 'Python for the font converter (.venv)'
node scripts/download-python.mjs win32 x64
Check 'download-python'
if (-not (Test-Path '.venv\Scripts\python.exe')) {
  & 'resources\python\win32-x64\python\python.exe' -m venv .venv
  Check 'python -m venv'
}
& '.venv\Scripts\python.exe' -m pip install --upgrade pip
Check 'pip install --upgrade pip'
& '.venv\Scripts\python.exe' -m pip install -r resources\requirements-prod.txt
Check 'pip install'

Step 'Docker Desktop'
$os = Docker-OSType
if (-not $os) {
  if (-not (Have 'docker')) { Winget-Install 'Docker.DockerDesktop' }
  throw 'Docker is not running. Start Docker Desktop (it can ask for WSL and a restart), wait until it says it is running, then run this script again.'
}
if ($os -ne 'linux') { throw "Docker runs $os containers. In Docker Desktop, switch to Linux containers, then run this script again." }
Write-Host 'Docker runs Linux containers: good'

Step 'Emulator (emulator\mame\maxine.exe)'
docker build -t $Image -f emulator\Dockerfile.windows emulator
Check 'docker build'
Docker-Run 'emulator/build.sh'
# The cross-compiled build is sdlmaxine.exe. A checkout's app looks for maxine.exe beside MAME's plugins.
Copy-Item -Force 'emulator\mame\sdlmaxine.exe' 'emulator\mame\maxine.exe'

Step 'ffmpeg for captures (build-ffmpeg\win32-x64)'
Docker-Run 'scripts/build-ffmpeg.sh'

Write-Host @'

==> Done. Start the app from the source, in PowerShell:

  $env:Path = "$PWD\.venv\Scripts;$env:Path"   # the app runs python from PATH
  npm.cmd run dev

Optional:
  - Network to the emulated MAXINE: install TAP-Windows with its default options (see emulator\README.md),
    then press Start network in the app.
  - The DeckLink output needs Blackmagic Desktop Video.
'@
