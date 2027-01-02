from __future__ import annotations
from ..services.super_admin_rbac import require_super_admin_permission

import datetime
import hashlib
import logging
import re
import secrets
import uuid
from decimal import Decimal
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from ..config import settings
from ..contract_models import ContractAcceptance, ContractInvite, RestaurantContractAcceptance
from ..database import SessionLocal, tenant_session_scope
from ..models import Restaurante, SuperAdminAuditLog
from ..saas_billing_models import SaaSBillingSetup, SaaSPlanChange, SaaSSubscription
from ..services.billing_service import (
    contract_fixed_billing_required,
    get_billing_setup,
    is_billing_enforcement_enabled,
    is_billing_ready,
)
from .super_admin import get_current_admin
from .super_admin_onboarding import DEFAULT_TRIAL_DAYS


logger = logging.getLogger("koma.super_admin.contracts")
router = APIRouter(prefix="/contracts", tags=["SuperAdmin Contracts"])
_PROTOCOL_RE = re.compile(r"^KOMA-CTR-\d{8}-[A-F0-9]{12}$")


class ContractLinkRequest(BaseModel):
    restaurant_id: int = Field(gt=0)
    protocol: str = Field(min_length=20, max_length=64)
    reason: str = Field(min_length=3, max_length=1000)
    payment_method_type: str | None = Field(default=None, max_length=32)

    model_config = ConfigDict(extra="forbid")

    @field_validator("protocol")
    @classmethod
    def normalize_protocol(cls, value: str) -> str:
        normalized = value.strip().upper()
        if not _PROTOCOL_RE.fullmatch(normalized):
            raise ValueError("Protocolo contratual inválido")
        return normalized

    @field_validator("payment_method_type")
    @classmethod
    def validate_payment_method_type(cls, value: str | None) -> str | None:
        if value is None:
            return None
        from ..services.saas_billing_policy import is_checkout_payment_method
        normalized = value.strip().lower()
        if not is_checkout_payment_method(normalized):
            raise ValueError("Forma de pagamento inválida para contratação")
        return normalized


class ContractActivationRequest(BaseModel):
    reason: str = Field(
        default="Ativação de contratação eletrônica pelo Super Admin",
        min_length=3,
        max_length=1000,
    )
    restaurant_id: int | None = Field(default=None, ge=1, le=2_147_483_647)
    payment_method_type: str | None = Field(default=None, max_length=32)

    model_config = ConfigDict(extra="forbid")

    @field_validator("payment_method_type")
    @classmethod
    def validate_payment_method_type(cls, value: str | None) -> str | None:
        if value is None:
            return None
        from ..services.saas_billing_policy import is_checkout_payment_method
        normalized = value.strip().lower()
        if not is_checkout_payment_method(normalized):
            raise ValueError("Forma de pagamento inválida para contratação")
        return normalized


class ContractInviteCreateRequest(BaseModel):
    restaurant_id: int = Field(gt=0)
    billing_cycle: str = Field(default="mensal", min_length=5, max_length=16)
    expires_hours: int = Field(default=72, ge=1, le=168)
    payment_method_type: Literal["pix"] | None = None
    auto_release_on_accept: bool = False
    reason: str = Field(
        default="Envio de link único para aceite contratual pelo lojista",
        min_length=3,
        max_length=1000,
    )

    model_config = ConfigDict(extra="forbid")

    @field_validator("billing_cycle")
    @classmethod
    def normalize_billing_cycle(cls, value: str) -> str:
        normalized = value.strip().lower()
        if normalized not in {"mensal", "anual"}:
            raise ValueError("Ciclo de cobrança inválido")
        return normalized


def _decimal_text(value: Any, quantum: str) -> str | None:
    if value is None:
        return None
    return f"{Decimal(str(value)).quantize(Decimal(quantum)):f}"


def _datetime_text(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, datetime.datetime):
        return value.isoformat()
    return str(value)


def _normalize_protocol_path(protocol: str) -> str:
    normalized = protocol.strip().upper()
    if not _PROTOCOL_RE.fullmatch(normalized):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Protocolo contratual inválido.",
        )
    return normalized


def _plan_change_owner(db, acceptance_id: str) -> int | None:
    normalized = str(acceptance_id or "").strip()
    if not normalized:
        return None
    if _is_postgresql_dialect(db):
        owner = db.execute(
            text(
                "SELECT koma_internal.plan_change_owner_for_acceptance(:acceptance_id)"
            ),
            {"acceptance_id": normalized},
        ).scalar_one_or_none()
        return int(owner) if owner is not None else None

    SaaSPlanChange.__table__.create(db.get_bind(), checkfirst=True)
    owner_row = (
        db.query(SaaSPlanChange.restaurante_id)
        .filter(SaaSPlanChange.acceptance_id == normalized)
        .one_or_none()
    )
    return int(owner_row[0]) if owner_row is not None else None


def _admin_inbox_item(row: dict[str, Any]) -> dict[str, Any]:
    linked_restaurante_id = row.get("linked_restaurante_id")
    plan_change_restaurante_id = row.get("plan_change_restaurante_id")
    if plan_change_restaurante_id is not None:
        operational_status = (
            "PLAN_CHANGE_APPLIED"
            if linked_restaurante_id is not None
            else "PLAN_CHANGE_PENDING"
        )
    else:
        operational_status = (
            "ACTIVATED"
            if linked_restaurante_id is not None
            else "SIGNED_PENDING_ACTIVATION"
        )
    billing_status = str(row.get("billing_status") or "pending").strip().lower()
    billing_provider = row.get("billing_provider")
    payment_method_type = row.get("payment_method_type")
    billing_amount = row.get("billing_amount")
    fixed_billing_required = True
    if billing_amount is not None:
        try:
            fixed_billing_required = Decimal(str(billing_amount)) > 0
        except Exception:
            fixed_billing_required = True
    effective_billing_status = (
        billing_status if fixed_billing_required else "not_required"
    )
    enforcement_enabled = is_billing_enforcement_enabled()
    is_ready = (billing_status == "ready") or not fixed_billing_required
    activation_eligible = (
        linked_restaurante_id is None
        and plan_change_restaurante_id is None
        and is_ready
    )
    return {
        "acceptanceId": str(row["acceptance_id"]),
        "protocol": str(row["protocol"]),
        "status": operational_status,
        "billingStatus": effective_billing_status,
        "billingProvider": str(billing_provider) if billing_provider else None,
        "paymentMethodType": str(payment_method_type) if payment_method_type else None,
        "billingEnforcementEnabled": enforcement_enabled,
        "activationEligible": activation_eligible,
        "contractPurpose": (
            "plan_change" if plan_change_restaurante_id is not None else "new_subscription"
        ),
        "planChangeRestaurantId": (
            str(plan_change_restaurante_id)
            if plan_change_restaurante_id is not None
            else None
        ),
        "acceptedAt": _datetime_text(row.get("accepted_at")),
        "restaurantName": str(row.get("restaurant_name") or ""),
        "contractingPartyName": str(row.get("contracting_party_name") or ""),
        "contractingPartyTaxIdLast4": str(
            row.get("contracting_party_tax_id_last4") or ""
        ),
        "representativeName": str(row.get("representative_name") or ""),
        "representativeTaxIdLast4": str(
            row.get("representative_tax_id_last4") or ""
        ),
        "representativeRole": str(row.get("representative_role") or ""),
        "email": str(row.get("email") or ""),
        "phone": str(row.get("phone") or ""),
        "plan": str(row.get("plan") or ""),
        "billingCycle": str(row.get("billing_cycle") or ""),
        "fixedMonthlyPrice": _decimal_text(row.get("fixed_monthly_price"), "0.01"),
        "billingAmount": _decimal_text(row.get("billing_amount"), "0.01"),
        "annualMonthlyEquivalent": _decimal_text(
            row.get("annual_monthly_equivalent"), "0.01"
        ),
        "marketplaceRate": _decimal_text(row.get("marketplace_rate"), "0.000001"),
        "legalVersion": str(row.get("legal_version") or ""),
        "documentHashes": {
            "terms": str(row.get("terms_hash") or ""),
            "commercial": str(row.get("commercial_hash") or ""),
            "dpa": str(row.get("dpa_hash") or ""),
            "privacy": str(row.get("privacy_hash") or ""),
        },
        "linkedRestaurantId": (
            str(linked_restaurante_id) if linked_restaurante_id is not None else None
        ),
        "linkedAt": _datetime_text(row.get("linked_at")),
    }


