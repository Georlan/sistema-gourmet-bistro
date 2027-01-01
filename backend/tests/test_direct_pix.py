import datetime as dt
from decimal import Decimal
from types import SimpleNamespace
import pytest
from sqlalchemy import create_engine
from app.config import settings
from app.database import Base, SessionLocal, current_restaurante_id
from app.models import (Restaurante, Usuario, CaixaTurno, Comanda, Categoria, Produto,
    OnlinePaymentIntent, Pagamento, RestaurantDirectPixConfig, DirectPixReceipt, DirectPixFeeInvoice, IntegrationOutbox)
from app.routes.direct_pix import (confirm_receipt, ReceiptConfirmation, PendingCancellation, cancel_pending,
    release_unpaid, UnpaidRelease)
from app.services.online_payments.service import OnlinePaymentService, OnlinePaymentConfigurationError
from app.services.online_payments.direct_pix import brcode, crc16, normalize_key
from app.services.direct_pix_billing import close_month
from app.saas_billing_models import SaaSSubscription
from app.application.orders.commands import CreateOrderCommand, CustomerInput, OrderItemInput
from app.application.orders.service import OrderApplicationService
from app.domain.orders.types import FulfillmentType, OrderChannel
from fastapi import HTTPException


@pytest.fixture
def db():
    disposable = create_engine('sqlite:///:memory:')
    Base.metadata.create_all(disposable)
    token = current_restaurante_id.set(99420)
    session = SessionLocal(bind=disposable)
    session.add(Restaurante(id=99420,nome='Pix test',plano='pocket'))
    session.add(Usuario(id='direct-pix-user',restaurante_id=99420,nome='Operador',email='direct@example.test',senha_hash='unused',role='admin',cargo='admin',status='ativo'))
    session.flush()
    yield session
    session.close()
    current_restaurante_id.reset(token)
    disposable.dispose()


def order(db, monkeypatch, *, test_mode=False, plan_fees_enabled=False, historical_fee=True):
    monkeypatch.setattr(settings,'DIRECT_PIX_ENABLED',True)
    monkeypatch.setattr(settings,'ONLINE_PAYMENT_PLAN_FEES_ENABLED',plan_fees_enabled)
    db.add(Categoria(id='direct-category',restaurante_id=99420,nome='Teste'))
    db.flush()
    db.add(Produto(id='direct-product',restaurante_id=99420,categoria_id='direct-category',nome='Produto',preco=100,ativo=True))
    shift=CaixaTurno(restaurante_id=99420,aberto_por_id='direct-pix-user',saldo_inicial=0,status='aberto')
    config=RestaurantDirectPixConfig(restaurante_id=99420,enabled=True,key_type='email',holder_name='RESTAURANTE',city='FORTALEZA',accepted_by='direct-pix-user',accepted_at=dt.datetime.now(dt.timezone.utc),terms_version='direct-pix-test-v1' if test_mode else 'direct-pix-v1')
    config.pix_key='pix@example.com'
    db.add_all([shift,config]);db.commit()
    command=CreateOrderCommand(restaurant_id=99420,channel=OrderChannel.WEB_CARDAPIO,fulfillment=FulfillmentType.PICKUP,
        items=(OrderItemInput(product_id='direct-product',quantity=Decimal('1')),),customer=CustomerInput(name='Cliente'),idempotency_key='direct-test-order',operator_user_id='direct-pix-user',defer_operational_publish=True)
    dto=OrderApplicationService.create_order(db,command,commit=False)
    comanda=db.query(Comanda).filter(Comanda.id==dto.comanda_id).one()
    intent=OnlinePaymentService.create_intent_in_session(db,comanda=comanda,turno=shift,amount=Decimal('100'),idempotency_key='direct-test',provider='direct_pix')
    if not test_mode and historical_fee:
        # Fixture explícita de pagamento histórico anterior à isenção.
        intent.marketplace_fee=1.79
        intent.fee_settlement="invoiced"
    db.commit()
    return OnlinePaymentService.ensure_pix_created(db,intent=intent,payer_email=''),shift


def test_brcode_has_valid_structure_and_known_crc_vector():
    assert crc16('123456789')=='29B1'
    payload=brcode(key='pix@example.com',name='Restaurante',city='Fortaleza',amount=Decimal('100.00'),txid='PEDIDO123')
    assert payload.startswith('000201')
    assert '5406100.00' in payload
    assert 'br.gov.bcb.pix' in payload
    assert payload[-8:-4]=='6304'
    assert crc16(payload[:-4])==payload[-4:]
    assert '010212' not in payload  # no false dynamic/single-use claim



def test_same_pix_key_generates_distinct_codes_for_different_orders():
    receiver = {'key': 'pix@example.com', 'name': 'Restaurante', 'city': 'Fortaleza'}
    first = brcode(**receiver, amount=Decimal('48.90'), txid='KOMAORDER00001')
    second = brcode(**receiver, amount=Decimal('72.40'), txid='KOMAORDER00002')
    assert first != second
    assert '540548.90' in first
    assert '540572.40' in second
    assert 'KOMAORDER00001' in first
    assert 'KOMAORDER00002' in second
    assert crc16(first[:-4]) == first[-4:]
    assert crc16(second[:-4]) == second[-4:]


@pytest.mark.parametrize('kind,key',[('cpf','11111111111'),('cpf','12345678901'),('phone','85999999999'),('random','not-a-uuid'),('email','broken')])
def test_invalid_keys_are_rejected(kind,key):
    with pytest.raises(ValueError): normalize_key(kind,key)


def test_confirmation_is_manual_transactional_and_idempotent(db,monkeypatch):
    intent,shift=order(db,monkeypatch)
    assert intent.status=='pending' and intent.expires_at is None and intent.fee_settlement=='invoiced'
    assert intent.qr_code and not intent.qr_code_base64
    assert db.query(Pagamento).count()==0
    assert db.query(IntegrationOutbox).count()==0
    payload=ReceiptConfirmation(received_amount='100.00',bank_reference='E'+'1'*31,checked_bank_statement=True)
    result=confirm_receipt(intent.id,payload,db,SimpleNamespace(id='direct-pix-user'))
    assert result=={'status':'approved','already_confirmed':False}
    assert db.query(Pagamento).one().status=='aprovado'
    assert db.query(DirectPixReceipt).one().fee==Decimal('1.79')
    count=db.query(IntegrationOutbox).count()
    assert count>0
    assert confirm_receipt(intent.id,payload,db,SimpleNamespace(id='direct-pix-user'))['already_confirmed']
    assert db.query(Pagamento).count()==1 and db.query(IntegrationOutbox).count()==count
    assert OnlinePaymentService.active_account(db,99420).provider=='direct_pix'


def test_manual_confirm_without_bank_id_is_audited_not_fabricated(db, monkeypatch):
    intent, _ = order(db, monkeypatch)
    payload = ReceiptConfirmation(received_amount='100.00', checked_bank_statement=True)
    assert payload.bank_reference is None
    assert confirm_receipt(intent.id, payload, db, SimpleNamespace(id='direct-pix-user'))['status'] == 'approved'
    receipt = db.query(DirectPixReceipt).one()
    assert receipt.bank_reference is None
    assert receipt.confirmed_by == 'direct-pix-user'
    assert receipt.intent_id == intent.id


