"""Recovered Central hardening: signed previews, replay and honest device evidence."""
import datetime as dt
import uuid
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.config import settings
from app.database import SessionLocal, tenant_session_scope
from app.central_control_models import ManagedDevice, RemoteDeviceCommand
from app.routes.super_admin_devices import _serialize_device
from app.services.super_admin_rbac import issue_impact_confirmation_token, verify_impact_confirmation_token
from app.services.remote_command_engine import complete_command, issue_command, RemoteCommandError
from test_super_admin_koma_central_backend import (
    client, _founder_headers, _create_test_tenant, _cleanup_test_tenant,
    _setup_central_tables_and_env,
)


@pytest.fixture
def device():
    tid = 9793
    _create_test_tenant(tid, "Central isolated hardening", "central-isolated-hardening")
    response = client.post(f"/api/super-admin/devices/{tid}/register", headers=_founder_headers(), json={
        "device_uid": "hardening-" + uuid.uuid4().hex,
        "friendly_name": "PC isolado", "device_type": "print_agent_pc", "os_family": "linux", "protocol_version": 2,
    })
    assert response.status_code == 201, response.text
    yield tid, response.json()["id"]
    _cleanup_test_tenant(tid)


def test_impact_token_binds_actor_role_tenant_target_action_params_and_expiry(monkeypatch):
    now = dt.datetime.now(dt.timezone.utc)
    binding = dict(actor_username="João", actor_role="founder", tenant_id=9793, target_id="pc-test", action_key="restart", params_payload={"x": 1})
    token, _ = issue_impact_confirmation_token(**binding, now=now)
    assert verify_impact_confirmation_token(token=token, **binding, now=now)[0]
    raw, sig = token.split(".")
    assert not verify_impact_confirmation_token(token=raw + "." + sig.upper(), **binding, now=now)[0]
    for key, value in {"actor_username": "outro", "actor_role": "support", "tenant_id": 9794, "target_id": "other", "action_key": "revoke", "params_payload": {"x": 2}}.items():
        assert not verify_impact_confirmation_token(token=token, **{**binding, key: value}, now=now)[0]
    assert verify_impact_confirmation_token(token=token, **binding, now=now + dt.timedelta(minutes=6))[1] == "impact_confirmation_expired"
    assert not verify_impact_confirmation_token(token="ç.bad", **binding)[0]
    monkeypatch.setattr(settings, "SECRET_KEY", "")
    with pytest.raises(HTTPException) as exc:
        issue_impact_confirmation_token(**binding)
    assert exc.value.status_code == 503


def test_command_preview_state_binding_and_replay(device):
    tid, did = device
    url = f"/api/super-admin/devices/{tid}/{did}/commands"
    headers = _founder_headers()
    request = {"command_type": "restart_component", "params": {"component": "print_agent"}, "idempotency_key": "hardening-restart-1"}
    preview = client.post(url, headers=headers, json={**request, "dry_run": True})
    assert preview.status_code == 200, preview.text
    confirm = {**request, "confirm_impact": True, "impact_confirmation_token": preview.json()["impact_preview"]["impact_confirmation_token"]}
    assert client.post(url, headers=headers, json={**confirm, "priority": 51}).status_code == 409
    first = client.post(url, headers=headers, json=confirm)
    again = client.post(url, headers=headers, json=confirm)
    assert first.status_code == again.status_code == 200
    assert first.json()["command"]["id"] == again.json()["command"]["id"]
    assert again.json()["idempotent_replay"] is True
    patched = client.patch(f"/api/super-admin/devices/{tid}/{did}", headers=headers, json={"desired_config": {"paper_width": 80}})
    assert patched.status_code == 200
    assert client.post(url, headers=headers, json=confirm).status_code == 409


def test_revoke_preview_not_reusable_after_state_change(device):
    tid, did = device
    url = f"/api/super-admin/devices/{tid}/{did}/revoke"
    req = {"reason": "Revogação isolada"}
    preview = client.post(url, headers=_founder_headers(), json={**req, "dry_run": True})
    assert preview.status_code == 200, preview.text
    confirm = {**req, "confirm_impact": True, "impact_confirmation_token": preview.json()["impact_preview"]["impact_confirmation_token"]}
    assert client.post(url, headers=_founder_headers(), json=confirm).status_code == 200
    assert client.post(url, headers=_founder_headers(), json=confirm).status_code == 409


def test_offline_never_working_and_command_success_not_physical_evidence(device):
    tid, did = device
    with SessionLocal() as db, tenant_session_scope(db, tid):
        dev = db.get(ManagedDevice, did)
        dev.observed_state = "working"
        dev.last_seen_at = dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=5)
        data = _serialize_device(dev)
        assert data["online"] is False and data["working"] is False
        assert data["observed_state"] == "offline"
        dev.observed_state = "unverified"
        dev.last_working_at = None
        cmd, _ = issue_command(db, restaurante_id=tid, device_id=did, command_type="request_diagnostics", actor_username="test-founder")
        complete_command(db, restaurante_id=tid, device_id=did, command_id=cmd.id, succeeded=True)
        assert dev.last_working_at is None
        assert dev.observed_state == "unverified"
        with pytest.raises(RemoteCommandError, match="Chave de idempotência"):
            issue_command(db, restaurante_id=tid, device_id=did, command_type="sync_config", actor_username="test-founder", idempotency_key=cmd.idempotency_key)


