"""
Suíte de Testes Automatizados para o Kôma Print Agent Multiplataforma.
"""

import os
import shutil
import tempfile
import time
from types import SimpleNamespace
import pytest
from unittest.mock import MagicMock, patch

import sys
current_dir = os.path.dirname(os.path.abspath(__file__))
agent_dir = os.path.abspath(os.path.join(current_dir, ".."))
if agent_dir not in sys.path:
    sys.path.insert(0, agent_dir)

from config import AgentConfig
from api_client import AGENT_VERSION, AgentAuthenticationError, KomaApiClient
from journal import PrintJournal
from adapters.file import FilePrinterAdapter
from adapters.linux import _discover_bluetooth_spp_printers
from adapters.windows import (
    WindowsPrinterAdapter,
    _is_virtual_printer,
    _matches_present_usb_device,
)
from adapters import get_adapter
from worker import (
    AgentMaintenance,
    bind_single_ready_printer,
    bind_single_ready_windows_usb,
    execute_agent_command,
    run_agent_loop,
    process_unconfirmed_journal_jobs,
    process_shadow_simulation,
)
from dispatcher import dispatch_claimed_jobs
from simulator import AutoSimulationState


@pytest.fixture
def temp_dir():
    dir_path = tempfile.mkdtemp()
    yield dir_path
    shutil.rmtree(dir_path, ignore_errors=True)


@pytest.fixture(autouse=True)
def disable_live_bluetooth_discovery():
    """Mantém a suíte determinística sem depender do bluetoothd do host."""
    with patch(
        "adapters.linux._discover_bluetooth_spp_printers",
        return_value=[],
    ):
        yield


def test_shadow_simulation_observes_and_renders_without_claiming():
    client = MagicMock(spec=KomaApiClient)
    state = AutoSimulationState()
    state.start()
    simulator_server = SimpleNamespace(auto_state=state)
    client.get_simulator_feed.return_value = {
        "cursor": {
            "created_at": "2026-09-20T20:00:00+00:00",
            "id": "job-shadow-1",
        },
        "items": [
            {
                "id": "job-shadow-1",
                "reference": "Pedido #742",
                "document_type": "producao",
                "destination": "COZINHA",
                "source_type": "pedido",
                "source_id": "pedido-742",
                "status": "pending",
                "payload_text": "PEDIDO #742\n1x X-Salada",
                "created_at": "2026-09-20T20:00:00+00:00",
                "claimed_at": None,
                "printed_at": None,
                "queue_latency_ms": None,
                "server_observed_latency_ms": 18,
                "physical_completion_tracking": False,
            }
        ],
    }

    processed = process_shadow_simulation(client, simulator_server)

    assert processed == 1
    status = state.snapshot()
    assert status["enabled"] is True
    assert status["processed_count"] == 1
    assert status["authoritative_queue_mutation"] is False
    assert status["physical_usb_write"] is False
    assert status["last_event"]["job"]["id"] == "job-shadow-1"
    assert status["last_event"]["simulation"]["raw_byte_count"] > 0
    assert status["last_event"]["observed"]["server_observed_latency_ms"] == 18
    client.claim_jobs.assert_not_called()
    client.complete_jobs.assert_not_called()


def test_shadow_simulation_is_idle_until_explicitly_enabled():
    client = MagicMock(spec=KomaApiClient)
    simulator_server = SimpleNamespace(auto_state=AutoSimulationState())

    assert process_shadow_simulation(client, simulator_server) == 0
    client.get_simulator_feed.assert_not_called()


def test_file_printer_adapter_generates_readable_ticket(temp_dir):
    """Testa se o adaptador 'file' gera cupons texto legíveis com itens, observações e corte simulado."""
    adapter = FilePrinterAdapter(output_dir=temp_dir)
    payload = "MESA 5 - PEDIDO #102\n1x 001 - Hambúrguer Tradicional\n  Obs: Sem cebola\n1x 007 - Sucos de Laranja"
    
    success = adapter.print_ticket(payload, printer_name="Cozinha Thermal", doc_type="PRODUCAO")
    assert success is True

    files = os.listdir(temp_dir)
    assert len(files) == 1
    assert files[0].startswith("ticket_producao_")

    filepath = os.path.join(temp_dir, files[0])
    with open(filepath, "r", encoding="utf-8") as f:
        content = f.read()

    assert "KÔMA BISTRÔ - SIMULADOR DE IMPRESSÃO LOCAL" in content
    assert "Impressora Alvo: Cozinha Thermal" in content
    assert "1x 001 - Hambúrguer Tradicional" in content
    assert "Obs: Sem cebola" in content
    assert "[ === CORTE DE PAPEL SIMULADO === ]" in content


def test_print_journal_idempotency(temp_dir):
    """Testa idempotência e registro de trabalhos no diário SQLite local."""
    db_path = os.path.join(temp_dir, "test_journal.db")
    journal = PrintJournal(db_path=db_path)

    assert journal.is_printed("job-123") is False

    # Registra impressão concluída no papel (mas ainda não confirmada na API)
    journal.record_print_success("job-123", idempotency_key="ikey-123", printer_name="EPSON TM-T20", confirmed=False)

    assert journal.is_printed("job-123") is True
    assert journal.is_printed("other-job", idempotency_key="ikey-123") is True
    assert journal.is_confirmed("job-123") is False

    # Valida busca de jobs pendentes de confirmação HTTP
    unconfirmed = journal.get_unconfirmed_printed_jobs()
    assert len(unconfirmed) == 1
    assert unconfirmed[0]["job_id"] == "job-123"

    # Marca como confirmado no backend
    journal.mark_backend_confirmed("job-123")
    assert journal.is_confirmed("job-123") is True
    assert len(journal.get_unconfirmed_printed_jobs()) == 0


def test_dispatcher_skips_repeated_diagnostics_and_preserves_fifo(temp_dir):
    journal = PrintJournal(os.path.join(temp_dir, "dispatcher.db"))
    adapter = MagicMock()
    adapter.print_ticket.return_value = True
    jobs = [
        {
            "id": f"job-{index}",
            "idempotency_key": f"ikey-{index}",
            "destination": "COZINHA",
            "document_type": "producao",
            "payload_text": f"CUPOM {index}",
        }
        for index in range(10)
    ]

    outcomes = dispatch_claimed_jobs(
        adapter,
        journal,
        jobs,
        {"COZINHA": "G250"},
        max_parallel_printers=4,
    )

    assert [item["state"] for item in outcomes] == ["accepted"] * 10
    assert [call.args[0] for call in adapter.print_ticket.call_args_list] == [
        f"CUPOM {index}" for index in range(10)
    ]
    assert all(
        call.kwargs["skip_ready_check"] is True
        for call in adapter.print_ticket.call_args_list
    )


def test_dispatcher_processes_different_printers_in_parallel(temp_dir):
    import threading

    journal = PrintJournal(os.path.join(temp_dir, "parallel.db"))
    adapter = MagicMock()

    # Usa Barrier(2) para provar deterministicamente que duas impressoras distintas
    # entram em execução simultânea antes de qualquer uma ser liberada.
    barrier = threading.Barrier(2)
    entered_simultaneously = []

    def parallel_submit(*args, **kwargs):
        printer_name = args[1] if len(args) > 1 else kwargs.get("printer_name", "printer")
        try:
            barrier.wait(timeout=5.0)
            entered_simultaneously.append(printer_name)
        except threading.BrokenBarrierError:
            pass
        return True

    adapter.print_ticket.side_effect = parallel_submit
    jobs = [
        {
            "id": "job-kitchen",
            "idempotency_key": "ikey-kitchen",
            "destination": "COZINHA",
            "document_type": "producao",
            "payload_text": "COZINHA",
        },
        {
            "id": "job-bar",
            "idempotency_key": "ikey-bar",
            "destination": "BAR",
            "document_type": "producao",
            "payload_text": "BAR",
        },
    ]

    outcomes = dispatch_claimed_jobs(
        adapter,
        journal,
        jobs,
        {"COZINHA": "G250", "BAR": "Bar Thermal"},
        max_parallel_printers=2,
    )

    assert [item["state"] for item in outcomes] == ["accepted", "accepted"]
    assert len(entered_simultaneously) == 2
    assert set(entered_simultaneously) == {"G250", "Bar Thermal"}


