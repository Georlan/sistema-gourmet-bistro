from datetime import datetime, timezone
from types import SimpleNamespace
from fastapi import HTTPException
from app.database import current_restaurante_id
from app.routes.waiter_history import list_own_history, own_history_detail

from app.database import SessionLocal
from app.models import CaixaTurno, Comanda, Item, Lancamento
from app.operational_models import AtendimentoMesa, LancamentoIdentidade
from app.security import create_access_token
from tests.characterization.orders.fixtures import CHAR_RESTAURANT_ID, char_client, char_setup


def test_history_is_own_paginated_local_day_with_official_identity_and_detail(char_client, char_setup, monkeypatch):
    monkeypatch.setattr("app.routes.waiter_history.get_operational_now", lambda: datetime(2026, 10, 24, 16, tzinfo=timezone.utc))
    db = SessionLocal()
    try:
        check = Comanda(id='history-check', restaurante_id=CHAR_RESTAURANT_ID, mesa_id=1, garcom_id='usr-char-admin', tipo='Consumo no Local', fechada=True, numero_pedido=124)
        db.add(check)
        db.add(AtendimentoMesa(id='history-session', restaurante_id=CHAR_RESTAURANT_ID, numero_conta=124, periodo_ref='2026-10', mesa_id=1))
        db.flush()
        for index, (user, stamp) in enumerate([('usr-char-garcom', '2026-10-24T02:59:59'), ('usr-char-garcom', '2026-10-24T03:00:00'), ('usr-char-admin', '2026-10-24T13:00:00'), ('usr-char-garcom', '2026-10-24T14:00:00'), ('usr-char-garcom', '2026-10-24T15:00:00')]):
            launch_id = f'history-{index}'
            db.add(Lancamento(id=launch_id, restaurante_id=CHAR_RESTAURANT_ID, comanda_id=check.id, garcom_id=user, timestamp=datetime.fromisoformat(stamp), origem='garcom'))
            db.flush()
            db.add(Item(id=f'history-item-{index}', restaurante_id=CHAR_RESTAURANT_ID, comanda_id=check.id, lancamento_id=launch_id, produto_id='prod-char-simples', preco_unit=42, observacao='Sem cebola', cliente_nome='Ana', status='entregue'))
        db.add(LancamentoIdentidade(restaurante_id=CHAR_RESTAURANT_ID, atendimento_id='history-session', lancamento_id='history-4', sequencia=27))
        shift = db.query(CaixaTurno).filter_by(restaurante_id=CHAR_RESTAURANT_ID, status='aberto').one()
        shift_id, initial_open = shift.id, shift.aberto_em
        shift.aberto_em = datetime(2026, 10, 24, 2, 0)
        db.commit()
        token = create_access_token(subject='usr-char-garcom', restaurante_id=CHAR_RESTAURANT_ID, role='garcom')
        headers = {'Authorization': f'Bearer {token}'}
        page = char_client.get('/garcom/historico?dia=2026-10-24&limite=2', headers=headers)
        assert page.status_code == 200, page.text
        rows = page.json()['items']
        assert [row['id'] for row in rows] == ['history-4', 'history-3']
        assert rows[0]['pedido'] == '124-AA'
        assert rows[0]['horario'] == '2026-10-24T15:00:00+00:00'
        assert rows[0]['itens_count'] == 1
        next_page = char_client.get('/garcom/historico?dia=2026-10-24&limite=2&antes=history-3', headers=headers)
        assert [row['id'] for row in next_page.json()['items']] == ['history-1']
        assert next_page.json()['items'][0]['pedido'] is None
        assert next_page.json()['next_cursor'] is None
        current = char_client.get('/garcom/historico?periodo=turno&limite=3', headers=headers)
        assert current.status_code == 200, current.text
        assert current.json()['dia'] == '2026-10-23'
        assert current.json()['hoje'] == '2026-10-24'
        assert current.json()['turno_id'] == shift.id
        assert [row['id'] for row in current.json()['items']] == ['history-4', 'history-3', 'history-1']
        shift.status = 'fechado'
        shift.fechado_em = datetime(2026, 10, 24, 15, 30)
        db.commit()
        pinned = char_client.get(
            f'/garcom/historico?periodo=turno&turno_id={shift.id}&antes=history-1', headers=headers,
        )
        assert [row['id'] for row in pinned.json()['items']] == ['history-0']
        without_shift = char_client.get('/garcom/historico?periodo=turno', headers=headers)
        assert without_shift.json()['turno_id'] is None
        assert [row['id'] for row in without_shift.json()['items']] == ['history-4', 'history-3', 'history-1']
        assert char_client.get('/garcom/historico?periodo=turno&dia=2026-10-24', headers=headers).status_code == 422
        detail = char_client.get('/garcom/historico/history-4', headers=headers)
        assert detail.status_code == 200, detail.text
        assert detail.json()['itens'][0]['observacao'] == 'Sem cebola'
        assert detail.json()['itens'][0]['cliente'] == 'Ana'
        assert detail.json()['itens'][0]['preco'] == 42
        assert char_client.get('/garcom/historico/history-2', headers=headers).status_code == 404
        assert char_client.get('/garcom/historico?dia=2026-10-24&antes=history-2', headers=headers).status_code == 422
        other_tenant = {'Authorization': f'Bearer {create_access_token(subject="usr-char-garcom", restaurante_id=778, role="garcom")}'}
        assert char_client.get('/garcom/historico/history-4', headers=other_tenant).status_code in (401, 403, 404)
        assert char_client.get('/garcom/historico?dia=invalid', headers=headers).status_code == 422
        assert char_client.get('/garcom/historico?limite=500', headers=headers).status_code == 422
        tenant_scope = current_restaurante_id.set(778)
        try:
            other = SimpleNamespace(id='usr-char-garcom')
            try:
                list_own_history(antes=None, limite=20, db=db, current_user=other, periodo='turno', turno_id=shift.id)
                raise AssertionError('Cross-tenant cash shift must be rejected')
            except HTTPException as error:
                assert error.status_code == 422
            assert list_own_history(dia='2026-10-24', antes=None, limite=20, db=db, current_user=other)['items'] == []
            try:
                own_history_detail('history-4', db=db, current_user=other)
                raise AssertionError('Cross-tenant history detail must be rejected')
            except HTTPException as error:
                assert error.status_code == 404
        finally:
            current_restaurante_id.reset(tenant_scope)

    finally:
        db.rollback()
        if 'shift_id' in locals():
            db.query(CaixaTurno).filter_by(id=shift_id, restaurante_id=CHAR_RESTAURANT_ID).update(
                {'aberto_em': initial_open, 'fechado_em': None, 'status': 'aberto'}, synchronize_session=False,
            )
        db.query(Item).filter(Item.restaurante_id == CHAR_RESTAURANT_ID, Item.id.like('history-item-%')).delete(synchronize_session=False)
        db.query(LancamentoIdentidade).filter(LancamentoIdentidade.restaurante_id == CHAR_RESTAURANT_ID, LancamentoIdentidade.lancamento_id.like('history-%')).delete(synchronize_session=False)
        db.query(Lancamento).filter(Lancamento.restaurante_id == CHAR_RESTAURANT_ID, Lancamento.id.like('history-%')).delete(synchronize_session=False)
        db.query(Comanda).filter(Comanda.restaurante_id == CHAR_RESTAURANT_ID, Comanda.id == 'history-check').delete(synchronize_session=False)
        db.query(AtendimentoMesa).filter(AtendimentoMesa.restaurante_id == CHAR_RESTAURANT_ID, AtendimentoMesa.id == 'history-session').delete(synchronize_session=False)
        db.commit()
        db.close()


