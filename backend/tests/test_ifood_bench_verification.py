"""No live credentials or network; validate the success contract fails closed."""
import pytest

from app.services.ifood_pilot import IfoodPilotBlocked
from scripts.verify_ifood_test_bench import require_successful_poll


@pytest.mark.parametrize("result", [
    {}, {"poll":{"received":1}, "created":0, "queue":{}},
    {"poll":{"received":0}, "created":1, "queue":{}},
    {"poll":{"received":1}, "created":1, "queue":{"retry":1}},
    {"poll":{"received":True}, "created":1, "queue":{}},
    {"poll":{"received":1}, "created":True, "queue":{}},
])
def test_ambiguous_cycle_never_claims_kanban_proof(result):
    with pytest.raises(IfoodPilotBlocked, match="test_order_not_created_or_queue_unresolved"):
        require_successful_poll(result)


def test_positive_empty_queue_cycle_can_proceed_to_readback():
    require_successful_poll({"poll":{"received":1}, "created":1, "queue":{}})


def test_setup_pins_distinct_public_application_ids(monkeypatch, capsys):
    from app.services.ifood_readiness import _COMMERCIAL_APP, _TEST_APP
    from scripts.validate_ifood_test_bench_config import main

    monkeypatch.setenv("MERCHANT_ID", "27ce3e14-4ad9-410c-a258-23a939a17f37")
    monkeypatch.setenv("KOMA_IFOOD_PILOT_MERCHANT_ID", "27ce3e14-4ad9-410c-a258-23a939a17f37")
    monkeypatch.setenv("KOMA_IFOOD_CLIENT_ID", str(_TEST_APP))
    monkeypatch.setenv("KOMA_IFOOD_APPROVED_CLIENT_ID", str(_COMMERCIAL_APP))
    monkeypatch.setenv("KOMA_IFOOD_CLIENT_SECRET", "opaque-local-qa")
    assert main() == 0
    result = capsys.readouterr()
    assert "Identidades" in result.out
    assert str(_TEST_APP) not in result.out and str(_COMMERCIAL_APP) not in result.out
    assert "opaque-local-qa" not in result.out

    monkeypatch.setenv("KOMA_IFOOD_APPROVED_CLIENT_ID", str(_TEST_APP))
    assert main() == 1
    result = capsys.readouterr()
    assert "ID público do aplicativo comercial" in result.err
    assert str(_TEST_APP) not in result.err

    monkeypatch.setenv("KOMA_IFOOD_APPROVED_CLIENT_ID", str(_COMMERCIAL_APP))
    monkeypatch.setenv("KOMA_IFOOD_CLIENT_ID", str(_COMMERCIAL_APP))
    assert main() == 1
    result = capsys.readouterr()
    assert "Teste C" in result.err
    assert str(_COMMERCIAL_APP) not in result.err

    monkeypatch.setenv("KOMA_IFOOD_CLIENT_ID", str(_TEST_APP))
    monkeypatch.setenv("KOMA_IFOOD_CLIENT_SECRET", " ")
    assert main() == 1
    assert "KOMA_IFOOD_CLIENT_SECRET" in capsys.readouterr().err
