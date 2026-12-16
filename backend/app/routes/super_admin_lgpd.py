"""Controles operacionais de LGPD, acompanhamento de solicitações e resumo administrativo auditado."""

from __future__ import annotations

import datetime
import json
import os
from pathlib import Path as FilePath
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Path, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import func

from ..database import SessionLocal, tenant_session_scope
from ..legal_config import LEGAL_VERSION, get_legal_provider_identity, get_pj_transition_readiness
from ..models import Cliente, Lancamento, Restaurante, SuperAdminAuditLog
from ..services.super_admin_rbac import has_super_admin_permission, require_super_admin_permission
from .super_admin import _discover_restaurant_ids
from .super_admin_contracts import _list_acceptances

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


def _build_controls_status(
    *,
    tenant_count: int,
    audit_count: int,
    acceptances_count: int,
    order_chat_days: int,
    provider_kind: str,
    legal_version: str,
) -> dict[str, list[dict[str, str]]]:
    proven: list[dict[str, str]] = [
        {
            "id": "rls_isolation",
            "label": "Isolamento multitenant via tenant_session_scope e RLS",
            "evidence": f"{tenant_count} estabelecimento(s) sob escopo isolado",
        },
        {
            "id": "immutable_audit",
            "label": "Auditoria administrativa imutável (SuperAdminAuditLog)",
            "evidence": f"{audit_count} registro(s) auditáveis acumulados",
        },
        {
            "id": "chat_retention",
            "label": f"Expurgo automático de chat de pedidos ({order_chat_days} dias)",
            "evidence": "order_chat_retention.py / ORDER_CHAT_RETENTION_DAYS",
        },
        {
            "id": "image_grace",
            "label": "Retenção de imagens órfãs (7 dias)",
            "evidence": "product_image_lifecycle.py",
        },
        {
            "id": "contract_snapshots",
            "label": f"Evidência append-only de aceites contratuais (v{legal_version})",
            "evidence": f"{acceptances_count} aceite(s) preservados em ContractAcceptance",
        },
    ]
    pending: list[dict[str, str]] = [
        {
            "id": "simples_nacional",
            "label": "Deferimento Simples Nacional (Proc. 13031.566402/2026-02)",
            "evidence": "Em triagem na RFB (não deferido)",
        },
        {
            "id": "dpa_archive",
            "label": "Arquivamento formal de DPAs assinados por fornecedor",
            "evidence": "Mapeado no ROPA v1",
        },
        {
            "id": "full_subject_erasure",
            "label": "Fluxo automatizado de eliminação completa por titular consumidor",
            "evidence": "Atendimento manual auditado no canal oficial",
        },
    ]
    if provider_kind == "cnpj":
        proven.append({
            "id": "provider_pj",
            "label": "Prestador empresarial (CNPJ) ativo no runtime",
            "evidence": f"taxIdKind=cnpj (v{legal_version})",
        })
    else:
        pending.insert(0, {
            "id": "provider_pj",
            "label": "Conversão Asaas PJ, nova chave Pix e ativação do prestador CNPJ",
            "evidence": f"taxIdKind={provider_kind} preservado (v{legal_version})",
        })
    return {"proven": proven, "pending": pending}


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


class LgpdRequestStatusPayload(BaseModel):
    status: Literal["in_review", "completed", "rejected"]
    note: str = Field(min_length=3, max_length=500)

    model_config = ConfigDict(extra="forbid")

    @field_validator("note")
    @classmethod
    def _clean_note(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) < 3:
            raise ValueError("note deve ter ao menos 3 caracteres úteis")
        return cleaned


def _admin_actor(admin: dict[str, Any]) -> str:
    return str(
        admin.get("email")
        or admin.get("user")
        or admin.get("username")
        or admin.get("sub")
        or "super_admin"
    )


