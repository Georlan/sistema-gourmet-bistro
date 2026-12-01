"""Contracts and a Windows PowerShell probe for the staged installer."""
from pathlib import Path
import re
import shutil
import subprocess

import pytest

ROOT = Path(__file__).resolve().parents[1]
INSTALLER = ROOT / "install-windows.ps1"


@pytest.mark.parametrize(
    ("versions", "expected"),
    [
        (("Python39", "Python312"), "Python312"),
        (("Python312",), "Python312"),
        (("Python39",), "NONE"),
    ],
)
def test_powershell_post_winget_discovery_skips_incompatible_installations(tmp_path, monkeypatch, versions, expected):
    shell = shutil.which("powershell.exe") or shutil.which("pwsh")
    if not shell:
        pytest.skip("PowerShell not installed in this environment")
    local_app_data = tmp_path / "Local App Data"
    monkeypatch.setenv("LOCALAPPDATA", str(local_app_data))
    monkeypatch.setenv("KOMA_POWERSHELL_TEST_INSTALLER", str(INSTALLER))
    for version in versions:
        path = local_app_data / "Programs" / "Python" / version / "python.exe"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch()
    # Run the exact fallback statement from the installer without invoking
    # WinGet, launching Python, touching installed software, or registering a task.
    probe = r"""
$ErrorActionPreference = 'Stop'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile(
    $env:KOMA_POWERSHELL_TEST_INSTALLER, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
$lookup = $ast.Find({
    param($node)
    $node -is [System.Management.Automation.Language.AssignmentStatementAst] -and
    $node.Left.Extent.Text -eq '$pythonExecutable' -and
    $node.Right.Extent.Text -like 'Get-ChildItem*'
}, $true)
if (-not $lookup) { throw 'Missing post-WinGet discovery' }
function Test-KomaPython($command) { return $command.Directory.Name -eq 'Python312' }
. ([Scriptblock]::Create($lookup.Extent.Text))
if ($pythonExecutable) { $pythonExecutable.Directory.Name } else { 'NONE' }
"""
    result = subprocess.run(
        [shell, "-NoProfile", "-NonInteractive", "-Command", probe],
        check=True, capture_output=True, text=True, timeout=15,
    )
    assert result.stdout.strip() == expected


def test_existing_consumer_is_not_interrupted_or_overwritten_during_preparation():
    script = INSTALLER.read_text(encoding="utf-8").split("function Get-KomaPythonPath", 1)[1]
    stage = script.index("Install-KomaCandidate $pythonCommand $stagedSource $venvDir")
    check = script.index("Assert-KomaTaskIdle $existingTask")
    disable = script.index("Disable-ScheduledTask -TaskName")
    acquire = script.index("$workerLock = Lock-KomaWorker $workerLockPath")
    backup = script.index("$backedFiles += $file")
    activate = script.index("Copy-Item -LiteralPath (Join-Path $stagedSource $file)")
    assert stage < check < disable < acquire < backup < activate
    assert "Stop-ScheduledTask" not in script
    assert '"Running", "Ready"' not in script
    assert 'import agent, main, retry_budget, adapters.windows' in script


def test_restore_allowlist_excludes_live_state_and_candidate_has_required_runtime_files():
    script = INSTALLER.read_text(encoding="utf-8")
    required = re.search(r"\$requiredFiles = @\((.*?)\)", script, re.DOTALL)[1]
    names = set(re.findall(r'"([^"]+)"', required))
    assert names >= {"agent.py", "main.py", "retry_budget.py", "constraints.txt", "journal.py"}
    assert not ({"config.json", "credentials.json", "journal.db", "journal.db-wal", "agent.lock"} & names)
    assert all((ROOT / name).is_file() for name in names)
    assert r"Register-ScheduledTask -TaskName $taskName -TaskPath '\' -Xml $oldTaskXml" in script
    assert '$restoreSafe = $false' in script


