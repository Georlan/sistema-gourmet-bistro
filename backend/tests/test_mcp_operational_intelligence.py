"""Tests for KÔMA MCP V2 consolidated operational intelligence journeys."""

from __future__ import annotations

import json
import time
from datetime import UTC, datetime, timedelta

import httpx
from app import database, mcp_db_guard
from app.central_control_models import ManagedDevice, SuperAdminIncidentState
from app.contract_models import (
    ContractAcceptance,
    ContractEvidenceBase,
    RestaurantContractAcceptance,
)
from app.crypt import encrypt_field
from app.database import Base
from app.mcp_auth import READ_SCOPE
from app.mcp_db_guard import clear_mcp_cache
from app.mcp_edge import install_engineering_mcp
from app.mcp_operational_intelligence import (
    _RELEASE_CACHE_LOCK,
    _RELEASE_PROBE_CACHE,
    build_guided_support_diagnosis,
    get_operations_floor_diagnostics,
    get_payment_diagnostics,
    get_platform_overview,
    get_release_status,
    get_restaurant_360,
    trace_order_journey,
)
from app.mcp_ops_queries import get_restaurant_billing_and_contract_summary
from app.mcp_veracity import (
    CATALOG_CONTRACT_NOT_TECHNICAL_AVAILABILITY,
    CLAIMED_PIX_NOT_SETTLED,
    DEPLOY_NOT_RESTAURANT_HOMOLOGATION,
    LOCAL_INSTANCE_NOT_GLOBAL_HEALTH,
    MERGED_PR_NOT_DEPLOYED,
    PRINT_JOB_NOT_PHYSICAL_PAPER,
    SAAS_BILLING_NOT_CONSUMER_PAYMENT,
    SILENT_HEARTBEAT_NOT_BROKEN_HARDWARE,
    ZERO_ORDERS_NOT_HEALTHY_CHECKOUT,
)
from app.models import (
    CaixaTurno,
    Categoria,
    Comanda,
    ConfiguracaoRestaurante,
    DirectPixFeeInvoice,
    Insumo,
    IntegrationOutbox,
    Item,
    Lancamento,
    OnlinePaymentIntent,
    OnlinePaymentWebhookEvent,
    PrintAgentToken,
    PrintJob,
    Produto,
    RestaurantDirectPixConfig,
    Restaurante,
    RestaurantPaymentAccount,
    Usuario,
)
from app.saas_billing_models import SaaSCommercialGrant, SaaSSubscription
from fastapi import FastAPI
from fastapi.testclient import TestClient
from mcp.shared.inbound import CLIENT_CAPABILITIES_META_KEY, PROTOCOL_VERSION_META_KEY
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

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


