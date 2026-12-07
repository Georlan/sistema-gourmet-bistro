"""
Tests for role-based authorization and user status enforcement.
"""
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.database import Base, SessionLocal, get_db, current_restaurante_id
from app.models import (
    ActivityLog,
    Categoria,
    Comanda,
    ConfiguracaoRestaurante,
    Item,
    Lancamento,
    NotificacaoWhatsApp,
    Produto,
    Restaurante,
    Usuario,
)
from app.signup_models import SignupBase, SignupNotification
from app.crypt import decrypt_field
from app.security import get_password_hash
from app.main import app
from app.routes import auth as auth_route
from app.routes import caixa as caixa_route

DB_FILE = "./test_authorization.db"
SQLALCHEMY_DATABASE_URL = f"sqlite:///{DB_FILE}"
engine = create_engine(
    SQLALCHEMY_DATABASE_URL,
    connect_args={"check_same_thread": False, "timeout": 30}
)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


@pytest.fixture(scope="module", autouse=True)
def cleanup_database_file():
    """Remove artefatos SQLite somente depois que todos os testes terminarem."""
    yield
    engine.dispose()
    for suffix in ("", "-wal", "-shm", "-journal"):
        Path(f"{DB_FILE}{suffix}").unlink(missing_ok=True)


def override_get_db():
    try:
        db = TestingSessionLocal()
        yield db
    finally:
        db.close()


@pytest.fixture(autouse=True)
def setup_database():
    token_var = current_restaurante_id.set(1)
    try:
        app.dependency_overrides[get_db] = override_get_db
        SignupBase.metadata.drop_all(bind=engine)
        Base.metadata.drop_all(bind=engine)
        Base.metadata.create_all(bind=engine)
        SignupBase.metadata.create_all(bind=engine)
        db = TestingSessionLocal()

        db.merge(Restaurante(id=1, nome="Auth Test Bistro", plano="bistro"))
        db.add_all([
            Restaurante(id=2, nome="Outro Tenant", plano="premium"),
            Restaurante(id=3, nome="Tenant sem Configuração", plano="pocket"),
        ])
        db.flush()

        # Admin ativo
        db.add(Usuario(
            id="u-admin", restaurante_id=1, nome="Admin Auth",
            usuario="admin", senha_hash=get_password_hash("123"),
            role="admin", cargo="admin", status="ativo"
        ))
        # Garçom ativo
        db.add(Usuario(
            id="u-garcom", restaurante_id=1, nome="Garcom Auth",
            usuario="garcom", senha_hash=get_password_hash("123"),
            role="garcom", cargo="garcom", status="ativo"
        ))
        # Gerente ativo
        db.add(Usuario(
            id="u-gerente", restaurante_id=1, nome="Gerente Auth",
            usuario="gerente", senha_hash=get_password_hash("123"),
            role="gerente", cargo="gerente", status="ativo"
        ))
        # Operador de caixa ativo
        db.add(Usuario(
            id="u-caixa", restaurante_id=1, nome="Caixa Auth",
            usuario="caixa", senha_hash=get_password_hash("123"),
            role="caixa", cargo="caixa", status="ativo"
        ))
        # Usuário inativo
        db.add(Usuario(
            id="u-inativo", restaurante_id=1, nome="Inativo Auth",
            usuario="inativo", senha_hash=get_password_hash("123"),
            role="garcom", cargo="garcom", status="inativo"
        ))
        # Convite pendente com senha legada: não pode autenticar.
        db.add(Usuario(
            id="u-pendente", restaurante_id=1, nome="Pendente Auth",
            usuario="pendente", senha_hash=get_password_hash("123"),
            role="garcom", cargo="garcom", status="pendente_ativacao",
            token_convite="invite-pendente",
        ))
        db.add(Usuario(
            id="u-sem-config", restaurante_id=3, nome="Admin sem Config",
            usuario="sem-config", senha_hash=get_password_hash("123"),
            role="admin", cargo="admin", status="ativo"
        ))
        db.add(Usuario(
            id="u-outro-tenant", restaurante_id=2, nome="Outro Tenant User",
            usuario="outro-tenant", senha_hash=get_password_hash("123"),
            role="garcom", cargo="garcom", status="ativo"
        ))
        db.add_all([
            ConfiguracaoRestaurante(
                id=301,
                restaurante_id=1,
                nicho="hamburgueria",
                taxa_servico_padrao=10.0,
            ),
            ConfiguracaoRestaurante(
                id=302,
                restaurante_id=2,
                nicho="pizzaria",
                taxa_servico_padrao=12.0,
            ),
        ])

        db.commit()
        db.close()
        yield
    finally:
        current_restaurante_id.reset(token_var)
        app.dependency_overrides.pop(get_db, None)
        engine.dispose()


