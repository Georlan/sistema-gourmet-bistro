"""Additional pause-specific RLS proof, using the same real restricted role."""
import pytest
from sqlalchemy import text

from app.database import SessionLocal, engine
from app.models import Restaurante
from app.services.ifood_pause_receipt import PauseReceiptRepository, proposal
from test_ifood_pause_receipt import sandbox, pause_command

pytestmark = pytest.mark.skipif(
    engine.dialect.name != 'postgresql' or engine.url.database != 'koma_ifood_test',
    reason='Requer PostgreSQL 17 local migrado e role runtime restrita',
)


def test_pause_receipt_pg_rls_prevents_other_tenant_read_and_update(sandbox):
    scope, _, writes, _ = sandbox
    rid = scope.config.restaurant_id
    other = rid + 1
    merchant = str(scope.config.merchant_id)
    with engine.connect() as c:
        assert c.scalar(text("SELECT current_setting('server_version_num')::int / 10000")) == 17
        assert c.scalar(text("SELECT NOT rolsuper AND NOT rolbypassrls AND pg_has_role(current_user, 'koma_app', 'member') FROM pg_roles WHERE rolname=current_user"))
        assert c.scalar(text("SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid='public.marketplace_merchant_bindings'::regclass"))
    with SessionLocal(restaurante_id=other) as db:
        db.add(Restaurante(id=other, nome="Outro QA", plano="premium"))
        db.commit()
    repo=PauseReceiptRepository(scope)
    claim=repo.claim("pause",[],proposal(pause_command("0"*64).pause),"pause")
    result=repo.transition(claim,"uncertain",from_status="sending")
    with SessionLocal(restaurante_id=other) as db:
        assert db.scalar(text("SELECT count(*) FROM marketplace_merchant_bindings WHERE merchant_id=:mid"), {"mid":merchant}) == 0
        assert db.execute(text("UPDATE marketplace_merchant_bindings SET merchant_pause_receipt='{}' WHERE merchant_id=:mid"), {"mid":merchant}).rowcount == 0
        db.commit()
    assert repo.read() == result and result["status"] == "uncertain"
    assert writes == []
