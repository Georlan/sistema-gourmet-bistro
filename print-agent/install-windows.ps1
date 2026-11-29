param(
    [switch]$Update,
    [switch]$Uninstall,
    [switch]$Force
)

$ErrorActionPreference = "Stop"

$scriptPath = $MyInvocation.MyCommand.Path
$scriptDir = if ($scriptPath) { Split-Path -Parent $scriptPath } else { $null }
$installDir = Join-Path $env:LOCALAPPDATA "KomaPrintAgent"
$adapterDir = Join-Path $installDir "adapters"
$taskName = "KomaPrintAgent"
$protocolRoot = "HKCU:\Software\Classes\koma-print"
$credentialsDir = Join-Path $env:APPDATA "Koma\PrintAgent"
$credentialsFile = Join-Path $credentialsDir "credentials.json"
$activationMarker = Join-Path $installDir ".activation-pending.json"
$statusPath = Join-Path $credentialsDir "status.json"

if ($Uninstall) {
    Write-Host "[KOMA] Desinstalando o Koma Print Agent..."
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
    Remove-Item -Path $protocolRoot -Recurse -Force -ErrorAction SilentlyContinue
    if ($Force) {
        Remove-Item -Path $installDir -Recurse -Force -ErrorAction SilentlyContinue
        Remove-Item -Path $credentialsDir -Recurse -Force -ErrorAction SilentlyContinue
        Write-Host "[OK] Koma Print Agent e todas as configuracoes locais foram removidos."
    } else {
        Write-Host "[OK] Koma Print Agent desinstalado com sucesso."
        Write-Host "[INFO] Tokens e configuracoes locais foram preservados em $credentialsDir e $installDir."
    }
    return
}

if (Test-Path -LiteralPath $activationMarker) {
    throw "Uma ativacao anterior ficou sem confirmacao. Nao tente substituir o agente novamente. Preserve os arquivos locais e acione o suporte KOMA."
}

# O instalador usa somente o pacote distribuido pela equipe KOMA.
# Nao buscar o ZIP da main publica: depois da privatizacao o download anonimo falha.
$hasLocalSource = $scriptDir -and (Test-Path (Join-Path $scriptDir "main.py"))
if (-not $hasLocalSource) {
    throw "Pacote local do KOMA Print Agent nao encontrado. Solicite o ZIP oficial ao suporte, extraia-o inteiro e execute INSTALAR-KOMA-WINDOWS.cmd ou ATUALIZAR-KOMA-WINDOWS.cmd da pasta extraida."
}

function Get-KomaPythonPath($command) {
    if ($command.Source) { return $command.Source }
    return $command.FullName
}

function Test-KomaPython($command) {
    if (-not $command) { return $false }
    $executable = Get-KomaPythonPath $command
    try {
        if ($command.Name -eq "py.exe") {
            $versionText = (& $executable -3 --version 2>&1 | Out-String)
        } else {
            $versionText = (& $executable --version 2>&1 | Out-String)
        }
        if ($LASTEXITCODE -ne 0 -or $versionText -notmatch 'Python\s+(\d+)\.(\d+)') {
            return $false
        }
        $major = [int]$Matches[1]
        $minor = [int]$Matches[2]
        return ($major -gt 3 -or ($major -eq 3 -and $minor -ge 10))
    } catch {
        return $false
    }
}

$pythonCommand = Get-Command py -ErrorAction SilentlyContinue
if (-not (Test-KomaPython $pythonCommand)) {
    $pythonCommand = Get-Command python -ErrorAction SilentlyContinue
}
if (-not (Test-KomaPython $pythonCommand)) {
    $pythonCommand = $null
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if (-not $winget) {
        throw "Python 3.10+ nao foi encontrado e o Windows Package Manager (winget) nao esta disponivel. Instale Python e execute novamente."
    }
    Write-Host "[KOMA] Python nao encontrado. Instalando Python 3.12 para este usuario..."
    & $winget.Source install --id Python.Python.3.12 -e --scope user --silent --accept-package-agreements --accept-source-agreements
    if ($LASTEXITCODE -ne 0) {
        throw "A instalacao automatica do Python falhou. Instale Python 3.10+ e execute novamente."
    }
    $pythonCommand = Get-Command py -ErrorAction SilentlyContinue
    if (-not (Test-KomaPython $pythonCommand)) {
        $pythonCommand = Get-Command python -ErrorAction SilentlyContinue
    }
    if (-not (Test-KomaPython $pythonCommand)) {
        $pythonCommand = $null
        $pythonExecutable = Get-ChildItem (Join-Path $env:LOCALAPPDATA "Programs\Python") -Filter python.exe -Recurse -ErrorAction SilentlyContinue |
            Sort-Object FullName -Descending |
            Where-Object { Test-KomaPython $_ } |
            Select-Object -First 1
        if ($pythonExecutable) {
            $pythonCommand = $pythonExecutable
        }
    }
    if (-not $pythonCommand) {
        throw "Python foi instalado, mas o executavel ainda nao foi localizado. Reinicie o Windows e execute novamente."
    }
}

