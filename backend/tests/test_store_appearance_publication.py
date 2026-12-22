"""Synthetic atomic publication; Storage never leaves the test process."""
import json
import os
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.database import SessionLocal, current_restaurante_id
from app.models import Restaurante
from app.services.store_appearance import StoreAppearanceOriginal
from test_cardapio_digital import test_setup as appearance_setup, VALID_PNG_BYTES

client = TestClient(app)


def headers(setup):
    return {"Authorization": f"Bearer {setup['token']}"}


def snapshot(setup):
    data = client.get("/api/cardapio-digital/config", headers=headers(setup)).json()
    return {field: data.get(field) for field in StoreAppearanceOriginal.model_fields}


def publish(setup, original, *, files=None, remove_logo=False, **config):
    data = {"config": json.dumps({**config, "original": original}), "remove_logo": str(remove_logo).lower()}
    return client.post("/api/cardapio-digital/publish", headers=headers(setup), data=data, files=files)


def images():
    return [
        ("logo", ("logo.png", VALID_PNG_BYTES, "image/png")),
        ("banner", ("banner.png", VALID_PNG_BYTES, "image/png")),
    ]


@patch("httpx.AsyncClient.request", new_callable=AsyncMock)
@patch("httpx.AsyncClient.post", new_callable=AsyncMock)
def test_profile_and_two_images_publish_once_and_stale_retry_has_no_upload(post, delete, appearance_setup):
    post.return_value.status_code = 201
    delete.return_value.status_code = 200
    original = snapshot(appearance_setup)
    response = publish(appearance_setup, original, files=images(), nome="Loja publicada", cor_primaria="#123456")
    assert response.status_code == 200, response.text
    assert response.json()["nome"] == "Loja publicada"
    assert "/999/logo/" in response.json()["logo_url"]
    assert "/999/banner/" in response.json()["banner_url"]
    assert post.await_count == 2
    saved = snapshot(appearance_setup)
    assert saved["nome"] == "Loja publicada"
    assert saved["logo_url"] == response.json()["logo_url"]
    assert saved["banner_url"] == response.json()["banner_url"]
    retry = publish(appearance_setup, original, files=images(), nome="Loja publicada")
    assert retry.status_code == 409, retry.text
    assert post.await_count == 2
    assert snapshot(appearance_setup) == saved


@patch("httpx.AsyncClient.request", new_callable=AsyncMock)
@patch("httpx.AsyncClient.post", new_callable=AsyncMock)
def test_partial_storage_failure_preserves_entire_active_version(post, delete, appearance_setup):
    post.side_effect = [AsyncMock(status_code=201), AsyncMock(status_code=500)]
    delete.return_value.status_code = 200
    original = snapshot(appearance_setup)
    response = publish(appearance_setup, original, files=images(), nome="Não publicar")
    assert response.status_code == 502, response.text
    assert snapshot(appearance_setup) == original
    assert delete.await_count == 1
    removed = delete.call_args.kwargs["json"]["prefixes"]
    assert len(removed) == 1 and removed[0].startswith("999/logo/")
    assert removed[0] not in (original["logo_url"], original["banner_url"])


@patch("httpx.AsyncClient.request", new_callable=AsyncMock)
def test_removal_is_explicit_and_older_form_cannot_restore_it(delete, appearance_setup):
    delete.return_value.status_code = 200
    with SessionLocal() as db:
        context = current_restaurante_id.set(999)
        try:
            rest = db.query(Restaurante).filter_by(id=999).one()
            rest.logo_url = "https://example.test/active-logo.png"
            db.commit()
        finally:
            current_restaurante_id.reset(context)
    original = snapshot(appearance_setup)
    unchanged = publish(appearance_setup, original, subtitulo="Perfil revisto")
    assert unchanged.status_code == 200, unchanged.text
    assert unchanged.json()["logo_url"] == original["logo_url"]
    updated = snapshot(appearance_setup)
    removed = publish(appearance_setup, updated, remove_logo=True)
    assert removed.status_code == 200, removed.text
    assert removed.json()["logo_url"] is None
    assert removed.json()["cardapio_logo_path"] is None
    assert publish(appearance_setup, updated, nome="Rascunho antigo").status_code == 409
    assert snapshot(appearance_setup)["logo_url"] is None
    delete.assert_not_called()  # An external image is never deleted.


