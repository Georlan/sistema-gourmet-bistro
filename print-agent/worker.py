"""
Worker principal do Kôma Print Agent.
Gerencia a execução em loop (polling + heartbeat) com resiliência e idempotência local.
"""

import time
import hashlib
import json
import re
from collections import Counter
import logging
import os
import platform
import zipfile
from concurrent.futures import ThreadPoolExecutor
from threading import Event, Lock
from pathlib import Path
from config import AgentConfig, is_automatic_printer_name
from endpoints import PrinterEndpoint
from api_client import AGENT_VERSION, AgentAuthenticationError, KomaApiClient
from journal import PrintJournal
from agent_runtime import read_agent_status
from adapters import get_adapter
from adapters.transports import BluetoothRfcommTransport
from dispatcher import dispatch_claimed_jobs
from remote_commands import (
    PROTOCOL_VERSION,
    REMOTE_CAPABILITIES,
    RESTART_REQUESTED_EXIT,
    NonceReplayGuard,
    RemoteCommandExecutor,
    RemoteCommandJournal,
    detect_os_family,
    resolve_device_uid,
)
from wake_listener import PrintWakeupListener
from simulator import simulate_payload, start_simulator_server

log = logging.getLogger("print-agent.worker")

RECONCILIATION_INTERVAL_SECONDS = 5.0
DIAGNOSTIC_REFRESH_INTERVAL_SECONDS = 25.0
NOT_READY_LOG_INTERVAL_SECONDS = 300.0
MAX_DIAGNOSTIC_AGE_SECONDS = 75.0
IDLE_POLL_MAX_SECONDS = 5.0
EXPLICIT_ENDPOINT_CAPABILITY = "explicit_print_endpoint"


def compute_idle_poll_seconds(
    configured_poll_seconds: float,
    consecutive_empty_polls: int,
    wakeup_listener=None,
) -> float:
    """Calcula a espera ociosa preservando wake-up imediato por SSE e backoff limitado sem SSE."""
    configured = max(0.1, float(configured_poll_seconds))
    if wakeup_listener is not None and wakeup_listener.push_available:
        return wakeup_listener.fallback_poll_seconds(configured)
    if consecutive_empty_polls <= 0:
        return configured
    # Backoff exponencial limitado quando SSE está indisponível (ex.: 0.5 -> 1 -> 2 -> 4 -> 5s).
    backoff = configured * (2 ** min(consecutive_empty_polls, 6))
    return min(max(configured, IDLE_POLL_MAX_SECONDS), backoff)


