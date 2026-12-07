from __future__ import annotations

import asyncio
import datetime as dt
import uuid

import pytest

from app.contract_models import ContractAcceptance, RestaurantContractAcceptance
from app.database import SessionLocal, engine, tenant_session_scope
from app.models import Restaurante
from app.routes import super_admin_contracts as sac
from app.saas_billing_models import SaaSSubscription
from app.services import onboarding_trial, saas_asaas_billing, signup_notifications
from app.signup_models import EmailDeliveryReceipt, SignupBase, SignupNotification
from app.websocket_manager import ConnectionManager, manager


def _ensure_tenant(db, tenant_id: int, nome: str = "Restaurante Teste") -> Restaurante:
    rest = db.query(Restaurante).filter(Restaurante.id == tenant_id).one_or_none()
    if rest is None:
        rest = Restaurante(
            id=tenant_id,
            nome=nome,
            plano="pocket",
            billing_mode="subscription",
            account_type="real",
        )
        db.add(rest)
        db.flush()
    return rest


def test_notify_saas_billing_realtime_zero_broadcast_on_rollback(monkeypatch):
    tenant_events: list[tuple[dict, int | None]] = []
    sa_events: list[tuple[str, str | None]] = []

    monkeypatch.setattr(
        manager,
        "broadcast_sync",
        lambda msg, restaurante_id=None, tenant_id=None, target_audience=None: tenant_events.append(
            (msg, restaurante_id if restaurante_id is not None else tenant_id)
        ),
    )
    monkeypatch.setattr(
        manager,
        "broadcast_super_admin_sync",
        lambda scope="all", *, reason=None: sa_events.append((scope, reason)),
    )

    with SessionLocal() as db:
        saas_asaas_billing.notify_saas_billing_realtime(
            701,
            event_type="invoice_settled",
            invoice_id="inv-rollback-1",
            status="paid",
            db=db,
        )
        # Antes do commit, nada foi disparado
        assert tenant_events == []
        assert sa_events == []

        db.rollback()
        # Após rollback, ZERO broadcast
        assert tenant_events == []
        assert sa_events == []


def test_notify_saas_billing_realtime_nested_savepoint_rollback_and_outer_commit(monkeypatch):
    tenant_events: list[tuple[dict, int | None]] = []
    sa_events: list[tuple[str, str | None]] = []

    monkeypatch.setattr(
        manager,
        "broadcast_sync",
        lambda msg, restaurante_id=None, tenant_id=None, target_audience=None: tenant_events.append(
            (msg, restaurante_id if restaurante_id is not None else tenant_id)
        ),
    )
    monkeypatch.setattr(
        manager,
        "broadcast_super_admin_sync",
        lambda scope="all", *, reason=None: sa_events.append((scope, reason)),
    )

    with SessionLocal() as db:
        saas_asaas_billing.notify_saas_billing_realtime(
            702,
            event_type="invoice_emitted",
            invoice_id="inv-outer",
            status="open",
            db=db,
        )
        try:
            with db.begin_nested():
                saas_asaas_billing.notify_saas_billing_realtime(
                    702,
                    event_type="invoice_canceled",
                    invoice_id="inv-inner-aborted",
                    status="canceled",
                    db=db,
                )
                raise RuntimeError("abort savepoint")
        except RuntimeError:
            pass

        assert tenant_events == []
        assert sa_events == []

        db.commit()

    assert len(tenant_events) == 1
    msg, rid = tenant_events[0]
    assert rid == 702
    assert msg == {
        "event": "billing_updated",
        "event_type": "invoice_emitted",
        "invoice_id": "inv-outer",
        "status": "open",
    }
    # Zero PII / CPF / QR fields
    assert set(msg.keys()) == {"event", "event_type", "invoice_id", "status"}
    assert len(sa_events) == 1
    assert sa_events[0][0] == "billing"
    assert sa_events[0][1] == "billing:invoice_emitted:702"