def get_auth_headers(client, username, password):
    resp = client.post("/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200, f"Login falhou para {username}: {resp.text}"
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def test_garcom_blocked_from_relatorios():
    """Garçom deve receber HTTP 403 ao tentar acessar relatórios."""
    client = TestClient(app)
    headers = get_auth_headers(client, "garcom", "123")

    resp = client.get("/relatorios/visao-geral", headers=headers)
    assert resp.status_code == 403, f"Esperado 403, obteve {resp.status_code}"
    assert "Acesso negado" in resp.json()["detail"]


def test_admin_allowed_relatorios():
    """Admin deve acessar relatórios normalmente."""
    client = TestClient(app)
    headers = get_auth_headers(client, "admin", "123")

    resp = client.get("/relatorios/visao-geral", headers=headers)
    assert resp.status_code == 200


@pytest.mark.parametrize(
    ("method", "path", "payload"),
    [
        ("put", "/comandas/itens/inexistente/status?status=pronto", None),
        ("delete", "/estoque/distribuidores/inexistente", None),
        (
            "post",
            "/produtos/categorias",
            {"id": "cat-negada", "nome": "Categoria negada", "destino_impressao": "COZINHA"},
        ),
        ("get", "/comandas/estatisticas/geral", None),
        ("post", "/auth/usuarios/u-gerente/reenviar-convite", None),
        (
            "post",
            "/mesas/999/cancelar-itens",
            {"motivo": "Pedido duplicado", "item_ids": ["item-inexistente"]},
        ),
    ],
)
def test_garcom_blocked_from_sensitive_backoffice_routes(method, path, payload):
    """Garçom não pode administrar status, estoque, catálogo, BI ou equipe."""
    client = TestClient(app)
    headers = get_auth_headers(client, "garcom", "123")

    response = client.request(method, path, headers=headers, json=payload)

    assert response.status_code == 403, response.text
    assert "Acesso negado" in response.json()["detail"]


def test_gerente_allowed_by_central_permission_matrix():
    """Gerente acessa BI e administra catálogo pela mesma matriz central."""
    client = TestClient(app)
    headers = get_auth_headers(client, "gerente", "123")

    report_response = client.get("/relatorios/visao-geral", headers=headers)
    assert report_response.status_code == 200

    catalog_response = client.post(
        "/produtos/categorias",
        json={
            "id": "cat-gerente",
            "nome": "Categoria do gerente",
            "destino_impressao": "COZINHA",
        },
        headers=headers,
    )
    assert catalog_response.status_code == 201, catalog_response.text


def test_caixa_reaches_order_scope_cancellation_beyond_rbac_guard():
    client = TestClient(app)
    headers = get_auth_headers(client, "caixa", "123")

    response = client.post(
        "/mesas/999/cancelar-itens",
        json={"motivo": "Pedido duplicado", "item_ids": ["item-inexistente"]},
        headers=headers,
    )

    assert response.status_code == 409, response.text
    assert "pedido mudou" in response.json()["detail"].lower()


def test_inactive_user_blocked():
    """Usuário inativo não deve receber token de acesso."""
    client = TestClient(app)

    resp = client.post(
        "/auth/login",
        json={"username": "inativo", "password": "123"},
    )

    assert resp.status_code == 403, f"Esperado 403, obteve {resp.status_code}"
    assert "access_token" not in resp.json()
    assert "inativa ou bloqueada" in resp.json()["detail"]


def test_pending_user_with_legacy_password_cannot_login():
    """Convite pendente não autentica, mesmo se houver hash legado no banco."""
    client = TestClient(app)

    response = client.post(
        "/auth/login",
        json={"username": "pendente", "password": "123"},
    )

    assert response.status_code == 403
    assert "access_token" not in response.json()
    assert "pendente" in response.json()["detail"].lower()


def test_invite_activation_rejects_weak_password():
    client = TestClient(app)

    response = client.post(
        "/auth/ativar",
        json={
            "token_convite": "invite-pendente",
            "email": "pendente@koma.test",
            "senha": "123",
        },
    )

    assert response.status_code == 422
    with TestingSessionLocal() as db:
        user = db.get(Usuario, "u-pendente")
        assert user.status == "pendente_ativacao"
        assert user.email is None


def test_invite_activation_broadcasts_team_refresh(monkeypatch):
    events = []

    async def capture_broadcast(message, *args, **kwargs):
        events.append((message, args, kwargs))

    monkeypatch.setattr(auth_route.manager, "broadcast", capture_broadcast)
    client = TestClient(app)

    response = client.post(
        "/auth/ativar",
        json={
            "token_convite": "invite-pendente",
            "email": "pendente@koma.test",
            "senha": "senha1234",
        },
    )

    assert response.status_code == 200, response.text
    assert len(events) == 1
    message, _, kwargs = events[0]
    assert message["event"] == "team_updated"
    assert message["detail"]["user_id"] == "u-pendente"
    assert kwargs["restaurante_id"] == 1
    assert kwargs["target_audience"] == "internal"


@pytest.mark.parametrize(
    ("permission", "method", "path", "payload"),
    [
        (
            "perm_garcom_delivery",
            "post",
            "/comandas/",
            {"mesa_id": None, "garcom_id": "u-garcom", "tipo": "Retirada"},
        ),
        (
            "perm_garcom_editar",
            "put",
            "/comandas/itens/inexistente",
            {"observacao": "teste"},
        ),
        (
            "perm_garcom_cancelar",
            "put",
            "/comandas/itens/inexistente/cancelar",
            None,
        ),
        (
            "perm_garcom_fechar",
            "put",
            "/comandas/inexistente/fechar",
            None,
        ),
        (
            "perm_garcom_transferir_mesa",
            "post",
            "/comandas/inexistente/transferir/1",
            None,
        ),
        (
            "perm_garcom_transferir_item",
            "post",
            "/comandas/itens/inexistente/transferir/1",
            None,
        ),
    ],
)
def test_waiter_operational_settings_are_enforced_by_routes(
    permission,
    method,
    path,
    payload,
):
    with TestingSessionLocal() as db:
        config = db.query(ConfiguracaoRestaurante).filter_by(
            restaurante_id=1,
        ).one()
        setattr(config, permission, False)
        db.commit()

    client = TestClient(app)
    headers = get_auth_headers(client, "garcom", "123")
    response = client.request(method, path, headers=headers, json=payload)

    assert response.status_code == 403, response.text
    assert "Permissão negada" in response.json()["detail"]


def test_waiter_setting_does_not_restrict_manager_roles():
    with TestingSessionLocal() as db:
        config = db.query(ConfiguracaoRestaurante).filter_by(
            restaurante_id=1,
        ).one()
        config.perm_garcom_fechar = False
        db.commit()

    client = TestClient(app)
    headers = get_auth_headers(client, "caixa", "123")
    response = client.put(
        "/comandas/inexistente/fechar",
        headers=headers,
    )

    assert response.status_code == 404, response.text


def test_waiter_cannot_append_items_when_edit_permission_is_disabled():
    with TestingSessionLocal() as db:
        config = db.query(ConfiguracaoRestaurante).filter_by(
            restaurante_id=1,
        ).one()
        config.perm_garcom_editar = False
        db.add(Categoria(
            id="cat-auth",
            restaurante_id=1,
            nome="Categoria Auth",
            destino_impressao="COZINHA",
        ))
        db.add(Produto(
            id="prod-auth",
            restaurante_id=1,
            nome="Produto Auth",
            categoria_id="cat-auth",
            preco=10,
            ativo=True,
        ))
        db.add(Comanda(
            id="c-auth-existente",
            restaurante_id=1,
            mesa_id=None,
            garcom_id="u-garcom",
            tipo="Retirada",
            numero_pedido=1,
            fechada=False,
        ))
        db.add(Lancamento(
            id="l-auth-existente",
            restaurante_id=1,
            comanda_id="c-auth-existente",
            garcom_id="u-garcom",
        ))
        db.add(Item(
            id="i-auth-existente",
            restaurante_id=1,
            comanda_id="c-auth-existente",
            lancamento_id="l-auth-existente",
            produto_id="prod-auth",
            preco_unit=10,
            status="preparando",
        ))
        db.commit()

    client = TestClient(app)
    headers = get_auth_headers(client, "garcom", "123")
    response = client.post(
        "/comandas/c-auth-existente/lancamentos",
        headers=headers,
        json={"garcom_id": "u-garcom", "itens": []},
    )

    assert response.status_code == 403, response.text
    assert "Permissão negada" in response.json()["detail"]


@pytest.mark.parametrize("username", ["gerente", "caixa"])
def test_manager_and_cashier_can_administer_team(username):
    client = TestClient(app)
    headers = get_auth_headers(client, username, "123")
    payload = {
        "nome": "Tentativa Privilegiada",
        "telefone": "81988887777",
        "cargo": "garcom",
    }

    assert client.get("/caixa/funcionarios", headers=headers).status_code == 200
    created_response = client.post(
        "/caixa/funcionarios",
        headers=headers,
        json=payload,
    )
    assert created_response.status_code == 201, created_response.text
    created = created_response.json()
    assert created["status"] == "pendente_ativacao"
    assert client.delete(
        f"/auth/usuarios/{created['id']}",
        headers=headers,
    ).status_code == 204

    with TestingSessionLocal() as db:
        deactivated = db.query(Usuario).filter(Usuario.id == created["id"]).one()
        assert deactivated.status == "inativo"
        assert deactivated.token_convite is None
        assert deactivated.token_expira_em is None


def test_admin_creates_only_pending_invite_in_own_tenant(monkeypatch):
    from app.services import whatsapp as whatsapp_service

    mensagens = []
    monkeypatch.setattr(
        whatsapp_service,
        "enviar_texto_whatsapp_detalhado",
        lambda telefone, mensagem, contexto="": (
            mensagens.append((telefone, mensagem, contexto))
            or whatsapp_service.ResultadoEnvioWhatsApp(True, "evolution")
        ),
    )
    client = TestClient(app)
    headers = get_auth_headers(client, "admin", "123")

    response = client.post(
        "/caixa/funcionarios",
        headers=headers,
        json={
            "nome": "  Nova Garçonete  ",
            "telefone": "(81) 99999-8877",
            "cargo": "garcom",
            "email": "new-team@example.test",
        },
    )

    assert response.status_code == 201, response.text
    created = response.json()
    assert created["nome"] == "Nova Garçonete"
    assert created["restaurante_id"] == 1
    assert created["status"] == "pendente_ativacao"
    assert created["cargo"] == "garcom"
    assert created["convite_agendado"] is True
    assert "token_convite" not in created
    assert mensagens == []

    with TestingSessionLocal() as db:
        saved = db.get(Usuario, created["id"])
        assert saved is not None
        assert saved.restaurante_id == 1
        assert saved.telefone == "81999998877"
        assert saved.senha_hash is None
        assert saved.token_convite is not None
        token_inicial = saved.token_convite

    resend = client.post(
        f"/auth/usuarios/{created['id']}/reenviar-convite",
        headers=headers,
    )
    assert resend.status_code == 200, resend.text
    assert resend.json()["convite_agendado"] is True
    assert "token_convite" not in resend.json()
    assert mensagens == []

    with TestingSessionLocal() as db:
        renovado = db.get(Usuario, created["id"])
        assert renovado.token_convite != token_inicial

    with TestingSessionLocal() as db:
        rows = db.query(SignupNotification).all()
        assert len(rows) == 2
        assert all(row.status == "pending" for row in rows)
        assert all("token=" not in row.payload_encrypted for row in rows)
        assert all("/ativar#token=" in decrypt_field(row.payload_encrypted) for row in rows)
        assert all('"channel": "email"' in decrypt_field(row.payload_encrypted) for row in rows)


def test_team_creation_broadcasts_realtime_refresh(monkeypatch):
    events = []

    async def capture_broadcast(message, *args, **kwargs):
        events.append((message, args, kwargs))

    monkeypatch.setattr(caixa_route.manager, "broadcast", capture_broadcast)
    client = TestClient(app)
    headers = get_auth_headers(client, "admin", "123")

    response = client.post(
        "/caixa/funcionarios",
        headers=headers,
        json={
            "nome": "Equipe em tempo real",
            "telefone": "81955554444",
            "cargo": "garcom",
        },
    )

    assert response.status_code == 201, response.text
    assert len(events) == 1
    message, _, kwargs = events[0]
    assert message["event"] == "team_updated"
    assert message["detail"]["action"] == "created"
    assert message["detail"]["user_id"] == response.json()["id"]
    assert kwargs["restaurante_id"] == 1
    assert kwargs["target_audience"] == "internal"


def test_admin_team_listing_is_scoped_to_authenticated_tenant():
    client = TestClient(app)
    headers = get_auth_headers(client, "admin", "123")

    response = client.get("/auth/usuarios", headers=headers)

    assert response.status_code == 200
    returned_users = response.json()
    returned_ids = {user["id"] for user in returned_users}
    assert all("token_convite" not in user for user in returned_users)
    assert "u-admin" in returned_ids
    assert "u-outro-tenant" not in returned_ids


@pytest.mark.parametrize(
    "forbidden_cargo",
    ["admin", "superadmin"],
)
def test_team_invite_rejects_privileged_or_unsupported_roles(forbidden_cargo):
    client = TestClient(app)
    headers = get_auth_headers(client, "admin", "123")

    response = client.post(
        "/caixa/funcionarios",
        headers=headers,
        json={
            "nome": "Cargo Inválido",
            "telefone": "81977776666",
            "cargo": forbidden_cargo,
        },
    )

    assert response.status_code == 422


@pytest.mark.parametrize("extra_field", ["senha", "role", "restaurante_id"])
def test_team_invite_rejects_security_sensitive_extra_fields(extra_field):
    client = TestClient(app)
    headers = get_auth_headers(client, "admin", "123")
    payload = {
        "nome": "Campo Proibido",
        "telefone": "81966665555",
        "cargo": "garcom",
        extra_field: "admin" if extra_field != "restaurante_id" else 2,
    }

    response = client.post(
        "/caixa/funcionarios",
        headers=headers,
        json=payload,
    )

    assert response.status_code == 422
    assert any(
        error["type"] == "extra_forbidden"
        and error["loc"][-1] == extra_field
        for error in response.json()["detail"]
    )


def test_direct_password_user_creation_endpoint_is_removed():
    client = TestClient(app)
    headers = get_auth_headers(client, "admin", "123")

    response = client.post(
        "/auth/usuarios",
        headers=headers,
        json={
            "nome": "Admin Paralelo",
            "usuario": "admin-paralelo",
            "senha": "senha-conhecida",
            "role": "admin",
            "restaurante_id": 2,
        },
    )

    assert response.status_code == 405
    with TestingSessionLocal() as db:
        assert (
            db.query(Usuario)
            .filter(Usuario.usuario == "admin-paralelo")
            .count()
            == 0
        )


def test_caixa_can_change_non_admin_team_role_and_action_is_audited():
    client = TestClient(app)
    headers = get_auth_headers(client, "caixa", "123")

    response = client.patch(
        "/auth/usuarios/u-garcom",
        headers=headers,
        json={"cargo": "gerente"},
    )

    assert response.status_code == 200, response.text
    assert response.json()["cargo"] == "gerente"
    with TestingSessionLocal() as db:
        saved = db.get(Usuario, "u-garcom")
        assert saved is not None
        assert saved.cargo == "gerente"
        audit = db.query(ActivityLog).filter(
            ActivityLog.restaurante_id == 1,
            ActivityLog.action == "TEAM_ACCESS_UPDATE",
        ).one()
        assert audit.garcom_id == "u-caixa"
        assert "user_id=u-garcom" in audit.details
        assert "garcom->gerente" in audit.details


def test_team_role_change_cannot_target_another_tenant():
    client = TestClient(app)
    headers = get_auth_headers(client, "admin", "123")

    response = client.patch(
        "/auth/usuarios/u-outro-tenant",
        headers=headers,
        json={"cargo": "gerente"},
    )

    assert response.status_code == 404


def test_team_self_service_cannot_promote_to_admin():
    client = TestClient(app)
    headers = get_auth_headers(client, "admin", "123")

    response = client.patch(
        "/auth/usuarios/u-garcom",
        headers=headers,
        json={"cargo": "admin"},
    )

    assert response.status_code == 422


def test_pending_invite_cannot_be_activated_by_team_admin():
    client = TestClient(app)
    headers = get_auth_headers(client, "admin", "123")

    response = client.patch(
        "/auth/usuarios/u-pendente",
        headers=headers,
        json={"status": "ativo"},
    )

    assert response.status_code == 409
    with TestingSessionLocal() as db:
        assert db.get(Usuario, "u-pendente").status == "pendente_ativacao"


def test_admin_cannot_delete_self():
    client = TestClient(app)
    headers = get_auth_headers(client, "admin", "123")

    response = client.delete("/auth/usuarios/u-admin", headers=headers)

    assert response.status_code == 409
    with TestingSessionLocal() as db:
        assert db.get(Usuario, "u-admin") is not None


def test_admin_cannot_delete_user_from_another_tenant():
    client = TestClient(app)
    headers = get_auth_headers(client, "admin", "123")

    response = client.delete("/auth/usuarios/u-outro-tenant", headers=headers)

    assert response.status_code == 404
    tenant_token = current_restaurante_id.set(2)
    try:
        with TestingSessionLocal() as db:
            assert db.get(Usuario, "u-outro-tenant") is not None
    finally:
        current_restaurante_id.reset(tenant_token)


def test_team_deactivation_preserves_identity_revokes_session_and_audits(monkeypatch):
    events = []

    async def capture_broadcast(message, *args, **kwargs):
        events.append((message, args, kwargs))

    monkeypatch.setattr(auth_route.manager, "broadcast", capture_broadcast)
    client = TestClient(app)
    employee_headers = get_auth_headers(client, "garcom", "123")
    headers = get_auth_headers(client, "admin", "123")

    response = client.delete("/auth/usuarios/u-garcom", headers=headers)

    assert response.status_code == 204, response.text
    with TestingSessionLocal() as db:
        saved = db.get(Usuario, "u-garcom")
        assert saved is not None
        assert saved.status == "inativo"
        audit = db.query(ActivityLog).filter(
            ActivityLog.restaurante_id == 1,
            ActivityLog.action == "TEAM_ACCESS_DEACTIVATE",
        ).one()
        assert audit.garcom_id == "u-admin"
        assert "user_id=u-garcom" in audit.details
    revoked = client.get("/auth/usuarios", headers=employee_headers)
    assert revoked.status_code in {401, 403}
    assert len(events) == 1
    message, _, kwargs = events[0]
    assert message["event"] == "team_updated"
    assert message["detail"]["action"] == "deactivated"
    assert message["detail"]["user_id"] == "u-garcom"
    assert kwargs["restaurante_id"] == 1
    assert kwargs["target_audience"] == "internal"


def test_configuracoes_requires_authentication_and_does_not_provision():
    client = TestClient(app)

    response = client.get("/caixa/configuracoes?restaurante_id=3")

    assert response.status_code == 401
    with TestingSessionLocal() as db:
        assert (
            db.query(ConfiguracaoRestaurante)
            .filter(ConfiguracaoRestaurante.restaurante_id == 3)
            .count()
            == 0
        )


def test_configuracoes_cannot_be_redirected_to_another_tenant(monkeypatch):
    from app.config import settings

    monkeypatch.setattr(settings, "KOMA_TEST_PREMIUM_RESTAURANTE_IDS", "1")
    client = TestClient(app)
    headers = get_auth_headers(client, "admin", "123")

    response = client.get(
        "/caixa/configuracoes?restaurante_id=2",
        headers=headers,
    )

    assert response.status_code == 200
    assert response.json()["id"] == 301
    assert response.json()["restaurante_id"] == 1
    assert response.json()["nicho"] == "hamburgueria"
    assert response.json()["taxa_servico_padrao"] == 10.0
    assert response.json()["plano"] == "bistro"
    assert response.json()["plano_efetivo"] == "premium"
    assert response.json()["plano_modo_teste"] is True


def test_configuracoes_missing_returns_404_without_writing():
    client = TestClient(app)
    headers = get_auth_headers(client, "sem-config", "123")

    response = client.get("/caixa/configuracoes", headers=headers)

    assert response.status_code == 404
    assert response.json()["detail"] == (
        "Configurações do restaurante ainda não foram provisionadas."
    )
    with TestingSessionLocal() as db:
        assert (
            db.query(ConfiguracaoRestaurante)
            .filter(ConfiguracaoRestaurante.restaurante_id == 3)
            .count()
            == 0
        )


def test_tenant_cannot_change_its_plan_through_configuration_payload():
    client = TestClient(app)
    headers = get_auth_headers(client, "admin", "123")

    response = client.put(
        "/caixa/configuracoes",
        headers=headers,
        json={"plano": "premium"},
    )

    assert response.status_code == 422
    assert any(
        error["type"] == "extra_forbidden"
        and error["loc"][-1] == "plano"
        for error in response.json()["detail"]
    )
    with TestingSessionLocal() as db:
        assert db.get(Restaurante, 1).plano == "bistro"


def test_tenant_plan_update_endpoint_is_not_exposed():
    client = TestClient(app)
    headers = get_auth_headers(client, "admin", "123")

    response = client.put(
        "/caixa/plano",
        headers=headers,
        json={"plano": "premium"},
    )

    assert response.status_code == 404
    with TestingSessionLocal() as db:
        assert db.get(Restaurante, 1).plano == "bistro"


def test_valid_configuration_update_preserves_subscription_plan():
    client = TestClient(app)
    headers = get_auth_headers(client, "admin", "123")

    response = client.put(
        "/caixa/configuracoes",
        headers=headers,
        json={"taxa_servico_ativa": False},
    )

    assert response.status_code == 200
    assert response.json()["taxa_servico_ativa"] is False
    with TestingSessionLocal() as db:
        assert db.get(Restaurante, 1).plano == "bistro"


def test_legacy_invite_accepts_email_and_reports_resend_queue_state(monkeypatch):
    from app.services import signup_notifications
    client = TestClient(app)
    headers = get_auth_headers(client, 'admin', '123')
    created = client.post('/caixa/funcionarios', headers=headers,
                          json={'nome': 'Email Invite', 'telefone': '81999998877', 'cargo': 'cozinha'})
    assert created.status_code == 201
    user_id = created.json()['id']
    assert created.json()['convite_agendado'] is False
    url = f'/auth/usuarios/{user_id}/reenviar-convite'
    assert client.post(url, headers=headers).status_code == 400
    assert client.post(url, headers=headers, json={'email': 'invalid'}).status_code == 422
    assert client.post(url, headers=headers, json={'email': 'team@example.test'}).status_code == 200
    def member():
        return next(user for user in client.get('/caixa/funcionarios', headers=headers).json() if user['id'] == user_id)
    assert member()['convite_email_status'] == 'na_fila'
    with TestingSessionLocal() as db:
        row = db.query(SignupNotification).one()
        delivery_key = row.id
        import json
        payload = json.loads(decrypt_field(row.payload_encrypted))
        assert payload['recipient'] == 'team@example.test'
        from types import SimpleNamespace
        calls = []
        monkeypatch.setattr(signup_notifications.settings, 'RESEND_API_KEY', 'local-test-only')
        monkeypatch.setattr(signup_notifications.settings, 'EMAIL_FROM', 'Koma <test@example.test>')
        monkeypatch.setattr(signup_notifications.httpx, 'post', lambda url, **kwargs: calls.append((url, kwargs)) or SimpleNamespace(is_success=True))
        signup_notifications._deliver(payload, delivery_key)
        assert calls[0][0] == 'https://api.resend.com/emails'
        assert calls[0][1]['headers']['Idempotency-Key'] == delivery_key
        assert calls[0][1]['json']['to'] == ['team@example.test']
        row.status = 'sent'
        row.payload_encrypted = ''
        db.commit()
    assert member()['convite_email_status'] == 'enviado'
    assert client.post(url, headers=headers).status_code == 200
    with TestingSessionLocal() as db:
        row = db.query(SignupNotification).filter(SignupNotification.id != delivery_key).one()
        row.last_error = 'email_provider_rejected'
        db.commit()
    assert member()['convite_email_status'] == 'falhou'


def test_waiter_item_cancellation_enforces_last_item_rule_idempotency_and_payment_guards():
    """
    Homologação operacional do cancelamento de item pelo garçom:
    - Cancela 1 de N itens ativos (200 OK), estorna estoque e grava auditoria no tenant.
    - Repetir cancelamento de item já cancelado é idempotente (200 OK).
    - Rejeita cancelamento do único item ativo restante da comanda (400 Bad Request).
    - Rejeita cancelamento em comanda com pagamento ativo ou comanda fechada (409 Conflict).
    - Isola tenant contra acesso cruzado (404 Not Found).
    """
    from app.models import Mesa, Pagamento

    with TestingSessionLocal() as db:
        db.add(Mesa(id=2, restaurante_id=1, nome="Mesa 02", capacidade=4))
        db.add(Categoria(id="cat-d8", restaurante_id=1, nome="Burgers", destino_impressao="COZINHA"))
        db.add(Produto(
            id="prod-d8-bacon",
            restaurante_id=1,
            nome="D8 Bacon",
            preco=29.90,
            categoria_id="cat-d8",
            ativo=True,
        ))
        comanda = Comanda(
            id="cmd-d8-mesa2",
            restaurante_id=1,
            mesa_id=2,
            garcom_id="u-garcom",
            tipo="Consumo no Local",
            numero_pedido=122,
            fechada=False,
            valor_pago=0.0,
        )
        db.add(comanda)
        lanc = Lancamento(id="lanc-122-a", restaurante_id=1, comanda_id="cmd-d8-mesa2", garcom_id="u-garcom", origem="garcom")
        db.add(lanc)
        db.add_all([
            Item(
                id="item-d8-1",
                restaurante_id=1,
                comanda_id="cmd-d8-mesa2",
                lancamento_id="lanc-122-a",
                produto_id="prod-d8-bacon",
                preco_unit=29.90,
                status="preparando",
                pago=False,
            ),
            Item(
                id="item-d8-2",
                restaurante_id=1,
                comanda_id="cmd-d8-mesa2",
                lancamento_id="lanc-122-a",
                produto_id="prod-d8-bacon",
                preco_unit=29.90,
                status="preparando",
                pago=False,
            ),
        ])
        db.commit()

    client = TestClient(app)
    garcom_headers = get_auth_headers(client, "garcom", "123")
    other_tenant_headers = get_auth_headers(client, "outro-tenant", "123")

    # 1. Cross-tenant isolation: mesmo com perm_garcom_cancelar habilitada no tenant 2, não enxerga nem cancela item do tenant 1
    t2_token = current_restaurante_id.set(2)
    try:
        with TestingSessionLocal() as db:
            cfg2 = db.get(ConfiguracaoRestaurante, 302)
            cfg2.perm_garcom_cancelar = True
            db.commit()
    finally:
        current_restaurante_id.reset(t2_token)

    cross_resp = client.put("/comandas/itens/item-d8-1/cancelar", headers=other_tenant_headers)
    assert cross_resp.status_code == 404

    # 2. Com permissão desabilitada no Caixa, garçom recebe 403
    with TestingSessionLocal() as db:
        cfg = db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=1).one()
        cfg.perm_garcom_cancelar = False
        db.commit()

    denied_resp = client.put("/comandas/itens/item-d8-1/cancelar", headers=garcom_headers)
    assert denied_resp.status_code == 403

    # Reabilita permissão no Caixa
    with TestingSessionLocal() as db:
        cfg = db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=1).one()
        cfg.perm_garcom_cancelar = True
        db.commit()

    # 3. Cancelar 1 de 2 itens ativos funciona (200 OK) e grava auditoria no tenant
    ok_resp = client.put("/comandas/itens/item-d8-1/cancelar", headers=garcom_headers)
    assert ok_resp.status_code == 200, ok_resp.text
    assert ok_resp.json()["status"] == "cancelado"

    with TestingSessionLocal() as db:
        audit = db.query(ActivityLog).filter(
            ActivityLog.restaurante_id == 1,
            ActivityLog.action == "CANCEL_ITEM",
        ).one()
        assert "item-d8-1" in audit.details

    # 4. Repetir o cancelamento do mesmo item já cancelado é idempotente (200 OK sem duplicar auditoria)
    repeat_resp = client.put("/comandas/itens/item-d8-1/cancelar", headers=garcom_headers)
    assert repeat_resp.status_code == 200
    with TestingSessionLocal() as db:
        assert db.query(ActivityLog).filter(
            ActivityLog.restaurante_id == 1,
            ActivityLog.action == "CANCEL_ITEM",
        ).count() == 1

    # 5. Tentar cancelar o único item ativo restante da comanda retorna 400 Bad Request
    last_resp = client.put("/comandas/itens/item-d8-2/cancelar", headers=garcom_headers)
    assert last_resp.status_code == 400
    assert "único item ativo restante da comanda" in last_resp.json()["detail"]

    with TestingSessionLocal() as db:
        item2 = db.get(Item, "item-d8-2")
        assert item2.status == "preparando"

        # Adiciona um terceiro item ativo mas registra pagamento parcial na comanda
        db.add(Item(
            id="item-d8-3",
            restaurante_id=1,
            comanda_id="cmd-d8-mesa2",
            lancamento_id="lanc-122-a",
            produto_id="prod-d8-bacon",
            preco_unit=29.90,
            status="preparando",
            pago=False,
        ))
        cmd = db.get(Comanda, "cmd-d8-mesa2")
        cmd.valor_pago = 15.0
        db.commit()

    # 6. Comanda com pagamento registrado bloqueia cancelamento direto pelo garçom (409 Conflict)
    paid_check_resp = client.put("/comandas/itens/item-d8-2/cancelar", headers=garcom_headers)
    assert paid_check_resp.status_code == 409
    assert "pagamento registrado" in paid_check_resp.json()["detail"].lower()