def test_plain_profile_snapshot_rejects_overwrite_and_keeps_unrelated_fields(appearance_setup):
    original = snapshot(appearance_setup)
    first = client.put("/api/cardapio-digital/config", headers=headers(appearance_setup),
                       json={"nome": "Primeiro editor", "original": original})
    assert first.status_code == 200, first.text
    stale = client.put("/api/cardapio-digital/config", headers=headers(appearance_setup),
                       json={"nome": "Editor antigo", "original": original})
    assert stale.status_code == 409, stale.text
    assert snapshot(appearance_setup)["nome"] == "Primeiro editor"


@pytest.mark.skipif(os.getenv("KOMA_PYTEST_USE_EXTERNAL_DATABASE") != "true", reason="Requires isolated PostgreSQL17")
def test_simultaneous_publications_have_one_winner(appearance_setup):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    original = snapshot(appearance_setup)
    barrier = Barrier(2)
    def save(name):
        barrier.wait(timeout=5)
        return publish(appearance_setup, original, nome=name)
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(save, ["Publicação A", "Publicação B"]))
    assert sorted(response.status_code for response in responses) == [200, 409]
    winner = next(response.json()["nome"] for response in responses if response.status_code == 200)
    assert snapshot(appearance_setup)["nome"] == winner


@patch("httpx.AsyncClient.request", new_callable=AsyncMock)
@patch("httpx.AsyncClient.post", new_callable=AsyncMock)
def test_edit_during_storage_wins_and_staged_object_is_retired(post, delete, appearance_setup):
    original = snapshot(appearance_setup)
    async def store(*args, **kwargs):
        with SessionLocal() as db:
            scope = current_restaurante_id.set(999)
            try:
                restaurant = db.query(Restaurante).filter_by(id=999).one()
                restaurant.nome = "Outro editor durante envio"
                db.commit()
            finally:
                current_restaurante_id.reset(scope)
        return AsyncMock(status_code=201)
    post.side_effect = store
    delete.return_value.status_code = 200
    response = publish(appearance_setup, original, files=images()[:1], nome="Não sobrescrever")
    assert response.status_code == 409, response.text
    saved = snapshot(appearance_setup)
    assert saved["nome"] == "Outro editor durante envio"
    assert saved["logo_url"] == original["logo_url"]
    assert saved["banner_url"] == original["banner_url"]
    assert post.await_count == delete.await_count == 1


@patch("httpx.AsyncClient.request", new_callable=AsyncMock)
@patch("httpx.AsyncClient.post", new_callable=AsyncMock)
def test_database_failure_rolls_back_profile_and_both_images(post, delete, appearance_setup, monkeypatch):
    from sqlalchemy.orm import Session
    post.return_value.status_code = 201
    delete.return_value.status_code = 200
    original = snapshot(appearance_setup)
    real_flush = Session.flush
    def fail_publish_flush(session, *args, **kwargs):
        if any(isinstance(row, Restaurante) and row.nome == "Falha banco QA" and row.logo_url
               and "/logo/" in row.logo_url for row in session.dirty):
            raise RuntimeError("synthetic database failure before commit")
        return real_flush(session, *args, **kwargs)
    monkeypatch.setattr(Session, "flush", fail_publish_flush)
    response = publish(appearance_setup, original, files=images(), nome="Falha banco QA")
    assert response.status_code == 500, response.text
    assert snapshot(appearance_setup) == original
    assert post.await_count == delete.await_count == 2


@patch("httpx.AsyncClient.request", new_callable=AsyncMock)
@patch("httpx.AsyncClient.post", new_callable=AsyncMock)
def test_publish_replaces_references_without_deleting_previously_public_objects(post, delete, appearance_setup):
    post.return_value.status_code = 201
    first = publish(appearance_setup, snapshot(appearance_setup), files=images())
    assert first.status_code == 200, first.text
    first_image_refs = snapshot(appearance_setup)
    second = publish(appearance_setup, first_image_refs, files=images())
    assert second.status_code == 200, second.text
    assert second.json()["logo_url"] != first_image_refs["logo_url"]
    assert second.json()["banner_url"] != first_image_refs["banner_url"]
    assert post.await_count == 4
    delete.assert_not_called()


