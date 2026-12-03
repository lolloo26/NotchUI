<#
  NotchUI - aggiornamento automatico
  Controlla l'ultima compilazione riuscita del workflow "Windows release" sul
  branch scelto e, se e' nuova, installa l'installer in silenzio.

  Credenziali: usa NOTCHUI_GITHUB_TOKEN se impostato, altrimenti "gh auth token"
  (se GitHub CLI e' installato), altrimenti l'accesso a GitHub gia' salvato da
  Git (Git Credential Manager). Il token non viene mai scritto su disco.
#>
param(
    [switch]$Interactive,
    [switch]$Force
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$StateDir = Join-Path $env:LOCALAPPDATA 'NotchUI-updater'
$ConfigPath = Join-Path $StateDir 'config.json'
$InstalledPath = Join-Path $StateDir 'installed-run.txt'
$LogPath = Join-Path $StateDir 'updater.log'
$AppDir = Join-Path $env:LOCALAPPDATA 'NotchUI'
$AppExe = Join-Path $AppDir 'app.exe'

New-Item -ItemType Directory -Force -Path $StateDir | Out-Null

function Write-Log([string]$Message) {
    $line = "{0}  {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
    Add-Content -Path $LogPath -Value $line -Encoding UTF8
    if ($Interactive) { Write-Host $Message }
}

function Read-Config {
    $defaults = @{
        repo     = 'lolloo26/NotchUI'
        branch   = 'feature/temi-mensola-appunti-timer'
        workflow = 'release.yml'
        artifact = 'NotchUI-installer'
    }
    if (Test-Path $ConfigPath) {
        $saved = Get-Content $ConfigPath -Raw | ConvertFrom-Json
        foreach ($key in @($defaults.Keys)) {
            if ($saved.$key) { $defaults[$key] = [string]$saved.$key }
        }
    } else {
        $defaults | ConvertTo-Json | Set-Content -Path $ConfigPath -Encoding UTF8
    }
    return $defaults
}

function Find-Git {
    $command = Get-Command git -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
    foreach ($candidate in @("$env:ProgramFiles\Git\cmd\git.exe", "${env:ProgramFiles(x86)}\Git\cmd\git.exe")) {
        if (Test-Path $candidate) { return $candidate }
    }
    return $null
}

function Get-GitHubToken {
    if ($env:NOTCHUI_GITHUB_TOKEN) { return $env:NOTCHUI_GITHUB_TOKEN }

    $gh = Get-Command gh -ErrorAction SilentlyContinue
    if ($gh) {
        $token = & $gh.Source auth token 2>$null
        if ($LASTEXITCODE -eq 0 -and $token) { return ([string]$token).Trim() }
    }

    $git = Find-Git
    if (-not $git) { throw 'Git non trovato: impossibile leggere le credenziali di GitHub.' }
    if (-not $Interactive) {
        # In background nessuna finestra di login deve comparire.
        $env:GCM_INTERACTIVE = 'never'
        $env:GIT_TERMINAL_PROMPT = '0'
    }
    $output = "protocol=https`nhost=github.com`n`n" | & $git credential fill 2>$null
    foreach ($line in $output) {
        if ($line -like 'password=*') { return $line.Substring(9) }
    }
    throw 'Nessun accesso a GitHub salvato. Avvia una volta lo script con -Interactive per accedere.'
}

function Stop-NotchUI {
    $processes = Get-Process -ErrorAction SilentlyContinue | Where-Object {
        $_.Path -and $_.Path.StartsWith($AppDir, [StringComparison]::OrdinalIgnoreCase)
    }
    foreach ($process in $processes) {
        try { $process.Kill(); $process.WaitForExit(5000) | Out-Null } catch { }
    }
    Start-Sleep -Milliseconds 800
}

try {
    $config = Read-Config
    $token = Get-GitHubToken
    $headers = @{
        Authorization          = "Bearer $token"
        Accept                 = 'application/vnd.github+json'
        'X-GitHub-Api-Version' = '2022-11-28'
        'User-Agent'           = 'NotchUI-updater'
    }
    $api = "https://api.github.com/repos/$($config.repo)"
    $branch = [Uri]::EscapeDataString($config.branch)
    $runs = Invoke-RestMethod -Headers $headers -Uri "$api/actions/workflows/$($config.workflow)/runs?branch=$branch&status=success&per_page=1"
    if (-not $runs.workflow_runs -or $runs.workflow_runs.Count -eq 0) {
        Write-Log "Nessuna compilazione riuscita sul branch $($config.branch)."
        exit 0
    }
    $run = $runs.workflow_runs[0]
    $installed = if (Test-Path $InstalledPath) { (Get-Content $InstalledPath -Raw).Trim() } else { '' }
    if (-not $Force -and $installed -eq [string]$run.id -and (Test-Path $AppExe)) {
        Write-Log "Gia' aggiornato (compilazione $($run.id))."
        exit 0
    }

    $artifacts = Invoke-RestMethod -Headers $headers -Uri "$api/actions/runs/$($run.id)/artifacts"
    $artifact = $artifacts.artifacts | Where-Object { $_.name -eq $config.artifact -and -not $_.expired } | Select-Object -First 1
    if (-not $artifact) {
        Write-Log "La compilazione $($run.id) non ha l'installer (forse e' scaduto)."
        exit 0
    }

    $work = Join-Path $env:TEMP ("notchui-update-" + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path $work | Out-Null
    try {
        $zip = Join-Path $work 'installer.zip'
        # curl.exe non inoltra l'Authorization al server di download di GitHub.
        & curl.exe -sS -f -L -o $zip -H "Authorization: Bearer $token" -H 'User-Agent: NotchUI-updater' $artifact.archive_download_url
        if ($LASTEXITCODE -ne 0) { throw "Download dell'installer non riuscito (curl $LASTEXITCODE)." }
        Expand-Archive -Path $zip -DestinationPath $work -Force
        $setup = Get-ChildItem -Path $work -Filter '*-setup.exe' -Recurse | Select-Object -First 1
        if (-not $setup) { throw "Nello zip non c'e' l'installer." }

        $commit = ([string]$run.head_sha).Substring(0, 7)
        Write-Log "Installo la compilazione $($run.id) (commit $commit)..."
        $wasRunning = [bool](Get-Process -ErrorAction SilentlyContinue | Where-Object {
            $_.Path -and $_.Path.StartsWith($AppDir, [StringComparison]::OrdinalIgnoreCase)
        })
        Stop-NotchUI
        $installer = Start-Process -FilePath $setup.FullName -ArgumentList '/S' -Wait -PassThru
        if ($installer.ExitCode -ne 0) { throw "L'installer ha restituito il codice $($installer.ExitCode)." }
        Set-Content -Path $InstalledPath -Value $run.id -Encoding ASCII
        if ($wasRunning -or $Interactive) { Start-Process -FilePath $AppExe }
        Write-Log "NotchUI aggiornato al commit $commit."
    } finally {
        Remove-Item -Path $work -Recurse -Force -ErrorAction SilentlyContinue
    }
} catch {
    Write-Log "Errore: $($_.Exception.Message)"
    if ($Interactive) { exit 1 }
}