def test_dispatcher_serializes_jobs_for_same_printer(temp_dir):
    import threading

    journal = PrintJournal(os.path.join(temp_dir, "same_printer.db"))
    adapter = MagicMock()

    active_count = 0
    max_concurrent_for_same_printer = 0
    lock = threading.Lock()

    def tracking_submit(*args, **kwargs):
        nonlocal active_count, max_concurrent_for_same_printer
        with lock:
            active_count += 1
            if active_count > max_concurrent_for_same_printer:
                max_concurrent_for_same_printer = active_count
        time.sleep(0.01)
        with lock:
            active_count -= 1
        return True

    adapter.print_ticket.side_effect = tracking_submit
    jobs = [
        {
            "id": f"job-same-{i}",
            "idempotency_key": f"ikey-same-{i}",
            "destination": "COZINHA",
            "document_type": "producao",
            "payload_text": f"COZINHA {i}",
        }
        for i in range(4)
    ]

    outcomes = dispatch_claimed_jobs(
        adapter,
        journal,
        jobs,
        {"COZINHA": "G250"},
        max_parallel_printers=4,
    )

    assert [item["state"] for item in outcomes] == ["accepted"] * 4
    assert max_concurrent_for_same_printer == 1


def test_offline_resilience_reconfirms_without_reprinting(temp_dir):
    """
    Cenário Crítico: Impressão física ocorreu, mas a conexão caiu antes da confirmação HTTP.
    Valida se na reconexão o agente re-envia a confirmação para a API SEM reimprimir no papel.
    """
    db_path = os.path.join(temp_dir, "resilience.db")
    journal = PrintJournal(db_path=db_path)
    
    mock_client = MagicMock(spec=KomaApiClient)
    mock_client.complete_job.return_value = True

    # Registra job impresso localmente mas não confirmado
    journal.record_print_success("job-offline-01", "ikey-offline-01", "Cozinha", confirmed=False)

    # Executa conciliação de resiliência
    process_unconfirmed_journal_jobs(mock_client, journal)

    # Verifica que o client tentou confirmar o job e o journal atualizou para confirmado
    mock_client.complete_job.assert_called_once_with("job-offline-01", printer_name="Cozinha")
    assert journal.is_confirmed("job-offline-01") is True


def test_linux_adapter_does_not_fake_print_success(temp_dir):
    """Falha real de CUPS não pode ser registrada como impressão concluída."""
    file_adapter = get_adapter("file", output_dir=temp_dir)
    assert isinstance(file_adapter, FilePrinterAdapter)

    linux_adapter = get_adapter("linux", output_dir=temp_dir)
    failed_process = MagicMock(returncode=1, stdout=b"", stderr=b"fila ausente")
    with patch("adapters.linux.subprocess.run", return_value=failed_process):
        result = linux_adapter.print_ticket(
            "Teste Linux",
            "Impressora_Inexistente",
            "PRODUCAO",
        )

    assert result is False
    assert not [
        name for name in os.listdir(temp_dir)
        if name.startswith("ticket_")
    ]


def test_linux_bluetooth_diagnostics_reports_paired_spp_printer():
    devices_probe = MagicMock(
        returncode=0,
        stdout=b"Device 86:67:7A:6B:30:C4 KA7\n",
        stderr=b"",
    )
    info_probe = MagicMock(
        returncode=0,
        stdout=(
            b"Device 86:67:7A:6B:30:C4 (public)\n"
            b"\tName: KA-1445\n"
            b"\tAlias: KA7\n"
            b"\tIcon: printer\n"
            b"\tPaired: yes\n"
            b"\tBonded: yes\n"
            b"\tTrusted: yes\n"
            b"\tBlocked: no\n"
            b"\tConnected: no\n"
            b"\tUUID: Serial Port "
            b"(00001101-0000-1000-8000-00805f9b34fb)\n"
        ),
        stderr=b"",
    )

    with (
        patch(
            "adapters.linux.shutil.which",
            return_value="/usr/bin/bluetoothctl",
        ),
        patch(
            "adapters.linux._run_bluetooth_command",
            side_effect=[devices_probe, info_probe],
        ),
    ):
        printers = _discover_bluetooth_spp_printers()

    assert printers == [
        {
            "name": "KA-1445",
            "connection": "bluetooth",
            "uri": "bluetooth://86:67:7A:6B:30:C4",
            "address": "86:67:7A:6B:30:C4",
            "is_default": False,
            "available": False,
            "present": False,
            "configured": True,
            "dispatchable": True,
            "paired": True,
            "trusted": True,
            "connected": False,
            "reachable": False,
            "spp": True,
        }
    ]


def test_linux_bluetooth_diagnostics_never_opens_rfcomm_socket():
    devices_probe = MagicMock(
        returncode=0,
        stdout=b"Device 86:67:7A:6B:30:C4 KA7\n",
        stderr=b"",
    )
    info_probe = MagicMock(
        returncode=0,
        stdout=(
            b"Device 86:67:7A:6B:30:C4 (public)\n"
            b"\tName: KA-1445\n"
            b"\tPaired: yes\n"
            b"\tTrusted: yes\n"
            b"\tConnected: no\n"
            b"\tUUID: Serial Port "
            b"(00001101-0000-1000-8000-00805f9b34fb)\n"
        ),
        stderr=b"",
    )

    with (
        patch(
            "adapters.linux.shutil.which",
            return_value="/usr/bin/bluetoothctl",
        ),
        patch(
            "adapters.linux._run_bluetooth_command",
            side_effect=[devices_probe, info_probe],
        ),
        patch("adapters.linux.BluetoothRfcommTransport.probe") as probe,
    ):
        printers = _discover_bluetooth_spp_printers()

    assert printers[0]["paired"] is True
    assert printers[0]["connected"] is False
    assert printers[0]["dispatchable"] is True
    assert printers[0]["reachable"] is False
    assert printers[0]["available"] is False
    assert printers[0]["present"] is False
    probe.assert_not_called()


def test_linux_bluetooth_diagnostics_ignores_devices_without_spp():
    devices_probe = MagicMock(
        returncode=0,
        stdout=b"Device 03:25:33:33:F6:D0 GamePadPlus V3\n",
        stderr=b"",
    )
    info_probe = MagicMock(
        returncode=0,
        stdout=(
            b"Device 03:25:33:33:F6:D0 (public)\n"
            b"\tName: GamePadPlus V3\n"
            b"\tPaired: yes\n"
            b"\tTrusted: yes\n"
            b"\tConnected: yes\n"
            b"\tUUID: Human Interface Device "
            b"(00001124-0000-1000-8000-00805f9b34fb)\n"
        ),
        stderr=b"",
    )

    with (
        patch(
            "adapters.linux.shutil.which",
            return_value="/usr/bin/bluetoothctl",
        ),
        patch(
            "adapters.linux._run_bluetooth_command",
            side_effect=[devices_probe, info_probe],
        ),
    ):
        assert _discover_bluetooth_spp_printers() == []


