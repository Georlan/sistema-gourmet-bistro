from __future__ import annotations

import pytest

from app.catalog_assistance import (
    MAX_CATALOG_SOURCE_SIZE,
    detect_catalog_source_type,
    safe_catalog_filename,
)
from app.main import app


def test_assisted_catalog_routes_are_registered():
    paths = app.openapi().get("paths", {})
    assert "post" in paths["/api/onboarding/catalog-assistance"]
    assert "get" in paths["/api/super-admin/catalog-assistance"]
    assert "get" in paths["/api/super-admin/catalog-assistance/{tenant_id}/{request_id}/file"]
    assert "post" in paths["/api/super-admin/catalog-assistance/{tenant_id}/{request_id}/publish"]


def test_catalog_source_detection_uses_file_signature_not_only_mime():
    assert detect_catalog_source_type("application/pdf", b"%PDF-1.7\nmenu") == "application/pdf"
    assert detect_catalog_source_type("image/jpg", b"\xff\xd8\xffmenu") == "image/jpeg"
    assert detect_catalog_source_type("application/octet-stream", b"\x89PNG\r\n\x1a\nmenu") == "image/png"
    assert detect_catalog_source_type("image/webp", b"RIFF\x10\x00\x00\x00WEBPmenu") == "image/webp"
    assert detect_catalog_source_type("image/jpeg", b"RIFF\x10\x00\x00\x00WEBPmenu") == "image/webp"
    assert detect_catalog_source_type("image/gif", b"GIF89amenu") == "image/gif"
    assert detect_catalog_source_type("image/bmp", b"BMmenu") == "image/bmp"
    assert detect_catalog_source_type("image/avif", b"\x00\x00\x00\x18ftypavifmenu") == "image/avif"
    assert detect_catalog_source_type("image/heif", b"\x00\x00\x00\x18ftypheicmenu") == "image/heic"

    with pytest.raises(ValueError, match="não corresponde"):
        detect_catalog_source_type("image/png", b"%PDF-1.7\nmenu")
    with pytest.raises(ValueError, match="Formato inválido"):
        detect_catalog_source_type("application/pdf", b"not-a-real-file")


def test_catalog_filename_is_sanitized_and_extension_matches_content():
    assert safe_catalog_filename("../Cardápio Cliente.PDF", "application/pdf") == "Cardápio Cliente.PDF"
    assert safe_catalog_filename("menu.png", "image/jpeg") == "menu.jpg"
    assert safe_catalog_filename("menu.jpg", "image/webp") == "menu.webp"
    assert safe_catalog_filename("foto.heif", "image/heic") == "foto.heif"
    assert safe_catalog_filename("menu\nfinal", "image/png") == "menufinal.png"


def test_catalog_source_limit_is_bounded_for_database_storage():
    assert MAX_CATALOG_SOURCE_SIZE == 10 * 1024 * 1024