def test_waiter_can_deliver_ready_item_but_cannot_force_kitchen_or_invalid_status():
    """
    Garçom pode marcar um item 'pronto' como 'entregue' (botão Servir no App do Garçom),
    mas não pode marcar item 'preparando' como 'entregue' (409) nem alterar para 'pronto' (403).
    """
    from app.models import Mesa

    with TestingSessionLocal() as db:
        db.merge(Mesa(id=4, restaurante_id=1, nome="Mesa 04", capacidade=4))
        db.merge(Categoria(id="cat-serve", restaurante_id=1, nome="Pratos", destino_impressao="COZINHA"))
        db.merge(Produto(
            id="prod-serve",
            restaurante_id=1,
            nome="Executivo",
            preco=42.0,
            categoria_id="cat-serve",
            ativo=True,
        ))
        db.add(Comanda(
            id="cmd-serve-4",
            restaurante_id=1,
            mesa_id=4,
            garcom_id="u-garcom",
            tipo="Consumo no Local",
            numero_pedido=44,
            fechada=False,
        ))
        db.add(Lancamento(id="lanc-serve-4", restaurante_id=1, comanda_id="cmd-serve-4", garcom_id="u-garcom", origem="garcom"))
        db.add_all([
            Item(
                id="item-prep-4",
                restaurante_id=1,
                comanda_id="cmd-serve-4",
                lancamento_id="lanc-serve-4",
                produto_id="prod-serve",
                preco_unit=42.0,
                status="preparando",
                pago=False,
            ),
            Item(
                id="item-ready-4",
                restaurante_id=1,
                comanda_id="cmd-serve-4",
                lancamento_id="lanc-serve-4",
                produto_id="prod-serve",
                preco_unit=42.0,
                status="pronto",
                pago=False,
            ),
        ])
        db.commit()

    client = TestClient(app)
    garcom_headers = get_auth_headers(client, "garcom", "123")
    other_tenant_headers = get_auth_headers(client, "outro-tenant", "123")

    # Garçom não pode mudar status para 'pronto' (papel da cozinha/caixa/gerente)
    forbid_resp = client.put("/comandas/itens/item-prep-4/status?status=pronto", headers=garcom_headers)
    assert forbid_resp.status_code == 403

    # Garçom não pode servir item ainda em preparo
    conflict_resp = client.put("/comandas/itens/item-prep-4/status?status=entregue", headers=garcom_headers)
    assert conflict_resp.status_code == 409

    # Outro tenant não pode servir item deste restaurante
    cross_resp = client.put("/comandas/itens/item-ready-4/status?status=entregue", headers=other_tenant_headers)
    assert cross_resp.status_code == 404

    # Garçom pode servir item pronto
    deliver_resp = client.put("/comandas/itens/item-ready-4/status?status=entregue", headers=garcom_headers)
    assert deliver_resp.status_code == 200
    assert deliver_resp.json()["status"] == "entregue"


