"""Testes dos scripts de instalação persistente Linux e Windows (PR 5)."""

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def test_linux_installer_has_persistence_update_and_uninstall():
    installer = (ROOT / "install-linux.sh").read_text(encoding="utf-8")

    # Ações de ciclo de vida
    assert "--update" in installer
    assert "--uninstall" in installer
    assert "--purge" in installer

    # Persistência após reboot
    assert "WantedBy=default.target" in installer
    assert "Restart=always" in installer
    assert "RestartSec=3" in installer
    assert "RestartPreventExitStatus=2 74" in installer
    assert "OnFailure=koma-print-agent-recover.service" in installer
    worker, recovery = installer.split("} > \"$backup/candidate.service\"")
    assert "PrivateTmp=true" in worker and "PrivateTmp=true" not in recovery
    assert "Type=oneshot" in recovery and "RestrictAddressFamilies=AF_UNIX" in recovery
    assert "Environment=XDG_RUNTIME_DIR=%t" in recovery
    assert "UnsetEnvironment=DBUS_SESSION_BUS_ADDRESS SYSTEMCTL_FORCE_BUS" in recovery
    assert "SuccessExitStatus=2" in installer
    assert "flock" in installer
    assert "Pacote local do KOMA Print Agent" in installer
    assert "github.com/Georlan/sistema-gourmet-bistro" not in installer

    # Silent background & non-interactive behavior
    assert 'systemctl --user start "$SERVICE"' in installer
    assert 'systemctl --user enable "$SERVICE"' in installer
    assert 'activation pair' in installer
    assert 'linux_activation.py\\" serve' in installer
    assert installer.index('pip install') < installer.index('activation prepare "$prev_state"')
    assert installer.index('systemctl --user enable "$SERVICE"') < installer.index('activation commit')

    # Preservação de arquivos essenciais e dependências
    assert "retry_budget.py" in installer
    assert "wake_listener.py" in installer
    assert "simulator.py" in installer
    assert "endpoints.py" in installer
    assert "printer_profiles.py" in installer
    assert "transports.py" in installer


def test_linux_launcher_is_idempotent_and_single_flight():
    launcher = (ROOT / "koma-print-launcher.sh").read_text(encoding="utf-8")

    assert 'ActiveState' in launcher
    assert '"active"' in launcher
    assert '"activating"' in launcher
    assert 'credentials.json' in launcher
    assert 'load_stored_token' in launcher
    assert 'flock -n 9' in launcher
    assert 'KOMA_PAIRING_LOCK_HELD=1' in launcher
    assert 'main.py" --pair-only' in launcher
    assert 'flock -n 8' in launcher
    assert '/current' in launcher
    assert 'systemctl --user start koma-print-agent.service' in launcher


def test_windows_installer_has_persistence_update_and_uninstall():
    installer = (ROOT / "install-windows.ps1").read_text(encoding="utf-8")

    # Parâmetros de ciclo de vida
    assert "[switch]$Update" in installer
    assert "[switch]$Uninstall" in installer

    # Instalacao por pacote distribuido, sem depender de checkout publico
    assert "$scriptPath = $MyInvocation.MyCommand.Path" in installer
    assert "$hasLocalSource = $scriptDir -and" in installer
    assert "Pacote local do KOMA Print Agent" in installer
    assert "github.com/Georlan/sistema-gourmet-bistro" not in installer
    assert "pythonw.exe" in installer
    assert 'Set shell = CreateObject("WScript.Shell")' in installer

    # Agendamento persistente com reinício automático
    assert "New-ScheduledTaskTrigger -AtLogOn" in installer
    assert "-RestartCount 999" in installer
    assert "-RestartInterval (New-TimeSpan -Minutes 1)" in installer
    assert "-ExecutionTimeLimit ([TimeSpan]::Zero)" in installer
    assert "Register-ScheduledTask" in installer
    assert "Start-ScheduledTask" in installer

    assert '"hardware_preflight.py"' in installer

    # Preservação de arquivos essenciais e dependências
    assert '"wake_listener.py"' in installer
    assert '"simulator.py"' in installer
    assert '"endpoints.py"' in installer
    assert '"printer_profiles.py"' in installer
    assert '"transports.py"' in installer



def test_windows_lifecycle_cmd_wrappers_delegate_to_installer():
    repo_root = ROOT.parent
    updater = (repo_root / "ATUALIZAR-KOMA-WINDOWS.cmd").read_text(encoding="utf-8")
    uninstaller = (repo_root / "DESINSTALAR-KOMA-WINDOWS.cmd").read_text(encoding="utf-8")

    assert "install-windows.ps1" in updater
    assert "-Update" in updater
    assert "install-windows.ps1" in uninstaller
    assert "-Uninstall" in uninstaller
