"""Recover the Linux user service's interrupted local activation, before dispatch."""
from __future__ import annotations

import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

SERVICE = "koma-print-agent.service"
PENDING = ".linux-activation-pending"
COMMITTED = ".activated"
PROBED = ".activation-probed"
RUNTIME_NAME = re.compile(r"runtime\.[a-zA-Z0-9]{8}")


def _sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _write_atomic(path, content, mode=0o600):
    # Persist both the contents and the rename before relying on this decision.
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".koma-", delete=False) as handle:
        temp = Path(handle.name)
        try:
            os.fchmod(handle.fileno(), mode)
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
            os.replace(temp, path)
            _sync_dir(path.parent)
        finally:
            temp.unlink(missing_ok=True)


def _unlink(path):
    path.unlink(missing_ok=True)
    _sync_dir(path.parent)


def _set_current(install, target):
    current = install / "current"
    if target is None:
        _unlink(current)
        return
    # Use one filesystem for the rename and never follow the previous link.
    with tempfile.TemporaryDirectory(dir=install, prefix=".koma-link-") as directory:
        link = Path(directory) / "link"
        link.symlink_to(target)
        os.replace(link, current)
        _sync_dir(install)


def _pending(install):
    try:
        name = (install / PENDING).read_text(encoding="ascii").strip()
    except FileNotFoundError:
        return None
    if not RUNTIME_NAME.fullmatch(name):
        raise ValueError("registro local de ativação inválido")
    candidate = install / "runtimes" / name
    if candidate.is_symlink() or not candidate.is_dir():
        raise ValueError("runtime da ativação não encontrado")
    return candidate


def _metadata(candidate):
    state = json.loads((candidate / ".activation-backup.json").read_bytes())
    if (not isinstance(state, dict) or state.get("schema") != 1
            or type(state.get("had_unit")) is not bool
            or type(state.get("restart_previous")) is not bool
            or type(state.get("previous_enabled")) is not bool
            or not (state.get("target") is None or isinstance(state["target"], str))
            or type(state.get("unit_mode")) is not int):
        raise ValueError("cópia anterior da ativação inválida")
    return state


def _ctl(*args):
    subprocess.run(["systemctl", "--user", *args], check=True, timeout=15)


def _restore(install, unit, candidate, *, from_service):
    state = _metadata(candidate)
    if not state["previous_enabled"] and unit.exists():
        _ctl("disable", "--no-reload", SERVICE)
    _set_current(install, state["target"])
    if state["had_unit"]:
        _write_atomic(unit, (candidate / ".activation-previous.service").read_bytes(),
                      mode=state["unit_mode"])
    else:
        _unlink(unit)
    _ctl("daemon-reload")
    _unlink(install / PENDING)
    print("[KÔMA] Ativação interrompida. Configuração anterior restaurada.", flush=True)
    if state["restart_previous"]:
        # Restart only our service guard, never a legacy worker. An
        # installer renewing a previously stopped unit requests start.
        # --no-block avoids waiting on the guard's own unit to retire.
        _ctl("restart" if from_service else "start", "--no-block", SERVICE)


def _resolve_pending(install, unit, *, from_service=False):
    candidate = _pending(install)
    if candidate is None:
        return
    if (candidate / COMMITTED).is_file():
        _unlink(install / PENDING)
    else:
        _restore(install, unit, candidate, from_service=from_service)


def _prepare(install, unit, candidate, state, enabled):
    if _pending(install) is not None:
        raise ValueError("a ativação anterior ainda precisa de recuperação")
    current = install / "current"
    had_unit = unit.is_file()
    mode = (unit.stat().st_mode & 0o777) if had_unit else 0o644
    if had_unit:
        _write_atomic(candidate / ".activation-previous.service", unit.read_bytes())
    record = {"schema": 1, "target": os.readlink(current) if current.is_symlink() else None,
              "had_unit": had_unit, "unit_mode": mode, "previous_enabled": enabled,
              "restart_previous": had_unit and enabled and state == "inactive"}
    _write_atomic(candidate / ".activation-backup.json", json.dumps(record).encode())
    _sync_dir(candidate.parent)
    _write_atomic(install / PENDING, candidate.name.encode("ascii") + b"\n")