def _ensure_sqlite_billing_tables(db) -> None:
    bind = db.get_bind()
    if bind.dialect.name != "postgresql":
        SaaSBillingSetup.__table__.create(bind, checkfirst=True)
        SaaSSubscription.__table__.create(bind, checkfirst=True)
        SaaSPlanChange.__table__.create(bind, checkfirst=True)


def _list_acceptances(db, limit: int) -> list[dict[str, Any]]:
    if _is_postgresql_dialect(db):
        rows = db.execute(
            text(
                "SELECT * FROM koma_internal.list_contract_acceptances_for_admin(:limit)"
            ),
            {"limit": limit},
        ).mappings().all()
        result: list[dict[str, Any]] = []
        for row in rows:
            item = dict(row)
            item["plan_change_restaurante_id"] = _plan_change_owner(
                db,
                str(item.get("acceptance_id") or ""),
            )
            result.append(_admin_inbox_item(item))
        return result

    _ensure_sqlite_billing_tables(db)
    rows = (
        db.query(ContractAcceptance, RestaurantContractAcceptance, SaaSBillingSetup)
        .outerjoin(
            RestaurantContractAcceptance,
            RestaurantContractAcceptance.acceptance_id == ContractAcceptance.id,
        )
        .outerjoin(
            SaaSBillingSetup,
            SaaSBillingSetup.protocol == ContractAcceptance.protocol,
        )
        .order_by(ContractAcceptance.accepted_at.desc())
        .limit(limit)
        .all()
    )
    result: list[dict[str, Any]] = []
    for acceptance, link, billing in rows:
        result.append(
            _admin_inbox_item(
                {
                    "acceptance_id": acceptance.id,
                    "protocol": acceptance.protocol,
                    "accepted_at": acceptance.accepted_at,
                    "restaurant_name": acceptance.restaurant_name,
                    "contracting_party_name": acceptance.contracting_party_name,
                    "contracting_party_tax_id_last4": acceptance.contracting_party_tax_id_last4,
                    "representative_name": acceptance.representative_name,
                    "representative_tax_id_last4": acceptance.representative_tax_id_last4,
                    "representative_role": acceptance.representative_role,
                    "email": acceptance.email,
                    "phone": acceptance.phone,
                    "plan": acceptance.plan,
                    "billing_cycle": acceptance.billing_cycle,
                    "fixed_monthly_price": acceptance.fixed_monthly_price,
                    "billing_amount": acceptance.billing_amount,
                    "annual_monthly_equivalent": acceptance.annual_monthly_equivalent,
                    "marketplace_rate": acceptance.marketplace_rate,
                    "legal_version": acceptance.legal_version,
                    "terms_hash": acceptance.terms_hash,
                    "commercial_hash": acceptance.commercial_hash,
                    "dpa_hash": acceptance.dpa_hash,
                    "privacy_hash": acceptance.privacy_hash,
                    "linked_restaurante_id": link.restaurante_id if link else None,
                    "linked_at": link.linked_at if link else None,
                    "billing_status": billing.status if billing else "pending",
                    "billing_provider": billing.provider if billing else None,
                    "payment_method_type": billing.payment_method_type if billing else None,
                    "plan_change_restaurante_id": _plan_change_owner(
                        db,
                        str(acceptance.id),
                    ),
                }
            )
        )
    return result


def _resolve_acceptance(db, protocol: str) -> dict[str, Any] | None:
    if _is_postgresql_dialect(db):
        row = db.execute(
            text(
                "SELECT * FROM koma_internal.resolve_contract_acceptance_for_link(:protocol)"
            ),
            {"protocol": protocol},
        ).mappings().one_or_none()
        if not row:
            return None
        res = dict(row)
        billing = get_billing_setup(db, protocol)
        if billing:
            res["billing_status"] = billing.status
            res["billing_provider"] = billing.provider
            res["payment_method_type"] = billing.payment_method_type
        else:
            res["billing_status"] = "pending"
            res["billing_provider"] = None
            res["payment_method_type"] = None
        from ..services.acceptance_trial_policy import pre_activation_policy
        res.update(pre_activation_policy(db,protocol) or {})
        return res

    _ensure_sqlite_billing_tables(db)
    row = (
        db.query(ContractAcceptance, SaaSBillingSetup)
        .outerjoin(
            SaaSBillingSetup,
            SaaSBillingSetup.protocol == ContractAcceptance.protocol,
        )
        .filter(ContractAcceptance.protocol == protocol)
        .one_or_none()
    )
    if row is None:
        return None
    acceptance, billing = row
    return {
        "acceptance_id": acceptance.id,
        "protocol": acceptance.protocol,
        "plan": acceptance.plan,
        "billing_cycle": acceptance.billing_cycle,
        "restaurant_name": acceptance.restaurant_name,
        "contracting_party_name": acceptance.contracting_party_name,
        "email": acceptance.email,
        "billing_status": billing.status if billing else "pending",
        "billing_provider": billing.provider if billing else None,
        "payment_method_type": billing.payment_method_type if billing else None,
        "legal_version": acceptance.legal_version,
        "accepted_at": acceptance.accepted_at,
    }