def test_manual_unpaid_release_publishes_once_and_later_confirm_does_not_republish(db, monkeypatch):
    from app.online_order_control_models import OnlineOrderOperationalAudit
    from app.routes.orders_core import _operational_online_payment_filter

    intent, shift = order(db, monkeypatch)
    order_row = db.query(Comanda).filter(Comanda.id == intent.comanda_id).one()
    assert db.query(IntegrationOutbox).count() == 0
    request = UnpaidRelease(acknowledge_payment_pending=True)
    with pytest.raises(HTTPException) as forbidden:
        release_unpaid(intent.id, UnpaidRelease(acknowledge_payment_pending=False), db,
                       SimpleNamespace(id='direct-pix-user'))
    assert forbidden.value.status_code == 422
    released = release_unpaid(intent.id, request, db, SimpleNamespace(id='direct-pix-user'))
    assert released == {'status': 'pending', 'released_unpaid': True, 'already_released': False}
    db.refresh(order_row)
    db.refresh(intent)
    assert order_row.online_payment_status == 'pending_released'
    assert intent.status == 'pending' and intent.pagamento_id is None
    assert order_row.valor_pago == 0
    assert all(not item.pago for item in order_row.itens)
    assert db.query(Pagamento).count() == 0
    assert db.query(DirectPixReceipt).count() == 0
    assert db.query(Comanda).filter(_operational_online_payment_filter(), Comanda.id == order_row.id).count() == 1
    audit = db.query(OnlineOrderOperationalAudit).filter_by(action='direct_pix_unpaid_released').one()
    assert audit.actor_user_id == 'direct-pix-user'
    published = db.query(IntegrationOutbox).filter(IntegrationOutbox.aggregate_type == 'order').count()
    assert published > 0
    assert release_unpaid(intent.id, request, db, SimpleNamespace(id='direct-pix-user'))['already_released']
    assert db.query(IntegrationOutbox).filter(IntegrationOutbox.aggregate_type == 'order').count() == published
    assert db.query(OnlineOrderOperationalAudit).filter_by(action='direct_pix_unpaid_released').count() == 1
    with pytest.raises(OnlinePaymentConfigurationError, match='Pix diretos pendentes'):
        OnlinePaymentService.prepare_shift_for_close(db, restaurant_id=99420, shift_id=shift.id)

    paid = confirm_receipt(intent.id, ReceiptConfirmation(received_amount='100.00',
        checked_bank_statement=True), db, SimpleNamespace(id='direct-pix-user'))
    assert paid == {'status':'approved', 'already_confirmed':False}
    db.refresh(order_row)
    assert order_row.online_payment_status == 'approved'
    assert db.query(Pagamento).count() == 1
    assert all(item.pago for item in order_row.itens)
    assert db.query(IntegrationOutbox).filter(IntegrationOutbox.aggregate_type == 'order').count() == published
    assert confirm_receipt(intent.id, ReceiptConfirmation(received_amount='100.00',
        checked_bank_statement=True), db, SimpleNamespace(id='direct-pix-user'))['already_confirmed']
    with pytest.raises(HTTPException) as blocked:
        release_unpaid(intent.id, request, db, SimpleNamespace(id='direct-pix-user'))
    assert blocked.value.status_code == 409


def test_manual_release_is_tenant_scoped_and_cannot_cancel_active_preparation(db,monkeypatch):
    intent,_=order(db,monkeypatch)
    request=UnpaidRelease(acknowledge_payment_pending=True)
    token=current_restaurante_id.set(99421)
    try:
        with pytest.raises(HTTPException) as denied:
            release_unpaid(intent.id,request,db,SimpleNamespace(id='other-user'))
        assert denied.value.status_code == 404
    finally:
        current_restaurante_id.reset(token)
    release_unpaid(intent.id,request,db,SimpleNamespace(id='direct-pix-user'))
    comanda=db.query(Comanda).filter(Comanda.id==intent.comanda_id).one()
    comanda.delivery_status='aceito'
    db.commit()
    with pytest.raises(HTTPException) as denied_cancel:
        cancel_pending(intent.id,PendingCancellation(checked_no_receipt=True),db,
                       SimpleNamespace(id='direct-pix-user'))
    assert denied_cancel.value.status_code == 409


def test_wrong_amount_and_other_tenant_cannot_confirm(db,monkeypatch):
    intent,_=order(db,monkeypatch)
    payload=ReceiptConfirmation(received_amount='99.00',bank_reference='E'+'2'*31,checked_bank_statement=True)
    with pytest.raises(HTTPException) as error: confirm_receipt(intent.id,payload,db,SimpleNamespace(id='direct-pix-user'))
    assert error.value.status_code==422
    token=current_restaurante_id.set(99421)
    try:
        with pytest.raises(HTTPException) as error: confirm_receipt(intent.id,payload,db,SimpleNamespace(id='other'))
        assert error.value.status_code==404
    finally: current_restaurante_id.reset(token)
    assert db.query(Pagamento).count()==0


def test_cash_close_requires_operator_to_resolve_pending_direct_pix(db,monkeypatch):
    intent,shift=order(db,monkeypatch)
    with pytest.raises(OnlinePaymentConfigurationError,match='Pix diretos pendentes'):
        OnlinePaymentService.prepare_shift_for_close(db,restaurant_id=99420,shift_id=shift.id)
    cancel_pending(intent.id,PendingCancellation(checked_no_receipt=True),db,SimpleNamespace(id='direct-pix-user'))
    assert intent.status=='cancelled'
    assert db.query(DirectPixReceipt).count()==0
    assert db.query(Pagamento).count()==0


def test_annual_invoice_only_fees_and_retry_is_same_invoice(db,monkeypatch):
    intent,_=order(db,monkeypatch)
    confirm_receipt(intent.id,ReceiptConfirmation(received_amount='100.00',bank_reference='E'+'3'*31,checked_bank_statement=True),db,SimpleNamespace(id='direct-pix-user'))
    receipt=db.query(DirectPixReceipt).one()
    receipt.confirmed_at=dt.datetime(2025,1,15,tzinfo=dt.timezone.utc)
    db.add(SaaSSubscription(restaurante_id=99420,billing_cycle='annual',status='active',payment_method_type='pix'))
    db.commit()
    monkeypatch.setattr('app.services.direct_pix_billing.tenant_commercial_terms',lambda *_:SimpleNamespace(billing_amount=Decimal('1200')))
    invoice=close_month(db,restaurant_id=99420,period='2025-01');db.commit()
    assert invoice.fees==Decimal('1.79') and invoice.subscription_amount==0
    assert close_month(db,restaurant_id=99420,period='2025-01').id==invoice.id
    assert db.query(DirectPixFeeInvoice).count()==1


def test_bank_reference_cannot_pay_two_orders(db,monkeypatch):
    first,shift=order(db,monkeypatch)
    payload=ReceiptConfirmation(received_amount='100.00',bank_reference='E'+'4'*31,checked_bank_statement=True)
    confirm_receipt(first.id,payload,db,SimpleNamespace(id='direct-pix-user'))
    command=CreateOrderCommand(restaurant_id=99420,channel=OrderChannel.WEB_CARDAPIO,fulfillment=FulfillmentType.PICKUP,
        items=(OrderItemInput(product_id='direct-product',quantity=Decimal('1')),),customer=CustomerInput(name='Segundo'),
        idempotency_key='second-order',operator_user_id='direct-pix-user',defer_operational_publish=True)
    dto=OrderApplicationService.create_order(db,command,commit=False)
    comanda=db.query(Comanda).filter(Comanda.id==dto.comanda_id).one()
    second=OnlinePaymentService.create_intent_in_session(db,comanda=comanda,turno=shift,amount=dto.total,idempotency_key='second',provider='direct_pix')
    db.commit()
    OnlinePaymentService.ensure_pix_created(db,intent=second,payer_email='')
    with pytest.raises(HTTPException) as error:
        confirm_receipt(second.id,payload,db,SimpleNamespace(id='direct-pix-user'))
    assert error.value.status_code==409
    db.refresh(second)
    assert second.status=='pending'
    assert db.query(Pagamento).count()==1


def test_invoice_payment_is_amount_bound_and_does_not_extend_annual(db,monkeypatch):
    from app.services.direct_pix_billing import reconcile_invoice_payment
    sub=SaaSSubscription(restaurante_id=99420,billing_cycle='annual',status='active',payment_method_type='pix',
        current_period_end=dt.datetime(2027,1,1,tzinfo=dt.timezone.utc))
    row=DirectPixFeeInvoice(restaurante_id=99420,period='2025-01',fees=Decimal('179'),subscription_amount=0,status='open',provider_payment_id='invoice-payment')
    db.add_all([sub,row]);db.commit()
    initial_end=sub.current_period_end
    payment={'id':'invoice-payment','status':'approved','external_reference':f'KOMA-FEE-99420-{row.id}',
        'currency_id':'BRL','payment_method_id':'pix','transaction_amount':178.99}
    with pytest.raises(ValueError,match='diverge'): reconcile_invoice_payment(db,restaurant_id=99420,invoice_id=row.id,payment=payment)
    assert row.status=='open'
    payment['transaction_amount']=179
    assert reconcile_invoice_payment(db,restaurant_id=99420,invoice_id=row.id,payment=payment)
    db.commit()
    assert row.status=='paid' and sub.current_period_end==initial_end
    assert reconcile_invoice_payment(db,restaurant_id=99420,invoice_id=row.id,payment=payment)


