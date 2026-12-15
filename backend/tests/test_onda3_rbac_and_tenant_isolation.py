"""Testes sintéticos positivos/negativos de RBAC (7 papéis), isolamento entre lojas e logs de escrita."""

from __future__ import annotations

import uuid

import pytest
from fastapi.testclient import TestClient

from app.database import SessionLocal, current_restaurante_id
from app.main import app
from app.models import (
    ActivityLog,
    CaixaTurno,
    Categoria,
    Comanda,
    ConfiguracaoRestaurante,
    Distribuidor,
    Insumo,
    Item,
    Lancamento,
    Mesa,
    NotaEntrada,
    Produto,
    Restaurante,
    Usuario,
)
from app.security import create_access_token, get_password_hash


TENANT_A = 94_801
TENANT_B = 94_802
ALL_ROLES = ("garcom", "cozinha", "atendente", "motoboy", "caixa", "gerente", "admin")


@pytest.fixture()
def synthetic_tenants():
    run_tag = uuid.uuid4().hex[:6]
    created_users: dict[tuple[int, str], tuple[str, dict[str, str]]] = {}

    for rid, nome in ((TENANT_A, "Loja Sintética Alpha"), (TENANT_B, "Loja Sintética Beta")):
        with SessionLocal(restaurante_id=rid) as db:
            rest = db.query(Restaurante).filter(Restaurante.id == rid).first()
            if rest is None:
                db.add(Restaurante(id=rid, nome=nome, slug=f"sintetica-{rid}", plano="premium", saas_status="active"))
                db.flush()
            else:
                rest.plano = "premium"
                rest.saas_status = "active"

            cfg = db.query(ConfiguracaoRestaurante).filter(ConfiguracaoRestaurante.restaurante_id == rid).first()
            if cfg is None:
                db.add(ConfiguracaoRestaurante(restaurante_id=rid))

            cat_id = f"cat-{rid}-{run_tag}"
            prod_id = f"prod-{rid}-{run_tag}"
            db.add(Categoria(id=cat_id, restaurante_id=rid, nome=f"Cat {rid}-{run_tag}"))
            db.flush()
            db.add(Produto(id=prod_id, restaurante_id=rid, categoria_id=cat_id, nome=f"Prato {rid}-{run_tag}", preco=25.0, ativo=True))

            mesa_id = rid * 10 + 1
            if db.query(Mesa).filter(Mesa.restaurante_id == rid, Mesa.id == mesa_id).first() is None:
                db.add(Mesa(id=mesa_id, restaurante_id=rid, nome=f"Mesa {rid}"))

            # Cria turno aberto em ambas as lojas para testar fluxos reais de pedidos/caixa
            has_open_shift = db.query(CaixaTurno).filter(
                CaixaTurno.restaurante_id == rid, CaixaTurno.status == "aberto"
            ).first()

            roles_for_tenant = ALL_ROLES if rid == TENANT_A else ("admin", "caixa")
            for idx, role in enumerate(roles_for_tenant):
                uid = f"usr-{rid}-{role}-{run_tag}"
                phone_val = f"859{idx}{int(run_tag, 16) % 10000000:07d}"
                db.add(
                    Usuario(
                        id=uid,
                        restaurante_id=rid,
                        nome=f"Teste {role} {rid}",
                        usuario=f"{role}_{rid}_{run_tag}",
                        telefone=phone_val,
                        email=f"{role}.{rid}.{run_tag}@synthetic.invalid",
                        senha_hash=get_password_hash("SenhaForte123!"),
                        role=role,
                        cargo=role,
                        status="ativo",
                    )
                )
                tok = create_access_token(subject=uid, restaurante_id=rid, role=role)
                created_users[(rid, role)] = (uid, {"Authorization": f"Bearer {tok}"})

            if has_open_shift is None:
                admin_uid = created_users[(rid, "admin")][0]
                db.add(CaixaTurno(restaurante_id=rid, aberto_por_id=admin_uid, saldo_inicial=100.0, status="aberto"))

            # Dados isolados de estoque para TENANT_A e TENANT_B
            dist_id = f"dist-{rid}-{run_tag}"
            db.add(Insumo(id=f"ins-{rid}-{run_tag}", restaurante_id=rid, nome=f"Insumo Secreto {rid}-{run_tag}", estoque_atual=10.0))
            db.add(Distribuidor(id=dist_id, restaurante_id=rid, nome_fantasia=f"Distribuidor {rid}-{run_tag}"))
            db.flush()
            db.add(
                NotaEntrada(
                    id=f"nf-{rid}-{run_tag}",
                    restaurante_id=rid,
                    numero_nota=f"NF-{rid}-{run_tag}",
                    distribuidor_id=dist_id,
                    valor_total=99.0,
                )
            )
            db.commit()

    yield {
        "client": TestClient(app),
        "run_tag": run_tag,
        "users": created_users,
        "mesa_a": TENANT_A * 10 + 1,
        "mesa_b": TENANT_B * 10 + 1,
        "prod_a": f"prod-{TENANT_A}-{run_tag}",
        "prod_b": f"prod-{TENANT_B}-{run_tag}",
    }