def _resolve_activation_acceptance(db, protocol: str) -> dict[str, Any] | None:
    if _is_postgresql_dialect(db):
        row = db.execute(
            text(
                "SELECT * FROM koma_internal.resolve_contract_acceptance_for_activation(:protocol)"
            ),
            {"protocol": protocol},
        ).mappings().one_or_none()
        if not row:
            return None
        res = dict(row)
        if "billing_status" not in res or not res["billing_status"]:
            billing = get_billing_setup(db, protocol)
            if billing:
                res["billing_status"] = billing.status
                res["billing_provider"] = billing.provider
                res["payment_method_type"] = billing.payment_method_type
            else:
                res["billing_status"] = "pending"
                res["billing_provider"] = None
                res["payment_method_type"] = None
        return res

    _ensure_sqlite_billing_tables(db)
    row = (
        db.query(ContractAcceptance, RestaurantContractAcceptance, SaaSBillingSetup)
        .outerjoin(
            RestaurantContractAcceptance,
            RestaurantContractAcceptance.acceptance_id == ContractAcceptance.id,
        )
        .outerjoin(
            SaaSBillingSetup,
            SaaSBillingSetup.protocol == ContractAcceptance.protocol,
        )
        .filter(ContractAcceptance.protocol == protocol)
        .one_or_none()
    )
    if row is None:
        return None
    acceptance, link, billing = row
    return {
        "acceptance_id": acceptance.id,
        "protocol": acceptance.protocol,
        "plan": acceptance.plan,
        "billing_cycle": acceptance.billing_cycle,
        "restaurant_name": acceptance.restaurant_name,
        "contracting_party_name": acceptance.contracting_party_name,
        "representative_name": acceptance.representative_name,
        "email": acceptance.email,
        "phone": acceptance.phone,
        "linked_restaurante_id": link.restaurante_id if link else None,
        "linked_at": link.linked_at if link else None,
        "billing_status": billing.status if billing else "pending",
        "billing_provider": billing.provider if billing else None,
        "payment_method_type": billing.payment_method_type if billing else None,
    }


def _activation_response(
    acceptance: dict[str, Any],
    tenant_id: int,
    *,
    slug: str | None = None,
    admin_id: str | None = None,
    trial_ends_at: datetime.datetime | None = None,
    idempotent: bool,
    credential_delivery: str = "pending_notification",
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "restaurantId": str(tenant_id),
        "protocol": str(acceptance["protocol"]),
        "plan": str(acceptance["plan"]),
        "billingCycle": str(acceptance["billing_cycle"]),
        "idempotent": idempotent,
        "credentialDelivery": credential_delivery,
        "message": (
            "Contratação já estava ativada."
            if idempotent
            else "Restaurante provisionado e contrato vinculado com sucesso."
        ),
    }
    if slug is not None:
        payload["subdomain"] = slug
    if admin_id is not None:
        payload["admin"] = {
            "id": admin_id,
            "email": str(acceptance.get("email") or ""),
            "status": "pendente_ativacao",
        }
    if trial_ends_at is not None:
        payload["trial"] = {
            "status": "active",
            "daysGranted": DEFAULT_TRIAL_DAYS,
            "endsAt": trial_ends_at.isoformat(),
        }
    if acceptance.get("billing_status"):
        payload["billingStatus"] = acceptance["billing_status"]
    if acceptance.get("billing_provider"):
        payload["billingProvider"] = acceptance["billing_provider"]
    if acceptance.get("payment_method_type"):
        payload["paymentMethodType"] = acceptance["payment_method_type"]
    return payload


@router.get("")
def list_contracts(
    status_filter: str = Query("all", alias="status"),
    limit: int = Query(100, ge=1, le=200),
    admin: dict[str, Any] = Depends(require_super_admin_permission("commercial:read")),
):
    normalized_status = status_filter.strip().lower()
    if normalized_status not in {"all", "pending", "activated"}:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Status inválido. Use all, pending ou activated.",
        )

    db = SessionLocal()
    try:
        items = _list_acceptances(db, limit)
        pending_count = sum(
            item["status"] == "SIGNED_PENDING_ACTIVATION" for item in items
        )
        if normalized_status == "pending":
            filtered = [
                item
                for item in items
                if item["status"] == "SIGNED_PENDING_ACTIVATION"
            ]
        elif normalized_status == "activated":
            filtered = [item for item in items if item["status"] == "ACTIVATED"]
        else:
            filtered = items

        return {
            "items": filtered,
            "pendingCount": pending_count,
            "total": len(items),
            "returned": len(filtered),
        }
    finally:
        db.close()


@router.get("/preview/{protocol}")
def preview_contract(
    protocol: str,
    admin: dict[str, Any] = Depends(require_super_admin_permission("commercial:read")),
):
    normalized = _normalize_protocol_path(protocol)

    db = SessionLocal()
    try:
        acceptance = _resolve_acceptance(db, normalized)
        if acceptance is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Aceite contratual não encontrado.",
            )
        if acceptance.get("cancelled"):
            raise HTTPException(409,"Contratação cancelada antes da ativação.")
        plan_change_owner = _plan_change_owner(
            db,
            str(acceptance["acceptance_id"]),
        )
        billing_status = str(acceptance.get("billing_status") or "pending").strip().lower()
        enforcement_enabled = is_billing_enforcement_enabled()
        is_ready = is_billing_ready(db, normalized)
        effective_billing_status = billing_status if not is_ready or billing_status == "ready" else "not_required"
        return {
            "protocol": acceptance["protocol"],
            "plan": acceptance["plan"],
            "billingCycle": acceptance["billing_cycle"],
            "restaurantName": acceptance["restaurant_name"],
            "contractingPartyName": acceptance["contracting_party_name"],
            "email": acceptance["email"],
            "billingStatus": effective_billing_status,
            "billingProvider": acceptance.get("billing_provider"),
            "paymentMethodType": acceptance.get("payment_method_type"),
            "billingEnforcementEnabled": enforcement_enabled,
            "activationEligible": (
                plan_change_owner is None and is_ready
            ),
            "contractPurpose": (
                "plan_change" if plan_change_owner is not None else "new_subscription"
            ),
            "planChangeRestaurantId": (
                str(plan_change_owner) if plan_change_owner is not None else None
            ),
        }
    finally:
        db.close()


