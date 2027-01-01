"""Guards for the TEST bench only; no production behavior or provider writes."""
from contextlib import redirect_stdout
import sys
from app.database import validate_postgres_runtime_role
from app.services.ifood_pilot import IfoodPilotBlocked


def validate_json_cli_runtime_role():
    # validate_postgres_runtime_role prints diagnostics. stdout is a machine JSON contract.
    with redirect_stdout(sys.stderr):
        validate_postgres_runtime_role()


def require_verified_test_merchant(api, cfg):
    """Verify the actual provider merchant marker before enabling TEST or polling."""
    raw=api.get_merchant_details(cfg.merchant_id)
    if (not isinstance(raw,dict) or raw.get("id")!=str(cfg.merchant_id)
            or not (raw.get("test") is True or raw.get("test")=="TEST")):
        raise IfoodPilotBlocked("ifood_remote_test_merchant_required")
