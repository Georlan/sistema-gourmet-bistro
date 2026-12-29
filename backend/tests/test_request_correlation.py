import json
import logging
import time

from fastapi.testclient import TestClient

from app.main import app, request_logger
from app.security import create_access_token


def test_unexpected_error_correlates_response_exception_and_tenant_without_leak(caplog, monkeypatch):
    monkeypatch.setenv("RAILWAY_GIT_COMMIT_SHA", "abcdef0123456789abcdef0123456789abcdef01")
    def controlled_failure():
        raise RuntimeError("private-token-must-not-appear")

    app.add_api_route("/_fixture/correlation", controlled_failure, methods=["GET"])
    request_logger.addHandler(caplog.handler)
    client = TestClient(app, raise_server_exceptions=False)
    started = time.perf_counter()
    try:
        for tenant in (5, 9):
            token = create_access_token(subject="fixture", restaurante_id=tenant, role="admin")
            response = client.get("/_fixture/correlation", headers={"Authorization": f"Bearer {token}"})
            assert response.status_code == 500
            request_id = response.headers["X-Request-ID"]
            events = [json.loads(record.getMessage()) for record in caplog.records if record.name == "koma.http"]
            correlated = [event for event in events if event.get("request_id") == request_id]
            assert {event["event"] for event in correlated} == {"http_exception", "http_request"}
            assert all(event["support_code"] == request_id[:12] for event in correlated)
            assert all(event["deployment_sha"] == "abcdef012345" for event in correlated)
            assert all(event["restaurante_id"] == tenant for event in correlated)
            assert all(event["instance"] and event["timestamp"] and event["path"] == "/_fixture/correlation" for event in correlated)
            assert next(event for event in correlated if event["event"] == "http_exception")["exception_type"] == "RuntimeError"
            serialized = "\n".join(record.getMessage() for record in caplog.records)
            assert token not in serialized
            assert "private-token-must-not-appear" not in serialized
            caplog.clear()
        anonymous = client.get("/health/live")
        events = [json.loads(record.getMessage()) for record in caplog.records if record.name == "koma.http"]
        assert next(event for event in events if event["request_id"] == anonymous.headers["X-Request-ID"])["restaurante_id"] is None
    finally:
        request_logger.removeHandler(caplog.handler)
        app.router.routes[:] = [item for item in app.router.routes if getattr(item, "path", None) != "/_fixture/correlation"]
    assert time.perf_counter() - started < 10


def test_dbapi_error_diagnostics_capture_safe_sqlstate_and_connection_flag(caplog):
    from sqlalchemy.exc import OperationalError

    class DriverFailure(Exception):
        pgcode = "08006"

    def controlled_failure():
        raise OperationalError(
            "SELECT private_sql_must_not_appear",
            {"password": "private_param_must_not_appear"},
            DriverFailure("private_dsn_must_not_appear"),
            connection_invalidated=True,
        )

    path = "/_fixture/dbapi-correlation"
    app.add_api_route(path, controlled_failure, methods=["GET"])
    request_logger.addHandler(caplog.handler)
    try:
        response = TestClient(app, raise_server_exceptions=False).get(path)
        assert response.status_code == 500
        assert response.json() == {"detail": "Erro interno do servidor."}
        events = [json.loads(r.getMessage()) for r in caplog.records if r.name == "koma.http"]
        error = next(e for e in events if e["event"] == "http_exception"
                     and e["request_id"] == response.headers["X-Request-ID"])
        assert error["exception_type"] == "OperationalError"
        assert error["db_sqlstate"] == "08006"
        assert error["db_connection_invalidated"] is True
        payload = json.dumps(error)
        assert not any(secret in payload for secret in (
            "private_sql_must_not_appear", "private_param_must_not_appear",
            "private_dsn_must_not_appear",
        ))
    finally:
        request_logger.removeHandler(caplog.handler)
        app.router.routes[:] = [r for r in app.router.routes if getattr(r, "path", None) != path]


def test_dbapi_error_diagnostics_accept_only_standard_sqlstate():
    from app.main import _dbapi_diagnostic
    from sqlalchemy.exc import OperationalError

    class DriverFailure(Exception):
        pass

    for field, code in (("pgcode", "secret-token-invalid"), ("sqlstate", "40P01"),
                        ("pgcode", None)):
        orig = DriverFailure("private message")
        setattr(orig, field, code)
        exc = OperationalError("secret query", {}, orig, connection_invalidated=False)
        expected = {"db_connection_invalidated": False}
        if code == "40P01":
            expected["db_sqlstate"] = code
        assert _dbapi_diagnostic(exc) == expected
    assert _dbapi_diagnostic(RuntimeError("private")) == {}
