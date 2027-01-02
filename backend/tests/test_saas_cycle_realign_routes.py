"""HTTP boundary proof on synthetic records; no provider charge."""
from fastapi.testclient import TestClient
from types import SimpleNamespace
from app.main import app
from app.database import SessionLocal
from app.models import Usuario, DirectPixFeeInvoice, Restaurante
from app.routes.super_admin import get_current_admin
from app.security import get_current_user, create_access_token
from app.saas_billing_models import SaaSSubscription
from test_saas_cycle_realign_persistence import seeded


def test_admin_publish_tenant_display_activate_release_http(seeded):
    rid,iid=seeded
    with SessionLocal(restaurante_id=rid) as db:
        user_id=f"qa-route-{rid}"
        db.add(Usuario(id=user_id,restaurante_id=rid,nome="QA",email=f"{user_id}@example.test",
            cargo="admin",status="ativo"))
        peer=f"qa-peer-{rid}"
        db.add(Usuario(id=peer,restaurante_id=rid,nome="Outro admin",
            email=f"{peer}@example.test",cargo="admin",status="ativo"))
        waiter=f"qa-waiter-{rid}"
        db.add(Usuario(id=waiter,restaurante_id=rid,nome="QA",email=f"{waiter}@example.test",
            cargo="garcom",status="ativo"));db.commit()
    other=rid+999999
    with SessionLocal(restaurante_id=other) as db:
        db.add(Restaurante(id=other,nome="Other QA",slug=f"qa-other-{other}",plano="pocket"))
        db.flush()
        other_user=f"qa-other-{other}"
        db.add(Usuario(id=other_user,restaurante_id=other,nome="QA",email=f"{other_user}@example.test",
            cargo="admin",status="ativo"));db.commit()
    tenant_headers={"Authorization":"Bearer "+create_access_token(user_id,restaurante_id=rid,role="admin")}
    other_headers={"Authorization":"Bearer "+create_access_token(other_user,restaurante_id=other,role="admin")}
    peer_headers={"Authorization":"Bearer "+create_access_token(peer,restaurante_id=rid,role="admin")}
    waiter_headers={"Authorization":"Bearer "+create_access_token(waiter,restaurante_id=rid,role="garcom")}
    client=TestClient(app)
    base=f"/api/super-admin/billing/restaurants/{rid}/cycle-realignment"
    tenant="/api/subscription/cycle-realignment/notice"
    payload={"invoice_id":iid,"first_due_date":"2026-12-30"}
    assert client.post(f"{base}/preview",json=payload).status_code in {401,403}
    try:
        app.dependency_overrides[get_current_admin]=lambda:{"user":"qa-support","permissions":["billing:read"]}
        assert client.post(f"{base}/preview",json=payload).status_code==200
        assert client.post(f"{base}/approve",json={**payload,"revision":"0"*64,
            "confirm_explicit":True,"reason":"Sem permissão"}).status_code==403
        app.dependency_overrides[get_current_admin]=lambda:{"user":"qa-admin"}
        r=client.post(f"{base}/preview",json=payload);assert r.status_code==200,r.text
        p=r.json()
        assert p["historical_period"]=="2026-12" and p["historical_commercial_period"]=="2026-11"
        assert p["first_competence"]=="2027-01" and p["first_commercial_period"]=="2026-12"
        confirm={"confirm_explicit":True,"reason":"Realinhamento sintético","revision":p["revision"]}
        wrong=f"/api/super-admin/billing/restaurants/{rid+999999}/cycle-realignment"
        assert client.post(f"{wrong}/approve",json={**payload,**confirm}).status_code==409
        assert client.post(f"{base}/approve",json={**payload,**confirm,"revision":"0"*64}).status_code==409
        a=client.post(f"{base}/approve",json={**payload,**confirm});assert a.status_code==200,a.text
        aid=a.json()["id"]
        n=client.get(f"{base}/{aid}/notice-preview");assert n.status_code==200,n.text
        assert "11/2026" in n.json()["message"] and "30/11/2026" in n.json()["message"]
        assert "12/2026" in n.json()["message"] and "30/12/2026" in n.json()["message"]
        assert "competência 2027-01" not in n.json()["message"]
        pub=client.post(f"{base}/{aid}/publish",json={**confirm,"revision":n.json()["revision"]})
        assert pub.status_code==200,pub.text
        pid=pub.json()["id"];assert pub.json()["delivered"] is False
        assert client.get(f"{base}/{aid}/activation-preview").status_code==409
        assert client.get(tenant).status_code in {401,403}
        assert client.get(tenant,headers=other_headers).json()["notice"] is None
        assert client.post(f"{tenant}/{pid}/displayed",headers=other_headers,json={"revision":n.json()["revision"],"displayed":True}).status_code==404
        assert client.get(tenant,headers=waiter_headers).status_code==403
        got=client.get(tenant,headers=tenant_headers).json()["notice"]
        assert got["publication_id"]==pid and got["displayed_at"] is None
        assert got["acknowledged_at"] is None
        before=client.get("/api/subscription",headers=tenant_headers).json()["subscription"]
        assert before["cycleRealignment"] is None
        assert client.get(f"{base}/{aid}/activation-preview").status_code==409
        assert client.post(f"{tenant}/{pid}/displayed",headers=tenant_headers,json={"revision":"0"*64,"displayed":True}).status_code==409
        first=client.post(f"{tenant}/{pid}/displayed",headers=tenant_headers,json={"revision":got["revision"],"displayed":True})
        assert first.status_code==200,first.text
        assert first.json()["evidence_type"]=="displayed"
        again=client.post(f"{tenant}/{pid}/displayed",headers=tenant_headers,json={"revision":got["revision"],"displayed":True})
        assert again.json()["seen_at"]==first.json()["seen_at"]
        ack=client.post(f"{tenant}/{pid}/acknowledged",headers=tenant_headers,json={"revision":got["revision"],"acknowledged":True})
        assert ack.status_code==200,ack.text
        assert ack.json()["displayed_at"]==first.json()["seen_at"]
        ack2=client.post(f"{tenant}/{pid}/acknowledged",headers=tenant_headers,json={"revision":got["revision"],"acknowledged":True})
        assert ack2.json()["acknowledged_at"]==ack.json()["acknowledged_at"]
        read=client.get(tenant,headers=tenant_headers).json()["notice"]
        assert read["acknowledged_at"]==ack.json()["acknowledged_at"]
        assert read["displayed_at"]==first.json()["seen_at"]
        peer_notice=client.get(tenant,headers=peer_headers).json()["notice"]
        assert peer_notice["acknowledged_at"] is None
        assert peer_notice["displayed_at"]==first.json()["seen_at"]
        assert client.get(tenant,headers=other_headers).json()["notice"] is None
        hist = "/api/subscription/cycle-realignment/notices/read"
        assert client.get(hist).status_code in {401,403}
        assert client.get(hist,headers=waiter_headers).status_code==403
        assert client.get(hist,headers=peer_headers).json()["notices"]==[]
        assert client.get(hist,headers=other_headers).json()["notices"]==[]
        history=client.get(hist,headers=tenant_headers)
        assert history.status_code==200,history.text
        assert history.json()["notices"] == [{
            "publication_id":pid,"message":read["message"],
            "published_at":read["published_at"],"acknowledged_at":ack.json()["acknowledged_at"],
        }]
        ap=client.get(f"{base}/{aid}/activation-preview");assert ap.status_code==200,ap.text
        assert client.post(f"{base}/{aid}/activate",json={**confirm,"revision":"0"*64}).status_code==409
        ac=client.post(f"{base}/{aid}/activate",json={**confirm,"revision":ap.json()["revision"]})
        assert ac.status_code==200,ac.text
        assert ac.json()["emission_released"] is False
        current=client.get("/api/subscription",headers=tenant_headers)
        assert current.status_code==200,current.text
        invoice=current.json()["subscription"]["currentInvoice"]
        cycle=current.json()["subscription"]["cycleRealignment"]
        assert cycle == {
            "commercialPeriod": "2026-12",
            "dueAt": "2026-12-30T03:00:00+00:00",
            "graceUntil": ap.json()["grace_deadline"],
            "nextCycleDueAt": "2027-01-30T03:00:00+00:00",
            "amount": "79.90", "status": "pending_emission",
        }
        assert invoice["period"]=="2026-12" and invoice["commercialPeriod"]=="2026-11"
        assert invoice["commercialDueAt"].startswith("2026-11-30")
        retry=client.post(f"{tenant}/{pid}/displayed",headers=tenant_headers,json={"revision":got["revision"],"displayed":True})
        assert retry.status_code==200 and retry.json()["seen_at"]==first.json()["seen_at"]
        activated_notice=client.get(tenant,headers=tenant_headers).json()["notice"]
        assert activated_notice["activated_at"] and activated_notice["grace_until"]
        rel=client.get(f"{base}/release-preview");assert rel.status_code==200,rel.text
        response=client.post(f"{base}/release",json={**confirm,"revision":rel.json()["revision"]})
        assert response.status_code==200,response.text
        stat=client.get(f"{base}/status").json()
        assert stat["display"]["evidence_type"]=="displayed" and stat["release"]["manual_only"]
        with SessionLocal(restaurante_id=rid) as db:
            assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid).count()==1
            assert db.query(DirectPixFeeInvoice).filter_by(id=iid).one().status=="paid"
            sub=db.query(SaaSSubscription).filter_by(restaurante_id=rid).one()
            assert sub.grace_days==5
            from app.services.saas_cycle_competence import first_cycle_view
            from decimal import Decimal
            inv=DirectPixFeeInvoice(restaurante_id=rid,period="2027-01",provider="asaas",
                subscription_due_at=sub.current_period_end, due_at=sub.current_period_end,
                status="open", subscription_amount=Decimal("79.90"),fees=Decimal("0"))
            db.add(inv);db.flush()
            assert first_cycle_view(db,rid,sub)["status"]=="open"
            original_due=inv.subscription_due_at
            inv.subscription_due_at=original_due+__import__("datetime").timedelta(days=1);db.flush()
            assert first_cycle_view(db,rid,sub)["status"]=="review"
            from app.services.saas_cycle_competence import invoice_commercial_reference
            assert invoice_commercial_reference(db,rid,inv)=={}
            inv.subscription_due_at=original_due
            inv.status="paid";db.flush()
            assert first_cycle_view(db,rid,sub)["status"]=="paid"
            for ambiguous in ("refunded", "canceled", "unknown"):
                inv.status=ambiguous;db.flush()
                assert first_cycle_view(db,rid,sub)["status"]=="review"
            from app.services.saas_asaas_billing import advance_paid_period_preserving_anchor
            import datetime as dt
            advance_paid_period_preserving_anchor(sub, due_at=sub.current_period_end,
                paid_at=dt.datetime(2027,1,16,3,tzinfo=dt.timezone.utc),
                preserve_due_cycle=True, now=dt.datetime(2027,1,16,3,tzinfo=dt.timezone.utc))
            assert sub.current_period_end.isoformat().startswith("2027-01-30")
            assert first_cycle_view(db,rid,sub) is None
            db.rollback()
    finally:
        app.dependency_overrides.pop(get_current_admin,None)
        app.dependency_overrides.pop(get_current_user,None)
