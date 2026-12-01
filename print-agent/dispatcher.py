"""Despacho rápido de lotes preservando a ordem de cada impressora."""

from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor, as_completed
import time
from typing import Any, Dict, Iterable, List

from adapters.transports import BluetoothRfcommTransport


def _target_printer(job: Dict[str, Any], printers: Any, explicit_targets=None) -> Any:
    if "printer_endpoint_id" in job:
        endpoint_id = job["printer_endpoint_id"]
        if not isinstance(endpoint_id, str) or not endpoint_id.strip():
            return None
        candidates = explicit_targets if explicit_targets is not None else getattr(printers, "endpoints", ())
        matches = [endpoint for endpoint in candidates if endpoint.id == endpoint_id]
        return matches[0] if len(matches) == 1 else None

    destination = str(job.get("destination") or "COZINHA").upper()
    if hasattr(printers, "resolve_destination"):
        resolved = printers.resolve_destination(destination)
        if resolved is not None:
            return resolved
    if isinstance(printers, dict):
        return (
            printers.get(destination)
            or printers.get("PADRAO")
            or "Padrão"
        )
    return "Padrão"


def _printer_lane_key(target):
    # Two config IDs can point at the same queue. Keep FIFO for that queue
    # while still allowing distinct Spooler/USB and RFCOMM destinations.
    transport = getattr(target, "transport", None)
    address = getattr(target, "address", "")
    if transport and address:
        if transport == "windows_spooler":
            address = address.casefold()
        elif transport == "bluetooth_rfcomm":
            address = BluetoothRfcommTransport.normalize_address(address)
        return (transport, address)
    return ("legacy", str(getattr(target, "id", None) or getattr(target, "name", None) or target))


def _dispatch_lane(adapter, journal, lane: List[Dict[str, Any]]):
    """Submete uma fila física em FIFO e para somente aquela fila ao falhar."""
    outcomes = []
    for index, item in enumerate(lane):
        job = item["job"]
        job_id = str(job["id"])
        idempotency_key = str(job.get("idempotency_key") or job_id)
        printer_name = item["printer_name"]
        target = item.get("target") or printer_name

        if journal.is_printed(job_id, idempotency_key):
            outcomes.append({**item, "state": "accepted", "submit_ms": 0})
            continue

        started = time.perf_counter()
        success = adapter.print_ticket(
            str(job.get("payload_text") or ""),
            target,
            str(job.get("document_type") or "producao").upper(),
            skip_ready_check=True,
        )
        submit_ms = round((time.perf_counter() - started) * 1000)
        if success:
            # Gravar antes de qualquer confirmação HTTP impede segunda via se
            # a rede cair depois que CUPS/Spooler aceitou o trabalho.
            journal.record_print_success(
                job_id,
                idempotency_key,
                printer_name,
                confirmed=False,
            )
            outcomes.append(
                {**item, "state": "accepted", "submit_ms": submit_ms}
            )
            continue

        outcomes.append({**item, "state": "failed", "submit_ms": submit_ms})
        outcomes.extend(
            {**remaining, "state": "release", "submit_ms": 0}
            for remaining in lane[index + 1:]
        )
        break
    return outcomes


def dispatch_claimed_jobs(
    adapter,
    journal,
    claimed_jobs: Iterable[Dict[str, Any]],
    printers: Dict[str, str],
    max_parallel_printers: int = 2,
    *,
    explicit_targets=None,
) -> List[Dict[str, Any]]:
    """
    Envia destinos diferentes em paralelo, mantendo FIFO por impressora.

    A impressora física continua imprimindo em série, mas o agente não espera
    a cozinha para começar a submeter o bar. Em uma única térmica, todos os
    trabalhos permanecem na mesma lane e chegam rapidamente ao spooler.
    """
    lanes = OrderedDict()
    results = []
    for position, job in enumerate(claimed_jobs):
        target = _target_printer(job, printers, explicit_targets)
        if "printer_endpoint_id" in job and target is None:
            # A lost binding must not rewrite the history of a previously
            # submitted job or send a second copy to the default printer.
            job_id = str(job["id"])
            key = str(job.get("idempotency_key") or job_id)
            name = journal.get_printed_printer_name(job_id, key)
            results.append({
                "position": position, "job": job, "printer_name": name,
                "state": "accepted" if name is not None else "release", "submit_ms": 0,
                "routing_unavailable": name is None,
            })
            continue
        lane_key = _printer_lane_key(target)
        display_name = getattr(target, "name", None) or str(target)
        lanes.setdefault(lane_key, []).append(
            {
                "position": position,
                "job": job,
                "printer_name": display_name,
                "target": target,
            }
        )

    if len(lanes) <= 1 or max_parallel_printers <= 1:
        for lane in lanes.values():
            results.extend(_dispatch_lane(adapter, journal, lane))
        return sorted(results, key=lambda item: item["position"])

    workers = min(max(1, max_parallel_printers), len(lanes), 4)
    with ThreadPoolExecutor(
        max_workers=workers,
        thread_name_prefix="koma-printer",
    ) as executor:
        futures = [
            executor.submit(_dispatch_lane, adapter, journal, lane)
            for lane in lanes.values()
        ]
        for future in as_completed(futures):
            results.extend(future.result())
    return sorted(results, key=lambda item: item["position"])
