import io
import pytest
from unittest.mock import patch, AsyncMock
from fastapi.testclient import TestClient
from app.main import app
from app.database import engine, Base, SessionLocal, current_restaurante_id
from app.routes.auth import create_access_token
from app.models import CaixaTurno, ConfiguracaoRestaurante, Restaurante, Usuario

client = TestClient(app)

from PIL import Image

_image = io.BytesIO()
Image.new('RGBA', (8, 8), (10, 20, 30, 96)).save(_image, format='PNG')
VALID_PNG_BYTES = _image.getvalue()


@pytest.fixture(autouse=True)
def test_setup():
    from app.config import settings
    settings.SUPABASE_URL = "https://iiowhekvahxiepwcdidm.supabase.co"
    settings.SUPABASE_SERVICE_ROLE_KEY = "test_service_role_key_12345"
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    token_var = current_restaurante_id.set(999)
    try:
        # Create test restaurant 999
        rest = db.query(Restaurante).filter(Restaurante.id == 999).first()
        if not rest:
            rest = Restaurante(
                id=999,
                nome="Restaurante Teste 999",
                plano="bistro",
                slug="sistema-gourmet-bistro",
            )
            db.add(rest)
            db.commit()
        elif rest.slug != "sistema-gourmet-bistro":
            rest.slug = "sistema-gourmet-bistro"
            db.commit()

        # A suíte completa compartilha SQLite entre módulos. Torne explícita a
        # configuração necessária aos pedidos públicos para que outro teste não
        # deixe pedido mínimo/política de entrega incompatíveis neste tenant.
        config = db.query(ConfiguracaoRestaurante).filter(
            ConfiguracaoRestaurante.restaurante_id == 999
        ).first()
        if config is None:
            config = ConfiguracaoRestaurante(
                restaurante_id=999,
                delivery_ativo=True,
                tipos_pedido_ativos=["consumo_local", "retirada", "delivery"],
                pedido_minimo=0.0,
                tipo_taxa_entrega="fixa",
                taxa_entrega_fixa=5.0,
            )
            db.add(config)
        else:
            config.delivery_ativo = True
            config.tipos_pedido_ativos = ["consumo_local", "retirada", "delivery"]
            config.pedido_minimo = 0.0
            config.tipo_taxa_entrega = "fixa"
            config.taxa_entrega_fixa = 5.0
        db.commit()

        other_rest = db.query(Restaurante).filter(Restaurante.id == 998).first()
        if not other_rest:
            other_rest = Restaurante(
                id=998,
                nome="Restaurante Isolado 998",
                plano="bistro",
                slug="restaurante-isolado-998",
            )
            db.add(other_rest)
        else:
            other_rest.nome = "Restaurante Isolado 998"
            other_rest.slug = "restaurante-isolado-998"

        # Create test user for tenant 999
        user = db.query(Usuario).filter(Usuario.email == "test999@koma.com").first()
        if not user:
            user = Usuario(
                nome="Gerente Teste 999",
                email="test999@koma.com",
                cargo="admin",
                role="admin",
                status="ativo",
                restaurante_id=999
            )
            db.add(user)
        else:
            user.role = "admin"
            user.cargo = "admin"
            user.status = "ativo"
        db.commit()

        shift = db.query(CaixaTurno).filter_by(restaurante_id=999, status="aberto").first()
        if shift is None:
            db.add(CaixaTurno(restaurante_id=999, aberto_por_id=user.id, saldo_inicial=0, status="aberto"))
            db.commit()

        auth_token = create_access_token(subject=user.id, restaurante_id=999, role="admin")
        yield {"user": user, "token": auth_token, "rest_id": 999}
    finally:
        current_restaurante_id.reset(token_var)
        db.close()


def test_upload_asset_unauthenticated():
    response = client.post("/api/cardapio-digital/assets/logo", files={"file": ("logo.png", VALID_PNG_BYTES, "image/png")})
    assert response.status_code == 401


@patch("httpx.AsyncClient.post")
def test_upload_asset_fails_safely_without_supabase_url(mock_post, test_setup):
    from app.config import settings

    original_url = settings.SUPABASE_URL
    settings.SUPABASE_URL = ""
    try:
        headers = {"Authorization": f"Bearer {test_setup['token']}"}
        response = client.post(
            "/api/cardapio-digital/assets/logo",
            headers=headers,
            files={"file": ("logo.png", VALID_PNG_BYTES, "image/png")},
        )
    finally:
        settings.SUPABASE_URL = original_url

    assert response.status_code == 503
    assert response.json()["detail"] == "Armazenamento de imagens não configurado."
    mock_post.assert_not_called()


