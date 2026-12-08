"""Central replacement preserves the canonical Print Agent queue and claim fences."""
from __future__ import annotations

import datetime as dt
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.central_control_models import ManagedDevice, RemoteDeviceCommand
from app.database import Base
from app.models import PrintAgentToken, PrintJob, Restaurante
from app.routes import print_agents
from app.services.central_print_transition import (
    assert_no_inflight_print_jobs,
    transition_print_agent_replacement,
)
from app.services.remote_command_engine import RemoteCommandError


@pytest.fixture
def transition_db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine, tables=[Restaurante.__table__, PrintAgentToken.__table__,
                                            ManagedDevice.__table__, RemoteDeviceCommand.__table__, PrintJob.__table__])
    with Session(engine, expire_on_commit=False) as db:
        now = dt.datetime.now(dt.timezone.utc)
        db.add_all([Restaurante(id=71, nome="Synthetic print replacement", plano="pro"),
                    Restaurante(id=72, nome="Synthetic unrelated tenant", plano="pro")])
        db.flush()
        ready = {"printers": [{"name": "Fixture USB", "connection": "usb", "present": True,
                                "available": True, "configured": True}]}
        old = PrintAgentToken(id="token-old", restaurante_id=71, agent_id="old-box", token_hash="fixture-old",
                              ativo=True, is_primary=True, last_seen_at=now - dt.timedelta(minutes=10), printer_diagnostics=ready)
        new = PrintAgentToken(id="token-new", restaurante_id=71, agent_id="new-box", token_hash="fixture-new",
                              ativo=True, is_primary=False, last_seen_at=now, diagnostics_updated_at=now, printer_diagnostics=ready)
        other = PrintAgentToken(id="token-other", restaurante_id=71, agent_id="bar-box", token_hash="fixture-other", ativo=True, is_primary=False)
        foreign = PrintAgentToken(id="token-foreign", restaurante_id=72, agent_id="foreign-box", token_hash="fixture-foreign", ativo=True, is_primary=True)
        db.add_all([old, new, other, foreign])
        db.flush()
        devices = [ManagedDevice(id=f"device-{label}", restaurante_id=tenant, device_uid=f"fixture-{label}",
                                 friendly_name=label, device_type="print_agent_pc", os_family="linux",
                                 app_name="koma-print-agent", print_agent_token_id=token.id,
                                 link_state="active", is_primary=token.is_primary)
                   for label, tenant, token in (("old", 71, old), ("new", 71, new), ("other", 71, other), ("foreign", 72, foreign))]
        db.add_all(devices)
        db.commit()
        yield db, SimpleNamespace(old=old, new=new, other=other, foreign=foreign,
                                  old_device=devices[0], new_device=devices[1], other_device=devices[2], foreign_device=devices[3], now=now)
    engine.dispose()


def replace(db, rows):
    return transition_print_agent_replacement(db, restaurante_id=71, old_device=rows.old_device, new_device=rows.new_device)


def job(db, *, status="pending", agent_id="old-box", route_agent=None, endpoint=None, tenant=71, claimed=False):
    item = PrintJob(id="fixture-job", restaurante_id=tenant, document_type="producao", destination="COZINHA",
                    source_type="fixture", source_id="fixture-source", payload_text="Synthetic fixture only",
                    status=status, agent_id=agent_id, printer_route_agent_id=route_agent, printer_endpoint_id=endpoint,
                    claimed_at=dt.datetime.now(dt.timezone.utc) if claimed else None, idempotency_key="fixture-job")
    db.add(item)
    db.flush()
    return item


def test_replacement_moves_claim_authority_without_touching_other_agents_or_queue(transition_db):
    db, rows = transition_db
    queued = job(db, agent_id=None)
    original = (queued.id, queued.idempotency_key, queued.payload_text, queued.status)
    result = replace(db, rows)
    assert result["transferred_primary"] is True
    assert result["retired_token_hash"] == "fixture-old"
    assert rows.old.ativo is False and rows.old.is_primary is False
    assert rows.new.ativo is True and rows.new.is_primary is True
    assert rows.other.ativo is True and rows.other.is_primary is False
    assert rows.foreign.ativo is True and rows.foreign.is_primary is True
    assert (queued.id, queued.idempotency_key, queued.payload_text, queued.status) == original
    assert db.in_transaction()  # helper leaves commit to the caller
    with pytest.raises(HTTPException) as rejected:
        print_agents._lock_active_claimant(db, rows.old)
    assert rejected.value.status_code == 401
    assert print_agents._lock_active_claimant(db, rows.new).is_primary is True
    db.rollback()
    assert db.get(PrintAgentToken, "token-old").ativo is True
    assert db.get(PrintAgentToken, "token-new").is_primary is False


def test_secondary_replacement_preserves_the_legitimate_primary(transition_db):
    db, rows = transition_db
    rows.old.is_primary = False
    rows.other.is_primary = True
    db.flush()
    assert replace(db, rows)["transferred_primary"] is False
    assert rows.new.is_primary is False
    assert rows.other.is_primary is True


def test_generic_devices_need_no_print_token_transition(transition_db):
    db, rows = transition_db
    rows.old_device.print_agent_token_id = None
    assert replace(db, rows) is None
    assert rows.old.ativo is True