@router.get("/overview")
def get_lgpd_overview(
    admin: dict[str, Any] = Depends(require_super_admin_permission("lgpd:read")),
) -> dict[str, Any]:
    db = SessionLocal()
    try:
        tenant_ids = _discover_restaurant_ids(db)
        tenant_count = len(tenant_ids)
        audit_count = 0
        request_rows: list[SuperAdminAuditLog] = []
        status_rows: list[SuperAdminAuditLog] = []
        export_rows: list[SuperAdminAuditLog] = []

        for tid in tenant_ids:
            with tenant_session_scope(db, tid):
                audit_count += int(
                    db.query(func.count(SuperAdminAuditLog.id))
                    .filter(SuperAdminAuditLog.restaurante_id == tid)
                    .scalar()
                    or 0
                )
                request_rows.extend(
                    db.query(SuperAdminAuditLog)
                    .filter(
                        SuperAdminAuditLog.restaurante_id == tid,
                        SuperAdminAuditLog.action == "lgpd_subject_request",
                    )
                    .order_by(SuperAdminAuditLog.created_at.desc(), SuperAdminAuditLog.id.desc())
                    .limit(25)
                    .all()
                )
                status_rows.extend(
                    db.query(SuperAdminAuditLog)
                    .filter(
                        SuperAdminAuditLog.restaurante_id == tid,
                        SuperAdminAuditLog.action == "lgpd_subject_request_status",
                    )
                    .order_by(SuperAdminAuditLog.created_at.asc(), SuperAdminAuditLog.id.asc())
                    .all()
                )
                export_rows.extend(
                    db.query(SuperAdminAuditLog)
                    .filter(
                        SuperAdminAuditLog.restaurante_id == tid,
                        SuperAdminAuditLog.action == "lgpd_tenant_export",
                    )
                    .order_by(SuperAdminAuditLog.created_at.desc(), SuperAdminAuditLog.id.desc())
                    .limit(10)
                    .all()
                )

        request_rows.sort(
            key=lambda r: (r.created_at or datetime.datetime.min.replace(tzinfo=datetime.timezone.utc), r.id),
            reverse=True,
        )
        request_rows = request_rows[:25]
        export_rows.sort(
            key=lambda r: (r.created_at or datetime.datetime.min.replace(tzinfo=datetime.timezone.utc), r.id),
            reverse=True,
        )
        export_rows = export_rows[:10]
        status_rows.sort(
            key=lambda r: (r.created_at or datetime.datetime.min.replace(tzinfo=datetime.timezone.utc), r.id),
        )

        acceptances_count = len(_list_acceptances(db, 200))
        order_chat_days = int(os.getenv("ORDER_CHAT_RETENTION_DAYS", "30"))
        try:
            provider_kind = get_legal_provider_identity().tax_id_kind
        except RuntimeError:
            provider_kind = "unconfigured"

        latest_status_by_id: dict[int, tuple[str, str | None]] = {}
        history_count_by_id: dict[int, int] = {}
        for srow in status_rows:
            data = srow.after_data if isinstance(srow.after_data, dict) else {}
            req_id = data.get("requestId")
            if isinstance(req_id, int):
                latest_status_by_id[req_id] = (
                    str(data.get("status") or "registered"),
                    srow.created_at.isoformat() if srow.created_at else None,
                )
                history_count_by_id[req_id] = history_count_by_id.get(req_id, 1) + 1

        return {
            "legalVersion": LEGAL_VERSION,
            "permissions": {
                "manageRequests": has_super_admin_permission(admin, "lgpd:manage"),
                "exportSummary": has_super_admin_permission(admin, "lgpd:export"),
            },
            "isolation": {
                "rlsScopedRuntime": True,
                "activeTenants": tenant_count,
            },
            "retentionPolicies": {
                "orderChatDays": order_chat_days,
                "productImageGraceDays": 7,
                "contractEvidenceYears": 5,
            },
            "controlsStatus": _build_controls_status(
                tenant_count=tenant_count,
                audit_count=audit_count,
                acceptances_count=acceptances_count,
                order_chat_days=order_chat_days,
                provider_kind=provider_kind,
                legal_version=LEGAL_VERSION,
            ),
            "suppliersDpa": list(_SUPPLIERS_DPA),
            "recentRequests": [
                {
                    "id": row.id,
                    "tenantId": row.restaurante_id,
                    "actor": row.actor,
                    "action": row.action,
                    "reason": row.reason,
                    "status": latest_status_by_id.get(row.id, ("registered", None))[0],
                    "updatedAt": latest_status_by_id.get(row.id, (None, None))[1]
                    or (row.created_at.isoformat() if row.created_at else None),
                    "historyCount": history_count_by_id.get(row.id, 1),
                    "details": row.after_data,
                    "createdAt": row.created_at.isoformat() if row.created_at else None,
                }
                for row in request_rows
            ],
            "recentExports": [
                {
                    "id": row.id,
                    "tenantId": row.restaurante_id,
                    "actor": row.actor,
                    "details": row.after_data,
                    "createdAt": row.created_at.isoformat() if row.created_at else None,
                }
                for row in export_rows
            ],
        }
    finally:
        db.close()


