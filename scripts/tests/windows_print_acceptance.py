"""Opt-in Windows scheduler acceptance. No restaurant, physical printer, or production backend."""
from __future__ import annotations

import json
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from collections import Counter, deque
from contextlib import ExitStack, closing, contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from xml.etree import ElementTree
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
TOKEN = "koma_ag_windows_acceptance_fixture_not_a_real_token"
PREFIX = "/api/print-agents/"
OLD, NEW, REJECTED, EXITED = ("2099.01.01.1", "2099.01.01.2", "2099.01.01.3", "2099.01.01.4")
AGENT_ID = "koma-agent-gh-windows-synthetic"


class State:
    def __init__(self):
        self.lock = threading.Lock()
        self.pending = deque()
        self.accepts = Counter()
        self.denials = Counter()
        self.heartbeats = Counter()
        self.claims = Counter()
        self.completions = Counter()
        self.reject = {REJECTED}
        self.unexpected_paths = []

    def enqueue(self, key):
        with self.lock:
            self.pending.append(
                {"id": key, "idempotency_key": key, "destination": "PADRAO",
                 "document_type": "PRODUCAO", "payload_text": f"Fixture {key}"}
            )

    def count(self, group, key):
        with self.lock:
            return getattr(self, group)[key]

    def respond(self, method, path, headers, body):
        if headers.get("X-Agent-Token") != TOKEN:
            return 401, {"synthetic": True}
        version = headers.get("User-Agent", "").removeprefix("KomaPrintAgent/")
        with self.lock:
            if method == "POST" and path == PREFIX + "heartbeat":
                self.heartbeats[version] += 1
                if version in self.reject:
                    self.denials[version] += 1
                    return 503, {"synthetic": True}
                diagnostics = body.get("diagnostics", {})
                if diagnostics.get("agent_version") == version:
                    self.accepts[version] += 1
                return 200, {"status": "ok"}
            if method == "POST" and path == PREFIX + "jobs/claim-batch":
                self.claims[version] += 1
                return 200, [self.pending.popleft()] if self.pending else []
            if method == "POST" and path == PREFIX + "jobs/complete-batch":
                keys = [entry["job_id"] for entry in body["jobs"]]
                self.completions.update((version, key) for key in keys)
                return 200, {"confirmed_job_ids": keys}
            if method == "GET" and path == PREFIX + "events":
                # Deliberately exercise normal HTTP polling fallback.
                return 404, {}
            self.unexpected_paths.append((method, path))
            return 404, {}


@contextmanager
def loopback_backend(state_factory=State):
    state = state_factory()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.handle_fixture("GET")

        def do_POST(self):
            self.handle_fixture("POST")

        def handle_fixture(self, method):
            size = int(self.headers.get("Content-Length", 0))
            if size > 40_000:
                self.send_error(413)
                return
            body = json.loads(self.rfile.read(size)) if size else {}
            status, payload = state.respond(method, urlsplit(self.path).path, self.headers, body)
            encoded = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            try:
                self.wfile.write(encoded)
            except (ConnectionResetError, BrokenPipeError):
                pass  # A restart can retire a request before reading a harmless response.

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield state, f"http://127.0.0.1:{server.server_address[1]}"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=3)


def run_ps(script, *, timeout=45, check=True):
    result = subprocess.run(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
         "-Command", "$ErrorActionPreference = 'Stop'; " + script],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout,
    )
    if check and result.returncode:
        raise AssertionError(f"PowerShell exit {result.returncode}\n{result.stdout}\n{result.stderr}")
    return result


def quote(path):
    return "'" + str(path).replace("'", "''") + "'"


# Missing task is the expected clean baseline. An exact CIM lookup returns a
# nonterminating error on Windows PowerShell and can set -Command exit 1
# without any output. Enumerate with strict errors, then select the root task.
TASK_LOOKUP = (
    r"$t = Get-ScheduledTask -ErrorAction Stop | Where-Object { "
    r"$_.TaskName -ceq 'KomaPrintAgent' -and $_.TaskPath -eq '\' } | Select-Object -First 1"
)