def test_migration_preserves_existing_mp_and_rolls_back_empty_direct_data(monkeypatch):
    import importlib.util
    from pathlib import Path
    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy import MetaData, CheckConstraint, inspect, text
    copy=MetaData()
    for table in Base.metadata.sorted_tables:
        # Reconstruct the schema *before* Direct Pix. The later billing cycle
        # ledger depends on its invoice table and did not exist at that point.
        if (table.name not in {'restaurant_direct_pix_configs','direct_pix_receipts','direct_pix_fee_invoices'}
                and not table.name.startswith('saas_cycle_realignment')):
            table.to_metadata(copy)
    intent=copy.tables['online_payment_intents']
    intent._columns.remove(intent.c.fee_settlement)
    for constraint in list(intent.constraints):
        if constraint.name=='ck_online_payment_intents_provider': intent.constraints.remove(constraint)
    intent.append_constraint(CheckConstraint("provider IN ('mercado_pago')",name='ck_online_payment_intents_provider'))
    disposable=create_engine('sqlite:///:memory:')
    copy.create_all(disposable)
    path=Path(__file__).parents[1]/'alembic/versions/d1e2f3a4b5c6_direct_pix.py'
    spec=importlib.util.spec_from_file_location('direct_pix_migration',path)
    migration=importlib.util.module_from_spec(spec);spec.loader.exec_module(migration)
    with disposable.begin() as conn:
        monkeypatch.setattr(migration,'op',Operations(MigrationContext.configure(conn)))
        migration.upgrade()
        assert 'fee_settlement' in {c['name'] for c in inspect(conn).get_columns('online_payment_intents')}
        assert 'direct_pix_receipts' in inspect(conn).get_table_names()
        migration.downgrade()
        assert 'fee_settlement' not in {c['name'] for c in inspect(conn).get_columns('online_payment_intents')}
        assert 'direct_pix_receipts' not in inspect(conn).get_table_names()
    disposable.dispose()


def test_postgres_migration_rls_and_legacy_tenant_preservation(monkeypatch):
    import os
    import importlib.util
    from pathlib import Path
    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy import text
    url=os.getenv('DIRECT_PIX_TEST_POSTGRES_URL')
    if not url:
        pytest.skip('requires disposable local PostgreSQL')
    if '127.0.0.1' not in url or 'koma_direct_pix_test' not in url:
        raise RuntimeError('PostgreSQL test must be local and disposable')
    pg=create_engine(url)
    with pg.begin() as conn:
        conn.execute(text('CREATE ROLE koma_app NOLOGIN'))
        conn.execute(text('CREATE TABLE restaurantes (id integer PRIMARY KEY)'))
        conn.execute(text("CREATE TABLE online_payment_intents (id varchar(36) PRIMARY KEY, restaurante_id integer NOT NULL, provider varchar(32) NOT NULL, CONSTRAINT ck_online_payment_intents_provider CHECK(provider IN ('mercado_pago')))"))
        conn.execute(text("INSERT INTO restaurantes VALUES (6),(99420),(99421)"))
        conn.execute(text("INSERT INTO online_payment_intents VALUES ('legacy-mp-6',6,'mercado_pago')"))
        path=Path(__file__).parents[1]/'alembic/versions/d1e2f3a4b5c6_direct_pix.py'
        spec=importlib.util.spec_from_file_location('direct_pix_pg_migration',path)
        migration=importlib.util.module_from_spec(spec);spec.loader.exec_module(migration)
        monkeypatch.setattr(migration,'op',Operations(MigrationContext.configure(conn)))
        migration.upgrade()
        due_path=Path(__file__).parents[1]/'alembic/versions/ba8d7c6e5f41_direct_pix_invoice_due.py'
        due_spec=importlib.util.spec_from_file_location('direct_pix_due_migration',due_path)
        due_migration=importlib.util.module_from_spec(due_spec);due_spec.loader.exec_module(due_migration)
        monkeypatch.setattr(due_migration,'op',Operations(MigrationContext.configure(conn)))
        due_migration.upgrade()
        assert conn.execute(text("SELECT column_name FROM information_schema.columns WHERE table_name='direct_pix_fee_invoices' AND column_name='due_at'")).scalar()=='due_at'
        legacy=conn.execute(text("SELECT provider,fee_settlement FROM online_payment_intents WHERE id='legacy-mp-6'")).one()
        assert legacy==('mercado_pago',None)
        conn.execute(text("INSERT INTO restaurant_direct_pix_configs VALUES (99420,true,'email','encrypted','TEST','CITY','operator',now(),'direct-pix-v1')"))
        conn.execute(text("INSERT INTO restaurant_direct_pix_configs VALUES (99421,true,'email','encrypted2','TEST2','CITY2','operator2',now(),'direct-pix-v1')"))
    with pg.begin() as conn:
        conn.execute(text('SET LOCAL ROLE koma_app'))
        conn.execute(text("SELECT set_config('app.current_restaurante_id','99420',true)"))
        assert conn.execute(text('SELECT restaurante_id FROM restaurant_direct_pix_configs')).scalars().all()==[99420]
        assert conn.execute(text('UPDATE restaurant_direct_pix_configs SET enabled=false WHERE restaurante_id=99421')).rowcount==0
        from sqlalchemy.exc import DBAPIError
        with pytest.raises(DBAPIError):
            with conn.begin_nested():
                conn.execute(text("INSERT INTO direct_pix_fee_invoices (id,restaurante_id,period,fees,subscription_amount,status,created_at) VALUES ('wrong',99421,'2025-01',0,0,'open',now())"))
    # Container is disposable, but leave the database clean for repeatability.
    with pg.begin() as conn:
        conn.execute(text('DROP TABLE direct_pix_receipts, direct_pix_fee_invoices, restaurant_direct_pix_configs, online_payment_intents, restaurantes CASCADE'))
        conn.execute(text('DROP ROLE koma_app'))
    pg.dispose()


def test_kill_switch_never_redirects_direct_sales_to_mercado_pago(db,monkeypatch):
    from app.models import RestaurantPaymentAccount
    intent,_=order(db,monkeypatch)
    mp=RestaurantPaymentAccount(restaurante_id=99420,provider='mercado_pago',status='active')
    mp.access_token='test-token';mp.webhook_secret='test-secret'
    db.add(mp);db.commit()
    monkeypatch.setattr(settings,'DIRECT_PIX_ENABLED',False)
    assert not OnlinePaymentService.has_active_account(db,99420)
    with pytest.raises(OnlinePaymentConfigurationError,match='temporariamente indisponível'):
        OnlinePaymentService.active_account(db,99420)
    # A pending transfer can still be resolved safely without accepting new direct orders.
    result=confirm_receipt(intent.id,ReceiptConfirmation(received_amount='100.00',bank_reference='E'+'5'*31,checked_bank_statement=True),db,SimpleNamespace(id='direct-pix-user'))
    assert result['status']=='approved'


def test_invoice_pix_uses_platform_gateway_and_reuses_issued_charge(db,monkeypatch):
    import httpx
    from app.services.direct_pix_billing import create_invoice_pix
    posted=[]
    row=DirectPixFeeInvoice(restaurante_id=99420,period='2025-01',fees=Decimal('179'),subscription_amount=0,status='open')
    db.add(row);db.commit()
    reference=f'KOMA-FEE-99420-{row.id}'
    payment={'id':'fee-payment','status':'pending','external_reference':reference,'transaction_amount':179,
        'currency_id':'BRL','payment_method_id':'pix','point_of_interaction':{'transaction_data':{'qr_code':'pix-test'}}}
    class FakePlatformGateway:
        is_mock=False
        def _ensure_provider_ready(self): pass
        def _validate_merchant_identity(self,payment): pass
        def _client(self):
            def handler(request):
                posted.append(request)
                return httpx.Response(201,json=payment)
            return httpx.Client(base_url='https://api.mercadopago.com',transport=httpx.MockTransport(handler))
        def get_payment(self,payment_id):
            assert payment_id=='fee-payment'
            return payment
    monkeypatch.setattr('app.services.saas_mercadopago.default_saas_mp_service',FakePlatformGateway())
    first=create_invoice_pix(db,restaurant_id=99420,invoice_id=row.id,payer_email='admin@example.com')
    second=create_invoice_pix(db,restaurant_id=99420,invoice_id=row.id,payer_email='admin@example.com')
    assert first==second and first['amount']=='179.00'
    assert len(posted)==1 and posted[0].headers['X-Idempotency-Key']
    assert row.status=='open'
    payment['status']='approved'
    assert create_invoice_pix(db,restaurant_id=99420,invoice_id=row.id,payer_email='admin@example.com')['status']=='approved'
    assert row.status=='paid'


def test_monthly_pix_invoice_combines_one_fixed_installment_with_fees(db,monkeypatch):
    intent,_=order(db,monkeypatch)
    confirm_receipt(intent.id,ReceiptConfirmation(received_amount='100.00',bank_reference='E'+'6'*31,checked_bank_statement=True),db,SimpleNamespace(id='direct-pix-user'))
    db.query(DirectPixReceipt).one().confirmed_at=dt.datetime(2025,1,31,20,tzinfo=dt.timezone.utc)
    db.add(SaaSSubscription(restaurante_id=99420,billing_cycle='monthly',status='active',payment_method_type='pix',
        current_period_end=dt.datetime(2025,2,15,tzinfo=dt.timezone.utc)))
    db.commit()
    monkeypatch.setattr('app.services.direct_pix_billing.tenant_commercial_terms',lambda *_:SimpleNamespace(billing_amount=Decimal('99')))
    invoice=close_month(db,restaurant_id=99420,period='2025-01');db.commit()
    assert invoice.fees==Decimal('1.79') and invoice.subscription_amount==Decimal('99')
    assert invoice.fees+invoice.subscription_amount==Decimal('100.79')
    assert close_month(db,restaurant_id=99420,period='2025-01').id==invoice.id


