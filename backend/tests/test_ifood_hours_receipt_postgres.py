"""Receipt durability, concurrent claims and RLS in a local migrated PG17."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import pytest
from sqlalchemy import text

from app.database import SessionLocal, engine
from app.models import MarketplaceMerchantBinding, Restaurante
from app.services.ifood_hours_receipt import HoursReceiptRepository
from app.services.ifood_readiness import _TEST_APP
from app.services.ifood_sandbox import _current

pytestmark = pytest.mark.skipif(
    engine.dialect.name != "postgresql" or engine.url.database not in {"koma_ifood_test", "koma_hours_test"},
    reason="Requer PostgreSQL 17 local migrado e role runtime restrita",
)


def test_hours_receipt_cross_session_claim_is_unique_and_tenant_isolated(monkeypatch):
    rid = 91_000 + uuid4().int % 1_000_000_000
    other = rid + 1
    merchant = str(uuid4())
    with engine.connect() as c:
        assert c.scalar(text("SELECT current_setting('server_version_num')::int / 10000")) == 17
        assert c.scalar(text("SELECT NOT rolsuper AND NOT rolbypassrls AND pg_has_role(current_user, 'koma_app', 'member') FROM pg_roles WHERE rolname=current_user"))
        assert c.scalar(text("SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid='public.marketplace_merchant_bindings'::regclass"))
    for tenant in (rid, other):
        with SessionLocal(restaurante_id=tenant) as db:
            db.add(Restaurante(id=tenant, nome=f"QA {tenant}", plano="premium"))
            db.flush()
            db.add(MarketplaceMerchantBinding(restaurante_id=tenant, provider="ifood",
                                              merchant_id=merchant if tenant == rid else str(uuid4()),
                                              environment="test", active=True, auto_accept=False,
                                              authorization_status="authorized",
                                              authorized_modules={"order": True, "events": True, "merchant": True}))
            db.commit()
    for key, value in dict(PILOT_ENVIRONMENT="test", PILOT_RESTAURANT_ID=str(rid), PILOT_MERCHANT_ID=merchant,
                           CLIENT_ID=str(_TEST_APP), CLIENT_SECRET="fixture").items():
        monkeypatch.setenv("KOMA_IFOOD_" + key, value)
    with SessionLocal(restaurante_id=rid) as db:
        scope = _current(db, rid, "merchant")
    target = [{"dayOfWeek": "SATURDAY", "start": "10:00:00", "duration": 540}]
    barrier = Barrier(2)

    def claim(n):
        repo = HoursReceiptRepository(scope)
        barrier.wait(timeout=10)
        try:
            return repo.claim(str(n) * 64, [], target)
        except ValueError:
            return None

    with ThreadPoolExecutor(max_workers=2) as workers:
        attempts = list(workers.map(claim, [1, 2]))
    winner, = [attempt for attempt in attempts if attempt is not None]
    repo = HoursReceiptRepository(scope)
    assert repo.read() == winner
    with SessionLocal(restaurante_id=other) as db:
        assert db.scalar(text("SELECT count(*) FROM marketplace_merchant_bindings WHERE merchant_id=:mid"), {"mid": merchant}) == 0
        assert db.execute(text("UPDATE marketplace_merchant_bindings SET merchant_hours_receipt='{}' WHERE merchant_id=:mid"), {"mid": merchant}).rowcount == 0
        db.commit()
    # A crash between claim and response is not an accepted write, even if
    # another actor happened to make the target visible. Never auto-release it.
    assert repo.reconcile(winner, target)["status"] == "sending"
    with pytest.raises(ValueError):
        repo.claim("3" * 64, [], target)
    accepted = repo.transition(winner, "pending", from_status="sending")
    assert repo.reconcile(accepted, [])["status"] == "pending"
    confirmed = repo.reconcile(accepted, target)
    assert confirmed["status"] == "matched"
    assert HoursReceiptRepository(scope).read() == confirmed
