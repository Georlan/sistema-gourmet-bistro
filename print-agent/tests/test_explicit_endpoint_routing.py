from collections import defaultdict
import sys
from threading import Lock
from types import SimpleNamespace
from unittest.mock import Mock
from urllib.parse import parse_qs, urlsplit

from adapters.windows import WindowsPrinterAdapter, _has_unique_named_usb_device, _has_unique_usb_route
from api_client import KomaApiClient
from config import AgentConfig
from dispatcher import dispatch_claimed_jobs
from endpoints import PrinterEndpoint
from journal import PrintJournal
from worker import AgentMaintenance, EXPLICIT_ENDPOINT_CAPABILITY, _endpoint_routing_registry


def endpoint(identifier, address, transport="windows_spooler"):
    return PrinterEndpoint(id=identifier, name=address, address=address, transport=transport)


def job(identifier, endpoint_id, *, key=None):
    return {"id": identifier, "idempotency_key": key or identifier, "printer_endpoint_id": endpoint_id,
            "destination": "COZINHA", "payload_text": identifier}


def windows_usb(name, port, **details):
    return {"name": name, "uri": port, "connection": "usb",
            "available": True, "present": True, "configured": True, **details}


def spooler_fixture(monkeypatch, unavailable=()):
    opened, payloads = [], defaultdict(list)

    def open_queue(queue):
        opened.append(queue)
        if queue in unavailable:
            raise OSError("queue missing")
        return queue

    def write(queue, data):
        payloads[queue].append(data)

    spooler = SimpleNamespace(
        OpenPrinter=open_queue, StartDocPrinter=lambda *_: None, StartPagePrinter=lambda *_: None,
        WritePrinter=write, EndPagePrinter=lambda *_: None, EndDocPrinter=lambda *_: None, ClosePrinter=lambda *_: None,
    )
    monkeypatch.setitem(sys.modules, "win32print", spooler)
    return opened, payloads


def test_two_explicit_windows_usb_queues_keep_fifo_and_same_queue_alias_serial(tmp_path, monkeypatch):
    _, payloads = spooler_fixture(monkeypatch)
    first = endpoint("cook", "Cozinha USB")
    same = endpoint("cook-alias", "COZINHA USB")
    second = endpoint("bar", "Bar USB")
    # A case-insensitive Windows queue name may have two explicitly defined IDs.
    config = AgentConfig(endpoints=[first, same, second], destinations={"PADRAO": "cook"})
    from dispatcher import _printer_lane_key
    assert _printer_lane_key(first) == _printer_lane_key(same) != _printer_lane_key(second)

    items = [job("cook-1", "cook"), job("bar-1", "bar"), job("cook-2", "cook"),
             job("bar-2", "bar"), job("cook-3", "cook")]
    outcomes = dispatch_claimed_jobs(WindowsPrinterAdapter(), PrintJournal(str(tmp_path / "db")), items, config)
    assert [x["state"] for x in outcomes] == ["accepted"] * len(items)
    assert [next(k for k in ("cook-1", "cook-2", "cook-3") if k.encode() in raw)
            for raw in payloads[first.address]] == ["cook-1", "cook-2", "cook-3"]
    assert [next(k for k in ("bar-1", "bar-2") if k.encode() in raw)
            for raw in payloads[second.address]] == ["bar-1", "bar-2"]


def test_explicit_windows_spooler_and_rfcomm_send_to_only_resolved_targets(tmp_path, monkeypatch):
    opened, payloads = spooler_fixture(monkeypatch, unavailable={"Failed Queue"})
    first = endpoint("usb", "Cozinha USB")
    blue = endpoint("bt", "12:34:56:78:9A:BC", "bluetooth_rfcomm")
    offline = endpoint("missing-windows-queue", "Failed Queue")
    config = AgentConfig(endpoints=[first, blue, offline], destinations={"PADRAO": first.id})
    adapter = WindowsPrinterAdapter()
    bt = []
    with monkeypatch.context() as m:
        m.setattr("adapters.transports.sys.platform", "win32")

        def accept(self, raw):
            bt.append((self.address, self.channel, raw))
            return True

        m.setattr("adapters.transports.BluetoothRfcommTransport._send_windows_rfcomm", accept)
        jobs = [job("spool-ticket", first.id), job("bt-ticket", blue.id),
                job("offline-ticket", offline.id), job("invalid-route", "unconfigured")]
        results = dispatch_claimed_jobs(adapter, PrintJournal(str(tmp_path / "db")), jobs, config)
    assert [row["state"] for row in results] == ["accepted", "accepted", "failed", "release"]
    assert len(payloads[first.address]) == 1 and b"spool-ticket" in payloads[first.address][0]
    assert [q for q in opened if q != first.address] == ["Failed Queue"]
    assert len(bt) == 1 and bt[0][:2] == (blue.address, 1) and b"bt-ticket" in bt[0][2]


