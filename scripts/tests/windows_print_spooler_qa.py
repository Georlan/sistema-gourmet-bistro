"""Opt-in end-to-end Windows Print Spooler test. No production, hardware or browser."""
from __future__ import annotations

import json
import os
import shutil
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import ExitStack, contextmanager
from pathlib import Path
from uuid import uuid4

from windows_print_acceptance import (
    AGENT_ID,
    ROOT,
    TOKEN,
    clean_disposable_agent,
    fresh_status,
    instance_guids,
    instances,
    journal_row,
    launch,
    loopback_backend,
    quote,
    run_ps,
    stop_disposable_agent,
    synthesize_package,
    task,
    wait_for,
    write_json,
)

LOOPBACK = "127.0.0.1"
DRIVER = "Generic / Text Only"
VERSION = "2099.01.02.1"
FIXTURE_ENV = "KOMA_PRINT_WINDOWS_SPOOLER_QA"
MAX_FRAME = 16_384


class RawCapture:
    def __init__(self):
        self._lock = threading.Lock()
        self._frames: list[bytes] = []
        self._errors: list[str] = []

    def add(self, frame):
        with self._lock:
            if len(self._frames) >= 8:
                self._errors.append("too many nonempty RAW streams")
            else:
                self._frames.append(frame)

    def report_error(self, detail):
        with self._lock:
            self._errors.append(detail)

    def snapshot(self):
        with self._lock:
            assert not self._errors, self._errors
            return tuple(self._frames)


@contextmanager
def capture_loopback_raw():
    capture = RawCapture()

    class RawHandler(socketserver.BaseRequestHandler):
        def handle(self):
            if self.client_address[0] != LOOPBACK:
                capture.report_error("unexpected non-loopback sender")
                return
            self.request.settimeout(12)
            frame = bytearray()
            try:
                while chunk := self.request.recv(4096):
                    frame.extend(chunk)
                    if len(frame) > MAX_FRAME:
                        capture.report_error("RAW stream exceeded fixture bound")
                        return
            except OSError as exc:
                capture.report_error(f"RAW stream did not close cleanly: {exc}")
                return
            # The port monitor may connect and close to check reachability.
            if frame:
                capture.add(bytes(frame))

    with socketserver.ThreadingTCPServer((LOOPBACK, 0), RawHandler) as server:
        server.daemon_threads = True
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield capture, server.server_address[1]
        finally:
            server.shutdown()
            thread.join(timeout=3)


