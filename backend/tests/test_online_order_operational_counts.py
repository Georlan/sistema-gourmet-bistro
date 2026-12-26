import pytest
from fastapi.testclient import TestClient

from app.database import Base, SessionLocal, current_restaurante_id, engine, tenant_session_scope
from app.main import app
from app.models import Comanda, Restaurante, Usuario
from app.online_order_control_models import OnlineOrderControl
from app.routes.auth import create_access_token
from app.services.online_order_control import (
    ACTIVE_OPERATIONAL_STATUS_ALIASES,
    _aggregate_operational_status_counts,
    capacity_gate_before_order,
    operational_counts,
    update_capacity,
)

client = TestClient(app)
RID = 8891
ADMIN_ID = "online-count-admin-8891"


@pytest.fixture(autouse=True)
def setup_operational_count_db():
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    token = current_restaurante_id.set(RID)
    try:
        db.query(OnlineOrderControl).filter(OnlineOrderControl.restaurante_id == RID).delete(
            synchronize_session=False
        )
        db.query(Comanda).filter(Comanda.restaurante_id == RID).delete(synchronize_session=False)

        # Restaurante e operador são dados estruturais da fixture. Reutilizá-los
        # torna o teste idempotente e evita apagar pais que podem ter relações
        # legítimas criadas por outras coberturas na mesma suíte SQLite.
        if not db.query(Restaurante).filter(Restaurante.id == RID).first():
            db.add(Restaurante(id=RID, nome="KOMA Count", plano="pro", slug="koma-count"))
        if not db.query(Usuario).filter(Usuario.id == ADMIN_ID).first():
            db.add(
                Usuario(
                    id=ADMIN_ID,
                    restaurante_id=RID,
                    nome="Gerente Count",
                    email="count-admin@koma.test",
                    cargo="admin",
                    role="admin",
                    status="ativo",
                )
            )
        db.commit()
        yield
    finally:
        current_restaurante_id.reset(token)
        db.close()


def _add_order(db, *, order_id: str, delivery_status: str, online_payment_status):
    order = Comanda(
        id=order_id,
        restaurante_id=RID,
        garcom_id=ADMIN_ID,
        numero_pedido=db.query(Comanda).filter(Comanda.restaurante_id == RID).count() + 1,
        tipo="Retirada",
        identificador="Cliente Count",
        delivery_status=delivery_status,
        delivery_telefone="11999990000",
        online_payment_status=online_payment_status,
        fechada=False,
    )
    db.add(order)
    db.flush()
    return order


def _admin_headers():
    token = create_access_token(subject=ADMIN_ID, restaurante_id=RID, role="admin")
    return {"Authorization": f"Bearer {token}"}


def test_operational_counts_ignore_online_payments_not_released_to_operation():
    db = SessionLocal()
    try:
        with tenant_session_scope(db, RID):
            _add_order(
                db,
                order_id="count-null-payment",
                delivery_status="pendente",
                online_payment_status=None,
            )
            _add_order(
                db,
                order_id="count-approved-analysis",
                delivery_status="analise",
                online_payment_status="approved",
            )
            _add_order(
                db,
                order_id="count-approved-ready",
                delivery_status="pronto",
                online_payment_status="approved",
            )

            for payment_status in ("pending", "rejected", "cancelled", "expired", "error"):
                _add_order(
                    db,
                    order_id=f"count-{payment_status}",
                    delivery_status="pendente",
                    online_payment_status=payment_status,
                )

            db.commit()

            counts = operational_counts(db, RID)
            assert counts == {
                "analise": 1,
                "pendente": 1,
                "aceito": 0,
        "producao": 0,
                "pronto": 1,
                "active": 3,
            }
    finally:
        db.close()