def test_fee_invoice_reissue_requires_confirmed_terminal_state(db,monkeypatch):
    import httpx
    from app.services.direct_pix_billing import create_invoice_pix
    row=DirectPixFeeInvoice(restaurante_id=99420,period='2025-01',fees=Decimal('179'),subscription_amount=0,status='open',provider_payment_id='old-charge')
    db.add(row);db.commit()
    reference=f'KOMA-FEE-99420-{row.id}'
    old={'id':'old-charge','status':'cancelled','external_reference':reference,'transaction_amount':179,'currency_id':'BRL','payment_method_id':'pix'}
    new={**old,'id':'new-charge','status':'pending','point_of_interaction':{'transaction_data':{'qr_code':'new-pix'}}}
    posted=[]
    class Gateway:
        is_mock=False
        def _ensure_provider_ready(self): pass
        def _validate_merchant_identity(self,payment): pass
        def get_payment(self,payment_id): return old if payment_id=='old-charge' else new
        def _client(self):
            def handler(request):
                posted.append(request)
                return httpx.Response(201,json=new)
            return httpx.Client(base_url='https://api.mercadopago.com',transport=httpx.MockTransport(handler))
    monkeypatch.setattr('app.services.saas_mercadopago.default_saas_mp_service',Gateway())
    result=create_invoice_pix(db,restaurant_id=99420,invoice_id=row.id,payer_email='admin@example.com')
    assert result['paymentId']=='new-charge' and row.payment_attempt==1
    assert row.previous_payment_ids==['old-charge']
    assert create_invoice_pix(db,restaurant_id=99420,invoice_id=row.id,payer_email='admin@example.com')==result
    assert len(posted)==1


def test_invoice_due_uses_trial_anniversary_without_february_drift():
    from app.services.direct_pix_billing import invoice_due
    from zoneinfo import ZoneInfo
    sub=SimpleNamespace(trial_ends_at=dt.datetime(2025,1,31,15,tzinfo=dt.timezone.utc),current_period_end=None)
    feb=dt.datetime(2025,2,1,tzinfo=ZoneInfo('America/Sao_Paulo'))
    assert invoice_due(sub,feb)==dt.datetime(2025,2,28,15,tzinfo=dt.timezone.utc)
    assert invoice_due(sub,feb.replace(month=3))==dt.datetime(2025,3,31,15,tzinfo=dt.timezone.utc)


def test_billing_grace_restricts_new_sales_and_payment_releases_once(db,monkeypatch):
    from app.services.direct_pix_billing import billing_summary,new_sales_allowed,reconcile_invoice_payment
    from app.signup_models import SignupBase,SignupNotification
    SignupBase.metadata.create_all(db.get_bind())
    monkeypatch.setattr(settings,'KOMA_OWNER_EMAIL','owner@example.com')
    monkeypatch.setenv('TELEGRAM_BOT_TOKEN','test-only')
    monkeypatch.setenv('TELEGRAM_CHAT_ID','test-owner')
    due=dt.datetime(2026,9,15,15,tzinfo=dt.timezone.utc)
    row=DirectPixFeeInvoice(restaurante_id=99420,period='2026-08',fees=Decimal('1.79'),subscription_amount=0,
        status='open',due_at=due,provider_payment_id='payment-verified')
    db.add(row);db.commit()
    assert billing_summary(db,99420,now=due-dt.timedelta(days=2))['status']=='due_soon'
    assert new_sales_allowed(db,99420,now=due+dt.timedelta(days=3))
    assert not new_sales_allowed(db,99420,now=due+dt.timedelta(days=3,seconds=1))
    assert new_sales_allowed(db,99421,now=due+dt.timedelta(days=5))
    payment={'id':'payment-verified','external_reference':f'KOMA-FEE-99420-{row.id}',
        'currency_id':'BRL','payment_method_id':'pix','transaction_amount':'1.79','status':'approved'}
    assert reconcile_invoice_payment(db,restaurant_id=99420,invoice_id=row.id,payment=payment)
    assert reconcile_invoice_payment(db,restaurant_id=99420,invoice_id=row.id,payment=payment)
    db.commit()
    assert new_sales_allowed(db,99420,now=due+dt.timedelta(days=5))
    notices=db.query(SignupNotification).all()
    assert len(notices)==2 and all('billing-paid' in notice.id for notice in notices)


def test_monthly_statement_preserves_fees_and_is_tenant_scoped(db,monkeypatch):
    from app.routes.direct_pix import invoice_statement
    intent,_=order(db,monkeypatch)
    confirm_receipt(intent.id,ReceiptConfirmation(received_amount='100.00',bank_reference='E'+'7'*31,
        checked_bank_statement=True),db,SimpleNamespace(id='direct-pix-user'))
    db.query(DirectPixReceipt).one().confirmed_at=dt.datetime(2025,1,15,tzinfo=dt.timezone.utc)
    db.add(SaaSSubscription(restaurante_id=99420,billing_cycle='monthly',status='active',payment_method_type='pix',
        current_period_end=dt.datetime(2025,2,15,tzinfo=dt.timezone.utc)))
    db.commit()
    monkeypatch.setattr('app.services.direct_pix_billing.tenant_commercial_terms',lambda *_:SimpleNamespace(billing_amount=Decimal('99')))
    invoice=close_month(db,restaurant_id=99420,period='2025-01');db.commit()
    statement=invoice_statement(invoice.id,db,SimpleNamespace(id='direct-pix-user'))
    assert statement['total']=='100.79' and statement['items'][0]['fee']=='1.79'
    assert statement['due_at'].startswith('2025-02-15')
    token=current_restaurante_id.set(99421)
    try:
        with pytest.raises(HTTPException) as exc: invoice_statement(invoice.id,db,SimpleNamespace(id='other'))
        assert exc.value.status_code==404
    finally: current_restaurante_id.reset(token)


def test_new_order_is_blocked_but_existing_replay_remains_available(db,monkeypatch):
    from app.domain.orders.errors import OrderValidationError
    intent,_=order(db,monkeypatch)
    db.add(DirectPixFeeInvoice(restaurante_id=99420,period='2025-01',fees=Decimal('1'),subscription_amount=0,
        status='open',due_at=dt.datetime(2025,2,15,tzinfo=dt.timezone.utc)))
    db.commit()
    command=CreateOrderCommand(restaurant_id=99420,channel=OrderChannel.WEB_CARDAPIO,fulfillment=FulfillmentType.PICKUP,
        items=(OrderItemInput(product_id='direct-product',quantity=Decimal('1')),),customer=CustomerInput(name='Cliente'),
        idempotency_key='new-blocked-order',operator_user_id='direct-pix-user',defer_operational_publish=True)
    with pytest.raises(OrderValidationError,match='Novas vendas indisponíveis'): OrderApplicationService.create_order(db,command)
    from dataclasses import replace
    replay=OrderApplicationService.create_order(db,replace(command,idempotency_key='direct-test-order'))
    assert replay.comanda_id==intent.comanda_id


def test_billing_worker_is_idempotent_and_does_not_duplicate_subscription_notice(db,monkeypatch):
    from app.services.direct_pix_billing_worker import maintain_tenant
    from app.signup_models import SignupBase,SignupNotification
    SignupBase.metadata.create_all(db.get_bind())
    monkeypatch.setattr(settings,'KOMA_OWNER_EMAIL','owner@example.com')
    monkeypatch.setenv('TELEGRAM_BOT_TOKEN','test-only');monkeypatch.setenv('TELEGRAM_CHAT_ID','test-owner')
    intent,_=order(db,monkeypatch)
    confirm_receipt(intent.id,ReceiptConfirmation(received_amount='100.00',bank_reference='E'+'8'*31,
        checked_bank_statement=True),db,SimpleNamespace(id='direct-pix-user'))
    db.query(DirectPixReceipt).one().confirmed_at=dt.datetime(2026,9,15,tzinfo=dt.timezone.utc)
    db.add(SaaSSubscription(restaurante_id=99420,billing_cycle='monthly',status='active',payment_method_type='pix',
        trial_started_at=dt.datetime(2026,9,1,tzinfo=dt.timezone.utc),trial_ends_at=dt.datetime(2026,9,8,tzinfo=dt.timezone.utc),
        current_period_end=dt.datetime(2026,10,8,tzinfo=dt.timezone.utc)))
    db.commit()
    monkeypatch.setattr('app.services.direct_pix_billing.tenant_commercial_terms',lambda *_:SimpleNamespace(billing_amount=Decimal('99')))
    monkeypatch.setattr('app.services.billing_service.tenant_commercial_terms',lambda *_:SimpleNamespace(billing_amount=Decimal('99')))
    now=dt.datetime(2026,10,10,tzinfo=dt.timezone.utc)
    maintain_tenant(db,99420,now=now);db.commit()
    maintain_tenant(db,99420,now=now);db.commit()
    invoice=db.query(DirectPixFeeInvoice).one()
    assert invoice.fees+invoice.subscription_amount==Decimal('100.79')
    notices=db.query(SignupNotification).all()
    assert len(notices)==4  # issued and overdue, one each per configured channel
    assert all(f'invoice-{invoice.id}' in notice.id for notice in notices)


