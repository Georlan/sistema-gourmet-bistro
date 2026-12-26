from typing import Dict, Any
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import and_, case, func
from sqlalchemy.orm import Session

from ..database import get_db, require_tenant_id
from ..models import Usuario, ConfiguracaoRestaurante, Motoboy
from ..security import require_entitled_permission, require_permission
from ..services.capabilities import has_capability
from ..services.delinquency_policy import require_delinquency_clear

router = APIRouter(prefix="/relatorios", tags=["relatorios"])


@router.post("/meta-mensal")
def set_meta_mensal(
    payload: Dict[str, float],
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_entitled_permission(
        "relatorios:administrar",
        "advanced_reports",
        detail="Relatórios avançados não estão disponíveis no plano atual.",
    )),
    _delinquency_clear: None = Depends(require_delinquency_clear("expansion_settings")),
):
    rest_id = require_tenant_id()
    meta_val = float(payload.get("meta_mensal", 0.0))
    if meta_val < 0:
        raise HTTPException(status_code=400, detail="A meta mensal deve ser maior ou igual a zero.")

    config = db.query(ConfiguracaoRestaurante).filter(
        ConfiguracaoRestaurante.restaurante_id == rest_id
    ).first()

    if not config:
        config = ConfiguracaoRestaurante(restaurante_id=rest_id, meta_mensal=meta_val)
        db.add(config)
    else:
        config.meta_mensal = meta_val

    db.commit()
    return {"status": "ok", "meta_mensal": meta_val}


# Papéis disponíveis no backoffice. Valores legados são normalizados antes de
# chegar à interface para que a mesma função nunca apareça duas vezes.
CARGO_PERMISSIONS: Dict[str, Dict[str, Any]] = {
    "admin": {"label": "Administrador", "pedidos": True, "caixa": True, "relatorios": True, "equipe": True, "admin": True},
    "gerente": {"label": "Gerente", "pedidos": True, "caixa": True, "relatorios": True, "equipe": True, "admin": False},
    "caixa": {"label": "Operador de caixa", "pedidos": True, "caixa": True, "relatorios": True, "equipe": True, "admin": False},
    "garcom": {"label": "Gar\u00e7om", "pedidos": True, "caixa": False, "relatorios": False, "equipe": False, "admin": False},
    "motoboy": {"label": "Entregador", "pedidos": False, "caixa": False, "relatorios": False, "equipe": False, "admin": False},
}
ROLE_ALIASES = {"operador_caixa": "caixa"}


@router.get("/cargos-permissoes")
def get_cargos_permissoes(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("equipe:administrar"))
):
    """Returns cargo permission matrix with real employee counts per role for this tenant."""
    rest_id = require_tenant_id()

    # Aggregate inside the database instead of materializing every employee as
    # a full ORM entity. The number of rows returned now scales with distinct
    # roles, not with the tenant's headcount.
    preferred_role_expr = case(
        (and_(Usuario.role.is_not(None), Usuario.role != ""), Usuario.role),
        (and_(Usuario.cargo.is_not(None), Usuario.cargo != ""), Usuario.cargo),
        else_="garcom",
    )
    raw_role_expr = func.lower(func.trim(preferred_role_expr))
    role_rows = (
        db.query(raw_role_expr.label("raw_role"), func.count(Usuario.id).label("total"))
        .filter(Usuario.restaurante_id == rest_id, Usuario.removed_at.is_(None))
        .group_by(raw_role_expr)
        .all()
    )

    counts_by_role: Dict[str, int] = {}
    for raw_role, total in role_rows:
        normalized = str(raw_role or "garcom")
        role = ROLE_ALIASES.get(normalized, normalized)
        counts_by_role[role] = counts_by_role.get(role, 0) + int(total or 0)

    has_courier = (
        counts_by_role.get("motoboy", 0) > 0
        or has_capability(db, rest_id, "courier_app")
        or db.query(Motoboy.id).filter(Motoboy.restaurante_id == rest_id).first() is not None
    )
    target_roles = ["admin", "gerente", "caixa", "garcom"] + (["motoboy"] if has_courier else [])

    cargos = []
    for role_key in target_roles:
        perm = CARGO_PERMISSIONS.get(role_key, {"label": role_key.capitalize(), "pedidos": False, "caixa": False, "relatorios": False, "equipe": False, "admin": False})
        total = counts_by_role.get(role_key, 0)
        cargos.append({
            "slug": role_key,
            "label": perm["label"],
            "total_funcionarios": total,
            "permissoes": {
                "pedidos": perm["pedidos"],
                "caixa": perm["caixa"],
                "relatorios": perm["relatorios"],
                "equipe": perm["equipe"],
                "admin": perm["admin"],
            }
        })

    # Also include any unknown roles actually present in the tenant
    for role_key, count in counts_by_role.items():
        if role_key not in CARGO_PERMISSIONS:
            cargos.append({
                "slug": role_key,
                "label": role_key.capitalize(),
                "total_funcionarios": count,
                "permissoes": {"pedidos": False, "caixa": False, "relatorios": False, "equipe": False, "admin": False}
            })

    return {"cargos": cargos}


# Each URL is registered once, directly against its effective implementation.
from .financial_read_routes import (
    get_relatorio_visao_geral_financeiro,
    get_inicio_panorama_financeiro,
    get_hoje_financeiro,
    get_vendas_detalhes_financeiro,
    get_equipe_desempenho_financeiro,
)
from .financial_product_routes import get_relatorio_produtos_operacional, get_inteligencia_cardapio, get_consumo_complementos, simulate_menu

router.add_api_route("/hoje", get_hoje_financeiro, methods=["GET"])
router.add_api_route("/inicio-panorama", get_inicio_panorama_financeiro, methods=["GET"])
router.add_api_route("/visao-geral", get_relatorio_visao_geral_financeiro, methods=["GET"])
router.add_api_route("/vendas-detalhes", get_vendas_detalhes_financeiro, methods=["GET"])
router.add_api_route("/equipe/desempenho", get_equipe_desempenho_financeiro, methods=["GET"])
router.add_api_route("/produtos", get_relatorio_produtos_operacional, methods=["GET"])

router.add_api_route("/inteligencia-cardapio", get_inteligencia_cardapio, methods=["GET"])
router.add_api_route("/complementos", get_consumo_complementos, methods=["GET"])

router.add_api_route("/inteligencia-cardapio/simulacoes", simulate_menu, methods=["POST"])