def test_waiter_item_edit_and_check_closing_financial_and_lifecycle_guards():
    """
    Auditoria B, E e H — Edição de item e fechamento de comanda pelo garçom:
    - Garçom com perm_garcom_editar=True edita observação e cliente enquanto item está 'preparando'.
    - Quando item avança para 'pronto' (ou 'entregue'), tentar alterar 'observacao' retorna 409 Conflict,
      mas enviar apenas 'cliente_nome' ou 'quantidade_adicional' funciona (200 OK).
    - Garçom não pode fechar comanda com saldo devedor em aberto (400 Bad Request), mesmo com perm_garcom_fechar=True.
    - Quando o saldo é integralmente pago, garçom com perm_garcom_fechar=True fecha a comanda (200 OK).
    """
    from app.models import Mesa

    with TestingSessionLocal() as db:
        db.merge(Mesa(id=6, restaurante_id=1, nome="Mesa 06", capacidade=4))
        db.merge(Categoria(id="cat-edit", restaurante_id=1, nome="Lanches", destino_impressao="COZINHA"))
        db.merge(Produto(
            id="prod-edit",
            restaurante_id=1,
            nome="D8 Smash",
            preco=30.0,
            categoria_id="cat-edit",
            ativo=True,
        ))
        db.add(Comanda(
            id="cmd-edit-6",
            restaurante_id=1,
            mesa_id=6,
            garcom_id="u-garcom",
            tipo="Consumo no Local",
            numero_pedido=66,
            fechada=False,
            valor_pago=0.0,
        ))
        db.add(Lancamento(id="lanc-edit-6", restaurante_id=1, comanda_id="cmd-edit-6", garcom_id="u-garcom", origem="garcom"))
        db.add(Item(
            id="item-edit-6",
            restaurante_id=1,
            comanda_id="cmd-edit-6",
            lancamento_id="lanc-edit-6",
            produto_id="prod-edit",
            preco_unit=30.0,
            observacao="Com picles",
            cliente_nome="Consumo Geral",
            status="preparando",
            pago=False,
        ))
        cfg = db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=1).one()
        cfg.perm_garcom_editar = True
        cfg.perm_garcom_fechar = True
        db.commit()

    client = TestClient(app)
    garcom_headers = get_auth_headers(client, "garcom", "123")
    admin_headers = get_auth_headers(client, "admin", "123")

    # 1. Enquanto está 'preparando', garçom consegue editar observação e cliente
    prep_edit = client.put(
        "/comandas/itens/item-edit-6",
        headers=garcom_headers,
        json={"observacao": "Sem picles, bem passado", "cliente_nome": "Carlos"},
    )
    assert prep_edit.status_code == 200, prep_edit.text
    assert prep_edit.json()["observacao"] == "Sem picles, bem passado"
    assert prep_edit.json()["cliente_nome"] == "Carlos"

    # 2. Cozinha/Caixa marca item como 'pronto'
    ready_resp = client.put("/comandas/itens/item-edit-6/status?status=pronto", headers=admin_headers)
    assert ready_resp.status_code == 200

    # 3. Tentar alterar 'observacao' de item 'pronto' retorna 409 Conflict
    obs_conflict = client.put(
        "/comandas/itens/item-edit-6",
        headers=garcom_headers,
        json={"observacao": "Tentativa tardia", "cliente_nome": "Carlos"},
    )
    assert obs_conflict.status_code == 409

    # 4. Atualizar apenas 'cliente_nome' (sem enviar 'observacao') de item 'pronto' funciona (200 OK)
    client_only_edit = client.put(
        "/comandas/itens/item-edit-6",
        headers=garcom_headers,
        json={"cliente_nome": "Carlos Silva"},
    )
    assert client_only_edit.status_code == 200, client_only_edit.text
    assert client_only_edit.json()["cliente_nome"] == "Carlos Silva"

    # 5. Garçom solicita conta (pedir-conta)
    bill_resp = client.put("/comandas/cmd-edit-6/pedir-conta", headers=garcom_headers)
    assert bill_resp.status_code == 200
    assert bill_resp.json()["status_comanda"] == "aguardando_pagamento"

    # 6. Mesmo com perm_garcom_fechar=True, garçom não pode fechar comanda com saldo em aberto (400)
    unpaid_close = client.put("/comandas/cmd-edit-6/fechar", headers=garcom_headers)
    assert unpaid_close.status_code == 400
    assert "saldo em aberto" in unpaid_close.json()["detail"].lower()

    # 7. Nem forçar fechamento de comanda isolada com saldo em aberto
    force_close = client.put("/comandas/cmd-edit-6/fechar?force=true", headers=garcom_headers)
    assert force_close.status_code in (403, 409)

    # 8. Após quitação do saldo, fechamento é permitido quando perm_garcom_fechar=True
    with TestingSessionLocal() as db:
        cmd = db.get(Comanda, "cmd-edit-6")
        cmd.valor_pago = 30.0
        db.commit()

    paid_close = client.put("/comandas/cmd-edit-6/fechar", headers=garcom_headers)
    assert paid_close.status_code == 200
    assert paid_close.json()["fechada"] is True

    # 9. Editar item de comanda já fechada retorna 400
    closed_edit = client.put(
        "/comandas/itens/item-edit-6",
        headers=garcom_headers,
        json={"cliente_nome": "Outro Nome"},
    )
    assert closed_edit.status_code == 400


