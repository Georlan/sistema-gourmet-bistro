"""HTTP checks for the short, device-specific thermal test (no hardware)."""

import datetime

import pytest
from fastapi.testclient import TestClient

from app.database import SessionLocal, current_restaurante_id
from app.main import app
from app.models import PrintAgentToken, PrintJob, Restaurante, Usuario
from app.routes.print_agents import hash_token
from app.security import create_access_token

TENANT = 2991
OUTSIDE_TENANT = 2992


@pytest.fixture
def test_client():
    for tenant, name in [(TENANT, "Compact"), (OUTSIDE_TENANT, "Outside")]:
        context = current_restaurante_id.set(tenant)
        try:
            with SessionLocal() as db:
                db.merge(Restaurante(id=tenant, nome=name, slug=f"compact-{tenant}", plano="pro"))
                db.merge(Usuario(
                    id=f"compact-user-{tenant}", nome=name, restaurante_id=tenant,
                    role="admin", cargo="admin", status="ativo",
                ))
                db.flush()
                now = datetime.datetime.now(datetime.timezone.utc)
                db.merge(PrintAgentToken(
                    id=f"compact-token-{tenant}",
                    restaurante_id=tenant,
                    agent_id=f"desktop-{tenant}",
                    token_hash=hash_token(f"local-bench-{tenant}"),
                    ativo=True,
                    last_seen_at=now,
                    diagnostics_updated_at=now,
                    printer_diagnostics={"printers": [{
                        "name": "Térmica", "connection": "usb", "available": True,
                        "present": True, "configured": True,
                    }]},
                ))
                if tenant == TENANT:
                    db.merge(PrintAgentToken(
                        id=f"compact-primary-token-{tenant}",
                        restaurante_id=tenant,
                        agent_id=f"primary-{tenant}",
                        token_hash=hash_token(f"primary-bench-{tenant}"),
                        ativo=True, is_primary=True,
                        last_seen_at=now, diagnostics_updated_at=now,
                        printer_diagnostics={"printers": [{
                            "name": "Térmica principal", "connection": "usb",
                            "available": True, "present": True, "configured": True,
                        }]},
                    ))
                db.commit()
        finally:
            current_restaurante_id.reset(context)
    token = create_access_token(
        subject=f"compact-user-{TENANT}", restaurante_id=TENANT, role="admin",
    )
    return TestClient(app, headers={"Authorization": f"Bearer {token}"})


@pytest.mark.parametrize("path", [
    "/impressao/teste",
    "/impressao/teste-extremo-garcom",
    "/impressao/teste-extremo-cardapio",
])
def test_current_and_cached_clients_only_enqueue_two_short_lines(test_client, path):
    result = test_client.post(path, params={"agent_id": f"desktop-{TENANT}"})
    assert result.status_code == 200, result.text
    assert result.json()["status"] == "enqueued"
    with SessionLocal() as db:
        job = db.get(PrintJob, result.json()["job_id"])
        assert job.agent_id == f"desktop-{TENANT}"
        assert job.restaurante_id == TENANT
        assert job.source_type == "teste_impressao"
        assert job.status == "pending"
        lines = job.payload_text.splitlines()
        assert lines[0] == "KÔMA Print - Teste"
        assert 1 <= len(lines) <= 2
        assert max(map(len, lines)) <= 32
        assert lines == ["KÔMA Print - Teste", "ABC 0123456789"]
        # Cabe em 58 mm (32 colunas) e 80 mm (48 colunas) sem linhas em branco.
        assert all(len(line.encode("cp850")) <= cols for cols in (32, 48) for line in lines)
        assert job.payload_text.count("\n") == 2
        assert "\x1b" not in job.payload_text and "\x1d" not in job.payload_text


def test_compact_test_cannot_dispatch_to_other_tenant_or_unavailable_printer(test_client):
    path = "/impressao/teste"
    with SessionLocal() as db:
        count = db.query(PrintJob).count()
        agent = db.get(PrintAgentToken, f"compact-token-{TENANT}")
        agent.printer_diagnostics = {"printers": []}
        db.commit()
    assert test_client.post(path, params={"agent_id": f"desktop-{OUTSIDE_TENANT}"}).status_code == 404
    res = test_client.post(path, params={"agent_id": f"desktop-{TENANT}"})
    assert res.status_code == 409
    assert "Conecte uma impressora neste computador" in res.json()["detail"]
    with SessionLocal() as db:
        assert db.query(PrintJob).count() == count


def test_only_compact_test_is_documented():
    paths = app.openapi()["paths"]
    assert "post" in paths["/impressao/teste"]
    assert "/impressao/teste-extremo-cardapio" not in paths
    assert "/impressao/teste-extremo-garcom" not in paths


def test_primary_cannot_claim_a_short_test_addressed_to_a_secondary_agent(test_client):
    test = test_client.post("/impressao/teste", params={"agent_id": f"desktop-{TENANT}"})
    assert test.status_code == 200, test.text
    job_id = test.json()["job_id"]
    claim = "/api/print-agents/jobs/claim-batch?limit=10"
    with TestClient(app) as agent:
        primary = agent.post(claim, headers={"X-Agent-Token": f"primary-bench-{TENANT}"})
        assert primary.status_code == 200, primary.text
        assert job_id not in {job["id"] for job in primary.json()}
        local = agent.post(claim, headers={"X-Agent-Token": f"local-bench-{TENANT}"})
        assert local.status_code == 200, local.text
        job = next(job for job in local.json() if job["id"] == job_id)
        assert len(job["payload_text"].splitlines()) == 2
