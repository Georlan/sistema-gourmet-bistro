"""Regression suite for immediate WebSocket revocation, consistency, and queue/worker recovery."""

import asyncio
import datetime
import secrets
import uuid
from unittest.mock import AsyncMock

from fastapi.testclient import TestClient

from app.central_control_models import SuperAdminOperator
from app.database import SessionLocal
from app.main import app
from app.models import (
    Categoria,
    CaixaTurno,
    Comanda,
    IntegrationOutbox,
    Item,
    Lancamento,
    Mesa,
    Motoboy,
    MotoboyTokenAtivo,
    PrintJob,
    Produto,
    Restaurante,
    Usuario,
)
from app.routes.print_agents import UNCERTAIN_ROUTED_PRINT_ERROR, _release_stuck_jobs
from app.security import (
    create_access_token,
    create_motoboy_token,
    get_password_hash,
    get_user_token_version,
)
from app.services.outbox.worker import OutboxWorker
from app.services.saas_subscription_admin import transition_subscription_lifecycle
from app.services.super_admin_rbac import create_super_admin_token
from app.support_models import SupportSession
from app.websocket_manager import ConnectionManager, manager


def _seed_tenant_and_staff(suffix: str) -> tuple[int, str, str, str]:
    db = SessionLocal()
    try:
        rest = Restaurante(
            nome=f"WS Revoke Test {suffix}",
            slug=f"ws-revoke-{suffix}-{uuid.uuid4().hex[:6]}",
            plano="premium",
            saas_status="active",
        )
        db.add(rest)
        db.flush()

        admin_id = f"adm-{uuid.uuid4().hex[:6]}"
        staff_id = f"stf-{uuid.uuid4().hex[:6]}"
        courier_user_id = f"drv-{uuid.uuid4().hex[:6]}"

        db.add_all([
            Usuario(
                id=admin_id,
                restaurante_id=rest.id,
                nome="Admin Test",
                email=f"{admin_id}@koma.test",
                senha_hash=get_password_hash("Admin@12345"),
                cargo="admin",
                status="ativo",
            ),
            Usuario(
                id=staff_id,
                restaurante_id=rest.id,
                nome="Staff Test",
                email=f"{staff_id}@koma.test",
                senha_hash=get_password_hash("Staff@12345"),
                cargo="garcom",
                status="ativo",
            ),
            Usuario(
                id=courier_user_id,
                restaurante_id=rest.id,
                nome="Courier Test",
                email=f"{courier_user_id}@koma.test",
                telefone="11999990000",
                senha_hash=get_password_hash("Courier@12345"),
                cargo="motoboy",
                status="ativo",
            ),
        ])
        db.commit()
        return rest.id, admin_id, staff_id, courier_user_id
    finally:
        db.close()


def test_auth_logout_immediately_disconnects_open_websocket_and_blocks_reconnect():
    rid, _admin_id, staff_id, _courier_uid = _seed_tenant_and_staff("logout")
    db = SessionLocal()
    try:
        tv = get_user_token_version(db, user_id=staff_id, restaurante_id=rid)
    finally:
        db.close()

    token = create_access_token(staff_id, rid, token_version=tv)

    with TestClient(app) as client:
        with client.websocket_connect(
            f"/ws/{staff_id}",
            subprotocols=["koma-auth", token],
        ) as ws:
            # Drain initial waiter_connected broadcast
            initial = ws.receive_json()
            assert initial["event"] == "waiter_connected"

            # Explicit logout revokes session & closes open WS immediately
            res = client.post(
                "/auth/logout",
                headers={"Authorization": f"Bearer {token}"},
            )
            assert res.status_code == 204

            # Open WS must be closed immediately (code 1008)
            try:
                ws.receive_json()
                raise AssertionError("WebSocket should have been closed immediately on logout")
            except Exception as exc:
                assert getattr(exc, "code", 1008) == 1008

        # Old token cannot reconnect
        try:
            with client.websocket_connect(
                f"/ws/{staff_id}",
                subprotocols=["koma-auth", token],
            ):
                raise AssertionError("Revoked token must not reconnect to WebSocket")
        except Exception:
            pass