def test_waiter_batch_item_transfer_atomicity_and_financial_guards():
    """
    Homologação P1 — Transferência atômica de itens em lote (/comandas/itens/transferir-lote/{nova_mesa_id}):
    - Bloqueia garçom quando perm_garcom_transferir_item=False (403 Forbidden).
    - Isola tenant contra transferência cruzada (404 Not Found).
    - Se um dos itens do lote for inválido/inexistente (404) ou cancelado/pago/comanda com pagamento (409),
      NENHUM item do lote é transferido (rollback transacional completo).
    - Transfere múltiplos itens de forma atômica para mesa livre ou ocupada, mantendo contagens,
      totais e vínculo da comanda de origem íntegros.
    """
    from app.models import Mesa

    with TestingSessionLocal() as db:
        db.merge(Mesa(id=10, restaurante_id=1, nome="Mesa 10", capacidade=4))
        db.merge(Mesa(id=11, restaurante_id=1, nome="Mesa 11", capacidade=4))
        db.merge(Mesa(id=12, restaurante_id=1, nome="Mesa 12", capacidade=4))
        db.merge(Categoria(id="cat-xfer", restaurante_id=1, nome="Pratos", destino_impressao="COZINHA"))
        db.merge(Produto(
            id="prod-xfer",
            restaurante_id=1,
            nome="Filé Mignon",
            preco=55.0,
            categoria_id="cat-xfer",
            ativo=True,
        ))
        db.add(Comanda(
            id="cmd-xfer-src",
            restaurante_id=1,
            mesa_id=10,
            garcom_id="u-garcom",
            tipo="Consumo no Local",
            numero_pedido=110,
            fechada=False,
            valor_pago=0.0,
        ))
        db.add(Lancamento(id="lanc-xfer-src", restaurante_id=1, comanda_id="cmd-xfer-src", garcom_id="u-garcom", origem="garcom"))
        db.add_all([
            Item(
                id="item-xfer-1",
                restaurante_id=1,
                comanda_id="cmd-xfer-src",
                lancamento_id="lanc-xfer-src",
                produto_id="prod-xfer",
                preco_unit=55.0,
                status="preparando",
                pago=False,
            ),
            Item(
                id="item-xfer-2",
                restaurante_id=1,
                comanda_id="cmd-xfer-src",
                lancamento_id="lanc-xfer-src",
                produto_id="prod-xfer",
                preco_unit=55.0,
                status="pronto",
                pago=False,
            ),
            Item(
                id="item-xfer-3",
                restaurante_id=1,
                comanda_id="cmd-xfer-src",
                lancamento_id="lanc-xfer-src",
                produto_id="prod-xfer",
                preco_unit=55.0,
                status="preparando",
                pago=False,
            ),
        ])
        cfg = db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=1).one()
        cfg.perm_garcom_transferir_item = False
        db.commit()

    client = TestClient(app)
    garcom_headers = get_auth_headers(client, "garcom", "123")
    other_tenant_headers = get_auth_headers(client, "outro-tenant", "123")

    # 1. Permissão revogada bloqueia transferência em lote (403)
    denied = client.post(
        "/comandas/itens/transferir-lote/11",
        headers=garcom_headers,
        json={"item_ids": ["item-xfer-1", "item-xfer-2"]},
    )
    assert denied.status_code == 403

    # Habilita permissão no tenant 1 e tenant 2
    with TestingSessionLocal() as db:
        cfg = db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=1).one()
        cfg.perm_garcom_transferir_item = True
        db.commit()
    t2_token = current_restaurante_id.set(2)
    try:
        with TestingSessionLocal() as db:
            cfg2 = db.get(ConfiguracaoRestaurante, 302)
            cfg2.perm_garcom_transferir_item = True
            db.commit()
    finally:
        current_restaurante_id.reset(t2_token)

    # 2. Isolamento multi-tenant: outro restaurante não consegue transferir itens do tenant 1 (404)
    cross_tenant = client.post(
        "/comandas/itens/transferir-lote/11",
        headers=other_tenant_headers,
        json={"item_ids": ["item-xfer-1"]},
    )
    assert cross_tenant.status_code == 404

    # 3. Atomicidade contra item inexistente no lote: item-xfer-1 NÃO pode ser movido se o segundo item não existir
    missing_batch = client.post(
        "/comandas/itens/transferir-lote/11",
        headers=garcom_headers,
        json={"item_ids": ["item-xfer-1", "item-inexistente"]},
    )
    assert missing_batch.status_code == 404
    with TestingSessionLocal() as db:
        assert db.get(Item, "item-xfer-1").comanda_id == "cmd-xfer-src"

    # 4. Atomicidade contra item pago no lote: se item-xfer-2 estiver pago, nem item-xfer-1 nem item-xfer-2 são movidos (409)
    with TestingSessionLocal() as db:
        it2 = db.get(Item, "item-xfer-2")
        it2.pago = True
        db.commit()

    paid_item_batch = client.post(
        "/comandas/itens/transferir-lote/11",
        headers=garcom_headers,
        json={"item_ids": ["item-xfer-1", "item-xfer-2"]},
    )
    assert paid_item_batch.status_code == 409
    assert "itens pagos" in paid_item_batch.json()["detail"].lower()
    with TestingSessionLocal() as db:
        assert db.get(Item, "item-xfer-1").comanda_id == "cmd-xfer-src"
        assert db.get(Item, "item-xfer-2").comanda_id == "cmd-xfer-src"
        db.get(Item, "item-xfer-2").pago = False
        db.get(Comanda, "cmd-xfer-src").valor_pago = 10.0
        db.commit()

    # 5. Comanda com pagamento registrado bloqueia transferência parcial (409)
    paid_check_batch = client.post(
        "/comandas/itens/transferir-lote/11",
        headers=garcom_headers,
        json={"item_ids": ["item-xfer-1"]},
    )
    assert paid_check_batch.status_code == 409
    assert "pagamento registrado" in paid_check_batch.json()["detail"].lower()
    with TestingSessionLocal() as db:
        db.get(Comanda, "cmd-xfer-src").valor_pago = 0.0
        db.commit()

    # 6. Transferência atômica de 2 itens para mesa livre (Mesa 11) move ambos na mesma transação e mantém 1 item na Mesa 10
    ok_batch = client.post(
        "/comandas/itens/transferir-lote/11",
        headers=garcom_headers,
        json={"item_ids": ["item-xfer-1", "item-xfer-2"]},
    )
    assert ok_batch.status_code == 200, ok_batch.text
    moved_payload = ok_batch.json()
    assert {row["id"] for row in moved_payload} == {"item-xfer-1", "item-xfer-2"}

    with TestingSessionLocal() as db:
        it1 = db.get(Item, "item-xfer-1")
        it2 = db.get(Item, "item-xfer-2")
        it3 = db.get(Item, "item-xfer-3")
        src_cmd = db.get(Comanda, "cmd-xfer-src")
        assert it1.comanda_id == it2.comanda_id
        assert it1.comanda_id != "cmd-xfer-src"
        assert it1.comanda.mesa_id == 11
        assert it3.comanda_id == "cmd-xfer-src"
        assert src_cmd.fechada is False

    # 7. Transferência de item restante para mesa já ocupada (Mesa 11) incorpora na comanda aberta do destino e fecha a origem vazia
    ok_occupied = client.post(
        "/comandas/itens/transferir-lote/11",
        headers=garcom_headers,
        json={"item_ids": ["item-xfer-3"]},
    )
    assert ok_occupied.status_code == 200, ok_occupied.text
    with TestingSessionLocal() as db:
        it3 = db.get(Item, "item-xfer-3")
        src_cmd = db.get(Comanda, "cmd-xfer-src")
        assert it3.comanda.mesa_id == 11
        assert src_cmd.fechada is True