$requiredFiles = @(
    "agent.py", "main.py", "config.py", "endpoints.py", "printer_profiles.py", "pairing.py", "worker.py", "wake_listener.py", "simulator.py", "dispatcher.py", "agent_runtime.py",
    "api_client.py", "retry_budget.py", "journal.py", "requirements.txt", "constraints.txt",
    "koma-print-launcher.ps1", "check-windows.ps1", "hardware_preflight.py"
)
$adapterFiles = @(
    "__init__.py", "base.py", "escpos.py", "file.py", "linux.py", "windows.py", "transports.py"
)

$runtimeFiles = @($requiredFiles) + @($adapterFiles | ForEach-Object { "adapters\$_" })
foreach ($file in $runtimeFiles) {
    if (-not (Test-Path -LiteralPath (Join-Path $scriptDir $file) -PathType Leaf)) {
        throw "Arquivo de impressao ausente: $file"
    }
}

function Install-KomaCandidate($pythonCommand, $sourceDir, $venvDir) {
    if ($pythonCommand.Name -eq "py.exe") {
        & $pythonCommand.Source -3 -m venv $venvDir
    } else {
        $pythonSource = Get-KomaPythonPath $pythonCommand
        & $pythonSource -m venv $venvDir
    }
    if ($LASTEXITCODE -ne 0) {
        throw "Nao foi possivel preparar o ambiente local de impressao."
    }
    $candidatePython = Join-Path $venvDir "Scripts\python.exe"
    & $candidatePython -m pip install --disable-pip-version-check --quiet -r (Join-Path $sourceDir "requirements.txt")
    if ($LASTEXITCODE -ne 0) {
        throw "Nao foi possivel instalar as dependencias da nova versao. A instalacao anterior nao foi alterada."
    }
    if (-not (Test-Path -LiteralPath (Join-Path $venvDir "Scripts\pythonw.exe") -PathType Leaf)) {
        throw "O ambiente da nova versao nao tem o inicializador do Windows."
    }
    Push-Location $sourceDir
    try {
        # Importar nao inicia loop, nao le pareamento e nao faz chamada ao KOMA.
        & $candidatePython -B -c 'import agent, main, retry_budget, adapters.windows; import win32print, win32file'
        if ($LASTEXITCODE -ne 0) {
            throw "O programa da nova versao falhou na verificacao local. A instalacao anterior nao foi alterada."
        }
    } finally {
        Pop-Location
    }
}

function Assert-KomaTaskIdle($task) {
    if ($task -and [string]$task.State -notin @("Ready", "Disabled")) {
        # Versoes antigas nao confirmam que terminaram de entregar ao spooler.
        # Interromper o processo aqui pode repetir impressao de aceite incerto.
        throw "O KOMA Print ainda pode estar processando cupons. A versao atual foi preservada. Nao desinstale nem encerre a tarefa a forca; solicite ao suporte uma parada segura e abra este mesmo instalador novamente."
    }
}

function Get-KomaCandidateVersion($sourceDir) {
    $content = Get-Content -Raw -LiteralPath (Join-Path $sourceDir "api_client.py") -ErrorAction Stop
    $versions = [regex]::Matches($content, '(?m)^AGENT_VERSION = "(20[0-9]{2}\.[0-9]{2}\.[0-9]{2}\.[0-9]+)"\r?$')
    if ($versions.Count -ne 1) {
        throw "Nao foi possivel identificar a versao do pacote KOMA Print."
    }
    $versions[0].Groups[1].Value
}