def test_update_staging_cannot_complete_as_installed(device):
    tid, did = device
    with SessionLocal() as db, tenant_session_scope(db, tid):
        dev = db.get(ManagedDevice, did)
        cmd = RemoteDeviceCommand(restaurante_id=tid, device_id=did, command_type="request_app_update", actor_username="test", actor_role="founder", correlation_id="staging", idempotency_key="staging", nonce="nonce", signature_hmac="sig", status="running", expires_at=dt.datetime.now(dt.timezone.utc)+dt.timedelta(minutes=5))
        db.add(cmd); db.flush()
        complete_command(db, restaurante_id=tid, device_id=did, command_id=cmd.id, succeeded=True, result_code="update_staged")
        assert cmd.status == "failed"
        assert cmd.result_code == "update_installation_unverified"
        assert dev.last_working_at is None


def test_update_ack_then_install_requires_new_version_heartbeat(device):
    from app.services.remote_command_engine import reconcile_update_confirmation_on_heartbeat
    tid, did = device
    with SessionLocal() as db, tenant_session_scope(db, tid):
        dev = db.get(ManagedDevice, did)
        cmd = RemoteDeviceCommand(restaurante_id=tid, device_id=did, command_type="request_app_update", params_json={"version": "9.1.0"}, actor_username="test", actor_role="founder", correlation_id="version", idempotency_key="version", nonce="nonce", signature_hmac="sig", status="running", started_at=dt.datetime.now(dt.timezone.utc)-dt.timedelta(seconds=60), expires_at=dt.datetime.now(dt.timezone.utc)+dt.timedelta(minutes=5))
        db.add(cmd); db.flush()
        complete_command(db, restaurante_id=tid, device_id=did, command_id=cmd.id, succeeded=True, result_code="update_applied_awaiting_version_confirmation", evidence={"previous_version": "9.0.0"})
        assert cmd.evidence_json["phase"] == "awaiting_version_confirmation"
        assert cmd.status == "running"
        assert reconcile_update_confirmation_on_heartbeat(db, restaurante_id=tid, device=dev, reported_version="9.0.0") == []
        assert cmd.status == "running"  # Old version alone proves neither install nor rollback.
        assert reconcile_update_confirmation_on_heartbeat(db, restaurante_id=tid, device=dev, reported_version="9.1.0") == [cmd.id]
        assert cmd.status == "succeeded"
        assert dev.last_working_at is None


def test_patch_cannot_disable_device_without_impact_preview(device):
    tid, did = device
    response = client.patch(f"/api/super-admin/devices/{tid}/{did}", headers=_founder_headers(), json={"link_state": "disabled"})
    assert response.status_code == 409
    with SessionLocal() as db, tenant_session_scope(db, tid):
        assert db.get(ManagedDevice, did).link_state != "disabled"


def test_scoped_operator_cannot_revoke_via_command_or_replacement(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from app.routes.super_admin_devices import router
    from app.services.super_admin_rbac import get_current_admin_principal
    probe = FastAPI()
    probe.include_router(router)
    probe.dependency_overrides[get_current_admin_principal] = lambda: {"user": "restricted-engineer", "sa_role": "engineering", "permissions": ["devices:command", "devices:manage"]}
    scoped = TestClient(probe)
    for command in ("revoke_device_link", "deactivate_legacy_agent"):
        response = scoped.post("/devices/9793/device-a/commands", json={"command_type": command, "params": {}})
        assert response.status_code == 403
    response = scoped.post("/devices/9793/device-a/replace", json={"replacement_device_id": "device-b", "reason": "Troca autorizada somente para gestão"})
    assert response.status_code == 403


def test_generic_queue_cannot_claim_server_revocation_success(device):
    tid, did = device
    response = client.post(f"/api/super-admin/devices/{tid}/{did}/commands", headers=_founder_headers(), json={"command_type": "revoke_device_link", "params": {"reason": "Revogação de teste isolada"}, "dry_run": True})
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "server_side_action_required"


def test_playbook_cannot_bypass_signed_device_revocation(device):
    from app.services.support_playbooks import execute_support_playbook, PlaybookExecutionError
    tid, did = device
    with SessionLocal() as db, tenant_session_scope(db, tid):
        with pytest.raises(PlaybookExecutionError) as exc:
            execute_support_playbook(db, tenant_id=tid, playbook_key="revoke_replaced_device", actor="scoped-support", actor_role="support", reason="Troca controlada", target_id=did, confirm_impact=True)
        assert exc.value.code == "server_side_action_required"
        assert db.get(ManagedDevice, did).link_state != "revoked"
