import calendar
import datetime as dt
import uuid
from decimal import Decimal, InvalidOperation
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError

from ..database import tenant_session_scope
from ..saas_billing_models import SaaSSubscription
from ..super_admin_finance_models import SaaSCompanyReceipt
from .billing_service import (
    FounderPriceConflictError,
    contract_billing_terms,
    get_billing_setup_by_provider_sub,
    resolve_tenant_subscription_price,
    tenant_commercial_terms,
)
from .saas_billing_policy import is_recurring_trial_payment_method
from .saas_mercadopago import SaasMercadoPagoError, default_saas_mp_service


def _payment_method_matches_subscription(payment_method_type: str, provider_payment_method: str | None) -> bool:
    """Confirma o meio financeiro quando ele é determinístico no provedor.

    Cartões retornam bandeiras/IDs como visa/master e não `credit_card`, então a
    autorização do mandate continua sendo a fonte de verdade para cartão. Pix e
    Saldo Mercado Pago possuem IDs canônicos e precisam bater exatamente para
    impedir que uma cobrança de outro meio atualize o período pago do tenant.
    """
    local_method = (payment_method_type or "").strip().lower()
    provider_method = (provider_payment_method or "").strip().lower()
    if local_method == "pix_automatic":
        return provider_method == "pix"
    if local_method == "account_money":
        return provider_method == "account_money"
    return local_method == "credit_card"


def reconcile_invoice(db, invoice_id):
    try:
        invoice = default_saas_mp_service.get_authorized_payment(invoice_id)
    except SaasMercadoPagoError as exc:
        if exc.status_code in {400, 404}:
            return {"status": "received", "reconciled": False, "reason": "invoice_not_found"}
        raise HTTPException(502, "Não foi possível confirmar a cobrança.") from exc

    billing = get_billing_setup_by_provider_sub(
        db,
        "mercado_pago",
        str(invoice.get("preapproval_id") or ""),
    )
    if (
        not billing
        or not billing.restaurante_id
        or not is_recurring_trial_payment_method(billing.payment_method_type)
    ):
        return {"status": "received", "reconciled": False}

    payment = invoice.get("payment") or {}
    if not payment.get("id"):
        return {"status": "received", "reconciled": False}

    try:
        verified = default_saas_mp_service.get_payment(str(payment["id"]))
        mandate = default_saas_mp_service.get_preapproval(billing.provider_subscription_id)
    except SaasMercadoPagoError as exc:
        if exc.status_code in {400, 404}:
            return {
                "status": "received",
                "reconciled": False,
                "reason": "payment_or_mandate_not_found",
            }
        raise HTTPException(502, "Não foi possível confirmar o pagamento da cobrança.") from exc

    if str(mandate.get("external_reference") or "") != billing.protocol:
        return {"status": "received", "reconciled": False}

    if not _payment_method_matches_subscription(
        billing.payment_method_type,
        verified.get("payment_method_id"),
    ):
        return {
            "status": "received",
            "reconciled": False,
            "reason": "payment_method_mismatch",
        }

    with tenant_session_scope(db, billing.restaurante_id):
        current_terms = None
        try:
            amount = Decimal(str(verified.get("transaction_amount")))
            current_terms = tenant_commercial_terms(
                db,
                int(billing.restaurante_id),
            )
            try:
                resolved_price = resolve_tenant_subscription_price(
                    db,
                    int(billing.restaurante_id),
                    terms_loader=lambda _db, _rid: current_terms,
                )
                expected = resolved_price.amount
            except FounderPriceConflictError:
                return {
                    "status": "received",
                    "reconciled": False,
                    "reason": "founders_contract_conflict",
                }
            except ValueError:
                # Compatibilidade somente para tenant sem aceite atual. O protocolo
                # original continua sendo a evidência da autorização do provider.
                expected = Decimal(
                    str(
                        contract_billing_terms(
                            db,
                            billing.protocol,
                        )["commercial"]["billingAmount"]
                    )
                )
            if (
                verified.get("currency_id") != "BRL"
                or not amount.is_finite()
                or amount <= 0
                or amount != expected
            ):
                return {
                    "status": "received",
                    "reconciled": False,
                    "reason": "billing_amount_mismatch",
                }
        except RuntimeError:
            return {
                "status": "received",
                "reconciled": False,
                "reason": "commercial_terms_unavailable",
            }
        except (InvalidOperation, TypeError):
            return {"status": "received", "reconciled": False}

        sub = (
            db.query(SaaSSubscription)
            .filter(SaaSSubscription.restaurante_id == billing.restaurante_id)
            .with_for_update()
            .one_or_none()
        )
        if sub is None:
            return {"status": "received", "reconciled": False}
        if sub.provider != "mercado_pago" or str(sub.provider_subscription_id or "") != str(billing.provider_subscription_id or ""):
            return {"status": "received", "reconciled": False, "reason": "legacy_provider_review_required"}

        if verified.get("status") == "approved":
            try:
                paid_at = dt.datetime.fromisoformat(
                    str(verified.get("date_approved")).replace("Z", "+00:00")
                )
                if paid_at.tzinfo is None:
                    paid_at = paid_at.replace(tzinfo=dt.timezone.utc)
            except ValueError:
                return {"status": "received", "reconciled": False}

            months = 12 if sub.billing_cycle in {"annual", "anual"} else 1
            month_index = paid_at.year * 12 + paid_at.month - 1 + months
            year, month = divmod(month_index, 12)
            month += 1
            end = paid_at.replace(
                year=year,
                month=month,
                day=min(paid_at.day, calendar.monthrange(year, month)[1]),
            )
            prior = sub.current_period_end
            if prior and prior.tzinfo is None:
                prior = prior.replace(tzinfo=dt.timezone.utc)
            if prior is None or end > prior:
                sub.current_period_start = paid_at
                sub.current_period_end = end
                if sub.status not in {"canceled", "suspended"}:
                    sub.status = "active"
                sub.grace_until = None

            _record_mp_company_receipt(
                db,
                restaurante_id=int(billing.restaurante_id),
                payment_id=str(payment["id"]),
                amount=amount,
                paid_at=paid_at,
                plan_code=getattr(current_terms, "plan", None) if current_terms is not None else None,
                payment_method=str(
                    getattr(sub, "payment_method_type", None)
                    or getattr(billing, "payment_method_type", None)
                    or "credit_card"
                ),
                status="paid",
            )
        elif verified.get("status") in {"refunded", "charged_back"}:
            _record_mp_company_receipt(
                db,
                restaurante_id=int(billing.restaurante_id),
                payment_id=str(payment["id"]),
                amount=amount,
                paid_at=dt.datetime.now(dt.timezone.utc),
                plan_code=getattr(current_terms, "plan", None) if current_terms is not None else None,
                payment_method=str(
                    getattr(sub, "payment_method_type", None)
                    or getattr(billing, "payment_method_type", None)
                    or "credit_card"
                ),
                status="refunded",
            )

        # Rejected or pending invoices cannot erase a previously paid period.
        sub.updated_at = dt.datetime.now(dt.timezone.utc)
        db.commit()

    return {"status": "received", "reconciled": True}