def test_payment_status_reads_provider_without_creating_new_charge(db,monkeypatch):
    from app.routes.direct_pix import invoice_payment_status
    from app.services.saas_mercadopago import default_saas_mp_service
    row=DirectPixFeeInvoice(restaurante_id=99420,period='2026-09',fees=Decimal('1.49'),subscription_amount=0,
        status='open',provider_payment_id='verified-payment')
    db.add(row);db.commit()
    payment={'id':'verified-payment','external_reference':f'KOMA-FEE-99420-{row.id}','currency_id':'BRL',
        'payment_method_id':'pix','transaction_amount':'1.49','status':'pending'}
    monkeypatch.setattr(default_saas_mp_service,'get_payment',lambda *_:dict(payment))
    assert invoice_payment_status(row.id,db,SimpleNamespace())['status']=='pending'
    payment['status']='approved'
    assert invoice_payment_status(row.id,db,SimpleNamespace())['status']=='approved'
    assert invoice_payment_status(row.id,db,SimpleNamespace())['status']=='approved'
    assert db.query(DirectPixFeeInvoice).count()==1


def test_paid_period_keeps_trial_anniversary_after_short_month():
    from app.routes.saas_pix import _advance_paid_period
    sub=SaaSSubscription(billing_cycle='monthly',status='active',payment_method_type='pix',
        trial_ends_at=dt.datetime(2026,1,31,15,tzinfo=dt.timezone.utc))
    _advance_paid_period(sub,dt.datetime(2026,1,31,15,tzinfo=dt.timezone.utc))
    assert sub.current_period_end==dt.datetime(2026,2,28,15,tzinfo=dt.timezone.utc)
    _advance_paid_period(sub,sub.current_period_end)
    assert sub.current_period_end==dt.datetime(2026,3,31,15,tzinfo=dt.timezone.utc)


def test_subscription_first_due_and_later_invoice_choose_correct_payment_path(db):
    from app.services.direct_pix_billing import billing_summary,new_sales_allowed
    from app.routes.saas_pix import _advance_paid_period
    due=dt.datetime(2026,10,8,15,tzinfo=dt.timezone.utc)
    sub=SaaSSubscription(restaurante_id=99420,billing_cycle='monthly',status='trialing',payment_method_type='pix',
        trial_started_at=due-dt.timedelta(days=7),trial_ends_at=due)
    db.add(sub)
    db.add(DirectPixFeeInvoice(restaurante_id=99420,period='2026-10',fees=Decimal('1'),subscription_amount=0,
        status='open',due_at=dt.datetime(2026,11,8,15,tzinfo=dt.timezone.utc)))
    db.commit()
    assert new_sales_allowed(db,99420,now=due+dt.timedelta(days=5))
    now=due+dt.timedelta(days=5,seconds=1)
    summary=billing_summary(db,99420,now=now)
    assert summary['status']=='restricted' and summary['invoice_id'] is None
    assert not new_sales_allowed(db,99420,now=now)
    _advance_paid_period(sub,due);db.commit()
    assert new_sales_allowed(db,99420,now=now)
    assert billing_summary(db,99420,now=now)['invoice_id'] is not None


def test_consolidated_invoice_cannot_charge_monthly_installment_during_trial(db,monkeypatch):
    from app.services.direct_pix_billing import create_invoice_pix
    from app.services.saas_mercadopago import default_saas_mp_service
    now=dt.datetime.now(dt.timezone.utc)
    db.add(SaaSSubscription(restaurante_id=99420,billing_cycle='monthly',status='trialing',payment_method_type='pix',
        trial_started_at=now,trial_ends_at=now+dt.timedelta(days=7)))
    row=DirectPixFeeInvoice(restaurante_id=99420,period='2026-09',fees=Decimal('1.49'),subscription_amount=Decimal('109'),status='open')
    db.add(row);db.commit()
    monkeypatch.setattr(default_saas_mp_service,'_ensure_provider_ready',lambda:None)
    result=create_invoice_pix(db,restaurant_id=99420,invoice_id=row.id,payer_email='admin@example.com')
    assert result['status']=='not_due' and row.provider_payment_id is None


def test_explicit_test_release_without_subscription_is_scoped_and_revocable(db, monkeypatch):
    from app.routes.direct_pix import read_settings, save_settings, PixConfiguration
    from app.models import SuperAdminAuditLog
    monkeypatch.setattr(settings, 'DIRECT_PIX_ENABLED', True)
    monkeypatch.setattr('app.services.billing_service.tenant_commercial_terms', lambda *_: None)
    monkeypatch.setenv('DIRECT_PIX_TEST_TENANT_IDS', '8')
    user = db.get(Usuario, 'direct-pix-user')
    payload = PixConfiguration(enabled=True, key_type='email', pix_key='pix@example.test',
        holder_name='Restaurante', city='Fortaleza', accept_manual_confirmation_and_monthly_fees=True)
    assert read_settings(db, user)['test_mode'] is False
    save_settings(payload, db, user)
    row = db.query(RestaurantDirectPixConfig).one()
    assert row.enabled and row.terms_version == 'direct-pix-v2-zero-commission'
    assert OnlinePaymentService.has_active_account(db, 99420)
    assert OnlinePaymentService.active_account(db, 99420).provider == 'direct_pix'
    monkeypatch.setenv('DIRECT_PIX_TEST_TENANT_IDS', '99420')
    assert read_settings(db, user)['test_mode'] is True
    assert read_settings(db, user)['commercial'] is None
    save_settings(payload, db, user)
    db.refresh(row)
    assert row.enabled and row.terms_version == 'direct-pix-test-v1'
    assert db.query(SaaSSubscription).count() == 0
    assert db.query(SuperAdminAuditLog).filter_by(action='DIRECT_PIX_TEST_ACTIVATED').count() == 1
    assert OnlinePaymentService.has_active_account(db, 99420)
    assert OnlinePaymentService.active_account(db, 99420).provider == 'direct_pix'
    monkeypatch.delenv('DIRECT_PIX_TEST_TENANT_IDS')
    assert not OnlinePaymentService.has_active_account(db, 99420)
    with pytest.raises(OnlinePaymentConfigurationError):
        OnlinePaymentService.active_account(db, 99420)


def test_test_release_never_bypasses_existing_subscription_or_invalid_contract(db, monkeypatch):
    from app.routes.direct_pix import read_settings, save_settings, PixConfiguration
    monkeypatch.setattr(settings, 'DIRECT_PIX_ENABLED', True)
    monkeypatch.setenv('DIRECT_PIX_TEST_TENANT_IDS', '99420')
    monkeypatch.setattr('app.services.billing_service.tenant_commercial_terms', lambda *_: None)
    db.add(SaaSSubscription(restaurante_id=99420, status='onboarding', payment_method_type='pix'))
    db.commit()
    user = db.get(Usuario, 'direct-pix-user')
    assert read_settings(db, user)['test_mode'] is False
    payload = PixConfiguration(enabled=True, key_type='email', pix_key='pix@example.test',
        holder_name='Restaurante', city='Fortaleza', accept_manual_confirmation_and_monthly_fees=True)
    save_settings(payload, db, user)
    row = db.query(RestaurantDirectPixConfig).one()
    assert row.terms_version == 'direct-pix-v2-zero-commission'
    def invalid(*_):
        raise RuntimeError('Invalid stored terms')
    monkeypatch.setattr('app.services.billing_service.tenant_commercial_terms', invalid)
    assert read_settings(db, user)['test_mode'] is False
    with pytest.raises(HTTPException) as exc:
        save_settings(payload, db, user)
    assert exc.value.status_code == 409
    monkeypatch.setattr('app.services.billing_service.tenant_commercial_terms', lambda *_: None)
    restaurant = db.query(Restaurante).filter(Restaurante.id == 99420).one()
    restaurant.saas_status = 'suspended'
    db.commit()
    with pytest.raises(HTTPException) as inactive_exc:
        save_settings(payload, db, user)
    assert inactive_exc.value.status_code == 409