@router.post("/{protocol}/activate")
def activate_contract(
    protocol: str,
    payload: ContractActivationRequest,
    admin: dict[str, Any] = Depends(require_super_admin_permission("commercial:manage")),
):
    normalized = _normalize_protocol_path(protocol)
    clean_reason = payload.reason.strip()
    db = SessionLocal()
    try:
        from ..services.restaurant_provisioning import (
            provision_restaurant_for_contract,
            resolve_activation_acceptance,
        )

        acceptance = resolve_activation_acceptance(db, normalized)
        if acceptance is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Aceite contratual não encontrado.",
            )

        plan_change_owner = _plan_change_owner(
            db,
            str(acceptance["acceptance_id"]),
        )
        if plan_change_owner is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    "Este aceite pertence a uma mudança comercial de tenant existente "
                    "e não pode provisionar um novo restaurante."
                ),
            )

        existing_tenant_id = acceptance.get("linked_restaurante_id")
        if existing_tenant_id is not None:
            if (
                payload.restaurant_id is not None
                and int(payload.restaurant_id) != int(existing_tenant_id)
            ):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"Este contrato já foi provisionado no restaurante #{existing_tenant_id}.",
                )
            if not contract_fixed_billing_required(db, normalized):
                acceptance["billing_status"] = "not_required"
                acceptance["billing_provider"] = None
                acceptance["payment_method_type"] = None
            return _activation_response(
                acceptance,
                int(existing_tenant_id),
                idempotent=True,
            )

        from ..services.restaurant_provisioning import is_provisional_preparation
        from ..services.billing_service import (
            link_billing_setup_to_tenant,
            upsert_billing_setup,
        )

        # Unificação do fluxo provisório -> comercial: se restaurant_id aponta para um
        # restaurante existente em modo de preparação provisória (ex: ID 1), vincula o
        # contrato e cria a assinatura em onboarding sem recriar nem perder produtos/acessos.
        if payload.restaurant_id is not None:
            requested_tid = int(payload.restaurant_id)
            with tenant_session_scope(db, requested_tid):
                existing_rest = (
                    db.query(Restaurante)
                    .filter(Restaurante.id == requested_tid)
                    .one_or_none()
                )
                if existing_rest is not None and is_provisional_preparation(db, requested_tid, allow_qa=False):
                    current_contract = (
                        db.query(RestaurantContractAcceptance)
                        .filter(RestaurantContractAcceptance.restaurante_id == requested_tid)
                        .first()
                    )
                    if current_contract is not None:
                        raise HTTPException(
                            status_code=status.HTTP_409_CONFLICT,
                            detail="Este restaurante já possui autoridade contratual vinculada.",
                        )
                    if str(existing_rest.plano or "").lower() != str(acceptance["plan"]).lower():
                        raise HTTPException(
                            status_code=status.HTTP_409_CONFLICT,
                            detail=(
                                "O plano do tenant não corresponde ao plano congelado no aceite. "
                                "Corrija o plano antes de ativar."
                            ),
                        )
                    raw_cycle = str(acceptance.get("billing_cycle") or "mensal").strip().lower()
                    canonical_cycle = "annual" if raw_cycle in {"annual", "anual"} else "monthly"
                    billing_setup = get_billing_setup(db, normalized)
                    effective_method = (
                        billing_setup.payment_method_type
                        if billing_setup is not None and billing_setup.payment_method_type
                        else payload.payment_method_type
                    )
                    if billing_setup is None and contract_fixed_billing_required(db, normalized):
                        if effective_method != "pix":
                            raise HTTPException(
                                status_code=409,
                                detail="Vincule uma autorização financeira real ou selecione Pix pós-teste explicitamente.",
                            )
                        if db.get_bind().dialect.name == "sqlite":
                            SaaSBillingSetup.__table__.create(db.get_bind(), checkfirst=True)
                        upsert_billing_setup(
                            db,
                            protocol=normalized,
                            contract_acceptance_id=str(acceptance["acceptance_id"]),
                            provider="asaas" if acceptance.get("legal_version")=="3.8.1" else "mercado_pago",
                            payment_method_type=effective_method,
                            status="ready",
                            billing_cycle=canonical_cycle,
                            restaurante_id=requested_tid,
                        )
                        billing_setup = get_billing_setup(db, normalized)
                    elif billing_setup is not None:
                        link_billing_setup_to_tenant(db, normalized, requested_tid)

                    from ..services.acceptance_trial_policy import guard_prospective_activation, materialize_linked_first_acceptance
                    guard_prospective_activation(db,normalized)
                    db.add(
                        RestaurantContractAcceptance(
                            id=str(uuid.uuid4()),
                            restaurante_id=requested_tid,
                            acceptance_id=str(acceptance["acceptance_id"]),
                            linked_at=datetime.datetime.now(datetime.timezone.utc),
                        )
                    )
                    db.add(
                        SaaSSubscription(
                            restaurante_id=requested_tid,
                            provider=(
                                billing_setup.provider
                                if billing_setup is not None
                                else "mercado_pago"
                            ),
                            provider_customer_id=(
                                billing_setup.provider_customer_id
                                if billing_setup is not None
                                else None
                            ),
                            provider_subscription_id=(
                                billing_setup.provider_subscription_id
                                if billing_setup is not None
                                else None
                            ),
                            payment_method_type=(
                                effective_method
                                if contract_fixed_billing_required(db, normalized)
                                else None
                            ),
                            status=(
                                "onboarding"
                                if contract_fixed_billing_required(db, normalized)
                                else "active"
                            ),
                            trial_started_at=None,
                            trial_ends_at=None,
                            billing_cycle=canonical_cycle,
                        )
                    )
                    db.add(
                        SuperAdminAuditLog(
                            restaurante_id=requested_tid,
                            actor=str(admin.get("user") or "superadmin"),
                            action="SUPERADMIN_CONTRACT_ACTIVATE",
                            reason=clean_reason,
                            before_data={"provisional_preparation": True},
                            after_data={
                                "protocol": normalized,
                                "acceptance_id": str(acceptance["acceptance_id"]),
                                "restaurante_id": requested_tid,
                                "transition_from_provisional": True,
                                "plan": acceptance["plan"],
                                "billing_cycle": canonical_cycle,
                                "payment_method_type": effective_method,
                                "subscription_status": "onboarding",
                                "credential_delivery": "preserved_existing_admin",
                            },
                        )
                    )
                    from ..services.signup_notifications import cancel_pending_contract_offer_reminders
                    from ..services.saas_asaas_billing import notify_saas_billing_realtime

                    cancel_pending_contract_offer_reminders(db, requested_tid)
                    notify_saas_billing_realtime(
                        requested_tid,
                        event_type="contract_linked",
                        status="onboarding",
                        db=db,
                    )
                    if acceptance.get("legal_version")=="3.8.1":
                        materialize_linked_first_acceptance(db,requested_tid,actor=str(admin.get("user") or "superadmin"))
                    db.commit()
                    latest = resolve_activation_acceptance(db, normalized) or acceptance
                    latest["billing_status"] = "ready" if contract_fixed_billing_required(db, normalized) else "not_required"
                    latest["payment_method_type"] = effective_method if contract_fixed_billing_required(db, normalized) else None
                    return _activation_response(
                        latest,
                        requested_tid,
                        slug=str(existing_rest.slug or ""),
                        idempotent=False,
                        credential_delivery="preserved_existing_admin",
                    )

        # A flag global também controla o acesso de tenants legados. Um novo
        # contrato com componente fixo nunca pode ser ativado sem billing pronto.
        if (
            contract_fixed_billing_required(db, normalized)
            and not is_billing_ready(db, normalized)
            and payload.payment_method_type == "pix"
        ):
            raw_cycle = str(acceptance.get("billing_cycle") or "mensal").strip().lower()
            canonical_cycle = "annual" if raw_cycle in {"annual", "anual"} else "monthly"
            if db.get_bind().dialect.name == "sqlite":
                SaaSBillingSetup.__table__.create(db.get_bind(), checkfirst=True)
            upsert_billing_setup(
                db,
                protocol=normalized,
                contract_acceptance_id=str(acceptance["acceptance_id"]),
                provider="asaas" if acceptance.get("legal_version")=="3.8.1" else "mercado_pago",
                payment_method_type="pix",
                status="ready",
                billing_cycle=canonical_cycle,
            )
            db.commit()

        if contract_fixed_billing_required(db, normalized) and not is_billing_ready(db, normalized):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A ativação do restaurante exige forma de pagamento configurada e confirmada (billing ready).",
            )
        billing_setup = get_billing_setup(db, normalized)
        result = provision_restaurant_for_contract(
            db,
            acceptance=acceptance,
            billing_setup=billing_setup,
            actor=str(admin.get("user") or "superadmin"),
            reason=clean_reason,
            requested_restaurant_id=payload.restaurant_id,
            allow_id_reuse=True,
        )
        latest = resolve_activation_acceptance(db, normalized) or acceptance
        if not contract_fixed_billing_required(db, normalized):
            latest["billing_status"] = "not_required"
            latest["billing_provider"] = None
            latest["payment_method_type"] = None
        invitation_token = result.get("invitation_token")
        admin_user_id = result.get("admin_user_id")
        return _activation_response(
            latest,
            int(result["restaurant_id"]),
            slug=str(result["slug"]),
            admin_id=str(admin_user_id) if admin_user_id is not None else None,
            trial_ends_at=result["trial_ends_at"],
            idempotent=invitation_token is None,
            credential_delivery="outbox_scheduled",
        )
    except HTTPException:
        if db.in_transaction():
            db.rollback()
        raise
    finally:
        db.close()