def test_unknown_invalid_duplicate_or_no_longer_ready_id_never_touches_default(tmp_path, monkeypatch):
    opened, _ = spooler_fixture(monkeypatch)
    default = endpoint("default", "Padrão USB")
    duplicate = [endpoint("same-id", "Queue A"), endpoint("same-id", "Queue B")]
    cfg = AgentConfig(endpoints=[default, *duplicate], destinations={"PADRAO": default.id})
    journal = PrintJournal(str(tmp_path / "db"))
    journal.record_print_success("old-receipt", "replay-key", "Impressora histórica")
    jobs = [job("one", ""), job("two", None), job("three", 2), job("four", "UNKNOWN"),
            job("five", "same-id"), job("six", "Default"), job("reissued", "UNKNOWN", key="replay-key")]
    out = dispatch_claimed_jobs(WindowsPrinterAdapter(), journal, jobs, cfg)
    assert [x["state"] for x in out] == ["release"] * 6 + ["accepted"]
    assert out[-1]["printer_name"] == "Impressora histórica"
    out = dispatch_claimed_jobs(WindowsPrinterAdapter(), journal, [job("stale", "default")], cfg,
                                explicit_targets=[])
    assert out[0]["state"] == "release" and opened == []
    out = dispatch_claimed_jobs(WindowsPrinterAdapter(), journal, [{"id": "legacy", "payload_text": "old"}], cfg,
                                explicit_targets=[])
    assert out[0]["state"] == "accepted" and opened == [default.address]


def test_heartbeat_discovers_two_distinct_windows_queues_without_changing_legacy_default(monkeypatch):
    default = endpoint("curated-1", "G250 cozinha")
    cfg = AgentConfig(endpoints=[default], destinations={"PADRAO": default.id})
    diag = {
        "platform": "Windows", "adapter": "windows", "printers": [
            windows_usb(default.name, "USB001"),
            windows_usb("G250 bar", "USB002"),
            {**windows_usb("Termica Bluetooth Windows", "BTH001"), "connection": "unknown"},
        ],
    }
    monkeypatch.setattr("worker.bind_single_ready_printer", lambda *_: None)
    adapter = SimpleNamespace(get_diagnostics=lambda: diag, requires_physical_printer=True)
    maint = AgentMaintenance(cfg, adapter, Lock())
    captured = {}
    monkeypatch.setattr(maint.client, "heartbeat", lambda *, diagnostics: captured.update(diagnostics) or {})
    maint.tick()
    endpoints = {p["name"]: p for p in captured["endpoints"]}
    assert captured["capabilities"] == [EXPLICIT_ENDPOINT_CAPABILITY]
    assert endpoints[default.name]["id"] == default.id
    assert endpoints["G250 bar"]["id"].startswith("win-queue-")
    assert all(p["dispatchable"] for p in endpoints.values()) and len(endpoints) == 3
    assert {p["id"] for p in endpoints.values()} == {
        ep.id for ep, available in _endpoint_routing_registry(cfg, {**diag, "printers": list(reversed(diag["printers"]))})
        if available
    }
    assert cfg.endpoints == [default] and cfg.destinations == {"PADRAO": default.id}


def test_ambiguous_same_port_generic_or_offline_windows_queue_is_not_dispatchable():
    queued = endpoint("existing", "G250 cozinha")
    cfg = AgentConfig(endpoints=[queued], destinations={"PADRAO": queued.id})
    diag = {"platform": "windows", "printers": [
        windows_usb(queued.name, "USB001"),
        windows_usb("Alias on same port", "USB001"),
        windows_usb("Generic", "USB002", routing_ambiguous=True),
        {**windows_usb("Offline", "USB003"), "available": False},
        windows_usb("No safe port", "FILE:"),
    ]}
    assert [(ep.id, ready) for ep, ready in _endpoint_routing_registry(cfg, diag)] == [(queued.id, False)]
    devices = [{"name": "G250 cozinha", "instance_id": "USBPRINT:known"}]
    assert _has_unique_named_usb_device("Koma G250 cozinha", devices)
    assert not _has_unique_named_usb_device("USB Printer", devices)
    assert not _has_unique_named_usb_device("G250 cozinha", devices * 2)