def _setup_rich_db(tmp_path, *, now: datetime | None = None):
    db_file = tmp_path / "mcp_v2_ops.db"
    local_engine = create_engine(f"sqlite:///{db_file}", connect_args={"check_same_thread": False})
    Base.metadata.create_all(bind=local_engine)
    ContractEvidenceBase.metadata.create_all(bind=local_engine)
    LocalSession = sessionmaker(bind=local_engine, autocommit=False, autoflush=False)
    ref_now = (now.astimezone(UTC) if now is not None else datetime.now(UTC)).replace(microsecond=0)

    db = LocalSession()
    try:
        # Protected tenant 6 + normal operational tenant 301
        db.add(
            Restaurante(
                id=6,
                nome="Loja Protegida Real",
                slug="loja-real-id6",
                plano="pro",
                saas_status="active",
            )
        )
        db.add(
            Restaurante(
                id=301,
                nome="Bistrô KÔMA 360",
                slug="bistro-koma-360",
                plano="pro",
                saas_status="active",
                horarios_funcionamento=[{"days": "Todos os dias", "hours": "00:00 - 23:59"}],
            )
        )
        db.add(
            ConfiguracaoRestaurante(
                restaurante_id=301,
            )
        )
        db.add(
            Usuario(
                id="u-301",
                restaurante_id=301,
                nome="Operador Privado",
                email="privado@bistro301.test",
                telefone="85988887777",
                senha_hash="hash-secreto",
                role="admin",
                cargo="admin",
                status="ativo",
            )
        )
        # Asaas contract + founder grant + subscription + invoice
        db.add(
            ContractAcceptance(
                id="ca-301",
                protocol="PROTO-301",
                request_id="req-ca-301",
                contracting_party_name="Bistrô KÔMA 360 LTDA",
                contracting_party_tax_id_encrypted="enc-cnpj",
                contracting_party_tax_id_last4="0001",
                restaurant_name="Bistrô KÔMA 360",
                representative_name="Operador Privado",
                representative_tax_id_encrypted="enc-cpf",
                representative_tax_id_last4="9999",
                representative_role="admin",
                email="privado@bistro301.test",
                phone="85988887777",
                plan="pro",
                billing_cycle="monthly",
                fixed_monthly_price=149.90,
                billing_amount=149.90,
                marketplace_rate=0.0,
                legal_version="2026-11",
                terms_hash="a" * 64,
                commercial_hash="b" * 64,
                dpa_hash="c" * 64,
                privacy_hash="d" * 64,
                terms_snapshot="terms",
                commercial_snapshot="commercial",
                dpa_snapshot="dpa",
                privacy_snapshot="privacy",
                legal_source_commit="deadbeef" * 5,
                legal_source_blob_sha="cafebabe" * 5,
                powers_declared=True,
                source_ip_encrypted="enc-ip",
                source_ip_hash="e" * 64,
                user_agent="pytest",
                user_agent_hash="f" * 64,
                receipt_snapshot_encrypted=encrypt_field(
                    json.dumps(
                        {
                            "commercial": {
                                "fixedMonthlyPrice": "149.90",
                                "billingAmount": "149.90",
                                "marketplaceRate": "0.00",
                                "plan": "pro",
                                "billingCycle": "monthly",
                            },
                            "documents": {"version": "2026-11"},
                        }
                    )
                ),
            )
        )
        db.add(
            RestaurantContractAcceptance(
                id="rca-301",
                restaurante_id=301,
                acceptance_id="ca-301",
            )
        )
        db.add(
            SaaSCommercialGrant(
                id="fg-301",
                restaurante_id=301,
                cohort_code="founders_5",
                fixed_monthly_price=99.90,
                free_addon_licenses=True,
                granted_at=ref_now - timedelta(days=30),
                granted_by="founder@koma.invalid",
                reason="Lote inaugural Founders",
                active=True,
            )
        )
        db.add(
            SaaSSubscription(
                id="sub-301",
                restaurante_id=301,
                provider="asaas",
                status="active",
                billing_cycle="monthly",
                billing_due_day=10,
                payment_method_type="pix",
                provider_customer_id="cus_asaas_301",
                provider_subscription_id="sub_asaas_301",
                current_period_end=ref_now + timedelta(days=20),
            )
        )
        db.add(
            DirectPixFeeInvoice(
                id="inv-301",
                restaurante_id=301,
                period="2026-12",
                fees=0.0,
                subscription_amount=99.90,
                gross_amount=99.90,
                provider_fee_amount=1.99,
                net_amount=97.91,
                status="paid",
                provider="asaas",
                provider_status="RECEIVED",
                due_at=ref_now - timedelta(days=2),
                paid_at=ref_now - timedelta(days=2),
                created_at=ref_now - timedelta(days=5),
            )
        )

        # Cash shift (>24h stale open shift)
        db.add(
            CaixaTurno(
                id=501,
                restaurante_id=301,
                aberto_por_id="u-301",
                saldo_inicial=100.0,
                status="aberto",
                aberto_em=ref_now - timedelta(hours=30),
            )
        )
        # Catalog + KDS + stock
        db.add(
            Categoria(
                id="cat-unrouted",
                restaurante_id=301,
                nome="Sem Destino",
                destino_impressao="NENHUM",
            )
        )
        db.add(
            Produto(
                id="prod-301",
                restaurante_id=301,
                categoria_id="cat-unrouted",
                nome="Prato Executivo",
                preco=38.0,
                ativo=True,
            )
        )
        db.add(
            Insumo(
                id=701,
                restaurante_id=301,
                nome="Queijo Mussarela",
                estoque_atual=0.0,
                estoque_minimo=5.0,
            )
        )
        db.add(
            Insumo(
                id=702,
                restaurante_id=301,
                nome="Tomate Pelado",
                estoque_atual=2.0,
                estoque_minimo=10.0,
            )
        )

        # Traced order (#88) with PII stored on row that MUST NOT be exposed
        db.add(
            Comanda(
                id="cmd-301-88",
                restaurante_id=301,
                garcom_id="u-301",
                numero_pedido=88,
                tipo="Delivery",
                fechada=False,
                status_comanda="aguardando_pagamento",
                delivery_status="producao",
                online_payment_status="pending",
                valor_pago=55.0,
                identificador="Maria Confidencial",
                delivery_telefone="85991234567",
                delivery_endereco="Rua Secreta, 999 - Centro",
                criado_em=ref_now - timedelta(minutes=25),
            )
        )
        db.add(
            Comanda(
                id="cmd-301-89",
                restaurante_id=301,
                garcom_id="u-301",
                numero_pedido=89,
                tipo="Delivery",
                fechada=False,
                status_comanda="aguardando_pagamento",
                delivery_status="pendente",
                online_payment_status="pending",
                valor_pago=42.0,
                criado_em=ref_now - timedelta(minutes=18),
            )
        )
        db.add(
            Lancamento(
                id="lanc-301-1",
                restaurante_id=301,
                comanda_id="cmd-301-88",
                garcom_id="u-301",
                status="producao",
                timestamp=ref_now - timedelta(minutes=24),
            )
        )
        db.add(
            Item(
                id="item-301-1",
                restaurante_id=301,
                comanda_id="cmd-301-88",
                lancamento_id="lanc-301-1",
                produto_id="prod-301",
                preco_unit=55.0,
                status="preparando",
            )
        )
        # Consumer payment intent (stale approved vs comanda & duplicate suspect) + webhook error
        db.add(
            RestaurantPaymentAccount(
                id="pay-acc-301",
                restaurante_id=301,
                provider="mercado_pago",
                status="active",
                provider_environment="production",
                access_token="mp-secret-token",
                webhook_secret="mp-secret-wh",
            )
        )
        db.add(
            RestaurantDirectPixConfig(
                restaurante_id=301,
                enabled=True,
                key_type="cnpj",
                pix_key="12345678000199",
                holder_name="Bistrô KÔMA",
                city="Fortaleza",
                accepted_by="u-301",
                accepted_at=ref_now,
                terms_version="2026-11",
            )
        )
        db.add(
            OnlinePaymentIntent(
                id="intent-301-a",
                restaurante_id=301,
                comanda_id="cmd-301-88",
                turno_id=501,
                provider="mercado_pago",
                method="pix",
                amount=55.0,
                status="approved",
                external_payment_id="mp_ext_88",
                idempotency_key="idem-301-a",
                created_at=ref_now - timedelta(minutes=25),
                approved_at=ref_now - timedelta(minutes=22),
            )
        )
        db.add(
            OnlinePaymentIntent(
                id="intent-301-b",
                restaurante_id=301,
                comanda_id="cmd-301-89",
                turno_id=501,
                provider="mercado_pago",
                method="pix",
                amount=42.0,
                status="pending",
                external_payment_id="mp_ext_89",
                idempotency_key="idem-301-b",
                created_at=ref_now - timedelta(minutes=20),
            )
        )
        db.add(
            OnlinePaymentWebhookEvent(
                id="wh-301-1",
                restaurante_id=301,
                provider="mercado_pago",
                request_id="req-301",
                external_payment_id="mp_ext_88",
                status="failed",
                last_error="Webhook timeout para cliente 85991234567",
                received_at=ref_now - timedelta(minutes=21),
            )
        )
        db.add(
            PrintAgentToken(
                restaurante_id=301,
                agent_id="Cozinha Principal",
                token_hash="hash-pat-301",
                ativo=True,
                last_seen_at=ref_now - timedelta(seconds=30),
            )
        )
        db.add(
            PrintJob(
                id="pj-301-1",
                restaurante_id=301,
                document_type="kitchen_ticket",
                source_type="comanda",
                source_id="cmd-301-88",
                destination="cozinha",
                payload_text="Pedido #88",
                idempotency_key="pj-idem-301-1",
                status="failed",
                attempts=2,
                created_at=ref_now - timedelta(minutes=15),
            )
        )
        db.add(
            IntegrationOutbox(
                id="ob-301-1",
                restaurante_id=301,
                event_id="ev-301-1",
                event_name="ORDER_CREATED",
                aggregate_id="cmd-301-88",
                payload='{"ok": true}',
                status="delivered",
                response_status_code=200,
                created_at=ref_now - timedelta(minutes=24),
            )
        )
        db.add(
            ManagedDevice(
                id="dev-301",
                restaurante_id=301,
                device_uid="uid-dev-301",
                friendly_name="Caixa Android 01",
                device_type="print_agent_android",
                os_family="android",
                app_name="koma-print-android",
                app_version="2.4.1",
                link_state="active",
                observed_state="working",
                is_primary=True,
                last_seen_at=ref_now - timedelta(seconds=20),
            )
        )
        db.add(
            SuperAdminIncidentState(
                id="inc-301",
                restaurante_id=301,
                incident_key="print_failure:pj-301",
                group_key="printing",
                state="open",
            )
        )
        db.commit()
    finally:
        db.close()

    return local_engine, LocalSession, ref_now