@router.post("/link")
def link_contract(
    payload: ContractLinkRequest,
    admin: dict[str, Any] = Depends(require_super_admin_permission("commercial:manage")),
):
    db = SessionLocal()
    try:
        acceptance = _resolve_acceptance(db, payload.protocol)
        if acceptance is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Aceite contratual não encontrado.",
            )

        tenant_id = int(payload.restaurant_id)
        with tenant_session_scope(db, tenant_id):
            plan_change_owner = _plan_change_owner(
                db,
                str(acceptance["acceptance_id"]),
            )

            if plan_change_owner is not None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        "Este aceite pertence a uma mudança comercial canônica e "
                        "não pode ser vinculado manualmente."
                    ),
                )

            restaurant = (
                db.query(Restaurante)
                .filter(Restaurante.id == tenant_id)
                .one_or_none()
            )
            if restaurant is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Restaurante não encontrado.",
                )
            current_contract = (
                db.query(RestaurantContractAcceptance)
                .filter(RestaurantContractAcceptance.restaurante_id == tenant_id)
                .order_by(
                    RestaurantContractAcceptance.linked_at.desc(),
                    RestaurantContractAcceptance.id.desc(),
                )
                .first()
            )
            if current_contract is not None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        "Este restaurante já possui autoridade contratual vinculada. "
                        "Substituições devem usar o fluxo canônico de mudança de plano/termos."
                    ),
                )

            if str(restaurant.plano or "").lower() != str(acceptance["plan"]).lower():
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        "O plano do tenant não corresponde ao plano congelado no aceite. "
                        "Corrija o plano antes de vincular."
                    ),
                )

            existing = (
                db.query(RestaurantContractAcceptance)
                .filter(
                    RestaurantContractAcceptance.acceptance_id
                    == str(acceptance["acceptance_id"])
                )
                .one_or_none()
            )
            if existing is not None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Este aceite já está vinculado a um restaurante.",
                )

            from ..services.acceptance_trial_policy import guard_prospective_activation, materialize_linked_first_acceptance
            guard_prospective_activation(db,payload.protocol)
            link = RestaurantContractAcceptance(
                id=str(uuid.uuid4()),
                restaurante_id=tenant_id,
                acceptance_id=str(acceptance["acceptance_id"]),
                linked_at=datetime.datetime.now(datetime.timezone.utc),
            )
            db.add(link)

            existing_subscription = (
                db.query(SaaSSubscription)
                .filter(SaaSSubscription.restaurante_id == tenant_id)
                .one_or_none()
            )
            created_subscription = False
            raw_cycle = str(acceptance.get("billing_cycle") or "monthly").strip().lower()
            canonical_cycle = "annual" if raw_cycle in {"annual", "anual"} else "monthly"
            if existing_subscription is None:
                # Transição canônica de restaurante provisório para cliente comercial
                billing_setup = get_billing_setup(db, payload.protocol)
                if billing_setup is None and payload.payment_method_type is not None:
                    if payload.payment_method_type != "pix":
                        raise HTTPException(
                            status_code=409,
                            detail="Cartão exige autorização do provedor; só Pix pós-teste pode ser selecionado sem gateway.",
                        )
                    from ..services.billing_service import upsert_billing_setup
                    if db.get_bind().dialect.name == "sqlite":
                        SaaSBillingSetup.__table__.create(db.get_bind(), checkfirst=True)
                    upsert_billing_setup(
                        db,
                        protocol=payload.protocol,
                        contract_acceptance_id=str(acceptance["acceptance_id"]),
                        provider="asaas" if acceptance.get("legal_version")=="3.8.1" else "mercado_pago",
                        payment_method_type=payload.payment_method_type,
                        status="ready",
                        billing_cycle=canonical_cycle,
                        restaurante_id=tenant_id,
                    )
                    billing_setup = get_billing_setup(db, payload.protocol)
                elif billing_setup is not None:
                    from ..services.billing_service import link_billing_setup_to_tenant
                    link_billing_setup_to_tenant(db, payload.protocol, tenant_id)

                sub_payment_method = (
                    billing_setup.payment_method_type
                    if billing_setup is not None and billing_setup.payment_method_type
                    else payload.payment_method_type
                )
                sub = SaaSSubscription(
                    restaurante_id=tenant_id,
                    provider=(
                        billing_setup.provider
                        if billing_setup is not None
                        else "mercado_pago"
                    ),
                    provider_customer_id=(
                        billing_setup.provider_customer_id
                        if billing_setup is not None
                        else None
                    ),
                    provider_subscription_id=(
                        billing_setup.provider_subscription_id
                        if billing_setup is not None
                        else None
                    ),
                    payment_method_type=sub_payment_method,
                    status="onboarding",
                    trial_started_at=None,
                    trial_ends_at=None,
                    billing_cycle=canonical_cycle,
                )
                db.add(sub)
                created_subscription = True
            elif payload.payment_method_type is not None and not existing_subscription.payment_method_type:
                existing_subscription.payment_method_type = payload.payment_method_type

            db.add(
                SuperAdminAuditLog(
                    restaurante_id=tenant_id,
                    actor=str(admin.get("user") or "superadmin"),
                    action="SUPERADMIN_CONTRACT_LINK",
                    reason=payload.reason.strip(),
                    before_data=None,
                    after_data={
                        "protocol": payload.protocol,
                        "acceptance_id": str(acceptance["acceptance_id"]),
                        "plan": acceptance["plan"],
                        "billing_cycle": acceptance["billing_cycle"],
                        "created_subscription": created_subscription,
                        "subscription_status": "onboarding" if created_subscription else getattr(existing_subscription, "status", None),
                    },
                )
            )
            from ..services.signup_notifications import cancel_pending_contract_offer_reminders
            from ..services.saas_asaas_billing import notify_saas_billing_realtime

            cancel_pending_contract_offer_reminders(db, tenant_id)
            notify_saas_billing_realtime(
                tenant_id,
                event_type="contract_linked",
                status="onboarding" if created_subscription else getattr(existing_subscription, "status", None),
                db=db,
            )
            if acceptance.get("legal_version")=="3.8.1":
                materialize_linked_first_acceptance(db,tenant_id,actor=str(admin.get("user") or "superadmin"))
            db.commit()

        return {
            "restaurantId": str(tenant_id),
            "protocol": payload.protocol,
            "plan": acceptance["plan"],
            "billingCycle": acceptance["billing_cycle"],
            "subscriptionStatus": "onboarding" if created_subscription else getattr(existing_subscription, "status", None),
            "message": "Aceite contratual vinculado ao restaurante com auditoria.",
        }
    except HTTPException:
        if db.in_transaction():
            db.rollback()
        raise
    except IntegrityError as exc:
        if db.in_transaction():
            db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Este aceite já foi vinculado ou o vínculo já existe.",
        ) from exc
    finally:
        db.close()