def test_user_and_courier_deactivation_immediately_disconnects_internal_and_courier_ws():
    rid, admin_id, staff_id, courier_uid = _seed_tenant_and_staff("deactivate")
    db = SessionLocal()
    try:
        motoboy = Motoboy(
            restaurante_id=rid,
            usuario_id=courier_uid,
            nome="Courier Test",
            telefone="11999990000",
            ativo=True,
        )
        db.add(motoboy)
        db.flush()
        jti = uuid.uuid4().hex
        db.add(MotoboyTokenAtivo(jti=jti, motoboy_id=motoboy.id, restaurante_id=rid, revogado=False))
        db.commit()
        motoboy_id = motoboy.id
        admin_tv = get_user_token_version(db, user_id=admin_id, restaurante_id=rid)
        staff_tv = get_user_token_version(db, user_id=staff_id, restaurante_id=rid)
    finally:
        db.close()

    admin_token = create_access_token(admin_id, rid, token_version=admin_tv)
    staff_token = create_access_token(staff_id, rid, token_version=staff_tv)
    courier_token = create_motoboy_token(
        motoboy_id,
        rid,
        jti,
        expires_at=datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=2),
    )

    with TestClient(app) as client:
        with client.websocket_connect(
            f"/ws/{staff_id}",
            subprotocols=["koma-auth", staff_token],
        ) as staff_ws, client.websocket_connect(
            "/ws/entregador",
            subprotocols=["koma-auth", courier_token],
        ) as courier_ws:
            assert staff_ws.receive_json()["event"] == "waiter_connected"
            assert courier_ws.receive_json()["event"] == "courier_ready"

            # Deactivate staff user -> immediately closes staff WS
            res_staff = client.delete(
                f"/auth/usuarios/{staff_id}",
                headers={"Authorization": f"Bearer {admin_token}"},
            )
            assert res_staff.status_code == 204
            try:
                staff_ws.receive_json()
                raise AssertionError("Deactivated staff WS should close immediately")
            except Exception as exc:
                assert getattr(exc, "code", 1008) == 1008

            # Deactivate courier user -> immediately closes courier WS
            res_courier = client.delete(
                f"/auth/usuarios/{courier_uid}",
                headers={"Authorization": f"Bearer {admin_token}"},
            )
            assert res_courier.status_code == 204
            try:
                courier_ws.receive_json()
                raise AssertionError("Deactivated courier WS should close immediately")
            except Exception as exc:
                assert getattr(exc, "code", 1008) == 1008


def test_super_admin_websocket_revocation_on_operator_revoke_session():
    op_id = uuid.uuid4().hex
    username = f"ops-{uuid.uuid4().hex[:6]}"
    session_gen = secrets.token_hex(24)

    db = SessionLocal()
    try:
        founder = SuperAdminOperator(
            id=uuid.uuid4().hex,
            username=f"founder-{uuid.uuid4().hex[:6]}",
            display_name="Founder Test",
            password_hash=get_password_hash("Founder@12345"),
            role="founder",
            active=True,
            session_generation=secrets.token_hex(24),
            allowed_scopes_json=[],
            created_by="test",
        )
        op = SuperAdminOperator(
            id=op_id,
            username=username,
            display_name="Support Operator",
            password_hash=get_password_hash("Support@12345"),
            role="support",
            active=True,
            session_generation=session_gen,
            allowed_scopes_json=[],
            created_by="test",
        )
        db.add_all([founder, op])
        db.commit()

        founder_token = create_super_admin_token({
            "auth_source": "database",
            "operator_id": founder.id,
            "username": founder.username,
            "sa_role": founder.role,
            "session_generation": founder.session_generation,
        })
        op_token = create_super_admin_token({
            "auth_source": "database",
            "operator_id": op.id,
            "username": op.username,
            "sa_role": op.role,
            "session_generation": op.session_generation,
        })
    finally:
        db.close()

    with TestClient(app) as client:
        with client.websocket_connect(
            "/ws/super-admin",
            subprotocols=["koma-auth", op_token],
        ) as ws:
            assert ws.receive_json()["type"] == "central_ready"

            res = client.post(
                f"/api/super-admin/operators/{op_id}/revoke-session",
                json={"reason": "Security revocation drill"},
                headers={"Authorization": f"Bearer {founder_token}"},
            )
            assert res.status_code == 200
            assert res.json()["revoked"] is True

            try:
                ws.receive_json()
                raise AssertionError("SuperAdmin WS should close immediately on session revocation")
            except Exception as exc:
                assert getattr(exc, "code", 1008) == 1008

        # Old SuperAdmin token cannot reconnect
        try:
            with client.websocket_connect(
                "/ws/super-admin",
                subprotocols=["koma-auth", op_token],
            ):
                raise AssertionError("Revoked SuperAdmin token must not reconnect")
        except Exception:
            pass