def test_operational_intelligence_functions_and_zero_pii(tmp_path, monkeypatch):
    local_engine, LocalSession, ref_now = _setup_rich_db(tmp_path)
    db = LocalSession()
    try:
        overview = get_platform_overview(db, now=ref_now)
        assert overview["tenants_summary"]["total_scanned_excluding_protected"] == 2
        assert overview["incidents"]["persisted_open_count"] == 1
        assert overview["incidents"]["critical_count"] == 1
        assert "critical_incidents_open" in overview["bottlenecks"]
        assert "loja-real-id6" not in str(overview)
        assert "Maria Confidencial" not in str(overview)

        r360 = get_restaurant_360(db, 301, now=ref_now)
        assert r360["exists"] is True
        assert r360["physical_output_verified"] is False
        assert r360["orders_summary"]["persisted_last_24h"] == 2
        assert r360["orders_summary"]["open_comandas_count"] == 2
        assert r360["cash_shift"]["open"] is True
        assert r360["kds_queue"]["preparing_items"] == 1
        assert len(r360["devices"]) == 1 and r360["devices"][0]["online_within_90s"] is True
        assert "privado@bistro301.test" not in str(r360)
        assert "85988887777" not in str(r360)

        # Trace order by ID and by #numero_pedido, preserving gaps without fabricating events
        trace_id = trace_order_journey(db, 301, "cmd-301-88", now=ref_now)
        trace_num = trace_order_journey(db, 301, "#88", now=ref_now)
        assert trace_id["exists"] is True and trace_num["order"]["comanda_id"] == "cmd-301-88"
        stages = [ev["stage"] for ev in trace_id["events"]]
        assert "persisted" in stages
        assert "online_payment_intent" in stages
        assert "payment_webhook" in stages
        assert "print_job_created" in stages
        assert "integration_outbox" in stages
        assert "order_closed" not in stages
        assert "print_job_not_completed" in trace_id["gaps"]
        assert "Maria Confidencial" not in str(trace_id)
        assert "Rua Secreta" not in str(trace_id)
        assert "85991234567" not in str(trace_id)

        missing_trace = trace_order_journey(db, 301, "#99999", now=ref_now)
        assert missing_trace["exists"] is False
        assert missing_trace["events"] == []
        assert missing_trace["gaps"] == ["order_not_found_in_tenant"]

        # Payments diagnostics (consumer payments separated from Asaas billing)
        pay_diag = get_payment_diagnostics(db, 301, window_minutes=1440, now=ref_now)
        assert pay_diag["saas_billing_separated"] is True
        assert pay_diag["intents_summary"]["total"] == 2
        assert len(pay_diag["divergences"]) == 1
        assert len(pay_diag["webhook_failures"]) == 1
        assert "85991234567" not in str(pay_diag)
        assert "12345678000199" not in str(pay_diag)
        assert "mp-secret-token" not in str(pay_diag)

        # Enhanced Asaas billing & contract summary
        billing = get_restaurant_billing_and_contract_summary(db, 301, now=ref_now)
        assert billing["saas_billing_provider_canonical"] == "asaas"
        assert billing["is_founder"] is True
        assert billing["founder_grant"]["cohort_code"] == "founders_5"
        assert billing["subscription"]["provider"] == "asaas"
        assert billing["subscription"]["asaas_subscription_linked"] is True
        assert billing["invoices"][0]["subscriptionAmount"] == "99.90"
        assert "privado@bistro301.test" not in str(billing)

        # Operations floor diagnostics (stale shift, kitchen unrouted, stock, printing)
        floor = get_operations_floor_diagnostics(db, 301, now=ref_now)
        assert floor["cashier"]["stale_shift_gt_24h"] is True
        assert floor["cashier"]["pending_payment_comandas"] == 2
        assert floor["kitchen"]["active_products_with_destino_nenhum"] == 1
        assert floor["inventory"]["out_of_stock_count"] == 1
        assert floor["inventory"]["below_minimum_count"] == 1
        assert floor["printing_and_devices"]["online_within_90s"] == 1
        assert floor["printing_and_devices"]["actionable_failed_jobs"] == 1
        assert floor["printing_and_devices"]["physical_output_verified"] is False

        # Guided support diagnosis
        guided = build_guided_support_diagnosis(
            db,
            301,
            area="impressao",
            incident_time="14:00",
            incident_ref="Pedido #88",
            now=ref_now,
        )
        assert guided["exists"] is True
        assert guided["verified_evidence"]["cashier_open_shifts"] == 1
        assert "/ir/config_impressao" in guided["support_links"]
        assert any("ops_trace_order" in item for item in guided["pending_verifications"])

        # Release status: healthy mocked HTTP probes vs source_unavailable
        with _RELEASE_CACHE_LOCK:
            _RELEASE_PROBE_CACHE.clear()
        monkeypatch.setenv("GIT_COMMIT_SHA", "abcdef1234567890")
        monkeypatch.setattr(
            httpx.Client,
            "get",
            lambda self, url, **kw: (
                httpx.Response(200, json={"sha": "abcdef1234567890", "builtAt": "2026-12-07T14:00:00Z"})
                if url.endswith("/meta.json")
                else httpx.Response(200, json={"sha": "abcdef1234567890"})
            ),
        )
        rel_ok = get_release_status(db, now=ref_now)
        assert rel_ok["status"] == "normal"
        assert rel_ok["frontend"]["sha"] == "abcdef123456"
        assert rel_ok["github"]["main_sha"] == "abcdef123456"
        assert rel_ok["homologation_verified_by_deploy"] is False

        with _RELEASE_CACHE_LOCK:
            _RELEASE_PROBE_CACHE.clear()

        def _failing_get(self, url, **kw):
            raise httpx.ConnectError("offline", request=httpx.Request("GET", url))

        monkeypatch.setattr(httpx.Client, "get", _failing_get)
        rel_down = get_release_status(db, now=ref_now)
        assert rel_down["frontend"]["status"] == "source_unavailable"
        assert rel_down["github"]["status"] == "source_unavailable"
    finally:
        db.close()
        local_engine.dispose()


