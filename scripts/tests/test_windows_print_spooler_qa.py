"""Portable tests of the capture and oracle, not a Windows Spooler substitute."""
import socket

import pytest

from windows_print_spooler_qa import (
    FIXTURE_ENV,
    LOOPBACK,
    ROOT,
    assert_runner,
    capture_loopback_raw,
    expected_escpos,
    wait_for,
)


def test_capture_ignores_empty_probes_and_reassembles_raw_tcp():
    payload = expected_escpos("Comanda QA - açaí")
    with capture_loopback_raw() as (capture, port):
        with socket.create_connection((LOOPBACK, port), 3):
            pass
        with socket.create_connection((LOOPBACK, port), 3) as client:
            client.sendall(payload[:7])
            client.sendall(payload[7:])
        wait_for("full fixture TCP stream", lambda: capture.snapshot() == (payload,), seconds=4)


def test_expected_escpos_contract_matches_the_current_renderer(monkeypatch):
    monkeypatch.syspath_prepend(str(ROOT / "print-agent"))
    from adapters.escpos import build_escpos_payload

    actual = build_escpos_payload("\x1bE\x01Comanda QA - açaí\x1bE\\x00[CUT]", columns=48)
    assert actual == expected_escpos("Comanda QA - açaí")


def test_windows_spooler_lab_refuses_non_optin_runner(monkeypatch):
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    monkeypatch.setenv("RUNNER_ENVIRONMENT", "github-hosted")
    monkeypatch.setenv("RUNNER_OS", "Windows")
    monkeypatch.setenv("GITHUB_WORKFLOW", "Windows Print Spooler QA")
    monkeypatch.setenv("PIP_NO_INDEX", "1")
    monkeypatch.delenv(FIXTURE_ENV, raising=False)
    with pytest.raises(RuntimeError, match=FIXTURE_ENV):
        assert_runner()


def test_unavailable_spooler_never_enters_mutation_or_cleanup(monkeypatch):
    from windows_print_spooler_qa import synthetic_spooler_queue

    called = []

    def stopped(script, **kwargs):
        called.append(script)
        raise RuntimeError("LAB_UNAVAILABLE: spooler unavailable")

    monkeypatch.setattr("windows_print_spooler_qa.run_ps", stopped)
    with pytest.raises(RuntimeError, match="LAB_UNAVAILABLE"):
        with synthetic_spooler_queue(12345):
            pytest.fail("spooler probe failed before setup")
    assert len(called) == 1
    assert "Get-Service" in called[0]
    assert not any(command in called[0] for command in ("Add-Printer", "Remove-Printer"))