@contextmanager
def synthetic_spooler_queue(port):
    suffix = uuid4().hex[:14]
    queue_name = f"Koma QA RAW {suffix}"
    port_name = f"IP_KOMA_RAW_QA_{suffix}"
    prefix = f"$queue = {quote(queue_name)}; $portName = {quote(port_name)}; $driver = {quote(DRIVER)}; "
    # Prove both names unused before enabling cleanup. A collision or disabled
    # service must leave every pre-existing object untouched.
    run_ps(prefix + r"""
        if ((Get-Service -Name Spooler -ErrorAction Stop).Status -ne 'Running') {
            throw 'LAB_UNAVAILABLE: Windows Print Spooler is not running.'
        }
        if ((Get-Printer -ErrorAction Stop | Where-Object {$_.Name -ceq $queue}) -or
            (Get-PrinterPort -ErrorAction Stop | Where-Object {$_.Name -ceq $portName})) {
            throw 'LAB_UNAVAILABLE: unexpected collision; no queue or port was changed.'
        }
    """, timeout=35)
    try:
        result = run_ps(prefix + r"""
            if (-not (Get-PrinterDriver | Where-Object {$_.Name -ceq $driver})) {
                # Only a Microsoft inbox package in this machine's driver store.
                # Do not consult Windows Update, the Store or download an OEM driver.
                $store = [IO.Path]::GetFullPath((Join-Path $env:WINDIR 'System32\DriverStore\FileRepository')) + '\'
                $inbox = @(Get-WindowsDriver -Online -All -ErrorAction Stop |
                    Where-Object {$_.Inbox -eq $true -and $_.ProviderName -eq 'Microsoft' -and $_.ClassName -eq 'Printer'} |
                    ForEach-Object {$_.OriginalFileName} | Where-Object {
                        $_ -and [IO.Path]::GetFullPath($_).StartsWith($store, [StringComparison]::OrdinalIgnoreCase) -and
                        (Test-Path -LiteralPath $_ -PathType Leaf) -and
                        (Select-String -LiteralPath $_ -SimpleMatch -Quiet -Pattern $driver)
                    } | Select-Object -Unique)
                if ($inbox.Count -ne 1) { throw 'LAB_UNAVAILABLE: Generic / Text Only inbox INF not uniquely available.' }
                Add-PrinterDriver -Name $driver -InfPath $inbox[0] -ErrorAction Stop
            }
            if (-not (Get-PrinterDriver | Where-Object {$_.Name -ceq $driver})) {
                throw 'LAB_UNAVAILABLE: Generic / Text Only did not register.'
            }
        """ + f"""
            Add-PrinterPort -Name $portName -PrinterHostAddress '{LOOPBACK}' -PortNumber {port} -ErrorAction Stop
            $nativePort = @(Get-CimInstance -ClassName Win32_TCPIPPrinterPort -ErrorAction Stop |
                Where-Object {{$_.Name -ceq $portName}})
            if ($nativePort.Count -ne 1 -or $nativePort[0].HostAddress -cne '{LOOPBACK}' -or
                $nativePort[0].PortNumber -ne {port} -or $nativePort[0].Protocol -ne 1 -or
                $nativePort[0].SNMPEnabled -ne $false) {{
                throw 'LAB_UNAVAILABLE: Standard TCP/IP port is not RAW, local and SNMP-disabled.'
            }}
            Add-Printer -Name $queue -DriverName $driver -PortName $portName -Datatype RAW -PrintProcessor winprint -ErrorAction Stop
            $created = Get-Printer -Name $queue -ErrorAction Stop
            if ($created.PortName -cne $portName -or $created.DriverName -cne $driver -or $created.Shared) {{
                throw 'LAB_UNAVAILABLE: Windows did not create the expected private local queue.'
            }}
            'READY native RAW loopback queue'
        """, timeout=120)
        assert "READY native RAW loopback queue" in result.stdout
        yield queue_name
    finally:
        # Only uniquely named fixture objects. Never stop Spooler, change
        # the OS default printer or remove an inbox driver shared by other queues.
        run_ps(prefix + r"""
            $owned = @(Get-Printer -ErrorAction SilentlyContinue | Where-Object {
                $_.Name -ceq $queue -and $_.PortName -ceq $portName -and $_.DriverName -ceq $driver
            })
            if ($owned.Count -eq 1) { Remove-Printer -Name $queue -ErrorAction Stop }
            # The queue can disappear before tcpmon releases the port.
            # Try the inbox administrative script when the cmdlet cannot
            # remove a known local port (never contact a remote server).
            $prnport = Join-Path $env:WINDIR 'System32\Printing_Admin_Scripts\en-US\prnport.vbs'
            $cscript = Join-Path $env:WINDIR 'System32\cscript.exe'
            for ($attempt = 0; $attempt -lt 8; $attempt++) {
                $present = @(Get-PrinterPort -ErrorAction Stop | Where-Object {$_.Name -ceq $portName})
                if ($present.Count -eq 0) { return }
                if (@(Get-Printer -ErrorAction Stop | Where-Object {$_.PortName -ceq $portName}).Count -eq 0) {
                    try {
                        Remove-PrinterPort -Name $portName -ErrorAction Stop
                    } catch {
                        if (Test-Path -LiteralPath $prnport -PathType Leaf) {
                            & $cscript '//NoLogo' $prnport '-d' '-r' $portName | Out-Null
                        }
                    }
                }
                Start-Sleep -Milliseconds 700
            }
            if (@(Get-PrinterPort -ErrorAction Stop | Where-Object {$_.Name -ceq $portName}).Count -ne 0) {
                throw 'LAB_CLEANUP_FAILED: the temporary local RAW port remained present.'
            }
        """, timeout=55)


