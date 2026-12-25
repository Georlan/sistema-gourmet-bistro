"""Operação presencial independente do cardápio online, sem apagar atendimentos."""
from app.database import SessionLocal, tenant_session_scope
from app.models import ConfiguracaoRestaurante, Mesa, ActivityLog, Comanda
from app.security import create_access_token
from tests.characterization.orders.fixtures import CHAR_RESTAURANT_ID, char_client, char_setup
import pytest

RID = CHAR_RESTAURANT_ID
URL = '/caixa/configuracoes/atendimento-presencial'


def _waiter_headers():
    return {'Authorization':'Bearer '+create_access_token(subject='usr-char-garcom', restaurante_id=RID, role='garcom')}


def _configure(modes, online=None):
    with SessionLocal() as db, tenant_session_scope(db, RID):
        cfg = db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=RID).one()
        cfg.tipos_pedido_ativos = modes
        cfg.tipos_pedido_online_ativos = online
        db.commit()


@pytest.fixture(autouse=True)
def restore_model(char_setup):
    with SessionLocal() as db, tenant_session_scope(db, RID):
        cfg = db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=RID).one()
        before = cfg.tipos_pedido_ativos, cfg.tipos_pedido_online_ativos
    yield
    _configure(*before)


def test_dark_kitchen_can_enable_salon_without_activating_online_local(char_client, char_setup):
    _configure(['delivery','retirada'])
    headers = char_setup['headers']
    with SessionLocal() as db, tenant_session_scope(db, RID):
        before = db.query(Mesa).filter_by(restaurante_id=RID).count()
    response = char_client.put(URL, headers=headers, json={'enabled':True,'expected_order_types':['delivery','retirada']})
    assert response.status_code == 200, response.text
    assert set(response.json()['tipos_pedido_ativos']) == {'delivery','retirada','consumo_local'}
    online = char_client.get('/api/online-orders/control',headers=headers).json()
    assert set(online['tipos_pedido_ativos']) == {'delivery','retirada'}
    rejected = char_client.put(URL,headers=headers,json={'enabled':False,'expected_order_types':['delivery','retirada']})
    assert rejected.status_code == 409
    with SessionLocal() as db, tenant_session_scope(db, RID):
        assert db.query(Mesa).filter_by(restaurante_id=RID).count() == before
        assert db.query(ActivityLog).filter_by(restaurante_id=RID,action='PRESENTIAL_MODE_UPDATE').count() == 1
    assert char_client.put(URL,headers=headers,json={'enabled':False,'expected_order_types':['delivery','retirada','consumo_local']}).status_code == 200
    assert char_client.put(URL,headers=_waiter_headers(),json={'enabled':True,'expected_order_types':['delivery','retirada']}).status_code == 403


def test_waiter_cannot_create_presential_when_disabled_and_can_complete_existing(char_client, char_setup):
    _configure(['delivery','retirada','consumo_local'])
    waiter = _waiter_headers()
    with SessionLocal() as db, tenant_session_scope(db, RID):
        db.add(Mesa(id=918,restaurante_id=RID,capacidade=2,nome="Mesa QA modelo"))
        db.commit()
    payload = {'tipo':'Consumo no Local','mesa_id':918,'garcom_id':'usr-char-garcom','identificador':'QA-lifecycle-model'}
    command = char_client.post('/comandas/',headers=waiter,json=payload)
    assert command.status_code == 201,command.text
    cid = command.json()['id']
    launch = {'garcom_id':'usr-char-garcom','itens':[{'produto_id':'prod-char-refri'}], 'idempotency_key':'qa-model-launch-123'}
    initial = char_client.post(f'/comandas/{cid}/lancamentos',headers=waiter,json=launch)
    assert initial.status_code == 201, initial.text
    _configure(['delivery','retirada'])
    denied = char_client.post('/comandas/',headers=waiter,json={**payload,'identificador':'QA-nova-proibida'})
    assert denied.status_code == 409,denied.text
    denied_launch = char_client.post(f'/comandas/{cid}/lancamentos',headers=waiter,json={**launch,'idempotency_key':'qa-model-launch-456'})
    assert denied_launch.status_code == 409,denied_launch.text
    denied_modifiers=char_client.post(f'/cardapio/modificadores/lancamentos/{cid}',headers=waiter,json={**launch,'idempotency_key':'qa-model-modifiers-456'})
    assert denied_modifiers.status_code == 409,denied_modifiers.text
    replay = char_client.post(f'/comandas/{cid}/lancamentos',headers=waiter,json=launch)
    assert replay.status_code == 201 and replay.json()['id'] == initial.json()['id']
    readback=char_client.get(f'/comandas/{cid}',headers=waiter)
    assert readback.status_code == 200,readback.text
    finish = char_client.put(f'/comandas/{cid}/pedir-conta',headers=waiter)
    assert finish.status_code == 200,finish.text
    pickup=char_client.post('/comandas/',headers=waiter,json={'tipo':'Retirada','garcom_id':'usr-char-garcom','identificador':'QA-retirada'})
    assert pickup.status_code == 201,pickup.text
    # Reabrir uma conta de salão já encerrada não pode criar nova operação presencial.
    with SessionLocal() as db, tenant_session_scope(db,RID):
        db.get(Comanda,cid).fechada = True
        db.commit()
    reopened=char_client.put(f'/comandas/{cid}/reabrir',headers=char_setup['headers'])
    assert reopened.status_code==409,reopened.text


def test_salon_only_cannot_disable_last_global_modality(char_client, char_setup):
    _configure(['consumo_local'])
    response=char_client.put(URL,headers=char_setup['headers'],json={'enabled':False,'expected_order_types':['consumo_local']})
    assert response.status_code==409,response.text
    with SessionLocal() as db, tenant_session_scope(db,RID):
        assert db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=RID).one().tipos_pedido_ativos==['consumo_local']


def test_legacy_null_and_physical_reenable_do_not_enable_web_local(char_client,char_setup):
    _configure(None)
    h=char_setup['headers']
    turned_off=char_client.put(URL,headers=h,json={'enabled':False,'expected_order_types':None})
    assert turned_off.status_code==200,turned_off.text
    result=char_client.put(URL,headers=h,json={'enabled':True,'expected_order_types':turned_off.json()['tipos_pedido_ativos']})
    assert result.status_code==200,result.text
    status=char_client.get('/api/online-orders/control',headers=h).json()
    assert 'consumo_local' not in status['tipos_pedido_ativos']
    with SessionLocal() as db, tenant_session_scope(db,RID):
        assert 'consumo_local' in db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=RID).one().tipos_pedido_ativos


def test_reopening_salon_never_resumes_previous_online_local_preference(char_client,char_setup):
    _configure(['delivery','retirada','consumo_local'], ['delivery','consumo_local'])
    h=char_setup['headers']
    off=char_client.put(URL,headers=h,json={'enabled':False,'expected_order_types':['delivery','retirada','consumo_local']})
    assert off.status_code==200,off.text
    on=char_client.put(URL,headers=h,json={'enabled':True,'expected_order_types':off.json()['tipos_pedido_ativos']})
    assert on.status_code==200,on.text
    status=char_client.get('/api/online-orders/control',headers=h).json()
    assert status['tipos_pedido_ativos']==['delivery']