def test_upload_asset_invalid_mime(test_setup):
    headers = {"Authorization": f"Bearer {test_setup['token']}"}
    response = client.post(
        "/api/cardapio-digital/assets/logo",
        headers=headers,
        files={"file": ("script.sh", b"#!/bin/bash\necho hack", "text/plain")}
    )
    assert response.status_code == 400
    assert "Formato de arquivo inválido" in response.json()["detail"]


def test_upload_asset_exceeds_max_size(test_setup):
    headers = {"Authorization": f"Bearer {test_setup['token']}"}
    large_content = b"\x89PNG\r\n\x1a\n" + (b"0" * (5 * 1024 * 1024 + 10))
    response = client.post(
        "/api/cardapio-digital/assets/logo",
        headers=headers,
        files={"file": ("large.png", large_content, "image/png")}
    )
    assert response.status_code == 400
    assert "excede o limite máximo" in response.json()["detail"]


def test_upload_asset_rejects_spoofed_mime(test_setup):
    headers = {"Authorization": f"Bearer {test_setup['token']}"}
    response = client.post(
        "/api/cardapio-digital/assets/logo",
        headers=headers,
        files={"file": ("fake.png", b"<script>alert(1)</script>", "image/png")},
    )

    assert response.status_code == 400
    assert "não corresponde ao formato" in response.json()["detail"]


@patch("httpx.AsyncClient.post")
def test_upload_logo_success(mock_post, test_setup):
    mock_res = AsyncMock()
    mock_res.status_code = 200
    mock_post.return_value = mock_res

    headers = {"Authorization": f"Bearer {test_setup['token']}"}
    response = client.post(
        "/api/cardapio-digital/assets/logo",
        headers=headers,
        files={"file": ("logo.png", VALID_PNG_BYTES, "image/png")}
    )

    assert response.status_code == 200
    data = response.json()
    assert data["id"] == 999
    assert "cardapio-assets/999/logo/" in data["logo_url"]
    assert data["logo_url"].endswith(".webp")
    sent = mock_post.call_args.kwargs
    assert sent["headers"]["Content-Type"] == "image/webp"
    assert sent["headers"]["Cache-Control"] == "max-age=31536000, immutable"
    with Image.open(io.BytesIO(sent["content"])) as image:
        assert image.convert("RGBA").getpixel((0, 0))[3] == 96


@patch("httpx.AsyncClient.post")
def test_upload_banner_success(mock_post, test_setup):
    mock_res = AsyncMock()
    mock_res.status_code = 200
    mock_post.return_value = mock_res

    headers = {"Authorization": f"Bearer {test_setup['token']}"}
    response = client.post(
        "/api/cardapio-digital/assets/banner",
        headers=headers,
        files={"file": ("banner.png", VALID_PNG_BYTES, "image/png")}
    )

    assert response.status_code == 200
    data = response.json()
    assert data["id"] == 999
    assert "cardapio-assets/999/banner/" in data["banner_url"]


@patch("httpx.AsyncClient.request")
def test_delete_logo_success(mock_delete, test_setup):
    mock_res = AsyncMock()
    mock_res.status_code = 200
    mock_delete.return_value = mock_res

    headers = {"Authorization": f"Bearer {test_setup['token']}"}
    response = client.delete("/api/cardapio-digital/assets/logo", headers=headers)
    assert response.status_code == 200
    data = response.json()
    assert data["logo_url"] is None


@patch("httpx.AsyncClient.request")
def test_delete_banner_success(mock_delete, test_setup):
    mock_res = AsyncMock()
    mock_res.status_code = 200
    mock_delete.return_value = mock_res

    headers = {"Authorization": f"Bearer {test_setup['token']}"}
    response = client.delete("/api/cardapio-digital/assets/banner", headers=headers)
    assert response.status_code == 200
    data = response.json()
    assert data["banner_url"] is None


@patch("httpx.AsyncClient.request")
def test_delete_asset_never_removes_object_from_another_tenant(
    mock_delete,
    test_setup,
):
    db = SessionLocal()
    try:
        restaurant = db.query(Restaurante).filter(
            Restaurante.id == test_setup["rest_id"]
        ).one()
        restaurant.logo_url = (
            "https://example.supabase.co/storage/v1/object/public/"
            "cardapio-assets/123/logo/foreign.png"
        )
        restaurant.cardapio_logo_path = None
        db.commit()
    finally:
        db.close()

    response = client.delete(
        "/api/cardapio-digital/assets/logo",
        headers={"Authorization": f"Bearer {test_setup['token']}"},
    )

    assert response.status_code == 200
    mock_delete.assert_not_awaited()
    assert response.json()["logo_url"] is None
    assert response.json()["cardapio_logo_path"] is None


