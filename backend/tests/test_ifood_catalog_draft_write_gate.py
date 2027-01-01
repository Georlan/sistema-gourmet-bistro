"""C1/C2/C3 are draft-only until durable receipt and official contract are proved."""
import pytest
from fastapi.testclient import TestClient

from app.adapters.orders.ifood_api import IfoodAPIError
from app.main import app
from app.services import ifood_catalog_publish as service
from test_ifood_catalog_bidirectional import bidir_env


@pytest.mark.parametrize("action", ["create_simple_item", "create_grouped_item", "update_option_price", "update_option_status"])
def test_draft_confirmation_never_enters_remote_write_scope(bidir_env, monkeypatch, action):
    reached = []

    def forbidden(*args, **kwargs):
        reached.append(True)
        raise IfoodAPIError("catalog", "fixture")

    monkeypatch.setattr(service, "write_scoped", forbidden)
    request = {"merchant_id": bidir_env["merchant_a"], "action": action, "payload": {},
               "preview_id": "a" * 64, "confirm_explicit": True}
    client = TestClient(app)
    path = "/api/integracoes/canais/ifood/catalogo/publicacao/aplicar"
    for _ in range(2):
        out = client.post(path, headers=bidir_env["headers_a"], json=request)
        assert out.status_code == 403
        assert "homolog" in out.json()["detail"].lower()
    assert not reached