function Test-KomaActivationStatus($status, [string]$expectedVersion, [long]$notBefore, [long]$now) {
    if ($null -eq $status) { return $false }
    $contact = $status.last_contact_at
    return ($status.schema -eq 1 -and $status.state -ceq "connected" -and
        $status.version -ceq $expectedVersion -and ($contact -is [int] -or $contact -is [long]) -and
        $contact -gt $notBefore -and $contact -le $now)
}

function Wait-KomaActivation($taskName, $statusPath, $expectedVersion, [long]$notBefore) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while ($timer.Elapsed.TotalSeconds -lt 75) {
        $task = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
        if ($task.State -eq "Running" -and (Test-Path -LiteralPath $statusPath -PathType Leaf)) {
            try {
                $status = Get-Content -Raw -LiteralPath $statusPath -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
            } catch {
                $status = $null
            }
            if (Test-KomaActivationStatus $status $expectedVersion $notBefore ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())) {
                return
            }
        }
        Start-Sleep -Milliseconds 500
    }
    throw "A nova versao ainda nao confirmou conexao ao KOMA. Nao considere a atualizacao concluida; acione o suporte se ela nao reconectar."
}

function Write-KomaActivationMarker($markerPath, $candidateDir, $expectedVersion) {
    $temp = "$markerPath.$([Guid]::NewGuid().ToString('N')).tmp"
    try {
        $record = @{ schema = 1; runtime = (Split-Path -Leaf $candidateDir); version = $expectedVersion; state = "activation_pending" } |
            ConvertTo-Json -Compress
        $bytes = [Text.Encoding]::UTF8.GetBytes($record)
        $stream = [IO.File]::Open($temp, "CreateNew", "Write", "None")
        try {
            $stream.Write($bytes, 0, $bytes.Length)
            $stream.Flush($true)
        } finally {
            $stream.Dispose()
        }
        # Publish atomically in the same directory and never overwrite an unresolved activation.
        [IO.File]::Move($temp, $markerPath)
    } finally {
        if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue }
    }
}

function Lock-KomaWorker($workerLockPath) {
    if (-not (Test-Path -LiteralPath $workerLockPath -PathType Leaf)) { return $null }
    $handle = $null
    try {
        $handle = [IO.File]::Open($workerLockPath, "Open", "ReadWrite", "ReadWrite")
        $handle.Lock(0, 1)
        return $handle
    } catch {
        if ($handle) { $handle.Dispose() }
        throw "O KOMA Print ainda esta em execucao neste computador; nenhum arquivo ativo foi substituido."
    }
}

Write-Host "[KOMA] Preparando a impressao neste computador..."