@pytest.mark.parametrize("endpoint", ["config", "public"])
@pytest.mark.parametrize("requires_document", [False, True])
def test_public_menu_preserves_pagbank_payer_document_requirement(test_setup, endpoint, requires_document):
    with patch(
        "app.routes.cardapio_digital.OnlinePaymentService.public_payment_capabilities",
        return_value=(True, requires_document, False),
    ):
        response = client.get(f"/api/cardapio-digital/{endpoint}?restaurante_id=999")

    assert response.status_code == 200
    restaurant = response.json()["restaurante"] if endpoint == "public" else response.json()
    assert restaurant["pagamento_online_ativo"] is True
    assert restaurant["documento_pix_obrigatorio"] is requires_document


def test_get_whitelabel_config_success(test_setup):
    headers = {"Authorization": f"Bearer {test_setup['token']}"}
    response = client.get("/api/cardapio-digital/config", headers=headers)
    assert response.status_code == 200
    data = response.json()
    assert data["id"] == 999
    assert "cor_primaria" in data
    assert "cor_fundo" in data


def test_update_whitelabel_config_success(test_setup):
    headers = {"Authorization": f"Bearer {test_setup['token']}"}
    payload = {
        "cor_primaria": "#123456",
        "cor_fundo": "#654321",
        "sobre_nos": "O melhor hambúrguer artesanal",
        "endereco": "Av. Paulista, 1000",
        "logo_url": "https://example.com/logo.png",
        "banner_url": "https://example.com/banner.png"
    }
    response = client.put("/api/cardapio-digital/config", headers=headers, json=payload)
    assert response.status_code == 200
    data = response.json()
    assert data["id"] == 999
    assert data["cor_primaria"] == "#123456"
    assert data["cor_fundo"] == "#654321"
    assert data["sobre_nos"] == "O melhor hambúrguer artesanal"
    assert data["endereco"] == "Av. Paulista, 1000"
    assert data["logo_url"] == "https://example.com/logo.png"
    assert data["banner_url"] == "https://example.com/banner.png"


def test_get_caixa_config_cardapio_success(test_setup):
    headers = {"Authorization": f"Bearer {test_setup['token']}"}
    response = client.get("/caixa/config-cardapio", headers=headers)
    assert response.status_code == 200
    data = response.json()
    assert data["id"] == 999


def test_update_caixa_config_cardapio_success(test_setup):
    headers = {"Authorization": f"Bearer {test_setup['token']}"}
    payload = {
        "cor_primaria": "#ff0000",
        "cor_fundo": "#000000",
        "sobre_nos": "Sobre o Kôma",
        "endereco": "Rua 15 de Novembro, 100"
    }
    response = client.put("/caixa/config-cardapio", headers=headers, json=payload)
    assert response.status_code == 200
    data = response.json()
    assert data["id"] == 999


def test_caixa_config_cardapio_legacy_path_requires_authentication():
    response = client.get("/caixa/config-cardapio/998")

    assert response.status_code == 401


@pytest.mark.parametrize("tenant_ref", ["998", "restaurante-isolado-998"])
def test_caixa_config_cardapio_cannot_read_another_tenant(
    test_setup,
    tenant_ref,
):
    headers = {"Authorization": f"Bearer {test_setup['token']}"}

    response = client.get(
        f"/caixa/config-cardapio/{tenant_ref}",
        headers=headers,
    )

    assert response.status_code == 404
    assert response.json()["detail"] == "Restaurante não encontrado."


@pytest.mark.parametrize("method", ["put", "post"])
def test_caixa_config_cardapio_cannot_update_another_tenant(
    test_setup,
    method,
):
    headers = {"Authorization": f"Bearer {test_setup['token']}"}

    response = getattr(client, method)(
        "/caixa/config-cardapio/998",
        headers=headers,
        json={"nome": "Nome indevidamente alterado"},
    )

    assert response.status_code == 404
    assert response.json()["detail"] == "Restaurante não encontrado."

    db = SessionLocal()
    token_var = current_restaurante_id.set(998)
    try:
        other_rest = db.query(Restaurante).filter(Restaurante.id == 998).one()
        assert other_rest.nome == "Restaurante Isolado 998"
    finally:
        current_restaurante_id.reset(token_var)
        db.close()


def test_caixa_config_cardapio_accepts_own_legacy_path(test_setup):
    headers = {"Authorization": f"Bearer {test_setup['token']}"}

    response = client.get("/caixa/config-cardapio/999", headers=headers)

    assert response.status_code == 200
    assert response.json()["id"] == 999


def test_get_whitelabel_config_by_slug_success(test_setup):
    response = client.get("/api/cardapio-digital/config?slug=sistema-gourmet-bistro")
    assert response.status_code == 200
    data = response.json()
    assert data["id"] == 999
    assert "cor_primaria" in data