class AgentMaintenance:
    """One owner for hardware discovery and control HTTP, outside the print lane.

    Sessions are never shared across threads. A short-lived ready snapshot lets
    the spooler accept tickets while Windows runs its slow PnP discovery.
    """

    def __init__(self, config, adapter, hardware_lock, status_reporter=None):
        self.config = config
        self.adapter = adapter
        self.hardware_lock = hardware_lock
        self.status_reporter = status_reporter
        self.restart_requested = Event()
        self.wakeup_listener = None
        self._device_uid = resolve_device_uid(
            getattr(config, "agent_id", "agent-local"),
            getattr(config, "config_path", None),
        )
        raw_cfg_path = getattr(config, "config_path", None)
        has_cfg_file = bool(raw_cfg_path and raw_cfg_path != "config.json")
        nonce_path = (
            Path(raw_cfg_path).resolve().with_name(".remote_nonces.json")
            if has_cfg_file
            else None
        )
        cmd_journal_path = (
            Path(raw_cfg_path).resolve().with_name(".remote_cmd_journal.json")
            if has_cfg_file
            else None
        )
        autonomous_update_flag = os.getenv(
            "KOMA_PRINT_AUTONOMOUS_UPDATE_ENABLED", "false"
        ).strip().lower() in {"1", "true", "yes"}
        self.remote_executor = RemoteCommandExecutor(
            config=config,
            adapter=adapter,
            agent_token=getattr(config, "agent_token", ""),
            nonce_guard=NonceReplayGuard(store_path=nonce_path),
            command_journal=RemoteCommandJournal(store_path=cmd_journal_path),
            on_recover_communication=self._recover_communication,
            on_restart_requested=self._on_restart_requested,
            on_update_staged=self._stage_official_update if autonomous_update_flag else None,
            allow_autonomous_update=autonomous_update_flag,
        )
        self.client = KomaApiClient(config.api_url, config.agent_token)
        self.client._device_metadata_provider = self._build_device_metadata
        self.snapshot = ({}, 0.0)
        self.last_heartbeat = None
        self.last_command_id = ""
        self.last_command_result = None
        self.refresh()

    def _build_device_metadata(self):
        return {
            "protocol_version": PROTOCOL_VERSION,
            "app_name": "koma-print-agent",
            "app_version": AGENT_VERSION,
            "os_family": detect_os_family(),
            "os_version": platform.release()[:64],
            "device_uid": self._device_uid,
            "capabilities": ["connect_usb", "test_bluetooth", EXPLICIT_ENDPOINT_CAPABILITY, *REMOTE_CAPABILITIES],
            "applied_config_rev": self.remote_executor.applied_config_rev,
            "applied_config_hash": self.remote_executor.applied_config_hash,
        }

    def _recover_communication(self):
        self.client._claim_retry.recover()
        self.client._heartbeat_retry.recover()
        if self.wakeup_listener is not None:
            try:
                self.wakeup_listener.stop()
                self.wakeup_listener.start()
            except Exception:
                pass
        return {"retry_budgets_reset": True}

    def _stage_official_update(self, staged_file: Path, target_version: str) -> dict:
        """Valida pacote oficial de atualização, grava marcador pendente e solicita reinício controlado."""
        if not zipfile.is_zipfile(staged_file):
            raise ValueError("Pacote de atualização inválido: arquivo não é um ZIP íntegro.")
        with zipfile.ZipFile(staged_file, "r") as zf:
            names = set(zf.namelist())
            has_installer = any(
                n.endswith(("install-linux.sh", "install-windows.ps1", "print-agent/main.py", "main.py"))
                for n in names
            )
            if not has_installer:
                raise ValueError("Pacote oficial não contém manifesto/instalador KÔMA Print.")

        pending_marker = staged_file.parent / ".pending_update.json"
        tmp_marker = pending_marker.with_suffix(".tmp")
        tmp_marker.write_text(
            json.dumps(
                {
                    "staged_path": str(staged_file),
                    "target_version": target_version,
                    "previous_version": AGENT_VERSION,
                    "staged_at": time.time(),
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        os.replace(tmp_marker, pending_marker)
        self.restart_requested.set()
        return {
            "phase": "awaiting_version_confirmation",
            "result_code": "update_applied_awaiting_version_confirmation",
            "install_dispatched": True,
            "restart_requested": True,
            "previous_version": AGENT_VERSION,
        }

    def _on_restart_requested(self, component: str):
        if component == "agent":
            self.restart_requested.set()
        elif component == "diagnostics":
            self.refresh()
        elif component == "wakeup_listener" and self.wakeup_listener is not None:
            try:
                self.wakeup_listener.stop()
                self.wakeup_listener.start()
            except Exception:
                pass

    def refresh(self):
        started = time.monotonic()
        try:
            diagnostics = self.adapter.get_diagnostics()
        except Exception:
            log.exception("[DIAGNÓSTICO] Não foi possível verificar as impressoras.")
            diagnostics = {"printers": [], "error": "diagnostics_failed"}
        try:
            bind_single_ready_printer(self.config, diagnostics)
        except (OSError, ValueError):
            log.exception("[IMPRESSORA] Não foi possível atualizar a impressora principal.")
        diagnostics = self.with_endpoint_routing(diagnostics)
        self.snapshot = (diagnostics, time.monotonic())
        log.info("[LATÊNCIA] diagnostico_hardware_ms=%s", round((time.monotonic() - started) * 1000))

    def with_endpoint_routing(self, diagnostics):
        physical = bool(getattr(self.adapter, "requires_physical_printer", True))
        registry = _endpoint_routing_registry(self.config, diagnostics) if physical else []
        capabilities = diagnostics.get("capabilities")
        capabilities = [value for value in capabilities if isinstance(value, str)] if isinstance(capabilities, list) else []
        if physical and EXPLICIT_ENDPOINT_CAPABILITY not in capabilities:
            capabilities.append(EXPLICIT_ENDPOINT_CAPABILITY)
        return {
            **diagnostics,
            "capabilities": capabilities,
            "endpoints": [
                {**endpoint.to_dict(), "dispatchable": available}
                for endpoint, available in registry
            ] if physical else [
                {**endpoint.to_dict(), "dispatchable": False}
                for endpoint in self.config.endpoints
            ],
            "destinations": dict(self.config.destinations),
        }

    def tick(self):
        now = time.monotonic()
        if now - self.snapshot[1] >= DIAGNOSTIC_REFRESH_INTERVAL_SECONDS:
            self.refresh()
        if (
            self.last_heartbeat is not None
            and now - self.last_heartbeat < self.config.heartbeat_interval_seconds
        ):
            return
        self.last_heartbeat = now
        response = self.client.heartbeat(diagnostics=self.snapshot[0])
        if self.status_reporter is not None:
            diagnostics = self.snapshot[0]
            printer = (
                "simulation" if not getattr(self.adapter, "requires_physical_printer", True)
                else "unknown" if diagnostics.get("error")
                else "ready" if _diagnostics_have_ready_printer(diagnostics)
                else "on_demand" if _diagnostics_have_dispatchable_printer(diagnostics)
                else "unavailable"
            )
            # A response body can be empty or unexpected even with HTTP 200.
            # Only the canonical heartbeat acknowledgement confirms contact.
            heartbeat_confirmed = isinstance(response, dict) and response.get("status") == "ok"
            self.status_reporter.publish(
                "connected" if heartbeat_confirmed else "unreachable",
                printer=printer if heartbeat_confirmed else "unknown",
            )
        if isinstance(response, dict):
            resolved_agent_id = str(response.get("agent_id") or "").strip()
            if resolved_agent_id and resolved_agent_id != self.config.agent_id:
                self.config.agent_id = resolved_agent_id
                try:
                    from pairing import save_stored_token
                    save_stored_token(self.config.agent_token, resolved_agent_id)
                except (ImportError, OSError, ValueError):
                    log.debug("[AGENTE] Não foi possível persistir o agent_id resolvido.")
            self._process_remote_commands_v2(response)
        command = response.get("command") if isinstance(response, dict) else None
        if not isinstance(command, dict) or not command.get("id"):
            return
        command_id = str(command["id"])
        if command_id != self.last_command_id:
            # Explicit hardware configuration may pause submission; routine
            # diagnostic/heartbeat calls never hold this lock.
            with self.hardware_lock:
                result = execute_agent_command(self.adapter, command)
                if (
                    str(command.get("action") or "") == "connect_usb"
                    and result.get("success")
                    and result.get("printer_name")
                ):
                    try:
                        diagnostics = result.get("diagnostics")
                        diagnostics = diagnostics if isinstance(diagnostics, dict) else {}
                        name = result["printer_name"]
                        matching = [
                            printer for printer in diagnostics.get("printers") or []
                            if isinstance(printer, dict)
                            and printer.get("connection") == "usb"
                            and _is_ready_printer_entry(printer)
                            and str(name).casefold() in _printer_identifiers(printer)
                        ]
                        endpoint = (
                            _endpoint_from_detected_printer(matching[0], str(diagnostics.get("platform") or ""))
                            if len(matching) == 1 else None
                        )
                        self.config.remember_printer(name, endpoint=endpoint)
                    except (OSError, ValueError):
                        result = {**result, "success": False, "code": "printer_config_save_failed",
                                  "message": "Não foi possível salvar a impressora neste computador."}
                self.last_command_id, self.last_command_result = command_id, result
                if isinstance(result.get("diagnostics"), dict):
                    self.snapshot = (self.with_endpoint_routing(result["diagnostics"]), time.monotonic())
        if self.client.complete_command(command_id, self.last_command_result):
            self.last_command_id, self.last_command_result = "", None

    def _reconcile_unconfirmed_remote_commands(self) -> None:
        for entry in self.remote_executor.command_journal.unconfirmed():
            rc_id = str(entry.get("command_id") or "").strip()
            res = entry.get("result")
            if not rc_id or not isinstance(res, dict):
                continue
            try:
                if self.client.complete_remote_command(rc_id, res):
                    self.remote_executor.command_journal.mark_backend_confirmed(rc_id)
            except AgentAuthenticationError:
                raise
            except Exception:
                log.debug("[REMOTE CMD] Falha ao reconciliar resultado pendente '%s'.", rc_id)

    def _process_remote_commands_v2(self, response: dict) -> None:
        self._reconcile_unconfirmed_remote_commands()
        remote_commands = response.get("remote_commands")
        saw_sync_command = False
        if isinstance(remote_commands, list):
            for remote_cmd in remote_commands:
                if not isinstance(remote_cmd, dict):
                    continue
                rc_id = str(remote_cmd.get("command_id") or remote_cmd.get("id") or "").strip()
                if not rc_id:
                    continue
                if str(remote_cmd.get("command_type") or "") in ("sync_config", "update_print_config"):
                    saw_sync_command = True
                self.client.ack_remote_command(rc_id)
                result = self.remote_executor.execute(remote_cmd)
                confirmed = self.client.complete_remote_command(rc_id, result)
                if confirmed:
                    self.remote_executor.command_journal.mark_backend_confirmed(rc_id)
                if isinstance(result.get("diagnostics"), dict):
                    self.snapshot = (
                        self.with_endpoint_routing(result["diagnostics"]),
                        time.monotonic(),
                    )
        if (
            not saw_sync_command
            and response.get("config_sync_needed") is True
            and isinstance(response.get("desired_config"), dict)
            and response.get("desired_config")
        ):
            self.remote_executor._handle_sync_config(
                {
                    "desired_config": response["desired_config"],
                    "desired_config_rev": response.get("desired_config_rev"),
                }
            )


def _is_ready_printer_entry(printer: dict) -> bool:
    if not isinstance(printer, dict):
        return False
    connection = str(printer.get("connection") or "").casefold()
    if connection == "bluetooth" and not (
        printer.get("paired") is True
        and printer.get("spp") is True
    ):
        return False
    return bool(
        printer.get("available") is True
        and printer.get("present") is True
        and printer.get("configured") is True
    )


def _is_dispatchable_printer_entry(printer: dict) -> bool:
    """Pode receber tentativa de impressão sem fingir presença física."""
    if not isinstance(printer, dict):
        return False
    connection = str(printer.get("connection") or "").casefold()
    if connection == "bluetooth":
        return bool(
            printer.get("configured") is True
            and printer.get("paired") is True
            and printer.get("spp") is True
            and printer.get("dispatchable", True) is True
        )
    return _is_ready_printer_entry(printer)


def _windows_queue_identity(printer):
    if printer.get("connection") not in {"usb", "network", "unknown"}:
        return None
    name = str(printer.get("name") or "").strip()
    port = str(printer.get("uri") or "").strip()
    if not name or not port or "," in port or is_automatic_printer_name(name):
        return None
    if port.upper().startswith(("FILE:", "PORTPROMPT:", "SHRFAX:", "NUL:")):
        return None
    return name.casefold(), port.casefold()


def _endpoint_routing_registry(config, diagnostics):
    """Do not let a missing/ambiguous route borrow another printer's readiness."""
    installed = list(config.endpoints)
    printers = [p for p in diagnostics.get("printers") or [] if isinstance(p, dict)]
    windows = str(diagnostics.get("platform") or "").casefold() == "windows"
    if windows:
        identities = [(p, _windows_queue_identity(p)) for p in printers if p.get("configured") is True]
        names = Counter(identity[0] for _, identity in identities if identity)
        ports = Counter(identity[1] for _, identity in identities if identity)
        # Multiple logical names on one USB/Spooler port cannot be identified
        # as different physical printers. Keep legacy untouched; do not offer
        # either alias as an explicitly verified destination.
        ready_queues = {
            identity[0]: (p, identity) for p, identity in identities
            if identity and names[identity[0]] == 1 and ports[identity[1]] == 1
            and _is_ready_printer_entry(p) and p.get("routing_ambiguous") is not True
            and not diagnostics.get("error")
        }
        configured_queues = {
            endpoint.address.casefold() for endpoint in installed if endpoint.transport == "windows_spooler"
        }
        for name, (printer, identity) in ready_queues.items():
            if name in configured_queues:
                continue
            fingerprint = hashlib.sha256("\0".join(identity).encode("utf-8")).hexdigest()[:24]
            installed.append(PrinterEndpoint(
                id=f"win-queue-{fingerprint}", name=str(printer["name"]).strip(),
                transport="windows_spooler", address=str(printer["name"]).strip(),
            ))
    else:
        ready_queues = {}

    def ready(endpoint):
        if diagnostics.get("error"):
            return False
        if endpoint.transport == "windows_spooler":
            return endpoint.address.casefold() in ready_queues
        if endpoint.transport == "bluetooth_rfcomm":
            address = BluetoothRfcommTransport.normalize_address(endpoint.address)
            if not re.fullmatch(r"(?:[0-9A-F]{2}:){5}[0-9A-F]{2}", address):
                return False
            return any(
                p.get("connection") == "bluetooth" and _is_dispatchable_printer_entry(p)
                and address in {
                    BluetoothRfcommTransport.normalize_address(str(p.get("address") or "")),
                    BluetoothRfcommTransport.normalize_address(str(p.get("uri") or "")),
                }
                for p in printers
            )
        if endpoint.transport == "usb_direct":
            return any(
                p.get("connection") == "usb" and _is_ready_printer_entry(p) and p.get("uri") == endpoint.address
                for p in printers
            )
        if endpoint.transport == "cups":
            return any(
                _is_ready_printer_entry(p) and (p.get("cups_queue") or p.get("name")) == endpoint.address
                for p in printers
            )
        # No exact evidence for other transports is currently available.
        return False

    counts = Counter(endpoint.id for endpoint in installed)
    return [(endpoint, counts[endpoint.id] == 1 and ready(endpoint)) for endpoint in installed]


def _printer_identifiers(printer: dict) -> set[str]:
    return {
        str(printer.get(key) or "").strip().casefold()
        for key in ("name", "uri", "address", "cups_queue")
        if str(printer.get(key) or "").strip()
    }


def _endpoint_matches_printer(endpoint: PrinterEndpoint, printer: dict) -> bool:
    endpoint_values = {
        str(endpoint.name or "").strip().casefold(),
        str(endpoint.address or "").strip().casefold(),
    }
    endpoint_values.discard("")
    return bool(endpoint_values & _printer_identifiers(printer))


def _endpoint_from_detected_printer(
    printer: dict,
    platform: str,
) -> PrinterEndpoint:
    name = str(printer.get("name") or "Impressora").strip() or "Impressora"
    connection = str(printer.get("connection") or "unknown").casefold()
    uri = str(printer.get("uri") or "").strip()
    address = str(printer.get("address") or "").strip()
    cups_queue = str(printer.get("cups_queue") or "").strip()
    options = {}
    width_hint = printer.get("detected_paper_width_mm")
    if printer.get("paper_detection_source") == "model_hint" and width_hint in (58, 80):
        options["detected_paper_width_mm"] = width_hint
    elif printer.get("paper_detection_source") == "unknown":
        options["detected_paper_width_mm"] = None

    if connection == "bluetooth":
        return PrinterEndpoint(
            name=name,
            display_name=name,
            transport="bluetooth_rfcomm",
            address=address or uri,
            options={**options, "channel": 1},
        )
    if connection == "usb":
        if uri.startswith("/dev/"):
            return PrinterEndpoint(
                name=name,
                display_name=name,
                transport="usb_direct",
                address=uri,
                options=options,
            )
        return PrinterEndpoint(
            name=name,
            display_name=name,
            transport=(
                "windows_spooler"
                if platform.casefold() == "windows"
                else "cups"
            ),
            address=name if platform.casefold() == "windows" else (cups_queue or name),
            options=options,
        )
    if connection == "network" and (
        uri.startswith("socket://") or uri.startswith("tcp://")
    ):
        return PrinterEndpoint(
            name=name,
            display_name=name,
            transport="tcp",
            address=uri.split("://", 1)[1],
            options=options,
        )
    return PrinterEndpoint(
        name=name,
        display_name=name,
        transport=(
            "windows_spooler"
            if platform.casefold() == "windows"
            else "cups"
        ),
        address=cups_queue or name,
        options=options,
    )


def bind_single_ready_printer(
    config: AgentConfig,
    diagnostics: dict,
) -> str:
    """
    Mantém o destino padrão alinhado ao único equipamento realmente utilizável.

    Isso cobre upgrades em que a configuração antiga ainda aponta para uma USB
    desconectada, mas o agente já detecta uma única impressora funcional por
    Bluetooth, USB ou rede. Rotas que compartilhavam o padrão antigo acompanham
    a troca; rotas dedicadas a outra impressora continuam intactas.
    """
    ready_printers = [
        printer
        for printer in diagnostics.get("printers") or []
        if (
            isinstance(printer, dict)
            and _is_dispatchable_printer_entry(printer)
            and str(printer.get("name") or "").strip()
        )
    ]
    if len(ready_printers) != 1:
        return ""

    selected = ready_printers[0]
    current_endpoint = config.resolve_destination("PADRAO")
    if current_endpoint is not None and _endpoint_matches_printer(
        current_endpoint,
        selected,
    ):
        return ""

    endpoint = _endpoint_from_detected_printer(
        selected,
        str(diagnostics.get("platform") or ""),
    )
    config.remember_printer(
        endpoint.name,
        endpoint=endpoint,
        replace_existing_default_routes=True,
    )
    log.info(
        "[IMPRESSORA] '%s' virou a impressora principal porque é o único "
        "equipamento pronto detectado (%s).",
        endpoint.name,
        endpoint.transport,
    )
    return endpoint.name


def bind_single_ready_windows_usb(
    config: AgentConfig,
    diagnostics: dict,
) -> str:
    """Seleciona automaticamente uma única fila USB pronta no Windows."""
    if str(diagnostics.get("platform") or "").casefold() != "windows":
        return ""
    current = str(config.printers.get("PADRAO") or "Padrão")
    if not is_automatic_printer_name(current):
        return ""

    ready_usb = [
        printer
        for printer in diagnostics.get("printers") or []
        if (
            isinstance(printer, dict)
            and printer.get("connection") == "usb"
            and printer.get("available") is True
            and printer.get("present") is True
            and printer.get("configured") is True
            and str(printer.get("name") or "").strip()
        )
    ]
    if len(ready_usb) != 1:
        return ""
    printer_name = str(ready_usb[0]["name"]).strip()
    config.remember_printer(printer_name)
    log.info(
        "[IMPRESSORA] Fila USB '%s' selecionada automaticamente sem "
        "alterar a impressora padrão do Windows.",
        printer_name,
    )
    return printer_name


def _diagnostics_have_ready_printer(diagnostics: dict) -> bool:
    return any(
        _is_ready_printer_entry(printer)
        for printer in diagnostics.get("printers") or []
        if isinstance(printer, dict)
    )


def _diagnostics_have_dispatchable_printer(diagnostics: dict) -> bool:
    return any(
        _is_dispatchable_printer_entry(printer)
        for printer in diagnostics.get("printers") or []
        if isinstance(printer, dict)
    )


def execute_agent_command(adapter, command: dict) -> dict:
    """Executa somente comandos locais conhecidos e sempre devolve diagnóstico."""
    action = str(command.get("action") or "")
    try:
        if action == "connect_usb":
            return adapter.connect_usb(
                requested_name=str(command.get("printer_name") or ""),
                requested_uri=str(command.get("printer_uri") or ""),
            )
        if action == "test_bluetooth":
            return adapter.test_bluetooth(
                requested_name=str(command.get("printer_name") or ""),
                requested_uri=str(command.get("printer_uri") or ""),
            )
        return {
            "success": False,
            "code": "unsupported_command",
            "message": "O agente recebeu um comando que não reconhece.",
            "printer_name": None,
            "diagnostics": adapter.get_diagnostics(),
        }
    except Exception:
        log.exception(
            "[COMANDO LOCAL] Falha inesperada ao executar '%s'.",
            action or "desconhecido",
        )
        if action == "test_bluetooth":
            message = (
                "Não foi possível concluir o teste Bluetooth neste computador."
            )
        else:
            message = (
                "Não foi possível concluir a conexão automática com o USB."
            )
        return {
            "success": False,
            "code": "command_failed",
            "message": message,
            "printer_name": None,
            "diagnostics": adapter.get_diagnostics(),
        }


def _settle_rejected_acks(journal: PrintJournal, ack_result) -> frozenset:
    """Encerra localmente confirmações que o backend recusou em definitivo.

    O backend só recusa um ``complete-batch`` quando o trabalho não existe
    mais, já está encerrado (cancelado/falho) ou pertence a outro agente —
    por exemplo, um trabalho impresso antes de um novo pareamento deste
    computador. Reenviar para sempre não muda o resultado e gerava tráfego
    contínuo. O registro ``printed`` permanece no diário, então a proteção
    contra reimpressão por ``job_id``/``idempotency_key`` é preservada.
    """
    rejected = frozenset(getattr(ack_result, "rejected", ()) or ())
    for job_id in rejected:
        journal.mark_backend_confirmed(job_id)
        log.warning(
            "[RESILIÊNCIA] Backend recusou definitivamente a confirmação do job '%s'; "
            "o registro local foi encerrado sem reimprimir.",
            job_id,
        )
    return rejected


def process_unconfirmed_journal_jobs(client: KomaApiClient, journal: PrintJournal):
    """
    Verifica e reenvia confirmações (complete_job) para o backend de trabalhos
    que já foram aceitos pelo spooler, mas a conexão caiu antes de notificar o servidor.
    """
    unconfirmed = journal.get_unconfirmed_printed_jobs()
    if len(unconfirmed) > 1:
        confirmations = [
            {
                "job_id": item["job_id"],
                "printer_name": item["printer_name"] or "Padrão",
            }
            for item in unconfirmed[:10]
        ]
        confirmed_ids = client.complete_jobs(confirmations)
        _settle_rejected_acks(journal, confirmed_ids)
        for item in confirmations:
            job_id = item["job_id"]
            if job_id in confirmed_ids:
                journal.mark_backend_confirmed(job_id)
                log.info(
                    "[RESILIÊNCIA] Job '%s' re-confirmado em lote com "
                    "SUCESSO no backend!",
                    job_id,
                )
        return

    for item in unconfirmed:
        job_id = item["job_id"]
        printer = item["printer_name"] or "Padrão"
        log.info(f"[RESILIÊNCIA] Tentando re-confirmar no backend o job '{job_id}' (já aceito pelo spooler)...")
        if client.complete_job(job_id, printer_name=printer):
            journal.mark_backend_confirmed(job_id)
            log.info(f"[RESILIÊNCIA] Job '{job_id}' re-confirmado com SUCESSO no backend!")


def process_shadow_simulation(
    client: KomaApiClient,
    simulator_server,
) -> int:
    """Renderiza novos jobs em paralelo lógico, sem tocar na fila autoritativa."""
    if simulator_server is None or not simulator_server.auto_state.is_enabled():
        return 0

    state = simulator_server.auto_state
    started = time.perf_counter()
    feed = client.get_simulator_feed(state.cursor(), limit=10)
    feed_ms = round((time.perf_counter() - started) * 1000, 3)
    if feed is None:
        state.record_error(
            "backend_feed",
            "O backend não respondeu ao feed read-only do simulador.",
        )
        return 0

    state.update_cursor(feed.get("cursor"))
    items = feed.get("items") if isinstance(feed, dict) else []
    if not isinstance(items, list):
        state.record_error(
            "backend_feed",
            "O backend retornou um feed de simulação inválido.",
        )
        return 0

    processed = 0
    for job in items:
        if not isinstance(job, dict) or not isinstance(job.get("payload_text"), str):
            continue
        try:
            simulation = simulate_payload(job["payload_text"])
            state.record(
                job=job,
                simulation=simulation,
                feed_request_ms=feed_ms,
            )
            processed += 1
            log.info(
                "[SIMULADOR] job=%s observacao_backend_ms=%s "
                "feed_api_ms=%s render_ms=%s bytes=%s",
                job.get("id"),
                job.get("server_observed_latency_ms"),
                feed_ms,
                simulation.get("agent_render_ms"),
                simulation.get("raw_byte_count"),
            )
        except Exception as exc:
            log.exception(
                "[SIMULADOR] Falha ao renderizar job '%s' em modo sombra.",
                job.get("id"),
            )
            state.record_error("escpos_render", str(exc))
    return processed


def run_agent_loop(config: AgentConfig, max_loops: int | None = None, *, status_reporter=None):
    """Drain tickets independently of slow diagnostics and cloud acknowledgments.

    The journal is committed before queuing acknowledgments. On restart its
    unconfirmed records are replayed without submitting the ticket again.
    """
    client = KomaApiClient(config.api_url, config.agent_token)
    ack_client = KomaApiClient(config.api_url, config.agent_token)
    journal = PrintJournal(db_path=str(Path(config.config_path).resolve().with_name("journal.db")))
    adapter = get_adapter(config.adapter, output_dir=config.output_dir)
    hardware_lock = Lock()
    maintenance = AgentMaintenance(config, adapter, hardware_lock, status_reporter)
    wakeup_event = Event()
    wakeup_listener = None
    simulator_server = None
    # Linux staged installation can prove heartbeat before it is safe to let
    # the candidate claim work. The activation file belongs to its runtime.
    activation_file = os.getenv("KOMA_PRINT_ACTIVATION_FILE")
    activation_pending = bool(activation_file)
    # Focused unit tests run a bounded loop and must never open external
    # sockets. Production is unbounded, so only the real daemon starts SSE.
    if max_loops is None and config.agent_token:
        wakeup_listener = PrintWakeupListener(
            config.api_url,
            config.agent_token,
            wakeup_event,
        )
        wakeup_listener.start()
        maintenance.wakeup_listener = wakeup_listener
        simulator_server = start_simulator_server(
            type(adapter).__name__,
            agent_id_provider=lambda: config.agent_id,
            status_provider=(lambda: read_agent_status(status_reporter.path)) if status_reporter is not None else None,
        )
    pending = {}
    ack_future = maintenance_future = None
    ack_items = []
    next_ack_at = last_reconciliation = 0.0
    loop_count = 0
    consecutive_empty_polls = 0
    log.info(
        "[AGENTE] Transporte independente; polling=%ss, lote=%s, wakeup=%s",
        config.poll_interval_seconds,
        config.claim_batch_size,
        "sse+postgres" if wakeup_listener is not None else "polling",
    )

    def collect_ack():
        nonlocal ack_future, next_ack_at
        completed_future, ack_future = ack_future, None
        confirmed = completed_future.result()
        rejected = _settle_rejected_acks(journal, confirmed)
        for item in ack_items:
            job_id = item["job_id"]
            if job_id in confirmed:
                journal.mark_backend_confirmed(job_id)
                pending.pop(job_id, None)
            elif job_id in rejected:
                pending.pop(job_id, None)
        settled = len(confirmed) + len(rejected)
        next_ack_at = time.monotonic() + (RECONCILIATION_INTERVAL_SECONDS if settled < len(ack_items) else 0)

    try:
        with ThreadPoolExecutor(max_workers=1, thread_name_prefix="koma-control") as control, \
             ThreadPoolExecutor(max_workers=1, thread_name_prefix="koma-ack") as acknowledgments:
            try:
                while max_loops is None or loop_count < max_loops:
                    loop_count += 1
                    should_wait = True
                    try:
                        if wakeup_listener is not None and wakeup_listener.authentication_failed.is_set():
                            raise AgentAuthenticationError(
                                "A autorização deste computador foi revogada."
                            )
                        now = time.monotonic()
                        if maintenance_future is not None and maintenance_future.done():
                            completed_maintenance = maintenance_future
                            maintenance_future = None
                            completed_maintenance.result()  # Propagate revoked credentials.
                        if maintenance_future is None:
                            maintenance_future = control.submit(maintenance.tick)
                        if ack_future is not None and ack_future.done():
                            collect_ack()
                        if now - last_reconciliation >= RECONCILIATION_INTERVAL_SECONDS:
                            for item in journal.get_unconfirmed_printed_jobs():
                                pending[item["job_id"]] = {"job_id": item["job_id"], "printer_name": item["printer_name"] or "Padrão"}
                            last_reconciliation = now

                        if activation_pending:
                            activation_pending = not Path(activation_file).is_file()
                        if (not activation_pending and simulator_server is not None
                                and simulator_server.auto_state.is_enabled()):
                            process_shadow_simulation(client, simulator_server)

                        diagnostics, checked_at = maintenance.snapshot
                        ready = not activation_pending and (
                            not bool(getattr(adapter, "requires_physical_printer", True)) or (
                                now - checked_at <= MAX_DIAGNOSTIC_AGE_SECONDS
                                and _diagnostics_have_dispatchable_printer(diagnostics)
                            )
                        )
                        if ready:
                            started = time.perf_counter()
                            jobs = client.claim_jobs(config.claim_batch_size)
                            claim_ms = round((time.perf_counter() - started) * 1000)
                            if jobs:
                                consecutive_empty_polls = 0
                                with hardware_lock:
                                    explicit_targets = None
                                    if any("printer_endpoint_id" in job for job in jobs):
                                        explicit_targets = [
                                            endpoint for endpoint, available in _endpoint_routing_registry(config, diagnostics)
                                            if available
                                        ] if getattr(adapter, "requires_physical_printer", True) else []
                                    outcomes = dispatch_claimed_jobs(
                                        adapter, journal, jobs, config, config.max_parallel_printers,
                                        explicit_targets=explicit_targets,
                                    )
                                failures = [item for item in outcomes if item["state"] == "failed"]
                                releases = [item["job"]["id"] for item in outcomes if item["state"] == "release"]
                                for item in outcomes:
                                    if item["state"] == "accepted":
                                        job_id = item["job"]["id"]
                                        pending[job_id] = {"job_id": job_id, "printer_name": item["printer_name"]}
                                        log.info("[LATÊNCIA] job=%s fila_ms=%s reserva_api_ms=%s envio_spooler_ms=%s",
                                                 job_id, item["job"].get("queue_latency_ms"), claim_ms, item["submit_ms"])
                                for item in failures:
                                    client.fail_job(item["job"]["id"], error_msg="Falha ao enviar à impressora local.")
                                if releases:
                                    client.release_jobs(releases)
                                if failures:
                                    maintenance.snapshot = ({}, 0.0)
                                # The backend may still hold the preceding
                                # readiness heartbeat. Do not busy-loop when
                                # an explicitly bound claim has to be released.
                                should_wait = bool(failures or any(item.get("routing_unavailable") for item in outcomes))
                            else:
                                consecutive_empty_polls += 1
                        if ack_future is None and pending and now >= next_ack_at:
                            ack_items = list(pending.values())[:10]
                            ack_future = acknowledgments.submit(ack_client.complete_jobs, ack_items)
                    except AgentAuthenticationError:
                        raise
                    except Exception:
                        consecutive_empty_polls += 1
                        log.exception("[AGENTE] Falha transitória; a fila local será reconciliada.")
                    if maintenance.restart_requested.is_set():
                        log.info("[AGENTE] Reinício controlado solicitado via comando remoto.")
                        break
                    if max_loops is not None and loop_count >= max_loops:
                        break
                    if should_wait:
                        wait_seconds = compute_idle_poll_seconds(
                            config.poll_interval_seconds,
                            consecutive_empty_polls,
                            wakeup_listener,
                        )
                        if wakeup_event.wait(wait_seconds):
                            consecutive_empty_polls = 0
                        wakeup_event.clear()
            finally:
                # Bounded HTTP timeouts; leave unacknowledged jobs durable on
                # disk. Never clear credentials or the journal during shutdown.
                if ack_future is not None:
                    collect_ack()
                if maintenance_future is not None:
                    maintenance_future.result()
    except KeyboardInterrupt:
        log.info("[AGENTE] Encerrado; confirmações pendentes permanecem no diário local.")
    finally:
        if wakeup_listener is not None:
            wakeup_listener.stop()
        if simulator_server is not None:
            simulator_server.close()
        client.session.close()
        ack_client.session.close()
        maintenance.client.session.close()
    if maintenance.restart_requested.is_set():
        return RESTART_REQUESTED_EXIT
    return None