@pytest.mark.parametrize("condition,code", [
    ("old_online", "replacement_source_online"),
    ("old_command", "replacement_command_pending"),
    ("new_command", "replacement_command_pending"),
    ("remote_command", "replacement_command_pending"),
    ("hardware_unverified", "replacement_printer_unverified"),
    ("dedicated_route", "replacement_has_dedicated_routes"),
    ("multiple_queues", "replacement_has_multiple_queues"),
    ("new_inactive", "replacement_print_agent_missing"),
    ("new_no_token", "replacement_print_agent_required"),
    ("new_disabled", "replacement_unavailable"),
    ("new_foreign_token", "replacement_print_agent_missing"),
    ("new_foreign_device", "replacement_tenant_mismatch"),
    ("different_primary", "replacement_primary_changed"),
])
def test_replacement_preconditions_refuse_without_retiring_tokens(transition_db, condition, code):
    db, rows = transition_db
    if condition == "old_online":
        rows.old.last_seen_at = rows.now
    elif condition in {"old_command", "new_command"}:
        getattr(rows, "old" if condition == "old_command" else "new").pending_command = {"id": "fixture-pending"}
    elif condition == "remote_command":
        db.add(RemoteDeviceCommand(restaurante_id=71, device_id=rows.old_device.id,
                                  command_type="request_diagnostics", status="running", nonce="fixture-nonce",
                                  correlation_id="fixture-correlation", idempotency_key="fixture-command", signature_hmac="0" * 64,
                                  expires_at=rows.now + dt.timedelta(minutes=2), actor_username="fixture-founder", actor_role="founder"))
    elif condition == "hardware_unverified":
        rows.new.printer_diagnostics = {}
    elif condition == "dedicated_route":
        db.get(Restaurante, 71).print_destination_routing = {"routes": {"BAR": {"agent_id": "old-box", "printer_endpoint_id": "old-usb"}}}
    elif condition == "multiple_queues":
        rows.old.printer_diagnostics = {"destinations": {"BAR": "one", "COZINHA": "two"}}
    elif condition == "new_inactive":
        rows.new.ativo = False
    elif condition == "new_no_token":
        rows.new_device.print_agent_token_id = None
    elif condition == "new_disabled":
        rows.new_device.link_state = "disabled"
    elif condition == "new_foreign_token":
        rows.new_device.print_agent_token_id = rows.foreign.id
    elif condition == "new_foreign_device":
        rows.new_device = rows.foreign_device
    elif condition == "different_primary":
        rows.other.is_primary = True
    db.flush()
    with pytest.raises(RemoteCommandError) as rejected:
        replace(db, rows)
    assert rejected.value.code == code
    assert rows.old.ativo is True
    assert rows.old.is_primary is True


@pytest.mark.parametrize("status,route,endpoint,claimed", [
    ("pending", None, None, False),
    ("claimed", None, None, True),
    ("printing", None, None, True),
    ("pending", "old-box", "usb-fixture", False),
    ("failed", "old-box", "usb-fixture", True),
])
def test_assigned_or_uncertain_print_jobs_block_replacement_without_mutating_jobs(transition_db, status, route, endpoint, claimed):
    db, rows = transition_db
    stored = job(db, status=status, agent_id=None if route else "old-box", route_agent=route, endpoint=endpoint, claimed=claimed)
    before = (stored.agent_id, stored.status, stored.claimed_at, stored.printer_endpoint_id)
    with pytest.raises(RemoteCommandError) as rejected:
        replace(db, rows)
    assert rejected.value.code == "replacement_printing_unresolved"
    assert rows.old.ativo is True
    assert (stored.agent_id, stored.status, stored.claimed_at, stored.printer_endpoint_id) == before


@pytest.mark.parametrize("status,endpoint", [("claimed", None), ("printing", None), ("failed", "usb-fixture")])
def test_direct_revoke_guard_preserves_outstanding_ack_and_physical_uncertainty(transition_db, status, endpoint):
    db, rows = transition_db
    stored = job(db, status=status, endpoint=endpoint, claimed=True)
    with pytest.raises(RemoteCommandError) as rejected:
        assert_no_inflight_print_jobs(db, restaurante_id=71, token=rows.old)
    assert rejected.value.code == "print_jobs_in_flight"
    assert rows.old.ativo is True
    assert stored.status == status


def test_finished_jobs_allow_retirement_and_foreign_jobs_do_not_block_it(transition_db):
    db, rows = transition_db
    stored = job(db, status="printed", claimed=True)
    assert_no_inflight_print_jobs(db, restaurante_id=71, token=rows.old)
    stored.restaurante_id = 72
    stored.status = "printing"
    db.flush()
    assert_no_inflight_print_jobs(db, restaurante_id=71, token=rows.old)
    assert replace(db, rows)["transferred_primary"] is True


def test_archived_failure_does_not_block_replacement_or_change_diagnosis(transition_db):
    from app.application.printing.failure_lifecycle import print_retry_cutoff

    db, rows = transition_db
    stored = job(db, status="failed", endpoint="usb-fixture", claimed=True)
    old = print_retry_cutoff(rows.now) - dt.timedelta(seconds=1)
    stored.created_at = old
    stored.claimed_at = old
    stored.last_error = "Sem confirmação do envio"
    db.flush()
    assert_no_inflight_print_jobs(db, restaurante_id=71, token=rows.old)
    assert replace(db, rows)["transferred_primary"] is True
    assert stored.status == "failed"
    assert stored.last_error == "Sem confirmação do envio"
    assert stored.printer_endpoint_id == "usb-fixture"
