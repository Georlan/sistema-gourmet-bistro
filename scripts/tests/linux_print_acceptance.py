"""Scoped Debian/Ubuntu installer acceptance; process, HTTP and SQLite are real.

The systemctl double starts the declared ExecStart with its Environment and
WorkingDirectory, and systemd-analyze verifies grammar. Never accesses live
systemd, restaurant credentials, physical printing or production.
"""
import json
import os
from pathlib import Path
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
from zipfile import ZipFile

from collections import Counter

from windows_print_acceptance import AGENT_ID, TOKEN, State, loopback_backend

ROOT = Path(__file__).resolve().parents[2]
UNIT_NAME = "koma-print-agent.service"
SYSTEMCTL = """#!/usr/bin/env python3
import json, os, pathlib, shlex, signal, subprocess, sys, time
service = "koma-print-agent.service"
recovery = "koma-print-agent-recover.service"
assert sys.argv[1] == "--user" and (sys.argv[2] == "daemon-reload" or any(s in sys.argv[3:] for s in (service, recovery)))
home = pathlib.Path(os.environ["HOME"])
pidpath = home / "pid"
unit = pathlib.Path(os.environ["XDG_CONFIG_HOME"]) / "systemd/user/koma-print-agent.service"
enabled = home / "enabled"
failed = home / "failed"
log = home / "systemctl.log"
with log.open("a") as f:
    f.write(sys.argv[2] + "\\n")
def active():
    try:
        pid = int(pidpath.read_text())
        return pathlib.Path(f"/proc/{pid}/stat").read_text().split(") ", 1)[1][0] != "Z"
    except FileNotFoundError:
        return False
cmd = sys.argv[2]
if cmd == "show":
    if ((home / "hold-approved-check").exists() and os.getenv("KOMA_LAB_HOLD_COMMITTED")):
        app = pathlib.Path(os.environ["XDG_DATA_HOME"]) / "koma-print-agent"
        if (app / "current" / ".activated").is_file():
            (home / "approved-check-entered").touch()
            while not (home / "approved-check-release").exists():
                time.sleep(.05)
    try:
        if "MainPID" in sys.argv:
            print(pidpath.read_text() if active() else "0", flush=True)
        else:
            print("active" if active() else "failed" if failed.exists() and unit.exists() else "inactive", flush=True)
    except BrokenPipeError:
        os._exit(0)  # The post-commit SIGKILL fixture closed the installer's stdout pipe.
elif cmd == "stop":
    if active():
        os.kill(int(pidpath.read_text()), signal.SIGTERM)
        end = time.monotonic() + 3
        while active() and time.monotonic() < end:
            time.sleep(.04)
        assert not active(), "test double could not stop worker"
    pidpath.unlink(missing_ok=True)
elif cmd == "start":
    for_recovery = recovery in sys.argv
    if for_recovery or not active():
        selected = unit.with_name(recovery) if for_recovery else unit
        data = dict()
        env = os.environ.copy()
        for line in selected.read_text().splitlines():
            if line.startswith("Environment="):
                assignments = (item.split("=", 1) for item in shlex.split(line.split("=", 1)[1]))
                env.update((key, os.environ["XDG_RUNTIME_DIR"] if value == "%t" else value)
                           for key, value in assignments)
            elif line.startswith("UnsetEnvironment="):
                for name in shlex.split(line.split("=", 1)[1]):
                    env.pop(name, None)
            elif line.startswith(("ExecStart=", "WorkingDirectory=", "OnFailure=")):
                key, value = line.split("=", 1)
                data[key] = shlex.split(value) if key == "ExecStart" else [value]
        # Only inside this fixture; real user units use the declared system PATH.
        env["PATH"] = os.environ["PATH"]
        with (home / "worker.log").open("a") as f:
            if for_recovery:
                subprocess.run(data["ExecStart"], cwd=data["WorkingDirectory"][0], env=env,
                               stdin=subprocess.DEVNULL, stdout=f, stderr=f, check=True)
            else:
                failed.unlink(missing_ok=True)
                pidpath.unlink(missing_ok=True)
                code = """ + repr('import json, os, pathlib, subprocess, sys\npid_file, failed_file, systemctl, recovery, handoff, encoded_argv = sys.argv[1:]\npidpath, failed = pathlib.Path(pid_file), pathlib.Path(failed_file)\nchild = subprocess.Popen(json.loads(encoded_argv), stdin=subprocess.DEVNULL)\npidpath.write_text(str(child.pid))\nif child.wait() == 74 and handoff == recovery:\n    failed.touch()\n    subprocess.run([systemctl, "--user", "start", recovery], check=True)\n') + """
                manager = subprocess.Popen(
                    [sys.executable, "-c", code, str(pidpath), str(failed), __file__, recovery,
                     data.get("OnFailure", [""])[0], json.dumps(data["ExecStart"])],
                    cwd=data["WorkingDirectory"][0], env=env,
                    stdin=subprocess.DEVNULL, stdout=f, stderr=f, start_new_session=True)
                deadline = time.monotonic() + 3
                while manager.poll() is None and not pidpath.exists() and time.monotonic() < deadline:
                    time.sleep(.01)
elif cmd == "reset-failed":
    failed.unlink(missing_ok=True)
elif cmd == "enable":
    if os.getenv("KOMA_LAB_HOLD_COMMITTED"):
        (home / "hold-approved-check").touch()
    if os.getenv("KOMA_LAB_HOLD_ENABLE"):
        # Enablement might already be persisted when the installer dies.
        enabled.touch()
        (home / "held-enable-entered").touch()
        end = time.monotonic() + 15
        while not (home / "held-enable-release").exists() and time.monotonic() < end:
            time.sleep(.05)
    if os.getenv("KOMA_LAB_FAIL_ENABLE"):
        # The parent confirms the queue has not dispatched while the candidate
        # is online but not yet committed.
        (home / "failed-enable-entered").touch()
        end = time.monotonic() + 8
        while not (home / "failed-enable-release").exists() and time.monotonic() < end:
            time.sleep(.05)
        sys.exit(1)
    enabled.touch()
elif cmd == "disable":
    enabled.unlink(missing_ok=True)
elif cmd == "is-enabled":
    sys.exit(not enabled.exists())
elif cmd == "daemon-reload":
    if unit.exists() and os.getenv("KOMA_LAB_VERIFY_UNIT") == "1":
        selected = [str(path) for path in (unit, unit.with_name(recovery)) if path.exists()]
        subprocess.run(["systemd-analyze", "--user", "verify", *selected], check=True)
else:
    raise AssertionError(cmd)
"""