def test_operational_intelligence_rpc_veracity_and_rbac(tmp_path, monkeypatch):
    local_engine, LocalSession, _ = _setup_rich_db(tmp_path)
    monkeypatch.setattr(database, "SessionLocal", LocalSession)
    monkeypatch.setattr(mcp_db_guard, "SessionLocal", LocalSession)
    clear_mcp_cache()

    operators = {
        "op-founder": {"role": "founder", "allowed_tenants": "*", "scopes": [READ_SCOPE]},
        "op-marketing": {"role": "marketing", "allowed_tenants": "*", "scopes": [READ_SCOPE]},
        "op-support-301": {"role": "support", "allowed_tenants": [301], "scopes": [READ_SCOPE]},
    }
    for name, value in {
        "ENABLED": "true",
        "RESOURCE": RESOURCE,
        "ISSUER": ISSUER,
        "CLIENT_ID": "chatgpt",
        "OPERATOR_SUB": "op-founder",
        "INTROSPECTION_SECRET": "test-only",
        "OPERATORS_JSON": json.dumps(operators),
    }.items():
        monkeypatch.setenv("KOMA_MCP_" + name, value)

    token_to_sub = {
        "tok-founder": "op-founder",
        "tok-marketing": "op-marketing",
        "tok-support": "op-support-301",
    }

    async def _post(self, url, *, headers, data):
        sub = token_to_sub[data["token"]]
        return httpx.Response(
            200,
            json={
                "active": True,
                "iss": ISSUER,
                "aud": RESOURCE,
                "scope": READ_SCOPE,
                "sub": sub,
                "client_id": "chatgpt",
                "exp": int(time.time()) + 120,
            },
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", _post)
    app = FastAPI()
    install_engineering_mcp(app)

    try:
        with TestClient(app, base_url=ORIGIN) as client:
            ov = _rpc(client, "tools/call", token="tok-founder", name="ops_get_overview", arguments={}).json()["result"]["structuredContent"]
            assert ov["veracity"]["verification_status"] == "partially_verified"
            assert {
                LOCAL_INSTANCE_NOT_GLOBAL_HEALTH,
                PRINT_JOB_NOT_PHYSICAL_PAPER,
                SILENT_HEARTBEAT_NOT_BROKEN_HARDWARE,
                ZERO_ORDERS_NOT_HEALTHY_CHECKOUT,
            }.issubset({item["code"] for item in ov["veracity"]["limitations"]})

            r360 = _rpc(client, "tools/call", token="tok-support", name="ops_get_restaurant_360", arguments={"tenant_id": 301}).json()["result"]["structuredContent"]
            assert r360["veracity"]["verification_status"] == "partially_verified"
            assert SAAS_BILLING_NOT_CONSUMER_PAYMENT in {item["code"] for item in r360["veracity"]["limitations"]}

            trace = _rpc(
                client,
                "tools/call",
                token="tok-support",
                name="ops_trace_order",
                arguments={"tenant_id": 301, "order_reference": "#88"},
            ).json()["result"]["structuredContent"]
            assert trace["veracity"]["observed_state"] == "traced"
            assert CLAIMED_PIX_NOT_SETTLED in {item["code"] for item in trace["veracity"]["limitations"]}

            pay = _rpc(
                client,
                "tools/call",
                token="tok-support",
                name="ops_get_payment_diagnostics",
                arguments={"tenant_id": 301},
            ).json()["result"]["structuredContent"]
            assert pay["veracity"]["verification_status"] == "source_divergence"

            floor = _rpc(
                client,
                "tools/call",
                token="tok-support",
                name="ops_get_operations_floor_diagnostics",
                arguments={"tenant_id": 301},
            ).json()["result"]["structuredContent"]
            assert CATALOG_CONTRACT_NOT_TECHNICAL_AVAILABILITY in {item["code"] for item in floor["veracity"]["limitations"]}

            guided = _rpc(
                client,
                "tools/call",
                token="tok-support",
                name="ops_read_journey",
                arguments={
                    "tenant_id": 301,
                    "journey": "guided_support",
                    "area": "impressao",
                    "incident_ref": "Pedido #88",
                },
            ).json()["result"]["structuredContent"]
            assert guided["veracity"]["verification_status"] == "partially_verified"
            assert guided["coverage"]["journey"] == "guided_support"

            # Least-privilege checks: marketing denied payment/floor diagnostics; support scoped to 301 denied tenant 6
            denied_mkt_pay = _rpc(
                client,
                "tools/call",
                token="tok-marketing",
                name="ops_get_payment_diagnostics",
                arguments={"tenant_id": 301},
            ).json()["result"]["structuredContent"]
            assert denied_mkt_pay["veracity"]["verification_status"] == "permission_denied"
            assert denied_mkt_pay["error"]["code"] == "FORBIDDEN"

            denied_mkt_floor = _rpc(
                client,
                "tools/call",
                token="tok-marketing",
                name="ops_get_operations_floor_diagnostics",
                arguments={"tenant_id": 301},
            ).json()["result"]["structuredContent"]
            assert denied_mkt_floor["veracity"]["verification_status"] == "permission_denied"

            denied_tenant6 = _rpc(
                client,
                "tools/call",
                token="tok-support",
                name="ops_get_restaurant_360",
                arguments={"tenant_id": 6},
            ).json()["result"]["structuredContent"]
            assert denied_tenant6["veracity"]["verification_status"] == "permission_denied"
            assert denied_tenant6["error"]["code"] == "FORBIDDEN"

            # Release probe veracity via RPC with unavailable external endpoints
            with _RELEASE_CACHE_LOCK:
                _RELEASE_PROBE_CACHE.clear()
            monkeypatch.setattr(
                httpx.Client,
                "get",
                lambda self, url, **kw: httpx.Response(503),
            )
            rel = _rpc(client, "tools/call", token="tok-founder", name="ops_get_release_status", arguments={}).json()["result"]["structuredContent"]
            codes = {item["code"] for item in rel["veracity"]["limitations"]}
            assert MERGED_PR_NOT_DEPLOYED in codes
            assert DEPLOY_NOT_RESTAURANT_HOMOLOGATION in codes
    finally:
        clear_mcp_cache()
        local_engine.dispose()


def test_payment_diagnostics_source_divergence_window_cutoff(tmp_path):
    """Ensure source_divergence is detected inside window_minutes and excluded once outside cutoff."""
    fixed_now = datetime(2026, 12, 7, 14, 0, tzinfo=UTC)
    local_engine, LocalSession, ref_now = _setup_rich_db(tmp_path, now=fixed_now)
    db = LocalSession()
    try:
        within = get_payment_diagnostics(db, 301, window_minutes=1440, now=ref_now)
        assert within["exists"] is True
        assert len(within["divergences"]) == 1
        assert within["divergences"][0]["type"] == "intent_approved_order_not_updated"

        outside = get_payment_diagnostics(db, 301, window_minutes=1440, now=ref_now + timedelta(hours=25))
        assert outside["exists"] is True
        assert outside["divergences"] == []
    finally:
        db.close()
        local_engine.dispose()