def test_linux_adapter_deduplicates_cups_bluetooth_queue_with_bluez_device(
    temp_dir,
):
    linux_adapter = get_adapter("linux", output_dir=temp_dir)
    default_probe = MagicMock(
        returncode=0,
        stdout=b"destino padrao do sistema: Kapbom\n",
        stderr=b"",
    )
    live_devices_probe = MagicMock(
        returncode=0,
        stdout=b"",
        stderr=b"",
    )
    devices_probe = MagicMock(
        returncode=0,
        stdout=(
            b"dispositivo de G250: usb://Gertec/G250\n"
            b"dispositivo de Kapbom: bluetooth://86677a6b30c4\n"
        ),
        stderr=b"",
    )
    bluetooth_printer = {
        "name": "KA-1445",
        "connection": "bluetooth",
        "uri": "bluetooth://86:67:7A:6B:30:C4",
        "address": "86:67:7A:6B:30:C4",
        "is_default": False,
        "available": False,
        "present": False,
        "configured": True,
        "dispatchable": True,
        "paired": True,
        "trusted": True,
        "connected": False,
        "spp": True,
    }

    with (
        patch(
            "adapters.linux._run_cups_command",
            side_effect=[
                default_probe,
                live_devices_probe,
                devices_probe,
            ],
        ),
        patch(
            "adapters.linux._discover_bluetooth_spp_printers",
            return_value=[bluetooth_printer],
        ),
        patch("adapters.linux.glob.glob", return_value=[]),
    ):
        diagnostics = linux_adapter.get_diagnostics()

    bluetooth = [
        printer
        for printer in diagnostics["printers"]
        if printer["connection"] == "bluetooth"
    ]
    assert bluetooth == [
        {
            **bluetooth_printer,
            "is_default": True,
            "cups_queue": "Kapbom",
            "detected_paper_width_mm": 58,
            "paper_detection_source": "model_hint",
        }
    ]
    assert diagnostics["default_printer"] == "KA-1445"
    assert all(
        printer["name"] != "Kapbom"
        for printer in diagnostics["printers"]
    )


def test_linux_adapter_classifies_unmatched_cups_bluetooth_queue(temp_dir):
    linux_adapter = get_adapter("linux", output_dir=temp_dir)
    default_probe = MagicMock(returncode=1, stdout=b"", stderr=b"")
    live_devices_probe = MagicMock(returncode=0, stdout=b"", stderr=b"")
    devices_probe = MagicMock(
        returncode=0,
        stdout=b"dispositivo de Kapbom: bluetooth://86677a6b30c4\n",
        stderr=b"",
    )

    with (
        patch(
            "adapters.linux._run_cups_command",
            side_effect=[
                default_probe,
                live_devices_probe,
                devices_probe,
            ],
        ),
        patch(
            "adapters.linux._discover_bluetooth_spp_printers",
            return_value=[],
        ),
        patch("adapters.linux.glob.glob", return_value=[]),
    ):
        diagnostics = linux_adapter.get_diagnostics()

    assert diagnostics["printers"] == [
        {
            "name": "Kapbom",
            "connection": "bluetooth",
            "uri": "bluetooth://86677a6b30c4",
            "is_default": False,
            "available": False,
            "present": False,
            "configured": True,
            "cups_queue": "Kapbom",
            "detected_paper_width_mm": None,
            "paper_detection_source": "unknown",
        }
    ]


def test_linux_adapter_reports_cups_usb_printer(temp_dir):
    linux_adapter = get_adapter("linux", output_dir=temp_dir)
    default_probe = MagicMock(
        returncode=0,
        stdout=b"destino padrao do sistema: G250\n",
        stderr=b"",
    )
    devices_probe = MagicMock(
        returncode=0,
        stdout=b"dispositivo para G250: usb://GERTEC/G250\n",
        stderr=b"",
    )
    live_devices_probe = MagicMock(
        returncode=0,
        stdout=b"direct usb://GERTEC/G250\n",
        stderr=b"",
    )

    with (
        patch(
            "adapters.linux._run_cups_command",
            side_effect=[
                default_probe,
                live_devices_probe,
                devices_probe,
            ],
        ),
        patch("adapters.linux.glob.glob", return_value=[]),
    ):
        diagnostics = linux_adapter.get_diagnostics()

    assert diagnostics["default_printer"] == "G250"
    assert diagnostics["printers"] == [
        {
            "name": "G250",
            "connection": "usb",
            "uri": "usb://GERTEC/G250",
            "detected_paper_width_mm": 80,
            "paper_detection_source": "model_hint",
            "is_default": True,
            "available": True,
            "present": True,
            "configured": True,
        }
    ]


def test_linux_adapter_reconnects_ready_usb_and_sets_default(temp_dir):
    linux_adapter = get_adapter("linux", output_dir=temp_dir)
    default_probe = MagicMock(
        returncode=0,
        stdout=b"destino padrao do sistema: G250\n",
        stderr=b"",
    )
    live_devices_probe = MagicMock(
        returncode=0,
        stdout=b"direct usb://GERTEC/G250\n",
        stderr=b"",
    )
    devices_probe = MagicMock(
        returncode=0,
        stdout=b"dispositivo para G250: usb://GERTEC/G250\n",
        stderr=b"",
    )
    set_default = MagicMock(returncode=0, stdout=b"", stderr=b"")

    with (
        patch(
            "adapters.linux._run_cups_command",
            side_effect=[
                default_probe,
                live_devices_probe,
                devices_probe,
                set_default,
                default_probe,
                live_devices_probe,
                devices_probe,
            ],
        ) as command,
        patch("adapters.linux.glob.glob", return_value=[]),
    ):
        result = linux_adapter.connect_usb(
            requested_name="G250",
            requested_uri="usb://GERTEC/G250",
        )

    assert result["success"] is True
    assert result["code"] == "usb_connected"
    assert result["printer_name"] == "G250"
    assert ["lpoptions", "-d", "G250"] in [
        call.args[0]
        for call in command.call_args_list
    ]


def test_linux_adapter_finishes_with_error_when_usb_is_absent(temp_dir):
    linux_adapter = get_adapter("linux", output_dir=temp_dir)
    unavailable = MagicMock(returncode=1, stdout=b"", stderr=b"")

    with (
        patch(
            "adapters.linux._run_cups_command",
            return_value=unavailable,
        ),
        patch("adapters.linux.glob.glob", return_value=[]),
    ):
        result = linux_adapter.connect_usb()

    assert result["success"] is False
    assert result["code"] == "usb_not_found"
    assert "Nenhuma impressora física" in result["message"]


def test_linux_adapter_does_not_treat_stale_cups_queue_as_connected(
    temp_dir,
):
    linux_adapter = get_adapter("linux", output_dir=temp_dir)
    default_probe = MagicMock(
        returncode=0,
        stdout=b"destino padrao do sistema: G250\n",
        stderr=b"",
    )
    live_devices_probe = MagicMock(
        returncode=0,
        stdout=b"network socket\n",
        stderr=b"",
    )
    devices_probe = MagicMock(
        returncode=0,
        stdout=b"dispositivo para G250: usb://GERTEC/G250\n",
        stderr=b"",
    )

    with (
        patch(
            "adapters.linux._run_cups_command",
            side_effect=[
                default_probe,
                live_devices_probe,
                devices_probe,
            ],
        ),
        patch("adapters.linux.glob.glob", return_value=[]),
    ):
        diagnostics = linux_adapter.get_diagnostics()

    assert diagnostics["printers"] == [
        {
            "name": "G250",
            "connection": "usb",
            "uri": "usb://GERTEC/G250",
            "detected_paper_width_mm": 80,
            "paper_detection_source": "model_hint",
            "is_default": True,
            "available": False,
            "present": False,
            "configured": True,
        }
    ]


