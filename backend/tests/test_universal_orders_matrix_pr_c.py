"""Testes de recuperação, visibilidade no Caixa e observabilidade (PR C)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from decimal import Decimal
import json
import logging
import uuid

import pytest

from app.application.orders.commands import CustomerInput
from app.application.orders.marketplace_ingress import (
    MarketplaceIngressService,
    MarketplaceMerchantBinding,
    MarketplaceOrderIntake,
    MarketplaceOrderItem,
    MarketplaceOrderLogistics,
    MarketplaceOrderPayment,
    UnauthorizedMarketplaceMerchantError,
)
from app.database import SessionLocal, tenant_session_scope
from app.domain.orders.types import FulfillmentType
from app.models import (
    CaixaTurno,
    Categoria,
    ExternalOrderReference,
    IfoodInboxEvent,
    IntegrationOutbox,
    MarketplaceMerchantBinding as BindingModel,
    Produto,
    Restaurante,
    Usuario,
)
from app.services.courier_order_projection import load_external_order_sources
from app.services.marketplace_inbox_consumer import (
    reprocess_inbox_event,
    summarize_inbox_metrics,
)
from app.services.marketplace_outbound_sync import MarketplaceOutboundSyncService
from app.services.outbox.dispatcher import dispatch_single_claimed_snapshot


@pytest.fixture()
def matrix_env():
    suffix = uuid.uuid4().hex[:6]
    rid_a = 40_000 + 2 * int(suffix, 16)
    rid_b = rid_a + 1
    with SessionLocal() as db:
        for rid, label in ((rid_a, "A"), (rid_b, "B")):
            db.add(Restaurante(id=rid, nome=f"Loja {label} {suffix}", plano="premium"))
            db.flush()
            user = Usuario(
                restaurante_id=rid,
                nome=f"Op {label}",
                email=f"op-{label.lower()}-{suffix}@koma.local",
                senha_hash="x",
                role="admin",
                cargo="admin",
                status="ativo",
            )
            db.add(user)
            db.flush()
            db.add(CaixaTurno(restaurante_id=rid, aberto_por_id=user.id, status="aberto", saldo_inicial=100.0))
            cat = Categoria(id=f"cat-{label}-{suffix}", restaurante_id=rid, nome="Pratos")
            db.add(cat)
            db.flush()
            db.add(
                Produto(
                    id=f"prod-{label}-{suffix}",
                    restaurante_id=rid,
                    categoria_id=cat.id,
                    nome="Item Padrão",
                    preco=30.0,
                    ativo=True,
                )
            )
        db.commit()
    return {
        "rid_a": rid_a,
        "rid_b": rid_b,
        "prod_a": f"prod-A-{suffix}",
        "prod_b": f"prod-B-{suffix}",
    }


def test_reconcile_pending_command_queries_remote_state_before_resend(matrix_env):
    rid = matrix_env["rid_a"]
    binding = MarketplaceMerchantBinding(provider="ifood", merchant_id="m-rec", restaurant_id=rid, active=True)
    intake = MarketplaceOrderIntake(
        provider="ifood",
        merchant_id="m-rec",
        external_order_id="ext-rec-1",
        logistics=MarketplaceOrderLogistics(fulfillment=FulfillmentType.PICKUP, delivered_by="pickup"),
        items=(MarketplaceOrderItem(external_item_id="i1", product_id=matrix_env["prod_a"], quantity=Decimal("1"), unit_price=Decimal("30.00")),),
        payment=MarketplaceOrderPayment(status="prepaid", customer_total=Decimal("30.00")),
        customer=CustomerInput(name="Cliente Rec"),
    )

    with SessionLocal() as db:
        db.add(BindingModel(restaurante_id=rid, provider="ifood", merchant_id="m-disp", active=True))
        db.flush()
        res = MarketplaceIngressService.ingest_order(db, intake, binding=binding, commit=True)
        ref = db.query(ExternalOrderReference).filter(
            ExternalOrderReference.restaurante_id == rid,
            ExternalOrderReference.external_order_id == "ext-rec-1",
        ).one()

        MarketplaceOutboundSyncService._record_sync_state(
            db,
            ref,
            outbound_command="confirm",
            outbound_status="needs_reconciliation",
            last_error="timeout",
        )
        db.commit()

        # Projeção no Caixa expõe pendência/divergência
        sources = load_external_order_sources(db, rid, [res.order.check_id])
        assert sources[res.order.check_id]["pending_external_confirm"] is True
        assert sources[res.order.check_id]["has_sync_divergence"] is True

        # Se o estado remoto já está CONFIRMED, reconcilia sem reenviar mutação
        state = MarketplaceOutboundSyncService.reconcile_pending_command(
            db,
            ref=ref,
            command="confirm",
            fetch_external_status=lambda _p, _o: "CONFIRMED",
            expected_external_statuses={"CONFIRMED", "PREPARING"},
        )
        assert state == "confirmed"
        sources_after = load_external_order_sources(db, rid, [res.order.check_id])
        assert sources_after[res.order.check_id]["pending_external_confirm"] is False
        assert sources_after[res.order.check_id]["has_sync_divergence"] is False


@pytest.mark.parametrize("provider", ["ifood", "keeta"])
def test_dispatcher_timeout_reconciles_without_resending_or_dead_letter(matrix_env, provider, monkeypatch):
    rid = matrix_env["rid_a"]
    mid = str(uuid.uuid4()) if provider == "ifood" else "SYNTHETIC-MERCHANT"
    binding = MarketplaceMerchantBinding(provider=provider, merchant_id=mid, restaurant_id=rid, active=True)
    ext_uuid = str(uuid.uuid4()) if provider == "ifood" else "KEETA-ORDER-41"
    intake = MarketplaceOrderIntake(
        provider=provider,
        merchant_id=mid,
        external_order_id=ext_uuid,
        logistics=MarketplaceOrderLogistics(fulfillment=FulfillmentType.PICKUP, delivered_by="pickup"),
        items=(MarketplaceOrderItem(external_item_id="i1", product_id=matrix_env["prod_a"], quantity=Decimal("1"), unit_price=Decimal("30.00")),),
        payment=MarketplaceOrderPayment(status="prepaid", customer_total=Decimal("30.00")),
        customer=CustomerInput(name="Cliente Dispatcher"),
    )

    confirm_calls: list[str] = []
    status_reads = []

    class _TimeoutThenFailApi:
        def confirm_order(self, order_uuid):
            confirm_calls.append(str(order_uuid))
            raise TimeoutError("read timeout após POST")

    class _ReconciliationApi(_TimeoutThenFailApi):
        def get_order(self, order_id, **kwargs):
            status_reads.append((order_id, kwargs))
            return {"status": "CONFIRMED"}

    with SessionLocal() as db:
        row = BindingModel(restaurante_id=rid, provider=provider, merchant_id=mid, active=True)
        if provider == "ifood":
            row.authorization_status = "authorized"
            row.authorized_modules = {"events": True, "order": True}
            monkeypatch.setenv("KOMA_IFOOD_PILOT_ENABLED", "1")
            monkeypatch.setenv("KOMA_IFOOD_PILOT_ENVIRONMENT", "test")
            monkeypatch.setenv("KOMA_IFOOD_PILOT_RESTAURANT_ID", str(rid))
            monkeypatch.setenv("KOMA_IFOOD_PILOT_MERCHANT_ID", mid)
            monkeypatch.setenv("KOMA_IFOOD_CLIENT_ID", "synthetic")
            monkeypatch.setenv("KOMA_IFOOD_CLIENT_SECRET", "synthetic")
        db.add(row)
        db.flush()
        res = MarketplaceIngressService.ingest_order(db, intake, binding=binding, commit=True)
        outbox_id = f"out-{uuid.uuid4().hex[:8]}"
        ev = IntegrationOutbox(
            id=outbox_id,
            restaurante_id=rid,
            event_id=f"ev-{uuid.uuid4().hex[:8]}",
            event_name="koma.order.accepted",
            aggregate_type="order",
            aggregate_id=res.order.check_id,
            payload={"check_id": res.order.check_id},
            status="processing",
            attempts=2,
            max_attempts=3,
            locked_by="w-disp",
            locked_at=datetime.now(timezone.utc),
        )
        db.add(ev)
        db.commit()

        snapshot = {
            "id": outbox_id,
            "restaurante_id": rid,
            "event_id": ev.event_id,
            "event_name": ev.event_name,
            "aggregate_type": ev.aggregate_type,
            "aggregate_id": ev.aggregate_id,
            "payload": ev.payload,
            "attempts": 2,
            "max_attempts": 3,
            "created_at": datetime.now(timezone.utc),
            "locked_by": "w-disp",
        }

        # 1. Timeout na mutação: grava needs_reconciliation e agenda retry (não dead_letter)
        ok_1 = dispatch_single_claimed_snapshot(
            db,
            snapshot,
            marketplace_api_factory=lambda: _TimeoutThenFailApi(),
        )
        assert ok_1 is False
        assert len(confirm_calls) == 1
        db.refresh(ev)
        assert ev.status == "failed"

        # 2. Consulta inconclusiva: mantém pendência (failed/retry, nunca dead_letter)
        ev.status = "processing"
        ev.locked_by = "w-disp"
        ev.locked_at = datetime.now(timezone.utc)
        db.commit()
        snapshot["attempts"] = 3

        def _inconclusive_fetcher(_p: str, _o: str) -> str:
            raise TimeoutError("consulta temporariamente indisponível")

        ok_2 = dispatch_single_claimed_snapshot(
            db,
            snapshot,
            marketplace_api_factory=lambda: _TimeoutThenFailApi(),
            marketplace_status_fetcher=_inconclusive_fetcher,
        )
        assert ok_2 is False
        assert len(confirm_calls) == 1  # Não reenviou!
        db.refresh(ev)
        assert ev.status == "failed"

        # 3. Consulta confirma que o provedor já aplicou CONFIRMED -> liquida delivered sem reenviar
        ev.status = "processing"
        ev.locked_by = "w-disp"
        ev.locked_at = datetime.now(timezone.utc)
        db.commit()
        ok_3 = dispatch_single_claimed_snapshot(
            db,
            snapshot,
            marketplace_api_factory=lambda: _ReconciliationApi(),
        )
        assert ok_3 is True
        assert len(confirm_calls) == 1  # Nunca reenviou!
        db.refresh(ev)
        assert ev.status == "delivered"
        assert status_reads == (
            [(uuid.UUID(ext_uuid), {"merchant_id": uuid.UUID(mid)})]
            if provider == "ifood" else [(ext_uuid, {})]
        )


def test_two_tenants_same_external_order_id_and_inactive_binding(matrix_env):
    rid_a = matrix_env["rid_a"]
    rid_b = matrix_env["rid_b"]

    binding_a = MarketplaceMerchantBinding(provider="ifood", merchant_id="m-A", restaurant_id=rid_a, active=True)
    binding_b = MarketplaceMerchantBinding(provider="ifood", merchant_id="m-B", restaurant_id=rid_b, active=True)
    inactive_a = MarketplaceMerchantBinding(provider="ifood", merchant_id="m-A", restaurant_id=rid_a, active=False)

    def _make_intake(mid: str, pid: str) -> MarketplaceOrderIntake:
        return MarketplaceOrderIntake(
            provider="ifood",
            merchant_id=mid,
            external_order_id="SHARED-EXT-777",
            logistics=MarketplaceOrderLogistics(fulfillment=FulfillmentType.PICKUP, delivered_by="pickup"),
            items=(MarketplaceOrderItem(external_item_id="i1", product_id=pid, quantity=Decimal("1"), unit_price=Decimal("30.00")),),
            payment=MarketplaceOrderPayment(status="prepaid", customer_total=Decimal("30.00")),
            customer=CustomerInput(name="Cliente"),
        )

    with SessionLocal() as db:
        res_a = MarketplaceIngressService.ingest_order(db, _make_intake("m-A", matrix_env["prod_a"]), binding=binding_a, commit=True)
        res_b = MarketplaceIngressService.ingest_order(db, _make_intake("m-B", matrix_env["prod_b"]), binding=binding_b, commit=True)
        assert res_a.order.check_id != res_b.order.check_id

        with pytest.raises(UnauthorizedMarketplaceMerchantError):
            MarketplaceIngressService.ingest_order(db, _make_intake("m-A", matrix_env["prod_a"]), binding=inactive_a, commit=True)


def test_inbox_metrics_and_audited_reprocess_sanitized_logs(matrix_env, caplog):
    rid = matrix_env["rid_a"]
    now = datetime.now(timezone.utc)

    with SessionLocal() as db, tenant_session_scope(db, rid):
        db.add(
            IfoodInboxEvent(
                restaurante_id=rid,
                merchant_id="m-obs",
                event_id="ev-done-1",
                order_id="ord-1",
                code="PLC",
                full_code="PLACED",
                occurred_at=now - timedelta(seconds=10),
                received_at=now - timedelta(seconds=8),
                completed_at=now - timedelta(seconds=6),
                processing_status="completed",
                attempts=1,
            )
        )
        db.add(
            IfoodInboxEvent(
                restaurante_id=rid,
                merchant_id="m-obs",
                event_id="ev-fail-1",
                order_id="ord-2",
                code="PLC",
                full_code="PLACED",
                occurred_at=now - timedelta(seconds=20),
                received_at=now - timedelta(seconds=15),
                processing_status="needs_review",
                attempts=2,
                last_error="UnmappedMarketplaceItemError: item x",
            )
        )
        # Registro antigo fora da janela de 24h não entra na amostragem
        db.add(
            IfoodInboxEvent(
                restaurante_id=rid,
                merchant_id="m-obs",
                event_id="ev-old-outside-window",
                order_id="ord-old",
                code="PLC",
                full_code="PLACED",
                occurred_at=now - timedelta(hours=30),
                received_at=now - timedelta(hours=30),
                completed_at=now - timedelta(hours=30) + timedelta(seconds=1),
                processing_status="completed",
                attempts=1,
            )
        )
        db.commit()

        metrics = summarize_inbox_metrics(db, restaurant_id=rid, window_hours=24, limit=100, now=now)
        assert metrics["sampled_count"] == 2
        assert metrics["completed_count"] == 1
        assert metrics["needs_review_count"] == 1
        assert metrics["retries_count"] == 1
        assert metrics["persist_to_processed_p50_ms"] == 2000.0

        with caplog.at_level(logging.INFO, logger="koma.marketplace.inbox"):
            ok = reprocess_inbox_event(
                db,
                restaurant_id=rid,
                merchant_id="m-obs",
                event_id="ev-fail-1",
                operator_id="op-admin-1",
                reason="catalogo_atualizado",
            )
            assert ok is True

        parsed_logs = [json.loads(r.message) for r in caplog.records if r.name == "koma.marketplace.inbox"]
        assert any(entry["phase"] == "reprocess" and entry["operator_id"] == "op-admin-1" for entry in parsed_logs)
        assert all("token" not in json.dumps(entry).lower() and "cpf" not in json.dumps(entry).lower() for entry in parsed_logs)