@router.post("/invite", status_code=status.HTTP_201_CREATED)
def create_contract_invite(
    payload: ContractInviteCreateRequest,
    admin: dict[str, Any] = Depends(require_super_admin_permission("commercial:manage")),
):
    tenant_id = int(payload.restaurant_id)
    db = SessionLocal()
    try:
        with tenant_session_scope(db, tenant_id):
            restaurant = (
                db.query(Restaurante)
                .filter(Restaurante.id == tenant_id)
                .one_or_none()
            )
            if restaurant is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Restaurante não encontrado.",
                )

            current_contract = (
                db.query(RestaurantContractAcceptance.id)
                .filter(RestaurantContractAcceptance.restaurante_id == tenant_id)
                .first()
            )
            if current_contract is not None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Este restaurante já possui autoridade contratual vinculada.",
                )

            plan = str(restaurant.plano or "pocket").strip().lower()
            from ..subscription import subscription_monthly_price

            fixed_billing_required = subscription_monthly_price(plan) > 0
            if payload.auto_release_on_accept and fixed_billing_required and payload.payment_method_type is None:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="Informe payment_method_type='pix' para habilitar liberação automática neste plano.",
                )

            now = datetime.datetime.now(datetime.timezone.utc)
            expires_at = now + datetime.timedelta(hours=int(payload.expires_hours))
            raw_token = f"{tenant_id}.{secrets.token_urlsafe(32)}"
            token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
            actor = str(admin.get("user") or "superadmin")

            invite = ContractInvite(
                id=str(uuid.uuid4()),
                restaurante_id=tenant_id,
                token_hash=token_hash,
                plan=plan,
                billing_cycle=payload.billing_cycle,
                created_by=actor,
                reason=payload.reason.strip(),
                created_at=now,
                expires_at=expires_at,
                payment_method_type=payload.payment_method_type,
                auto_release_on_accept=bool(payload.auto_release_on_accept),
            )
            db.add(invite)
            db.add(
                SuperAdminAuditLog(
                    restaurante_id=tenant_id,
                    actor=actor,
                    action="SUPERADMIN_CONTRACT_INVITE_CREATED",
                    reason=payload.reason.strip(),
                    before_data=None,
                    after_data={
                        "invite_id": invite.id,
                        "plan": plan,
                        "billing_cycle": payload.billing_cycle,
                        "expires_at": expires_at.isoformat(),
                        "payment_method_type": payload.payment_method_type,
                        "auto_release_on_accept": bool(payload.auto_release_on_accept),
                    },
                )
            )
            from ..services.saas_asaas_billing import notify_saas_billing_realtime

            notify_saas_billing_realtime(
                tenant_id,
                event_type="contract_invite_created",
                db=db,
            )
            db.commit()

            if is_deliverable_email := (
                bool(getattr(restaurant, "account_type", "real") == "real")
            ):
                from ..models import Usuario
                from ..saas_billing_models import SaaSSubscription
                from ..services.signup_notifications import enqueue_contract_offer, is_deliverable_contract_email

                sub = db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == tenant_id).one_or_none()
                admin_user = (
                    db.query(Usuario)
                    .filter(Usuario.restaurante_id == tenant_id, Usuario.cargo == "admin", Usuario.status == "ativo")
                    .order_by(Usuario.id.asc())
                    .first()
                )
                target_email = (getattr(sub, "payer_email", None) or getattr(admin_user, "email", None) or "").strip()
                if is_deliverable_contract_email(target_email):
                    enqueue_contract_offer(
                        db,
                        tenant_id=tenant_id,
                        restaurant_name=restaurant.nome,
                        representative_name=(getattr(sub, "payer_name", None) or getattr(admin_user, "nome", None) or "Responsável"),
                        email=target_email,
                        plan_label=f"Kôma {plan.title()}",
                        billing_cycle=payload.billing_cycle,
                        has_password=bool(admin_user and admin_user.senha_hash),
                        activation_token=getattr(admin_user, "token_convite", None) if admin_user else None,
                    )
                    db.commit()

            invite_path = f"/aceitar-contrato?token={raw_token}"
            base_url = settings.KOMA_PUBLIC_APP_URL.rstrip("/")
            return {
                "inviteId": invite.id,
                "restaurantId": str(tenant_id),
                "restaurantName": restaurant.nome,
                "plan": plan,
                "billingCycle": payload.billing_cycle,
                "paymentMethodType": payload.payment_method_type,
                "autoReleaseOnAccept": bool(payload.auto_release_on_accept),
                "expiresAt": expires_at.isoformat(),
                "token": raw_token,
                "invitePath": invite_path,
                "inviteUrl": f"{base_url}{invite_path}",
            }
    finally:
        db.close()