@pytest.mark.parametrize(
    ("state", "expected"),
    [("Running", "BLOCKED"), ("Queued", "BLOCKED"), ("Unknown", "BLOCKED"),
     ("Ready", "ALLOWED"), ("Disabled", "ALLOWED"), ("Missing", "ALLOWED")],
)
def test_powershell_idle_guard_with_isolated_scheduler_fixture(state, expected):
    shell = shutil.which("powershell.exe") or shutil.which("pwsh")
    if not shell:
        pytest.skip("PowerShell not installed in this environment")
    # Parse the real script, extract only the pure guard, and never invoke the
    # installer, ScheduledTasks, package tools, or the network.
    installer = str(INSTALLER).replace("'", "''")
    probe = f"""
$ErrorActionPreference = 'Stop'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile(
    '{installer}', [ref]$tokens, [ref]$errors)
if ($errors.Count) {{ throw ($errors | Out-String) }}
$guard = $ast.Find({{
    param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
      $node.Name -eq 'Assert-KomaTaskIdle'
}}, $true)
if (-not $guard) {{ throw 'Missing guard' }}
. ([Scriptblock]::Create($guard.Extent.Text))
$task = if ('{state}' -eq 'Missing') {{ $null }} else {{ [pscustomobject]@{{ State = '{state}' }} }}
try {{ Assert-KomaTaskIdle $task; 'ALLOWED' }} catch {{ 'BLOCKED' }}
"""
    result = subprocess.run(
        [shell, "-NoProfile", "-NonInteractive", "-Command", probe],
        check=True, capture_output=True, text=True, timeout=15,
    )
    assert result.stdout.strip() == expected