def test_linux_adapter_does_not_match_an_unrelated_usb_printer(
    temp_dir,
):
    linux_adapter = get_adapter("linux", output_dir=temp_dir)
    default_probe = MagicMock(
        returncode=0,
        stdout=b"destino padrao do sistema: G250\n",
        stderr=b"",
    )
    live_devices_probe = MagicMock(
        returncode=0,
        stdout=b"network socket\n",
        stderr=b"",
    )
    devices_probe = MagicMock(
        returncode=0,
        stdout=b"dispositivo para G250: usb://GERTEC/G250\n",
        stderr=b"",
    )
    unrelated_usb = {
        "name": "EPSON TM-T20",
        "connection": "usb",
        "uri": "sysfs://usb/1-2",
        "is_default": False,
        "available": False,
        "present": True,
        "configured": False,
        "hardware_id": "1:2",
        "serial": "EPSON-123",
    }

    with (
        patch(
            "adapters.linux._run_cups_command",
            side_effect=[
                default_probe,
                live_devices_probe,
                devices_probe,
            ],
        ),
        patch(
            "adapters.linux._discover_sysfs_usb_printers",
            return_value=[unrelated_usb],
        ),
        patch("adapters.linux.glob.glob", return_value=[]),
    ):
        diagnostics = linux_adapter.get_diagnostics()

    assert diagnostics["printers"] == [
        {
            "name": "G250",
            "connection": "usb",
            "uri": "usb://GERTEC/G250",
            "detected_paper_width_mm": 80,
            "paper_detection_source": "model_hint",
            "is_default": True,
            "available": False,
            "present": False,
            "configured": True,
        },
        {
            "name": "EPSON TM-T20",
            "connection": "usb",
            "uri": "sysfs://usb/1-2",
            "detected_paper_width_mm": None,
            "paper_detection_source": "unknown",
            "is_default": False,
            "available": False,
            "present": True,
            "configured": False,
        },
    ]


def test_linux_adapter_deduplicates_sysfs_and_direct_usb_port(temp_dir):
    linux_adapter = get_adapter("linux", output_dir=temp_dir)
    unavailable = MagicMock(returncode=1, stdout=b"", stderr=b"")
    physical_device = {
        "name": "EPSON TM-T20",
        "connection": "usb",
        "uri": "sysfs://usb/1-2",
        "is_default": False,
        "available": False,
        "present": True,
        "configured": False,
        "hardware_id": "1:2",
        "serial": "EPSON-123",
    }

    with (
        patch(
            "adapters.linux._run_cups_command",
            side_effect=[unavailable, unavailable, unavailable],
        ),
        patch(
            "adapters.linux._discover_sysfs_usb_printers",
            return_value=[physical_device],
        ),
        patch(
            "adapters.linux.glob.glob",
            return_value=["/dev/usb/lp0"],
        ),
        patch("adapters.linux.os.access", return_value=True),
    ):
        diagnostics = linux_adapter.get_diagnostics()

    assert diagnostics["printers"] == [
        {
            "name": "EPSON TM-T20",
            "connection": "usb",
            "uri": "/dev/usb/lp0",
            "detected_paper_width_mm": None,
            "paper_detection_source": "unknown",
            "is_default": False,
            "available": True,
            "present": True,
            "configured": True,
        }
    ]


def test_windows_usb_queue_does_not_match_unrelated_single_device():
    devices = [
        {
            "name": "EPSON TM-T20",
            "instance_id": r"USBPRINT\EPSON_TM-T20\123",
            "status": "OK",
        }
    ]

    assert _matches_present_usb_device("G250", devices) is False
    assert _matches_present_usb_device("EPSON TM-T20 Receipt", devices) is True


def test_windows_virtual_printers_are_filtered():
    assert _is_virtual_printer(
        "Microsoft Print to PDF",
        "PORTPROMPT:",
    ) is True
    assert _is_virtual_printer("OneNote", "nul:") is True
    assert _is_virtual_printer("G250", "USB001") is False


def test_config_remembers_printer_without_losing_other_settings(temp_dir):
    config_path = os.path.join(temp_dir, "config.json")
    with open(config_path, "w", encoding="utf-8") as config_file:
        config_file.write(
            '{"api_url":"https://api.test","printers":'
            '{"PADRAO":"Padrão","BAR":"Bar Thermal"}}'
        )

    config = AgentConfig.load(config_path)
    config.remember_printer("EPSON TM-T20")
    reloaded = AgentConfig.load(config_path)

    assert reloaded.api_url == "https://api.test"
    assert reloaded.printers == {
        "PADRAO": "EPSON TM-T20",
        "BAR": "Bar Thermal",
    }


def test_worker_auto_binds_single_ready_windows_usb(temp_dir):
    config = AgentConfig(config_path=os.path.join(temp_dir, "config.json"))
    diagnostics = {
        "platform": "windows",
        "printers": [
            {
                "name": "EPSON TM-T20",
                "connection": "usb",
                "available": True,
                "present": True,
                "configured": True,
            }
        ],
    }

    assert bind_single_ready_windows_usb(config, diagnostics) == (
        "EPSON TM-T20"
    )
    assert AgentConfig.load(config.config_path).printers["PADRAO"] == (
        "EPSON TM-T20"
    )


def test_windows_get71840_pos80_queue_is_detected_and_ready():
    adapter = WindowsPrinterAdapter()
    spooler = MagicMock()
    spooler.PRINTER_ENUM_LOCAL = 2
    spooler.PRINTER_ENUM_CONNECTIONS = 4
    spooler.PRINTER_STATUS_OFFLINE = 0x80
    spooler.PRINTER_STATUS_ERROR = 0x2
    spooler.GetDefaultPrinter.side_effect = Exception("sem impressora padrão")
    spooler.EnumPrinters.return_value = [
        (0, None, "POS80 Printer", None),
    ]
    spooler.OpenPrinter.return_value = "printer-handle"
    spooler.GetPrinter.return_value = {
        "pPortName": "USB001",
        "Status": 0,
    }
    adapter._win32print = spooler

    physical = [
        {
            "name": "GET 71840",
            "instance_id": r"USBPRINT\GET71840\7&278D47C8&0&USB001",
            "status": "OK",
        }
    ]
    with (
        patch("adapters.windows.sys.platform", "win32"),
        patch(
            "adapters.windows._present_windows_usb_printers",
            return_value=physical,
        ),
    ):
        diagnostics = adapter.get_diagnostics()

    assert diagnostics["printers"] == [
        {
            "name": "POS80 Printer",
            "connection": "usb",
            "uri": "USB001",
            "is_default": False,
            "available": True,
            "present": True,
            "configured": True,
        }
    ]


def test_windows_connect_does_not_change_system_default():
    adapter = WindowsPrinterAdapter()
    spooler = MagicMock()
    adapter._win32print = spooler
    diagnostics = {
        "adapter": "windows",
        "platform": "windows",
        "default_printer": "Anota AI",
        "error": None,
        "printers": [
            {
                "name": "EPSON TM-T20",
                "connection": "usb",
                "uri": "USB001",
                "is_default": False,
                "available": True,
                "present": True,
                "configured": True,
            }
        ],
    }
    adapter.get_diagnostics = MagicMock(return_value=diagnostics)

    with (
        patch("adapters.windows.sys.platform", "win32"),
        patch("adapters.windows._rescan_windows_usb_devices"),
    ):
        result = adapter.connect_usb(
            requested_name="EPSON TM-T20",
            requested_uri="USB001",
        )

    assert result["success"] is True
    spooler.SetDefaultPrinter.assert_not_called()
    spooler.OpenPrinter.assert_called_once_with("EPSON TM-T20")