@pytest.mark.parametrize(
    ("stored_name", "display_name"),
    [("Kôma", "Sistema Gourmet Bistro"), ("Bistrô da Praça", "Bistrô da Praça"), ("山の台所", "山の台所")],
)
def test_storefront_resolves_legacy_brand_without_changing_editor_value(test_setup, stored_name, display_name):
    scope = current_restaurante_id.set(999)
    try:
        with SessionLocal() as db:
            restaurant = db.get(Restaurante, 999)
            previous_name = restaurant.nome
            restaurant.nome = stored_name
            db.commit()
        storefront = client.get("/api/cardapio-digital/public?slug=sistema-gourmet-bistro")
        headers = {"Authorization": f"Bearer {test_setup['token']}"}
        editor = client.get("/api/cardapio-digital/config", headers=headers)
        assert storefront.status_code == 200
        assert storefront.json()["restaurante"]["nome"] == display_name
        assert editor.status_code == 200
        assert editor.json()["nome"] == stored_name
    finally:
        with SessionLocal() as db:
            db.get(Restaurante, 999).nome = previous_name
            db.commit()
        current_restaurante_id.reset(scope)


@pytest.mark.parametrize("endpoint", ["public", "config"])
@pytest.mark.parametrize("identifier", ["restaurante_id=999", "slug=sistema-gourmet-bistro"])
def test_registered_whatsapp_never_breaks_public_menu_snapshot(test_setup, monkeypatch, endpoint, identifier):
    """Regressão: tenant habilitado lê campos de WhatsApp de projeção restrita."""
    from app.services.central_whatsapp import CENTRAL_INSTANCE_MARKER

    monkeypatch.setenv("KOMA_CENTRAL_WA_ENABLED", "true")
    monkeypatch.setenv("KOMA_CENTRAL_WA_ALLOWED_RESTAURANT_IDS", "999")
    monkeypatch.setenv("KOMA_CENTRAL_WA_INSTANCE_NAME", "business-test")
    monkeypatch.setenv("KOMA_CENTRAL_WA_SENDER_PHONE", "5511888888888")
    monkeypatch.setenv("KOMA_CUSTOMER_WA_ENABLED", "true")
    monkeypatch.setenv("KOMA_CUSTOMER_WA_ALLOWED_RESTAURANT_IDS", "999")
    monkeypatch.setenv("KOMA_CUSTOMER_WA_MONTHLY_MESSAGE_LIMIT", "10")
    monkeypatch.setenv("KOMA_CUSTOMER_WA_UNIT_COST_BRL", "0.035")

    db = SessionLocal()
    tenant_context = current_restaurante_id.set(999)
    try:
        config = db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=999).one()
        old = (config.whatsapp_instance_name, config.whatsapp_alerts_enabled, config.whatsapp_recipient_phone, config.whatsapp_customer_notices_enabled)
        config.whatsapp_instance_name = CENTRAL_INSTANCE_MARKER
        config.whatsapp_alerts_enabled = False
        config.whatsapp_recipient_phone = "5511999999999"
        config.whatsapp_customer_notices_enabled = True
        db.commit()
        try:
            response = client.get(f"/api/cardapio-digital/{endpoint}?{identifier}")
            assert response.status_code == 200, response.text
            payload = response.json()
            restaurant = payload["restaurante"] if endpoint == "public" else payload
            assert restaurant["id"] == 999
            assert restaurant["slug"] == "sistema-gourmet-bistro"
            assert restaurant["avisos_whatsapp_disponiveis"] is True
            assert "whatsapp_recipient_phone" not in str(payload)
            assert "whatsapp_instance_name" not in str(payload)
            assert "whatsapp_alerts_enabled" not in str(payload)
            assert "5511999999999" not in str(payload)
        finally:
            config.whatsapp_instance_name, config.whatsapp_alerts_enabled, config.whatsapp_recipient_phone, config.whatsapp_customer_notices_enabled = old
            db.commit()
    finally:
        current_restaurante_id.reset(tenant_context)
        db.close()


def test_public_menu_exposes_server_order_availability(test_setup):
    db = SessionLocal()
    token_var = current_restaurante_id.set(test_setup["rest_id"])
    try:
        restaurant = db.query(Restaurante).filter(
            Restaurante.id == test_setup["rest_id"]
        ).one()
        previous_status = restaurant.status_override
        restaurant.status_override = "Forçado Fechado"
        db.commit()
    finally:
        current_restaurante_id.reset(token_var)
        db.close()

    try:
        response = client.get(
            f"/api/cardapio-digital/public?restaurante_id={test_setup['rest_id']}"
        )
        assert response.status_code == 200
        restaurant_data = response.json()["restaurante"]
        assert restaurant_data["aceitando_pedidos"] is False
        assert restaurant_data["origem_disponibilidade"] == "forced_closed"
        assert restaurant_data["motivo_indisponibilidade"] == (
            "O restaurante está fechado para novos pedidos online no momento."
        )
    finally:
        db = SessionLocal()
        token_var = current_restaurante_id.set(test_setup["rest_id"])
        try:
            restaurant = db.query(Restaurante).filter(
                Restaurante.id == test_setup["rest_id"]
            ).one()
            restaurant.status_override = previous_status
            db.commit()
        finally:
            current_restaurante_id.reset(token_var)
            db.close()


