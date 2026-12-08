"""Controles operacionais de LGPD, solicitações de titulares e exportação auditada no Super Admin."""

from __future__ import annotations

import datetime
import os
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Path, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import func

from ..contract_models import ContractAcceptance, RestaurantContractAcceptance
from ..database import SessionLocal, tenant_session_scope
from ..legal_config import LEGAL_VERSION
from ..models import Cliente, Lancamento, Restaurante, SuperAdminAuditLog
from ..services.super_admin_rbac import require_super_admin_permission

router = APIRouter(prefix="/lgpd", tags=["SuperAdminLGPD"])

_SUPPLIERS_DPA: tuple[dict[str, str], ...] = (
    {
        "supplier": "Railway",
        "purpose": "Hospedagem API/Workers e Redis/PostgreSQL",
        "role": "Operador",
        "region": "EUA",
        "transferMechanism": "Cláusulas contratuais / Res. CD/ANPD nº 19/2024",
    },
    {
        "supplier": "Supabase",
        "purpose": "Banco de dados PostgreSQL e Storage",
        "role": "Operador",
        "region": "us-west-2 (EUA)",
        "transferMechanism": "DPA / Res. CD/ANPD nº 19/2024",
    },
    {
        "supplier": "Cloudflare",
        "purpose": "CDN, DNS e hospedagem estática (Pages)",
        "role": "Operador",
        "region": "Global",
        "transferMechanism": "DPA / Res. CD/ANPD nº 19/2024",
    },
    {
        "supplier": "Asaas",
        "purpose": "Cobrança de assinaturas SaaS (KÔMA)",
        "role": "Controlador independente / Operador conforme finalidade",
        "region": "Brasil",
        "transferMechanism": "Não aplicável (operação nacional)",
    },
    {
        "supplier": "Mercado Pago / PagBank",
        "purpose": "Pagamentos online por restaurante conectado",
        "role": "Controlador independente (KYC/liquidação)",
        "region": "América Latina / Brasil",
        "transferMechanism": "Contrato próprio do estabelecimento",
    },
    {
        "supplier": "PostHog / Resend / Evolution",
        "purpose": "Telemetria sanitizada, e-mail transacional e mensageria",
        "role": "Operador",
        "region": "EUA / Railway",
        "transferMechanism": "Minimização de PII / Res. CD/ANPD nº 19/2024",
    },
)


class LgpdSubjectRequestPayload(BaseModel):
    tenant_id: int = Field(gt=0)
    request_type: Literal["access", "export", "correction", "deletion", "revocation"]
    subject_type: Literal["owner", "consumer", "staff"]
    reason: str = Field(min_length=5, max_length=500)

    model_config = ConfigDict(extra="forbid")

    @field_validator("reason")
    @classmethod
    def _clean_reason(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) < 5:
            raise ValueError("reason deve ter ao menos 5 caracteres úteis")
        return cleaned


def _admin_actor(admin: dict[str, Any]) -> str:
    return str(admin.get("email") or admin.get("username") or admin.get("sub") or "super_admin")


@router.get("/overview")
def get_lgpd_overview(
    admin: dict[str, Any] = Depends(require_super_admin_permission("audit:read")),
) -> dict[str, Any]:
    del admin
    db = SessionLocal()
    try:
        tenant_count = int(db.query(func.count(Restaurante.id)).scalar() or 0)
        recent_rows = (
            db.query(SuperAdminAuditLog)
            .filter(SuperAdminAuditLog.action.in_(("lgpd_subject_request", "lgpd_tenant_export")))
            .order_by(SuperAdminAuditLog.created_at.desc(), SuperAdminAuditLog.id.desc())
            .limit(25)
            .all()
        )
        return {
            "legalVersion": LEGAL_VERSION,
            "isolation": {
                "rlsScopedRuntime": True,
                "activeTenants": tenant_count,
            },
            "retentionPolicies": {
                "orderChatDays": int(os.getenv("ORDER_CHAT_RETENTION_DAYS", "30")),
                "productImageGraceDays": 7,
                "contractEvidenceYears": 5,
            },
            "suppliersDpa": list(_SUPPLIERS_DPA),
            "recentRequests": [
                {
                    "id": row.id,
                    "tenantId": row.restaurante_id,
                    "actor": row.actor,
                    "action": row.action,
                    "reason": row.reason,
                    "details": row.after_data,
                    "createdAt": row.created_at.isoformat() if row.created_at else None,
                }
                for row in recent_rows
            ],
        }
    finally:
        db.close()


