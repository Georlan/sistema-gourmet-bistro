param([Parameter(Mandatory=$true)][string]$Output)
$ErrorActionPreference = "Stop"
if (-not $IsWindows -or $env:PROCESSOR_ARCHITECTURE -ne "AMD64") { throw "Build requires native Windows x64." }
$root = Split-Path -Parent $PSScriptRoot
$builderPython = (Get-Command python -CommandType Application | Select-Object -First 1).Source
$work = Join-Path $env:RUNNER_TEMP ("koma-python-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $work, $Output | Out-Null
$installedForBuild = $false
try {
    $target = Join-Path $work "python"
    $exe = Join-Path $work "python-3.14.10-amd64.exe"
    Invoke-WebRequest -UseBasicParsing -Uri "https://www.python.org/ftp/python/3.14.10/python-3.14.10-amd64.exe" -OutFile $exe
    if ((Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant() -ne "92480239264744fe0386a1bd8275786fefa126e3129e56a68e22b52c73329965") {
        throw "Unexpected checksum from Python.org"
    }
    $sig = Get-AuthenticodeSignature -LiteralPath $exe
    if ($sig.Status -ne "Valid" -or $sig.SignerCertificate.Subject -notmatch 'Python Software Foundation') {
        throw "Python installer is not signed by the expected publisher"
    }
    $arguments = '/quiet InstallAllUsers=0 TargetDir="{0}" Include_launcher=0 InstallLauncherAllUsers=0 Include_test=0 Include_doc=0 Include_tcltk=0 Include_dev=0 Include_tools=0 Include_pip=1 AssociateFiles=0 Shortcuts=0 PrependPath=0 AppendPath=0' -f $target
    $install = Start-Process -FilePath $exe -ArgumentList $arguments -Wait -PassThru
    if ($install.ExitCode -ne 0) { throw "Windows build runner could not prepare Python: $($install.ExitCode)" }
    $installedForBuild = $true
    $runtime = Join-Path $target "python.exe"
    & $runtime -I -c 'import sys, struct, ssl, ensurepip, venv; assert sys.version_info[:3] == (3, 14, 10); assert struct.calcsize("P") == 8'
    if ($LASTEXITCODE -ne 0) { throw "Prepared Python runtime failed its smoke check" }
    $runtimeZip = Join-Path $Output "runtime.zip"
    & $builderPython (Join-Path $PSScriptRoot "archive_windows_print_runtime.py") $target $runtimeZip
    if ($LASTEXITCODE -ne 0) { throw "Could not archive Python runtime" }
    (Get-FileHash -LiteralPath $runtimeZip -Algorithm SHA256).Hash.ToLowerInvariant() |
        Set-Content -LiteralPath (Join-Path $Output "runtime.sha256") -Encoding ascii
    $lock = Join-Path $PSScriptRoot "windows-print-wheels.lock"
    Copy-Item -LiteralPath $lock -Destination (Join-Path $Output "requirements.lock")
    & $runtime -m pip download --disable-pip-version-check --only-binary=:all: --require-hashes --no-deps -r $lock --dest (Join-Path $Output "wheels")
    if ($LASTEXITCODE -ne 0) { throw "Pinned Windows wheels unavailable" }
    Write-Output "Verified Python.org runtime and offline Windows dependencies"
} finally {
    if ($installedForBuild) {
        $clean = Start-Process -FilePath $exe -ArgumentList '/quiet /uninstall' -Wait -PassThru
        if ($clean.ExitCode -ne 0) { throw "Runner could not remove the temporary Python registration: $($clean.ExitCode)" }
    }
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