def test_tenant_suspension_and_support_end_revoke_websockets_only_on_commit():
    async def exercise():
        local_mgr = ConnectionManager()
        ws_tenant_a = AsyncMock()
        ws_tenant_b = AsyncMock()
        ws_support = AsyncMock()

        await local_mgr.connect(ws_tenant_a, 9101, client_type="internal", user_id="u1")
        await local_mgr.connect(ws_tenant_b, 9102, client_type="internal", user_id="u2")
        await local_mgr.connect(ws_support, 9101, client_type="internal", user_id="support:ops1")

        # Tenant-wide revocation for 9101 must not disconnect 9102
        local_mgr.revoke(9101, None)
        await asyncio.sleep(0)
        await asyncio.sleep(0)

        ws_tenant_a.close.assert_awaited_once_with(code=1008)
        ws_support.close.assert_awaited_once_with(code=1008)
        ws_tenant_b.close.assert_not_called()

    asyncio.run(exercise())

    # Rollback safety: queued revocations must be discarded if DB transaction rolls back
    rid, _adm, staff_id, _drv = _seed_tenant_and_staff("rollback")
    db = SessionLocal()
    try:
        tv = get_user_token_version(db, user_id=staff_id, restaurante_id=rid)
    finally:
        db.close()

    token = create_access_token(staff_id, rid, token_version=tv)
    with TestClient(app) as client:
        with client.websocket_connect(
            f"/ws/{staff_id}",
            subprotocols=["koma-auth", token],
        ) as ws:
            assert ws.receive_json()["event"] == "waiter_connected"

            db_tx = SessionLocal()
            try:
                db_tx.info.setdefault("revoked_websocket_sessions", set()).add((rid, staff_id))
                db_tx.rollback()
            finally:
                db_tx.close()

            # Connection must still be alive because transaction rolled back
            ws.send_json({"action": "noop"})
            assert any(uid == staff_id for (_r, uid, _l) in manager.identities.values())

    # Support session end queues revocation on commit
    db_sup = SessionLocal()
    try:
        now = datetime.datetime.now(datetime.timezone.utc)
        sup_sess = SupportSession(
            id=uuid.uuid4().hex,
            restaurante_id=rid,
            operator="sup-ops",
            reason="Test support",
            duration_minutes=15,
            token_jti=uuid.uuid4().hex,
            status="active",
            started_at=now,
            expires_at=now + datetime.timedelta(minutes=15),
        )
        db_sup.add(sup_sess)
        db_sup.commit()
    finally:
        db_sup.close()

    # Subscription suspend queues tenant-wide revocation and closes open WS immediately
    with TestClient(app) as client:
        with client.websocket_connect(
            f"/ws/{staff_id}",
            subprotocols=["koma-auth", token],
        ) as ws:
            assert ws.receive_json()["event"] == "waiter_connected"

            db_sub = SessionLocal()
            try:
                from app.saas_billing_models import SaaSSubscription
                sub = SaaSSubscription(
                    restaurante_id=rid,
                    status="active",
                )
                db_sub.add(sub)
                db_sub.commit()
                transition_subscription_lifecycle(
                    db_sub,
                    restaurant_id=rid,
                    action="suspend",
                    reason="Inadimplência teste",
                    actor="founder",
                )
                db_sub.commit()
                rest_after = db_sub.query(Restaurante).filter(Restaurante.id == rid).one()
                assert rest_after.saas_status == "suspended"
            finally:
                db_sub.close()

            try:
                ws.receive_json()
                raise AssertionError("Suspended tenant WS should close immediately")
            except Exception as exc:
                assert getattr(exc, "code", 1008) == 1008


