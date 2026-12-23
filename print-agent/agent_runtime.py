"""Local process ownership and bounded logs; never changes system printers."""
from contextlib import contextmanager
import logging
from logging.handlers import RotatingFileHandler
import errno
import os
import sys
import json
import re
import tempfile
import time
from pathlib import Path, PureWindowsPath

from pairing import credentials_path


class AgentAlreadyRunning(RuntimeError):
    pass


@contextmanager
def single_instance(path=None):
    path = path or credentials_path().with_name("agent.lock")
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as handle:
        if handle.tell() == 0:
            handle.write(b"0")
            handle.flush()
        handle.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            if exc.errno not in (errno.EACCES, errno.EAGAIN):
                raise
            raise AgentAlreadyRunning("O conector do Kôma já está em execução.") from exc
        # Closing releases the lock, including after a crash. Keep the inode:
        # deleting a lock file permits concurrent owners on Unix.
        yield


def configure_file_logging():
    path = credentials_path().with_name("agent.log")
    path.parent.mkdir(parents=True, exist_ok=True)
    handler = RotatingFileHandler(path, maxBytes=2_000_000, backupCount=3, encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s"))
    logging.getLogger().addHandler(handler)

# The local card only reflects evidence already collected by the daemon.
# It has no API credentials, addresses, customer data, or simulated job counts.
STATUS_MAX_AGE_SECONDS = 90
_STATUS_LABELS = {
    "checking": "Verificando conexão",
    "connected": "Conectado ao KÔMA",
    "unreachable": "Sem resposta do KÔMA",
    "pairing_required": "Conecte este computador ao KÔMA",
    "stopped": "KÔMA Print não está rodando",
    "unknown": "Sem estado recente do KÔMA Print",
}
_PRINTER_LABELS = {
    "ready": "Impressora pronta",
    "simulation": "Modo de teste: sem saída em papel",
    "on_demand": "Impressora conecta na hora de imprimir",
    "unavailable": "Nenhuma impressora pronta",
    "unknown": "Impressora ainda não verificada",
}


def agent_status_path():
    return credentials_path().with_name("status.json")


def managed_windows_runtime_id(executable, local_app_data):
    """Return an opaque local identity only for the managed Windows layout."""
    if not local_app_data:
        return None
    candidate = PureWindowsPath(executable)
    if candidate.name.lower() not in {"pythonw.exe", "python.exe"}:
        return None
    root = PureWindowsPath(local_app_data) / "KomaPrintAgent" / "runtimes"
    if not root.is_absolute() or not candidate.is_absolute():
        return None
    try:
        runtime_id, venv, scripts, _ = candidate.relative_to(root).parts
    except ValueError:
        return None
    if venv.lower() != ".venv" or scripts.lower() != "scripts":
        return None
    return runtime_id if re.fullmatch(r"[0-9a-f]{32}", runtime_id) else None


class AgentStatus:
    """Allowlisted status written atomically by the installed daemon."""

    def __init__(self, version, path=None):
        self.version = version
        self.path = path if path is not None else agent_status_path()
        self.last_contact = None
        self.runtime_id = (
            managed_windows_runtime_id(sys.executable, os.environ.get("LOCALAPPDATA"))
            if sys.platform == "win32" else None
        )
        self._last = None
        self._warned = False

    def publish(self, state, *, printer="unknown", now=None):
        now = int(time.time() if now is None else now)
        if state == "connected":
            self.last_contact = now
        details = (state, printer, self.last_contact)
        if details == self._last:
            return
        payload = {
            "schema": 1,
            "version": self.version,
            "state": state,
            "printer": printer,
            "updated_at": now,
            "last_contact_at": self.last_contact,
        }
        if self.runtime_id is not None:
            payload["runtime_id"] = self.runtime_id
        tmp = None
        try:
            self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(
                mode="w", encoding="utf-8", dir=self.path.parent,
                prefix=".status-", delete=False,
            ) as handle:
                tmp = Path(handle.name)
                json.dump(payload, handle, ensure_ascii=False)
                handle.write("\n")
            os.replace(tmp, self.path)
        except OSError:
            if not self._warned:
                logging.getLogger(__name__).warning("Não foi possível salvar o estado local do KÔMA Print.")
                self._warned = True
        else:
            self._last = details
            self._warned = False
        finally:
            if tmp is not None:
                try:
                    tmp.unlink(missing_ok=True)
                except OSError:
                    pass


def read_agent_status(path=None, *, now=None):
    """Read only the last local signal; never probes the hardware or hits the API."""
    path = path if path is not None else agent_status_path()
    now = int(time.time() if now is None else now)
    data = {}
    try:
        with path.open(encoding="utf-8") as handle:
            raw = json.loads(handle.read(4097))
        if isinstance(raw, dict) and raw.get("schema") == 1:
            data = raw
    except (OSError, ValueError):
        pass
    state = data.get("state")
    state = state if isinstance(state, str) and state in _STATUS_LABELS else "unknown"
    updated_at = data.get("updated_at")
    fresh = type(updated_at) is int and 0 <= now - updated_at <= STATUS_MAX_AGE_SECONDS
    is_persistent = state in {"pairing_required", "stopped"}
    if not fresh and not is_persistent:
        state = "unknown"
    printer = data.get("printer")
    if state != "connected" or not isinstance(printer, str) or printer not in _PRINTER_LABELS:
        printer = "unknown"
    contact = data.get("last_contact_at")
    contact = contact if type(contact) is int and 0 < contact <= now else None
    version = data.get("version")
    if not isinstance(version, str) or not re.fullmatch(r"[0-9]+(?:\.[0-9]+){1,4}", version):
        version = None
    return {
        "state": state,
        "label": _STATUS_LABELS[state],
        "printer": printer,
        "printer_label": _PRINTER_LABELS[printer],
        "last_contact_at": contact,
        "version": version,
    }


def show_agent_status(*, json_output=False):
    status = read_agent_status()
    if json_output:
        print(json.dumps(status, ensure_ascii=False))
    else:
        print("KÔMA Print")
        print(status["label"])
        if status["state"] == "connected":
            print(status["printer_label"])
        if status["last_contact_at"] is not None:
            last_contact = time.strftime("%d/%m/%Y %H:%M:%S", time.localtime(status["last_contact_at"]))
            print(f"Último sinal: {last_contact}")
        if status["version"]:
            print(f"Versão: {status['version']}")
    return 0