def task():
    result = run_ps(
        TASK_LOOKUP + "; if ($t) { @{ state = [string]$t.State; executable = [string]$t.Actions[0].Execute } | ConvertTo-Json -Compress }"
    )
    if not result.stdout.strip():
        return None
    info = json.loads(result.stdout)
    return [info["state"], info["executable"]]


def assert_current_limited_scheduled_task():
    result = run_ps(
        "$all = @(Get-ScheduledTask -TaskName KomaPrintAgent -ErrorAction Stop); "
        "$owner = [string]$all[0].Principal.UserId; "
        "$current = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; "
        "$sid = if ($owner -match '^S-1-') { $owner } else { "
        "([Security.Principal.NTAccount]::new($owner)).Translate([Security.Principal.SecurityIdentifier]).Value }; "
        "@{ count = $all.Count; limited = ([string]$all[0].Principal.RunLevel -eq 'Limited'); "
        "interactive = ([string]$all[0].Principal.LogonType -eq 'Interactive'); "
        "owner = ($sid -eq $current) } | ConvertTo-Json -Compress"
    )
    assert json.loads(result.stdout) == {"count": 1, "limited": True, "interactive": True, "owner": True}
    assert instances() == 1


def instances():
    result = run_ps(
        "$s = New-Object -ComObject Schedule.Service; $s.Connect(); "
        r"$s.GetFolder('\').GetTask('KomaPrintAgent').GetInstances(0).Count"
    )
    return int(result.stdout.strip())


def instance_guids():
    result = run_ps(
        "$s = New-Object -ComObject Schedule.Service; $s.Connect(); "
        r"$instances = $s.GetFolder('\').GetTask('KomaPrintAgent').GetInstances(0); "
        "$ids = @(for ($i = 1; $i -le $instances.Count; $i++) { "
        "[string]$instances.Item($i).InstanceGuid }); ConvertTo-Json -InputObject $ids -Compress"
    )
    return json.loads(result.stdout)


def wait_for(label, test, seconds=45):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        observed = test()
        if observed:
            return observed
        time.sleep(0.35)
    raise AssertionError(f"Timeout aguardando: {label} ({seconds}s)")


def write_json(path, value):
    path.write_text(json.dumps(value), encoding="utf-8")


def read_json(path):
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return {}


def fresh_status(path, version, after, state="connected"):
    value = read_json(path)
    return (value.get("schema") == 1 and value.get("state") == state
            and value.get("version") == version
            and float(value.get("last_contact_at") or 0) > after)


def synthesize_package(archive, directory, fixture_url, version, *, halt_after_confirmation=False):
    with ZipFile(archive) as wrapped:
        wrapped.extractall(directory)

    # The actual installer and worker logic are unchanged. Replace only the
    # default API address and version so an absent config still cannot call
    # production, and the test can distinguish the candidate from the old build.
    config = directory / "print-agent" / "config.py"
    source, changes = re.subn(
        r'^    api_url: str = "[^"]+"$', f'    api_url: str = "{fixture_url}"',
        config.read_text(encoding="utf-8"), flags=re.MULTILINE,
    )
    assert changes == 1
    config.write_text(source, encoding="utf-8")

    api = directory / "print-agent" / "api_client.py"
    source, changes = re.subn(
        r'^AGENT_VERSION = "[^"]+"$', f'AGENT_VERSION = "{version}"',
        api.read_text(encoding="utf-8"), flags=re.MULTILINE,
    )
    assert changes == 1
    api.write_text(source, encoding="utf-8")

    if version == EXITED:
        # Synthetic process that exits cleanly before heartbeat; the installer
        # and scheduler paths stay real, and no queue is claimed on this path.
        main = directory / "print-agent" / "main.py"
        source = main.read_text(encoding="utf-8")
        assert source.count("    sys.exit(main())") == 1
        main.write_text(source.replace("    sys.exit(main())", "    sys.exit(0)"), encoding="utf-8")

    # Even an accidental pairing path must not open a real site.
    pairing = directory / "print-agent" / "pairing.py"
    source = pairing.read_text(encoding="utf-8")
    pairing.write_text(
        re.sub(r"https://(?:[A-Za-z0-9-]+\.)+(?:app|br|com)", fixture_url, source)
        + f"\n\ndef pair_agent():\n    save_stored_token({TOKEN!r}, {AGENT_ID!r})\n    return {TOKEN!r}\n",
        encoding="utf-8",
    )
    installer = directory / "print-agent" / "install-windows.ps1"
    if halt_after_confirmation:
        source = installer.read_text(encoding="utf-8")
        boundary = "    Register-KomaLocalProtocol $installDir $protocolRoot\n"
        assert source.count(boundary) == 1
        # Hard-stop only this disposable installer process after the marker's
        # durable write. The previous agent was already idle; leave the candidate
        # task and synthetic journal untouched.
        installer.write_text(source.replace(boundary, "    Stop-Process -Id $PID -Force\n" + boundary),
                             encoding="utf-8")
    return installer