def test_kitchen_http_role_cannot_dispatch_deliver_cancel_or_modify_fulfillment():
    """A kitchen login confirms cooking only; the API protects fulfillment even without UI."""
    from types import SimpleNamespace
    from app.security import get_current_user

    kitchen = SimpleNamespace(
        id="kitchen-session-fixture", restaurante_id=1,
        status="ativo", role="cozinha", cargo="cozinha",
    )
    app.dependency_overrides[get_current_user] = lambda: kitchen
    try:
        client = TestClient(app)
        assert client.get("/comandas/motoboys/lista").status_code == 403
        for method, path, body in (
            ("put", "/comandas/kds-check/delivery/status?status_novo=finalizado", None),
            ("put", "/comandas/kds-check/delivery/entregador", {"motoboy_id": 1}),
            ("post", "/comandas/kds-check/delivery/entregador/reassign", {"motoboy_id": 1, "motivo": "teste"}),
            ("post", "/comandas/kds-check/delivery/despachar", {"motoboy_id": 1}),
        ):
            response = client.request(method, path, json=body)
            assert response.status_code == 403, (method, path, response.status_code)

        with TestingSessionLocal() as db:
            db.add(Categoria(id="kds-category", restaurante_id=1, nome="Cozinha", destino_impressao="COZINHA"))
            db.add(Produto(
                id="kds-product", restaurante_id=1, nome="Produto preparo",
                preco=15.0, categoria_id="kds-category", ativo=True,
            ))
            db.add(Comanda(
                id="kds-check", restaurante_id=1, mesa_id=0,
                garcom_id="u-admin", tipo="Retirada", delivery_status="producao",
                numero_pedido=88, fechada=False,
            ))
            db.add(Lancamento(
                id="kds-launch", restaurante_id=1, comanda_id="kds-check",
                garcom_id="u-admin", origem="caixa",
            ))
            for item_id in ("kds-first", "kds-second"):
                db.add(Item(
                    id=item_id, restaurante_id=1, comanda_id="kds-check",
                    lancamento_id="kds-launch", produto_id="kds-product",
                    preco_unit=15.0, status="preparando", pago=False,
                ))
            db.commit()

        for requested_status in ("entregue", "cancelado", "preparando"):
            response = client.put(
                f"/comandas/itens/kds-first/status?status={requested_status}",
            )
            assert response.status_code == 403, (requested_status, response.status_code)

        with TestingSessionLocal() as db:
            assert db.query(Item).filter(Item.id == "kds-first").one().status == "preparando"

        for _ in range(2):  # The second ACK is an idempotent replay.
            response = client.put(
                "/comandas/itens/kds-first/status?status=pronto&avancar_pedido=true",
            )
            assert response.status_code == 200, response.text
            assert response.json()["status"] == "pronto"

        with TestingSessionLocal() as db:
            assert db.query(Item).filter(Item.id == "kds-first").one().status == "pronto"
            assert db.query(Item).filter(Item.id == "kds-second").one().status == "preparando"
            assert db.query(Comanda).filter(Comanda.id == "kds-check").one().delivery_status == "producao"

        # A stale kitchen snapshot must not reopen production on orders already
        # cancelled, dispatched or finished by Caixa/Entregas.
        for terminal_status in ("recusado", "transito", "finalizado"):
            with TestingSessionLocal() as db:
                db.get(Comanda, "kds-check").delivery_status = terminal_status
                db.commit()
            single = client.put(
                "/comandas/itens/kds-second/status?status=pronto&avancar_pedido=true",
            )
            batch = client.put(
                "/comandas/kds/itens/prontos",
                json={"item_ids": ["kds-second"]},
            )
            assert single.status_code == 409, (terminal_status, single.status_code)
            assert batch.status_code == 409, (terminal_status, batch.status_code)
            with TestingSessionLocal() as db:
                assert db.get(Item, "kds-second").status == "preparando"
    finally:
        app.dependency_overrides.pop(get_current_user, None)