def _create_salon_order(client: TestClient, headers: dict[str, str], mesa_id: int, prod_id: str) -> tuple[str, str, str]:
    resp = client.post(
        "/comandas/venda-direta",
        json={"tipo": "Consumo no Local", "mesa_id": mesa_id, "itens": [{"produto_id": prod_id}]},
        headers=headers,
    )
    assert resp.status_code == 201, resp.text
    data = resp.json()
    return data["id"], data["itens"][0]["id"], data["itens"][0]["lancamento_id"]


def test_rbac_matrix_across_all_seven_roles_positive_and_negative(synthetic_tenants):
    client: TestClient = synthetic_tenants["client"]
    users = synthetic_tenants["users"]
    mesa_a = synthetic_tenants["mesa_a"]
    prod_a = synthetic_tenants["prod_a"]

    _, admin_headers = users[(TENANT_A, "admin")]
    comanda_id, item_id, launch_id = _create_salon_order(client, admin_headers, mesa_a, prod_a)

    # 1. Leitura de mesas e observações: motoboy negado (403); demais papéis permitidos (200)
    for role in ALL_ROLES:
        _, headers = users[(TENANT_A, role)]
        r_list = client.get("/mesas/", headers=headers)
        r_one = client.get(f"/mesas/{mesa_a}", headers=headers)
        r_obs = client.get("/mesas/observacoes/todas", headers=headers)
        if role == "motoboy":
            assert r_list.status_code == 403
            assert r_one.status_code == 403
            assert r_obs.status_code == 403
        else:
            assert r_list.status_code == 200, f"{role} falhou em GET /mesas/: {r_list.text}"
            assert r_one.status_code == 200, f"{role} falhou em GET /mesas/{mesa_a}: {r_one.text}"
            assert r_obs.status_code == 200

    # 2. KDS em lote (/comandas/kds/itens/prontos): cozinha/caixa/gerente/admin OK; garcom/atendente/motoboy 403
    for role in ("garcom", "atendente", "motoboy"):
        _, headers = users[(TENANT_A, role)]
        resp = client.put("/comandas/kds/itens/prontos", json={"item_ids": [item_id]}, headers=headers)
        assert resp.status_code == 403, f"{role} deveria receber 403 no KDS"

    _, cozinha_headers = users[(TENANT_A, "cozinha")]
    # Cozinha nao pode voltar item para preparando nem marcar entregue
    assert client.put(f"/comandas/itens/{item_id}/status?status=preparando", headers=cozinha_headers).status_code == 403
    assert client.put(f"/comandas/itens/{item_id}/status?status=entregue", headers=cozinha_headers).status_code == 403
    # Cozinha pode concluir preparo em lote (200)
    kds_ok = client.put("/comandas/kds/itens/prontos", json={"item_ids": [item_id]}, headers=cozinha_headers)
    assert kds_ok.status_code == 200, kds_ok.text

    # 3. Servir item pronto: cozinha/atendente/motoboy 403; garcom 200
    for role in ("cozinha", "atendente", "motoboy"):
        _, headers = users[(TENANT_A, role)]
        r_serve = client.put(
            f"/comandas/lancamentos/{launch_id}/servir",
            json={"comanda_id": comanda_id, "mesa_id": mesa_a, "item_ids": [item_id]},
            headers=headers,
        )
        assert r_serve.status_code == 403

    _, garcom_headers = users[(TENANT_A, "garcom")]
    # Garçom não pode voltar item para pronto ou preparando
    assert client.put(f"/comandas/itens/{item_id}/status?status=pronto", headers=garcom_headers).status_code == 403
    serve_ok = client.put(
        f"/comandas/lancamentos/{launch_id}/servir",
        json={"comanda_id": comanda_id, "mesa_id": mesa_a, "item_ids": [item_id]},
        headers=garcom_headers,
    )
    assert serve_ok.status_code == 200, serve_ok.text

    # 4. Pagamento no caixa: garcom pode dinheiro (201), mas NAO pix (403); cozinha/atendente/motoboy 403 em ambos
    for role in ("cozinha", "atendente", "motoboy"):
        _, headers = users[(TENANT_A, role)]
        r_pay = client.post(
            f"/caixa/comandas/{comanda_id}/pagar",
            json={"valor": 5.0, "metodo": "dinheiro", "idempotency_key": f"neg-{role}-{uuid.uuid4().hex[:6]}"},
            headers=headers,
        )
        assert r_pay.status_code == 403

    assert (
        client.post(
            f"/caixa/comandas/{comanda_id}/pagar",
            json={"valor": 5.0, "metodo": "pix", "idempotency_key": f"garcom-pix-{uuid.uuid4().hex[:6]}"},
            headers=garcom_headers,
        ).status_code
        == 403
    )
    assert (
        client.post(
            f"/caixa/comandas/{comanda_id}/pagar",
            json={"valor": 5.0, "metodo": "dinheiro", "idempotency_key": f"garcom-cash-{uuid.uuid4().hex[:6]}"},
            headers=garcom_headers,
        ).status_code
        == 201
    )

    # 5. Rotas administrativas/estoque/relatórios/equipe: só caixa/gerente/admin (fiscal somente gerente/admin)
    for role in ("garcom", "cozinha", "atendente", "motoboy"):
        _, headers = users[(TENANT_A, role)]
        assert client.get("/estoque/insumos", headers=headers).status_code == 403
        assert client.get("/auth/usuarios", headers=headers).status_code == 403
        assert client.get("/relatorios/visao-geral", headers=headers).status_code == 403
        assert client.get("/api/onboarding/fiscal/profile", headers=headers).status_code == 403

    for role in ("caixa", "gerente", "admin"):
        _, headers = users[(TENANT_A, role)]
        assert client.get("/estoque/insumos", headers=headers).status_code == 200
        assert client.get("/auth/usuarios", headers=headers).status_code == 200
        assert client.get("/relatorios/visao-geral", headers=headers).status_code == 200
        fiscal_resp = client.get("/api/onboarding/fiscal/profile", headers=headers)
        assert fiscal_resp.status_code == (403 if role == "caixa" else 200)