def _record_mp_company_receipt(
    db,
    *,
    restaurante_id: int,
    payment_id: str,
    amount: Decimal,
    paid_at: dt.datetime,
    plan_code: str | None,
    payment_method: str,
    status: str,
) -> None:
    """Registra recebimento ou estorno SaaS de forma idempotente no ledger da empresa."""
    external_ref = f"mp_payment:{payment_id}"
    competence = paid_at.astimezone(ZoneInfo("America/Fortaleza")).strftime("%Y-%m")
    existing = (
        db.query(SaaSCompanyReceipt)
        .filter(
            SaaSCompanyReceipt.provider == "mercado_pago",
            SaaSCompanyReceipt.external_reference == external_ref,
        )
        .one_or_none()
    )
    if existing is not None:
        if status == "refunded" and existing.status != "refunded":
            existing.status = "refunded"
        return

    try:
        with db.begin_nested():
            db.add(
                SaaSCompanyReceipt(
                    id=str(uuid.uuid4()),
                    restaurante_id=restaurante_id,
                    source_type="mp_recurring_payment",
                    provider="mercado_pago",
                    external_reference=external_ref,
                    plan_code=plan_code,
                    payment_method=payment_method,
                    status=status,
                    competence_period=competence,
                    gross_amount=amount.quantize(Decimal("0.01")),
                    received_at=paid_at if status == "paid" else None,
                )
            )
            db.flush()
    except IntegrityError:
        pass