def _load_candidate_manifest_summary() -> dict[str, Any] | None:
    manifest_path = FilePath(__file__).resolve().parents[3] / "docs" / "legal" / "candidates" / "v3.9" / "manifest.json"
    if not manifest_path.is_file():
        return None
    try:
        raw = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return {
        "candidateRevision": raw.get("candidateRevision"),
        "targetLegalVersion": raw.get("targetLegalVersion"),
        "status": raw.get("status"),
        "publishable": bool(raw.get("publishable", False)),
        "activationAllowed": bool(raw.get("activationAllowed", False)),
        "unresolvedFieldsCount": len(raw.get("unresolvedFields") or []),
        "unresolvedFields": list(raw.get("unresolvedFields") or []),
        "gates": list(raw.get("gates") or []),
    }


@router.get("/pj-readiness")
def get_lgpd_pj_readiness(
    admin: dict[str, Any] = Depends(require_super_admin_permission("lgpd:read")),
) -> dict[str, Any]:
    """Read-only PF->PJ transition readiness and blocker separation (third-party vs technical)."""
    del admin
    readiness = get_pj_transition_readiness()
    return {
        **readiness,
        "candidateManifest": _load_candidate_manifest_summary(),
    }


@router.post("/requests", status_code=status.HTTP_201_CREATED)
def register_lgpd_subject_request(
    payload: LgpdSubjectRequestPayload,
    admin: dict[str, Any] = Depends(require_super_admin_permission("lgpd:manage")),
) -> dict[str, Any]:
    db = SessionLocal()
    try:
        if payload.tenant_id not in _discover_restaurant_ids(db):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Restaurante não encontrado.")
        with tenant_session_scope(db, payload.tenant_id):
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
                "actor": entry.actor,
                "status": "registered",
                "details": entry.after_data,
                "createdAt": entry.created_at.isoformat() if entry.created_at else None,
            }
    finally:
        db.close()


def _load_candidate_manifest_summary() -> dict[str, Any] | None:
    manifest_path = FilePath(__file__).resolve().parents[3] / "docs" / "legal" / "candidates" / "v3.9" / "manifest.json"
    if not manifest_path.is_file():
        return None
    try:
        raw = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return {
        "candidateRevision": raw.get("candidateRevision"),
        "targetLegalVersion": raw.get("targetLegalVersion"),
        "status": raw.get("status"),
        "publishable": bool(raw.get("publishable", False)),
        "activationAllowed": bool(raw.get("activationAllowed", False)),
        "unresolvedFieldsCount": len(raw.get("unresolvedFields") or []),
        "unresolvedFields": list(raw.get("unresolvedFields") or []),
        "gates": list(raw.get("gates") or []),
    }


@router.get("/pj-readiness")
def get_lgpd_pj_readiness(
    admin: dict[str, Any] = Depends(require_super_admin_permission("lgpd:read")),
) -> dict[str, Any]:
    """Read-only PF->PJ transition readiness and blocker separation (third-party vs technical)."""
    del admin
    readiness = get_pj_transition_readiness()
    return {
        **readiness,
        "candidateManifest": _load_candidate_manifest_summary(),
    }


@router.patch("/requests/{request_id}")
def update_lgpd_subject_request_status(
    payload: LgpdRequestStatusPayload,
    request_id: int = Path(..., gt=0),
    admin: dict[str, Any] = Depends(require_super_admin_permission("lgpd:manage")),
) -> dict[str, Any]:
    db = SessionLocal()
    try:
        for tid in _discover_restaurant_ids(db):
            with tenant_session_scope(db, tid):
                orig = (
                    db.query(SuperAdminAuditLog)
                    .filter(
                        SuperAdminAuditLog.restaurante_id == tid,
                        SuperAdminAuditLog.id == request_id,
                        SuperAdminAuditLog.action == "lgpd_subject_request",
                    )
                    .first()
                )
                if orig:
                    update_log = SuperAdminAuditLog(
                        restaurante_id=orig.restaurante_id,
                        actor=_admin_actor(admin),
                        action="lgpd_subject_request_status",
                        reason=payload.note,
                        after_data={"requestId": request_id, "status": payload.status},
                    )
                    db.add(update_log)
                    db.commit()
                    db.refresh(update_log)
                    return {
                        "requestId": request_id,
                        "tenantId": orig.restaurante_id,
                        "status": payload.status,
                        "updatedAt": update_log.created_at.isoformat() if update_log.created_at else None,
                    }
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Solicitação LGPD não encontrada.")
    finally:
        db.close()


