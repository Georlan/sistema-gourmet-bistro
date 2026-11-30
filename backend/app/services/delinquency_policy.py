"""Política granular e reversível de restrições por inadimplência SaaS KÔMA."""
from __future__ import annotations

import datetime as dt
from typing import Any

from fastapi import Depends, HTTPException, status
from sqlalchemy.orm import Session

from ..database import get_db, require_tenant_id
from ..product_catalog import load_product_catalog
from ..security import get_current_user
from .direct_pix_billing import billing_summary, new_sales_allowed
from .plan_entitlements import resolve_plan_entitlements

RESTRICTED_SCOPES_ON_DELINQUENCY = (
    "new_sales",
    "campaigns",
    "expansion_settings",
)

PRESERVED_SCOPES_ON_DELINQUENCY = (
    "existing_orders",
    "order_payment_settlement",
    "cash_shift_close",
    "history_and_export",
    "subscription_billing",
    "support",
)


def evaluate_tenant_access_policy(
    db: Session,
    restaurant_id: int,
    *,
    now: dt.datetime | None = None,
) -> dict[str, Any]:
    """Separa claramente: (1) não incluído no plano, (2) não homologado, (3) inadimplência."""
    summary = billing_summary(db, restaurant_id, now=now)
    restricted = not bool(summary.get("new_sales_allowed", True))

    entitlements = resolve_plan_entitlements(db, restaurant_id)
    plan_features = {
        key: {
            "allowed": bool(allowed),
            "category": "included" if allowed else "not_in_plan",
        }
        for key, allowed in entitlements.items()
    }

    catalog = load_product_catalog()
    future_modules = catalog.get("future_modules") or {}
    unhomologated_modules = {
        mod_id: {
            "name": str(mod.get("name") or mod_id),
            "status": str(mod.get("status") or "planned"),
            "purchasable": bool(mod.get("purchasable") is True),
            "category": "not_homologated" if mod.get("purchasable") is not True else "homologated",
        }
        for mod_id, mod in future_modules.items()
        if mod.get("purchasable") is not True
    }

    return {
        "restaurant_id": int(restaurant_id),
        "plan_entitlements": plan_features,
        "unhomologated_modules": unhomologated_modules,
        "delinquency": {
            "restricted": restricted,
            "category": "delinquency_restricted" if restricted else "clear",
            "status": summary.get("status"),
            "due_at": summary.get("due_at"),
            "grace_until": summary.get("grace_until"),
            "restricted_scopes": list(RESTRICTED_SCOPES_ON_DELINQUENCY) if restricted else [],
            "preserved_scopes": list(PRESERVED_SCOPES_ON_DELINQUENCY),
        },
    }


def require_delinquency_clear(scope: str):
    """Bloqueia ações administrativas/expansão selecionadas após expirar a tolerância contratual."""

    def _checker(
        db: Session = Depends(get_db),
        current_user=Depends(get_current_user),
    ):
        del current_user
        tenant_id = require_tenant_id()
        if not new_sales_allowed(db, tenant_id):
            raise HTTPException(
                status_code=status.HTTP_402_PAYMENT_REQUIRED,
                detail={
                    "code": "DELINQUENCY_RESTRICTED",
                    "category": "delinquency_restricted",
                    "scope": scope,
                    "message": (
                        "Recurso temporariamente restringido por fatura KÔMA vencida além da tolerância contratual. "
                        "Regularize em Meu Plano para liberar imediatamente."
                    ),
                    "preserved": (
                        "Pedidos já recebidos, preparo, recebimentos, fechamento de caixa, "
                        "histórico, exportação e acesso à assinatura continuam disponíveis."
                    ),
                },
            )

    return _checker
