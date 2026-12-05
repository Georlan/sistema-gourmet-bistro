"""Real MCP ASGI + issuer HTTP boundary, exclusively with synthetic local state."""
import base64
import hashlib
import os
import re
import secrets
import select
import subprocess
import time
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit

import httpx
from app.mcp_edge import install_engineering_mcp
from fastapi import FastAPI
from fastapi.testclient import TestClient
from mcp.shared.inbound import CLIENT_CAPABILITIES_META_KEY, PROTOCOL_VERSION_META_KEY


def test_single_consent_survives_two_access_expirations(monkeypatch, tmp_path):
    root = Path(__file__).resolve().parents[2]
    staging = root / "integrations/mcp-oauth/staging"
    log = (tmp_path / "issuer.log").open("w+")
    proc = subprocess.Popen(["node", "fixtures/issuer-server.mjs"], cwd=staging, stdout=subprocess.PIPE, stderr=log, text=True)
    try:
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            if not select.select([proc.stdout], [], [], 1)[0]:
                continue
            line = proc.stdout.readline()
            if line.startswith("FIXTURE_READY "):
                local = "http://127.0.0.1:" + line.split()[1]
                break
            if proc.poll() is not None:
                raise AssertionError("Synthetic issuer exited before readiness")
        else:
            raise AssertionError("Synthetic issuer startup timed out")
        clock = int(time.time() * 1000)
        realtime = os.getenv("KOMA_MCP_REALTIME_QA") == "1"
        force_clock = False
        def headers():
            return {} if realtime and not force_clock else {"x-fixture-time": str(clock)}
        issuer = "https://issuer.example.com"
        resource = "https://resource.example.com/mcp"
        client_id = "https://client.example.com/oauth/metadata"
        redirect = "https://client.example.com/oauth/callback"
        verifier = secrets.token_urlsafe(40)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
        consent_count = 0
        with httpx.Client(base_url=local, timeout=10, trust_env=False) as wire:
            discovery = wire.get("/.well-known/oauth-authorization-server", headers=headers()).json()
            assert "refresh_token" in discovery["grant_types_supported"]

            def consent():
                nonlocal consent_count
                params = {"response_type": "code", "client_id": client_id, "redirect_uri": redirect,
                          "resource": resource, "scope": "mcp:ops:read", "state": "synthetic-state",
                          "code_challenge_method": "S256", "code_challenge": challenge}
                page = wire.get("/authorize", params=params, headers=headers())
                assert page.status_code == 200
                handle = re.search('name="handle" value="([^"]+)"', page.text)[1]
                cookie = page.headers["set-cookie"].split(";")[0]
                step = wire.post("/authorize", headers={**headers(), "Cookie": cookie}, data={"handle": handle, "decision": "approve"})
                state = parse_qs(urlsplit(step.headers["location"]).query)["state"][0]
                cookie = step.headers["set-cookie"].split(";")[0]
                admitted = wire.get("/github/callback?" + urlencode({"code": "synthetic", "state": state}), headers={**headers(), "Cookie": cookie})
                assert admitted.status_code == 303
                code = parse_qs(urlsplit(admitted.headers["location"]).query)["code"][0]
                pair = wire.post("/token", headers=headers(), data={"client_id": client_id, "grant_type": "authorization_code",
                    "redirect_uri": redirect, "resource": resource, "code": code, "code_verifier": verifier}).json()
                consent_count += 1
                assert pair["expires_in"] == 60
                return pair

            pair = consent()
            for key, value in {"ENABLED": "true", "ISSUER": issuer, "RESOURCE": resource, "CLIENT_ID": client_id,
                               "OPERATOR_SUB": "73123", "INTROSPECTION_SECRET": "fixture-service-secret"}.items():
                monkeypatch.setenv("KOMA_MCP_" + key, value)
            original_post = httpx.AsyncClient.post
            unavailable = False

            async def introspect(client, url, **kwargs):
                assert url == issuer + "/introspect"
                if unavailable:
                    raise httpx.ConnectError("synthetic issuer outage")
                kwargs["headers"] = {**kwargs["headers"], **headers()}
                return await original_post(client, local + "/introspect", **kwargs)

            monkeypatch.setattr(httpx.AsyncClient, "post", introspect)
            application = FastAPI()
            install_engineering_mcp(application)
            with TestClient(application, base_url="https://resource.example.com") as mcp:
                def call():
                    return mcp.post("/mcp", headers={"Authorization": "Bearer " + pair["access_token"],
                        "Accept": "application/json, text/event-stream", "Mcp-Protocol-Version": "2026-07-28",
                        "Mcp-Method": "tools/call", "Mcp-Name": "ops_get_system_health"},
                        json={"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "ops_get_system_health",
                        "arguments": {}, "_meta": {PROTOCOL_VERSION_META_KEY: "2026-07-28", CLIENT_CAPABILITIES_META_KEY: {}}}})
                assert call().status_code == 200
                durations = []
                for _ in range(2):
                    if realtime:
                        time.sleep(61)
                    clock += 61_000
                    assert call().status_code == 401  # prove actual expiration at the resource
                    started = time.perf_counter()
                    refresh = wire.post("/token", headers=headers(), data={"client_id": client_id, "grant_type": "refresh_token",
                        "refresh_token": pair["refresh_token"], "resource": resource})
                    assert refresh.status_code == 200
                    pair = refresh.json()
                    durations.append(round((time.perf_counter() - started) * 1000, 2))
                    reply = call()
                    assert reply.status_code == 200
                    assert reply.json()["result"]["structuredContent"]["coverage"]["db_queries_executed"] == 0
                assert consent_count == 1
                unavailable = True
                outage = call()
                assert outage.status_code == 503 and "www-authenticate" not in outage.headers
                unavailable = False
                assert call().status_code == 200
                wire.post("/token", headers=headers(), data={"client_id": client_id, "token": pair["refresh_token"], "token_type_hint": "refresh_token"}).raise_for_status()
                assert call().status_code == 401
                pair = consent()  # independent expiration case, after revoking the first grant
                force_clock = True
                clock = (int(time.time() * 1000) if realtime else clock) + 3_601_000
                assert call().status_code == 401
                refused = wire.post("/token", headers=headers(), data={"client_id": client_id, "grant_type": "refresh_token",
                    "refresh_token": pair["refresh_token"], "resource": resource})
                assert refused.json()["error"] == "invalid_grant"
                print({"mode": "wall_clock_2x61s" if realtime else "virtual_clock_2x61s", "access_ttl": 60,
                       "expiry_refresh_success": "2/2", "repeat_consent": 0, "refresh_ms": durations,
                       "revocation": "401", "binding_expiry": "invalid_grant", "issuer_outage": "503_without_auth_challenge"})
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        log.close()
