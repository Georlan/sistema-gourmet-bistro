"""Procedimento operacional auditável e parametrizado para regularização comercial SaaS (dry-run por padrão)."""
from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from sqlalchemy import text  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402

from app.contract_models import ContractAcceptance, RestaurantContractAcceptance  # noqa: E402
from app.database import SessionLocal, tenant_session_scope  # noqa: E402
from app.models import DirectPixFeeInvoice, Restaurante, SuperAdminAuditLog  # noqa: E402
from app.saas_billing_models import SaaSCommercialGrant, SaaSSubscription  # noqa: E402
from app.services.billing_service import FounderPriceConflictError, resolve_tenant_subscription_price, tenant_commercial_terms  # noqa: E402
from app.subscription import FOUNDERS_MAX_BENEFICIARIES  # noqa: E402

BILLING_TZ = ZoneInfo("America/Fortaleza")


def _parse_due_at(*, due_date: str | None, due_at_iso: str | None) -> dt.datetime:
    if due_at_iso:
        parsed = dt.datetime.fromisoformat(due_at_iso.strip().replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=BILLING_TZ)
        return parsed.astimezone(dt.timezone.utc)
    if due_date:
        day = dt.date.fromisoformat(due_date.strip())
        # Fim do dia comercial no fuso America/Fortaleza (UTC-3 => 02:59:59+00 do dia seguinte).
        local_end = dt.datetime(day.year, day.month, day.day, 23, 59, 59, tzinfo=BILLING_TZ)
        return local_end.astimezone(dt.timezone.utc)
    raise ValueError("Informe --due-date (YYYY-MM-DD) ou --due-at-iso.")


def _money(raw: str) -> Decimal:
    try:
        value = Decimal(str(raw).strip()).quantize(Decimal("0.01"))
    except (InvalidOperation, ValueError) as exc:
        raise ValueError(f"Valor monetário inválido: {raw}") from exc
    if not value.is_finite() or value <= Decimal("0.00"):
        raise ValueError("O valor mensal deve ser positivo.")
    return value