def _seed_cashier_item_correction(payment_status=None):
    from app.models import Motoboy
    with TestingSessionLocal() as db:
        db.add(Categoria(id='cash-correction-cat', restaurante_id=1, nome='Pratos'))
        db.add(Produto(id='cash-correction-product', restaurante_id=1, nome='Prato teste', preco=20, categoria_id='cash-correction-cat'))
        db.add(Motoboy(id=71, restaurante_id=1, nome='Entregador teste', telefone='11900000000'))
        db.add(Comanda(id='cash-correction', restaurante_id=1, garcom_id='u-caixa', tipo='Entrega', numero_pedido=170,
            delivery_status='pronto', motoboy_id=71, fechada=False, valor_pago=0, online_payment_status=payment_status))
        db.add(Lancamento(id='cash-correction-launch', restaurante_id=1, comanda_id='cash-correction', garcom_id='u-caixa', origem='caixa'))
        db.add_all([Item(id=f'cash-correction-{i}', restaurante_id=1, comanda_id='cash-correction',
            lancamento_id='cash-correction-launch', produto_id='cash-correction-product', preco_unit=20,
            status='pronto', pago=False) for i in (1, 2)])
        db.commit()


@pytest.mark.parametrize('payment_status', ['pending', 'pending_released', 'approved'])
def test_cashier_cannot_correct_items_with_an_online_charge(payment_status):
    _seed_cashier_item_correction(payment_status)
    client = TestClient(app)
    response = client.put('/comandas/itens/cash-correction-1/cancelar', headers=get_auth_headers(client, 'caixa', '123'))
    assert response.status_code == 409, response.text
    with TestingSessionLocal() as db:
        assert db.get(Item, 'cash-correction-1').status == 'pronto'
        assert db.query(ActivityLog).filter_by(action='CANCEL_ITEM').count() == 0