@router.post("/requests", status_code=status.HTTP_201_CREATED)
def register_lgpd_subject_request(
    payload: LgpdSubjectRequestPayload,
    admin: dict[str, Any] = Depends(require_super_admin_permission("tenants:manage")),
) -> dict[str, Any]:
    db = SessionLocal()
    try:
        tenant = db.query(Restaurante).filter(Restaurante.id == payload.tenant_id).first()
        if not tenant:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Restaurante não encontrado.")
        entry = SuperAdminAuditLog(
            restaurante_id=payload.tenant_id,
            actor=_admin_actor(admin),
            action="lgpd_subject_request",
            reason=payload.reason,
            after_data={
                "requestType": payload.request_type,
                "subjectType": payload.subject_type,
                "status": "registered",
            },
        )
        db.add(entry)
        db.commit()
        db.refresh(entry)
        return {
            "id": entry.id,
            "tenantId": entry.restaurante_id,
            "action": entry.action,
            "details": entry.after_data,
            "createdAt": entry.created_at.isoformat() if entry.created_at else None,
        }
    finally:
        db.close()


@router.get("/export/{tenant_id}")
def export_tenant_lgpd_package(
    tenant_id: int = Path(..., gt=0),
    admin: dict[str, Any] = Depends(require_super_admin_permission("audit:read")),
) -> dict[str, Any]:
    db = SessionLocal()
    try:
        tenant = db.query(Restaurante).filter(Restaurante.id == tenant_id).first()
        if not tenant:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Restaurante não encontrado.")
        with tenant_session_scope(db, tenant_id):
            acceptances = (
                db.query(ContractAcceptance)
                .join(
                    RestaurantContractAcceptance,
                    RestaurantContractAcceptance.acceptance_id == ContractAcceptance.id,
                )
                .filter(RestaurantContractAcceptance.restaurante_id == tenant_id)
                .order_by(ContractAcceptance.accepted_at.desc())
                .limit(20)
                .all()
            )
            customers_count = int(db.query(func.count(Cliente.id)).filter(Cliente.restaurante_id == tenant_id).scalar() or 0)
            orders_count = int(db.query(func.count(Lancamento.id)).filter(Lancamento.restaurante_id == tenant_id).scalar() or 0)

            audit = SuperAdminAuditLog(
                restaurante_id=tenant_id,
                actor=_admin_actor(admin),
                action="lgpd_tenant_export",
                reason="Exportação LGPD art. 18 via Super Admin",
                after_data={"customersCount": customers_count, "ordersCount": orders_count},
            )
            db.add(audit)
            db.commit()

            return {
                "exportedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                "tenant": {
                    "id": tenant.id,
                    "nome": tenant.nome,
                    "slug": tenant.slug,
                    "status": getattr(tenant, "status", None),
                },
                "counts": {
                    "customers": customers_count,
                    "orders": orders_count,
                },
                "legalAcceptances": [
                    {
                        "id": acc.id,
                        "protocol": acc.protocol,
                        "legalVersion": acc.legal_version,
                        "plan": acc.plan,
                        "billingCycle": acc.billing_cycle,
                        "acceptedAt": acc.accepted_at.isoformat() if acc.accepted_at else None,
                        "termsHash": acc.terms_hash,
                    }
                    for acc in acceptances
                ],
            }
    finally:
        db.close()
