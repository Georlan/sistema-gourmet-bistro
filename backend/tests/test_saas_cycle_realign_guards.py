"""Calendar mutations cannot silently shorten the corrective transition."""
import datetime as dt
from decimal import Decimal
import pytest
from fastapi import HTTPException
from app.database import SessionLocal
from app.saas_billing_models import SaaSSubscription
from app.services.saas_subscription_admin import preview_or_apply_subscription_config,transition_subscription_lifecycle
from app.services.saas_cycle_realign import CycleRealignmentConflict
from test_saas_cycle_competence_selector import activated
from test_saas_cycle_realign_persistence import seeded, preview,confirm,date


def test_innocent_admin_preview_preserves_notice_grace(activated,monkeypatch):
    rid,_=activated
    with SessionLocal(restaurante_id=rid) as db:
        view=preview_or_apply_subscription_config(db,rid,{"reason":"Revisão inocente"},actor="qa",
            apply=False,now=date(2027,1,3))
        assert view["after"]["subscription"]["graceUntil"]["utc"]==date(2027,1,7).isoformat()
        changed=preview_or_apply_subscription_config(db,rid,{"grace_days":3,"billing_due_day":28,
            "reason":"Alteração incompatível"},actor="qa",apply=False,now=date(2027,1,3))
        assert not changed["canApply"]


def test_reactivate_preserves_transition_and_no_implicit_emit(activated):
    rid,_=activated
    with SessionLocal(restaurante_id=rid) as db:
        transition_subscription_lifecycle(db,rid,action="suspend",actor="qa",reason="Pausa explícita",
            emit_charge=False,now=date(2027,1,3))
        transition_subscription_lifecycle(db,rid,action="reactivate",actor="qa",reason="Retomar operação",
            emit_charge=False,now=date(2027,1,3))
        sub=db.query(SaaSSubscription).filter_by(restaurante_id=rid).one()
        assert sub.grace_until.replace(tzinfo=dt.timezone.utc)==date(2027,1,7)
        assert sub.grace_days==5 and sub.status=="past_due"
        with pytest.raises(HTTPException):
            transition_subscription_lifecycle(db,rid,action="mark_past_due",actor="qa",reason="Sobrescrever carência",
                grace_days=15,emit_charge=True,now=date(2027,1,3))


def test_current_contract_and_pix_are_bound_to_approval(seeded,monkeypatch):
    from types import SimpleNamespace
    from app.services import saas_cycle_realign_persistence as service
    rid,iid=seeded
    p=preview(rid,iid)
    monkeypatch.setattr(service,"resolve_tenant_subscription_price",lambda *a,**k:
        SimpleNamespace(amount=Decimal("79.90"),billing_cycle="monthly",contract_protocol="new-terms",
            plan_code="pocket",source="contract_terms",grant_id=None))
    with pytest.raises(CycleRealignmentConflict):confirm(rid,iid,p["revision"])
    monkeypatch.setattr(service,"resolve_tenant_subscription_price",lambda *a,**k:
        SimpleNamespace(amount=Decimal("99.90"),billing_cycle="monthly",contract_protocol="new-terms",
            plan_code="pocket",source="contract_terms",grant_id=None))
    with pytest.raises(CycleRealignmentConflict):preview(rid,iid)
    with SessionLocal(restaurante_id=rid) as db:
        sub=db.query(SaaSSubscription).filter_by(restaurante_id=rid).one()
        sub.payment_method_type="credit_card";db.commit()
    with pytest.raises(CycleRealignmentConflict):preview(rid,iid)


def test_pg_force_rls_downgrade_cannot_hide_existing_history(seeded):
    from app.database import engine
    if engine.dialect.name!="postgresql":
        pytest.skip("Requires PostgreSQL RLS")
    import os,importlib.util
    from pathlib import Path
    from sqlalchemy import create_engine,text
    from sqlalchemy.engine import make_url
    from sqlalchemy.exc import DBAPIError
    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from app.services.saas_cycle_realign_activation import preview_notice,publish_notice
    rid,iid=seeded
    p=preview(rid,iid);a=confirm(rid,iid,p["revision"])
    notice=preview_notice(rid,a["id"],now=date(2027,1,2))
    publish_notice(rid,a["id"],revision=notice["revision"],confirm_explicit=True,
        actor="qa",reason="Publicação sintética",now=date(2027,1,2))
    url=make_url(os.environ["REALIGNMENT_PG_BOOTSTRAP_TEST_URL"])
    assert url.host in {"127.0.0.1","localhost"} and url.database=="koma_saas_cycle_realign_test"
    assert engine.url.host==url.host and engine.url.port==url.port and engine.url.database==url.database
    db=create_engine(url)
    try:
        with db.connect() as conn:
            trans=conn.begin()
            try:
                conn.execute(text("ALTER TABLE public.saas_cycle_realignment_publications OWNER TO worker_test"))
                conn.execute(text("SET LOCAL ROLE worker_test"))
                assert conn.execute(text("SELECT count(*) FROM public.saas_cycle_realignment_publications")).scalar()==0
                file=Path(__file__).resolve().parents[1]/"alembic/versions/20270101cyclepublish1_saas_cycle_realign_publication.py"
                spec=importlib.util.spec_from_file_location("realign_test_migration",file)
                mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)
                with Operations.context(MigrationContext.configure(conn)):
                    with pytest.raises(DBAPIError):
                        mod.downgrade()
            finally:
                trans.rollback()
            assert conn.execute(text("SELECT count(*) FROM public.saas_cycle_realignment_publications WHERE restaurante_id=:rid"),{"rid":rid}).scalar()==1
    finally:
        db.dispose()