def test_ai_assisted_draft_is_atomic_tenant_bound_and_replayable(monkeypatch):
    import hashlib
    import io
    import uuid
    from fastapi.testclient import TestClient
    from PIL import Image, ImageDraw
    from app.database import SessionLocal, tenant_session_scope
    from app.models import Cardapio, Categoria, ConfiguracaoRestaurante, Produto, Restaurante, SuperAdminAuditLog, Usuario
    from app.security import create_access_token
    from app.services.super_admin_rbac import get_current_admin_principal
    from app.routes import super_admin_catalog_assistance as route

    tenant, other = 9801, 9802
    menu, wrong_menu = str(uuid.uuid4()), str(uuid.uuid4())
    user_id = str(uuid.uuid4())
    with SessionLocal() as db:
        for rid, mid in [(tenant, menu), (other, wrong_menu)]:
            with tenant_session_scope(db, rid):
                db.add(Restaurante(id=rid, nome=f"Bancada {rid}", slug=f"bancada-{rid}", account_type="test"))
                db.flush()
                db.add(Cardapio(id=mid, restaurante_id=rid, nome="Dia", identificador="dia"))
                db.flush()
                db.add(ConfiguracaoRestaurante(restaurante_id=rid, cardapio_ativo_id=mid))
                db.add(Categoria(id="bebidas", restaurante_id=rid, nome="Bebidas"))
                db.flush()
                db.add(Produto(id="original", restaurante_id=rid, nome="Suco", categoria_id="bebidas",
                               cardapio_id=mid, preco=7, ativo=True))
                if rid == tenant:
                    db.add(Usuario(id=user_id, restaurante_id=rid, nome="Operador teste", cargo="admin", status="ativo"))
                db.commit()
    auth = {"Authorization": "Bearer " + create_access_token(subject=user_id, restaurante_id=tenant, role="admin")}
    client = TestClient(app)
    image = Image.new("RGB", (640, 440), "#ffffff")
    ImageDraw.Draw(image).text((20, 20), "LANCHES\nBatata P 12,00\nBatata G 22,00\nOvo extra 2,00\nSopa [ilegivel]", fill="#111111")
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    uploaded = client.post("/api/onboarding/catalog-assistance", headers=auth,
                           files={"file": ("cardapio.png", buffer.getvalue(), "image/png")})
    assert uploaded.status_code == 201, uploaded.text
    request_id = uploaded.json()["id"]
    path = f"/api/super-admin/catalog-assistance/{tenant}"
    app.dependency_overrides[get_current_admin_principal] = lambda: {
        "user": "qa", "sa_role": "support", "permissions": ["support:read"],
    }
    assert client.get(path + "/draft-context").status_code == 403
    app.dependency_overrides[get_current_admin_principal] = lambda: {
        "user": "qa", "sa_role": "support", "permissions": ["support:read", "catalog:maintenance"],
    }
    downloaded = client.get(f"{path}/{request_id}/file")
    assert downloaded.status_code == 200
    payload = {"cardapio_id": menu, "request_id": request_id,
               "source_sha256": hashlib.sha256(downloaded.content).hexdigest(), "reason": "QA foto parcial",
               "products": [
                   {"id": "batata-p", "nome": "Batata - P", "categoria_id": "lanches", "categoria_nome": "Lanches", "preco": "12.00"},
                   {"id": "batata-g", "nome": "Batata - G", "categoria_id": "lanches", "categoria_nome": "Lanches", "preco": "22.00"},
                   {"id": "sopa", "nome": "Sopa", "categoria_id": "lanches", "categoria_nome": "Lanches"},
               ], "familias": [{"nome": "Batata", "eixo": "tamanho", "variantes": {"batata-p": "P", "batata-g": "G"}}],
               "modifier_groups": [{"nome": "Extras", "produto_ids": ["batata-p", "batata-g"],
                                    "opcoes": [{"nome": "Ovo extra", "preco_adicional": 2}]}]}
    assert client.post(path + "/draft", json={**payload, "cardapio_id": wrong_menu}).status_code == 404
    assert client.post(path + "/draft", json={**payload, "source_sha256": "0" * 64}).status_code == 409
    assert client.post(f"/api/super-admin/catalog-assistance/{other}/draft",
                       json={**payload, "cardapio_id": wrong_menu}).status_code == 404
    preview = client.post(path + "/draft", json=payload)
    assert preview.status_code == 200, preview.text
    plan = preview.json()
    assert plan["status"] == "previa"
    assert plan["itens"][-1]["preco_pendente"]
    assert len(client.get(path + "/draft-context").json()["products"]) == 1
    confirmed = {**payload, "impact_confirmation_token": plan["impact_confirmation_token"]}
    assert client.post(path + "/draft", json={**confirmed, "reason": "mudou"}).status_code == 409

    # Simulate a failure after the product/category writes and before the receipt.
    original_save = route.save_draft
    def fail_after_save(db, tenant_id, draft):
        original_save(db, tenant_id, draft)
        raise RuntimeError("falha sintética")
    monkeypatch.setattr(route, "save_draft", fail_after_save)
    failed = TestClient(app, raise_server_exceptions=False).post(path + "/draft", json=confirmed)
    assert failed.status_code == 500
    assert len(client.get(path + "/draft-context").json()["products"]) == 1
    monkeypatch.setattr(route, "save_draft", original_save)
    # Competing preview with the same catalog becomes stale once the first commit wins.
    competing = client.post(path + "/draft", json={**payload, "reason": "outra intenção"}).json()
    from app.database import engine
    if engine.dialect.name == "postgresql":
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier
        lock = route.lock_catalog
        arrivals = Barrier(2)
        def locked_together(db, rid):
            arrivals.wait(timeout=10)
            return lock(db, rid)
        monkeypatch.setattr(route, "lock_catalog", locked_together)
        with ThreadPoolExecutor(max_workers=2) as pool:
            concurrent = list(pool.map(lambda _: client.post(path + "/draft", json=confirmed), range(2)))
        monkeypatch.setattr(route, "lock_catalog", lock)
        assert [r.status_code for r in concurrent] == [200, 200]
        assert sorted(r.json()["status"] for r in concurrent) == ["replayed", "salvo"]
        ok = next(r for r in concurrent if r.json()["status"] == "salvo")
    else:
        ok = client.post(path + "/draft", json=confirmed)
    assert ok.status_code == 200, ok.text
    assert ok.json()["produtos_criados_ids"] == ["batata-p", "batata-g", "sopa"]
    assert client.post(path + "/draft", json={**payload, "reason": "outra intenção",
        "impact_confirmation_token": competing["impact_confirmation_token"]}).status_code == 409
    replay = client.post(path + "/draft", json=confirmed)
    assert replay.status_code == 200, replay.text
    assert replay.json()["status"] == "replayed"
    again = client.post(path + "/draft", json=payload).json()
    assert not any(p["acao"] == "criar_pausado" for p in again["itens"])
    catalog = client.get(path + "/draft-context").json()
    assert len(catalog["products"]) == 4
    by_id = {p["id"]: p for p in catalog["products"]}
    assert by_id["original"]["ativo"] and float(by_id["original"]["preco"]) == 7
    assert not by_id["sopa"]["ativo"] and float(by_id["sopa"]["preco"]) == 0
    assert by_id["batata-p"]["familia_id"] == by_id["batata-g"]["familia_id"]
    assert by_id["batata-p"]["variacao_rotulo"] == "P"
    assert by_id["batata-p"]["modifier_groups"][0]["opcoes"][0]["preco_adicional"] == 2
    assert catalog["menus"] == [{"id": menu, "nome": "Dia", "publicado": True}]
    # This is the actual read model consumed by the Produtos/Caixa UI.
    panel = client.get("/produtos/catalogo", headers=auth)
    assert panel.status_code == 200, panel.text
    persisted = {p["id"]: p for p in panel.json()["produtos"]}
    assert set(persisted) == set(by_id)
    assert persisted["original"]["ativo"] and not persisted["sopa"]["ativo"]
    assert persisted["batata-p"]["familia_id"] == persisted["batata-g"]["familia_id"]
    assert len(client.get(f"/api/super-admin/catalog-assistance/{other}/draft-context").json()["products"]) == 1
    with SessionLocal() as db, tenant_session_scope(db, tenant):
        assert db.query(SuperAdminAuditLog).filter_by(restaurante_id=tenant, action=route._DRAFT_ACTION).count() == 1
    # The old, explicit manual publication route must also stop treating a
    # partial file as permission to deactivate every omitted item.
    legacy = client.post(f"{path}/{request_id}/publish", json={
        "confirm": True, "reason": "Publicação manual explícita, laboratório",
        "catalog": {"mode": "replace", "cardapio_id": menu, "products": [
            {"id": "legacy-new", "nome": "Outro", "categoria_id": "bebidas", "preco": 5},
        ]},
    })
    assert legacy.status_code == 200, legacy.text
    after_legacy = {p["id"]: p for p in client.get(path + "/draft-context").json()["products"]}
    assert after_legacy["original"]["ativo"] and float(after_legacy["original"]["preco"]) == 7
    assert not after_legacy["sopa"]["ativo"]