def test_api_client_reuses_http_session():
    """Polling e heartbeat devem compartilhar a mesma conexão HTTP."""
    job = {"id": "job-session"}

    with patch("api_client.requests.Session") as SessionClass:
        session = SessionClass.return_value
        claim_response = MagicMock(status_code=200)
        claim_response.json.return_value = job
        heartbeat_response = MagicMock(status_code=200)
        heartbeat_response.json.return_value = {
            "status": "ok",
            "command": None,
        }
        session.post.side_effect = [
            claim_response,
            heartbeat_response,
        ]

        client = KomaApiClient("https://api.koma.test", "agent-token")

        assert client.claim_next_job() == job
        diagnostics = {
            "adapter": "linux",
            "platform": "linux",
            "printers": [],
        }
        assert client.heartbeat(diagnostics=diagnostics) == {
            "status": "ok",
            "command": None,
        }
        SessionClass.assert_called_once_with()
        assert session.post.call_count == 2
        assert session.post.call_args.kwargs["json"] == {
            "diagnostics": {
                **diagnostics,
                "capabilities": ["connect_usb", "test_bluetooth"],
                "agent_version": AGENT_VERSION,
            }
        }


def test_heartbeat_rejects_revoked_agent_token_without_retry_storm():
    with patch("api_client.requests.Session") as SessionClass:
        response = MagicMock(status_code=401)
        SessionClass.return_value.post.return_value = response
        client = KomaApiClient("https://api.koma.test", "revoked-token")

        with pytest.raises(AgentAuthenticationError):
            client.heartbeat()

        SessionClass.return_value.post.assert_called_once()


def test_worker_propagates_revoked_agent_token_for_repair(temp_dir):
    config = AgentConfig(
        api_url="http://localhost:8000",
        agent_token="revoked-token",
        adapter="file",
        output_dir=temp_dir,
    )
    with (
        patch("worker.KomaApiClient") as ClientClass,
        patch("worker.PrintJournal"),
        patch("worker.get_adapter") as get_adapter_mock,
    ):
        get_adapter_mock.return_value.get_diagnostics.return_value = {
            "adapter": "file",
            "platform": "test",
            "printers": [],
            "default_printer": None,
            "error": None,
        }
        ClientClass.return_value.heartbeat.side_effect = AgentAuthenticationError(
            "revoked"
        )

        with pytest.raises(AgentAuthenticationError):
            run_agent_loop(config, max_loops=1)


def test_agent_executes_connect_usb_command():
    adapter = MagicMock()
    adapter.connect_usb.return_value = {
        "success": True,
        "code": "usb_connected",
        "message": "Impressora USB conectada e pronta para uso.",
        "printer_name": "G250",
        "diagnostics": {
            "adapter": "linux",
            "platform": "linux",
            "printers": [],
        },
    }

    result = execute_agent_command(
        adapter,
        {
            "id": "usb-command-1",
            "action": "connect_usb",
            "printer_name": "G250",
            "printer_uri": "usb://GERTEC/G250",
        },
    )

    assert result["success"] is True
    adapter.connect_usb.assert_called_once_with(
        requested_name="G250",
        requested_uri="usb://GERTEC/G250",
    )


def test_agent_executes_bluetooth_test_command():
    adapter = MagicMock()
    adapter.test_bluetooth.return_value = {
        "success": True,
        "code": "bluetooth_test_sent",
        "message": "Teste enviado.",
        "printer_name": "KA-1445",
        "diagnostics": {
            "adapter": "linux",
            "platform": "linux",
            "printers": [],
        },
    }

    result = execute_agent_command(
        adapter,
        {
            "id": "bt-command-1",
            "action": "test_bluetooth",
            "printer_name": "KA-1445",
            "printer_uri": "bluetooth://86:67:7A:6B:30:C4",
        },
    )

    assert result["success"] is True
    adapter.test_bluetooth.assert_called_once_with(
        requested_name="KA-1445",
        requested_uri="bluetooth://86:67:7A:6B:30:C4",
    )
    adapter.connect_usb.assert_not_called()


def test_linux_adapter_sends_bluetooth_test_via_rfcomm(temp_dir):
    adapter = get_adapter("linux", output_dir=temp_dir)
    diagnostics = {
        "adapter": "linux",
        "platform": "linux",
        "default_printer": "KA-1445",
        "error": None,
        "printers": [
            {
                "name": "KA-1445",
                "connection": "bluetooth",
                "uri": "bluetooth://86:67:7A:6B:30:C4",
                "address": "86:67:7A:6B:30:C4",
                "cups_queue": "Kapbom",
                "is_default": True,
                "available": True,
                "present": True,
                "configured": True,
                "paired": True,
                "trusted": True,
                "connected": False,
                "spp": True,
            }
        ],
    }
    adapter.get_diagnostics = MagicMock(return_value=diagnostics)

    with patch("adapters.linux.BluetoothRfcommTransport.send", return_value=True) as mock_send:
        result = adapter.test_bluetooth(
            requested_name="KA-1445",
            requested_uri="bluetooth://86:67:7A:6B:30:C4",
        )

    assert result["success"] is True
    assert result["code"] == "bluetooth_test_sent"
    assert result["printer_name"] == "KA-1445"
    mock_send.assert_called_once()
    assert mock_send.call_args.args[0].startswith(b"\x1b@")


def test_linux_adapter_handles_bluetooth_transport_failure(temp_dir):
    adapter = get_adapter("linux", output_dir=temp_dir)
    diagnostics = {
        "adapter": "linux",
        "platform": "linux",
        "default_printer": None,
        "error": None,
        "printers": [
            {
                "name": "KA-1445",
                "connection": "bluetooth",
                "uri": "bluetooth://86:67:7A:6B:30:C4",
                "address": "86:67:7A:6B:30:C4",
                "is_default": False,
                "available": True,
                "present": True,
                "configured": True,
                "paired": True,
                "trusted": True,
                "connected": False,
                "spp": True,
            }
        ],
    }
    adapter.get_diagnostics = MagicMock(return_value=diagnostics)

    with patch("adapters.linux.BluetoothRfcommTransport.send", return_value=False) as mock_send:
        result = adapter.test_bluetooth(
            requested_name="KA-1445",
            requested_uri="bluetooth://86:67:7A:6B:30:C4",
        )

    assert result["success"] is False
    assert result["code"] == "bluetooth_test_failed"
    mock_send.assert_called_once()


def test_api_client_completes_usb_command():
    with patch("api_client.requests.Session") as SessionClass:
        session = SessionClass.return_value
        session.post.return_value.status_code = 200
        client = KomaApiClient("https://api.koma.test", "agent-token")
        result = {
            "success": True,
            "code": "usb_connected",
            "message": "Pronta.",
            "printer_name": "G250",
            "diagnostics": {
                "adapter": "linux",
                "platform": "linux",
                "printers": [],
            },
        }

        assert client.complete_command("usb-command-1", result) is True
        assert session.post.call_args.args[0].endswith(
            "/api/print-agents/actions/usb-command-1/complete"
        )
        assert session.post.call_args.kwargs["json"]["code"] == (
            "usb_connected"
        )
        assert session.post.call_args.kwargs["json"][
            "diagnostics"
        ]["capabilities"] == ["connect_usb", "test_bluetooth"]


