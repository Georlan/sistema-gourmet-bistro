"""Independent regression for audited notice and subscription projection.

Synthetic tenants only, no external calls or release of billing.
"""
import datetime as dt
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from app.database import SessionLocal, engine
from app.models import DirectPixFeeInvoice, Restaurante, SuperAdminAuditLog, Usuario
from app.saas_billing_models import SaaSCycleRealignmentRelease, SaaSSubscription
from app.services.saas_cycle_competence import first_cycle_view
from app.services.saas_cycle_realign_activation import (
    acknowledge_notice, acknowledge_published_notice, activate_realignment,
    pending_publication, preview_activation, preview_notice, publish_notice,
)
from test_saas_cycle_realign_persistence import seeded, preview, confirm, date


def test_published_notice_repeated_read_and_activation_cannot_move_first_display(seeded):
    rid, invoice_id = seeded
    other = rid + 9999999
    first = date(2027, 1, 2) + dt.timedelta(hours=1, minutes=4, seconds=12, microseconds=452932)
    admin, peer = f"independent-admin-{rid}", f"independent-peer-{rid}"
    with SessionLocal(restaurante_id=rid) as db:
        db.add_all([
            Usuario(id=admin, restaurante_id=rid, nome="QA", email=f"qa-{rid}@example.test", cargo="admin", status="ativo"),
            Usuario(id=peer, restaurante_id=rid, nome="QA Peer", email=f"peer-{rid}@example.test", cargo="admin", status="ativo"),
        ])
        db.commit()
    with SessionLocal(restaurante_id=other) as db:
        db.add(Restaurante(id=other, nome="Other", slug=f"qa-ind-{other}", plano="pocket"))
        db.commit()
    approved = confirm(rid, invoice_id, preview(rid, invoice_id)["revision"])
    approval = approved["id"]
    notice = preview_notice(rid, approval, now=first)
    publication = publish_notice(rid, approval, revision=notice["revision"],
        confirm_explicit=True, actor="QA", reason="publicação sintética", now=first)
    for _ in range(3):
        view = pending_publication(rid, user_id=admin)
        assert view["displayed_at"] is None and view["acknowledged_at"] is None
        assert pending_publication(other, user_id=admin) is None
    display = acknowledge_notice(rid, approval, user_id=admin, revision=notice["revision"],
        confirm_seen=True, publication_id=publication["id"], evidence_type="displayed", now=first)
    assert display["seen_at"] == first.isoformat()
    later = first + dt.timedelta(hours=4)
    duplicate = acknowledge_notice(rid, approval, user_id=admin, revision=notice["revision"],
        confirm_seen=True, publication_id=publication["id"], evidence_type="displayed", now=later)
    assert duplicate["seen_at"] == first.isoformat()
    if engine.dialect.name == "postgresql":
        barrier = Barrier(2)
        def mark(_):
            barrier.wait()
            return acknowledge_published_notice(rid, publication["id"], user_id=admin,
                revision=notice["revision"], confirm_ack=True, now=later)
        with ThreadPoolExecutor(max_workers=2) as pool:
            ack = list(pool.map(mark, range(2)))
        assert ack[0]["acknowledged_at"] == ack[1]["acknowledged_at"]
    else:
        ack = [acknowledge_published_notice(rid, publication["id"], user_id=admin,
            revision=notice["revision"], confirm_ack=True, now=later)]
    assert ack[0]["displayed_at"] == first.isoformat()
    view = pending_publication(rid, user_id=admin)
    assert view["acknowledged_at"] == ack[0]["acknowledged_at"]
    assert pending_publication(rid, user_id=peer)["acknowledged_at"] is None
    plan = preview_activation(rid, approval, now=later)
    assert plan["grace_deadline"] == (first + dt.timedelta(days=5)).isoformat()
    activate_realignment(rid, approval, revision=plan["revision"], confirm_explicit=True,
        actor="QA", reason="ativação sintética", now=later)
    view = pending_publication(rid, user_id=admin)
    assert view["displayed_at"] == first.isoformat() and view["grace_until"] == plan["grace_deadline"]
    assert view["acknowledged_at"] == ack[0]["acknowledged_at"]
    with SessionLocal(restaurante_id=rid) as db:
        sub = db.query(SaaSSubscription).filter_by(restaurante_id=rid).one()
        cycle = first_cycle_view(db, rid, sub)
        assert cycle["commercialPeriod"] == "2026-12" and cycle["amount"] == "79.90"
        assert cycle["dueAt"] == date(2026, 12, 30).isoformat()
        assert cycle["nextCycleDueAt"] == date(2027, 1, 30).isoformat()
        assert cycle["status"] == "pending_emission"
        assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid).count() == 1
        assert db.query(DirectPixFeeInvoice).filter_by(id=invoice_id).one().status == "paid"
        assert db.query(SaaSCycleRealignmentRelease).filter_by(restaurante_id=rid).count() == 0
        assert db.query(SuperAdminAuditLog).filter_by(restaurante_id=rid, actor=admin,
            action="SAAS_CYCLE_NOTICE_ACK_OPTIONAL").count() == 1
        assert sub.trial_started_at.replace(tzinfo=dt.timezone.utc) == date(2026, 11, 24)
        assert sub.trial_ends_at.replace(tzinfo=dt.timezone.utc) == date(2026, 12, 1)
        assert sub.first_charge_eligible_at.replace(tzinfo=dt.timezone.utc) == date(2026, 12, 1)
