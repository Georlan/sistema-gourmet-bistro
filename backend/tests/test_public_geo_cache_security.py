import pytest
from pydantic import ValidationError

from app.schemas import CardapioItemPedido
from app.services import public_geo_cache


def test_modificador_ids_rejects_oversized_payload():
    with pytest.raises(ValidationError):
        CardapioItemPedido(
            produto_id="prod-1",
            quantidade=1,
            modificador_ids=[f"m-{i}" for i in range(101)],
        )

    item = CardapioItemPedido(
        produto_id="prod-1",
        quantidade=1,
        modificador_ids=[f"m-{i}" for i in range(10)],
    )
    assert len(item.modificador_ids or []) == 10


def test_cep_negative_cache_avoids_repeated_upstream_calls(monkeypatch):
    public_geo_cache._cep_cache.clear()
    calls = {"viacep": 0, "brasilapi": 0}

    def fake_viacep(_cep):
        calls["viacep"] += 1
        return None

    def fake_brasilapi(_cep):
        calls["brasilapi"] += 1
        return None

    monkeypatch.setattr(public_geo_cache, "_fetch_viacep", fake_viacep)
    monkeypatch.setattr(public_geo_cache, "_fetch_brasilapi", fake_brasilapi)

    assert public_geo_cache.lookup_postal_code_cached("99999999") is None
    assert public_geo_cache.lookup_postal_code_cached("99999999") is None
    assert calls == {"viacep": 1, "brasilapi": 1}


def test_public_geo_rate_limit_blocks_after_threshold():
    public_geo_cache._rate_buckets.clear()
    for _ in range(3):
        allowed, retry_after = public_geo_cache.check_public_geo_rate_limit("cep", "198.51.100.7", limit=3, window_seconds=60.0)
        assert allowed is True
        assert retry_after == 0

    allowed, retry_after = public_geo_cache.check_public_geo_rate_limit("cep", "198.51.100.7", limit=3, window_seconds=60.0)
    assert allowed is False
    assert retry_after >= 1

    # Outro IP continua isolado
    allowed_other, _ = public_geo_cache.check_public_geo_rate_limit("cep", "198.51.100.8", limit=3, window_seconds=60.0)
    assert allowed_other is True