def test_idempotency_order_deduplication(test_setup):
    """
    Test that sending an order with the same idempotency_key twice returns the same
    order without duplicating it in the database.
    """
    from app.models import Produto, Categoria
    db = SessionLocal()
    token_var = current_restaurante_id.set(999)
    try:
        cat = db.query(Categoria).filter(Categoria.id == "cat-idem-1").first()
        if not cat:
            cat = Categoria(id="cat-idem-1", restaurante_id=999, nome="Bebidas Idem")
            db.add(cat)
            db.commit()

        p = db.query(Produto).filter(Produto.id == "prod-idem-1").first()
        if not p:
            p = Produto(
                id="prod-idem-1",
                restaurante_id=999,
                categoria_id="cat-idem-1",
                nome="Suco Idempotente",
                preco=15.0,
                ativo=True
            )
            db.add(p)
            db.commit()
    finally:
        current_restaurante_id.reset(token_var)
        db.close()

    order_payload = {
        "restaurante_id": 999,
        "itens": [
            {
                "produto_id": "prod-idem-1",
                "quantidade": 1,
                "observacao": "Sem açúcar",
                "cliente_nome": "Cliente Idempotente"
            }
        ],
        "cliente_nome": "Cliente Idempotente",
        "cliente_telefone": "11988887777",
        "endereco_entrega": "Rua Idempotente, 123",
        "taxa_entrega": 5.0,
        "forma_pagamento": "na_entrega",
        "tipo_pedido": "delivery",
        "idempotency_key": "test-uuid-idempotency-key-12345"
    }

    # First request
    r1 = client.post("/cardapio/pedidos", json=order_payload)
    assert r1.status_code == 201
    d1 = r1.json()
    assert d1["status"] == "success"
    order_id = d1["comanda_id"]

    # Second request with identical idempotency_key
    r2 = client.post("/cardapio/pedidos", json=order_payload)
    assert r2.status_code in [200, 201]
    d2 = r2.json()
    assert d2.get("id") == order_id or d2.get("comanda_id") == order_id
    assert d2["mensagem"] == "Pedido já cadastrado com sucesso!"

    # Verify status query endpoint WITH correct key
    r_status = client.get(f"/cardapio/pedidos/{order_id}/status?key=test-uuid-idempotency-key-12345")
    assert r_status.status_code == 200
    st_data = r_status.json()
    assert st_data["id"] == order_id
    assert st_data["status"] == "pendente"
    # Security: ensure PII fields are NOT present in the response
    assert "cliente_nome" not in st_data
    assert "cliente_telefone" not in st_data
    assert "endereco_entrega" not in st_data
    assert "taxa_entrega" not in st_data