def _probe():
    # Opening the read-only feed with no cursor returns a server cursor and no
    # jobs. Unlike /heartbeat, it cannot announce this unapproved worker as
    # online, touch hardware commands, confirm jobs or change pairing state.
    from api_client import AgentAuthenticationError, KomaApiClient
    from config import AgentConfig

    config = AgentConfig.load()
    client = KomaApiClient(config.api_url, config.agent_token)
    try:
        feed = client.get_simulator_feed(limit=1)
    except AgentAuthenticationError:
        return False
    finally:
        client.session.close()
    return (isinstance(feed, dict) and isinstance(feed.get("observed_at"), str)
            and isinstance(feed.get("cursor"), dict) and feed.get("items") == [])


def _serve(install, unit, candidate):
    with (install / ".install.lock").open("ab") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            if not (candidate / COMMITTED).is_file() and _pending(install) == candidate:
                if not _probe():
                    return 2
                _write_atomic(candidate / PROBED, b"ok\n")
            # Only the installer commits. Upon its death, the kernel releases
            # the lock so this same start can recover without any extra timer.
            fcntl.flock(lock, fcntl.LOCK_EX)
        _resolve_pending(install, unit, from_service=True)
        current = install / "current"
        if (not (candidate / COMMITTED).is_file() or not current.is_symlink()
                or os.readlink(current) != f"runtimes/{candidate.name}"):
            return 2
    os.environ.pop("KOMA_PRINT_ACTIVATION_FILE", None)
    os.execv(sys.executable, [sys.executable, str(candidate / "main.py")])


def _pair_if_needed():
    # Only clean first installs call this. No heartbeat or operational loop.
    from agent_runtime import AgentAlreadyRunning, single_instance
    from config import AgentConfig
    from pairing import pair_agent

    try:
        with single_instance():
            return 0 if AgentConfig.load().agent_token or pair_agent() else 2
    except AgentAlreadyRunning:
        print("[KÔMA] Outro conector já está rodando. Não foi feito um novo pareamento.", file=sys.stderr)
        return 2


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("recover", "prepare", "stage", "commit", "serve", "pair", "is-staged"))
    parser.add_argument("install", type=Path)
    parser.add_argument("unit", type=Path)
    parser.add_argument("details", nargs="*")
    args = parser.parse_args()
    candidate = Path(__file__).absolute().parent
    # Installer actions use the shell's held lock. The only command invoked
    # independently by systemd is serve, which acquires it itself.
    try:
        if args.action == "recover":
            _resolve_pending(args.install, args.unit)
        elif args.action == "pair":
            return _pair_if_needed()
        elif args.action == "prepare":
            state, enabled = args.details
            _prepare(args.install, args.unit, candidate, state, enabled == "1")
        elif args.action == "is-staged":
            pid = int(args.details[0])
            if pid <= 1:
                return 1
            argv = Path("/proc", str(pid), "cmdline").read_bytes().split(b"\x00")
            expected = [os.fsencode(candidate / "linux_activation.py"), b"serve",
                        os.fsencode(args.install), os.fsencode(args.unit)]
            return 0 if argv[1:-1] == expected else 1
        elif args.action == "stage":
            if _pending(args.install) != candidate:
                raise ValueError("runtime não preparado")
            _write_atomic(args.unit, Path(args.details[0]).read_bytes(), mode=0o644)
            _set_current(args.install, f"runtimes/{candidate.name}")
        elif args.action == "commit":
            if _pending(args.install) != candidate or not (candidate / PROBED).is_file():
                raise ValueError("a versão em preparo não confirmou o acesso ao KÔMA")
            _write_atomic(candidate / COMMITTED, b"ok\n")
            _unlink(args.install / PENDING)
        else:
            return _serve(args.install, args.unit, candidate)
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        print(f"[KÔMA] Não foi possível concluir a ativação local ({type(exc).__name__}). "
              "Os dados locais foram preservados.", file=sys.stderr, flush=True)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
