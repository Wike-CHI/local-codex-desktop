$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$env:PYTHONUTF8 = '1'
$env:PYTHONIOENCODING = 'utf-8'
$env:PIP_PROGRESS_BAR = 'off'

if ($env:OS -ne 'Windows_NT') { throw 'This desktop setup currently supports Windows only.' }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Install Node.js 22.13 or later first (23.x requires 23.4 or later).' }
if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) { throw 'npm is required.' }
if (-not (Get-Command py -ErrorAction SilentlyContinue)) { throw 'Install Python 3.12 or later and the Windows Python launcher first.' }
function Test-SupportedNode([string]$version) {
  if ($version -notmatch '^v?(\d+)\.(\d+)\.\d+$') { return $false }
  $major = [int]$Matches[1]; $minor = [int]$Matches[2]
  return ($major -ge 24 -or ($major -eq 23 -and $minor -ge 4) -or ($major -eq 22 -and $minor -ge 13))
}
$nodeVersion = (& node --version).Trim()
if ($LASTEXITCODE -ne 0 -or -not (Test-SupportedNode $nodeVersion)) { throw 'Node.js 22.13 or later is required (23.x requires 23.4 or later).' }
& py -3 -c 'import sys; sys.exit(0 if sys.version_info >= (3,12) else 1)'
if ($LASTEXITCODE -ne 0) { throw 'Python 3.12 or later is required.' }

if (-not $env:LOCALAPPDATA) { throw 'LOCALAPPDATA is required for the Python runtime.' }
$runtime = (& node -p "require('./src/runtime-paths.cjs').runtimeRoot()").Trim()
if ($LASTEXITCODE -ne 0 -or -not $runtime) { throw 'Determining the runtime path failed.' }
$venv = Join-Path $runtime 'max-agent-venv'
$electron = Join-Path $runtime 'electron-45.4.1'

function Install-ElectronRuntime([string]$source, [string]$destination) {
  if (-not (Test-Path -LiteralPath (Join-Path $source 'electron.exe') -PathType Leaf)) { throw 'The source Electron runtime is incomplete.' }
  if (-not (Test-Path -LiteralPath $destination)) {
    Copy-Item -LiteralPath $source -Destination $destination -Recurse
  }
  if (-not (Test-Path -LiteralPath $destination -PathType Container)) { throw 'The Electron runtime path is not a directory.' }
  $sourceFiles = @(Get-ChildItem -LiteralPath $source -Recurse -File -Force)
  $targetFiles = @(Get-ChildItem -LiteralPath $destination -Recurse -File -Force)
  if ($sourceFiles.Count -ne $targetFiles.Count) { throw 'The Electron runtime is incomplete or unexpected; inspect it and remove it manually before rerunning setup.' }
  foreach ($file in $sourceFiles) {
    $relative = $file.FullName.Substring($source.TrimEnd('\', '/').Length).TrimStart('\', '/')
    $target = Join-Path $destination $relative
    if (-not (Test-Path -LiteralPath $target -PathType Leaf) -or
        (Get-Item -LiteralPath $target).Length -ne $file.Length -or
        (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash) {
      throw 'The Electron runtime is incomplete or differs from the installed distribution; inspect it and remove it manually before rerunning setup.'
    }
  }
}

function Enter-SetupLock([string]$lockFile) {
  try { return [System.IO.File]::Open($lockFile, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None) }
  catch { throw 'Another setup may be running or a previous setup left a lock; verify no setup is running before removing setup.lock manually.' }
}

function Assert-FreshInstall([string]$modules, [string]$electron, [string]$venv, [string]$marker) {
  foreach ($target in @($modules, $electron, $venv, $marker)) {
    if (Test-Path -LiteralPath $target) {
      throw 'Setup only installs into a fresh checkout and runtime. An installation or an interrupted setup already exists; close the application, inspect it, and use a new checkout or manually recover it before retrying.'
    }
  }
}

New-Item -ItemType Directory -Path $runtime -Force | Out-Null
$lockFile = Join-Path $runtime 'setup.lock'
$setupLock = Enter-SetupLock $lockFile
try {
Assert-FreshInstall (Join-Path $PSScriptRoot 'node_modules') $electron $venv (Join-Path $runtime 'installation-complete.json')
& npm.cmd ci
if ($LASTEXITCODE -ne 0) { throw 'npm ci failed.' }
if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'node_modules\electron\dist\electron.exe'))) {
  & node (Join-Path $PSScriptRoot 'node_modules\electron\install.js')
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'node_modules\electron\dist\electron.exe'))) { throw 'Installing the Electron runtime failed.' }
}
Install-ElectronRuntime (Join-Path $PSScriptRoot 'node_modules\electron\dist') $electron
& icacls.exe $electron /grant '*S-1-15-2-1:(OI)(CI)(RX)' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Granting the Electron sandbox read access to its dedicated runtime failed.' }
# The copied runtime files can retain non-inheriting ACLs. Electron checks
# icudtl.dat itself, so also grant read/execute to existing files and folders.
& icacls.exe $electron /grant '*S-1-15-2-1:(RX)' /T /C /Q | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Granting the Electron sandbox access to existing runtime files failed.' }
& py -3 -m venv $venv
if ($LASTEXITCODE -ne 0) { throw 'Creating the Python virtual environment failed.' }
$python = Join-Path $venv 'Scripts\python.exe'
& $python -m pip install -r (Join-Path $PSScriptRoot 'vendor\max-agent\desktop-requirements.lock')
if ($LASTEXITCODE -ne 0) { throw 'Installing the locked Python dependencies failed.' }
& node (Join-Path $PSScriptRoot 'src\install-marker.cjs') --write
if ($LASTEXITCODE -ne 0) { throw 'Creating the installation completion marker failed.' }
Write-Host 'Setup complete. Run 启动本地工作台.cmd or npm start.'
}
finally {
  $setupLock.Dispose()
  Remove-Item -LiteralPath $lockFile -ErrorAction Stop
}
