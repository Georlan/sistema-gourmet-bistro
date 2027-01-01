"""Simulated clocks and transport outcome contract; no external calls."""
import pytest

from app.services.ifood_pilot import IfoodPilotBlocked
from scripts.ifood_test_order_window import await_test_order


def event(*, received=0, inserted=0, rejected=0, created=0, queue=None):
    return {"poll":dict(received=received, inserted=inserted, rejected=rejected, duplicates=0),
            "outcomes":{}, "created":created, "deduplicated_orders":0, "queue":queue or {}}


def proof(total):
    assert total["created"]>0 and not total["queue"]
    return {"estado":"kanban_pendente_confirmado", "kanban_http":200, "pedidos":total["created"],
            "pedidos_novos":total["created"],"pedidos_retidos":0,"pedidos_sem_data":0}


def harness(results, *, cycles=10, verify=proof):
    now=0
    history=[]
    it=iter(results)
    def tick(delay):
        nonlocal now
        history.append(("sleep",delay))
        now+=delay
    def poll():
        history.append(("poll",now))
        next_result=next(it)
        if isinstance(next_result, Exception):
            raise next_result
        return next_result
    def notify(message):
        history.append(("ready",message))
    return lambda: await_test_order(poll,verify,notify,cycles=cycles,clock=lambda:now,pause=tick), history


def test_ready_then_delayed_order_stops_immediately():
    run, history=harness([event(),event(received=1,inserted=1,created=1)])
    result=run()
    assert history[0][0]=="ready" and history[1:]==[("poll",0),("sleep",30),("poll",30)]
    assert result["estado"]=="pedido_test_comprovado" and result["cycles"]==2


def test_foreign_event_and_poll_received_without_order_never_success():
    run,history=harness([event(received=1,rejected=1)]*3,cycles=3,
        verify=lambda _:pytest.fail("Não há pedido para comprovar"))
    result=run()
    assert result["estado"]=="janela_encerrada_sem_prova"
    assert result["poll"]["rejected"]==3 and result["created"]==0
    assert len([step for step in history if step[0]=="poll"])==3


def test_created_then_queue_clears_preserves_count():
    run,history=harness([event(received=1,inserted=1,created=1,queue={"retry":1}),event()])
    result=run()
    assert result["estado"]=="pedido_test_comprovado"
    assert result["created"]==1 and result["cycles"]==2 and result["queue"]=={}


def test_persistently_unresolved_queue_stops_without_proof():
    run,_=harness([event(received=1,inserted=1,created=1,queue={"review":1}),
                   event(queue={"review":1})],cycles=2)
    assert run()["estado"]=="janela_encerrada_sem_prova"


def test_ambiguous_result_stops_no_blind_retry():
    def fail(_):
        raise IfoodPilotBlocked("pending_kanban_readback_missing")
    run,history=harness([event(received=1,created=1),event()],verify=fail)
    with pytest.raises(IfoodPilotBlocked):
        run()
    assert len([step for step in history if step[0]=="poll"])==1


def test_provider_denial_stops_immediately():
    run,history=harness([IfoodPilotBlocked("provider_denied"),event()])
    with pytest.raises(IfoodPilotBlocked,match="provider_denied"):
        run()
    assert len([step for step in history if step[0]=="poll"])==1


def test_wrong_proof_cannot_claim_success():
    run,_=harness([event(received=1,created=1)],verify=lambda _:{"estado":"kanban_pendente_confirmado", "kanban_http":200, "pedidos":0})
    with pytest.raises(ValueError,match="Releitura"):
        run()


def test_invalid_window_is_rejected():
    run,history=harness([],cycles=11)
    with pytest.raises(ValueError):
        run()
    assert history==[]


def test_retained_order_timestamp_not_new_and_keeps_window_open():
    def classified(total):
        result=proof(total)
        result.update(pedidos_novos=0 if total["created"]==1 else 1,
                      pedidos_retidos=1, pedidos_sem_data=0)
        return result
    run,history=harness([event(received=1,created=1),event(received=1,created=1)],verify=classified)
    result=run()
    assert result["estado"]=="pedido_test_comprovado" and result["cycles"]==2
    assert result["kanban_proof"]["pedidos_novos"]==1


def test_unknown_timestamp_cannot_complete_new_order_proof():
    def classified(total):
        result=proof(total)
        result.update(pedidos_novos=0,pedidos_retidos=0,pedidos_sem_data=1)
        return result
    run,_=harness([event(received=1,created=1),event()],cycles=2,verify=classified)
    result=run()
    assert result["estado"]=="janela_encerrada_sem_prova"


def test_authorized_test_merchant_pin():
    from scripts.validate_ifood_test_bench_config import require_authorized_merchant
    require_authorized_merchant("27ce3e14-4ad9-410c-a258-23a939a17f37")
    with pytest.raises(ValueError,match="fora do escopo"):
        require_authorized_merchant("11111111-1111-4111-8111-111111111111")


def test_provider_creation_time_is_exactly_scoped_and_conservative():
    from datetime import datetime, timezone, timedelta
    from scripts.ifood_test_order_window import ProviderOrderAgeRecorder
    ready=datetime.now(timezone.utc)-timedelta(seconds=10)
    mid="27ce3e14-4ad9-410c-a258-23a939a17f37"
    class API:
        def get_order(self, order_id, *, merchant_id):
            stamps={"retained":ready-timedelta(seconds=1), "fresh":ready+timedelta(seconds=1),
                    "future":datetime.now(timezone.utc)+timedelta(days=1)}
            raw={"id":order_id, "merchant":{"id":mid}, "isTest":True,
                 "createdAt":stamps[order_id].isoformat() if order_id in stamps else (ready+timedelta(seconds=1)).isoformat()}
            if order_id=="unknown":
                raw["createdAt"]="unknown"
            if order_id=="missing_test":
                raw.pop("isTest")
            if order_id=="wrong_merchant":
                raw["merchant"]["id"]="wrong"
            if order_id=="naive":
                raw["createdAt"]=ready.replace(tzinfo=None).isoformat()
            return raw
    api=ProviderOrderAgeRecorder(API(),mid,ready)
    for oid in ["retained","fresh","future","unknown","missing_test","wrong_merchant","naive"]:
        api.get_order(oid,merchant_id=mid)
    assert api.classify(["retained","fresh","future","unknown","absent","missing_test","wrong_merchant","naive"])=={
        "pedidos_novos":1,"pedidos_retidos":1,"pedidos_sem_data":6}
    api.get_order("fresh",merchant_id="wrong")
    assert api.classify(["fresh"])["pedidos_novos"]==1  # valid observation retained, wrong call ignored