def regularize_tenant_commercial_record(
    db: Session,
    *,
    restaurant_id: int,
    cohort_code: str = "founders_5",
    monthly_price: Decimal = Decimal("79.90"),
    free_addon_licenses: bool = True,
    provider: str = "asaas",
    payment_method_type: str = "pix",
    billing_cycle: str = "monthly",
    due_at: dt.datetime,
    trial_days: int = 7,
    verified_trial_started_at: dt.datetime | None = None,
    actor: str | None = None,
    reason: str | None = None,
    apply: bool = False,
    now: dt.datetime | None = None,
) -> dict[str, Any]:
    """
    Regulariza grant comercial e assinatura SaaS de UM restaurante sem emitir cobrança no gateway.
    Em dry-run (apply=False), nenhuma escrita é persistida.
    """
    if restaurant_id <= 0:
        raise ValueError("restaurant_id deve ser positivo.")
    clean_provider = provider.strip().lower()
    if clean_provider not in {"asaas", "manual_pix"}:
        raise ValueError(f"Provedor inválido: {provider}")
    clean_method = payment_method_type.strip().lower()
    if clean_method != "pix":
        raise ValueError(f"Método de pagamento inválido: {payment_method_type}")
    clean_cycle = billing_cycle.strip().lower()
    if clean_cycle not in {"monthly", "annual"}:
        raise ValueError("billing_cycle deve ser 'monthly' ou 'annual'.")

    if apply and (not (actor or "").strip() or not (reason or "").strip()):
        raise ValueError("--actor e --reason obrigatórios com --apply para manter trilha auditável.")

    now = (now or dt.datetime.now(dt.timezone.utc)).astimezone(dt.timezone.utc)
    due_utc = due_at.astimezone(dt.timezone.utc)

    restaurant = db.query(Restaurante).filter(Restaurante.id == restaurant_id).one_or_none()
    if restaurant is None:
        raise ValueError(f"Restaurante ID {restaurant_id} não encontrado.")

    max_beneficiaries = int(FOUNDERS_MAX_BENEFICIARIES or 5)

    if cohort_code != "founders_5" or monthly_price != Decimal("79.90") or not free_addon_licenses:
        raise ValueError("Este comando é exclusivo das condições históricas Founders.")
    if db.get_bind().dialect.name == "postgresql":
        # A separate read session discovers the historical beneficiaries under each tenant scope.
        from app.routes.super_admin_founders import _collect_founders_grants
        if apply:
            db.execute(text("SELECT pg_advisory_xact_lock(hashtext('koma_founders_5'))"))
        with SessionLocal() as scan_db:
            all_grants = _collect_founders_grants(scan_db)
        historical_ids = {int(item["restaurantId"]) for item in all_grants}
        active_founders_count = sum(1 for item in all_grants if item["active"] and int(item["restaurantId"]) != restaurant_id)
    else:
        all_grants = db.query(SaaSCommercialGrant).filter(SaaSCommercialGrant.cohort_code == cohort_code).all()
        historical_ids = {int(item.restaurante_id) for item in all_grants}
        active_founders_count = sum(1 for item in all_grants if item.active and item.restaurante_id != restaurant_id)

    existing_grant = db.query(SaaSCommercialGrant).filter(SaaSCommercialGrant.restaurante_id == restaurant_id).one_or_none()
    if restaurant_id not in historical_ids and len(historical_ids) >= max_beneficiaries:
        raise ValueError("Limite de beneficiários históricos Founders atingido; vagas não são reutilizáveis.")

    existing_sub = (
        db.query(SaaSSubscription)
        .filter(SaaSSubscription.restaurante_id == restaurant_id)
        .one_or_none()
    )
    open_invoices = (
        db.query(DirectPixFeeInvoice)
        .filter(DirectPixFeeInvoice.restaurante_id == restaurant_id, DirectPixFeeInvoice.status == "open")
        .count()
    )

    divergences: list[str] = []
    linked_contract_info: dict[str, Any] | None = None
    terms = tenant_commercial_terms(db, restaurant_id)
    if terms is None:
        divergences.append("Não existe aceite contratual vinculado; regularização real bloqueada.")
    else:
        linked_contract_info = {
            "protocol": terms.protocol, "plan": terms.plan,
            "billing_cycle": terms.billing_cycle,
            "fixed_monthly_price": f"{terms.fixed_monthly_price:.2f}",
            "billing_amount": f"{terms.billing_amount:.2f}",
            "legal_version": terms.legal_version,
        }
        canonical_cycle = "annual" if str(terms.billing_cycle).lower() in {"annual", "anual"} else "monthly"
        expected = monthly_price if clean_cycle == "monthly" else (monthly_price * Decimal("10.8")).quantize(Decimal("0.01"))
        if terms.fixed_monthly_price != monthly_price or terms.billing_amount != expected or canonical_cycle != clean_cycle:
            divergences.append("Contrato vinculado diverge da condição Founder proposta.")
    if str(restaurant.billing_mode or "").lower() != "subscription":
        divergences.append(f"billing_mode atual='{restaurant.billing_mode}' (esperado 'subscription').")
    if existing_sub and (existing_sub.provider_subscription_id or existing_sub.provider_customer_id):
        divergences.append("Existe vínculo externo de assinatura; concilie antes de alterar.")
    if open_invoices > 0:
        divergences.append(f"Existem {open_invoices} fatura(s) aberta(s) para este restaurante.")

    target_status = "trialing" if now < due_utc else "active"
    proposed_trial_started = existing_sub.trial_started_at if existing_sub and existing_sub.trial_started_at is not None else verified_trial_started_at
    if proposed_trial_started is None:
        divergences.append("Início real do trial não comprovado; informe a data com evidência auditável.")
    else:
        if proposed_trial_started.tzinfo is None:
            proposed_trial_started = proposed_trial_started.replace(tzinfo=dt.timezone.utc)
        if proposed_trial_started.astimezone(dt.timezone.utc) + dt.timedelta(days=max(7, trial_days)) > due_utc:
            divergences.append("Vencimento anterior ao fim do período gratuito comprovado.")
    if existing_sub and existing_sub.status == "canceled":
        divergences.append("Assinatura cancelada; não reativar sem novo consentimento.")

    before_snapshot = {
        "restaurant": {
            "id": restaurant.id,
            "plan": restaurant.plano,
            "billing_mode": restaurant.billing_mode,
            "saas_status": restaurant.saas_status,
        },
        "grant": (
            {
                "cohort_code": existing_grant.cohort_code,
                "active": existing_grant.active,
                "fixed_monthly_price": f"{Decimal(str(existing_grant.fixed_monthly_price)):.2f}",
                "free_addon_licenses": bool(existing_grant.free_addon_licenses),
            }
            if existing_grant
            else None
        ),
        "subscription": (
            {
                "provider": existing_sub.provider,
                "status": existing_sub.status,
                "payment_method_type": existing_sub.payment_method_type,
                "billing_cycle": existing_sub.billing_cycle,
                "trial_started_at": existing_sub.trial_started_at.isoformat() if existing_sub.trial_started_at else None,
                "trial_ends_at": existing_sub.trial_ends_at.isoformat() if existing_sub.trial_ends_at else None,
                "current_period_end": existing_sub.current_period_end.isoformat() if existing_sub.current_period_end else None,
            }
            if existing_sub
            else None
        ),
        "linked_contract": linked_contract_info,
    }

    after_snapshot = {
        "restaurant_id": restaurant.id,
        "grant": {
            "cohort_code": cohort_code,
            "active": True,
            "fixed_monthly_price": f"{monthly_price:.2f}",
            "free_addon_licenses": bool(free_addon_licenses),
        },
        "subscription": {
            "provider": clean_provider,
            "status": target_status,
            "payment_method_type": clean_method,
            "billing_cycle": clean_cycle,
            "trial_started_at": proposed_trial_started.isoformat() if proposed_trial_started else None,
            "trial_ends_at": due_utc.isoformat(),
            "current_period_end": due_utc.isoformat(),
        },
        "resolved_price_target": f"{monthly_price:.2f}",
        "charge_emitted": False,
    }

    if not apply:
        return {
            "mode": "dry_run",
            "applied": False,
            "active_other_founders": active_founders_count,
            "max_founders": max_beneficiaries,
            "divergences": divergences,
            "before": before_snapshot,
            "after": after_snapshot,
        }

    if divergences:
        raise ValueError(f"Divergência contratual bloqueia regularização automática: {'; '.join(divergences)}")

    if existing_grant is None:
        db.add(
            SaaSCommercialGrant(
                restaurante_id=restaurant_id,
                cohort_code=cohort_code,
                fixed_monthly_price=monthly_price,
                free_addon_licenses=bool(free_addon_licenses),
                active=True,
                granted_by=str(actor).strip(),
                reason=str(reason).strip(),
                granted_at=now,
            )
        )
    else:
        existing_grant.cohort_code = cohort_code
        existing_grant.fixed_monthly_price = monthly_price
        existing_grant.free_addon_licenses = bool(free_addon_licenses)
        existing_grant.active = True
        existing_grant.granted_by = str(actor).strip()
        existing_grant.reason = str(reason).strip()

    if existing_sub is None:
        db.add(
            SaaSSubscription(
                restaurante_id=restaurant_id,
                provider=clean_provider,
                payment_method_type=clean_method,
                status=target_status,
                billing_cycle=clean_cycle,
                trial_started_at=proposed_trial_started,
                trial_ends_at=due_utc,
                current_period_start=proposed_trial_started,
                current_period_end=due_utc,
                updated_at=now,
            )
        )
    else:
        existing_sub.provider = clean_provider
        existing_sub.payment_method_type = clean_method
        existing_sub.status = target_status
        existing_sub.billing_cycle = clean_cycle
        if existing_sub.trial_started_at is None:
            existing_sub.trial_started_at = proposed_trial_started
        existing_sub.trial_ends_at = due_utc
        existing_sub.current_period_end = due_utc
        existing_sub.updated_at = now

    db.flush()
    try:
        resolved = resolve_tenant_subscription_price(db, restaurant_id)
    except FounderPriceConflictError as exc:
        db.rollback()
        raise ValueError(str(exc)) from exc

    db.add(
        SuperAdminAuditLog(
            restaurante_id=restaurant_id,
            actor=str(actor).strip(),
            action="SAAS_COMMERCIAL_REGULARIZATION",
            reason=str(reason).strip(),
            before_data=before_snapshot,
            after_data={
                **after_snapshot,
                "verified_price": f"{resolved.amount:.2f}",
                "verified_plan_label": resolved.plan_label,
            },
        )
    )
    db.commit()

    return {
        "mode": "applied",
        "applied": True,
        "active_other_founders": active_founders_count,
        "max_founders": max_beneficiaries,
        "divergences": divergences,
        "before": before_snapshot,
        "after": {
            **after_snapshot,
            "verified_price": f"{resolved.amount:.2f}",
            "verified_plan_label": resolved.plan_label,
        },
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Regularização comercial auditável para tenant SaaS (dry-run padrão).")
    parser.add_argument("--restaurant-id", type=int, required=True, help="ID numérico do restaurante.")
    parser.add_argument("--cohort", default="founders_5", help="Código do grant comercial (padrão: founders_5).")
    parser.add_argument("--monthly-price", default="79.90", help="Mensalidade acordada em BRL (padrão: 79.90).")
    parser.add_argument("--free-addons", action=argparse.BooleanOptionalAction, default=True)
    parser.add_argument("--provider", default="asaas", choices=["asaas", "manual_pix"])
    parser.add_argument("--payment-method", default="pix", choices=["pix"])
    parser.add_argument("--billing-cycle", default="monthly", choices=["monthly", "annual"])
    parser.add_argument("--due-date", help="Data limite/vencimento no fuso America/Fortaleza (YYYY-MM-DD).")
    parser.add_argument("--due-at-iso", help="Timestamp ISO explícito com timezone.")
    parser.add_argument("--trial-days", type=int, default=7)
    parser.add_argument("--verified-trial-started-at", help="Timestamp ISO do início comprovado, com fuso explícito; cite a evidência em --reason.")
    parser.add_argument("--actor", help="Identificador do operador autorizador (obrigatório com --apply).")
    parser.add_argument("--reason", help="Justificativa auditável (obrigatória com --apply).")
    parser.add_argument("--apply", action="store_true", help="Persiste a regularização; sem esta flag executa dry-run.")
    args = parser.parse_args(argv)

    due_at = _parse_due_at(due_date=args.due_date, due_at_iso=args.due_at_iso)
    price = _money(args.monthly_price)

    with SessionLocal() as db:
        with tenant_session_scope(db, args.restaurant_id):
            result = regularize_tenant_commercial_record(
                db,
                restaurant_id=args.restaurant_id,
                cohort_code=args.cohort,
                monthly_price=price,
                free_addon_licenses=args.free_addons,
                provider=args.provider,
                payment_method_type=args.payment_method,
                billing_cycle=args.billing_cycle,
                due_at=due_at,
                trial_days=args.trial_days,
                verified_trial_started_at=dt.datetime.fromisoformat(args.verified_trial_started_at) if args.verified_trial_started_at else None,
                actor=args.actor,
                reason=args.reason,
                apply=bool(args.apply),
            )
    print(json.dumps(result, ensure_ascii=False, indent=2, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