def test_test_payment_fees_are_never_invoiced_after_later_subscription(db, monkeypatch):
    monkeypatch.setenv('DIRECT_PIX_TEST_TENANT_IDS', '99420')
    intent, _ = order(db, monkeypatch, test_mode=True)
    assert intent.fee_settlement == 'test'
    confirm_receipt(intent.id, ReceiptConfirmation(received_amount='100.00',
        bank_reference='E'+'9'*31, checked_bank_statement=True), db,
        SimpleNamespace(id='direct-pix-user'))
    receipt = db.query(DirectPixReceipt).one()
    receipt.confirmed_at = dt.datetime(2025, 1, 15, tzinfo=dt.timezone.utc)
    db.add(SaaSSubscription(restaurante_id=99420, billing_cycle='annual', payment_method_type='pix'))
    db.commit()
    monkeypatch.setattr('app.services.direct_pix_billing.tenant_commercial_terms',
        lambda *_: SimpleNamespace(billing_amount=Decimal('1200')))
    invoice = close_month(db, restaurant_id=99420, period='2025-01')
    assert invoice.fees == 0 and invoice.subscription_amount == 0
    assert receipt.invoice_id is None


def test_test_pix_generates_qr_with_plan_fees_enabled_without_contract(db, monkeypatch):
    monkeypatch.setenv('DIRECT_PIX_TEST_TENANT_IDS', '99420')
    intent, _ = order(db, monkeypatch, test_mode=True, plan_fees_enabled=True)
    assert intent.fee_settlement == 'test'
    assert intent.marketplace_fee == 0
    assert intent.qr_code
    assert db.query(SaaSSubscription).count() == 0


@pytest.mark.parametrize('allowlisted,subscribed', [(False, False), (True, True)])
def test_test_pix_intent_requires_current_authorization(db, monkeypatch, allowlisted, subscribed):
    monkeypatch.setenv('DIRECT_PIX_TEST_TENANT_IDS', '99420' if allowlisted else '8')
    if subscribed:
        db.add(SaaSSubscription(restaurante_id=99420, status='onboarding', payment_method_type='pix'))
        db.commit()
    with pytest.raises(OnlinePaymentConfigurationError, match='não está autorizado'):
        order(db, monkeypatch, test_mode=True, plan_fees_enabled=True)

def test_zero_commission_direct_pix_does_not_accrue_usage_debt(db, monkeypatch):
    intent, _ = order(db, monkeypatch, historical_fee=False)
    assert Decimal(str(intent.marketplace_fee)) == Decimal("0.00")
    assert intent.fee_settlement == "none"
    confirm_receipt(intent.id, ReceiptConfirmation(received_amount="100.00", bank_reference="E"+"9"*31,
        checked_bank_statement=True), db, SimpleNamespace(id="direct-pix-user"))
    receipt = db.query(DirectPixReceipt).one()
    assert receipt.fee == Decimal("0.00")
    receipt.confirmed_at = dt.datetime(2025, 1, 15, tzinfo=dt.timezone.utc)
    db.add(SaaSSubscription(restaurante_id=99420, billing_cycle="annual", status="active", payment_method_type="pix"))
    db.commit()
    monkeypatch.setattr("app.services.direct_pix_billing.tenant_commercial_terms", lambda *_: SimpleNamespace(billing_amount=Decimal("862.92")))
    invoice = close_month(db, restaurant_id=99420, period="2025-01")
    assert invoice.fees == 0 and invoice.subscription_amount == 0 and invoice.status == "paid"


def test_save_settings_enables_menu_pix_payment_method(db, monkeypatch):
    from app.routes.direct_pix import PixConfiguration, save_settings
    from app.services.billing_service import TenantCommercialTerms

    monkeypatch.setattr(settings, "DIRECT_PIX_ENABLED", True)
    monkeypatch.setattr(
        "app.services.billing_service.tenant_commercial_terms",
        lambda *_: TenantCommercialTerms(
            protocol="P-DIRECT-PIX",
            plan="pocket",
            billing_cycle="monthly",
            fixed_monthly_price=Decimal("49.00"),
            billing_amount=Decimal("49.00"),
            annual_monthly_equivalent=None,
            marketplace_rate=Decimal("0.00"),
            legal_version="1.0",
        ),
    )
    db.add(SaaSSubscription(restaurante_id=99420, billing_cycle="monthly", status="active", payment_method_type="pix"))
    db.commit()

    payload = PixConfiguration(
        enabled=True,
        key_type="email",
        pix_key="pix@example.test",
        holder_name="Restaurante Teste",
        city="SAO PAULO",
        accept_manual_confirmation_and_monthly_fees=True,
    )
    user = SimpleNamespace(id="direct-pix-user")
    saved = save_settings(payload, db, user)
    assert saved["enabled"] is True

    restaurant = db.query(Restaurante).filter(Restaurante.id == 99420).one()
    assert restaurant.formas_pagamento_aceitas == ["Dinheiro", "Pix"]

    save_settings(payload, db, user)
    db.refresh(restaurant)
    assert restaurant.formas_pagamento_aceitas == ["Dinheiro", "Pix"]


def test_receipt_confirmation_extracts_end_to_end_id_from_pasted_receipt():
    from pydantic import ValidationError
    from app.routes.direct_pix import ReceiptConfirmation

    e2e_id = "E12345678202611141230abcdef12345"
    pasted = f"Comprovante Pix\nID da transacao: {e2e_id}\nValor: R$ 45,90"
    parsed = ReceiptConfirmation(
        received_amount="45.90",
        bank_reference=pasted,
        checked_bank_statement=True,
    )
    assert parsed.bank_reference == e2e_id

    exact = ReceiptConfirmation(
        received_amount="45.90",
        bank_reference=e2e_id,
        checked_bank_statement=True,
    )
    assert exact.bank_reference == e2e_id

    with pytest.raises(ValidationError):
        ReceiptConfirmation(
            received_amount="45.90",
            bank_reference="Comprovante sem identificador valido",
            checked_bank_statement=True,
        )

    other_e2e = "E98765432202611141230abcdef54321"
    with pytest.raises(ValidationError):
        ReceiptConfirmation(
            received_amount="45.90",
            bank_reference=f"{e2e_id}\n{other_e2e}",
            checked_bank_statement=True,
        )


def test_manual_pix_accepts_bank_statement_reference_without_mandatory_e2e():
    from app.routes.direct_pix import ReceiptConfirmation
    from pydantic import ValidationError

    payload = ReceiptConfirmation(
        received_amount='5.00', bank_reference='BANK-20261114-0001', checked_bank_statement=True)
    assert payload.bank_reference == 'BANK-20261114-0001'
    with pytest.raises(ValidationError):
        ReceiptConfirmation(received_amount='5.00', bank_reference='#6', checked_bank_statement=True)


def test_manual_pix_rejects_the_qr_txid_as_bank_transaction_id(db, monkeypatch):
    intent, _ = order(db, monkeypatch)
    txid = intent.id.replace('-', '')[:25]
    payload = ReceiptConfirmation(
        received_amount='100.00', bank_reference=txid, checked_bank_statement=True)
    with pytest.raises(HTTPException, match='TXID do QR Pix') as error:
        confirm_receipt(intent.id, payload, db, SimpleNamespace(id='direct-pix-user'))
    assert error.value.status_code == 422
    assert db.query(DirectPixReceipt).count() == 0