def test_api_client_reads_shadow_feed_without_claiming():
    payload = {
        "cursor": {
            "created_at": "2026-09-20T20:00:00+00:00",
            "id": "job-shadow-1",
        },
        "items": [{"id": "job-shadow-1"}],
    }

    with patch("api_client.requests.Session") as SessionClass:
        session = SessionClass.return_value
        response = MagicMock(status_code=200)
        response.json.return_value = payload
        session.get.return_value = response

        client = KomaApiClient("https://api.koma.test", "agent-token")
        result = client.get_simulator_feed(
            {
                "created_at": "2026-09-20T19:59:59+00:00",
                "id": "job-shadow-0",
            },
            limit=10,
        )

        assert result == payload
        assert session.get.call_args.args[0].endswith(
            "/api/print-agents/simulator/agent-feed"
        )
        assert session.get.call_args.kwargs["params"] == {
            "limit": 10,
            "after_created_at": "2026-09-20T19:59:59+00:00",
            "after_id": "job-shadow-0",
        }
        session.post.assert_not_called()


def test_api_client_falls_back_during_backend_rollout():
    """Agente novo continua funcional enquanto o backend antigo é atualizado."""
    job = {"id": "job-legacy"}

    with patch("api_client.requests.Session") as SessionClass:
        session = SessionClass.return_value
        claim_next_response = MagicMock(status_code=404)
        claim_response = MagicMock(status_code=200)
        claim_response.json.return_value = job
        session.post.side_effect = [claim_next_response, claim_response]
        session.get.return_value.status_code = 200
        session.get.return_value.json.return_value = job

        client = KomaApiClient("https://api.koma.test", "agent-token")

        assert client.claim_next_job() == job
        session.get.assert_called_once()
        assert session.post.call_count == 2


def test_api_client_claims_and_completes_a_batch():
    jobs = [
        {"id": "job-batch-1"},
        {"id": "job-batch-2"},
    ]

    with patch("api_client.requests.Session") as SessionClass:
        session = SessionClass.return_value
        claim_response = MagicMock(status_code=200)
        claim_response.json.return_value = jobs
        complete_response = MagicMock(status_code=200)
        complete_response.json.return_value = {
            "confirmed_job_ids": ["job-batch-1", "job-batch-2"],
            "rejected_job_ids": [],
        }
        session.post.side_effect = [claim_response, complete_response]

        client = KomaApiClient("https://api.koma.test", "agent-token")

        assert client.claim_jobs(limit=10) == jobs
        assert client.complete_jobs(
            [
                {"job_id": "job-batch-1", "printer_name": "Cozinha"},
                {"job_id": "job-batch-2", "printer_name": "Cozinha"},
            ]
        ) == {"job-batch-1", "job-batch-2"}
        assert session.post.call_count == 2


def test_worker_end_to_end_flow(temp_dir):
    """Testa fluxo completo de execução do worker (heartbeat, claim, print, complete)."""
    db_path = os.path.join(temp_dir, "journal.db")
    
    config = AgentConfig(
        api_url="http://localhost:8000",
        agent_token="koma_ag_test_token",
        agent_id="test-agent-01",
        adapter="file",
        output_dir=temp_dir,
        poll_interval_seconds=0.01,
        heartbeat_interval_seconds=0.01
    )

    mock_job = {
        "id": "job-test-999",
        "document_type": "producao",
        "destination": "COZINHA",
        "source_type": "comanda",
        "source_id": "c-10",
        "payload_text": "MESA 10\n1x Cheese Burguer",
        "idempotency_key": "ikey-999"
    }

    with patch("worker.KomaApiClient") as MockClientClass, patch("worker.PrintJournal") as MockJournalClass:
        client_instance = MockClientClass.return_value
        journal_instance = PrintJournal(db_path=db_path)
        MockJournalClass.return_value = journal_instance

        client_instance.heartbeat.return_value = True
        client_instance.claim_jobs.side_effect = [[mock_job], []]
        client_instance.complete_jobs.return_value = {"job-test-999"}

        run_agent_loop(config, max_loops=2)

        client_instance.heartbeat.assert_called()
        client_instance.claim_jobs.assert_called_with(10)
        client_instance.complete_jobs.assert_called_once_with(
            [
                {
                    "job_id": "job-test-999",
                    "printer_name": "Padrão",
                }
            ]
        )

        # Verifica se o arquivo físico foi gravado no diretório
        files = os.listdir(temp_dir)
        printed_files = [f for f in files if f.startswith("ticket_")]
        assert len(printed_files) == 1


def test_worker_drains_backlog_without_polling_delay(temp_dir):
    """Dois jobs acumulados são processados em sequência, sem sleep entre eles."""
    config = AgentConfig(
        api_url="http://localhost:8000",
        agent_token="koma_ag_test_token",
        adapter="file",
        output_dir=temp_dir,
        poll_interval_seconds=0.5,
    )
    first_job = {
        "id": "job-backlog-1",
        "document_type": "producao",
        "destination": "COZINHA",
        "source_type": "comanda",
        "source_id": "c-1",
        "payload_text": "1x Pedido 1",
        "idempotency_key": "ikey-backlog-1",
    }
    second_job = {
        **first_job,
        "id": "job-backlog-2",
        "source_id": "c-2",
        "payload_text": "1x Pedido 2",
        "idempotency_key": "ikey-backlog-2",
    }

    with (
        patch("worker.KomaApiClient") as ClientClass,
        patch("worker.PrintJournal") as JournalClass,
        patch("worker.get_adapter") as get_adapter_mock,
        patch("worker.time.sleep") as sleep_mock,
    ):
        client = ClientClass.return_value
        journal = JournalClass.return_value
        adapter = get_adapter_mock.return_value
        adapter.requires_physical_printer = False

        client.heartbeat.return_value = True
        client.claim_jobs.return_value = [first_job, second_job]
        client.complete_jobs.return_value = {
            "job-backlog-1",
            "job-backlog-2",
        }
        journal.get_unconfirmed_printed_jobs.return_value = []
        journal.is_printed.return_value = False
        adapter.print_ticket.return_value = True

        run_agent_loop(config, max_loops=1)

        assert adapter.print_ticket.call_count == 2
        assert [
            call.args[0]
            for call in adapter.print_ticket.call_args_list
        ] == ["1x Pedido 1", "1x Pedido 2"]
        client.complete_jobs.assert_called_once_with(
            [
                {
                    "job_id": "job-backlog-1",
                    "printer_name": "Padrão",
                },
                {
                    "job_id": "job-backlog-2",
                    "printer_name": "Padrão",
                },
            ]
        )
        assert journal.record_print_success.call_count == 2
        assert journal.mark_backend_confirmed.call_count == 2
        sleep_mock.assert_not_called()


def test_worker_reclaims_locally_printed_job_without_reprinting(temp_dir):
    """Após recuperação do servidor, o journal impede uma segunda via física."""
    config = AgentConfig(
        api_url="http://localhost:8000",
        agent_token="koma_ag_test_token",
        adapter="file",
        output_dir=temp_dir,
    )
    job = {
        "id": "job-recovered",
        "document_type": "producao",
        "destination": "COZINHA",
        "source_type": "comanda",
        "source_id": "c-recovered",
        "payload_text": "1x Pedido já impresso",
        "idempotency_key": "ikey-recovered",
    }

    with (
        patch("worker.KomaApiClient") as ClientClass,
        patch("worker.PrintJournal") as JournalClass,
        patch("worker.get_adapter") as get_adapter_mock,
    ):
        client = ClientClass.return_value
        journal = JournalClass.return_value
        get_adapter_mock.return_value.requires_physical_printer = False

        client.heartbeat.return_value = True
        client.claim_jobs.return_value = [job]
        client.complete_jobs.return_value = {"job-recovered"}
        journal.get_unconfirmed_printed_jobs.return_value = []
        journal.is_printed.return_value = True

        run_agent_loop(config, max_loops=1)

        client.complete_jobs.assert_called_once_with(
            [
                {
                    "job_id": "job-recovered",
                    "printer_name": "Padrão",
                }
            ]
        )
        journal.mark_backend_confirmed.assert_called_once_with("job-recovered")
        get_adapter_mock.return_value.print_ticket.assert_not_called()