def test_cross_tenant_isolation_on_inventory_orders_and_tables(synthetic_tenants):
    client: TestClient = synthetic_tenants["client"]
    users = synthetic_tenants["users"]
    run_tag = synthetic_tenants["run_tag"]
    mesa_b = synthetic_tenants["mesa_b"]
    prod_b = synthetic_tenants["prod_b"]

    _, admin_a = users[(TENANT_A, "admin")]
    _, admin_b = users[(TENANT_B, "admin")]
    comanda_b, item_b, _ = _create_salon_order(client, admin_b, mesa_b, prod_b)

    # Estoque da Loja A deve conter seus próprios registros e nunca os da Loja B
    insumos_a = client.get("/estoque/insumos", headers=admin_a)
    assert insumos_a.status_code == 200
    insumo_ids_a = {row["id"] for row in insumos_a.json()}
    assert f"ins-{TENANT_A}-{run_tag}" in insumo_ids_a
    assert f"ins-{TENANT_B}-{run_tag}" not in insumo_ids_a

    dists_a = client.get("/estoque/distribuidores", headers=admin_a)
    assert dists_a.status_code == 200
    dist_ids_a = {row["id"] for row in dists_a.json()}
    assert f"dist-{TENANT_A}-{run_tag}" in dist_ids_a
    assert f"dist-{TENANT_B}-{run_tag}" not in dist_ids_a

    notas_a = client.get("/estoque/notas", headers=admin_a)
    assert notas_a.status_code == 200
    nota_ids_a = {row["id"] for row in notas_a.json()}
    assert f"nf-{TENANT_A}-{run_tag}" in nota_ids_a
    assert f"nf-{TENANT_B}-{run_tag}" not in nota_ids_a

    # Leitura/mutação cross-tenant em mesas/comandas/itens retorna 404
    assert client.get(f"/mesas/{mesa_b}", headers=admin_a).status_code == 404
    assert client.get(f"/comandas/{comanda_b}", headers=admin_a).status_code == 404
    assert client.put(f"/comandas/itens/{item_b}/cancelar", headers=admin_a).status_code == 404


def test_write_audit_logs_persist_without_pii(synthetic_tenants):
    client: TestClient = synthetic_tenants["client"]
    users = synthetic_tenants["users"]
    mesa_a = synthetic_tenants["mesa_a"]
    prod_a = synthetic_tenants["prod_a"]

    _, admin_a = users[(TENANT_A, "admin")]
    garcom_uid, _ = users[(TENANT_A, "garcom")]
    two_item_resp = client.post(
        "/comandas/venda-direta",
        json={"tipo": "Consumo no Local", "mesa_id": mesa_a, "itens": [{"produto_id": prod_a}, {"produto_id": prod_a}]},
        headers=admin_a,
    )
    assert two_item_resp.status_code == 201, two_item_resp.text
    item_id = two_item_resp.json()["itens"][0]["id"]

    # 1. Alteração de cargo/acesso na equipe gera TEAM_ACCESS_UPDATE sem vazar telefone/email/senha
    patch_resp = client.patch(
        f"/auth/usuarios/{garcom_uid}",
        json={"cargo": "atendente"},
        headers=admin_a,
    )
    assert patch_resp.status_code == 200, patch_resp.text

    # 2. Cancelamento de item gera CANCEL_ITEM auditado
    cancel_resp = client.put(f"/comandas/itens/{item_id}/cancelar", headers=admin_a)
    assert cancel_resp.status_code == 200, cancel_resp.text

    with SessionLocal(restaurante_id=TENANT_A) as db:
        logs = (
            db.query(ActivityLog)
            .filter(ActivityLog.restaurante_id == TENANT_A)
            .order_by(ActivityLog.id.desc())
            .limit(10)
            .all()
        )
        actions = {log.action: log.details for log in logs}
        assert "TEAM_ACCESS_UPDATE" in actions
        assert "CANCEL_ITEM" in actions
        serialized = " ".join(actions.values())
        assert f"{int(synthetic_tenants['run_tag'], 16) % 10000000:07d}" not in serialized
        assert "synthetic.invalid" not in serialized
        assert "SenhaForte123" not in serialized
