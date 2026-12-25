"""Contrato: desligar retirada online não pode desativar venda no balcão."""
from tests.characterization.orders.fixtures import CHAR_RESTAURANT_ID, char_client, char_setup
import pytest


@pytest.fixture(autouse=True)
def restore_channel_fixture(char_setup):
    from app.database import SessionLocal, tenant_session_scope
    from app.models import ConfiguracaoRestaurante, CaixaTurno
    rid = CHAR_RESTAURANT_ID
    with SessionLocal() as db, tenant_session_scope(db, rid):
        cfg = db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=rid).one()
        original = cfg.tipos_pedido_online_ativos, cfg.delivery_ativo
        shift = db.query(CaixaTurno).filter_by(restaurante_id=rid, status="aberto").first()
        shift_id = shift.id if shift else None
    yield
    with SessionLocal() as db, tenant_session_scope(db, rid):
        cfg = db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=rid).one()
        cfg.tipos_pedido_online_ativos, cfg.delivery_ativo = original
        if shift_id is not None:
            db.query(CaixaTurno).filter_by(id=shift_id, restaurante_id=rid).update({"status": "aberto"})
        db.commit()


def test_online_pickup_toggle_preserves_pos_counter_sale(char_client, char_setup):
    headers = char_setup['headers']
    pos = {'tipo': 'balcao', 'itens': [{'produto_id': 'prod-char-simples'}]}
    web = {'restaurante_id': CHAR_RESTAURANT_ID, 'cliente_nome': 'Cliente QA',
           'cliente_telefone': '11999990001', 'tipo_pedido': 'retirada',
           'itens': [{'produto_id': 'prod-char-simples', 'quantidade': 1, 'modificador_ids': []}]}
    assert char_client.post('/comandas/venda-direta', headers=headers, json=pos).status_code == 201
    before = char_client.post('/cardapio/pedidos', json=web)
    assert before.status_code == 201, before.text
    toggle = char_client.put('/api/online-orders/order-types', headers=headers,
                             json={'tipos_pedido_ativos': ['delivery', 'consumo_local'], 'expected_types': ['delivery', 'retirada', 'consumo_local']})
    assert toggle.status_code == 200, toggle.text
    denied = char_client.post('/cardapio/pedidos', json=web)
    assert denied.status_code == 409, denied.text
    counter = char_client.post('/comandas/venda-direta', headers=headers, json=pos)
    assert counter.status_code == 201, counter.text


def test_pause_must_not_report_online_dine_in_active(char_client, char_setup):
    headers = char_setup['headers']
    configured = char_client.put('/api/online-orders/order-types', headers=headers,
        json={'tipos_pedido_ativos': ['delivery', 'retirada', 'consumo_local'], 'expected_types': ['delivery', 'retirada', 'consumo_local']})
    assert configured.status_code == 200, configured.text
    response = char_client.post('/api/online-orders/pause', headers=headers,
        json={'reason': 'Pausa sintética', 'duration_minutes': 30})
    assert response.status_code == 200, response.text
    try:
        data = response.json()
        assert data['effective_channels']['consumo_local']['effective'] == 'paused_with_store', data['effective_channels']
    finally:
        char_client.post('/api/online-orders/resume', headers=headers, json={'reason': 'Encerrar teste'})


def test_concurrent_operator_cannot_overwrite_newer_online_channels(char_client, char_setup):
    from app.database import SessionLocal, tenant_session_scope
    from app.models import Usuario
    from app.security import create_access_token
    rid = CHAR_RESTAURANT_ID
    with SessionLocal() as db, tenant_session_scope(db, rid):
        operator = Usuario(id='qa-second-channel-operator', restaurante_id=rid,
                           nome='Operador QA B', email='qa-channel-b@example.test',
                           cargo='caixa', role='caixa', status='ativo')
        db.add(operator)
        db.commit()
        token = create_access_token(subject=operator.id, restaurante_id=rid, role='caixa')
    endpoint = '/api/online-orders/order-types'
    initial = ['delivery', 'retirada', 'consumo_local']
    a = char_setup['headers']
    b = {'Authorization': f'Bearer {token}'}
    assert char_client.put(endpoint, headers=a, json={'tipos_pedido_ativos': initial, 'expected_types': initial}).status_code == 200
    assert char_client.put(endpoint, headers=a, json={
        'tipos_pedido_ativos': ['delivery', 'consumo_local'], 'expected_types': initial}).status_code == 200
    stale = char_client.put(endpoint, headers=b, json={
        'tipos_pedido_ativos': ['retirada', 'consumo_local'], 'expected_types': initial})
    assert stale.status_code == 409, stale.text
    current = char_client.get('/api/online-orders/control', headers=b).json()
    assert set(current['tipos_pedido_ativos']) == {'delivery', 'consumo_local'}
    public = char_client.get(f'/api/cardapio-digital/public?restaurante_id={rid}')
    assert public.status_code == 200, public.text
    assert set(public.json()['restaurante']['tipos_pedido_ativos']) == {'delivery', 'consumo_local'}


def test_effective_online_channels_respect_delivery_and_cash_gate(char_client, char_setup):
    from app.database import SessionLocal, tenant_session_scope
    from app.models import CaixaTurno, ConfiguracaoRestaurante
    headers = char_setup['headers']
    rid = CHAR_RESTAURANT_ID
    assert char_client.put('/api/online-orders/order-types', headers=headers,
        json={'tipos_pedido_ativos': ['delivery', 'retirada', 'consumo_local'], 'expected_types': ['delivery', 'retirada', 'consumo_local']}).status_code == 200
    with SessionLocal() as db, tenant_session_scope(db, rid):
        cfg = db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=rid).one()
        cfg.delivery_ativo = False
        db.commit()
    status = char_client.get('/api/online-orders/control', headers=headers).json()
    assert status['effective_channels']['delivery']['effective'] == 'unavailable'
    assert status['effective_channels']['retirada']['effective'] == 'active'
    with SessionLocal() as db, tenant_session_scope(db, rid):
        db.query(CaixaTurno).filter_by(restaurante_id=rid, status='aberto').update({'status': 'fechado'})
        db.commit()
    status = char_client.get('/api/online-orders/control', headers=headers).json()
    assert all(channel['effective'] == 'unavailable' for channel in status['effective_channels'].values())
