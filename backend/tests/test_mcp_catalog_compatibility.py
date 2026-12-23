"""Automated compatibility, discovery parity, and least-privilege profile tests for KÔMA MCP."""

from __future__ import annotations

import json
import time

import httpx
import pytest
from app.mcp_auth import READ_SCOPE
from app.mcp_catalog import (
    CORE_TOOL_SPECS,
    MCP_CATALOG_VERSION,
    has_incompatible_schema_defs,
)
from app.mcp_db_guard import (
    build_scoped_cache_key,
    clear_mcp_cache,
    run_protected_db_read,
)
from app.mcp_edge import METADATA_PATH, _product_server, install_engineering_mcp
from app.mcp_profiles import ROLE_TOOL_PERMISSIONS, VALID_MCP_ROLES, MCPPrincipal
from fastapi import FastAPI
from fastapi.testclient import TestClient
from mcp.shared.inbound import CLIENT_CAPABILITIES_META_KEY, PROTOCOL_VERSION_META_KEY

ORIGIN = "https://contract.invalid"
ISSUER = "https://issuer.invalid"
RESOURCE = ORIGIN + "/mcp"
VERSION = "2026-07-28"


def _rpc(client: TestClient, method: str, token: str = "tok-founder", **params):
    headers = {
        "Authorization": f"Bearer {token}",
        "Mcp-Protocol-Version": VERSION,
        "Mcp-Method": method,
        "Accept": "application/json, text/event-stream",
    }
    if "name" in params:
        headers["Mcp-Name"] = params["name"]
    params["_meta"] = {
        PROTOCOL_VERSION_META_KEY: VERSION,
        CLIENT_CAPABILITIES_META_KEY: {},
    }
    return client.post(
        "/mcp",
        headers=headers,
        json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params},
    )


