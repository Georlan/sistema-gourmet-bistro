"""Opt-in acceptance on an ephemeral Linux user, using genuine systemd.

Run only under a disposable koma-print-qa user on a hosted Ubuntu runner.
The agent receives only synthetic credentials for an in-process loopback API
and uses the file transport. A service restart is not a host reboot.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import pwd
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time

from linux_print_acceptance import LinuxState
from windows_print_acceptance import AGENT_ID, TOKEN, loopback_backend

UNIT = "koma-print-agent.service"


def systemctl(*args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["systemctl", "--user", *args],
        text=True, capture_output=True, check=check, timeout=25,
    )


def wait_for(check, message: str) -> None:
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        if check():
            return
        time.sleep(0.2)
    raise AssertionError(message)


def main() -> None:
    account = pwd.getpwuid(os.getuid())
    assert os.environ.get("KOMA_PRINT_EPHEMERAL_SYSTEMD_TEST") == "1"
    assert account.pw_name == "koma-print-qa" and os.getuid() != 0
    home = Path(account.pw_dir)
    assert Path.home() == home
    package = Path(sys.argv[1]).resolve()
    check_crash = "--expect-crash-recovery" in sys.argv[2:]
    app = home / ".local/share/koma-print-agent"
    config_dir = home / ".config/koma-print-agent"
    assert not app.exists() and not config_dir.exists()
    assert not (home / ".config/systemd/user" / UNIT).exists()
    assert systemctl("show", UNIT, "-p", "LoadState", "--value", check=False).stdout.strip() == "not-found"
    assert package.is_dir() and (package / "install-linux.sh").is_file()
    runtime = sys.executable

    with tempfile.TemporaryDirectory(dir=home) as folder, loopback_backend(LinuxState) as (backend, url):
        notes = Path(folder)
        output = notes / "tickets"
        config_dir.mkdir(parents=True, mode=0o700)
        credentials = config_dir / "credentials.json"
        credentials.write_text(json.dumps({"agent_token": TOKEN, "agent_id": AGENT_ID}))
        credentials.chmod(0o600)
        app.mkdir(parents=True)
        settings = app / "config.json"
        settings.write_text(json.dumps({"api_url": url, "adapter": "file", "output_dir": str(output)}))
        journal = app / "journal.db"
        status_file = config_dir / "status.json"

        def ctl_state() -> str:
            return systemctl("show", UNIT, "-p", "ActiveState", "--value").stdout.strip()

        def completed(*ids: str) -> bool:
            if not journal.exists():
                return False
            with sqlite3.connect(journal, timeout=2) as db:
                # The file may exist before SQLite commits its schema.
                try:
                    return db.execute("SELECT job_id FROM journal_jobs WHERE confirmed_backend=1 ORDER BY job_id").fetchall() == [(i,) for i in sorted(ids)]
                except sqlite3.OperationalError:
                    return False

        def connected() -> bool:
            try:
                state = json.loads(status_file.read_text())
            except (OSError, ValueError):
                return False
            return state.get("state") == "connected" and ctl_state() == "active"

        try:
            # Test the script exactly as extracted from this candidate ZIP.
            env = os.environ | {"PYTHON_BIN": runtime}
            subprocess.run(["bash", str(package / "install-linux.sh")], env=env, check=True, timeout=85)
            assert systemctl("is-enabled", UNIT).stdout.strip() == "enabled"
            wait_for(connected, "real systemd service did not acknowledge loopback heartbeat")
            backend.enqueue("before")
            wait_for(lambda: completed("before"), "real systemd service did not confirm first synthetic job")
            printed = set(output.glob("*.txt"))
            assert len(printed) == 1

            # Restart the real unit and assert its PID is replaced, not just a
            # heartbeat from a prior process. No actual host reboot is claimed.
            old_pid = systemctl("show", UNIT, "-p", "MainPID", "--value").stdout.strip()
            systemctl("stop", UNIT)
            assert ctl_state() == "inactive"
            status_file.unlink(missing_ok=True)
            systemctl("start", UNIT)
            wait_for(connected, "real systemd service did not reconnect after service restart")
            new_pid = systemctl("show", UNIT, "-p", "MainPID", "--value").stdout.strip()
            assert old_pid != new_pid and new_pid.isdigit() and int(new_pid) > 0
            backend.enqueue("before")
            backend.enqueue("after")
            wait_for(lambda: completed("before", "after"), "real systemd service lost a queued job after restart")
            final = set(output.glob("*.txt"))
            assert len(final) == 2 and printed.issubset(final)
            print("PASS: native Linux user service, heartbeat, real systemd stop/start, journal and dedup; no reboot or paper.", flush=True)
            if check_crash:
                # A thin wrapper creates a barrier at installer enable. All
                # other commands still go to the *real* user service manager.
                shims = notes / "installer-barrier"
                shims.mkdir()
                shim = shims / "systemctl"
                shim.write_text("""#!/usr/bin/env bash