def expected_escpos(text: str) -> bytes:
    # Independent small oracle: initialize, select CP860, restore the NUL in
    # the bold-off instruction, feed three lines and emit the partial cut.
    return b"\x1b@\x1bt\x03\x1bE\x01" + text.encode("cp860") + b"\x1bE\x00\n\n\n\x1dVB\x00"


def enqueue_ticket(backend, key, text):
    with backend.lock:
        backend.pending.append({
            "id": key,
            "idempotency_key": key,
            "destination": "QA_BALCAO",
            "document_type": "PRODUCAO",
            "payload_text": f"\x1bE\x01{text}\x1bE\\x00[CUT]",
        })


def assert_runner():
    for name, expected in {
        "GITHUB_ACTIONS": "true",
        "RUNNER_ENVIRONMENT": "github-hosted",
        "RUNNER_OS": "Windows",
        "GITHUB_WORKFLOW": "Windows Print Spooler QA",
        "PIP_NO_INDEX": "1",
        FIXTURE_ENV: "1",
    }.items():
        if os.environ.get(name) != expected:
            raise RuntimeError(f"LAB_UNAVAILABLE: opt-in GitHub-hosted Windows runner required ({name})")
    if sys.platform != "win32" or os.environ.get("GITHUB_EVENT_NAME") not in {"pull_request", "workflow_dispatch"}:
        raise RuntimeError("LAB_UNAVAILABLE: native Windows runner and supported opt-in trigger required")
    if not Path(os.environ["PIP_FIND_LINKS"]).is_dir():
        raise RuntimeError("LAB_UNAVAILABLE: local dependency wheelhouse missing.")
    if any(key.upper().startswith("KOMA_") and key.upper() != FIXTURE_ENV for key in os.environ):
        raise RuntimeError("LAB_UNAVAILABLE: refusal to inherit KÔMA configuration.")
    python = shutil.which("py") or shutil.which("python")
    if not python:
        raise RuntimeError("LAB_UNAVAILABLE: no CI-provisioned Python; installer must not fetch one.")
    cmd = [python, "-3", "--version"] if Path(python).stem.casefold() == "py" else [python, "--version"]
    version = subprocess.check_output(cmd, text=True, timeout=10).strip()
    if not version.startswith("Python ") or tuple(map(int, version.split()[1].split(".")[:2])) < (3, 10):
        raise RuntimeError("LAB_UNAVAILABLE: CI-provisioned Python is not compatible.")