def test_worker_returns_unprinted_tail_when_printer_fails_mid_batch(
    temp_dir,
):
    """Falha física não perde nem confirma os trabalhos seguintes do lote."""
    config = AgentConfig(
        api_url="http://localhost:8000",
        agent_token="koma_ag_test_token",
        adapter="file",
        output_dir=temp_dir,
    )
    jobs = [
        {
            "id": f"job-failure-{index}",
            "document_type": "producao",
            "destination": "COZINHA",
            "source_type": "comanda",
            "source_id": f"c-{index}",
            "payload_text": f"Pedido {index}",
            "idempotency_key": f"ikey-failure-{index}",
        }
        for index in range(1, 4)
    ]

    with (
        patch("worker.KomaApiClient") as ClientClass,
        patch("worker.PrintJournal") as JournalClass,
        patch("worker.get_adapter") as get_adapter_mock,
    ):
        client = ClientClass.return_value
        journal = JournalClass.return_value
        adapter = get_adapter_mock.return_value
        adapter.requires_physical_printer = False

        client.heartbeat.return_value = True
        client.claim_jobs.return_value = jobs
        client.complete_jobs.return_value = {"job-failure-1"}
        client.release_jobs.return_value = {"job-failure-3"}
        journal.get_unconfirmed_printed_jobs.return_value = []
        journal.is_printed.return_value = False
        adapter.print_ticket.side_effect = [True, False]

        run_agent_loop(config, max_loops=1)

        assert adapter.print_ticket.call_count == 2
        client.fail_job.assert_called_once()
        client.release_jobs.assert_called_once_with(["job-failure-3"])
        client.complete_jobs.assert_called_once_with(
            [
                {
                    "job_id": "job-failure-1",
                    "printer_name": "Padrão",
                }
            ]
        )
        journal.mark_backend_confirmed.assert_called_once_with(
            "job-failure-1"
        )


def test_worker_does_not_claim_jobs_without_physical_printer(temp_dir):
    config = AgentConfig(
        api_url="http://localhost:8000",
        agent_token="koma_ag_test_token",
        adapter="linux",
        output_dir=temp_dir,
        poll_interval_seconds=0.01,
        heartbeat_interval_seconds=0.01,
    )
    diagnostics = {
        "adapter": "linux",
        "platform": "linux",
        "printers": [
            {
                "name": "G250",
                "connection": "usb",
                "uri": "usb://GERTEC/G250",
                "is_default": True,
                "available": False,
                "present": False,
                "configured": True,
            }
        ],
        "default_printer": "G250",
        "error": None,
    }

    with (
        patch("worker.KomaApiClient") as ClientClass,
        patch("worker.PrintJournal") as JournalClass,
        patch("worker.get_adapter") as get_adapter_mock,
        patch("worker.time.sleep") as sleep_mock,
    ):
        client = ClientClass.return_value
        journal = JournalClass.return_value
        adapter = get_adapter_mock.return_value
        adapter.requires_physical_printer = True
        adapter.get_diagnostics.return_value = diagnostics
        journal.get_unconfirmed_printed_jobs.return_value = []

        run_agent_loop(config, max_loops=1)

        client.heartbeat.assert_called_once_with(
            diagnostics={
                **diagnostics,
                "capabilities": ["explicit_print_endpoint"],
                "endpoints": [],
                "destinations": {},
            }
        )
        client.claim_jobs.assert_not_called()
        adapter.print_ticket.assert_not_called()
        sleep_mock.assert_not_called()


def test_base_adapter_is_printer_ready_with_bluetooth_spp_on_demand(temp_dir):
    adapter = get_adapter("linux", output_dir=temp_dir)
    adapter.get_diagnostics = MagicMock(return_value={
        "adapter": "linux",
        "platform": "linux",
        "default_printer": "KA-1445",
        "error": None,
        "printers": [
            {
                "name": "KA-1445",
                "connection": "bluetooth",
                "uri": "bluetooth://86:67:7A:6B:30:C4",
                "address": "86:67:7A:6B:30:C4",
                "cups_queue": "Kapbom",
                "is_default": True,
                "available": True,
                "present": True,
                "configured": True,
                "paired": True,
                "trusted": True,
                "connected": False,
                "spp": True,
            }
        ],
    })

    assert adapter.is_printer_ready("KA-1445") is True
    assert adapter.is_printer_ready("Kapbom") is True
    assert adapter.is_printer_ready("86:67:7A:6B:30:C4") is True
    assert adapter.is_printer_ready("Padrão") is True
    assert adapter.is_printer_ready("Outra") is False


def test_base_adapter_is_printer_ready_preserves_usb_offline(temp_dir):
    adapter = get_adapter("linux", output_dir=temp_dir)
    adapter.get_diagnostics = MagicMock(return_value={
        "adapter": "linux",
        "platform": "linux",
        "default_printer": "G250",
        "error": None,
        "printers": [
            {
                "name": "G250",
                "connection": "usb",
                "uri": "usb://Gertec/G250",
                "is_default": True,
                "available": False,
                "present": False,
                "configured": True,
            }
        ],
    })

    assert adapter.is_printer_ready("G250") is False
    assert adapter.is_printer_ready("Padrão") is False


def test_linux_adapter_print_ticket_dispatches_bluetooth_rfcomm(temp_dir):
    adapter = get_adapter("linux", output_dir=temp_dir)
    adapter.get_diagnostics = MagicMock(return_value={
        "adapter": "linux",
        "platform": "linux",
        "default_printer": "KA-1445",
        "error": None,
        "printers": [
            {
                "name": "KA-1445",
                "connection": "bluetooth",
                "uri": "bluetooth://86:67:7A:6B:30:C4",
                "address": "86:67:7A:6B:30:C4",
                "is_default": True,
                "available": True,
                "present": True,
                "configured": True,
                "paired": True,
                "trusted": True,
                "connected": False,
                "spp": True,
            }
        ],
    })

    with patch("adapters.linux.BluetoothRfcommTransport.send", return_value=True) as mock_send:
        success = adapter.print_ticket("Ticket Content", "KA-1445", "PRODUCAO")

    assert success is True
    mock_send.assert_called_once()
    assert mock_send.call_args.args[0].startswith(b"\x1b@")


def test_windows_adapter_print_ticket_dispatches_bluetooth_rfcomm(temp_dir):
    adapter = get_adapter("windows", output_dir=temp_dir)
    adapter.get_diagnostics = MagicMock(return_value={
        "adapter": "windows",
        "platform": "windows",
        "default_printer": "KA-1445",
        "error": None,
        "printers": [
            {
                "name": "KA-1445",
                "connection": "bluetooth",
                "uri": "bluetooth://86:67:7A:6B:30:C4",
                "address": "86:67:7A:6B:30:C4",
                "is_default": True,
                "available": True,
                "present": True,
                "configured": True,
                "paired": True,
                "trusted": True,
                "connected": False,
                "spp": True,
            }
        ],
    })

    with patch("adapters.windows.BluetoothRfcommTransport.send", return_value=True) as mock_send:
        success = adapter.print_ticket("Ticket Content", "KA-1445", "PRODUCAO")

    assert success is True
    mock_send.assert_called_once()
    assert mock_send.call_args.args[0].startswith(b"\x1b@")


