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
