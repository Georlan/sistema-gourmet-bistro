"""HTTP webhook intake: no provider network, isolated synthetic database."""
import hmac
import json
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.exc import OperationalError

from app.database import SessionLocal
from app.main import app
from app.models import IfoodInboxEvent, MarketplaceMerchantBinding
from app.logging_security import redact_sensitive_headers
from app.services.ifood_readiness import _TEST_APP
from test_ifood_homologation_readiness import sim_env, authorized_pilot, _build_ifood_order_payload
from app.adapters.orders.ifood_order_translator import IfoodOrderTranslator
from app.services.marketplace_inbox_consumer import run_inbox_cycle
from test_marketplace_inbox_consumer import pg17_envs  # noqa: F401

PATH = '/api/webhooks/ifood'
SECRET = 'synthetic-webhook-secret'


def _client(monkeypatch, sim_env, *, presence=True):
    monkeypatch.setenv('KOMA_IFOOD_CLIENT_ID', str(_TEST_APP))
    monkeypatch.setenv('KOMA_IFOOD_CLIENT_SECRET', SECRET)
    monkeypatch.setenv('KOMA_IFOOD_PILOT_PRESENCE', '1' if presence else '0')
    monkeypatch.delenv('KOMA_IFOOD_APPROVED_CLIENT_ID', raising=False)
    return sim_env['client']


def _event(env, *, merchant=None):
    return {'id': str(uuid4()), 'orderId': str(uuid4()), 'merchantId': str(merchant or env['merchant_uuid']),
            'code': 'PLC', 'fullCode': 'PLACED', 'createdAt': '2026-12-29T12:00:00Z'}


def _post(client, payload, *, valid=True):
    raw = json.dumps(payload, indent=1).encode()
    sig = hmac.digest(SECRET.encode(), raw, 'sha256').hex() if valid else '0'*64
    return client.post(PATH, content=raw, headers={'X-IFood-Signature': sig, 'Content-Type': 'application/json'})


def _rows(rid):
    with SessionLocal(restaurante_id=rid) as db:
        return list(db.scalars(select(IfoodInboxEvent)))


def test_disabled_route_fails_closed(monkeypatch):
    monkeypatch.setenv('KOMA_IFOOD_PILOT_ENABLED', '0')
    response = TestClient(app).post(PATH, content=b'{}')
    assert response.status_code == 503
    assert response.json() == {'error': 'Webhook iFood indisponível.'}


def test_signed_webhook_commits_before_202_dedupes_and_projects_kanban(monkeypatch, sim_env, authorized_pilot):
    client = _client(monkeypatch, sim_env)
    payload = _event(sim_env)
    rid = sim_env['rid']
    response = _post(client, payload, valid=False)
    assert response.status_code == 401
    assert response.json() == {'error': 'Assinatura iFood inválida.'}
    assert not _rows(rid)
    assert _post(client, payload).status_code == 202
    assert [r.event_id for r in _rows(rid)] == [payload['id']]
    assert _post(client, payload).status_code == 202
    assert len(_rows(rid)) == 1
    assert _post(client, _event(sim_env, merchant=uuid4())).status_code == 403
    assert len(_rows(rid)) == 1

    def fetch(provider, merchant, order):
        assert provider == 'ifood' and merchant == str(sim_env['merchant_uuid'])
        from uuid import UUID
        raw = _build_ifood_order_payload(order_id=UUID(order), merchant_uuid=sim_env['merchant_uuid'])
        return IfoodOrderTranslator.translate(raw, mapping=sim_env['mapping'], restaurant_id=rid,
            expected_merchant_id=sim_env['merchant_uuid'], expected_order_id=UUID(order))

    result = run_inbox_cycle(SessionLocal, details_fetcher=fetch, worker_id='webhook-synthetic')
    assert len(result[rid]) == 1 and result[rid][0].created
    response = client.get('/comandas/delivery/pendentes', headers=sim_env['headers'])
    assert response.status_code == 200
    assert len(response.json()) == 1
    assert _post(client, payload).status_code == 202
    assert len(_rows(rid)) == 1


