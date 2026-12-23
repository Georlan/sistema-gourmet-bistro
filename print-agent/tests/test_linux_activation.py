from pathlib import Path
import subprocess
import sys

import pytest

if not sys.platform.startswith("linux"):
    pytest.skip("Linux user service recovery", allow_module_level=True)

import linux_activation as activation


def staged(tmp_path, *, previous=True):
    install = tmp_path / "install"
    candidate = install / "runtimes" / "runtime.AAAAAAAA"
    candidate.mkdir(parents=True)
    unit = tmp_path / activation.SERVICE
    recovery = unit.with_name(activation.RECOVERY_UNIT)
    if previous:
        unit.write_bytes(b"prestaged user service")
        (install / "current").symlink_to("runtimes/runtime.OLDOLD00")
    activation._prepare(install, unit, candidate, "inactive", previous)
    unit.write_bytes(b"staged user service")
    recovery.touch()
    activation._set_current(install, f"runtimes/{candidate.name}")
    return install, unit, candidate


def test_uncommitted_worker_hands_off_without_talking_to_systemd(tmp_path, monkeypatch):
    install, unit, candidate = staged(tmp_path)

    def forbidden(*_):
        pytest.fail("an uncommitted worker must not run hardware or call the user manager")

    monkeypatch.setattr(activation, "_ctl", forbidden)
    monkeypatch.setattr(activation, "_probe", forbidden)
    monkeypatch.setattr(activation.os, "execv", forbidden)
    assert activation._serve(install, unit, candidate) == activation.RECOVERY_REQUIRED_EXIT
    assert (candidate / activation.RECOVERY_REQUEST).exists()
    assert unit.read_bytes() == b"staged user service"


@pytest.mark.parametrize("trigger", ["stale", "committed", "active", "activating"])
def test_recovery_ignores_stale_oneshot_or_running_service(tmp_path, monkeypatch, trigger):
    install, unit, candidate = staged(tmp_path)
    if trigger != "stale":
        (candidate / activation.RECOVERY_REQUEST).touch()
    if trigger == "committed":
        (candidate / activation.COMMITTED).touch()
    monkeypatch.setattr(activation, "_service_state", lambda: trigger)
    monkeypatch.setattr(activation, "_ctl", lambda *_: pytest.fail("unsafe recovery"))
    activation._recover_service(install, unit)
    assert unit.read_bytes() == b"staged user service"


@pytest.mark.parametrize("previous", [False, True])
def test_only_failed_pending_worker_can_restore(tmp_path, monkeypatch, previous):
    install, unit, candidate = staged(tmp_path, previous=previous)
    (candidate / activation.RECOVERY_REQUEST).touch()
    calls = []
    monkeypatch.setattr(activation, "_service_state", lambda: "failed")
    monkeypatch.setattr(activation, "_ctl", lambda *args: calls.append(args))
    activation._recover_service(install, unit)
    assert not (install / activation.PENDING).exists()
    if previous:
        assert unit.read_bytes() == b"prestaged user service"
        assert (install / "current").readlink() == Path("runtimes/runtime.OLDOLD00")
        assert calls == [
            ("daemon-reload",),
            ("reset-failed", activation.SERVICE),
            ("start", "--no-block", activation.SERVICE),
        ]
    else:
        assert not unit.exists() and not unit.with_name(activation.RECOVERY_UNIT).exists()
        assert not (install / "current").is_symlink()
        assert calls == [("disable", "--no-reload", activation.SERVICE), ("daemon-reload",)]
    activation._recover_service(install, unit)
    assert len(calls) == (3 if previous else 2)


@pytest.mark.parametrize("stderr, expected", [
    ("Failed to connect to bus: Permission denied", "bus-permission"),
    ("Failed to connect to user scope bus via local transport: Operation not permitted", "bus-permission"),
    ("Failed to connect to bus: No medium found", "bus-unavailable"),
    ("Failed to connect to bus: host unreachable", "bus-error"),
    ("Failed to start unit: Access denied", "permission"),
    ("Unrecognized output or corrupted argument", "failed"),
])
def test_systemd_control_logs_only_fixed_operation_and_category(monkeypatch, stderr, expected):
    def fail(command, **kwargs):
        assert command[:3] == ["systemctl", "--user", "show"]
        assert kwargs["env"]["LC_ALL"] == "C"
        assert kwargs["capture_output"]
        raise subprocess.CalledProcessError(1, command, stderr=stderr + " LOCAL-SENSITIVE-DATA")

    monkeypatch.setattr(activation.subprocess, "run", fail)
    with pytest.raises(activation.SystemdControlError) as error:
        activation._service_state()
    assert str(error.value) == f"systemctl show: {expected} (exit 1)"