def test_new_waiter_launch_displays_the_identity_of_its_own_modality(char_client, char_setup):
    headers = {'Authorization': f'Bearer {create_access_token(subject="usr-char-garcom", restaurante_id=CHAR_RESTAURANT_ID, role="garcom")}'}
    for modality in ['Consumo no Local', 'Retirada']:
        opened = char_client.post('/comandas/', headers=headers, json={
            'mesa_id': 1, 'garcom_id': 'usr-char-garcom', 'tipo': modality, 'identificador': modality,
        })
        assert opened.status_code == 201, opened.text
        check = opened.json()
        created = char_client.post(f'/cardapio/modificadores/lancamentos/{check["id"]}', headers=headers, json={
            'garcom_id': 'usr-char-garcom', 'idempotency_key': f'history-read-modality-{check["id"]}',
            'itens': [{'produto_id': 'prod-char-simples'}],
        })
        assert created.status_code == 200, created.text
        launch_id = created.json()['id']
        history = char_client.get(f'/garcom/historico/{launch_id}', headers=headers)
        consumption = char_client.get(f'/comandas/{check["id"]}', headers=headers)
        assert history.status_code == consumption.status_code == 200
        with SessionLocal() as db:
            identity = db.query(LancamentoIdentidade).filter_by(
                restaurante_id=CHAR_RESTAURANT_ID, lancamento_id=launch_id,
            ).one_or_none()
            if modality == 'Retirada':
                assert identity is None
                expected = str(check['numero_pedido'])
            else:
                from app.domain.orders.types import format_order_family_id

                assert identity is not None
                account = db.get(AtendimentoMesa, identity.atendimento_id)
                expected = format_order_family_id(account.numero_conta, identity.sequencia)
        assert history.json()['pedido'] == expected
        assert consumption.json()['lancamentos'][0]['display_number'] == expected
        assert consumption.json()['itens'][0]['lancamento_display_number'] == expected
