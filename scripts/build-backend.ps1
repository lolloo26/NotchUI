$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$backendRoot = Join-Path $repoRoot "backend"
$venvPython = Join-Path $backendRoot ".venv\Scripts\python.exe"
$python = if (Test-Path $venvPython) {
    $venvPython
} else {
    (Get-Command python -ErrorAction Stop).Source
}
$binaryDirectory = Join-Path $repoRoot "src-tauri\binaries"
$distributionDirectory = Join-Path $backendRoot "dist"
$workDirectory = Join-Path $backendRoot "build"

if (-not (Test-Path (Join-Path $backendRoot "requirements.txt"))) {
    throw "Backend requirements were not found at $backendRoot."
}

Push-Location $backendRoot
try {
    & $python -m PyInstaller --noconfirm --clean `
        --distpath $distributionDirectory `
        --workpath $workDirectory `
        (Join-Path $backendRoot "notchui-backend.spec")
    if ($LASTEXITCODE -ne 0) {
        throw "PyInstaller failed with exit code $LASTEXITCODE."
    }
} finally {
    Pop-Location
}

$builtExecutable = Join-Path $distributionDirectory "notchui-backend.exe"
if (-not (Test-Path $builtExecutable)) {
    throw "PyInstaller did not create $builtExecutable."
}

New-Item -ItemType Directory -Force -Path $binaryDirectory | Out-Null
$targetExecutable = Join-Path $binaryDirectory "notchui-backend-x86_64-pc-windows-msvc.exe"
Copy-Item -Force $builtExecutable $targetExecutable
Write-Output "Built sidecar: $targetExecutable"