def test_cashier_item_correction_preserves_lifecycle_and_refreshes_affected_consumers_once():
    from unittest.mock import patch, AsyncMock
    _seed_cashier_item_correction()
    client = TestClient(app)
    headers = get_auth_headers(client, 'caixa', '123')
    with patch('app.services.courier_realtime.queue_courier_refresh') as courier, patch('app.services.order_chat_service.queue_order_tracking_refresh') as tracking, patch('app.routes.orders_core.manager.broadcast', new_callable=AsyncMock) as broadcast:
        response = client.put('/comandas/itens/cash-correction-1/cancelar', headers=headers, json={'client_request_id': 'cancel-test-origin'})
        assert response.status_code == 200, response.text
        assert response.json()['status'] == 'cancelado'
        assert courier.call_args.args[1:] == (1, 71)
        assert tracking.call_args.args[1:] == (1, 'cash-correction')
        repeated = client.put('/comandas/itens/cash-correction-1/cancelar', headers=headers)
        assert repeated.status_code == 200
        broadcast.assert_awaited_once()
        assert broadcast.call_args.args == ({'event': 'tables_updated', 'detail': {'type': 'item_cancelled', 'comanda_id': 'cash-correction', 'client_request_id': 'cancel-test-origin'}}, 1)
        courier.assert_called_once()
        tracking.assert_called_once()
    with TestingSessionLocal() as db:
        assert db.get(Comanda, 'cash-correction').delivery_status == 'pronto'
        assert db.get(Item, 'cash-correction-2').status == 'pronto'
        assert db.query(ActivityLog).filter_by(action='CANCEL_ITEM').count() == 1


def test_cashier_item_correction_rolls_back_when_tracking_cannot_be_queued():
    from unittest.mock import patch
    _seed_cashier_item_correction()
    client = TestClient(app)
    headers = get_auth_headers(client, 'caixa', '123')
    with patch('app.services.order_chat_service.queue_order_tracking_refresh', side_effect=RuntimeError('tracking unavailable')):
        response = client.put('/comandas/itens/cash-correction-1/cancelar', headers=headers)
        assert response.status_code == 500
    with TestingSessionLocal() as db:
        assert db.get(Item, 'cash-correction-1').status == 'pronto'
        assert db.query(ActivityLog).filter_by(action='CANCEL_ITEM').count() == 0