set -eu
if [[ "$*" == "--user enable koma-print-agent.service" ]]; then
    : > "$KOMA_TEST_ENABLE_REACHED"
    for _ in {1..120}; do
        [[ -f "$KOMA_TEST_ENABLE_RELEASE" ]] && exit 92
        sleep 0.1
    done
    exit 92
fi
exec "$KOMA_TEST_REAL_SYSTEMCTL" "$@"
""")
                shim.chmod(0o755)
                original_target = (app / "current").readlink()
                original_unit = (home / ".config/systemd/user" / UNIT).read_bytes()
                original_credentials = credentials.read_bytes()
                original_configuration = settings.read_bytes()
                original_inode = journal.stat().st_ino
                systemctl("stop", UNIT)
                assert ctl_state() == "inactive"
                reached = notes / "enable-reached"
                release = notes / "enable-release"
                real_systemctl = shutil.which("systemctl")
                assert real_systemctl is not None
                fixture_env = env | {
                    "PATH": str(shims) + os.pathsep + env["PATH"],
                    "KOMA_TEST_ENABLE_REACHED": str(reached),
                    "KOMA_TEST_ENABLE_RELEASE": str(release),
                    "KOMA_TEST_REAL_SYSTEMCTL": real_systemctl,
                }
                backend.enqueue("during-install")
                with subprocess.Popen(
                    ["bash", str(package / "install-linux.sh"), "--update"],
                    env=fixture_env, start_new_session=True,
                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                ) as interrupted:
                    try:
                        wait_for(reached.exists, "candidate never reached pre-commit enable barrier")
                        assert set(output.glob("*.txt")) == final
                        assert not status_file.exists() or json.loads(status_file.read_text()).get("state") != "connected"
                        # At this barrier the installer holds the lock and
                        # the candidate never touched the print queue. A
                        # clean manager stop cannot interrupt its predecessor.
                        systemctl("stop", UNIT)
                    finally:
                        if interrupted.poll() is None:
                            # Only the fixture installer process group is
                            # terminated. systemd owns a separate process.
                            os.killpg(interrupted.pid, signal.SIGKILL)
                            interrupted.wait(timeout=5)
                        release.touch()
                        captured, _ = interrupted.communicate(timeout=20)
                        print(captured, flush=True)
                # Restart real service to drop the candidate's in-memory
                # state. This does not reboot the hosted runner.
                systemctl("start", UNIT, check=False)
                wait_for(lambda: (app / "current").is_symlink()
                         and (app / "current").readlink() == original_target
                         and connected(), "approved predecessor did not resume on real systemd")
                assert (home / ".config/systemd/user" / UNIT).read_bytes() == original_unit
                assert journal.stat().st_ino == original_inode
                assert credentials.read_bytes() == original_credentials
                assert settings.read_bytes() == original_configuration
                wait_for(lambda: completed("before", "after", "during-install"),
                         "real recovery did not consume the held synthetic document")
                after_crash = set(output.glob("*.txt"))
                assert len(after_crash) == 3 and final.issubset(after_crash)
                print("PASS: actual systemd recovered from abrupt installer interruption, no duplicate and queue resumed.", flush=True)

        except Exception:
            diagnostic = subprocess.run(
                ["journalctl", "--user", "-u", UNIT, "-u", "koma-print-agent-recover.service",
                 "--no-pager", "-n", "60"],
                text=True, capture_output=True, timeout=20,
            )
            print(diagnostic.stdout, file=sys.stderr)
            raise
        finally:
            systemctl("disable", "--now", UNIT, check=False)


if __name__ == "__main__":
    main()