def test_registered_tools_match_streamable_discovery_and_have_flat_schemas(monkeypatch):
    for name, value in {
        "ENABLED": "true",
        "RESOURCE": RESOURCE,
        "ISSUER": ISSUER,
        "CLIENT_ID": "chatgpt",
        "OPERATOR_SUB": "129700145",
        "INTROSPECTION_SECRET": "test-only",
    }.items():
        monkeypatch.setenv("KOMA_MCP_" + name, value)

    async def post(self, url, *, headers, data):
        return httpx.Response(
            200,
            json={
                "active": True,
                "iss": ISSUER,
                "aud": RESOURCE,
                "scope": READ_SCOPE,
                "sub": "129700145",
                "client_id": "chatgpt",
                "exp": int(time.time()) + 120,
            },
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", post)
    app = FastAPI()
    install_engineering_mcp(app)

    expected_names = [spec.name for spec in CORE_TOOL_SPECS]
    with TestClient(app, base_url=ORIGIN) as client:
        meta = client.get(METADATA_PATH)
        assert meta.status_code == 200
        assert meta.headers["X-Koma-MCP-Catalog-Version"] == MCP_CATALOG_VERSION

        discovered = _rpc(client, "tools/list").json()["result"]["tools"]
        discovered_names = [tool["name"] for tool in discovered]
        assert discovered_names == expected_names
        for tool in discovered:
            assert tool["annotations"]["readOnlyHint"] is True
            assert tool["annotations"]["openWorldHint"] is False
            assert not has_incompatible_schema_defs(tool.get("inputSchema")), (
                f"Incompatible nested $defs in {tool['name']}"
            )

        # Verify blueprint dict over JSON-RPC validates cleanly without $defs schema
        bad_bp = _rpc(
            client,
            "tools/call",
            name="ops_preview_restaurant_provisioning",
            arguments={"name": "Loja", "blueprint": {"categories": []}},
        ).json()["result"]["structuredContent"]
        assert bad_bp["error"]["code"] == "VALIDATION_ERROR"


def test_multi_operator_profiles_enforce_least_privilege_and_tenant_bounds(monkeypatch):
    operators = {
        "1001": {"role": "founder", "allowed_tenants": "*", "scopes": [READ_SCOPE]},
        "1002": {"role": "marketing", "allowed_tenants": "*", "scopes": [READ_SCOPE]},
        "1003": {"role": "support", "allowed_tenants": [3], "scopes": [READ_SCOPE]},
    }
    for name, value in {
        "ENABLED": "true",
        "RESOURCE": RESOURCE,
        "ISSUER": ISSUER,
        "CLIENT_ID": "chatgpt",
        "OPERATOR_SUB": "1001",
        "INTROSPECTION_SECRET": "test-only",
        "OPERATORS_JSON": json.dumps(operators),
        "CLIENT_IDS": json.dumps(["chatgpt", "dot", "antigravity"]),
    }.items():
        monkeypatch.setenv("KOMA_MCP_" + name, value)

    token_map = {
        "tok-founder": {"sub": "1001", "client_id": "chatgpt", "role": "founder", "allowed_tenants": "*"},
        "tok-marketing": {"sub": "1002", "client_id": "dot", "role": "marketing", "allowed_tenants": "*"},
        "tok-support": {"sub": "1003", "client_id": "antigravity", "role": "support", "allowed_tenants": [3]},
    }

    async def post(self, url, *, headers, data):
        identity = token_map.get(data["token"])
        if not identity:
            return httpx.Response(200, json={"active": False})
        return httpx.Response(
            200,
            json={
                "active": True,
                "iss": ISSUER,
                "aud": RESOURCE,
                "scope": READ_SCOPE,
                "exp": int(time.time()) + 120,
                **identity,
            },
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", post)
    app = FastAPI()
    install_engineering_mcp(app)

    with TestClient(app, base_url=ORIGIN) as client:
        # Marketing can read product contract, but cannot inspect operational health or tenants
        contract = _rpc(client, "tools/call", token="tok-marketing", name="ops_get_product_contract", arguments={})
        assert contract.status_code == 200
        assert "plans" in contract.json()["result"]["structuredContent"]

        denied_health = _rpc(client, "tools/call", token="tok-marketing", name="ops_get_system_health", arguments={})
        assert denied_health.status_code == 200
        assert denied_health.json()["result"]["structuredContent"]["status"] == "permission_denied"
        assert denied_health.json()["result"]["structuredContent"]["error"]["code"] == "FORBIDDEN"

        # Support scoped to tenant 3 cannot query tenant 6 (protected) or tenant 99
        denied_t6 = _rpc(client, "tools/call", token="tok-support", name="ops_get_restaurant_readiness", arguments={"tenant_id": 6})
        assert denied_t6.json()["result"]["structuredContent"]["error"]["code"] == "FORBIDDEN"

        denied_t99 = _rpc(client, "tools/call", token="tok-support", name="ops_get_restaurant_readiness", arguments={"tenant_id": 99})
        assert denied_t99.json()["result"]["structuredContent"]["error"]["code"] == "FORBIDDEN"


def test_rate_limit_returns_429_without_login_challenge(monkeypatch):
    for name, value in {
        "ENABLED": "true",
        "RESOURCE": RESOURCE,
        "ISSUER": ISSUER,
        "CLIENT_ID": "chatgpt",
        "OPERATOR_SUB": "1001",
        "INTROSPECTION_SECRET": "test-only",
        "RATE_LIMIT_PER_MINUTE": "2",
    }.items():
        monkeypatch.setenv("KOMA_MCP_" + name, value)

    async def post(self, url, *, headers, data):
        return httpx.Response(
            200,
            json={
                "active": True,
                "iss": ISSUER,
                "aud": RESOURCE,
                "scope": READ_SCOPE,
                "sub": "1001",
                "client_id": "chatgpt",
                "exp": int(time.time()) + 120,
            },
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", post)
    app = FastAPI()
    install_engineering_mcp(app)

    with TestClient(app, base_url=ORIGIN) as client:
        assert _rpc(client, "tools/call", name="ops_get_system_health", arguments={}).status_code == 200
        assert _rpc(client, "tools/call", name="ops_get_system_health", arguments={}).status_code == 200
        limited = _rpc(client, "tools/call", name="ops_get_system_health", arguments={})
        assert limited.status_code == 429
        assert limited.headers["Retry-After"]
        assert "WWW-Authenticate" not in limited.headers


@pytest.mark.anyio
async def test_cache_keys_are_segregated_by_operator_and_scope():
    from app.mcp_profiles import current_mcp_principal

    clear_mcp_cache()

    class _Session:
        def get_bind(self):
            return None

        def in_transaction(self):
            return False

        def close(self):
            pass

    p1 = MCPPrincipal(sub="op-a", client_id="chatgpt", role="support", allowed_tenants=frozenset({3}))
    p2 = MCPPrincipal(sub="op-b", client_id="dot", role="founder", allowed_tenants=None)
    assert build_scoped_cache_key("restaurants_list:50:True", p1) != build_scoped_cache_key("restaurants_list:50:True", p2)

    calls = []
    t1 = current_mcp_principal.set(p1)
    try:
        r1 = await run_protected_db_read("shared-key", lambda db: (calls.append("a"), {"owner": "a"})[1], session_factory=_Session)
    finally:
        current_mcp_principal.reset(t1)

    t2 = current_mcp_principal.set(p2)
    try:
        r2 = await run_protected_db_read("shared-key", lambda db: (calls.append("b"), {"owner": "b"})[1], session_factory=_Session)
    finally:
        current_mcp_principal.reset(t2)

    assert r1 == {"owner": "a"}
    assert r2 == {"owner": "b"}
    assert calls == ["a", "b"]
    assert set(ROLE_TOOL_PERMISSIONS) == VALID_MCP_ROLES
    assert _product_server(RESOURCE) is not None
