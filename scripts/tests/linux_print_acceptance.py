"""Scoped Debian/Ubuntu installer acceptance; process, HTTP and SQLite are real.

The systemctl double starts the declared ExecStart with its Environment and
WorkingDirectory, and systemd-analyze verifies grammar. Never accesses live
systemd, restaurant credentials, physical printing or production.
"""
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time

from windows_print_acceptance import AGENT_ID, TOKEN, loopback_backend

ROOT = Path(__file__).resolve().parents[2]
UNIT_NAME = "koma-print-agent.service"
SYSTEMCTL = """#!/usr/bin/env python3
import os, pathlib, shlex, signal, subprocess, sys, time
assert sys.argv[1] == "--user" and (sys.argv[2] == "daemon-reload" or "koma-print-agent.service" in sys.argv[3:])
home = pathlib.Path(os.environ["HOME"])
pidpath = home / "pid"
unit = pathlib.Path(os.environ["XDG_CONFIG_HOME"]) / "systemd/user/koma-print-agent.service"
enabled = home / "enabled"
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
    print("active" if active() else "inactive")
elif cmd == "stop":
    if active():
        os.kill(int(pidpath.read_text()), signal.SIGTERM)
        end = time.monotonic() + 3
        while active() and time.monotonic() < end:
            time.sleep(.04)
        assert not active(), "test double could not stop worker"
    pidpath.unlink(missing_ok=True)
elif cmd == "start":
    if not active():
        data = dict()
        env = os.environ.copy()
        for line in unit.read_text().splitlines():
            if line.startswith("Environment="):
                env.update(item.split("=", 1) for item in shlex.split(line.split("=", 1)[1]))
            elif line.startswith(("ExecStart=", "WorkingDirectory=")):
                key, value = line.split("=", 1)
                data[key] = shlex.split(value) if key == "ExecStart" else [value]
        with (home / "worker.log").open("a") as f:
            process = subprocess.Popen(data["ExecStart"], cwd=data["WorkingDirectory"][0], env=env,
                                       stdin=subprocess.DEVNULL, stdout=f, stderr=f, start_new_session=True)
        pidpath.write_text(str(process.pid))
elif cmd == "enable":
    if os.getenv("KOMA_LAB_FAIL_ENABLE"):
        # The parent confirms the queue has not dispatched while the candidate
        # is online but not yet committed.
        (home / "failed-enable-entered").touch()
        end = time.monotonic() + 8
        while not (home / "failed-enable-release").exists() and time.monotonic() < end:
            time.sleep(.05)
        sys.exit(1)
    enabled.touch()
elif cmd == "is-enabled":
    sys.exit(not enabled.exists())
elif cmd == "daemon-reload":
    if unit.exists() and os.getenv("KOMA_LAB_VERIFY_UNIT") == "1":
        subprocess.run(["systemd-analyze", "--user", "verify", str(unit)], check=True)
else:
    raise AssertionError(cmd)
"""


def wait(predicate, label, timeout=15):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(.1)
    raise AssertionError(label)


def main():
    agent = ROOT / "print-agent"
    expected = next(line.split('"')[1] for line in (agent / "api_client.py").read_text().splitlines()
                    if line.startswith("AGENT_VERSION"))
    with tempfile.TemporaryDirectory(prefix="koma-linux-acceptance-") as dirpath, loopback_backend() as (backend, url):
        temp = Path(dirpath)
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
            # No previous runtime: pin dependencies, prove main imports before
            # starting and launch the package's actual process.
            check(install(agent), ok=True)
            assert module.is_file() and json.loads(status.read_text())["version"] == expected
            backend.enqueue("first-job")
            wait(lambda: rows() == [("first-job", 1)], "first job was not confirmed")
            tree = set(output.glob("*.txt"))
            assert len(tree) == 1
            persisted = (cred.read_bytes(), cfg.read_bytes(), journal.stat().st_ino)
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
            with subprocess.Popen(["bash", str(agent / "install-linux.sh"), "--update"],
                                  env=env | {"KOMA_LAB_FAIL_ENABLE": "1"}, text=True,
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as failed:
                try:
                    wait(lambda: (home / "failed-enable-entered").exists(), "activation never reached enable")
                    time.sleep(1.5)
                    assert backend.count("claims", expected) == seen_claims
                    assert set(output.glob("*.txt")) == tree
                finally:
                    (home / "failed-enable-release").touch()
                print(failed.communicate(timeout=30)[0], flush=True)
                assert failed.returncode != 0
            assert installed.readlink() == predecessor[0] and user_unit.read_bytes() == predecessor[1]
            assert (home / "pid").read_text() != predecessor[2]
            wait(lambda: rows() == [("first-job", 1), ("rollback-job", 1)], "rolled-back worker did not process")
            assert backend.count("claims", expected) >= seen_claims
            assert len(set(output.glob("*.txt"))) == 2

            # A successful replacement must leave the shared journal and
            # credentials intact; replay the old work and send new work.
            ctl("stop", UNIT_NAME)
            check(install(agent, "--update"), ok=True)
            assert installed.readlink() != predecessor[0]
            assert (cred.read_bytes(), cfg.read_bytes(), journal.stat().st_ino) == persisted
            backend.enqueue("first-job")
            backend.enqueue("next-job")
            wait(lambda: rows() == [("first-job", 1), ("next-job", 1), ("rollback-job", 1)],
                 "new worker did not complete the next job")
            files = set(output.glob("*.txt"))
            assert len(files) == 3 and tree.issubset(files)
            print("Linux acceptance passed: clean bootstrap, blocked active upgrade, failure before and during activation, rollback, preserved state and no duplicate.", flush=True)
        finally:
            ctl("stop", UNIT_NAME)


if __name__ == "__main__":
    main()
