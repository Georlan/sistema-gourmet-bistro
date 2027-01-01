from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta
import json
from uuid import uuid4
import pytest
from app.services.ifood_catalog_receipt import ReceiptScope
from scripts import ifood_c1_consent as consent

def test_exact_external_single_attempt_and_crash_survival(monkeypatch,tmp_path):
    tmp_path.chmod(0o700)
    monkeypatch.setattr(consent,"CONSENT_DIR",tmp_path)
    scope=ReceiptScope(808002,str(uuid4()),str(uuid4()),"revision")
    run_id=str(uuid4())
    args={"revision":"a"*64,"operator_id":str(uuid4()),"scope":scope,"generation":0,"database":"koma_ifood_c1_official_test"}
    with pytest.raises(PermissionError):
        consent.consume_consent(run_id,**args)
    token=tmp_path/(run_id+".json")
    token.write_text(json.dumps({"run_id":run_id,"revision":args["revision"],"operator_id":args["operator_id"],
        "restaurant_id":scope.restaurant_id,"merchant_id":scope.merchant_id,"binding_id":scope.binding_id,
        "binding_revision":scope.binding_revision,"generation":0,"database":args["database"],
        "expires_at":(datetime.now(timezone.utc)+timedelta(minutes=5)).isoformat()}))
    token.chmod(0o600)
    with pytest.raises(PermissionError):
        consent.consume_consent(run_id,**(args|{"database":"another"}))
    def attempt(_):
        try:consent.consume_consent(run_id,**args)
        except PermissionError:return False
        return True
    with ThreadPoolExecutor(8) as pool:
        assert sum(pool.map(attempt,range(8)))==1
    # DB/runner crash does not delete the external receipt.
    with pytest.raises(PermissionError):
        consent.consume_consent(run_id,**args)
    assert (tmp_path/(run_id+".consumed")).is_file()


def test_cli_scope_guard_precedes_role_probe(monkeypatch,tmp_path,capsys):
    from scripts import ifood_catalog_c1_official_test as cli
    import sys
    token=tmp_path/"plan.json"
    token.write_text("{}")
    token.chmod(0o600)
    monkeypatch.setenv("KOMA_IFOOD_C1_OFFICIAL_TEST","1")
    monkeypatch.setattr(sys,"argv",["cli","--official-test","--restaurant-id","6",
        "--merchant-id",str(cli.MERCHANT),"--operator-id","fake","--plan",str(token)])
    monkeypatch.setattr(cli,"validate_json_cli_runtime_role",lambda:pytest.fail("DB connection before guards"))
    monkeypatch.setattr(cli,"pilot_credentials",lambda _:pytest.fail("Credentials before guards"))
    assert cli.main()==1
    assert json.loads(capsys.readouterr().out)["tipo"]=="PermissionError"


def test_expired_and_wrong_binding_dont_consume(monkeypatch,tmp_path):
    tmp_path.chmod(0o700)
    monkeypatch.setattr(consent,"CONSENT_DIR",tmp_path)
    scope=ReceiptScope(808002,str(uuid4()),str(uuid4()),"revision")
    run_id=str(uuid4())
    args={"revision":"a"*64,"operator_id":str(uuid4()),"scope":scope,"generation":0,"database":"koma_ifood_c1_official_test"}
    token=tmp_path/(run_id+".json")
    body={"run_id":run_id,"revision":args["revision"],"operator_id":args["operator_id"],
        "restaurant_id":scope.restaurant_id,"merchant_id":scope.merchant_id,"binding_id":scope.binding_id,
        "binding_revision":scope.binding_revision,"generation":0,"database":args["database"],
        "expires_at":(datetime.now(timezone.utc)-timedelta(seconds=1)).isoformat()}
    token.write_text(json.dumps(body));token.chmod(0o600)
    with pytest.raises(PermissionError):
        consent.consume_consent(run_id,**args)
    body["expires_at"]=(datetime.now(timezone.utc)+timedelta(minutes=5)).isoformat()
    body["binding_id"]=str(uuid4())
    token.write_text(json.dumps(body))
    with pytest.raises(PermissionError):
        consent.consume_consent(run_id,**args)
    assert not (tmp_path/(run_id+".consumed")).exists()