class ContractOfferSendRequest(BaseModel):
    recipient_email: str | None = Field(default=None, max_length=160)
    recipient_name: str | None = Field(default=None, max_length=160)
    reason: str = Field(default="Envio de oferta contratual pelo Super Admin", min_length=5, max_length=300)
    allow_test: bool = False


def _is_postgresql_dialect(db) -> bool:
    bind = db.get_bind()
    return getattr(getattr(bind, "dialect", None), "name", None) == "postgresql"


def _build_contract_offer_status(db, tenant_id: int) -> dict:
    from types import SimpleNamespace
    from sqlalchemy import inspect as sa_inspect, text
    from ..models import Restaurante, Usuario
    from ..saas_billing_models import SaaSSubscription
    from ..signup_models import EmailDeliveryReceipt, SignupNotification
    from ..services.signup_notifications import is_deliverable_contract_email

    rest = db.query(Restaurante).filter(Restaurante.id == tenant_id).one_or_none()
    if rest is None:
        raise HTTPException(status_code=404, detail="Restaurante não encontrado.")
    sub = db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == tenant_id).one_or_none()
    link = (
        db.query(RestaurantContractAcceptance)
        .filter(RestaurantContractAcceptance.restaurante_id == tenant_id)
        .order_by(RestaurantContractAcceptance.linked_at.desc(), RestaurantContractAcceptance.id.desc())
        .first()
    )
    acceptance = None
    if link is not None:
        if _is_postgresql_dialect(db):
            matched = next(
                (item for item in _list_acceptances(db, 200) if str(item.get("id") or "") == str(link.acceptance_id)),
                None,
            )
            if matched is not None:
                raw_acc_at = matched.get("acceptedAt")
                parsed_acc_at = None
                if isinstance(raw_acc_at, str) and raw_acc_at:
                    try:
                        parsed_acc_at = datetime.datetime.fromisoformat(raw_acc_at.replace("Z", "+00:00"))
                    except ValueError:
                        parsed_acc_at = None
                acceptance = SimpleNamespace(
                    id=matched.get("id"),
                    protocol=matched.get("protocol"),
                    accepted_at=parsed_acc_at,
                )
        else:
            acceptance = db.get(ContractAcceptance, link.acceptance_id)
    admin_user = (
        db.query(Usuario)
        .filter(Usuario.restaurante_id == tenant_id, Usuario.cargo == "admin", Usuario.status == "ativo")
        .order_by(Usuario.id.asc())
        .first()
    )
    open_invite = (
        db.query(ContractInvite)
        .filter(ContractInvite.restaurante_id == tenant_id, ContractInvite.used_at.is_(None))
        .order_by(ContractInvite.created_at.desc())
        .first()
    )
    receipt_map: dict[str, tuple[str, datetime.datetime | None]] = {}
    if _is_postgresql_dialect(db):
        raw_rows = db.execute(text("SELECT id, status, attempts, last_error FROM koma_internal.signup_delivery_status()")).mappings().all()
        notices = [
            SimpleNamespace(
                id=str(row["id"]),
                status=str(row["status"]),
                attempts=int(row.get("attempts") or 0),
                last_error=row.get("last_error"),
                next_attempt_at=None,
            )
            for row in raw_rows
            if (
                str(row["id"]).startswith(f"contract-offer-{tenant_id}:")
                or str(row["id"]).startswith(f"contract-offer-{tenant_id}-")
                or str(row["id"]).startswith(f"qa-owner-{tenant_id}-")
            )
        ][:10]
        for row in raw_rows:
            rid_str = str(row["id"])
            if row.get("delivery_status"):
                receipt_map[rid_str] = (str(row["delivery_status"]).strip().lower(), row.get("occurred_at"))
        notice_ids = [n.id for n in notices]
        if notice_ids:
            try:
                with db.begin_nested():
                    receipts = (
                        db.query(EmailDeliveryReceipt)
                        .filter(EmailDeliveryReceipt.notification_id.in_(notice_ids))
                        .all()
                    )
                    for receipt in receipts:
                        if receipt.notification_id:
                            receipt_map[str(receipt.notification_id)] = (
                                str(receipt.status or "").strip().lower(),
                                receipt.occurred_at,
                            )
            except Exception:
                pass
    else:
        notices = (
            db.query(SignupNotification)
            .filter(
                (SignupNotification.id.like(f"contract-offer-{tenant_id}:%"))
                | (SignupNotification.id.like(f"contract-offer-{tenant_id}-%"))
                | (SignupNotification.id.like(f"qa-owner-{tenant_id}-%"))
            )
            .order_by(SignupNotification.next_attempt_at.desc())
            .limit(10)
            .all()
        )
        notice_ids = [n.id for n in notices]
        if notice_ids and sa_inspect(db.get_bind()).has_table("email_delivery_receipts"):
            receipts = (
                db.query(EmailDeliveryReceipt)
                .filter(EmailDeliveryReceipt.notification_id.in_(notice_ids))
                .all()
            )
            for receipt in receipts:
                if receipt.notification_id:
                    receipt_map[str(receipt.notification_id)] = (
                        str(receipt.status or "").strip().lower(),
                        receipt.occurred_at,
                    )

    def _resolve_notice_delivery(notice) -> tuple[str | None, datetime.datetime | None]:
        receipt_entry = receipt_map.get(notice.id)
        if receipt_entry is not None and receipt_entry[0]:
            r_status, r_at = receipt_entry
            return r_status, (r_at if r_status == "delivered" else None)
        if notice.status == "sent":
            return "sent", None
        if notice.status == "failed":
            return "failed", None
        if notice.status in {"pending", "sending"}:
            return "queued", None
        return str(notice.status), None

    latest_notice = notices[0] if notices else None
    latest_delivery_status, latest_delivered_at = (
        _resolve_notice_delivery(latest_notice) if latest_notice is not None else (None, None)
    )
    sent_24h = any(":contract-reminder-24h:" in n.id and n.status in {"pending", "sending", "sent"} for n in notices)
    sent_72h = any(":contract-reminder-72h:" in n.id and n.status in {"pending", "sending", "sent"} for n in notices)

    if acceptance is not None:
        offer_status = "accepted"
    elif (
        latest_delivery_status in {"bounced", "complained", "failed", "suppressed"}
        or (latest_notice is not None and latest_notice.status == "failed")
    ):
        offer_status = "send_failed"
    elif (
        latest_delivery_status in {"delivered", "sent", "delivery_delayed"}
        or (latest_notice is not None and latest_notice.status == "sent")
    ):
        offer_status = "invite_sent"
    elif latest_notice is not None and latest_notice.status in {"pending", "sending"}:
        offer_status = "invite_queued"
    elif sub is not None or open_invite is not None or str(rest.billing_mode or "").lower() == "subscription":
        offer_status = "awaiting_acceptance"
    else:
        offer_status = "not_configured"

    if acceptance is None:
        asaas_sync_status = "not_applicable"
    elif sub is not None and str(sub.provider or "").lower() == "asaas":
        asaas_sync_status = "asaas_customer_linked" if sub.provider_customer_id else "asaas_sync_pending"
    else:
        asaas_sync_status = "not_applicable"

    raw_email = (getattr(sub, "payer_email", None) or getattr(admin_user, "email", None) or "").strip()
    recipient_email = raw_email if is_deliverable_contract_email(raw_email) else None
    recipient_name = (getattr(sub, "payer_name", None) or getattr(admin_user, "nome", None) or "").strip() or None

    history_items = []
    for n in notices:
        n_delivery_status, n_delivered_at = _resolve_notice_delivery(n)
        history_items.append(
            {
                "id": n.id,
                "status": n.status,
                "deliveryStatus": n_delivery_status,
                "createdAt": n.next_attempt_at.isoformat() if n.next_attempt_at else None,
                "sentAt": n.next_attempt_at.isoformat() if n.status == "sent" and n.next_attempt_at else None,
                "deliveredAt": n_delivered_at.isoformat() if n_delivered_at else None,
                "lastError": n.last_error,
            }
        )

    return {
        "restaurantId": str(tenant_id),
        "offerStatus": offer_status,
        "deliveryStatus": latest_delivery_status,
        "asaasSyncStatus": asaas_sync_status,
        "providerCustomerId": getattr(sub, "provider_customer_id", None) if sub else None,
        "recipientEmail": recipient_email,
        "recipientName": recipient_name,
        "protocol": acceptance.protocol if acceptance else None,
        "acceptedAt": acceptance.accepted_at.isoformat() if acceptance and acceptance.accepted_at else None,
        "lastSentAt": latest_notice.next_attempt_at.isoformat() if latest_notice and latest_notice.status == "sent" and latest_notice.next_attempt_at else None,
        "lastDeliveredAt": latest_delivered_at.isoformat() if latest_delivered_at else None,
        "lastQueuedAt": latest_notice.next_attempt_at.isoformat() if latest_notice and latest_notice.next_attempt_at else None,
        "lastError": latest_notice.last_error if latest_notice else None,
        "reminders": {"sent24h": sent_24h, "sent72h": sent_72h},
        "history": history_items,
    }