New-Item -ItemType Directory -Force -Path $installDir | Out-Null
$installLock = $null
$workerLock = $null
$workerLockPath = Join-Path $credentialsDir "agent.lock"
$candidateDir = $null
$existingTask = $null
$isUpgrade = $false
$oldTaskXml = $null
$taskChanged = $false
$filesMayHaveChanged = $false
$registrationAttempted = $false
$activated = $false
$activationMarked = $false
$restoreSafe = $true
$backedFiles = @()
try {
    # Nao permite que dois instaladores concorrentes substituam ou restaurem os mesmos arquivos.
    try {
        $installLock = [IO.File]::Open((Join-Path $installDir ".installer.lock"), "OpenOrCreate", "ReadWrite", "None")
    } catch {
        throw "Outra preparacao do KOMA Print esta em andamento. Aguarde e execute novamente."
    }

    if (Test-Path -LiteralPath $activationMarker) {
        throw "Uma ativacao anterior ficou sem confirmacao. Preserve a instalacao e acione o suporte KOMA."
    }

    # O caminho final do venv nao muda: venvs Windows podem registrar caminhos absolutos.
    $candidateDir = Join-Path (Join-Path $installDir "runtimes") ([Guid]::NewGuid().ToString("N"))
    $stagedSource = Join-Path $candidateDir "staged"
    $backup = Join-Path $candidateDir "backup"
    $venvDir = Join-Path $candidateDir ".venv"
    $venvPython = Join-Path $venvDir "Scripts\python.exe"
    $pythonw = Join-Path $venvDir "Scripts\pythonw.exe"
    $cachePrefix = Join-Path $candidateDir "pycache"
    New-Item -ItemType Directory -Force -Path (Join-Path $stagedSource "adapters"), (Join-Path $backup "adapters") | Out-Null
    foreach ($file in $runtimeFiles) {
        Copy-Item -LiteralPath (Join-Path $scriptDir $file) -Destination (Join-Path $stagedSource $file) -Force
    }
    Install-KomaCandidate $pythonCommand $stagedSource $venvDir
    $expectedVersion = Get-KomaCandidateVersion $stagedSource

    $existingTask = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    $isUpgrade = [bool]($Update -or $existingTask -or (
        Test-Path -LiteralPath (Join-Path $installDir "main.py") -PathType Leaf
    ))
    if ($isUpgrade) {
        Write-Host "[KOMA] Instalacao existente identificada. Nao e preciso desinstalar."
    }
    Assert-KomaTaskIdle $existingTask
    # Record the attempt before touching the task or replacing any active files.
    Write-KomaActivationMarker $activationMarker $candidateDir $expectedVersion
    $activationMarked = $true
    if ($existingTask) {
        $oldTaskXml = Export-ScheduledTask -TaskName $taskName -ErrorAction Stop
        if (-not $oldTaskXml) {
            throw "Nao foi possivel guardar a tarefa anterior. A instalacao anterior nao foi alterada."
        }
        Set-Content -LiteralPath (Join-Path $backup "scheduled-task.xml") -Value $oldTaskXml -Encoding UTF8
        # Nao interrompe uma instancia que surgiu entre a leitura e o bloqueio.
        $taskChanged = $true
        Disable-ScheduledTask -TaskName $taskName -ErrorAction Stop | Out-Null
        Assert-KomaTaskIdle (Get-ScheduledTask -TaskName $taskName -ErrorAction Stop)
    }
    # O lock do consumidor pode estar ocupado por uma execucao iniciada fora da tarefa.
    # So le/sonda o arquivo existente; nao altera o journal, config ou credenciais.
    $workerLock = Lock-KomaWorker $workerLockPath

    foreach ($file in $runtimeFiles) {
        $active = Join-Path $installDir $file
        if (Test-Path -LiteralPath $active -PathType Leaf) {
            Copy-Item -LiteralPath $active -Destination (Join-Path $backup $file) -Force
            $backedFiles += $file
        }
    }
    New-Item -ItemType Directory -Force -Path $adapterDir | Out-Null
    $filesMayHaveChanged = $true
    foreach ($file in $runtimeFiles) {
        Copy-Item -LiteralPath (Join-Path $stagedSource $file) -Destination (Join-Path $installDir $file) -Force
    }

    if ($workerLock) { $workerLock.Dispose(); $workerLock = $null }
    $hasStoredCredentials = Test-Path -LiteralPath $credentialsFile -PathType Leaf
    if (-not $hasStoredCredentials) {
        Write-Host "[KOMA] Conectando este computador ao restaurante..."
        Push-Location $installDir
        try {
            & $venvPython -B -X "pycache_prefix=$cachePrefix" main.py --pair-only
            if ($LASTEXITCODE -ne 0) {
                throw "O computador ainda nao foi conectado. Conclua o pareamento no Koma e execute novamente."
            }
        } finally {
            Pop-Location
        }
    }

    # Uma versao nao pode ler bytecode gerado pela versao anterior.
    $actionArgs = ('-B -X "pycache_prefix={0}" "{1}"' -f $cachePrefix, (Join-Path $installDir "main.py"))
    $action = New-ScheduledTaskAction -Execute $pythonw -Argument $actionArgs -WorkingDirectory $installDir
    $currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $currentUser
    $settings = New-ScheduledTaskSettingsSet `
        -RestartCount 999 `
        -RestartInterval (New-TimeSpan -Minutes 1) `
        -ExecutionTimeLimit ([TimeSpan]::Zero) `
        -MultipleInstances IgnoreNew `
        -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries
    $principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited
    $registrationAttempted = $true
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
    $activationStartedAt = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    Start-ScheduledTask -TaskName $taskName
    Wait-KomaActivation $taskName $statusPath $expectedVersion $activationStartedAt
    $activated = $true
} catch {
    $originalError = $_
    if ($registrationAttempted) {
        # Se ainda pode estar consumindo a fila, nao force o Windows a terminar
        # o processo e nao restaure arquivos de baixo de um processo vivo.
        try {
            $candidateTask = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
            Assert-KomaTaskIdle $candidateTask
            if ($candidateTask) {
                Disable-ScheduledTask -TaskName $taskName -ErrorAction Stop | Out-Null
                Assert-KomaTaskIdle (Get-ScheduledTask -TaskName $taskName -ErrorAction Stop)
            }
            # Evita retroceder fonte/interpretador de uma execucao manual.
            if (-not $workerLock) { $workerLock = Lock-KomaWorker $workerLockPath }
        } catch {
            $restoreSafe = $false
            Write-Warning "A nova tarefa ainda pode estar executando. Nao houve reversao forcada; preserve a fila e acione o suporte."
        }
    }
    if ($restoreSafe) {
        try {
            if ($filesMayHaveChanged) {
                foreach ($file in $runtimeFiles) {
                    $active = Join-Path $installDir $file
                    if ($file -in $backedFiles) {
                        Copy-Item -LiteralPath (Join-Path $backup $file) -Destination $active -Force
                    } elseif (Test-Path -LiteralPath $active -PathType Leaf) {
                        Remove-Item -LiteralPath $active -Force
                    }
                }
            }
            if ($taskChanged) {
                Register-ScheduledTask -TaskName $taskName -Xml $oldTaskXml -Force -ErrorAction Stop | Out-Null
            } elseif ($registrationAttempted) {
                Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
            }
        } catch {
            $restoreSafe = $false
            Write-Warning "Nao foi possivel restaurar automaticamente os arquivos ou a tarefa anterior. Acione o suporte antes de tentar de novo."
        }
    }
    throw $originalError
} finally {
    if ($candidateDir) {
        if ($activated) {
            Remove-Item -LiteralPath $stagedSource -Recurse -Force -ErrorAction SilentlyContinue
            # Nao descarte os arquivos anteriores sem confirmacao do heartbeat.
            # A tarefa anterior e seus arquivos ficam locais para recuperacao.
            if (-not $existingTask -and -not $backedFiles.Count) {
                Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue
            }
        } elseif ($restoreSafe) {
            Remove-Item -LiteralPath $candidateDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
    if ($activationMarked -and ($activated -or $restoreSafe)) {
        Remove-Item -LiteralPath $activationMarker -Force -ErrorAction SilentlyContinue
    }
    if ($workerLock) { $workerLock.Dispose() }
    if ($installLock) { $installLock.Dispose() }
}

# Registra protocolo URL silencioso koma-print:// via WScript
$protocolLauncher = Join-Path $installDir "koma-print-launcher.vbs"
$protocolScript = @'
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
launcher = files.BuildPath(files.GetParentFolderName(WScript.ScriptFullName), "koma-print-launcher.ps1")
systemShell = shell.ExpandEnvironmentStrings("%SystemRoot%") & "\System32\WindowsPowerShell\v1.0\powershell.exe"
quote = Chr(34)
' The browser protocol arguments are intentionally not read or forwarded.
shell.Run quote & systemShell & quote & " -NoProfile -ExecutionPolicy Bypass -File " & quote & launcher & quote, 0, False
'@
Set-Content -Path $protocolLauncher -Value $protocolScript -Encoding ASCII -Force

New-Item -Force $protocolRoot | Out-Null
New-ItemProperty -Path $protocolRoot -Name "URL Protocol" -Value "" -PropertyType String -Force | Out-Null
Set-Item -Path $protocolRoot -Value "URL:Koma Print"
$commandKey = Join-Path $protocolRoot "shell\open\command"
New-Item -Force $commandKey | Out-Null
Set-Item -Path $commandKey -Value ("wscript.exe `"{0}`" `"%1`"" -f $protocolLauncher)

Write-Host ""
if ($isUpgrade) {
    Write-Host "[OK] Nova versao em execucao com conexao confirmada pelo KOMA. Confira a impressora no Caixa."
} else {
    Write-Host "[OK] Impressao instalada e configurada para iniciar automaticamente em segundo plano."
}
Write-Host "[OK] O agente reiniciara automaticamente se cair e voltara no proximo logon do Windows."
Write-Host "[OK] O Koma nao alterou a impressora padrao usada por outros aplicativos."
Write-Host ""
if (Test-Path (Join-Path $installDir "check-windows.ps1")) {
    Write-Host "[KOMA] Executando verificacao final..."
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $installDir "check-windows.ps1")
}