def test_notify_saas_billing_realtime_fallback_without_db(monkeypatch):
    tenant_events: list[tuple[dict, int | None]] = []
    sa_events: list[tuple[str, str | None]] = []

    monkeypatch.setattr(
        manager,
        "broadcast_sync",
        lambda msg, restaurante_id=None, tenant_id=None, target_audience=None: tenant_events.append(
            (msg, restaurante_id if restaurante_id is not None else tenant_id)
        ),
    )
    monkeypatch.setattr(
        manager,
        "broadcast_super_admin_sync",
        lambda scope="all", *, reason=None: sa_events.append((scope, reason)),
    )

    saas_asaas_billing.notify_saas_billing_realtime(
        703,
        event_type="subscription_updated",
        status="active",
    )

    assert len(tenant_events) == 1
    assert tenant_events[0][1] == 703
    assert tenant_events[0][0]["event"] == "billing_updated"
    assert tenant_events[0][0]["event_type"] == "subscription_updated"
    assert len(sa_events) == 1
    assert sa_events[0] == ("billing", "billing:subscription_updated:703")


def test_cross_tenant_isolation_on_billing_broadcast():
    class _FakeWS:
        def __init__(self) -> None:
            self.received: list[dict] = []

        async def send_json(self, payload: dict) -> None:
            self.received.append(payload)

    cm = ConnectionManager(shared_transport=False)
    ws_a = _FakeWS()
    ws_b = _FakeWS()
    ws_a_client = _FakeWS()
    cm.active_connections[710] = {"internal": [ws_a], "client": [ws_a_client]}
    cm.active_connections[711] = {"internal": [ws_b], "client": []}

    payload = saas_asaas_billing._build_billing_realtime_payload(
        event_type="invoice_settled",
        invoice_id="inv-710",
        status="paid",
    )
    asyncio.run(cm.broadcast(payload, restaurante_id=710))

    assert len(ws_a.received) == 1
    assert ws_a.received[0]["event"] == "billing_updated"
    assert ws_a.received[0]["invoice_id"] == "inv-710"
    # Public client on tenant 710 does NOT receive internal billing_updated
    assert ws_a_client.received == []
    # Tenant 711 MUST NOT receive Tenant 710's billing event
    assert ws_b.received == []


def test_trial_start_and_temporary_release_broadcast_after_commit(monkeypatch):
    tenant_events: list[tuple[dict, int | None]] = []
    sa_events: list[tuple[str, str | None]] = []

    monkeypatch.setattr(
        manager,
        "broadcast_sync",
        lambda msg, restaurante_id=None, tenant_id=None, target_audience=None: tenant_events.append(
            (msg, restaurante_id if restaurante_id is not None else tenant_id)
        ),
    )
    monkeypatch.setattr(
        manager,
        "broadcast_super_admin_sync",
        lambda scope="all", *, reason=None: sa_events.append((scope, reason)),
    )

    tid = 720
    with SessionLocal() as db:
        with tenant_session_scope(db, tid):
            _ensure_tenant(db, tid, "Trial Realtime")
            db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == tid).delete()
            db.execute(
                onboarding_trial.restaurant_trials.delete().where(
                    onboarding_trial.restaurant_trials.c.restaurante_id == tid
                )
            )
            db.add(
                SaaSSubscription(
                    restaurante_id=tid,
                    provider="asaas",
                    payment_method_type="pix",
                    status="onboarding",
                    billing_cycle="monthly",
                )
            )
            db.commit()

            res = onboarding_trial.ensure_trial_started_after_onboarding(
                db, restaurante_id=tid, actor="superadmin:test"
            )
            assert res is not None and res["status"] == "trialing"

            assert any(
                rid == tid and msg.get("event_type") == "trial_started" and msg.get("status") == "trialing"
                for msg, rid in tenant_events
            )
            assert any(scope == "billing" and "trial_started" in (reason or "") for scope, reason in sa_events)

            # Agora testar liberação operacional temporária em past_due
            tenant_events.clear()
            sa_events.clear()
            sub = db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == tid).one()
            sub.status = "past_due"
            sub.delinquency_block_enabled = True
            db.commit()

            inv_id = f"inv-rel-{uuid.uuid4().hex[:8]}"
            rel = saas_asaas_billing.grant_temporary_operational_release(
                db,
                restaurant_id=tid,
                invoice_id=inv_id,
                billing_type="PIX",
            )
            assert rel["granted"] is True
            assert any(
                rid == tid
                and msg.get("event_type") == "temporary_release_granted"
                and msg.get("invoice_id") == inv_id
                for msg, rid in tenant_events
            )