@router.get("/offer-status/{restaurant_id}")
def get_contract_offer_status_route(
    restaurant_id: int,
    admin=Depends(require_super_admin_permission("commercial:read")),
):
    del admin
    with SessionLocal() as db:
        with tenant_session_scope(db, restaurant_id):
            return _build_contract_offer_status(db, restaurant_id)


@router.post("/offer/{restaurant_id}/send")
def send_or_resend_contract_offer_route(
    restaurant_id: int,
    payload: ContractOfferSendRequest,
    admin=Depends(require_super_admin_permission("commercial:manage")),
):
    from ..models import Restaurante, SuperAdminAuditLog, Usuario
    from ..saas_billing_models import SaaSSubscription
    from ..services.signup_notifications import enqueue_contract_offer, is_deliverable_contract_email

    actor_name = (
        admin.get("user") or admin.get("username") or admin.get("sub")
        if isinstance(admin, dict)
        else getattr(admin, "username", None)
    ) or "superadmin"
    actor = f"superadmin:{actor_name}"
    with SessionLocal() as db:
        with tenant_session_scope(db, restaurant_id):
            rest = db.query(Restaurante).filter(Restaurante.id == restaurant_id).one_or_none()
            if rest is None:
                raise HTTPException(status_code=404, detail="Restaurante não encontrado.")
            if getattr(rest, "account_type", "real") == "test" and not payload.allow_test:
                raise HTTPException(status_code=409, detail="Lojas sintéticas/QA não recebem envio automático sem autorização explícita.")
            linked = db.query(RestaurantContractAcceptance.id).filter(RestaurantContractAcceptance.restaurante_id == restaurant_id).first()
            if linked is not None:
                raise HTTPException(status_code=409, detail="Este restaurante já possui contrato aceito.")

            sub = db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == restaurant_id).one_or_none()
            admin_user = (
                db.query(Usuario)
                .filter(Usuario.restaurante_id == restaurant_id, Usuario.cargo == "admin", Usuario.status == "ativo")
                .order_by(Usuario.id.asc())
                .first()
            )
            email = (payload.recipient_email or getattr(sub, "payer_email", None) or getattr(admin_user, "email", None) or "").strip().lower()
            if not is_deliverable_contract_email(email):
                raise HTTPException(status_code=422, detail="Informe um e-mail válido e entregável para o responsável.")

            rep_name = (payload.recipient_name or getattr(sub, "payer_name", None) or getattr(admin_user, "nome", None) or "Responsável").strip()
            if sub is not None:
                if payload.recipient_email:
                    sub.payer_email = email[:254]
                if payload.recipient_name:
                    sub.payer_name = rep_name[:160]

            cycle = "anual" if str(getattr(sub, "billing_cycle", None) or "").lower() in {"annual", "anual"} else "mensal"
            suffix = f"-{uuid.uuid4().hex[:8]}"
            queued = enqueue_contract_offer(
                db,
                tenant_id=restaurant_id,
                restaurant_name=rest.nome,
                representative_name=rep_name,
                email=email,
                plan_label=f"Kôma {str(rest.plano or 'pocket').title()}",
                billing_cycle=cycle,
                has_password=bool(admin_user and admin_user.senha_hash),
                activation_token=getattr(admin_user, "token_convite", None) if admin_user else None,
                protocol_suffix=suffix,
            )
            db.add(
                SuperAdminAuditLog(
                    restaurante_id=restaurant_id,
                    actor=actor,
                    action="SUPERADMIN_CONTRACT_OFFER_SENT",
                    reason=payload.reason,
                    after_data={"email": email, "queued": queued, "suffix": suffix},
                )
            )
            from ..services.saas_asaas_billing import notify_saas_billing_realtime

            notify_saas_billing_realtime(
                restaurant_id,
                event_type="contract_offer_sent",
                db=db,
            )
            db.commit()
            return _build_contract_offer_status(db, restaurant_id)