@patch("httpx.AsyncClient.request", new_callable=AsyncMock)
@patch("httpx.AsyncClient.post", new_callable=AsyncMock)
def test_unknown_commit_outcome_never_removes_already_active_images(post, delete, appearance_setup, monkeypatch):
    from sqlalchemy.orm import Session

    post.return_value.status_code = 201
    original = snapshot(appearance_setup)
    real_commit = Session.commit

    def commit_then_lose_ack(session):
        changed_appearance = any(
            isinstance(row, Restaurante) and row.nome == 'Loja com confirmação perdida'
            for row in session.identity_map.values()
        )
        real_commit(session)
        if changed_appearance:
            raise RuntimeError('synthetic connection loss after commit')

    monkeypatch.setattr(Session, "commit", commit_then_lose_ack)
    response = publish(appearance_setup, original, files=images(), nome="Loja com confirmação perdida")
    assert response.status_code == 500, response.text
    current = snapshot(appearance_setup)
    assert current["nome"] == "Loja com confirmação perdida"
    assert current["logo_url"] != original["logo_url"]
    assert current["banner_url"] != original["banner_url"]
    assert post.await_count == 2
    delete.assert_not_called()


@pytest.mark.parametrize("method", ["POST", "DELETE"])
@patch("httpx.AsyncClient.request", new_callable=AsyncMock)
@patch("httpx.AsyncClient.post", new_callable=AsyncMock)
def test_legacy_asset_write_does_not_erase_new_logo(post, delete, method, appearance_setup):
    from app.config import settings

    host = settings.SUPABASE_URL
    prefix = f"{host}/storage/v1/object/public/cardapio-assets/"
    old_path = "999/logo/old.png"
    concurrent_path = "999/logo/new.png"

    def write_logo(path):
        with SessionLocal() as db:
            scope = current_restaurante_id.set(999)
            try:
                restaurant = db.query(Restaurante).filter_by(id=999).one()
                restaurant.logo_url = f"{prefix}{path}"
                restaurant.cardapio_logo_path = path
                db.commit()
            finally:
                current_restaurante_id.reset(scope)

    write_logo(old_path)

    async def concurrent_write(*args, **kwargs):
        write_logo(concurrent_path)
        return AsyncMock(status_code=201 if method == "POST" else 200)

    if method == "POST":
        post.side_effect = concurrent_write
        delete.return_value.status_code = 200
        response = client.post("/api/cardapio-digital/assets/logo", headers=headers(appearance_setup),
                               files={"file": images()[0][1]})
    else:
        delete.side_effect = concurrent_write
        response = client.delete("/api/cardapio-digital/assets/logo", headers=headers(appearance_setup))
    assert response.status_code == 409, response.text
    assert snapshot(appearance_setup)["logo_url"] == f"{prefix}{concurrent_path}"
    delete.assert_awaited_once()
    deleted = delete.call_args.kwargs["json"]["prefixes"][0]
    assert deleted != concurrent_path
    if method == "DELETE":
        assert deleted == old_path
    else:
        assert deleted != old_path


def test_public_theme_is_bounded_and_conflict_checked(appearance_setup):
    original = snapshot(appearance_setup)
    theme = {"fonte": "serif", "raio": 24, "capa": "cor", "entrega_minutos": 35}
    saved = client.put("/api/cardapio-digital/config", headers=headers(appearance_setup),
                       json={"original": original, "cor_fundo": "#faf7f2", "tema_cardapio": theme})
    assert saved.status_code == 200, saved.text
    assert snapshot(appearance_setup)["tema_cardapio"] == theme
    assert snapshot(appearance_setup)["cor_fundo"] == "#faf7f2"
    public = client.get("/api/cardapio-digital/config?restaurante_id=999")
    assert public.json()["tema_cardapio"] == theme
    assert publish(appearance_setup, original, cor_fundo="#fff").status_code == 409
    for invalid in ({"raio": 500}, {"fonte": "url(x)"}, {"capa": "video"}, {"css": "foo"}):
        result = client.put("/api/cardapio-digital/config", headers=headers(appearance_setup),
                            json={"tema_cardapio": invalid})
        assert result.status_code == 422
    assert snapshot(appearance_setup)["tema_cardapio"] == theme
