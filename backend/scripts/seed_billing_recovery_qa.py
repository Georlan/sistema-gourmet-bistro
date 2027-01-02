"""Opt-in browser QA seed; only a disposable local PostgreSQL database.
Run with PYTHONPATH=backend:backend/tests. No real customer or provider data.
"""
import datetime as dt, json, uuid, os
from pathlib import Path
from sqlalchemy.engine import make_url
url = make_url(os.environ.get("DATABASE_URL", ""))
if (os.environ.get("ENVIRONMENT") != "test" or url.host != "127.0.0.1"
        or url.database != "koma_e2e_billing_test" or url.username != "worker_test"):
    raise SystemExit("Refusing fixture outside isolated local QA")
if not os.environ.get("SECRET_KEY") or not os.environ.get("SUPERADMIN_USERNAME"):
    raise SystemExit("Set synthetic local test configuration before seeding")

from decimal import Decimal
from app.database import SessionLocal, tenant_session_scope
from app.models import Restaurante, Usuario, DirectPixFeeInvoice, ConfiguracaoRestaurante, CaixaTurno
from app.saas_billing_models import SaaSSubscription
from app.security import create_access_token, get_password_hash
from app.services.saas_cycle_realign_persistence import preview_confirmation, confirm_realignment
from app.services.saas_cycle_realign_activation import preview_notice, publish_notice
from test_saas_asaas_billing_v5 import _link_contract
UTC=dt.timezone.utc
D=lambda y,m,d:dt.datetime(y,m,d,3,tzinfo=UTC)
out={}
for rid in (990051,990052):
    iid=str(uuid.uuid4()); user=f'qa-full-{rid}'
    with SessionLocal() as db:
        with tenant_session_scope(db,rid):
            db.add(Restaurante(id=rid,nome='QA Full Stack',slug=f'qa-full-{rid}',plano='pocket',billing_mode='subscription',saas_status='active'))
            db.flush()
            db.add(ConfiguracaoRestaurante(restaurante_id=rid))
            db.add(Usuario(id=user,restaurante_id=rid,nome='QA',usuario=f'{user}@test.invalid',email=f'{user}@test.invalid',senha_hash=get_password_hash(uuid.uuid4().hex),cargo='admin',status='ativo'))
            db.flush()
            db.add(CaixaTurno(restaurante_id=rid,aberto_por_id=user,saldo_inicial=Decimal('0.00'),status='aberto'))
            _link_contract(db,tenant_id=rid,amount='79.90')
            db.add(SaaSSubscription(restaurante_id=rid,provider='asaas',payment_method_type='pix',billing_cycle='monthly',status='active',trial_started_at=D(2026,11,24),trial_ends_at=D(2026,12,1),first_charge_eligible_at=D(2026,12,1),current_period_start=D(2026,12,1),current_period_end=D(2027,1,30),billing_due_day=30,grace_days=5))
            db.add(DirectPixFeeInvoice(id=iid,restaurante_id=rid,period='2026-12',provider='asaas',provider_status='RECEIVED',subscription_due_at=D(2026,12,1),due_at=D(2026,12,1),status='paid',subscription_amount=Decimal('79.90'),fees=Decimal('0'),paid_at=D(2026,12,16),confirmed_at=D(2026,12,16),payment_payload={'asaas_paid_cycle':{'start':D(2026,12,1).isoformat(),'end':D(2027,1,30).isoformat()}}))
            db.commit()
    p=preview_confirmation(rid,iid,first_due=D(2026,12,30))
    a=confirm_realignment(rid,iid,first_due=D(2026,12,30),revision=p['revision'],confirm_explicit=True,actor='qa',reason='aprovação sintética')
    n=preview_notice(rid,a['id'])
    pub=publish_notice(rid,a['id'],revision=n['revision'],confirm_explicit=True,actor='qa',reason='publicação sintética')
    out[str(rid)]={'id':rid,'user':user,'invoice':iid,'approval':a['id'],'publication':pub['id'],'token':create_access_token(subject=user,restaurante_id=rid,role='admin')}
def private_write(path, value):
    fd = os.open(Path(path), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(value)

private_write(os.environ["KOMA_BILLING_QA_SEED"], json.dumps(out))
private_write(os.environ["KOMA_BILLING_QA_ADMIN_TOKEN"], create_access_token(
    subject=os.environ["SUPERADMIN_USERNAME"], restaurante_id=0, role="superadmin"))
print("Generated", len(out), "synthetic tenant fixtures")