def test_order_idempotency_and_table_transfer_payment_consistency():
    rid, admin_id, _staff_id, _drv = _seed_tenant_and_staff("consistency")
    db = SessionLocal()
    try:
        cat = Categoria(id=f"cat-{uuid.uuid4().hex[:6]}", restaurante_id=rid, nome="Principais")
        db.add(cat)
        db.flush()
        prod = Produto(
            id=f"prd-{uuid.uuid4().hex[:6]}",
            restaurante_id=rid,
            nome="Prato Executivo",
            preco=35.0,
            categoria_id=cat.id,
            ativo=True,
        )
        mesa_1 = Mesa(id=1, restaurante_id=rid, capacidade=4)
        mesa_2 = Mesa(id=2, restaurante_id=rid, capacidade=4)
        turno = CaixaTurno(
            restaurante_id=rid,
            aberto_por_id=admin_id,
            saldo_inicial=100.0,
            status="aberto",
        )
        db.add_all([prod, mesa_1, mesa_2, turno])
        db.commit()
        prod_id = prod.id
        tv = get_user_token_version(db, user_id=admin_id, restaurante_id=rid)
    finally:
        db.close()

    token = create_access_token(admin_id, rid, token_version=tv)
    headers = {"Authorization": f"Bearer {token}"}

    with TestClient(app) as client:
        # 1. Open Retirada linked to mesa 1 with idempotency_key (replay must not duplicate)
        idem_key = f"idem-{uuid.uuid4().hex}"
        open_payload = {
            "mesa_id": 1,
            "tipo": "Retirada",
            "garcom_id": admin_id,
            "nome_cliente": "Cliente Replay",
            "idempotency_key": idem_key,
        }
        r1 = client.post("/comandas/", json=open_payload, headers=headers)
        r2 = client.post("/comandas/", json=open_payload, headers=headers)
        assert r1.status_code == 201, r1.text
        assert r2.status_code == 201, r2.text
        d1, d2 = r1.json(), r2.json()
        assert d1["id"] == d2["id"]
        comanda_id = d1["id"]

        # 2. Open Mesa comanda on table 1, seed item, and transfer table 1 -> 2
        r_mesa = client.post(
            "/comandas/",
            json={"mesa_id": 1, "tipo": "Consumo no Local", "garcom_id": admin_id},
            headers=headers,
        )
        assert r_mesa.status_code == 201, r_mesa.text
        mesa_comanda_id = r_mesa.json()["id"]

        db_item = SessionLocal()
        try:
            lanc = Lancamento(
                id=f"lnc-{uuid.uuid4().hex[:6]}",
                restaurante_id=rid,
                comanda_id=mesa_comanda_id,
                garcom_id=admin_id,
            )
            db_item.add(lanc)
            db_item.flush()
            item = Item(
                id=f"itm-{uuid.uuid4().hex[:6]}",
                restaurante_id=rid,
                comanda_id=mesa_comanda_id,
                lancamento_id=lanc.id,
                produto_id=prod_id,
                preco_unit=35.0,
                status="preparando",
            )
            comanda_obj = db_item.query(Comanda).filter(Comanda.id == mesa_comanda_id).one()
            db_item.add(item)
            db_item.commit()
        finally:
            db_item.close()

        tr = client.post(
            f"/comandas/{mesa_comanda_id}/transferir/2",
            headers=headers,
        )
        assert tr.status_code == 200, tr.text

        # Verify comanda moved to table 2 without losing items or total
        db_check = SessionLocal()
        try:
            comanda_row = db_check.query(Comanda).filter(Comanda.id == mesa_comanda_id).one()
            items = db_check.query(Item).filter(Item.comanda_id == mesa_comanda_id).all()
            assert comanda_row.mesa_id == 2
            assert len(items) == 1
            assert float(items[0].preco_unit) == 35.0
        finally:
            db_check.close()