def launch(installer, *, update=False, fails=False):
    # Use the exact .cmd entrypoint the operator opens, from an extracted ZIP.
    wrapper = installer.parents[1] / (
        "ATUALIZAR-KOMA-WINDOWS.cmd" if update else "INSTALAR-KOMA-WINDOWS.cmd"
    )
    result = subprocess.run(
        ["cmd.exe", "/d", "/c", "call", str(wrapper)],
        stdin=subprocess.DEVNULL, capture_output=True, text=True,
        encoding="utf-8", errors="replace", timeout=180,
    )
    if (result.returncode != 0) != fails:
        raise AssertionError(f"Unexpected installer exit {result.returncode}\n{result.stdout}\n{result.stderr}")
    return result



def assert_interrupted_legacy_launcher_is_blocked(installer, sandbox):
    """Use the real launcher with a legacy installation without a scheduled task."""
    appdata = sandbox / "Interruption roaming"
    install = sandbox / "Interruption local" / "KomaPrintAgent"
    credentials = appdata / "Koma" / "PrintAgent"
    install.mkdir(parents=True)
    credentials.mkdir(parents=True)
    write_json(credentials / "credentials.json", {"agent_token": TOKEN, "agent_id": AGENT_ID})
    subprocess.run([sys.executable, "-m", "venv", "--without-pip", str(install / ".venv")],
                   check=True, timeout=45)
    assert (install / ".venv" / "Scripts" / "pythonw.exe").is_file()

    # A launch would run this witness instead of a potentially mixed payload.
    # The native Task Scheduler is empty here; the sentinel never talks to KÔMA.
    marker = install / ".activation-pending.json"
    witness = install / "legacy-launch-result.txt"
    (install / "main.py").write_text(
        "from pathlib import Path\n"
        "root = Path(__file__).parent\n"
        'pending = (root / ".activation-pending.json").exists()\n'
        '(root / "legacy-launch-result.txt").write_text(str(pending), encoding="utf-8")\n',
        encoding="utf-8",
    )
    launcher = installer.with_name("koma-print-launcher.ps1")
    command = (
        f"$env:LOCALAPPDATA = {quote(install.parent)}; $env:APPDATA = {quote(appdata)}; "
        f"& {quote(launcher)}"
    )
    assert task() is None
    write_json(marker, {"schema": 1, "version": NEW, "runtime": "0" * 32, "state": "activation_pending"})
    record = marker.read_bytes()
    # WScript invokes this exact PowerShell script after a Caixa protocol click.
    blocked = run_ps(command, check=False)
    assert blocked.returncode != 0
    assert "ativacao anterior ficou sem confirmacao" in blocked.stderr + blocked.stdout
    assert not witness.exists() and marker.read_bytes() == record
    assert task() is None

    # Positive control in this disposable fixture proves the fallback would run
    # if there were no activation marker. Never clear a real marker on a PC.
    marker.unlink()
    run_ps(command)
    wait_for("fallback legado sem interrupção", lambda: witness.exists() and
             witness.read_text(encoding="utf-8") == "False", seconds=15)
    assert task() is None
    print("PASS: protocolo bloqueou fallback legado durante ativação pendente", flush=True)