def test_windows_adapter_test_bluetooth(temp_dir):
    adapter = get_adapter("windows", output_dir=temp_dir)
    adapter.get_diagnostics = MagicMock(return_value={
        "adapter": "windows",
        "platform": "windows",
        "default_printer": "KA-1445",
        "error": None,
        "printers": [
            {
                "name": "KA-1445",
                "connection": "bluetooth",
                "uri": "bluetooth://86:67:7A:6B:30:C4",
                "address": "86:67:7A:6B:30:C4",
                "is_default": True,
                "available": True,
                "present": True,
                "configured": True,
                "paired": True,
                "trusted": True,
                "connected": False,
                "spp": True,
            }
        ],
    })

    with patch("adapters.windows.BluetoothRfcommTransport.send", return_value=True) as mock_send:
        result = adapter.test_bluetooth(requested_name="KA-1445")

    assert result["success"] is True
    assert result["code"] == "bluetooth_test_sent"
    mock_send.assert_called_once()





def test_single_ready_bluetooth_replaces_offline_default_routes(tmp_path):
    config_path = tmp_path / "config.json"
    config_path.write_text(
        """{
  "printers": {
    "PADRAO": "G250",
    "COZINHA": "G250",
    "BAR": "Bar dedicada"
  }
}""",
        encoding="utf-8",
    )
    config = AgentConfig.load(str(config_path))
    diagnostics = {
        "platform": "linux",
        "printers": [
            {
                "name": "G250",
                "connection": "usb",
                "uri": "usb://Gertec/G250",
                "available": False,
                "present": False,
                "configured": True,
            },
            {
                "name": "KA-1445",
                "connection": "bluetooth",
                "uri": "bluetooth://86:67:7A:6B:30:C4",
                "address": "86:67:7A:6B:30:C4",
                "available": True,
                "present": True,
                "configured": True,
                "paired": True,
                "spp": True,
            },
        ],
    }

    assert bind_single_ready_printer(config, diagnostics) == "KA-1445"

    reloaded = AgentConfig.load(str(config_path))
    assert reloaded.printers["PADRAO"] == "KA-1445"
    assert reloaded.printers["COZINHA"] == "KA-1445"
    assert reloaded.printers["BAR"] == "Bar dedicada"
    cozinha = reloaded.resolve_destination("COZINHA")
    assert cozinha is not None
    assert cozinha.transport == "bluetooth_rfcomm"
    assert cozinha.address == "86:67:7A:6B:30:C4"


def test_single_ready_printer_does_not_override_current_ready_endpoint(tmp_path):
    config_path = tmp_path / "config.json"
    config_path.write_text(
        """{
  "printers": {"PADRAO": "KA-1445"},
  "endpoints": [{
    "id": "ep-ka",
    "name": "KA-1445",
    "display_name": "KA-1445",
    "transport": "bluetooth_rfcomm",
    "address": "86:67:7A:6B:30:C4",
    "protocol": "escpos",
    "options": {"channel": 1}
  }],
  "destinations": {"PADRAO": "ep-ka"}
}""",
        encoding="utf-8",
    )
    config = AgentConfig.load(str(config_path))
    diagnostics = {
        "platform": "linux",
        "printers": [{
            "name": "KA-1445",
            "connection": "bluetooth",
            "address": "86:67:7A:6B:30:C4",
            "paired": True,
            "spp": True,
            "available": True,
            "present": True,
            "configured": True,
        }],
    }

    assert bind_single_ready_printer(config, diagnostics) == ""
    assert config.resolve_destination("PADRAO").id == "ep-ka"


def test_maintenance_reports_endpoints_and_destinations_after_reconciliation(tmp_path):
    config_path = tmp_path / "config.json"
    config_path.write_text(
        '{"printers": {"PADRAO": "G250", "COZINHA": "G250"}}',
        encoding="utf-8",
    )
    config = AgentConfig.load(str(config_path))
    adapter = MagicMock()
    adapter.get_diagnostics.return_value = {
        "adapter": "linux",
        "platform": "linux",
        "printers": [{
            "name": "KA-1445",
            "connection": "bluetooth",
            "uri": "bluetooth://86:67:7A:6B:30:C4",
            "address": "86:67:7A:6B:30:C4",
            "paired": True,
            "spp": True,
            "available": True,
            "present": True,
            "configured": True,
        }],
        "default_printer": "KA-1445",
        "error": None,
    }

    maintenance = AgentMaintenance(config, adapter, MagicMock())
    diagnostics, _checked_at = maintenance.snapshot

    assert diagnostics["destinations"]["PADRAO"] == config.destinations["PADRAO"]
    assert diagnostics["destinations"]["COZINHA"] == config.destinations["COZINHA"]
    assert any(
        endpoint["transport"] == "bluetooth_rfcomm"
        and endpoint["name"] == "KA-1445"
        for endpoint in diagnostics["endpoints"]
    )


def test_linux_cups_does_not_bind_disconnected_same_model_and_separates_paper_hint(temp_dir):
    linux_adapter = get_adapter("linux", output_dir=temp_dir)
    device = {
        "name": "Fabricante POS-58",
        "serial": "fixture-a",
        "uri": "sysfs://usb/001",
    }
    commands = [
        MagicMock(returncode=0, stdout=b"system default destination: Desligada\n", stderr=b""),
        MagicMock(returncode=0, stdout=b"direct usb://Fabricante/POS-58?serial=fixture-a\n", stderr=b""),
        MagicMock(returncode=0, stdout=(
            b"device for Cozinha: usb://Fabricante/POS-58?serial=fixture-a\n"
            b"device for Desligada: usb://Fabricante/POS-58?serial=fixture-b\n"
            b"device for Expedicao: usb://Outro/Termica?serial=POS-80\n"
            b"device for Bar_G250: usb://Fabricante/POS-58?serial=fixture-a\n"
            b"device for Desconhecida: dnssd://Termica._ipp._tcp.local/\n"
        ), stderr=b""),
    ]
    with (
        patch("adapters.linux._run_cups_command", side_effect=commands),
        patch("adapters.linux._discover_sysfs_usb_printers", return_value=[device]),
        patch("adapters.linux._discover_bluetooth_spp_printers", return_value=[]),
        patch("adapters.linux.glob.glob", return_value=[]),
    ):
        results = {entry["name"]: entry for entry in linux_adapter.get_diagnostics()["printers"]}

    assert results["Cozinha"]["connection"] == "usb"
    assert results["Cozinha"]["present"] is True
    assert results["Desligada"]["present"] is False
    assert results["Desligada"]["available"] is False
    assert results["Cozinha"]["detected_paper_width_mm"] == 58
    assert results["Cozinha"]["paper_detection_source"] == "model_hint"
    for name in ("Expedicao", "Bar_G250", "Desconhecida"):
        assert results[name]["detected_paper_width_mm"] is None
        assert results[name]["paper_detection_source"] == "unknown"
    assert results["Desconhecida"]["connection"] == "unknown"


def test_explicit_linux_usb_target_cannot_fall_back_to_another_sole_printer(temp_dir):
    adapter = get_adapter("linux", output_dir=temp_dir)
    selected = {
        "name": "Cozinha", "connection": "usb", "uri": "usb://Maker/POS-58?serial=gone",
        "present": False, "available": False, "configured": True,
    }
    with (
        patch.object(adapter, "get_diagnostics", return_value={"printers": [selected]}),
        patch("adapters.linux._discover_live_cups_usb_uris",
              return_value=["usb://Maker/POS-58?serial=wrong"]),
        patch("adapters.linux._run_cups_command") as command,
    ):
        result = adapter.connect_usb(requested_name=selected["name"], requested_uri=selected["uri"])

    assert result["success"] is False
    assert result["code"] == "usb_not_found"
    command.assert_not_called()