def test_keepalive_is_signed_granular_and_presence_opt_in(monkeypatch, sim_env, authorized_pilot):
    client = _client(monkeypatch, sim_env)
    keep = {'id': 'ping-test', 'code': 'KEEPALIVE', 'fullCode': 'KEEPALIVE',
            'merchantIds': [str(uuid4()), str(sim_env['merchant_uuid']), str(sim_env['merchant_uuid'])]}
    assert _post(client, keep, valid=False).status_code == 401
    result = _post(client, keep)
    assert result.status_code == 200
    assert result.json() == {'merchantIds': [str(sim_env['merchant_uuid'])]}
    assert not _rows(sim_env['rid'])
    monkeypatch.setenv('KOMA_IFOOD_PILOT_PRESENCE', '0')
    assert _post(client, keep).json() == {'merchantIds': []}
    keep.pop('merchantIds')
    assert _post(client, keep).status_code == 400


def test_oversize_invalid_json_and_revoked_binding(monkeypatch, sim_env, authorized_pilot):
    client = _client(monkeypatch, sim_env)
    raw = b'x' * (128 * 1024 + 1)
    sig = hmac.digest(SECRET.encode(), raw, 'sha256').hex()
    assert client.post(PATH, content=raw, headers={'X-IFood-Signature': sig}).status_code == 413
    raw = b'not-json'
    sig = hmac.digest(SECRET.encode(), raw, 'sha256').hex()
    assert client.post(PATH, content=raw, headers={'X-IFood-Signature': sig}).status_code == 400
    with SessionLocal(restaurante_id=sim_env['rid']) as db:
        row = db.query(MarketplaceMerchantBinding).filter_by(merchant_id=str(sim_env['merchant_uuid'])).one()
        row.active = False
        db.commit()
    assert _post(client, _event(sim_env)).status_code == 403
    assert not _rows(sim_env['rid'])


def test_storage_failure_is_not_acknowledged(monkeypatch, sim_env, authorized_pilot):
    client = _client(monkeypatch, sim_env)
    from app.services import ifood_event_ingress
    original = ifood_event_ingress.store_ifood_events
    def fail_after_insert(*args, **kwargs):
        original(*args, **kwargs)
        raise OperationalError('synthetic', {}, Exception('synthetic'))
    monkeypatch.setattr(ifood_event_ingress, 'store_ifood_events', fail_after_insert)
    payload = _event(sim_env)
    response = _post(client, payload)
    assert response.status_code == 503
    assert response.json() == {'error': 'Não foi possível persistir o evento iFood.'}
    assert not _rows(sim_env['rid'])
    monkeypatch.setattr(ifood_event_ingress, 'store_ifood_events', original)
    assert _post(client, payload).status_code == 202
    assert len(_rows(sim_env['rid'])) == 1


def test_pg17_signed_replay_and_tenant_isolation(monkeypatch, pg17_envs):
    from concurrent.futures import ThreadPoolExecutor
    from app.routes import ifood_webhook
    from test_marketplace_inbox_consumer import _seed_tenant, _new_rid
    owner = pg17_envs['owner_sessions']
    sessions = pg17_envs['runtime_sessions']
    rid, other = _new_rid(), _new_rid()
    merchant, other_merchant = uuid4(), uuid4()
    for tenant, mid in ((rid, merchant), (other, other_merchant)):
        seed = _seed_tenant(owner, rid=tenant, merchant_id=str(mid))
        with sessions(restaurante_id=tenant) as db:
            binding = db.get(MarketplaceMerchantBinding, seed['binding_id'])
            binding.authorization_status = 'authorized'
            binding.authorized_modules = {'events': True, 'order': True}
            db.commit()
    monkeypatch.setattr(ifood_webhook, 'SessionLocal', sessions)
    monkeypatch.setenv('KOMA_IFOOD_PILOT_ENABLED', '1')
    monkeypatch.setenv('KOMA_IFOOD_PILOT_ENVIRONMENT', 'test')
    monkeypatch.setenv('KOMA_IFOOD_PILOT_RESTAURANT_ID', str(rid))
    monkeypatch.setenv('KOMA_IFOOD_PILOT_MERCHANT_ID', str(merchant))
    client = _client(monkeypatch, {'client': TestClient(app)})
    event = _event({'merchant_uuid': merchant})
    with ThreadPoolExecutor(max_workers=4) as pool:
        statuses = list(pool.map(lambda _: _post(TestClient(app), event).status_code, range(8)))
    assert statuses == [202] * 8
    assert _post(client, _event({'merchant_uuid': other_merchant})).status_code == 403
    with sessions(restaurante_id=rid) as db:
        assert db.scalars(select(IfoodInboxEvent.event_id)).all() == [event['id']]
    with sessions(restaurante_id=other) as db:
        assert not db.scalars(select(IfoodInboxEvent.event_id)).all()