def journal_row(journal, key):
    if not journal.exists():
        return None
    # The sqlite3 transaction context does not close the Windows file handle.
    with closing(sqlite3.connect(journal.resolve().as_uri() + "?mode=ro", timeout=2, uri=True)) as conn:
        return conn.execute(
            "SELECT idempotency_key,status,confirmed_backend FROM journal_jobs WHERE job_id=?", (key,)
        ).fetchone()


def stop_disposable_agent():
    # Solely for this isolated fixture, after each synthetic queue is drained.
    run_ps("Stop-ScheduledTask -TaskName KomaPrintAgent")
    wait_for("Agendador Ready", lambda: (task() or ["Missing"])[0] == "Ready")
    assert instances() == 0


def clean_disposable_agent(install, credentials):
    if not install.exists() and not credentials.exists():
        return
    run_ps(
        TASK_LOOKUP + "; if ($t) { "
        "Stop-ScheduledTask -TaskName KomaPrintAgent -ErrorAction SilentlyContinue; "
        "Unregister-ScheduledTask -TaskName KomaPrintAgent -Confirm:$false }"
    )
    assert task() is None
    # A venv redirector may leave its Python child alive after the registered
    # task stops, locking a loaded .pyd. Only terminate Python launched with
    # this exact synthetic installation's main.py, never any other process.
    entrypoint = quote('"' + str(install / "main.py") + '"')
    runtime_prefix = quote(str(install / "runtimes") + "\\")
    run_ps(
        f"$entry = {entrypoint}; $root = {runtime_prefix}; "
        "$names = @('python.exe', 'pythonw.exe'); "
        "$procs = @(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object { "
        "$_.Name -in $names -and (($_.CommandLine -and "
        "$_.CommandLine.IndexOf($entry, [StringComparison]::OrdinalIgnoreCase) -ge 0) -or "
        "($_.ExecutablePath -and $_.ExecutablePath.StartsWith($root, "
        "[StringComparison]::OrdinalIgnoreCase))) }); "
        "foreach ($p in $procs) { "
        "Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue; "
        "Wait-Process -Id $p.ProcessId -Timeout 8 -ErrorAction SilentlyContinue }; "
        "Remove-Item -LiteralPath 'HKCU:\\Software\\Classes\\koma-print' "
        "-Recurse -Force -ErrorAction SilentlyContinue; "
        f"foreach ($p in @({quote(install)},{quote(credentials)})) {{ "
        "for ($attempt = 0; (Test-Path -LiteralPath $p) -and $attempt -lt 8; $attempt++) { "
        "try { Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction Stop } "
        "catch { if ($attempt -ge 7) { throw }; Start-Sleep -Milliseconds 350 } } }"
    )
    assert not install.exists() and not credentials.exists()