def test_customer_report_direct_pix_endpoints_idempotency_and_pending_order(monkeypatch):
    from fastapi.testclient import TestClient
    from sqlalchemy.pool import StaticPool
    from app.database import get_db
    from app.main import app
    from app.models import Comanda, PrintJob
    from app.security import create_access_token
    from app.services.online_payments import OnlinePaymentService
    from app.services.online_payments.direct_pix import brcode
    from app.services.order_chat_service import create_conversation_for_order

    disposable = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(disposable)

    def override_get_db():
        session = SessionLocal(bind=disposable)
        try:
            yield session
        finally:
            session.close()

    previous_override = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = override_get_db

    def _seed_pix_order(session, *, rest_id: int, garcom_id: str, turno_id: int, order_id: str, numero: int, amount: Decimal, intent_id: str, cancelled: bool = False):
        token = current_restaurante_id.set(rest_id)
        try:
            comanda = Comanda(
                id=order_id,
                restaurante_id=rest_id,
                garcom_id=garcom_id,
                tipo="Delivery",
                identificador=f"Cliente {numero}",
                numero_pedido=numero,
                idempotency_key=f"idem-{order_id}",
                fechada=cancelled,
                status_comanda="aguardando_pagamento" if not cancelled else None,
                delivery_status="recusado" if cancelled else "pendente",
                online_payment_status="cancelled" if cancelled else "pending",
            )
            session.add(comanda)
            session.flush()
            txid = intent_id.replace("-", "")[:25]
            qr = brcode(
                key="pix@example.test",
                name="Restaurante Teste",
                city="SAO PAULO",
                amount=amount,
                txid=txid,
            )
            intent = OnlinePaymentIntent(
                id=intent_id,
                restaurante_id=rest_id,
                comanda_id=comanda.id,
                turno_id=turno_id,
                provider="direct_pix",
                method="pix",
                status="cancelled" if cancelled else "pending",
                amount=amount,
                marketplace_fee=Decimal("0.00"),
                fee_settlement="none",
                idempotency_key=f"intent-idem-{intent_id}",
                qr_code=qr,
            )
            session.add(intent)
            session.flush()
            return comanda, intent
        finally:
            current_restaurante_id.reset(token)

    try:
        setup_session = SessionLocal(bind=disposable)
        try:
            setup_session.add(Restaurante(id=99420, nome="Pix A", plano="pocket"))
            setup_session.add(Restaurante(id=99421, nome="Pix B", plano="pocket"))
            setup_session.add(
                Usuario(
                    id="direct-pix-user-a",
                    restaurante_id=99420,
                    nome="Operador A",
                    email="a@example.test",
                    senha_hash="unused",
                    role="admin",
                    cargo="admin",
                    status="ativo",
                )
            )
            setup_session.add(
                Usuario(
                    id="direct-pix-user-b",
                    restaurante_id=99421,
                    nome="Operador B",
                    email="b@example.test",
                    senha_hash="unused",
                    role="admin",
                    cargo="admin",
                    status="ativo",
                )
            )
            setup_session.flush()
            turno_a = CaixaTurno(restaurante_id=99420, aberto_por_id="direct-pix-user-a", saldo_inicial=0, status="aberto")
            turno_b = CaixaTurno(restaurante_id=99421, aberto_por_id="direct-pix-user-b", saldo_inicial=0, status="aberto")
            setup_session.add(turno_a)
            setup_session.add(turno_b)
            setup_session.flush()

            comanda1, intent1 = _seed_pix_order(
                setup_session,
                rest_id=99420,
                garcom_id="direct-pix-user-a",
                turno_id=turno_a.id,
                order_id="cmd-dp-1",
                numero=101,
                amount=Decimal("32.50"),
                intent_id="11111111-1111-1111-1111-111111111111",
            )
            comanda1.delivery_telefone = "(88) 99961-6937"
            comanda2, intent2 = _seed_pix_order(
                setup_session,
                rest_id=99420,
                garcom_id="direct-pix-user-a",
                turno_id=turno_a.id,
                order_id="cmd-dp-2",
                numero=102,
                amount=Decimal("58.90"),
                intent_id="22222222-2222-2222-2222-222222222222",
            )
            _seed_pix_order(
                setup_session,
                rest_id=99420,
                garcom_id="direct-pix-user-a",
                turno_id=turno_a.id,
                order_id="cmd-dp-3-unreported",
                numero=100,
                amount=Decimal("19.90"),
                intent_id="33333333-3333-3333-3333-333333333333",
            )
            comanda_cancelled, _ = _seed_pix_order(
                setup_session,
                rest_id=99420,
                garcom_id="direct-pix-user-a",
                turno_id=turno_a.id,
                order_id="cmd-dp-cancelled",
                numero=104,
                amount=Decimal("25.00"),
                intent_id="44444444-4444-4444-4444-444444444444",
                cancelled=True,
            )
            _seed_pix_order(
                setup_session,
                rest_id=99421,
                garcom_id="direct-pix-user-b",
                turno_id=turno_b.id,
                order_id="cmd-dp-tenant-b",
                numero=201,
                amount=Decimal("40.00"),
                intent_id="55555555-5555-5555-5555-555555555555",
            )

            token_var = current_restaurante_id.set(99420)
            try:
                _conv1, raw_token1 = create_conversation_for_order(setup_session, 99420, comanda1.id)
                assert raw_token1 is not None
            finally:
                current_restaurante_id.reset(token_var)

            cmd1_id = str(comanda1.id)
            cmd2_id = str(comanda2.id)
            cmd2_key = str(comanda2.idempotency_key)
            cmd_cancelled_id = str(comanda_cancelled.id)
            cmd_cancelled_key = str(comanda_cancelled.idempotency_key)

            payload1 = OnlinePaymentService.public_payload(intent1)
            payload2 = OnlinePaymentService.public_payload(intent2)
            assert payload1["qr_code"] != payload2["qr_code"]
            assert payload1["txid"] != payload2["txid"]
            assert payload1["cliente_informou_pagamento"] is False
            assert payload2["cliente_informou_pagamento"] is False
            setup_session.commit()
        finally:
            setup_session.close()

        client = TestClient(app)

        invalid_key_resp = client.post(f"/cardapio/pedidos/{cmd1_id}/pix-informado?key=chave-invalida")
        assert invalid_key_resp.status_code == 404

        invalid_token_resp = client.post("/api/cardapio/pedidos/acompanhar/token-invalido/pix-informado")
        assert invalid_token_resp.status_code == 404

        first_report = client.post(f"/cardapio/pedidos/{cmd2_id}/pix-informado?key={cmd2_key}")
        assert first_report.status_code == 200, first_report.text
        first_body = first_report.json()
        assert first_body["status"] == "aguardando_pagamento"
        assert first_body["pagamento"]["status"] == "pending"
        assert first_body["pagamento"]["cliente_informou_pagamento"] is True
        assert first_body["pagamento"]["pagamento_informado_em"] is not None

        second_report = client.post(f"/cardapio/pedidos/{cmd2_id}/pix-informado?key={cmd2_key}")
        assert second_report.status_code == 200, second_report.text
        second_body = second_report.json()
        assert second_body["pagamento"]["cliente_informou_pagamento"] is True
        assert second_body["pagamento"]["pagamento_informado_em"] == first_body["pagamento"]["pagamento_informado_em"]
        assert second_body["pagamento"]["status"] == "pending"

        token_report = client.post(f"/api/cardapio/pedidos/acompanhar/{raw_token1}/pix-informado")
        assert token_report.status_code == 200, token_report.text
        assert token_report.json()["status"] == "aguardando_pagamento"
        assert token_report.json()["pagamento"]["cliente_informou_pagamento"] is True
        assert token_report.json()["pagamento"]["status"] == "pending"

        cancelled_resp = client.post(
            f"/cardapio/pedidos/{cmd_cancelled_id}/pix-informado?key={cmd_cancelled_key}"
        )
        assert cancelled_resp.status_code == 409

        verify_session = SessionLocal(bind=disposable)
        try:
            refreshed_cmd2 = verify_session.query(Comanda).filter(Comanda.id == "cmd-dp-2").one()
            refreshed_intent2 = verify_session.query(OnlinePaymentIntent).filter(
                OnlinePaymentIntent.id == "22222222-2222-2222-2222-222222222222"
            ).one()
            assert refreshed_intent2.status == "pending"
            assert refreshed_intent2.approved_at is None
            assert refreshed_cmd2.status_comanda == "aguardando_pagamento"
            assert refreshed_cmd2.online_payment_status == "pending"
            assert verify_session.query(PrintJob).count() == 0
            assert verify_session.query(DirectPixReceipt).count() == 0
        finally:
            verify_session.close()

        token_a = create_access_token(subject="direct-pix-user-a", restaurante_id=99420, role="admin")
        pending_a = client.get("/payments/direct-pix/pending", headers={"Authorization": f"Bearer {token_a}"})
        assert pending_a.status_code == 200, pending_a.text
        rows_a = pending_a.json()
        assert [row["order_number"] for row in rows_a] == [102, 101, 100]
        assert next(row for row in rows_a if row["order_number"] == 101)["customer_phone"] == "(88) 99961-6937"
        assert next(row for row in rows_a if row["order_number"] == 100)["customer_reported"] is False
        assert rows_a[0]["customer_reported"] is True
        assert rows_a[0]["customer_reported_at"] is not None
        assert rows_a[0]["txid"]
        assert rows_a[1]["customer_reported"] is True
        assert rows_a[2]["customer_reported"] is False
        assert all(row["order_number"] != 201 for row in rows_a)

        token_b = create_access_token(subject="direct-pix-user-b", restaurante_id=99421, role="admin")
        pending_b = client.get("/payments/direct-pix/pending", headers={"Authorization": f"Bearer {token_b}"})
        assert pending_b.status_code == 200, pending_b.text
        assert [row["order_number"] for row in pending_b.json()] == [201]
    finally:
        if previous_override is None:
            app.dependency_overrides.pop(get_db, None)
        else:
            app.dependency_overrides[get_db] = previous_override
        disposable.dispose()