class LinuxState(State):
    def __init__(self):
        super().__init__()
        self.probes = Counter()
        self.heartbeats = Counter()
        self.command_calls = Counter()

    def respond(self, method, path, headers, body):
        version = headers.get("User-Agent", "").removeprefix("KomaPrintAgent/")
        if headers.get("X-Agent-Token") == TOKEN:
            with self.lock:
                if method == "GET" and path == "/api/print-agents/simulator/agent-feed":
                    observed = "2026-11-29T18:00:00+00:00"
                    self.probes[version] += 1
                    return 200, {"observed_at": observed, "cursor": {"created_at": observed, "id": ""}, "items": []}
                if method == "POST" and path == "/api/print-agents/heartbeat":
                    self.heartbeats[version] += 1
                if method == "POST" and path.startswith("/api/print-agents/actions/"):
                    self.command_calls[version] += 1
        status, payload = super().respond(method, path, headers, body)
        if status == 200 and path == "/api/print-agents/heartbeat":
            # A pending hardware instruction must not be ordered or acknowledged
            # by a staging process. Tests assert zero presence and commands.
            payload["command"] = {"id": "stage-do-not-run", "action": "unsupported-fixture"}
        return status, payload



def wait(predicate, label, timeout=15):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(.1)
    raise AssertionError(label)