def main():
    for key, expected in {
        "GITHUB_ACTIONS": "true", "RUNNER_ENVIRONMENT": "github-hosted",
        "RUNNER_OS": "Windows", "KOMA_PRINT_WINDOWS_ACCEPTANCE": "1", "PIP_NO_INDEX": "1",
    }.items():
        if os.environ.get(key) != expected:
            raise RuntimeError(f"Teste permitido somente no runner descartável opt-in ({key})")
    if sys.platform != "win32":
        raise RuntimeError("O Agendador exige Windows nativo")
    if not Path(os.environ["PIP_FIND_LINKS"]).is_dir():
        raise RuntimeError("Wheelhouse local obrigatória")
    # Test has no override or cleanup for another installation.
    install = Path(os.environ["LOCALAPPDATA"]) / "KomaPrintAgent"
    credentials = Path(os.environ["APPDATA"]) / "Koma" / "PrintAgent"
    protocol = run_ps("Test-Path -LiteralPath 'HKCU:\\Software\\Classes\\koma-print'")
    if task() or install.exists() or credentials.exists() or protocol.stdout.strip() != "False":
        raise RuntimeError("Instalação/tarefa existente: teste abortado sem alterações")
    injected_agent_env = [key for key in os.environ if key.upper().startswith("KOMA_")
                          and key.upper() != "KOMA_PRINT_WINDOWS_ACCEPTANCE"]
    if injected_agent_env:
        raise RuntimeError("Fixture recebeu ambiente KOMA pré-configurado")
    with ExitStack() as test:
        tmp = test.enter_context(tempfile.TemporaryDirectory(prefix="koma-print-native-", dir=os.environ["RUNNER_TEMP"]))
        backend, url = test.enter_context(loopback_backend())
        sandbox = Path(tmp)
        original_zip = sandbox / "candidate.zip"
        subprocess.run([sys.executable, str(ROOT / "scripts" / "package_print_agent.py"),
                        "--output", str(original_zip)], check=True)
        bundled_zip = sandbox / "bundled.zip"
        bootstrap = Path(os.environ["PRINT_WINDOWS_BOOTSTRAP"])
        subprocess.run([sys.executable, str(ROOT / "scripts" / "package_print_agent.py"),
                        "--output", str(bundled_zip), "--windows-bootstrap", str(bootstrap)], check=True)
        installers = {
            version: synthesize_package(original_zip if version == OLD else bundled_zip,
                                        sandbox / ("Windows candidate " + version), url, version)
            for version in (OLD, NEW, REJECTED, EXITED)
        }
        assert_interrupted_legacy_launcher_is_blocked(installers[OLD], sandbox)
        # Probe the real clean install entry point with no config, cached
        # bundled runtime or preinstalled Python involved in the selection.
        clean_version = "2099.01.01.5"
        clean_installer = synthesize_package(bundled_zip, sandbox / "Instalação Windows limpa", url, clean_version)
        test.callback(clean_disposable_agent, install, credentials)
        clean_started = time.time()
        clean = launch(clean_installer)
        assert "componentes incluidos no pacote" in clean.stdout
        clean_status = credentials / "status.json"
        wait_for("bundled Python first installation", lambda: fresh_status(clean_status, clean_version, clean_started))
        assert instances() == 1
        assert any((install / "prerequisites").glob("cpython-x64-*/python.exe"))
        clean_disposable_agent(install, credentials)
        print("PASS: clean Windows install uses private Python and offline wheels", flush=True)
        output = sandbox / "tickets"
        # Clean the scheduled task before closing loopback or deleting its
        # workspace. The initial exact paths have already proven empty.
        install.mkdir()
        credentials.mkdir(parents=True)
        config_file, token_file = install / "config.json", credentials / "credentials.json"
        status_file, journal = credentials / "status.json", install / "journal.db"
        marker = install / ".activation-pending.json"
        write_json(config_file, {"api_url": url, "output_dir": str(output), "adapter": "file",
                                 "poll_interval_seconds": 0.25, "heartbeat_interval_seconds": 5})
        write_json(token_file, {"agent_token": TOKEN, "agent_id": AGENT_ID})
        before_cfg, before_token = config_file.read_bytes(), token_file.read_bytes()

        started = time.time()
        launch(installers[OLD])
        wait_for("heartbeat inicial da versão antiga", lambda: fresh_status(status_file, OLD, started))
        assert backend.count("accepts", OLD) >= 1
        original_task = task()
        assert original_task and original_task[0] == "Running" and instances() == 1
        assert Path(original_task[1]).is_relative_to(install)
        # Windows may reject the new Start or coalesce it. Either is safe.
        run_ps("Start-ScheduledTask -TaskName KomaPrintAgent", check=False)
        assert task() == original_task and instances() == 1
        print("PASS: instalação a partir do ZIP, execução em tarefa real e heartbeat localhost", flush=True)

        backend.enqueue("old-ticket")
        wait_for("primeiro cupom sintético", lambda: journal_row(journal, "old-ticket") == ("old-ticket", "printed", 1))
        first_outputs = {p.name for p in output.glob("ticket_*.txt")}
        assert len(first_outputs) == 1
        assert "Fixture old-ticket" in (output / next(iter(first_outputs))).read_text(encoding="utf-8")

        running_before_update = instance_guids()
        assert len(running_before_update) == 1
        rejected_busy = launch(installers[NEW], fails=True)
        busy_output = rejected_busy.stderr + rejected_busy.stdout
        assert "Instalacao existente identificada" in busy_output
        assert "ainda pode estar processando cupons" in busy_output
        assert task() == original_task and instances() == 1 and not backend.count("accepts", NEW)
        assert instance_guids() == running_before_update  # The refused update did not restart the daemon.
        assert not marker.exists()
        assert journal_row(journal, "old-ticket") == ("old-ticket", "printed", 1)
        print("PASS: atualização ocupada recusada; tarefa anterior continuou ativa", flush=True)

        stop_disposable_agent()
        old_counts = (backend.count("claims", OLD), backend.count("heartbeats", OLD))
        assert all(old_counts)
        started = time.time()
        interrupted = synthesize_package(bundled_zip, sandbox / "Windows interrupted candidate", url, NEW,
                                         halt_after_confirmation=True)
        launch(interrupted, fails=True)
        confirmed = read_json(marker)
        assert confirmed.get("phase") == "confirmed" and confirmed.get("version") == NEW
        assert confirmed["contact"] > int(started)
        healthy_runtime = read_json(status_file).get("runtime_id")
        assert healthy_runtime and healthy_runtime == confirmed["runtime"]
        new_task = task()
        assert new_task and new_task[0] == "Running" and new_task[1] != original_task[1] and instances() == 1
        assert_current_limited_scheduled_task()
        runtime_before = instance_guids()
        assert len(runtime_before) == 1
        # Corrupt only a copy of the recovery proof, never the running files.
        # Fail closed despite a matching heartbeat and a valid Scheduler task.
        bad_marker = dict(confirmed, hashes=dict(confirmed["hashes"], **{"main.py": "0" * 64}))
        write_json(marker, bad_marker)
        bad_bytes = marker.read_bytes()
        refused = launch(installers[NEW], fails=True)
        assert "Os arquivos do ambiente confirmado mudaram" in refused.stdout + refused.stderr
        assert marker.read_bytes() == bad_bytes and instance_guids() == runtime_before
        write_json(marker, confirmed)
        recovering = time.time()
        completed = launch(installers[NEW])
        assert "Ativacao anterior confirmada com novo sinal do KOMA, sem reiniciar o agente" in completed.stdout
        assert fresh_status(status_file, NEW, int(recovering))
        assert instance_guids() == runtime_before and task() == new_task
        assert_current_limited_scheduled_task()
        assert backend.count("accepts", NEW) >= 2 and not marker.exists()
        assert config_file.read_bytes() == before_cfg and token_file.read_bytes() == before_token
        assert journal_row(journal, "old-ticket") == ("old-ticket", "printed", 1)
        print("PASS: interrupção pós-confirmação, recusa de hash alterado e retomada do mesmo agente", flush=True)

        backend.enqueue("old-ticket")
        wait_for("replay confirmado", lambda: backend.count("completions", (NEW, "old-ticket")) >= 1)
        assert {p.name for p in output.glob("ticket_*.txt")} == first_outputs
        backend.enqueue("new-ticket")
        wait_for("cupom novo confirmado", lambda: journal_row(journal, "new-ticket") == ("new-ticket", "printed", 1))
        assert len(list(output.glob("ticket_*.txt"))) == 2
        assert (backend.count("claims", OLD), backend.count("heartbeats", OLD)) == old_counts
        assert backend.count("completions", (NEW, "new-ticket")) == 1
        assert instance_guids() == runtime_before and task() == new_task
        old_executable = Path(original_task[1])
        assert old_executable.is_file()  # Retained runtime is a rollback file, not a process.
        backups = Path(new_task[1]).parents[2] / "backup"
        task_xml = ElementTree.fromstring((backups / "scheduled-task.xml").read_text(encoding="utf-8-sig"))
        saved_actions = task_xml.findall(".//{*}Exec/{*}Command")
        assert len(saved_actions) == 1 and Path(saved_actions[0].text) == old_executable
        old_actions = run_ps(
            f"$old = {quote(old_executable)}; "
            "@(Get-ScheduledTask -ErrorAction Stop | ForEach-Object { $_.Actions } | "
            "Where-Object { $_.Execute -ieq $old }).Count"
        )
        assert old_actions.stdout.strip() == "0"
        print("PASS: versao anterior parou heartbeat/claims; runtime mantido somente para rollback", flush=True)

        stop_disposable_agent()
        restarted = time.time()
        run_ps("Start-Process -FilePath 'koma-print://start'")
        wait_for("heartbeat fresco após acionamento pelo protocolo local", lambda: fresh_status(status_file, NEW, restarted))
        assert task() == new_task and instances() == 1
        print("PASS: reinício da tarefa e deduplicação no diário. Sem reiniciar a VM.", flush=True)

        stop_disposable_agent()
        # Repair a pre-existing installed task with lost synthetic pairing,
        # using the same installer rather than uninstalling. Only the
        # pairing backend in this package is synthetic.
        token_file.unlink()
        repaired_at = time.time()
        repaired = launch(installers[NEW])
        assert "Conectando este computador ao restaurante" in repaired.stdout
        wait_for("heartbeat após novo pareamento sintético", lambda: fresh_status(status_file, NEW, repaired_at))
        assert read_json(token_file).get("agent_token") == TOKEN
        assert read_json(token_file).get("agent_id") == AGENT_ID
        assert journal_row(journal, "old-ticket") == ("old-ticket", "printed", 1)
        assert journal_row(journal, "new-ticket") == ("new-ticket", "printed", 1)
        new_task = task()
        assert new_task and new_task[0] == "Running" and instances() == 1
        before_token = token_file.read_bytes()
        print("PASS: mesmo instalador refez o vínculo sintético sem reinstalação destrutiva", flush=True)

        stop_disposable_agent()
        rollback = launch(installers[EXITED], update=True, fails=True)
        assert "ainda nao confirmou conexao" in rollback.stdout + rollback.stderr
        assert task() == ["Ready", new_task[1]] and instances() == 0 and not marker.exists()
        restarted = time.time()
        run_ps("Start-ScheduledTask -TaskName KomaPrintAgent")
        wait_for("heartbeat da versão anterior após rollback", lambda: fresh_status(status_file, NEW, restarted))
        assert task() == new_task and instances() == 1
        print("PASS: candidato encerrou sem heartbeat; tarefa anterior restaurada e executada", flush=True)

        stop_disposable_agent()
        # Mesmo uma mensagem antiga da MESMA versão não pode validar a ativação.
        stale = int(time.time()) - 60
        write_json(status_file, {"schema": 1, "state": "connected", "version": REJECTED,
                                 "updated_at": stale, "last_contact_at": stale})
        no_contact = launch(installers[REJECTED], update=True, fails=True)
        assert "ainda nao confirmou conexao" in no_contact.stdout + no_contact.stderr
        assert backend.count("denials", REJECTED) >= 1 and backend.count("accepts", REJECTED) == 0
        assert instances() == 1
        assert read_json(marker).get("version") == REJECTED
        frozen_task = task()
        frozen_marker = marker.read_bytes()
        frozen_runtimes = {path.name for path in (install / "runtimes").iterdir()}
        attempt = launch(installers[NEW], update=True, fails=True)
        assert "ativacao anterior ficou sem confirmacao" in attempt.stdout + attempt.stderr
        assert task() == frozen_task and instances() == 1
        assert marker.read_bytes() == frozen_marker
        assert {path.name for path in (install / "runtimes").iterdir()} == frozen_runtimes
        assert token_file.read_bytes() == before_token and config_file.read_bytes() == before_cfg
        assert journal_row(journal, "old-ticket") == ("old-ticket", "printed", 1)
        assert journal_row(journal, "new-ticket") == ("new-ticket", "printed", 1)
        assert len(list(output.glob("ticket_*.txt"))) == 2
        assert not backend.unexpected_paths, backend.unexpected_paths
        print("PASS: heartbeat rejeitado não foi apresentado como atualização bem-sucedida", flush=True)
    print("PASS: tarefas e dados sintéticos removidos. Não valida papel, pareamento comercial nem binário assinado.")


if __name__ == "__main__":
    main()