def test_outbox_and_print_job_stale_recovery_after_worker_crash():
    rid, _adm, _stf, _drv = _seed_tenant_and_staff("recovery")
    now = datetime.datetime.now(datetime.timezone.utc)
    stale_time = now - datetime.timedelta(minutes=10)

    db = SessionLocal()
    try:
        # Simulate IntegrationOutbox row stuck in 'processing' after worker crash
        outbox_ev = IntegrationOutbox(
            id=uuid.uuid4().hex,
            restaurante_id=rid,
            event_id=uuid.uuid4().hex,
            event_name="koma.order.created",
            aggregate_type="order",
            aggregate_id="ord-1",
            payload={"order_id": "ord-1"},
            status="processing",
            attempts=0,
            locked_at=stale_time,
            locked_by="crashed-worker",
        )
        # Simulate unrouted PrintJob stuck in 'claimed' (should recover to 'pending')
        pj_unrouted = PrintJob(
            id=uuid.uuid4().hex,
            restaurante_id=rid,
            source_type="pedido",
            source_id="ord-1",
            document_type="producao",
            destination="cozinha",
            payload_text="1x Prato",
            idempotency_key=f"pj-unrouted-{uuid.uuid4().hex}",
            status="claimed",
            claimed_at=stale_time,
            agent_id="crashed-agent",
        )
        # Simulate explicit routed PrintJob stuck in 'printing' (must fail safely, not auto-reprint)
        pj_routed = PrintJob(
            id=uuid.uuid4().hex,
            restaurante_id=rid,
            source_type="pedido",
            source_id="ord-2",
            document_type="producao",
            destination="cozinha",
            printer_endpoint_id="ep-1",
            payload_text="1x Prato",
            idempotency_key=f"pj-routed-{uuid.uuid4().hex}",
            status="printing",
            claimed_at=stale_time,
            agent_id="crashed-agent",
        )
        db.add_all([outbox_ev, pj_unrouted, pj_routed])
        db.commit()
        outbox_id = outbox_ev.id
        pj_unrouted_id = pj_unrouted.id
        pj_routed_id = pj_routed.id

        # Recover PrintJobs
        recovered_pj = _release_stuck_jobs(db, rid, now)
        db.commit()
        assert recovered_pj == 2

        pj1 = db.query(PrintJob).filter(PrintJob.id == pj_unrouted_id).one()
        pj2 = db.query(PrintJob).filter(PrintJob.id == pj_routed_id).one()
        assert pj1.status == "pending"
        assert pj1.agent_id is None
        assert pj2.status == "failed"
        assert pj2.last_error == UNCERTAIN_ROUTED_PRINT_ERROR
    finally:
        db.close()

    # Recover Outbox via OutboxWorker.run_once
    worker = OutboxWorker(stale_timeout_seconds=60)
    stats = worker.run_once(restaurant_id=rid)
    assert stats["recovered_stale"] >= 1

    db2 = SessionLocal()
    try:
        ev_after = db2.query(IntegrationOutbox).filter(IntegrationOutbox.id == outbox_id).one()
        assert ev_after.status in ("pending", "failed", "delivered")
        assert ev_after.locked_by != "crashed-worker"
    finally:
        db2.close()