def acceptance(*, clean_interrupt=False):
    with tempfile.TemporaryDirectory(prefix="koma-linux-acceptance-") as dirpath, loopback_backend(LinuxState) as (backend, url):
        temp = Path(dirpath)
        bundle = temp / "KOMA-print-agent.zip"
        subprocess.run([sys.executable, str(ROOT / "scripts/package_print_agent.py"),
                        "--output", str(bundle)], check=True, capture_output=True, timeout=20)
        with ZipFile(bundle) as archive:
            archive.extractall(temp / "bundle")
        agent = temp / "bundle/print-agent"
        expected = next(line.split('"')[1] for line in (agent / "api_client.py").read_text().splitlines()
                        if line.startswith("AGENT_VERSION"))
        home = temp / "home with space"
        data = home / ".local/share"
        config = home / ".config"
        app = data / "koma-print-agent"
        user_unit = config / "systemd/user" / UNIT_NAME
        app.mkdir(parents=True)
        cred = config / "koma-print-agent/credentials.json"
        cred.parent.mkdir(parents=True)
        cred.write_text(json.dumps({"agent_token": TOKEN, "agent_id": AGENT_ID}))
        cred.chmod(0o600)
        cfg = app / "config.json"
        output = temp / "output"
        cfg.write_text(json.dumps({"api_url": url, "adapter": "file", "output_dir": str(output)}))
        command_dir = temp / "bin"
        command_dir.mkdir()
        systemctl = command_dir / "systemctl"
        systemctl.write_text(SYSTEMCTL)
        systemctl.chmod(0o755)
        env = {key: value for key, value in os.environ.items()
               if not key.startswith(("KOMA_", "XDG_")) or key == "KOMA_LAB_VERIFY_UNIT"}
        runtime = home / "runtime"
        runtime.mkdir(mode=0o700)
        env.update(XDG_RUNTIME_DIR=str(runtime), HOME=str(home), XDG_CONFIG_HOME=str(config), XDG_DATA_HOME=str(data),
                   PATH=str(command_dir) + os.pathsep + env["PATH"], PYTHON_BIN=sys.executable)
        installed = app / "current"
        pending = app / ".linux-activation-pending"
        module = installed / "retry_budget.py"
        journal = app / "journal.db"
        status = cred.with_name("status.json")

        def ctl(*args):
            return subprocess.run([str(systemctl), "--user", *args], env=env, check=True,
                                  capture_output=True, text=True, timeout=15)

        def install(source, *args, **overrides):
            return subprocess.run(["bash", str(source / "install-linux.sh"), *args],
                                  env=env | overrides, text=True, capture_output=True, timeout=65)

        def check(result, *, ok):
            print(result.stdout + result.stderr, flush=True)
            assert (result.returncode == 0) is ok, result

        def rows():
            with sqlite3.connect(journal) as db:
                return db.execute("SELECT job_id, confirmed_backend FROM journal_jobs ORDER BY job_id").fetchall()

        try:
            if clean_interrupt:
                # A first install has no approved predecessor. Preserve local
                # authorization/config but never leave a ghost enabled service.
                backend.enqueue("first-retry-after-crash")
                saved = (cred.read_bytes(), cfg.read_bytes())
                with subprocess.Popen(["bash", str(agent / "install-linux.sh")],
                                      env=env | {"KOMA_LAB_HOLD_ENABLE": "1"}, text=True,
                                      stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as interrupted:
                    try:
                        wait(lambda: (home / "held-enable-entered").exists(), "clean installer never reached enable")
                        assert pending.exists() and (home / "enabled").exists()
                        assert (installed / ".activation-probed").exists() and not status.exists()
                        interrupted.kill()
                    finally:
                        (home / "held-enable-release").touch()
                    print(interrupted.communicate(timeout=10)[0], flush=True)
                    assert interrupted.returncode == -signal.SIGKILL
                wait(lambda: not pending.exists(), "clean install never recovered its interrupted activation")
                wait(lambda: ctl("show", UNIT_NAME).stdout.strip() == "inactive", "guard did not finish")
                assert not user_unit.exists() and not user_unit.with_name("koma-print-agent-recover.service").exists()
                assert not installed.is_symlink() and not (home / "enabled").exists()
                assert (cred.read_bytes(), cfg.read_bytes()) == saved
                assert not journal.exists() and not status.exists()
                assert all(backend.count(group, expected) == 0 for group in ("claims", "heartbeats", "command_calls"))
                check(install(agent), ok=True)
                wait(lambda: rows() == [("first-retry-after-crash", 1)], "retry did not recover the queued job")
                assert len(set(output.glob("*.txt"))) == 1
                print("Linux cold install: interrupted enablement retired; untouched queue, pairing and config recovered on retry.", flush=True)
                return

            # No previous runtime: pin dependencies, prove main imports before
            # starting and launch the package's actual process.
            check(install(agent), ok=True)
            assert module.is_file() and json.loads(status.read_text())["version"] == expected
            backend.enqueue("first-job")
            wait(lambda: rows() == [("first-job", 1)], "first job was not confirmed")
            tree = set(output.glob("*.txt"))
            assert len(tree) == 1
            persisted = (cred.read_bytes(), cfg.read_bytes(), journal.stat().st_ino)
            # Preserve and restore a legacy unit which has no new guard.
            # It still uses the ordinary production main.py and worker lock.
            ctl("stop", UNIT_NAME)
            old_version = "2099.09.09.1"
            runtime_dir = installed.resolve()
            old_api = runtime_dir / "api_client.py"
            old_api.write_text(old_api.read_text().replace(f'AGENT_VERSION = "{expected}"',
                                                          f'AGENT_VERSION = "{old_version}"'))
            shutil.rmtree(runtime_dir / "__pycache__", ignore_errors=True)
            text = user_unit.read_text()
            line = next(line for line in text.splitlines() if line.startswith("ExecStart="))
            text = text.replace(line, f'ExecStart="{runtime_dir}/.venv/bin/python" "{runtime_dir}/main.py"')
            user_unit.write_text(text)
            ctl("daemon-reload")
            ctl("start", UNIT_NAME)
            wait(lambda: backend.count("accepts", old_version) > 0, "legacy daemon did not start")
            predecessor = (installed.readlink(), user_unit.read_bytes(), (home / "pid").read_text())
            launches = (home / "systemctl.log").read_text().splitlines().count("start")

            # A dependency failure and an active service both leave the
            # already-running worker and its unit untouched.
            broken = temp / "broken"
            shutil.copytree(agent, broken, ignore=shutil.ignore_patterns("__pycache__"))
            with (broken / "requirements.txt").open("a") as f:
                f.write("\nkoma-print-lab-unavailable-fixture==1\n")
            check(install(broken, "--update", PIP_NO_INDEX="1", PIP_FIND_LINKS=""), ok=False)
            check(install(agent, "--update"), ok=False)
            assert predecessor == (installed.readlink(), user_unit.read_bytes(), (home / "pid").read_text())
            assert (home / "systemctl.log").read_text().splitlines().count("start") == launches

            # Force failure *after* the candidate has started and acknowledged
            # connectivity. It must not claim while still uncommitted. The
            # previous unit and runtime come back, then handle the queued job.
            ctl("stop", UNIT_NAME)
            # The shell double counts requests through the real loopback API.
            backend.enqueue("rollback-job")
            seen_claims = backend.count("claims", expected)
            seen_heartbeats = backend.count("heartbeats", expected)
            seen_commands = backend.count("command_calls", expected)
            with subprocess.Popen(["bash", str(agent / "install-linux.sh"), "--update"],
                                  env=env | {"KOMA_LAB_FAIL_ENABLE": "1"}, text=True,
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as failed:
                try:
                    wait(lambda: (home / "failed-enable-entered").exists(), "activation never reached enable")
                    time.sleep(1.5)
                    assert backend.count("claims", expected) == seen_claims
                    assert backend.count("heartbeats", expected) == seen_heartbeats
                    assert backend.count("command_calls", expected) == seen_commands
                    assert not status.exists()
                    assert set(output.glob("*.txt")) == tree
                finally:
                    (home / "failed-enable-release").touch()
                print(failed.communicate(timeout=30)[0], flush=True)
                assert failed.returncode != 0
            assert installed.readlink() == predecessor[0] and user_unit.read_bytes() == predecessor[1]
            assert (home / "pid").read_text() != predecessor[2]
            assert not pending.exists()
            wait(lambda: rows() == [("first-job", 1), ("rollback-job", 1)], "rolled-back worker did not process")
            assert backend.count("claims", expected) >= seen_claims
            assert len(set(output.glob("*.txt"))) == 2

            # Crash after the installed service authenticated but before the
            # activation decision. Simulate the manager losing that process
            # as well, then starting exactly the pending unit on restart.
            ctl("stop", UNIT_NAME)
            backend.enqueue("after-crash")
            baseline = tuple(backend.count(group, expected)
                             for group in ("claims", "heartbeats", "command_calls"))
            with subprocess.Popen(["bash", str(agent / "install-linux.sh"), "--update"],
                                  env=env | {"KOMA_LAB_HOLD_ENABLE": "1"}, text=True,
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as interrupted:
                try:
                    wait(lambda: (home / "held-enable-entered").exists(), "installer never reached enable")
                    assert pending.exists() and not (installed / ".activated").exists()
                    assert (installed / ".activation-probed").is_file() and not status.exists()
                    assert tuple(backend.count(group, expected)
                                 for group in ("claims", "heartbeats", "command_calls")) == baseline
                    ctl("stop", UNIT_NAME)
                    interrupted.kill()
                finally:
                    (home / "held-enable-release").touch()
                print(interrupted.communicate(timeout=10)[0], flush=True)
                assert interrupted.returncode == -signal.SIGKILL
            ctl("start", UNIT_NAME)
            wait(lambda: rows() == [("after-crash", 1), ("first-job", 1), ("rollback-job", 1)],
                 "ordinary systemd restart did not restore and run the previous runtime")
            assert installed.readlink() == predecessor[0] and user_unit.read_bytes() == predecessor[1]
            assert not pending.exists() and (home / "enabled").exists()
            assert tuple(backend.count(group, expected)
                         for group in ("claims", "heartbeats", "command_calls")) == baseline
            assert backend.count("completions", (old_version, "after-crash")) == 1
            assert len(set(output.glob("*.txt"))) == 3

            # A successful replacement must leave the shared journal and
            # credentials intact; replay the old work and send new work.
            ctl("stop", UNIT_NAME)
            check(install(agent, "--update"), ok=True)
            assert installed.readlink() != predecessor[0]
            assert (cred.read_bytes(), cfg.read_bytes(), journal.stat().st_ino) == persisted
            backend.enqueue("first-job")
            backend.enqueue("next-job")
            wait(lambda: rows() == [("after-crash", 1), ("first-job", 1), ("next-job", 1), ("rollback-job", 1)],
                 "new worker did not complete the next job")
            files = set(output.glob("*.txt"))
            assert len(files) == 4 and tree.issubset(files)
            # Interrupt just after the approved choice, when the real worker
            # may already touch the queue. A restart must keep the new runtime
            # and must not replay a job the journal already acknowledged.
            ctl("stop", UNIT_NAME)
            with subprocess.Popen(["bash", str(agent / "install-linux.sh"), "--update"],
                                  env=env | {"KOMA_LAB_HOLD_COMMITTED": "1"}, text=True,
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as interrupted:
                try:
                    wait(lambda: (home / "approved-check-entered").exists(), "installer never committed")
                    approved = installed.readlink()
                    approved_unit = user_unit.read_bytes()
                    assert (installed / ".activated").exists() and not pending.exists()
                    backend.enqueue("committed-before-death")
                    wait(lambda: backend.count("completions", (expected, "committed-before-death")) == 1,
                         "committed runtime never processed work")
                    interrupted.kill()
                finally:
                    (home / "approved-check-release").touch()
                print(interrupted.communicate(timeout=10)[0], flush=True)
                assert interrupted.returncode == -signal.SIGKILL
            committed_files = set(output.glob("*.txt"))
            assert len(committed_files) == 5
            ctl("stop", UNIT_NAME)
            backend.enqueue("committed-before-death")
            backend.enqueue("committed-after-restart")
            ctl("start", UNIT_NAME)
            wait(lambda: backend.count("completions", (expected, "committed-after-restart")) == 1,
                 "approved runtime did not resume after restart")
            assert installed.readlink() == approved and user_unit.read_bytes() == approved_unit
            assert (cred.read_bytes(), cfg.read_bytes(), journal.stat().st_ino) == persisted
            assert len(set(output.glob("*.txt"))) == 6 and committed_files.issubset(set(output.glob("*.txt")))
            print("Linux acceptance passed: clean bootstrap, blocked active upgrade, failure before and during activation, rollback, preserved state and no duplicate.", flush=True)
        except Exception:
            for filename in ("worker.log", "systemctl.log"):
                log = home / filename
                if log.exists():
                    print(f"{filename}:\n" + log.read_text(), flush=True)
            raise
        finally:
            ctl("stop", UNIT_NAME)


if __name__ == "__main__":
    acceptance()
    acceptance(clean_interrupt=True)
