"""Testes focais para PUT /api/online-orders/order-types (canais de venda na Hoje)."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.database import SessionLocal, tenant_session_scope
from app.main import app
from app.models import ConfiguracaoRestaurante, Restaurante, Usuario
from app.security import create_access_token


def _ensure_tenant_and_user(slug: str, role: str) -> tuple[int, str]:
    db = SessionLocal()
    try:
        rest = db.query(Restaurante).filter(Restaurante.slug == slug).first()
        if not rest:
            rest = Restaurante(nome=f"Rest {slug}", slug=slug, plano="pro")
            db.add(rest)
            db.flush()
        else:
            rest.plano = "pro"
        email = f"{role}@{slug}.test"
        user = db.query(Usuario).filter(Usuario.email == email).first()
        if not user:
            user = Usuario(
                nome=f"User {role}",
                email=email,
                senha_hash="x",
                cargo=role,
                role=role,
                status="ativo",
                restaurante_id=rest.id,
            )
            db.add(user)
            db.flush()
        else:
            user.cargo = role
            user.role = role
            user.status = "ativo"
        db.commit()
        token = create_access_token(
            str(user.id),
            rest.id,
            role=user.role,
            token_version=getattr(user, "token_version", 1),
        )
        return rest.id, token
    finally:
        db.close()


def test_order_types_update_dedup_and_tenant_isolation():
    rid_a, token_a = _ensure_tenant_and_user("hoje-channels-a", "admin")
    rid_b, token_b = _ensure_tenant_and_user("hoje-channels-b", "caixa")
    _, token_garcom = _ensure_tenant_and_user("hoje-channels-a", "garcom")

    client = TestClient(app)

    # Garçom não tem permissão
    r_forbidden = client.put(
        "/api/online-orders/order-types",
        headers={"Authorization": f"Bearer {token_garcom}"},
        json={"tipos_pedido_ativos": ["delivery"], "expected_types": ["consumo_local", "retirada", "delivery"]},
    )
    assert r_forbidden.status_code == 403

    # Lista vazia é rejeitada (pelo menos 1 canal ativo)
    r_empty = client.put(
        "/api/online-orders/order-types",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"tipos_pedido_ativos": [], "expected_types": ["consumo_local", "retirada", "delivery"]},
    )
    assert r_empty.status_code == 422

    # Tenant A atualiza com deduplicação
    r_a = client.put(
        "/api/online-orders/order-types",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"tipos_pedido_ativos": ["delivery", "retirada", "delivery"], "expected_types": ["consumo_local", "retirada", "delivery"]},
    )
    assert r_a.status_code == 200
    assert r_a.json()["tipos_pedido_ativos"] == ["delivery", "retirada"]

    # Tenant B mantém configuração independente
    r_b = client.put(
        "/api/online-orders/order-types",
        headers={"Authorization": f"Bearer {token_b}"},
        json={"tipos_pedido_ativos": ["consumo_local"], "expected_types": ["consumo_local", "retirada", "delivery"]},
    )
    assert r_b.status_code == 200
    assert r_b.json()["tipos_pedido_ativos"] == ["consumo_local"]

    # Quando Tenant A pausa a loja, delivery e retirada viram paused_with_store (nunca active!)
    r_pause = client.post(
        "/api/online-orders/pause",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"reason": "Cozinha lotada", "duration_minutes": 30},
    )
    assert r_pause.status_code == 200
    paused_payload = r_pause.json()
    assert paused_payload["paused"] is True
    assert paused_payload["paused_at"] is not None
    assert paused_payload["effective_channels"]["delivery"]["effective"] == "paused_with_store"
    assert paused_payload["effective_channels"]["retirada"]["effective"] == "paused_with_store"
    assert paused_payload["effective_channels"]["consumo_local"]["effective"] == "disabled"

    # Reabre loja para deixar limpo
    r_resume = client.post(
        "/api/online-orders/resume",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"reason": "Reabertura manual"},
    )
    assert r_resume.status_code == 200
    resumed_payload = r_resume.json()
    assert resumed_payload["effective_channels"]["delivery"]["effective"] == "unavailable"
    assert resumed_payload["effective_channels"]["retirada"]["effective"] == "unavailable"

    db = SessionLocal()
    try:
        with tenant_session_scope(db, rid_a):
            cfg_a = (
                db.query(ConfiguracaoRestaurante)
                .filter(ConfiguracaoRestaurante.restaurante_id == rid_a)
                .first()
            )
            assert cfg_a is not None
            assert cfg_a.tipos_pedido_ativos is None
            assert cfg_a.tipos_pedido_online_ativos == ["delivery", "retirada"]
        with tenant_session_scope(db, rid_b):
            cfg_b = (
                db.query(ConfiguracaoRestaurante)
                .filter(ConfiguracaoRestaurante.restaurante_id == rid_b)
                .first()
            )
            assert cfg_b is not None
            assert cfg_b.tipos_pedido_ativos is None
            assert cfg_b.tipos_pedido_online_ativos == ["consumo_local"]
    finally:
        db.close()
