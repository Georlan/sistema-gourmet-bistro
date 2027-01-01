"""Synthetic regression for real TEST 204 + stale readbacks; no provider access."""
from datetime import datetime, timedelta, timezone
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4
import json

import httpx
import pytest
from fastapi import Response
from app.adapters.orders.ifood_api import IfoodAPI, IfoodApplicationCredentials
from app.adapters.orders.ifood_merchant import Merchant, ExistingPause
from app.models import MarketplaceMerchantBinding, Restaurante
from app.database import SessionLocal
from app.services import ifood_merchant as service
from app.services.ifood_sandbox import _current
from app.services.ifood_readiness import _TEST_APP
from app.services.ifood_pause_receipt import PauseReceiptRepository, canonical, proposal, classify
from app.services.ifood_hours_receipt import HoursReceiptRepository
from app.routes import ifood_channel_settings as route

@pytest.fixture
def sandbox(monkeypatch):
    rid = 90000 + uuid4().int % 1_000_000_000
    mid = uuid4()
    for k,v in dict(PILOT_ENVIRONMENT="test", PILOT_RESTAURANT_ID=str(rid), PILOT_MERCHANT_ID=str(mid),
                    CLIENT_ID=str(_TEST_APP),CLIENT_SECRET="fixture", PILOT_ENABLED="0",PILOT_PRESENCE="0",MERCHANT_WRITES="sandbox").items():
        monkeypatch.setenv("KOMA_IFOOD_"+k,v)
    with SessionLocal(restaurante_id=rid) as db:
        db.add(Restaurante(id=rid,nome="QA Pause",plano="premium"))
        db.flush()
        db.add(MarketplaceMerchantBinding(restaurante_id=rid,provider="ifood",merchant_id=str(mid),environment="test",active=True,auto_accept=False,authorization_status="authorized",authorized_modules={"events":True,"order":True,"merchant":True}))
        db.commit()
        scope=_current(db,rid,"merchant")
    visible=[]; writes=[]; behaviour={}
    def handler(req):
        if req.url.path.endswith("/token"):
            return httpx.Response(200,json={"accessToken":"fixture","type":"bearer","expiresIn":3600})
        if req.method=="POST" and req.url.path.endswith("/interruptions"):
            writes.append("POST")
            if behaviour.get("post_failure") == "timeout":
                raise httpx.ReadTimeout("private-response")
            if behaviour.get("post_failure") == "429":
                return httpx.Response(429, headers={"Retry-After":"19"})
            behaviour["created"]={"id":"exact-id",**json.loads(req.content)}
            response=behaviour.get("post_body",{"id":"exact-id"})
            return httpx.Response(201,json=response) if response is not None else httpx.Response(201)
        if req.method=="DELETE":
            assert req.url.path.endswith("/exact-id")
            writes.append("DELETE")
            if behaviour.get("delete_failure") == "timeout":
                raise httpx.ReadTimeout("private-response")
            return httpx.Response(204)
        if req.url.path.endswith("/interruptions"):
            return httpx.Response(200,json=visible)
        if req.url.path.endswith("/opening-hours") or req.url.path.endswith("/status"):
            return httpx.Response(200,json=[])
        return httpx.Response(200,json={"id":str(mid),"test":"TEST","name":"QA"})
    api=IfoodAPI(httpx.Client(transport=httpx.MockTransport(handler)),IfoodApplicationCredentials("fixture","fixture"))
    api._last_merchant_details={"id":str(mid),"test":"TEST","name":"QA"}
    def scoped(db,rid,module,read,*,with_scope=False):
        return read(api,mid,scope) if with_scope else read(api,mid)
    monkeypatch.setattr(service,"read_scoped",scoped)
    monkeypatch.setattr(service,"_enabled",lambda rid:True)
    monkeypatch.setattr(route,"require_tenant_id",lambda:rid)
    yield scope,visible,writes,behaviour
    api.close()

def read():
    return route._merchant_request(Response(),None)

def pause_command(revision):
    now=datetime.now(timezone.utc).replace(microsecond=0)+timedelta(minutes=5)
    return service.SchedulePause(revision=revision,confirm="sandbox",action="pause",pause={"description":"TEST QA","start":now,"end":now+timedelta(minutes=5)})