def test_status_endpoint_security_requires_idempotency_key():
    """
    A3 - Security test: the public status endpoint must require the
    correct idempotency_key to return data. Wrong/missing key must
    return 404, never revealing that the order exists.
    Cross-tenant isolation: order from tenant A must not be accessible
    with a key from tenant B.
    """
    from app.models import Restaurante, Categoria, Produto

    db = SessionLocal()

    # --- Setup Tenant 999 order ---
    token_var = current_restaurante_id.set(999)
    try:
        # Ensure category and product exist for tenant 999
        if not db.query(Categoria).filter(Categoria.id == "cat-sec-999").first():
            db.add(Categoria(id="cat-sec-999", nome="Cat Sec 999", restaurante_id=999))
            db.commit()
        if not db.query(Produto).filter(Produto.id == "prod-sec-999").first():
            db.add(Produto(
                id="prod-sec-999", restaurante_id=999,
                categoria_id="cat-sec-999", nome="Produto Sec 999",
                preco=10.0, ativo=True
            ))
            db.commit()
    finally:
        current_restaurante_id.reset(token_var)
        db.close()

    # Create order on tenant 999
    order_a = {
        "restaurante_id": 999,
        "itens": [{"produto_id": "prod-sec-999", "quantidade": 1, "observacao": "", "cliente_nome": "Sec A"}],
        "cliente_nome": "Sec A",
        "cliente_telefone": "11999990001",
        "endereco_entrega": "Rua Sec A, 1",
        "taxa_entrega": 3.0,
        "forma_pagamento": "na_entrega",
        "tipo_pedido": "delivery",
        "idempotency_key": "sec-key-tenant-999"
    }
    r1 = client.post("/cardapio/pedidos", json=order_a)
    assert r1.status_code == 201
    order_id_a = r1.json()["comanda_id"]

    # --- Test 1: No key → 404 ---
    r_no_key = client.get(f"/cardapio/pedidos/{order_id_a}/status")
    assert r_no_key.status_code == 404, "Missing key must return 404"

    # --- Test 2: Wrong key → 404 ---
    r_wrong = client.get(f"/cardapio/pedidos/{order_id_a}/status?key=wrong-key-abc")
    assert r_wrong.status_code == 404, "Wrong key must return 404"

    # --- Test 3: Correct key → 200 ---
    r_ok = client.get(f"/cardapio/pedidos/{order_id_a}/status?key=sec-key-tenant-999")
    assert r_ok.status_code == 200
    data = r_ok.json()
    assert data["id"] == order_id_a

    # --- Test 4: Non-existent comanda_id → 404 ---
    r_fake = client.get("/cardapio/pedidos/non-existent-id/status?key=sec-key-tenant-999")
    assert r_fake.status_code == 404

    # --- Test 5: Adjacent comanda_id with correct key of another order → 404 ---
    # Create a second order on same tenant to test ID guessing
    order_b = {
        "restaurante_id": 999,
        "itens": [{"produto_id": "prod-sec-999", "quantidade": 1, "observacao": "", "cliente_nome": "Sec B"}],
        "cliente_nome": "Sec B",
        "cliente_telefone": "11999990002",
        "endereco_entrega": "Rua Sec B, 2",
        "taxa_entrega": 3.0,
        "forma_pagamento": "na_entrega",
        "tipo_pedido": "delivery",
        "idempotency_key": "sec-key-tenant-999-order-b"
    }
    r2 = client.post("/cardapio/pedidos", json=order_b)
    assert r2.status_code == 201
    order_id_b = r2.json()["comanda_id"]

    # Cross-order: order A's key on order B's ID → 404
    r_cross = client.get(f"/cardapio/pedidos/{order_id_b}/status?key=sec-key-tenant-999")
    assert r_cross.status_code == 404, "Key from order A must not unlock order B"

    # Cross-order reversed: order B's key on order A's ID → 404
    r_cross2 = client.get(f"/cardapio/pedidos/{order_id_a}/status?key=sec-key-tenant-999-order-b")
    assert r_cross2.status_code == 404, "Key from order B must not unlock order A"

def test_public_menu_exposes_customer_account_requirement(monkeypatch):
    from app.config import settings

    monkeypatch.setattr(settings, "CUSTOMER_ACCOUNT_REQUIRED_FOR_ORDERS", True)
    response = client.get("/api/cardapio-digital/public?restaurante_id=999")

    assert response.status_code == 200, response.text
    assert response.json()["restaurante"]["conta_cliente_obrigatoria"] is True



def test_public_marmitaria_presentation_follows_tenant_profile(test_setup):
    from app.restaurant_profile_models import RestauranteOperationProfile
    tenant = test_setup["rest_id"]
    db = SessionLocal()
    ctx = current_restaurante_id.set(tenant)
    try:
        profile = db.query(RestauranteOperationProfile).filter_by(restaurante_id=tenant).first()
        previous = profile.profile_key if profile else None
        if profile is None:
            profile = RestauranteOperationProfile(restaurante_id=tenant, profile_key="marmitaria")
            db.add(profile)
        for key in ("marmitaria", "pizzaria", "generic"):
            profile.profile_key = key
            db.commit()
            response = client.get(f"/api/cardapio-digital/public?restaurante_id={tenant}")
            assert response.status_code == 200, response.text
            products = response.json()["produtos"]
            assert products
            assert all(product["marmitaria"] is (key == "marmitaria") for product in products)
            response = client.get(f"/api/cardapio-digital/produtos?restaurante_id={tenant}")
            assert response.status_code == 200
            assert all(product["marmitaria"] is (key == "marmitaria") for product in response.json())
    finally:
        if previous is None:
            db.delete(profile)
        else:
            profile.profile_key = previous
        db.commit()
        current_restaurante_id.reset(ctx)
        db.close()


@pytest.fixture
def image_product(test_setup):
    from app.models import Categoria, Produto
    db = SessionLocal()
    scope = current_restaurante_id.set(999)
    try:
        if not db.query(Categoria).filter_by(restaurante_id=999, id='image-test').first():
            db.add(Categoria(restaurante_id=999, id='image-test', nome='Image test'))
            db.commit()
        product = db.query(Produto).filter_by(restaurante_id=999, id='image-test').first()
        if product is None:
            product = Produto(restaurante_id=999, id='image-test', nome='Image test', categoria_id='image-test', preco=10)
            db.add(product)
        product.imagem = 'https://mock.local/storage/v1/object/public/cardapio-assets/999/products/original.png'
        db.commit()
        yield product.imagem
    finally:
        current_restaurante_id.reset(scope)
        db.close()