def test_confirm_receipt_records_pix_but_waits_for_explicit_acceptance(db, monkeypatch):
    from app.application.orders.lifecycle import OrderLifecycleCoordinator
    from app.online_order_control_models import OnlineOrderOperationalAudit
    from fastapi import BackgroundTasks
    from app.routes.orders_core import _operational_online_payment_filter, _listar_delivery_operacional, fechar_comanda

    intent, _ = order(db, monkeypatch)
    comanda = db.query(Comanda).filter(Comanda.id == intent.comanda_id).one()
    assert comanda.delivery_status == 'pendente'
    assert comanda.online_payment_status == 'pending'

    with pytest.raises(HTTPException) as unchecked:
        confirm_receipt(
            intent.id,
            ReceiptConfirmation(received_amount='100.00', checked_bank_statement=False),
            db,
            SimpleNamespace(id='direct-pix-user'),
        )
    assert unchecked.value.status_code == 422
    db.refresh(comanda)
    assert comanda.delivery_status == 'pendente'
    assert comanda.online_payment_status == 'pending'

    payload = ReceiptConfirmation(received_amount='100.00', bank_reference='E' + '4' * 31, checked_bank_statement=True)
    result = confirm_receipt(intent.id, payload, db, SimpleNamespace(id='direct-pix-user'))
    assert result == {'status': 'approved', 'already_confirmed': False}

    db.refresh(comanda)
    assert comanda.online_payment_status == 'approved'
    assert comanda.delivery_status == 'pendente'
    assert comanda.valor_pago == 100
    assert all(item.pago for item in comanda.itens)
    assert db.query(Comanda).filter(_operational_online_payment_filter(), Comanda.id == comanda.id).count() == 1
    assert db.query(OnlineOrderOperationalAudit).filter_by(action='direct_pix_confirmed_accepted').count() == 0
    outbox_count = db.query(IntegrationOutbox).count()
    assert outbox_count > 0

    retry = confirm_receipt(intent.id, payload, db, SimpleNamespace(id='direct-pix-user'))
    assert retry == {'status': 'approved', 'already_confirmed': True}
    assert db.query(Pagamento).count() == 1
    assert db.query(DirectPixReceipt).count() == 1
    assert db.query(IntegrationOutbox).count() == outbox_count
    assert comanda.delivery_status == 'pendente'
    transition = OrderLifecycleCoordinator.transition_check_status(
        db, restaurant_id=comanda.restaurante_id, comanda_id=comanda.id,
        target_status='aceito', operator_user_id='direct-pix-user', commit=False,
    )
    assert transition.changed and transition.first_accept
    assert comanda.delivery_status == 'aceito'
    assert comanda.online_payment_status == 'approved'
    assert db.query(Pagamento).count() == 1

    def active_ids():
        return {str(detail.id) for detail in _listar_delivery_operacional(db, pending_only=False)}

    assert str(comanda.id) in active_ids()
    operator = db.query(Usuario).filter_by(id='direct-pix-user').one()
    with pytest.raises(HTTPException) as still_in_preparation:
        fechar_comanda(comanda.id, BackgroundTasks(), db=db, current_garcom=operator)
    assert still_in_preparation.value.status_code == 409
    assert not comanda.fechada and str(comanda.id) in active_ids()
    OrderLifecycleCoordinator.transition_check_status(
        db, restaurant_id=comanda.restaurante_id, comanda_id=comanda.id,
        target_status='pronto', operator_user_id=operator.id, commit=False,
    )
    assert str(comanda.id) in active_ids()
    closed = fechar_comanda(comanda.id, BackgroundTasks(), db=db, current_garcom=operator)
    assert closed.fechada and str(comanda.id) not in active_ids()
    assert db.query(Pagamento).count() == 1


def test_release_unpaid_advances_order_to_kanban_keeping_pix_pending(db, monkeypatch):
    from app.online_order_control_models import OnlineOrderOperationalAudit

    intent, _ = order(db, monkeypatch)
    comanda = db.query(Comanda).filter(Comanda.id == intent.comanda_id).one()
    assert comanda.delivery_status == 'pendente'

    released = release_unpaid(
        intent.id,
        UnpaidRelease(acknowledge_payment_pending=True),
        db,
        SimpleNamespace(id='direct-pix-user'),
    )
    assert released == {'status': 'pending', 'released_unpaid': True, 'already_released': False}

    db.refresh(comanda)
    assert comanda.online_payment_status == 'pending_released'
    assert comanda.delivery_status == 'aceito'
    assert db.query(Pagamento).count() == 0
    outbox_after_release = db.query(IntegrationOutbox).count()

    confirmed = confirm_receipt(
        intent.id,
        ReceiptConfirmation(received_amount='100.00', checked_bank_statement=True),
        db,
        SimpleNamespace(id='direct-pix-user'),
    )
    assert confirmed == {'status': 'approved', 'already_confirmed': False}
    db.refresh(comanda)
    assert comanda.online_payment_status == 'approved'
    assert comanda.delivery_status == 'aceito'
    assert db.query(Pagamento).count() == 1
    assert db.query(IntegrationOutbox).count() == outbox_after_release
    assert db.query(OnlineOrderOperationalAudit).filter_by(action='direct_pix_confirmed_accepted').count() == 0

def test_release_unpaid_rolls_back_partial_first_print_and_exposes_recovery(db, monkeypatch):
    from app.application.printing import PrintingApplicationService, UniversalPrintingError
    from app.models import PrintJob
    from app.routes.orders_core import _listar_delivery_operacional
    from app.smartpos_models import RestauranteCapability

    intent, _ = order(db, monkeypatch)
    db.add(RestauranteCapability(restaurante_id=99420, capability="printing", enabled=True))
    db.commit()
    real_print = PrintingApplicationService.request_print

    def write_then_fail(db, print_intent):
        assert real_print(db, print_intent)
        raise UniversalPrintingError("QA: falha após enfileirar a via", status_code=500)

    monkeypatch.setattr(PrintingApplicationService, "request_print", staticmethod(write_then_fail))
    payload = UnpaidRelease(acknowledge_payment_pending=True)
    operator = SimpleNamespace(id="direct-pix-user")
    assert release_unpaid(intent.id, payload, db, operator)["released_unpaid"]
    assert db.query(PrintJob).count() == 0
    assert db.query(Pagamento).count() == db.query(DirectPixReceipt).count() == 0
    assert intent.status == "pending"
    [snapshot] = _listar_delivery_operacional(db, pending_only=False)
    assert snapshot.id == intent.comanda_id
    assert snapshot.delivery_status == "aceito"
    assert snapshot.online_payment_status == "pending_released"
    assert snapshot.impressao_primeira_via_falhou is True
    assert release_unpaid(intent.id, payload, db, operator)["already_released"]
    assert db.query(PrintJob).count() == 0


def test_subscription_notice_and_mixed_obligations_respect_their_grace(db):
    from app.services.direct_pix_billing import billing_summary, new_sales_allowed
    due = dt.datetime(2026,12,1,3,tzinfo=dt.timezone.utc)
    sub = SaaSSubscription(restaurante_id=99420,billing_cycle='monthly',status='trialing',
        payment_method_type='pix',trial_started_at=due-dt.timedelta(days=7),trial_ends_at=due,
        current_period_end=due)
    db.add(sub)
    db.commit()
    last_day = due-dt.timedelta(hours=3)
    assert billing_summary(db,99420,now=last_day)['last_trial_day']
    assert not billing_summary(db,99420,now=last_day)['due_today']
    on_due = billing_summary(db,99420,now=due)
    assert on_due['due_today'] and not on_due['last_trial_day']
    assert on_due['grace_until'] == (due+dt.timedelta(days=5)).isoformat()
    assert new_sales_allowed(db,99420,now=due+dt.timedelta(days=4))
    fixed = DirectPixFeeInvoice(restaurante_id=99420,period='2026-12',fees=Decimal('0'),
        subscription_amount=Decimal('79.90'),status='open',due_at=due)
    db.add(fixed); db.commit()
    assert billing_summary(db,99420,now=due)['invoice_id'] == fixed.id
    assert new_sales_allowed(db,99420,now=due+dt.timedelta(days=5))
    assert not new_sales_allowed(db,99420,now=due+dt.timedelta(days=5,seconds=1))
    # A fee-only obligation can become restrictive before the subscription.
    fee = DirectPixFeeInvoice(restaurante_id=99420,period='2026-11',fees=Decimal('1'),
        subscription_amount=Decimal('0'),status='open',due_at=due+dt.timedelta(days=1))
    db.add(fee); db.commit()
    now=due+dt.timedelta(days=4,seconds=1)
    summary=billing_summary(db,99420,now=now)
    assert summary['invoice_id'] == fee.id and summary['status'] == 'restricted'
    assert not new_sales_allowed(db,99420,now=now)
    assert new_sales_allowed(db,99421,now=now)