def test_generic_windows_queue_is_only_routeable_with_exact_unique_usb_port_evidence():
    devices = [{"name": "Generic USB", "instance_id": r"USBPRINT\GENERIC\5&1234&0&USB004"}]
    assert _has_unique_usb_route("USB Printer", "USB004", devices)
    assert not _has_unique_usb_route("USB Printer", "USB005", devices)
    named = [{**devices[0], "name": "G250"}]
    assert not _has_unique_usb_route("G250", "USB005", named)
    assert not _has_unique_usb_route("USB Printer", "USB004", devices * 2)


def test_windows_real_discovery_uses_two_distinct_pnp_ports_despite_generic_queue_names(monkeypatch):
    first, second = "POS80 Queue A", "POS80 Queue B"
    devices = [
        {"name": "Generic Printer", "instance_id": r"USBPRINT\GENERIC\5&1234&0&USB001", "status": "OK"},
        {"name": "Generic Printer", "instance_id": r"USBPRINT\GENERIC\5&5678&0&USB002", "status": "OK"},
    ]
    spool = Mock(
        PRINTER_ENUM_LOCAL=2, PRINTER_ENUM_CONNECTIONS=4, PRINTER_STATUS_OFFLINE=0x80,
        PRINTER_STATUS_ERROR=0x2,
    )
    spool.EnumPrinters.return_value = [(0, None, first, None), (0, None, second, None)]
    spool.OpenPrinter.side_effect = lambda name: name
    spool.GetPrinter.side_effect = lambda name, _: {"Status": 0, "pPortName": "USB001" if name == first else "USB002"}
    adapter = WindowsPrinterAdapter()
    adapter._win32print = spool
    with monkeypatch.context() as m:
        m.setattr("adapters.windows.sys.platform", "win32")
        m.setattr("adapters.windows._present_windows_usb_printers", lambda: devices)
        diag = adapter.get_diagnostics()
    assert {p["name"] for p in diag["printers"]} == {first, second}
    cfg = AgentConfig(endpoints=[endpoint("already-configured", first)])
    entries = {ep.name: (ep.id, ready) for ep, ready in _endpoint_routing_registry(cfg, diag)}
    assert entries[first] == ("already-configured", True)
    assert entries[second][1] is True and entries[second][0].startswith("win-queue-")


def test_capable_binary_opts_in_on_atomic_claims_but_not_legacy_fallback():
    api = KomaApiClient("http://localhost:1234", "koma_ag_synthetic")
    api.session.post = Mock(side_effect=[
        SimpleNamespace(status_code=404),
        SimpleNamespace(status_code=405),
        SimpleNamespace(status_code=200, json=lambda: {"id": "legacy"}),
    ])
    api.session.get = Mock(return_value=SimpleNamespace(status_code=200, json=lambda: {"id": "legacy"}))
    assert api.claim_jobs() == [{"id": "legacy"}]
    first, second, third = [urlsplit(c.args[0]) for c in api.session.post.call_args_list]
    assert first.path.endswith("/claim-batch") and parse_qs(first.query)["explicit_endpoint"] == ["true"]
    assert second.path.endswith("/claim-next") and parse_qs(second.query) == {"explicit_endpoint": ["true"]}
    assert third.path.endswith("/legacy/claim") and not third.query
    assert not urlsplit(api.session.get.call_args.args[0]).query


def test_rfcomm_capability_needs_exact_mac_and_dispatchable_paired_spp_evidence():
    blue = endpoint("door", "12:34:56:78:9A:BC", "bluetooth_rfcomm")
    cfg = AgentConfig(endpoints=[blue])
    paired = {"connection": "bluetooth", "configured": True, "paired": True, "spp": True,
              "address": "12:34:56:78:9a:bc", "dispatchable": True}
    assert _endpoint_routing_registry(cfg, {"platform": "windows", "printers": []}) == [(blue, False)]
    assert _endpoint_routing_registry(cfg, {"platform": "linux", "printers": [paired]}) == [(blue, True)]
    other = {**paired, "address": "12:34:56:78:9a:bd"}
    assert _endpoint_routing_registry(cfg, {"platform": "linux", "printers": [other]}) == [(blue, False)]