def test_pg17_webhook_aborts_contended_binding_and_retries(monkeypatch, pg17_envs):
    from concurrent.futures import ThreadPoolExecutor
    from app.routes import ifood_webhook
    from test_marketplace_inbox_consumer import _seed_tenant, _new_rid

    sessions = pg17_envs['runtime_sessions']
    rid, merchant = _new_rid(), uuid4()
    seed = _seed_tenant(pg17_envs['owner_sessions'], rid=rid, merchant_id=str(merchant))
    with sessions(restaurante_id=rid) as db:
        binding = db.get(MarketplaceMerchantBinding, seed['binding_id'])
        binding.authorization_status = 'authorized'
        binding.authorized_modules = {'events': True, 'order': True}
        db.commit()
    monkeypatch.setattr(ifood_webhook, 'SessionLocal', sessions)
    monkeypatch.setenv('KOMA_IFOOD_PILOT_ENABLED', '1')
    monkeypatch.setenv('KOMA_IFOOD_PILOT_ENVIRONMENT', 'test')
    monkeypatch.setenv('KOMA_IFOOD_PILOT_RESTAURANT_ID', str(rid))
    monkeypatch.setenv('KOMA_IFOOD_PILOT_MERCHANT_ID', str(merchant))
    client = _client(monkeypatch, {'client': TestClient(app)})
    event = _event({'merchant_uuid': merchant})
    with ThreadPoolExecutor(max_workers=1) as pool:
        with sessions(restaurante_id=rid) as db:
            db.scalars(select(MarketplaceMerchantBinding)
                       .where(MarketplaceMerchantBinding.merchant_id == str(merchant))
                       .with_for_update()).one()
            try:
                response = pool.submit(_post, client, event).result(timeout=4)
                assert response.status_code == 503
                assert response.json() == {'error': 'Não foi possível persistir o evento iFood.'}
                assert not db.scalars(select(IfoodInboxEvent.event_id)).all()
            finally:
                db.rollback()  # release lock even if timeout/regression occurs
    assert _post(client, event).status_code == 202
    with sessions(restaurante_id=rid) as db:
        assert db.scalars(select(IfoodInboxEvent.event_id)).all() == [event['id']]


def test_missing_secret_and_wrong_environment_fail_before_database(monkeypatch, sim_env, authorized_pilot):
    client = _client(monkeypatch, sim_env)
    from app.routes import ifood_webhook
    def unexpected_database(*args, **kwargs):
        raise AssertionError('unauthenticated request must not open a DB session')
    monkeypatch.setattr(ifood_webhook, 'SessionLocal', unexpected_database)
    assert _post(client, _event(sim_env), valid=False).status_code == 401
    monkeypatch.delenv('KOMA_IFOOD_CLIENT_SECRET')
    assert _post(client, _event(sim_env)).status_code == 503
    monkeypatch.setenv('KOMA_IFOOD_CLIENT_SECRET', SECRET)
    monkeypatch.setenv('ENVIRONMENT', 'production')
    assert _post(client, _event(sim_env)).status_code == 503
    assert redact_sensitive_headers({'X-IFood-Signature': 'sensitive'})['X-IFood-Signature'] == '[REDACTED]'