def test_operational_control_endpoint_uses_the_same_filtered_counts():
    db = SessionLocal()
    try:
        with tenant_session_scope(db, RID):
            _add_order(
                db,
                order_id="count-api-valid",
                delivery_status="pendente",
                online_payment_status="approved",
            )
            _add_order(
                db,
                order_id="count-api-unpaid",
                delivery_status="pendente",
                online_payment_status="pending",
            )
            db.commit()
    finally:
        db.close()

    response = client.get("/api/online-orders/control", headers=_admin_headers())
    assert response.status_code == 200, response.text
    assert response.json()["counts"] == {
        "analise": 0,
        "pendente": 1,
        "aceito": 0,
        "producao": 0,
        "pronto": 0,
        "active": 1,
    }


def test_accepted_orders_still_reserve_operational_capacity():
    db = SessionLocal()
    try:
        with tenant_session_scope(db, RID):
            _add_order(db, order_id="accepted-count", delivery_status="aceito", online_payment_status="approved")
            _add_order(db, order_id="accepted-unpaid", delivery_status="aceito", online_payment_status="pending")
            db.commit()
            counts = operational_counts(db, RID)
            assert counts["aceito"] == 1
            assert counts["active"] == 1
    finally:
        db.close()


def test_operational_counts_and_auto_pause_recognize_valid_status_aliases():
    # 1. Aliases legados/externos (fora do CHECK constraint do SQLite atual) são
    # aceitos no filtro SQL e acumulados nos buckets canônicos sem incluir terminais.
    for alias in (
        "recebido",
        "pending",
        "accepted",
        "preparando",
        "em_preparo",
        "preparing",
        "ready",
    ):
        assert alias in ACTIVE_OPERATIONAL_STATUS_ALIASES

    for excluded in (
        "transito",
        "saiu_entrega",
        "dispatched",
        "finalizado",
        "concluido",
        "completed",
        "recusado",
        "rejected",
        "cancelado",
        "cancelled",
    ):
        assert excluded not in ACTIVE_OPERATIONAL_STATUS_ALIASES

    aggregated = _aggregate_operational_status_counts(
        [
            ("recebido", 1),
            ("pending", 1),
            ("accepted", 1),
            ("preparando", 1),
            ("em_preparo", 1),
            ("preparing", 1),
            (" Ready ", 1),
            ("saiu_entrega", 2),
            ("dispatched", 1),
            ("concluido", 1),
            ("completed", 1),
            ("cancelado", 1),
            ("cancelled", 1),
            ("rejected", 1),
            ("unexpected", 1),
        ]
    )
    assert aggregated == {
        "analise": 0,
        "pendente": 2,
        "aceito": 1,
        "producao": 3,
        "pronto": 1,
        "active": 7,
    }

    # 2. Integração SQLite respeitando ck_comandas_delivery_status:
    # todos os 5 estados ativos contam para capacidade e disparam auto-pausa;
    # transito/finalizado/recusado ficam fora.
    db = SessionLocal()
    try:
        with tenant_session_scope(db, RID):
            for order_id, status_value in (
                ("cap-analise", "analise"),
                ("cap-pendente", "pendente"),
                ("cap-aceito", "aceito"),
                ("cap-producao", "producao"),
                ("cap-pronto", "pronto"),
            ):
                _add_order(
                    db,
                    order_id=order_id,
                    delivery_status=status_value,
                    online_payment_status="approved",
                )

            for order_id, status_value in (
                ("non-cap-transito", "transito"),
                ("non-cap-finalizado", "finalizado"),
                ("non-cap-recusado", "recusado"),
            ):
                _add_order(
                    db,
                    order_id=order_id,
                    delivery_status=status_value,
                    online_payment_status="approved",
                )

            update_capacity(
                db,
                restaurante_id=RID,
                actor_user_id=ADMIN_ID,
                max_active_orders=5,
                auto_pause=True,
            )
            db.commit()

            counts = operational_counts(db, RID)
            assert counts == {
                "analise": 1,
                "pendente": 1,
                "aceito": 1,
                "producao": 1,
                "pronto": 1,
                "active": 5,
            }

            gate = capacity_gate_before_order(db, restaurante_id=RID)
            assert gate.blocked is True
            assert gate.reason == "capacity"
            assert gate.state_changed is True
    finally:
        db.close()