@pytest.mark.parametrize(
    ("scenario", "trace", "error_fragment"),
    [
        ("stage_fail", "STAGE", "fixture stage failed"),
        ("busy", "STAGE,GET", "ainda pode estar processando cupons"),
        ("start_fail", "STAGE,GET,EXPORT,DISABLE,GET,REGISTER,START,GET,DISABLE,GET,RESTORE",
         "fixture start failed"),
    ],
)
def test_windows_transaction_faults_preserve_existing_data(
    tmp_path, monkeypatch, scenario, trace, error_fragment
):
    """Execute the real transaction using filesystem fixtures and no OS scheduler."""
    import sys

    shell = shutil.which("powershell.exe")
    if sys.platform != "win32" or not shell:
        pytest.skip("Windows PowerShell transaction fixture")

    # Two narrow substitutions prevent dependency/bootstrap execution while
    # preserving the real staging, active task guard, backup and rollback paths.
    script = INSTALLER.read_text(encoding="utf-8")
    bootstrap_start = script.index('$pythonCommand = $null\n$bootstrapDir = Join-Path')
    bootstrap_stop = script.index("# Validar arquivos antes de preparar o ambiente candidato.", bootstrap_start)
    script = script[:bootstrap_start] + "$pythonCommand = $null\n$bootstrapDir = $null\n" + script[bootstrap_stop:]
    preflight = "Install-KomaCandidate $pythonCommand $stagedSource $venvDir $bootstrapDir"
    assert script.count(preflight) == 1
    script = script.replace(preflight, "Invoke-KomaFixturePreflight $stagedSource")
    package = tmp_path / "package"
    shutil.copytree(ROOT, package, ignore=shutil.ignore_patterns("tests", "__pycache__"))
    test_installer = package / "install-windows.ps1"
    test_installer.write_text(script, encoding="utf-8")
    (package / "main.py").write_bytes(b"candidate code")

    install_dir = tmp_path / "local" / "KomaPrintAgent"
    credentials_dir = tmp_path / "roaming" / "Koma" / "PrintAgent"
    install_dir.mkdir(parents=True)
    credentials_dir.mkdir(parents=True)
    previous_files = {
        install_dir / "main.py": b"old code",
        install_dir / "config.json": b"fixture configuration",
        install_dir / "journal.db": b"fixture journal",
        install_dir / "journal.db-wal": b"fixture WAL",
        credentials_dir / "credentials.json": b"fixture credentials",
    }
    for path, data in previous_files.items():
        path.write_bytes(data)

    monkeypatch.setenv("LOCALAPPDATA", str(install_dir.parent))
    monkeypatch.setenv("APPDATA", str(credentials_dir.parents[1]))
    monkeypatch.setenv("KOMA_INSTALLER_TEST_PATH", str(test_installer))
    monkeypatch.setenv("KOMA_INSTALLER_TEST_SCENARIO", scenario)
    driver = tmp_path / "fixture.ps1"
    driver.write_text(r"""
$ErrorActionPreference = 'Stop'
$global:fixtureTrace = [Collections.Generic.List[string]]::new()
$global:fixtureState = if ($env:KOMA_INSTALLER_TEST_SCENARIO -eq 'busy') {'Running'} else {'Ready'}
function Invoke-KomaFixturePreflight($source) {
    $global:fixtureTrace.Add('STAGE')
    if ((Get-Content -Raw (Join-Path $source 'main.py')) -ne 'candidate code') { throw 'staging did not copy candidate' }
    if ($env:KOMA_INSTALLER_TEST_SCENARIO -eq 'stage_fail') { throw 'fixture stage failed' }
}
function Get-ScheduledTask($TaskName, $ErrorAction) {
    $global:fixtureTrace.Add('GET')
    [pscustomobject]@{TaskName='KomaPrintAgent'; TaskPath='\'; State=$global:fixtureState;
      Principal=[pscustomobject]@{UserId=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value}}
}
function Export-ScheduledTask($TaskName, $TaskPath, $ErrorAction) {
    $global:fixtureTrace.Add('EXPORT')
    '<fixture />'
}
function Disable-ScheduledTask($TaskName, $TaskPath, $ErrorAction) {
    $global:fixtureTrace.Add('DISABLE')
    $global:fixtureState = 'Disabled'
}
function New-ScheduledTaskAction($Execute, $Argument, $WorkingDirectory) { 'candidate action' }
function New-ScheduledTaskTrigger([switch]$AtLogOn, $User) { 'trigger' }
function New-ScheduledTaskSettingsSet($RestartCount, $RestartInterval, $ExecutionTimeLimit, $MultipleInstances,
    [switch]$AllowStartIfOnBatteries, [switch]$DontStopIfGoingOnBatteries) { 'settings' }
function New-ScheduledTaskPrincipal($UserId, $LogonType, $RunLevel) { 'principal' }
function Register-ScheduledTask($TaskName, $TaskPath, $Action, $Trigger, $Settings, $Principal, $Xml,
    [switch]$Force, $ErrorAction) {
    if ($Xml) {
        if ($Xml -ne '<fixture />') { throw 'old task definition missing' }
        $global:fixtureTrace.Add('RESTORE')
    } else {
        $global:fixtureTrace.Add('REGISTER')
    }
    $global:fixtureState = 'Ready'
}
function Start-ScheduledTask($TaskName, $TaskPath) {
    $global:fixtureTrace.Add('START')
    $path = Join-Path (Join-Path $env:LOCALAPPDATA 'KomaPrintAgent') 'main.py'
    if ((Get-Content -Raw $path) -ne 'candidate code') { throw 'candidate never activated' }
    throw 'fixture start failed'
}
function Stop-ScheduledTask { throw 'Unexpected forced stop' }
function Unregister-ScheduledTask { throw 'Unexpected deletion of previous task' }
try {
    & $env:KOMA_INSTALLER_TEST_PATH -Update
    throw 'Expected a fixture failure'
} catch {
    Write-Output ('KOMA_ERROR=' + $_.Exception.Message)
}
Write-Output ('KOMA_TRACE=' + ($global:fixtureTrace -join ','))
""", encoding="utf-8")
    result = subprocess.run(
        [shell, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", str(driver)],
        check=True, capture_output=True, text=True, timeout=30,
    )
    assert f"KOMA_TRACE={trace}" in result.stdout, result.stdout
    expected_error = next(line for line in result.stdout.splitlines() if line.startswith("KOMA_ERROR="))
    assert error_fragment in expected_error, result.stdout
    assert all(path.read_bytes() == data for path, data in previous_files.items())
    assert not (install_dir / "retry_budget.py").exists()
    assert not list((install_dir / "runtimes").iterdir())


def test_new_runtime_remains_available_to_windows_launcher_and_support():
    script = INSTALLER.read_text(encoding="utf-8")
    launcher = (ROOT / "koma-print-launcher.ps1").read_text(encoding="utf-8")
    check = (ROOT / "check-windows.ps1").read_text(encoding="utf-8")
    assert 'New-ScheduledTaskAction -Execute $pythonw -Argument $actionArgs -WorkingDirectory $installDir' in script
    assert 'pycache_prefix=' in script
    assert '$actions[0].Execute' in launcher
    assert 'Join-Path (Split-Path -Parent $pythonw) "python.exe"' in launcher
    assert 'Join-Path $installDir ".venv\\Scripts\\pythonw.exe"' in launcher
    assert "Start-ScheduledTask -TaskName $taskName -ErrorAction Stop" in launcher
    assert "catch" not in launcher  # Failed start never spawns a second runtime.
    assert ".venv" not in check
    for guide in (ROOT / "README.md", ROOT.parent / "docs" / "operations" / "onboarding" / "windows-printing.md"):
        text = guide.read_text(encoding="utf-8")
        assert "$task = Get-ScheduledTask -TaskName KomaPrintAgent" in text
        assert "$task.Actions[0].Execute" in text
        assert "KomaPrintAgent\\.venv" not in text


def test_activation_does_not_report_success_from_scheduler_alone():
    script = INSTALLER.read_text(encoding="utf-8")
    assert r"Start-ScheduledTask -TaskName $taskName -TaskPath '\'" + "\n    $runtimeId = " in script
    assert script.index('Wait-KomaActivation $taskName $statusPath') < script.index('$activated = $true')
    assert script.index('Write-KomaActivationMarker $activationMarker') < script.index('Disable-ScheduledTask -TaskName')
    assert '[IO.File]::Move($temp, $markerPath)' in script
    assert '$stream.Flush($true)' in script
    assert '$activationMarked -and -not $activated -and $restoreSafe' in script


def test_powershell_activation_rejects_stale_wrong_version_and_future_contact(tmp_path):
    shell = shutil.which("powershell.exe") or shutil.which("pwsh")
    if not shell:
        pytest.skip("PowerShell not installed in this environment")
    installer = str(INSTALLER).replace("'", "''")
    probe = f"""
$ErrorActionPreference = 'Stop'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile(
    '{installer}', [ref]$tokens, [ref]$errors)
if ($errors.Count) {{ throw ($errors | Out-String) }}
$guard = $ast.Find({{
    param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
      $node.Name -eq 'Test-KomaActivationStatus'
}}, $true)
if (-not $guard) {{ throw 'Missing activation confirmation' }}
. ([Scriptblock]::Create($guard.Extent.Text))
$old = [pscustomobject]@{{ schema=1; state='connected'; version='2026.11.24.1'; last_contact_at=107 }}
$stale = [pscustomobject]@{{ schema=1; state='connected'; version='2026.11.29.1'; last_contact_at=100 }}
$future = [pscustomobject]@{{ schema=1; state='connected'; version='2026.11.29.1'; last_contact_at=121 }}
$unreachable = [pscustomobject]@{{ schema=1; state='unreachable'; version='2026.11.29.1'; last_contact_at=107 }}
$fresh = [pscustomobject]@{{ schema=1; state='connected'; version='2026.11.29.1'; last_contact_at=107 }}
foreach ($sample in @($null, $old, $stale, $future, $unreachable)) {{
    if (Test-KomaActivationStatus $sample '2026.11.29.1' 100 120) {{ throw 'False activation' }}
}}
if (-not (Test-KomaActivationStatus $fresh '2026.11.29.1' 100 120)) {{ throw 'Valid activation rejected' }}
'activation-guard-ok'
"""
    result = subprocess.run(
        [shell, "-NoProfile", "-NonInteractive", "-Command", probe],
        check=True, capture_output=True, text=True, timeout=15,
    )
    assert result.stdout.strip() == "activation-guard-ok"


def test_desktop_protocol_runs_only_local_launcher_and_can_resume_pairing():
    script = INSTALLER.read_text(encoding="utf-8")
    launcher = (ROOT / "koma-print-launcher.ps1").read_text(encoding="utf-8")
    protocol = script.split("$protocolScript = @'", 1)[1].split("'@", 1)[0]
    assert '"koma-print-launcher.ps1"' in protocol
    assert 'WScript.ScriptFullName' in protocol
    assert 'WScript.Arguments' not in protocol
    assert 'schtasks.exe' not in protocol
    assert '$hasStoredCredentials = Test-Path -LiteralPath $credentialsFile -PathType Leaf' in script
    pairing_path = launcher.split('if ($hasCredentials) {', 1)[1]
    assert '--pair-only' in pairing_path and '-Wait -PassThru' in pairing_path
    assert pairing_path.index('$paired.ExitCode -ne 0') < pairing_path.index('Start-ScheduledTask')


def test_default_installer_identifies_and_repairs_existing_idle_application():
    script = INSTALLER.read_text(encoding="utf-8")
    wrapper = (ROOT.parent / "INSTALAR-KOMA-WINDOWS.cmd").read_text(encoding="utf-8")
    assert 'Use este arquivo para instalar ou atualizar' in wrapper
    assert 'navegador so abre se precisar' in wrapper
    detection = script.index('$isUpgrade = [bool]($Update -or $existingTask -or (')
    assert detection < script.index('Assert-KomaTaskIdle $existingTask') < script.index('Write-KomaActivationMarker $activationMarker')
    assert 'if (-not $hasStoredCredentials) {' in script
    assert 'if (-not $existingTask -and -not $hasStoredCredentials)' not in script
    assert 'if ($isUpgrade) {\n    Write-Host "[OK] Nova versao em execucao' in script


def test_desktop_launcher_checks_interrupted_activation_before_either_runtime_path():
    launcher = (ROOT / "koma-print-launcher.ps1").read_text(encoding="utf-8")
    gate = launcher.index("if (Test-Path -LiteralPath $activationMarker)")
    expected = 'Join-Path $installDir ".activation-pending.json"'
    assert launcher.index(expected) < gate
    assert gate < launcher.index("Get-ScheduledTask")
    assert gate < launcher.index("Start-ScheduledTask")
    assert gate < launcher.index("Start-Process")
    assert "ativacao anterior ficou sem confirmacao" in launcher[gate:launcher.index("Get-ScheduledTask")]
    assert "Remove-Item" not in launcher


@pytest.mark.parametrize("scenario", ["confirmed", "pending", "tampered", "restarted", "no-heartbeat", "protocol-fails"])
def test_powershell_confirmed_activation_recovers_only_unambiguous_state(tmp_path, monkeypatch, scenario):
    shell = shutil.which("powershell.exe") or shutil.which("pwsh")
    if not shell:
        pytest.skip("PowerShell not installed in this environment")
    monkeypatch.setenv("KOMA_POWERSHELL_TEST_INSTALLER", str(INSTALLER))
    monkeypatch.setenv("KOMA_POWERSHELL_TEST_SANDBOX", str(tmp_path))
    monkeypatch.setenv("KOMA_POWERSHELL_TEST_SCENARIO", scenario)
    probe = r"""
$ErrorActionPreference = 'Stop'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile(
    $env:KOMA_POWERSHELL_TEST_INSTALLER, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
foreach ($name in @('Write-KomaActivationMarker', 'Complete-KomaConfirmedActivation',
  'Get-KomaCandidateVersion', 'Get-KomaSha256Hash', 'Get-KomaRecoveryFileHashes', 'Assert-KomaRecoveryFileHashes')) {
    $fn = $ast.Find({ param($node)
       $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name
    }, $true)
    if (-not $fn) { throw "Missing function $name" }
    . ([Scriptblock]::Create($fn.Extent.Text))
}
$global:scenario = $env:KOMA_POWERSHELL_TEST_SCENARIO
$global:trace = [Collections.Generic.List[string]]::new()
function Get-KomaRecoveryInstance($root, $runtimeDir) {
    $global:trace.Add('task')
    if ($global:scenario -eq 'restarted' -and $global:trace.Count -gt 1) { 'new-instance' } else { 'same-instance' }
}
function Wait-KomaActivation($taskName, $statusPath, $version, $after, $runtimeId) {
    $global:trace.Add('heartbeat')
    if ($runtimeId -ne ('a' * 32) -or $version -ne '2026.11.29.3' -or $after -lt $global:contact) {
        throw 'Wrong identity for heartbeat validation'
    }
    if ($global:scenario -eq 'no-heartbeat') { throw 'No fresh heartbeat' }
}
function Register-KomaLocalProtocol {
    $global:trace.Add('protocol')
    if ($global:scenario -eq 'protocol-fails') { throw 'Registry unavailable' }
}
$root = $env:KOMA_POWERSHELL_TEST_SANDBOX
$runtime = Join-Path (Join-Path $root 'runtimes') ('a' * 32)
$staged = Join-Path $runtime 'staged'
$files = @('api_client.py', 'main.py')
$fakeVenv = @('.venv\pyvenv.cfg', '.venv\Scripts\python.exe', '.venv\Scripts\pythonw.exe')
$marker = Join-Path $root '.activation-pending.json'
New-Item -ItemType Directory -Force -Path $root, $staged | Out-Null
function Get-FileHash { throw 'This fixture has no Get-FileHash cmdlet' }
$empty = Join-Path $root 'witness-empty'
[IO.File]::WriteAllBytes($empty, [byte[]]@())
if ((Get-KomaSha256Hash $empty) -cne 'E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855') {
    throw 'Incorrect SHA-256 computation'
}
# The installer must not retain an open stream after checking the file.
[IO.File]::Delete($empty)
Set-Content -LiteralPath (Join-Path $root 'api_client.py') -Value 'AGENT_VERSION = "2026.11.29.3"'
Set-Content -LiteralPath (Join-Path $root 'main.py') -Value 'synthetic candidate'
foreach ($name in $files) { Copy-Item -LiteralPath (Join-Path $root $name) -Destination (Join-Path $staged $name) }
foreach ($name in $fakeVenv) {
    $file = Join-Path $runtime $name
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $file) | Out-Null
    Set-Content -LiteralPath $file -Value 'synthetic runtime bytes'
}
Write-KomaActivationMarker $marker $runtime '2026.11.29.3'
if ((Get-Content -Raw -LiteralPath $marker | ConvertFrom-Json).state -cne 'activation_pending') {
    throw 'Precommit marker is not pending'
}
$global:contact = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - 1
if ($global:scenario -ne 'pending') {
    $hashes = Get-KomaRecoveryFileHashes $root $runtime $files -VerifyStaged
    Write-KomaActivationMarker $marker $runtime '2026.11.29.3' @{ contact = $global:contact; hashes = $hashes }
    if ((Get-Content -Raw -LiteralPath $marker | ConvertFrom-Json).phase -cne 'confirmed') {
        throw 'Durable promotion did not preserve confirmed phase'
    }
}
if ($global:scenario -eq 'tampered') {
    Set-Content -LiteralPath (Join-Path $root 'main.py') -Value 'synthetic tampered bytes'
}
$before = Get-KomaSha256Hash $marker
$failed = $false
try {
    Complete-KomaConfirmedActivation $marker $root 'KomaPrintAgent' 'mock-status' $files 'mock-protocol'
} catch {
    $failed = $true
    if ($global:scenario -eq 'confirmed') { throw }
}
if ($global:scenario -eq 'confirmed') {
    if ($failed -or (Test-Path -LiteralPath $marker)) { throw 'Confirmed recovery did not complete' }
} else {
    if (-not $failed -or (Get-KomaSha256Hash $marker) -ne $before) {
        throw 'Ambiguous change must preserve marker'
    }
}
$wanted = switch ($global:scenario) {
    'confirmed' { 'task,heartbeat,task,protocol' }
    'protocol-fails' { 'task,heartbeat,task,protocol' }
    'restarted' { 'task,heartbeat,task' }
    'no-heartbeat' { 'task,heartbeat' }
    default { '' }
}
if (($global:trace -join ',') -cne $wanted) { throw "Undesired actions: $global:trace" }
"recovery-guard-ok $global:scenario"
"""
    result = subprocess.run(
        [shell, "-NoProfile", "-NonInteractive", "-Command", probe],
        check=True, capture_output=True, text=True, timeout=20,
    )
    assert result.stdout.strip() == f"recovery-guard-ok {scenario}"


@pytest.mark.parametrize(
    ("scenario", "expected"),
    [
        ("missing", "ABSENT"),
        ("ready", "IDLE"),
        ("disabled", "IDLE"),
        ("running", "REFUSED"),
        ("queued", "REFUSED"),
        ("unknown", "REFUSED"),
        ("off-root", "REFUSED"),
        ("duplicate", "REFUSED"),
        ("other-owner", "REFUSED"),
        ("rpc-failure", "REFUSED"),
    ],
)
def test_powershell_scheduler_lookup_does_not_treat_errors_as_missing(tmp_path, monkeypatch, scenario, expected):
    shell = shutil.which("powershell.exe") or shutil.which("pwsh")
    if not shell:
        pytest.skip("PowerShell not installed in this environment")
    monkeypatch.setenv("KOMA_POWERSHELL_TEST_INSTALLER", str(INSTALLER))
    monkeypatch.setenv("KOMA_POWERSHELL_TEST_SCENARIO", scenario)
    probe = r"""
$ErrorActionPreference = 'Stop'
$t = $null; $e = $null
$ast = [Management.Automation.Language.Parser]::ParseFile(
    $env:KOMA_POWERSHELL_TEST_INSTALLER, [ref]$t, [ref]$e)
if ($e.Count) { throw ($e | Out-String) }
foreach ($name in @('Get-KomaLocalTask', 'Assert-KomaTaskIdle')) {
    $fn = $ast.Find({ param($n)
       $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name
    }, $true)
    if (-not $fn) { throw "Fixture cannot locate $name" }
    . ([scriptblock]::Create($fn.Extent.Text))
}
$global:case = $env:KOMA_POWERSHELL_TEST_SCENARIO
function Assert-KomaTaskOwner($task) {
    if ($task.Principal.UserId -ne 'fixture-current') { throw 'different owner' }
}
function Get-ScheduledTask {
    [CmdletBinding()]
    param($TaskName)
    if ($PSBoundParameters.ContainsKey('TaskName')) { throw 'Must enumerate successfully first' }
    if ($global:case -eq 'rpc-failure') { Write-Error 'Scheduler RPC unavailable'; return }
    [pscustomobject]@{TaskName='unrelated'; TaskPath='\'; State='Running'}
    if ($global:case -eq 'missing') { return }
    $root = if ($global:case -eq 'off-root') { '\Test\' } else { '\' }
    $owner = if ($global:case -eq 'other-owner') { 'different' } else { 'fixture-current' }
    $state = if ($global:case -in @('running','queued','unknown','disabled')) { $global:case } else { 'Ready' }
    [pscustomobject]@{TaskName='KomaPrintAgent'; TaskPath=$root; State=$state;
      Principal=[pscustomobject]@{UserId=$owner}}
    if ($global:case -eq 'duplicate') {
        [pscustomobject]@{TaskName='komaprintagent'; TaskPath='\Other\'; State='Ready'}
    }
}
try {
    $task = Get-KomaLocalTask 'KomaPrintAgent'
    Assert-KomaTaskIdle $task
    if ($null -eq $task) { 'ABSENT' } else { 'IDLE' }
} catch { 'REFUSED' }
"""
    result = subprocess.run(
        [shell, "-NoProfile", "-NonInteractive", "-Command", probe],
        check=True, capture_output=True, text=True, timeout=15,
    )
    assert result.stdout.strip() == expected