@patch('httpx.AsyncClient.request')
@patch('httpx.AsyncClient.post')
def test_product_image_uses_new_webp_and_keeps_original(mock_post, mock_delete, test_setup, image_product):
    mock_post.return_value = AsyncMock(status_code=201)
    response = client.post('/api/cardapio-digital/assets/product/image-test',
                           headers={'Authorization': f"Bearer {test_setup['token']}"},
                           files={'file': ('photo.png', VALID_PNG_BYTES, 'image/png')})
    assert response.status_code == 200
    assert '/999/products/' in response.json()['imagem']
    assert response.json()['imagem'].endswith('.webp')
    assert response.json()['imagem'] != image_product
    assert mock_post.call_args.kwargs['headers']['x-upsert'] == 'false'
    with Image.open(io.BytesIO(mock_post.call_args.kwargs['content'])) as image:
        assert image.format == 'WEBP'
    mock_delete.assert_not_called()


@patch('httpx.AsyncClient.post')
def test_promotion_image_uploads_optimized_webp(mock_post, test_setup):
    mock_post.return_value = AsyncMock(status_code=201)
    response = client.post(
        '/api/cardapio-digital/assets/promotion',
        headers={'Authorization': f"Bearer {test_setup['token']}"},
        files={'file': ('promo.png', VALID_PNG_BYTES, 'image/png')},
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert '/999/promotion/' in payload['url']
    assert payload['url'].endswith('.webp')
    assert mock_post.call_args.kwargs['headers']['x-upsert'] == 'false'
    with Image.open(io.BytesIO(mock_post.call_args.kwargs['content'])) as image:
        assert image.format == 'WEBP'


@patch('httpx.AsyncClient.post')
def test_failed_storage_keeps_existing_product_reference(mock_post, test_setup, image_product):
    from app.models import Produto
    mock_post.return_value = AsyncMock(status_code=500)
    response = client.post('/api/cardapio-digital/assets/product/image-test',
                           headers={'Authorization': f"Bearer {test_setup['token']}"},
                           files={'file': ('photo.png', VALID_PNG_BYTES, 'image/png')})
    assert response.status_code == 502
    db = SessionLocal()
    scope = current_restaurante_id.set(999)
    try:
        assert db.query(Produto).filter_by(restaurante_id=999, id='image-test').one().imagem == image_product
    finally:
        current_restaurante_id.reset(scope)
        db.close()


@patch('httpx.AsyncClient.post')
def test_corrupt_asset_and_busy_optimizer_do_not_reach_storage(mock_post, test_setup):
    from app.services.image_optimization import _encoder_slot
    headers = {'Authorization': f"Bearer {test_setup['token']}"}
    response = client.post('/api/cardapio-digital/assets/logo', headers=headers,
                           files={'file': ('fake.png', VALID_PNG_BYTES[:30], 'image/png')})
    assert response.status_code == 400
    with _encoder_slot:
        response = client.post('/api/cardapio-digital/assets/logo', headers=headers,
                               files={'file': ('logo.png', VALID_PNG_BYTES, 'image/png')})
    assert response.status_code == 429
    assert response.headers['retry-after'] == '2'
    mock_post.assert_not_called()


def test_assistance_photo_is_optimized_before_database_storage(test_setup):
    import hashlib
    from sqlalchemy import select
    from app.catalog_assistance import catalog_assistance_requests
    response = client.post('/api/onboarding/catalog-assistance',
                           headers={'Authorization': f"Bearer {test_setup['token']}"},
                           files={'file': ('menu.png', VALID_PNG_BYTES, 'image/png')})
    assert response.status_code == 201
    result = response.json()
    assert result['contentType'] == 'image/webp'
    assert result['filename'] == 'menu.webp'
    db = SessionLocal()
    try:
        row = db.execute(select(catalog_assistance_requests).where(
            catalog_assistance_requests.c.id == result['id'])).mappings().one()
        assert row['restaurante_id'] == 999
        assert row['file_size'] == len(row['file_content']) == result['fileSize']
        assert row['file_sha256'] == hashlib.sha256(row['file_content']).hexdigest()
        with Image.open(io.BytesIO(row['file_content'])) as image:
            assert image.format == 'WEBP'
    finally:
        db.close()


def test_assistance_pdf_bytes_are_preserved(test_setup):
    from sqlalchemy import select
    from app.catalog_assistance import catalog_assistance_requests
    content = b'%PDF-1.7\noriginal document'
    response = client.post('/api/onboarding/catalog-assistance',
                           headers={'Authorization': f"Bearer {test_setup['token']}"},
                           files={'file': ('menu.pdf', content, 'application/pdf')})
    assert response.status_code == 201
    assert response.json()['contentType'] == 'application/pdf'
    db = SessionLocal()
    try:
        stored = db.execute(select(catalog_assistance_requests.c.file_content).where(
            catalog_assistance_requests.c.id == response.json()['id'])).scalar_one()
        assert stored == content
    finally:
        db.close()


@patch("httpx.AsyncClient.request")
@patch("httpx.AsyncClient.post")
def test_replacing_logo_cleans_up_previous_owned_object(mock_post, mock_delete, test_setup):
    mock_post.return_value = AsyncMock(status_code=200)
    mock_delete.return_value = AsyncMock(status_code=200)
    headers = {"Authorization": f"Bearer {test_setup['token']}"}

    first = client.post(
        "/api/cardapio-digital/assets/logo",
        headers=headers,
        files={"file": ("logo1.png", VALID_PNG_BYTES, "image/png")},
    )
    assert first.status_code == 200
    first_path = first.json()["cardapio_logo_path"]

    second = client.post(
        "/api/cardapio-digital/assets/logo",
        headers=headers,
        files={"file": ("logo2.png", VALID_PNG_BYTES, "image/png")},
    )
    assert second.status_code == 200
    assert second.json()["cardapio_logo_path"] != first_path
    assert mock_delete.await_count >= 1
    assert mock_delete.call_args.kwargs["json"] == {"prefixes": [first_path]}


def test_cross_tenant_bucket_reference_rejected_in_config_and_product_import(test_setup):
    headers = {"Authorization": f"Bearer {test_setup['token']}"}
    bad_config = client.put(
        "/api/cardapio-digital/config",
        headers=headers,
        json={
            "logo_url": "https://iiowhekvahxiepwcdidm.supabase.co/storage/v1/object/public/cardapio-assets/123/logo/other.webp"
        },
    )
    assert bad_config.status_code == 400
    assert "outro restaurante" in bad_config.json()["detail"]

    bad_import = client.post(
        "/produtos/importar",
        headers=headers,
        json=[
            {
                "id": "prod-cross-tenant",
                "nome": "Produto Invasivo",
                "preco": 19.9,
                "categoria_id": "cat-teste",
                "imagem": "https://iiowhekvahxiepwcdidm.supabase.co/storage/v1/object/public/cardapio-assets/123/products/other.webp",
            }
        ],
    )
    assert bad_import.status_code == 400
    assert "outro restaurante" in bad_import.json()["detail"]



@pytest.mark.parametrize('color', ['red', '#abcd', '#12345g', '', 'rgb(1,2,3)', '#12345678'])
def test_brand_colors_reject_invalid_values_without_changing_profile(color, test_setup):
    headers = {'Authorization': f"Bearer {test_setup['token']}"}
    before = client.get('/api/cardapio-digital/config', headers=headers).json()
    response = client.put('/api/cardapio-digital/config', headers=headers, json={
        'nome': 'Nome não deve vazar', 'cor_primaria': color,
    })
    assert response.status_code == 422, response.text
    after = client.get('/api/cardapio-digital/config', headers=headers).json()
    assert after['nome'] == before['nome']
    assert after['cor_primaria'] == before['cor_primaria']


def test_brand_colors_normalize_explicit_hex_and_leave_existing_values_alone(test_setup):
    headers = {'Authorization': f"Bearer {test_setup['token']}"}
    response = client.put('/api/cardapio-digital/config', headers=headers, json={
        'cor_primaria': '  #AbC  ', 'cor_fundo': '#0F1234',
    })
    assert response.status_code == 200, response.text
    assert response.json()['cor_primaria'] == '#aabbcc'
    assert response.json()['cor_fundo'] == '#0f1234'
    # Legacy records are not migrated or validated by an unrelated edit.
    with SessionLocal() as db:
        rest = db.query(Restaurante).filter_by(id=999).one()
        rest.cor_primaria = 'legacy-custom'
        db.commit()
    response = client.put('/api/cardapio-digital/config', headers=headers, json={
        'subtitulo': 'Perfil preservado', 'cor_primaria': None,
    })
    assert response.status_code == 200
    assert response.json()['cor_primaria'] == 'legacy-custom'
    assert response.json()['cor_fundo'] == '#0f1234'
    same_legacy = client.put('/api/cardapio-digital/config', headers=headers, json={
        'nome': 'Loja preservada', 'cor_primaria': 'legacy-custom',
    })
    assert same_legacy.status_code == 200, same_legacy.text
    assert same_legacy.json()['cor_primaria'] == 'legacy-custom'
    changed_invalid = client.put('/api/cardapio-digital/config', headers=headers, json={
        'cor_primaria': 'different-invalid',
    })
    assert changed_invalid.status_code == 422
