$ErrorActionPreference = "Stop"
$taskName = "KomaPrintAgent"
$installDir = Join-Path $env:LOCALAPPDATA "KomaPrintAgent"

# O instalador inicia o candidato diretamente pelo Agendador. O protocolo local
# nao deve iniciar uma segunda tarefa, parear ou cair no runtime legado quando
# a copia/ativacao foi interrompida e os arquivos ainda podem estar misturados.
$activationMarker = Join-Path $installDir ".activation-pending.json"
if (Test-Path -LiteralPath $activationMarker) {
    throw "Uma ativacao anterior ficou sem confirmacao. Preserve a instalacao e acione o suporte KOMA."
}

$credentialsFile = Join-Path $env:APPDATA "Koma\PrintAgent\credentials.json"
$hasCredentials = Test-Path -LiteralPath $credentialsFile -PathType Leaf
$task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue

if ($hasCredentials -and $task) {
    # Nao contorne uma tarefa pausada ou com erro iniciando outro consumidor.
    Start-ScheduledTask -TaskName $taskName -ErrorAction Stop
    return
}

$pythonw = Join-Path $installDir ".venv\Scripts\pythonw.exe"
if ($task) {
    # O runtime homologado fica no caminho da tarefa, nao no venv legado.
    $actions = @($task.Actions)
    if ($actions.Count -ne 1 -or -not $actions[0].Execute) {
        throw "A tarefa do KOMA Print nao possui um inicializador reconhecido."
    }
    $pythonw = [IO.Path]::GetFullPath($actions[0].Execute)
    $installPrefix = [IO.Path]::GetFullPath($installDir) + [IO.Path]::DirectorySeparatorChar
    if (-not $pythonw.StartsWith($installPrefix, [StringComparison]::OrdinalIgnoreCase) -or
        [IO.Path]::GetFileName($pythonw) -ne "pythonw.exe") {
        throw "A tarefa do KOMA Print indica um runtime fora da instalacao."
    }
}

$main = Join-Path $installDir "main.py"
$mainArgument = ('"{0}"' -f $main)
if ($hasCredentials) {
    # Compatibilidade com um venv legado instalado sem tarefa registrada.
    Start-Process -FilePath $pythonw -ArgumentList @($mainArgument) -WorkingDirectory $installDir -WindowStyle Hidden
} else {
    if ($task -and $task.State -ne "Ready") {
        throw "A tarefa do KOMA Print nao esta disponivel. Nao foi iniciado outro pareamento."
    }
    $python = Join-Path (Split-Path -Parent $pythonw) "python.exe"
    if (-not (Test-Path -LiteralPath $main -PathType Leaf) -or -not (Test-Path -LiteralPath $python -PathType Leaf)) {
        throw "KOMA Print incompleto. Extraia o pacote oficial e instale novamente."
    }
    $paired = Start-Process -FilePath $python -ArgumentList @($mainArgument, "--pair-only") -WorkingDirectory $installDir -Wait -PassThru
    if ($paired.ExitCode -ne 0) {
        throw "O pareamento neste computador nao foi concluido."
    }
    if ($task) {
        Start-ScheduledTask -TaskName $taskName -ErrorAction Stop
    }
}