def test_bug_d2_cancel_pending_contract_reminders_on_acceptance_and_worker_schedule(monkeypatch):
    SignupBase.metadata.create_all(bind=engine)
    tid_a = 730
    tid_b = 731
    now = dt.datetime.now(dt.timezone.utc)

    with SessionLocal() as db:
        db.query(SignupNotification).filter(
            SignupNotification.id.like(f"contract-offer-{tid_a}:%")
            | SignupNotification.id.like(f"contract-offer-{tid_b}:%")
        ).delete(synchronize_session=False)
        db.add_all(
            [
                SignupNotification(
                    id=f"contract-offer-{tid_a}:contract-reminder-24h:email",
                    payload_encrypted="enc-24h",
                    status="pending",
                    attempts=0,
                    next_attempt_at=now,
                    expires_at=now + dt.timedelta(hours=72),
                ),
                SignupNotification(
                    id=f"contract-offer-{tid_a}:contract-reminder-72h:email",
                    payload_encrypted="enc-72h",
                    status="pending",
                    attempts=0,
                    next_attempt_at=now,
                    expires_at=now + dt.timedelta(hours=72),
                ),
                SignupNotification(
                    id=f"contract-offer-{tid_a}:contract-offer:email",
                    payload_encrypted="",
                    status="sent",
                    attempts=1,
                    next_attempt_at=now,
                    expires_at=now + dt.timedelta(hours=72),
                ),
                SignupNotification(
                    id=f"contract-offer-{tid_b}:contract-reminder-24h:email",
                    payload_encrypted="enc-other",
                    status="pending",
                    attempts=0,
                    next_attempt_at=now,
                    expires_at=now + dt.timedelta(hours=72),
                ),
            ]
        )
        db.commit()

        canceled = signup_notifications.cancel_pending_contract_offer_reminders(db, tid_a)
        db.commit()

        assert canceled == 2
        rem_24 = db.get(SignupNotification, f"contract-offer-{tid_a}:contract-reminder-24h:email")
        rem_72 = db.get(SignupNotification, f"contract-offer-{tid_a}:contract-reminder-72h:email")
        base_sent = db.get(SignupNotification, f"contract-offer-{tid_a}:contract-offer:email")
        other_pending = db.get(SignupNotification, f"contract-offer-{tid_b}:contract-reminder-24h:email")

        assert rem_24.status == "canceled"
        assert rem_24.last_error == "contract_accepted"
        assert rem_24.payload_encrypted == ""
        assert rem_72.status == "canceled"
        assert base_sent.status == "sent"
        assert other_pending.status == "pending"

    # Verificar agendamento periódico no run_worker() com intervalo seguro (30 min)
    assert signup_notifications._CONTRACT_REMINDER_INTERVAL_SECONDS >= 1800.0
    reminder_calls = 0
    dispatch_calls = 0
    fake_clock = [1000.0]

    def _fake_reminders():
        nonlocal reminder_calls
        reminder_calls += 1
        return {"queued24h": 0, "queued72h": 0}

    def _fake_dispatch():
        nonlocal dispatch_calls
        dispatch_calls += 1
        if dispatch_calls == 1:
            fake_clock[0] += 60.0  # Apenas 1 min: não deve rodar de novo
        elif dispatch_calls == 2:
            fake_clock[0] += signup_notifications._CONTRACT_REMINDER_INTERVAL_SECONDS + 1.0  # > 30 min: deve rodar
        else:
            raise asyncio.CancelledError()
        return 0

    monkeypatch.setattr(signup_notifications, "run_contract_offer_reminders_cycle", _fake_reminders)
    monkeypatch.setattr(signup_notifications, "dispatch_batch", _fake_dispatch)
    monkeypatch.setattr(signup_notifications, "_monotonic", lambda: fake_clock[0])
    monkeypatch.setattr(signup_notifications, "_WORKER_MIN_IDLE_SECONDS", 0.001)
    monkeypatch.setattr(signup_notifications, "_WORKER_MAX_IDLE_SECONDS", 0.001)

    with pytest.raises(asyncio.CancelledError):
        asyncio.run(signup_notifications.run_worker())

    assert dispatch_calls == 3
    assert reminder_calls == 2


