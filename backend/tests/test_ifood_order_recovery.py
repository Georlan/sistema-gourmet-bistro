"""No external requests. Exercise the same app role as the supervised process."""
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
from uuid import uuid4

import pytest
from sqlalchemy import select, text

from app.adapters.orders.ifood_api import IfoodAPIError
from app.adapters.orders.ifood_order_payload import parse_ifood_order
from app.crypt import cipher
from app.database import SessionLocal, TenantScopeError
from app.models import IfoodOrderRecovery, MarketplaceMerchantBinding, Restaurante
from app.services.ifood_order_recovery import clear_recovery, expire_recoveries, load_or_fetch_order
from app.services.ifood_pilot import IfoodPilotConfig, _require_only_binding


@pytest.fixture
def recovery():
    rid = 200_000_000 + uuid4().int % 100_000_000
    cfg = IfoodPilotConfig(rid, uuid4(), enabled=True)
    oid = uuid4()
    with SessionLocal(restaurante_id=rid) as db:
        db.add(Restaurante(id=rid, nome="Bancada de retomada", account_type="test"))
        db.flush()
        db.add(MarketplaceMerchantBinding(
            restaurante_id=rid, provider="ifood", merchant_id=str(cfg.merchant_id),
            authorization_status="authorized", authorized_modules={"order": True, "events": True},
        ))
        db.commit()

    class Fake:
        calls = 0
        error = None

        def get_order(self, order_id, *, merchant_id):
            self.calls += 1
            if self.error:
                raise self.error
            raw = json.loads((Path(__file__).parent / "fixtures/ifood_prepaid_platform_fee.json").read_text())
            raw.update(id=str(order_id), merchant={"id": str(merchant_id)}, extra="discard-me")
            raw["delivery"]["pickupCode"] = "discard-me"
            raw["customer"]["documentNumber"] = "discard-me"
            return raw

    api = Fake()

    def fetch():
        return load_or_fetch_order(
            SessionLocal, config=cfg, order_id=oid, api=api,
            guard=lambda db: _require_only_binding(db, cfg, lock=True),
        )
    return cfg, oid, api, fetch


def test_detail_scoped_encrypted_and_atomic_cleanup(recovery):
    cfg, oid, api, fetch = recovery
    first = fetch()
    second = fetch()
    assert api.calls == 1
    assert parse_ifood_order(
        second, expected_order_id=oid, expected_merchant_id=cfg.merchant_id,
    ).items == parse_ifood_order(first, expected_order_id=oid, expected_merchant_id=cfg.merchant_id).items
    assert second["customer"]["phone"] == first["customer"]["phone"]["number"]
    key = (cfg.restaurant_id, str(cfg.merchant_id), str(oid))
    with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
        record = db.get(IfoodOrderRecovery, key)
        assert "Cliente Teste" not in record.ciphertext
        assert b"discard-me" not in cipher.decrypt(record.ciphertext.encode())
        clear_recovery(db, restaurant_id=key[0], merchant_id=key[1], order_id=key[2])
        db.rollback()
    assert fetch() == second
    with SessionLocal(restaurante_id=cfg.restaurant_id + 1) as db:
        with pytest.raises(TenantScopeError):
            expire_recoveries(db, cfg)
        if db.get_bind().dialect.name == "postgresql":
            assert db.scalar(text("SELECT row_security_active('ifood_order_recovery')"))
            assert db.scalar(text("SELECT count(*) FROM ifood_order_recovery WHERE order_id=:oid"), {"oid": str(oid)}) == 0
    with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
        clear_recovery(db, restaurant_id=key[0], merchant_id=key[1], order_id=key[2])
        db.commit()
        assert db.get(IfoodOrderRecovery, key) is None


@pytest.mark.parametrize("problem", ["tamper", "reauthorize", "expire", "timeout", "forbidden"])
def test_recovery_never_refetches_uncertain_expired_or_changed_detail(recovery, problem, monkeypatch):
    cfg, oid, api, fetch = recovery
    if problem in ("timeout", "forbidden"):
        api.error = IfoodAPIError("order", problem, status=403 if problem == "forbidden" else None)
        with pytest.raises(IfoodAPIError):
            fetch()
        api.error = None
    else:
        fetch()
    with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
        record = db.get(IfoodOrderRecovery, (cfg.restaurant_id, str(cfg.merchant_id), str(oid)))
        if problem == "tamper":
            record.ciphertext = "corrompido"
        elif problem == "reauthorize":
            binding = db.scalar(select(MarketplaceMerchantBinding).filter_by(restaurante_id=cfg.restaurant_id))
            binding.updated_at = datetime.now(timezone.utc) + timedelta(minutes=1)
        elif problem == "expire":
            class Future(datetime):
                @classmethod
                def now(cls, tz=None):
                    return datetime.now(tz) + timedelta(minutes=9)

            monkeypatch.setattr("app.services.ifood_order_recovery.datetime", Future)
            assert expire_recoveries(db, cfg) == 1
            assert record.ciphertext is None
        db.commit()
    with pytest.raises(ValueError, match="ifood_detail_"):
        fetch()
    assert api.calls == 1


@pytest.mark.parametrize("status", [404, 429, 503])
def test_only_explicit_retryable_refusal_allows_new_detail_attempt(recovery, status):
    _, _, api, fetch = recovery
    api.error = IfoodAPIError("order", "rejected", status=status)
    with pytest.raises(IfoodAPIError):
        fetch()
    api.error = None
    assert fetch()["isTest"] is True
    assert fetch()["isTest"] is True
    assert api.calls == 2