def _load_candidate_manifest_summary() -> dict[str, Any] | None:
    manifest_path = FilePath(__file__).resolve().parents[3] / "docs" / "legal" / "candidates" / "v3.9" / "manifest.json"
    if not manifest_path.is_file():
        return None
    try:
        raw = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return {
        "candidateRevision": raw.get("candidateRevision"),
        "targetLegalVersion": raw.get("targetLegalVersion"),
        "status": raw.get("status"),
        "publishable": bool(raw.get("publishable", False)),
        "activationAllowed": bool(raw.get("activationAllowed", False)),
        "unresolvedFieldsCount": len(raw.get("unresolvedFields") or []),
        "unresolvedFields": list(raw.get("unresolvedFields") or []),
        "gates": list(raw.get("gates") or []),
    }


@router.get("/pj-readiness")
def get_lgpd_pj_readiness(
    admin: dict[str, Any] = Depends(require_super_admin_permission("lgpd:read")),
) -> dict[str, Any]:
    """Read-only PF->PJ transition readiness and blocker separation (third-party vs technical)."""
    del admin
    readiness = get_pj_transition_readiness()
    return {
        **readiness,
        "candidateManifest": _load_candidate_manifest_summary(),
    }


@router.get("/export/{tenant_id}")
def export_tenant_lgpd_package(
    tenant_id: int = Path(..., gt=0),
    admin: dict[str, Any] = Depends(require_super_admin_permission("lgpd:export")),
) -> dict[str, Any]:
    db = SessionLocal()
    try:
        if tenant_id not in _discover_restaurant_ids(db):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Restaurante não encontrado.")
        all_acceptances = _list_acceptances(db, 200)
        tenant_acceptances = [
            item for item in all_acceptances if item.get("linkedRestaurantId") == str(tenant_id)
        ][:20]

        with tenant_session_scope(db, tenant_id):
            tenant = db.query(Restaurante).filter(Restaurante.id == tenant_id).first()
            if not tenant:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Restaurante não encontrado.")
            customers_count = int(db.query(func.count(Cliente.id)).filter(Cliente.restaurante_id == tenant_id).scalar() or 0)
            orders_count = int(db.query(func.count(Lancamento.id)).filter(Lancamento.restaurante_id == tenant_id).scalar() or 0)

            audit = SuperAdminAuditLog(
                restaurante_id=tenant_id,
                actor=_admin_actor(admin),
                action="lgpd_tenant_export",
                reason="Resumo administrativo LGPD via Super Admin (não é dump integral do titular)",
                after_data={
                    "exportScope": "partial_administrative_summary",
                    "customersCount": customers_count,
                    "ordersCount": orders_count,
                    "acceptancesCount": len(tenant_acceptances),
                },
            )
            db.add(audit)
            db.commit()

            return {
                "exportedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                "exportScope": "partial_administrative_summary",
                "isCompleteDataSubjectDump": False,
                "scopeNote": (
                    "Resumo administrativo parcial (dados cadastrais do estabelecimento, "
                    "aceites contratuais vinculados e contagens operacionais). Não constitui "
                    "exportação integral de dados pessoais de consumidores."
                ),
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
                        "id": acc.get("acceptanceId"),
                        "protocol": acc.get("protocol"),
                        "legalVersion": acc.get("legalVersion"),
                        "plan": acc.get("plan"),
                        "billingCycle": acc.get("billingCycle"),
                        "acceptedAt": acc.get("acceptedAt"),
                    }
                    for acc in tenant_acceptances
                ],
            }
    finally:
        db.close()


def _load_candidate_manifest_summary() -> dict[str, Any] | None:
    manifest_path = FilePath(__file__).resolve().parents[3] / "docs" / "legal" / "candidates" / "v3.9" / "manifest.json"
    if not manifest_path.is_file():
        return None
    try:
        raw = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return {
        "candidateRevision": raw.get("candidateRevision"),
        "targetLegalVersion": raw.get("targetLegalVersion"),
        "status": raw.get("status"),
        "publishable": bool(raw.get("publishable", False)),
        "activationAllowed": bool(raw.get("activationAllowed", False)),
        "unresolvedFieldsCount": len(raw.get("unresolvedFields") or []),
        "unresolvedFields": list(raw.get("unresolvedFields") or []),
        "gates": list(raw.get("gates") or []),
    }


@router.get("/pj-readiness")
def get_lgpd_pj_readiness(
    admin: dict[str, Any] = Depends(require_super_admin_permission("lgpd:read")),
) -> dict[str, Any]:
    """Read-only PF->PJ transition readiness and blocker separation (third-party vs technical)."""
    del admin
    readiness = get_pj_transition_readiness()
    return {
        **readiness,
        "candidateManifest": _load_candidate_manifest_summary(),
    }
