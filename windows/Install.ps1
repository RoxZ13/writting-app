param(
    [Parameter(Mandatory = $true)][string]$BuildDirectory,
    [Parameter(Mandatory = $true)][ValidatePattern('^[0-9a-f]{40}$')][string]$Revision
)

$ErrorActionPreference = 'Stop'
$build = (Resolve-Path -LiteralPath $BuildDirectory).Path
Get-Command node.exe -ErrorAction Stop | Out-Null
foreach ($file in @('index.html', 'sw.js', 'icon-192.png')) {
    if (!(Test-Path -LiteralPath (Join-Path $build $file))) { throw "Build is missing $file." }
}

$app = Join-Path $env:LOCALAPPDATA 'Manuscript'
$bundle = Join-Path (Join-Path $app 'bundles') $Revision
New-Item -ItemType Directory -Path $bundle -Force | Out-Null
Copy-Item -Path (Join-Path $build '*') -Destination $bundle -Recurse -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Launch.ps1'),(Join-Path $PSScriptRoot 'server.mjs') -Destination $app -Force
[IO.File]::WriteAllText((Join-Path $app 'current.txt'), $Revision)

# The ICO container reuses the PNG from Manuscript's existing artwork.
$png = [IO.File]::ReadAllBytes((Join-Path $build 'icon-192.png'))
$icon = Join-Path $app 'manuscript.ico'
$writer = [IO.BinaryWriter]::new([IO.File]::Create($icon))
try {
    $writer.Write([UInt16]0)
    $writer.Write([UInt16]1)
    $writer.Write([UInt16]1)
    $writer.Write([byte]192)
    $writer.Write([byte]192)
    $writer.Write([UInt16]0)
    $writer.Write([UInt16]1)
    $writer.Write([UInt16]32)
    $writer.Write([UInt32]$png.Length)
    $writer.Write([UInt32]22)
    $writer.Write($png)
} finally { $writer.Dispose() }

$desktop = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktop 'Manuscript.lnk'
$backup = Join-Path $app 'Manuscript.previous.lnk'
if ((Test-Path -LiteralPath $shortcutPath) -and !(Test-Path -LiteralPath $backup)) {
    Copy-Item -LiteralPath $shortcutPath -Destination $backup
}
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$shortcut.Arguments = '-NoProfile -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "' + (Join-Path $app 'Launch.ps1') + '"'
$shortcut.WorkingDirectory = $app
$shortcut.IconLocation = "$icon,0"
$shortcut.Save()