def test_bug_d3_contract_offer_status_distinguishes_sent_vs_delivered_and_bounced():
    SignupBase.metadata.create_all(bind=engine)
    tid = 740
    now = dt.datetime.now(dt.timezone.utc)
    notice_id = f"contract-offer-{tid}-{uuid.uuid4().hex[:6]}:contract-offer:email"
    email_id = str(uuid.uuid4())

    with SessionLocal() as db:
        with tenant_session_scope(db, tid):
            _ensure_tenant(db, tid, "Entrega Email Teste")
            db.query(RestaurantContractAcceptance).filter(
                RestaurantContractAcceptance.restaurante_id == tid
            ).delete(synchronize_session=False)
            db.query(SignupNotification).filter(
                SignupNotification.id.like(f"contract-offer-{tid}:%")
                | SignupNotification.id.like(f"contract-offer-{tid}-%")
            ).delete(synchronize_session=False)
            db.add(
                SignupNotification(
                    id=notice_id,
                    payload_encrypted="",
                    status="sent",
                    attempts=1,
                    next_attempt_at=now,
                    expires_at=now + dt.timedelta(hours=72),
                )
            )
            db.commit()

            # 1) Sem EmailDeliveryReceipt ainda -> offerStatus='invite_sent', deliveryStatus='sent'
            payload_sent = sac._build_contract_offer_status(db, tid)
            assert payload_sent["offerStatus"] == "invite_sent"
            assert payload_sent["deliveryStatus"] == "sent"
            assert payload_sent["lastDeliveredAt"] is None
            assert payload_sent["history"][0]["deliveryStatus"] == "sent"

            # 2) Receipt 'delivered' -> deliveryStatus='delivered' + lastDeliveredAt preenchido
            delivered_at = now + dt.timedelta(seconds=12)
            db.add(
                EmailDeliveryReceipt(
                    email_id=email_id,
                    notification_id=notice_id,
                    status="delivered",
                    occurred_at=delivered_at,
                )
            )
            db.commit()

            payload_delivered = sac._build_contract_offer_status(db, tid)
            assert payload_delivered["offerStatus"] == "invite_sent"
            assert payload_delivered["deliveryStatus"] == "delivered"
            assert payload_delivered["lastDeliveredAt"] is not None
            assert payload_delivered["history"][0]["deliveryStatus"] == "delivered"
            assert payload_delivered["history"][0]["deliveredAt"] is not None

            # 3) Receipt 'bounced' -> offerStatus='send_failed' + deliveryStatus='bounced'
            receipt = db.get(EmailDeliveryReceipt, email_id)
            receipt.status = "bounced"
            db.commit()

            payload_bounced = sac._build_contract_offer_status(db, tid)
            assert payload_bounced["offerStatus"] == "send_failed"
            assert payload_bounced["deliveryStatus"] == "bounced"
            assert payload_bounced["lastDeliveredAt"] is None
