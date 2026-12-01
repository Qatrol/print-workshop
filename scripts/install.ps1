# PrintWeb installer: copy the project, install dependencies, set up autostart.
# Run from an elevated PowerShell in the repository folder:
#   powershell -ExecutionPolicy Bypass -File scripts\install.ps1 -TargetDir C:\PrintWeb
# Rerun it to update an existing install: the running service is stopped first.
# ASCII-only on purpose: Windows PowerShell 5.1 reads UTF-8 without BOM as ANSI.
param(
  [string]$TargetDir = 'C:\PrintWeb',
  [int]$Port = 8090,
  [string]$TaskName = 'PrintWeb',
  [switch]$SkipDeps,
  [switch]$SkipAutostart
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'service-common.ps1')

$src = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (-not (Test-Path (Join-Path $src 'server.js'))) {
  throw "server.js not found next to the scripts folder: $PSScriptRoot"
}

function Get-NodeMajor {
  param([string]$Exe)
  try {
    $v = (& $Exe -v).Trim()
    if ($v -match '^v(\d+)\.') { return [int]$Matches[1] }
  } catch { }
  return 0
}

# --- Node.js ---------------------------------------------------------------
# Portable copies go first: a PATH entry may hold an older Node, and the
# documented portable layout keeps node.exe next to npm.cmd in one folder.
$candidates = @()
foreach ($c in @(
  (Join-Path $src 'node\node.exe'),
  (Join-Path $TargetDir 'node\node.exe'),
  'C:\PrintWeb\node\node.exe'
)) {
  if ($c -and (Test-Path $c)) { $candidates += $c }
}
$pathCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if ($pathCmd) { $candidates += $pathCmd.Source }

$nodePath = $null
foreach ($c in $candidates) {
  if ((Get-NodeMajor $c) -ge 20) { $nodePath = $c; break }
}
if (-not $nodePath) {
  throw 'Node.js 20+ not found. Install it first: winget install OpenJS.NodeJS.LTS'
}
Write-Output ("Node: " + $nodePath)

New-Item -ItemType Directory -Force $TargetDir | Out-Null
$target = (Resolve-Path $TargetDir).Path.TrimEnd('\')
if ($target -ieq $src.TrimEnd('\')) {
  throw 'Source and target are the same folder: clone the project and install into another folder'
}

# The service runs as SYSTEM from this folder: lock it down before copying.
Protect-ServiceDir $target

# Rerun over a live install: stop the old service, npm ci cannot replace
# loaded native modules (sharp) while node holds them.
$oldConf = Read-ServiceConfig $target
if ($oldConf -and $oldConf.taskName) {
  Stop-ScheduledTask -TaskName $oldConf.taskName -ErrorAction SilentlyContinue
}
Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
$killed = Stop-ServiceProcesses -ServiceDir $target -Port $Port
if ($killed -gt 0) {
  Write-Output ('Stopped ' + $killed + ' running node process(es)')
}

# --- Copy files ------------------------------------------------------------
$robocopyArgs = @($src, $target, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP')
foreach ($d in @('node_modules', '.git', 'data', 'tmp', 'logs', 'screenshots')) {
  $robocopyArgs += '/XD'
  $robocopyArgs += (Join-Path $src $d)
}
& robocopy @robocopyArgs | Out-Null
if ($LASTEXITCODE -ge 8) {
  throw "robocopy failed with code $LASTEXITCODE"
}
Write-Output "Files copied to $target"

# --- Dependencies ----------------------------------------------------------
if (-not $SkipDeps) {
  $npm = $null
  $nodeDir = Split-Path $nodePath
  foreach ($c in @((Join-Path $nodeDir 'npm.cmd'), (Join-Path $nodeDir 'npm'))) {
    if (Test-Path $c) { $npm = $c; break }
  }
  if (-not $npm) {
    $cmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if (-not $cmd) { $cmd = Get-Command npm -ErrorAction SilentlyContinue }
    if ($cmd) { $npm = $cmd.Source }
  }
  if (-not $npm) {
    throw 'npm not found next to node.exe and not in PATH. Install Node.js with npm or use -SkipDeps'
  }
  Push-Location $target
  try {
    & $npm 'ci' '--omit=dev'
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed with code $LASTEXITCODE" }
  } finally {
    Pop-Location
  }
  Write-Output 'Dependencies installed'
}

# --- External tools --------------------------------------------------------
$gsPortable = Join-Path $target 'tools\gs\bin\gswin64c.exe'
$gsSystem = Get-Command gswin64c.exe -ErrorAction SilentlyContinue
if (-not (Test-Path $gsPortable) -and -not $gsSystem) {
  Write-Warning 'Ghostscript not found. Install: winget install ArtifexSoftware.GhostScript'
  Write-Warning 'Or unpack the portable build into tools\gs (bin\gswin64c.exe).'
}
$lo = @(
  'C:\Program Files\LibreOffice\program\soffice.exe',
  'C:\Program Files (x86)\LibreOffice\program\soffice.exe'
) | Where-Object { Test-Path $_ }
if (-not $lo) {
  Write-Warning 'LibreOffice not found. Office documents need it: winget install TheDocumentFoundation.LibreOffice'
}

# --- Autostart -------------------------------------------------------------
# Always run the script from the source tree: the target folder is writable
# during install only for administrators, but the source is what the operator
# launched explicitly.
if (-not $SkipAutostart) {
  & (Join-Path $PSScriptRoot 'install-autostart-system.ps1') `
    -ServiceDir $target -NodeExe $nodePath -TaskName $TaskName -Port $Port
}

# --- Summary ---------------------------------------------------------------
$ip = $null
try {
  $ip = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop |
    Where-Object { $_.IPAddress -notlike '127.*' -and $_.InterfaceAlias -notmatch 'Loopback|vEthernet' } |
    Select-Object -First 1).IPAddress
} catch { }
Write-Output ''
Write-Output 'PrintWeb installed.'
if ($ip) { Write-Output ('Open: http://' + $ip + ':' + $Port + '/') }
Write-Output ('Service folder: ' + $target)