def main():
    assert_runner()
    install = Path(os.environ["LOCALAPPDATA"]) / "KomaPrintAgent"
    credentials = Path(os.environ["APPDATA"]) / "Koma" / "PrintAgent"
    protocol = run_ps("Test-Path -LiteralPath 'HKCU:\\Software\\Classes\\koma-print'")
    if task() or install.exists() or credentials.exists() or protocol.stdout.strip() != "False":
        raise RuntimeError("LAB_UNAVAILABLE: preexisting KÔMA task, configuration or protocol. No mutation.")
    with ExitStack() as test:
        sandbox = Path(test.enter_context(tempfile.TemporaryDirectory(
            prefix="koma-raw-spooler-", dir=os.environ["RUNNER_TEMP"]
        )))
        backend, endpoint_url = test.enter_context(loopback_backend())
        capture, port = test.enter_context(capture_loopback_raw())
        raw_queue = test.enter_context(synthetic_spooler_queue(port))
        archive = sandbox / "qa-source.zip"
        subprocess.run([sys.executable, str(ROOT / "scripts" / "package_print_agent.py"),
                        "--output", str(archive)], check=True, timeout=30)
        installer = synthesize_package(archive, sandbox / "Extracted Windows QA package", endpoint_url, VERSION)
        test.callback(clean_disposable_agent, install, credentials)
        install.mkdir()
        credentials.mkdir(parents=True)
        journal, status = install / "journal.db", credentials / "status.json"
        write_json(credentials / "credentials.json", {"agent_token": TOKEN, "agent_id": AGENT_ID})
        write_json(install / "config.json", {
            "api_url": endpoint_url,
            "adapter": "windows",
            "heartbeat_interval_seconds": 5,
            "poll_interval_seconds": 0.25,
            "endpoints": [{
                "id": "qa-raw-spooler", "name": raw_queue, "display_name": raw_queue,
                "transport": "windows_spooler", "address": raw_queue, "columns": 48,
                "options": {"semantic_layout": "standard", "charset_policy": "native_cp860",
                            "compact_layout": False, "supports_cut": True, "feed_lines": 3},
            }],
            "destinations": {"QA_BALCAO": "qa-raw-spooler", "PADRAO": "qa-raw-spooler"},
        })
        started = time.time()
        launch(installer)  # Exact customer-facing CMD; no browser is opened.
        wait_for("fresh fixture heartbeat", lambda: fresh_status(status, VERSION, started))
        before = instance_guids()
        assert len(before) == 1 and instances() == 1

        first_id, first = "spooler-01", "Comanda QA - açaí"
        next_id, following = "spooler-02", "Segundo cupom QA - limão"
        enqueue_ticket(backend, first_id, first)
        wait_for("Windows RAW bytes at loopback", lambda: len(capture.snapshot()) >= 1)
        assert capture.snapshot() == (expected_escpos(first),)
        wait_for("journal and real fixture ACK", lambda: journal_row(journal, first_id) == (first_id, "printed", 1))
        assert backend.count("completions", (VERSION, first_id)) == 1

        # Drain the synthetic queue before stopping the disposable process; do
        # not use this operation as a model for stopping a live restaurant.
        require_queue_drained(raw_queue)
        stop_disposable_agent()
        restarted = time.time()
        run_ps("Start-ScheduledTask -TaskName KomaPrintAgent -ErrorAction Stop")
        wait_for("fresh heartbeat after real task restart", lambda: fresh_status(status, VERSION, restarted))
        after = instance_guids()
        assert len(after) == 1 and before != after and instances() == 1
        enqueue_ticket(backend, first_id, first)
        wait_for("replayed ID acknowledged again", lambda: backend.count("completions", (VERSION, first_id)) == 2)
        # A new job traverses the same FIFO Spooler queue after replay. Seeing
        # it drain provides a barrier against an asynchronously duplicated job.
        enqueue_ticket(backend, next_id, following)
        wait_for("second job in raw capture", lambda: len(capture.snapshot()) >= 2)
        wait_for("second journal and ACK OK", lambda: journal_row(journal, next_id) == (next_id, "printed", 1))
        require_queue_drained(raw_queue)
        assert capture.snapshot() == (expected_escpos(first), expected_escpos(following))
        assert journal_row(journal, first_id) == (first_id, "printed", 1)
        assert backend.count("completions", (VERSION, next_id)) == 1
        assert not backend.unexpected_paths, backend.unexpected_paths
        print("PASS: CMD, Scheduled Task and Windows Spooler RAW localhost ESC/POS; journal/ACK and replay without duplicate.")
        print("Not covered: physical printing, browser pairing, USB, Bluetooth, PC reboot or standard-user bootstrap.")


def require_queue_drained(queue_name):
    cmd = f"@(Get-PrintJob -PrinterName {quote(queue_name)} -ErrorAction Stop).Count"
    wait_for("real Windows Spooler queue empty", lambda: run_ps(cmd, timeout=15).stdout.strip() == "0")


if __name__ == "__main__":
    main()
