param([switch]$NoBrowser)

$ErrorActionPreference = 'Stop'
$app = $PSScriptRoot
$publisher = 'https://roxz13.github.io/writting-app/desktop'
$address = 'http://localhost:4173/'
$pointer = Join-Path $app 'current.txt'

function Update-Bundle {
    $mutex = [System.Threading.Mutex]::new($false, 'Local\ManuscriptDesktopUpdate')
    $locked = $false
    $archive = $null
    try {
        try { $locked = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $locked = $true }
        if (!$locked) { return }
        $release = Invoke-RestMethod "$publisher/release.json" -TimeoutSec 5
        if ($release.revision -cnotmatch '^[0-9a-f]{40}$' -or $release.sha256 -notmatch '^[0-9a-f]{64}$') { return }
        if ((Get-Content -LiteralPath $pointer -Raw).Trim() -eq $release.revision) { return }
        $archive = Join-Path $app "$($release.revision).zip"
        Invoke-WebRequest "$publisher/manuscript.zip" -UseBasicParsing -TimeoutSec 20 -OutFile $archive
        if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $release.sha256) { return }
        $destination = Join-Path (Join-Path $app 'bundles') $release.revision
        Expand-Archive -LiteralPath $archive -DestinationPath $destination -Force
        if (!(Test-Path -LiteralPath (Join-Path $destination 'index.html')) -or !(Test-Path -LiteralPath (Join-Path $destination 'sw.js'))) { return }
        $temporaryPointer = Join-Path $app 'next.txt'
        [IO.File]::WriteAllText($temporaryPointer, $release.revision)
        [IO.File]::Replace($temporaryPointer, $pointer, (Join-Path $app 'previous.txt'))
    } catch {
        # Keep the last verified copy when the network or release is unavailable.
    } finally {
        if ($archive -and (Test-Path -LiteralPath $archive)) { Remove-Item -LiteralPath $archive -ErrorAction SilentlyContinue }
        if ($locked) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

function Test-LocalBundle {
    try {
        $status = Invoke-WebRequest "${address}__manuscript" -UseBasicParsing -TimeoutSec 2
        return $status.Content -match '^[0-9a-f]{40}$'
    } catch { return $false }
}

Update-Bundle
$ready = Test-LocalBundle
if (!$ready) {
    $node = Get-Command node.exe -ErrorAction Stop
    Start-Process -FilePath $node.Source -ArgumentList ('"' + (Join-Path $app 'server.mjs') + '"') -WorkingDirectory $app -WindowStyle Hidden
    for ($i = 0; $i -lt 15; $i++) {
        Start-Sleep -Milliseconds 200
        if (Test-LocalBundle) { $ready = $true; break }
    }
}
if (!$ready) { throw 'Manuscript could not start on localhost:4173.' }
if (!$NoBrowser) {
    $edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'
    Start-Process -FilePath $edge -ArgumentList "--app=$address --source-shortcut-location=taskbar"
}