def test_create_and_delete_stale_return_202_then_readback_only(sandbox):
    scope,visible,writes,behaviour=sandbox
    first=read()
    c=pause_command(first["revision"])
    response=Response();result=route._merchant_request(response,None,c)
    assert response.status_code==202 and result["pause_reconciliation"]["status"]=="pending" and not result["can_edit"]
    assert writes==["POST"] and result["revision"]!=first["revision"]
    # same confirmation during pending returns pending and does not issue a second write
    response=Response();result=route._merchant_request(response,None,c)
    assert response.status_code==202 and writes==["POST"]
    with pytest.raises(ValueError):
        HoursReceiptRepository(scope).claim("hours",[],[])
    visible.append(behaviour["created"])
    matched=read();assert matched["pause_reconciliation"]["status"]=="matched" and matched["can_edit"]
    resume=service.Resume(revision=matched["revision"],confirm="sandbox",action="resume",pause_id="exact-id")
    response=Response();pending=route._merchant_request(response,None,resume)
    assert response.status_code==202 and pending["pause_reconciliation"]["status"]=="pending" and writes==["POST","DELETE"]
    response=Response();route._merchant_request(response,None,resume)
    assert response.status_code==202 and writes==["POST","DELETE"]
    # stale GET only, then exact absence before expiration
    assert read()["pause_reconciliation"]["status"]=="pending"
    visible.clear()
    final=read();assert final["pause_reconciliation"]["status"]=="matched" and final["can_edit"]
    assert final["pauses"]==[] and final["revision"]!=first["revision"] and writes==["POST","DELETE"]

def test_absent_provider_id_must_match_unique_exact(sandbox):
    _,visible,writes,behaviour=sandbox
    behaviour["post_body"]=None
    result=route._merchant_request(Response(),None,pause_command(read()["revision"]))
    assert result["pause_reconciliation"]["status"]=="pending"
    visible.extend([behaviour["created"],dict(behaviour["created"],id="second")])
    result=read()
    assert result["pause_reconciliation"]["status"]=="conflict" and not result["can_edit"] and writes==["POST"]

def test_malformed_created_id_never_replays(sandbox):
    scope,visible,writes,behaviour=sandbox
    behaviour["post_body"]={"id":""}
    response=route._merchant_request(Response(),None,pause_command(read()["revision"]))
    assert response.status_code==502 and writes==["POST"]
    assert PauseReceiptRepository(scope).read()["status"]=="uncertain"
    visible.append(behaviour["created"])
    assert read()["pause_reconciliation"]["status"]=="uncertain"

def test_natural_expiry_is_not_proof_and_old_expiry_normalized():
    now=datetime.now(timezone.utc)
    expired=ExistingPause(id="old",description="old",start=now-timedelta(minutes=2),end=now-timedelta(minutes=1))
    target=ExistingPause(id="target",description="target",start=now-timedelta(minutes=1),end=now+timedelta(minutes=1))
    expected=canonical([expired,target])
    receipt={"action":"resume","expected":expected,"target":canonical([target])[0]}
    assert classify(receipt,[target],now)==("pending",None)
    assert classify(receipt,[],now)==("matched","target")
    assert classify(receipt,[],now+timedelta(minutes=2))==("expired_unconfirmed",None)

def test_pause_hours_claims_share_row_lock(sandbox):
    scope,*_=sandbox
    cmd=pause_command("0"*64)
    barrier=Barrier(2)
    def pause():
        barrier.wait()
        try: PauseReceiptRepository(scope).claim("pause",[],proposal(cmd.pause),"pause");return "pause"
        except ValueError:return "blocked"
    def hours():
        barrier.wait()
        try: HoursReceiptRepository(scope).claim("hours",[],[]);return "hours"
        except ValueError:return "blocked"
    with ThreadPoolExecutor(max_workers=2) as pool:
        p=pool.submit(pause);h=pool.submit(hours)
        result=[p.result(timeout=15),h.result(timeout=15)]
    assert result.count("blocked")==1
    assert sum(x in ("pause","hours") for x in result)==1

@pytest.mark.parametrize("failure,status,receipt_status", [("timeout",504,"uncertain"),("429",429,"rejected")])
def test_definite_rejection_and_timeout_dont_replay(sandbox,failure,status,receipt_status):
    from fastapi import HTTPException
    scope,visible,writes,behaviour=sandbox
    behaviour["post_failure"]=failure
    cmd=pause_command(read()["revision"])
    if failure=="429":
        with pytest.raises(HTTPException) as ex:
            route._merchant_request(Response(),None,cmd)
        assert ex.value.status_code==status and ex.value.headers["Retry-After"]=="19"
    else:
        response=route._merchant_request(Response(),None,cmd)
        assert response.status_code==status and "private-response" not in str(response.body)
    assert PauseReceiptRepository(scope).read()["status"]==receipt_status
    with pytest.raises(HTTPException) as ex:
        route._merchant_request(Response(),None,cmd)
    assert ex.value.status_code==409 and writes==["POST"]

def test_returned_id_conflict_never_accepts_other_match(sandbox):
    _,visible,writes,behaviour=sandbox
    behaviour["post_body"]={"id":"other-id"}
    result=route._merchant_request(Response(),None,pause_command(read()["revision"]))
    assert result["pause_reconciliation"]["status"]=="pending"
    visible.append(behaviour["created"])
    assert read()["pause_reconciliation"]["status"]=="conflict" and writes==["POST"]

def test_cross_receipt_nonce_changed_after_other_claim_matched(sandbox):
    scope,*_=sandbox
    hours=HoursReceiptRepository(scope)
    h=hours.claim("hours",[],[]);hours.transition(h,"matched",from_status="sending")
    cmd=pause_command("0"*64)
    with pytest.raises(ValueError):
        PauseReceiptRepository(scope).claim("pause",[],proposal(cmd.pause),"pause",hours_previous_id=None)
    p=PauseReceiptRepository(scope).claim("pause",[],proposal(cmd.pause),"pause",hours_previous_id=h["id"])
    PauseReceiptRepository(scope).transition(p,"matched",from_status="sending",provider_id="fixture")
    with pytest.raises(ValueError):
        hours.claim("hours2",[],[],previous_id=h["id"],pause_previous_id=None)


def test_duplicate_provider_ids_never_count_as_exact_match(sandbox):
    scope, visible, writes, behaviour = sandbox
    cmd = pause_command(read()["revision"])
    result = route._merchant_request(Response(),None,cmd)
    assert result["pause_reconciliation"]["status"] == "pending"
    visible.extend([behaviour["created"], {**behaviour["created"], "description":"different"}])
    # One exact target plus an ambiguous duplicate ID is not proof of creation.
    receipt=PauseReceiptRepository(scope).read()
    from pydantic import TypeAdapter
    rows=TypeAdapter(list[ExistingPause]).validate_python(visible)
    assert classify(receipt,rows,datetime.now(timezone.utc)) == ("conflict",None)
    from fastapi import HTTPException
    with pytest.raises(HTTPException) as ex:
        read()
    assert ex.value.status_code == 502
    assert PauseReceiptRepository(scope).read()["status"] == "pending"
    assert writes == ["POST"]


@pytest.mark.parametrize("kind", ["pause", "hours"])
def test_repairing_same_merchant_cannot_erase_unconfirmed_receipt(sandbox,kind):
    from app.services.ifood_channel_settings import disconnect_ifood_channel, save_ifood_connection_request
    from app.services.ifood_pilot import IfoodPilotBlocked
    scope, _, writes, _ = sandbox
    rid=scope.config.restaurant_id
    mid=str(scope.config.merchant_id)
    if kind == "pause":
        cmd=pause_command("0"*64)
        claim=PauseReceiptRepository(scope).claim("pause",[],proposal(cmd.pause),"pause")
        PauseReceiptRepository(scope).transition(claim,"uncertain",from_status="sending")
    else:
        claim=HoursReceiptRepository(scope).claim("hours",[],[])
        HoursReceiptRepository(scope).transition(claim,"uncertain",from_status="sending")
    with SessionLocal(restaurante_id=rid) as db:
        assert disconnect_ifood_channel(db,restaurant_id=rid)
        db.commit()
        new=save_ifood_connection_request(db,restaurant_id=rid,merchant_id=mid,environment="test")
        assert new.id != scope.binding_id
        # Synthetic authorization only; no provider or upstream activation.
        new.active=True
        new.authorization_status="authorized"
        new.authorized_modules={"order":True,"events":True,"merchant":True}
        db.commit()
        new_scope=_current(db,rid,"merchant")
    for repo in (PauseReceiptRepository(new_scope),HoursReceiptRepository(new_scope)):
        with pytest.raises(IfoodPilotBlocked,match="merchant_historical_receipt_unresolved"):
            repo.read()
        if isinstance(repo,PauseReceiptRepository):
            args=("new",[],proposal(pause_command("1"*64).pause),"pause")
        else:
            args=("new",[],[])
        with pytest.raises(IfoodPilotBlocked,match="merchant_historical_receipt_unresolved"):
            repo.claim(*args)
    assert writes == []


def test_resolved_history_does_not_block_repairing(sandbox):
    from app.services.ifood_channel_settings import disconnect_ifood_channel, save_ifood_connection_request
    scope, _, writes, _ = sandbox
    rid=scope.config.restaurant_id
    repo=HoursReceiptRepository(scope)
    old=repo.claim("hours",[],[])
    repo.transition(old,"matched",from_status="sending")
    with SessionLocal(restaurante_id=rid) as db:
        assert disconnect_ifood_channel(db,restaurant_id=rid)
        new=save_ifood_connection_request(db,restaurant_id=rid,merchant_id=str(scope.config.merchant_id),environment="test")
        new.active=True
        new.authorization_status="authorized"
        new.authorized_modules={"order":True,"events":True,"merchant":True}
        db.commit()
        new_scope=_current(db,rid,"merchant")
    assert HoursReceiptRepository(new_scope).read() is None
    assert PauseReceiptRepository(new_scope).read() is None
    assert HoursReceiptRepository(new_scope).claim("new",[],[])["status"] == "sending"
    assert writes == []
