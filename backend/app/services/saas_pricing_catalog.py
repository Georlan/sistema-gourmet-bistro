"""Catálogo versionado de tarifas e motor autoritativo de preços por meio de pagamento SaaS."""
from __future__ import annotations

import datetime as dt
import os
from dataclasses import dataclass
from zoneinfo import ZoneInfo
from decimal import Decimal, ROUND_HALF_UP
from typing import Any, Literal

from ..subscription import (
    ANNUAL_DISCOUNT_RATE,
    FOUNDERS_MONTHLY_PRICE,
    subscription_annual_total,
    subscription_monthly_price,
)
from .saas_billing_policy import SAAS_TRIAL_DAYS

_MONEY_QUANTUM = Decimal("0.01")
_PERCENT_SCALE = Decimal("1")

FixedFeeIncidence = Literal["per_charge", "per_installment", "none"]
AbsorptionPolicy = Literal["absorb", "pass_through", "partial"]
AvailabilityStatus = Literal["available", "pending_homologation", "blocked_kyc"]


@dataclass(frozen=True)
class FeeScheduleRule:
    id: str
    catalog_version: str
    provider: str
    method: str  # pix | pix_automatic | boleto | credit_card
    cycle: str  # monthly | annual | any
    installments_min: int
    installments_max: int
    percent_fee: Decimal | None
    fixed_fee: Decimal | None
    fixed_fee_incidence: FixedFeeIncidence
    effective_from: dt.date
    effective_until: dt.date | None
    settlement_days: int | None
    absorption_policy: AbsorptionPolicy
    partial_absorption_share: Decimal = Decimal("0.00")
    is_promotional: bool = False
    notes: str = ""
    source: str = "Painel Asaas KÔMA — Taxas e prazos, 30/11/2026"
    verification: Literal["account_observed", "unverified"] = "account_observed"


FEE_CATALOG_VERSION = "2026-11-asaas-v3"

# Referência comercial Asaas (conta KÔMA em 29/11/2026 + fallback padrão após 28/02/2027).
# Tarifas promocionais nunca são tratadas como constantes permanentes.
FEE_SCHEDULE_RULES: tuple[FeeScheduleRule, ...] = (
    # Pix dinâmico, por cobrança recebida. As regras de Pix estático são distintas.
    FeeScheduleRule(
        id="asaas-pix-dynamic-promo-202702",
        catalog_version=FEE_CATALOG_VERSION,
        provider="asaas",
        method="pix",
        cycle="any",
        installments_min=1,
        installments_max=1,
        percent_fee=Decimal("0"),
        fixed_fee=Decimal("0.79"),
        fixed_fee_incidence="per_charge",
        effective_from=dt.date(2026, 11, 1),
        effective_until=dt.date(2027, 2, 28),
        settlement_days=0,
        absorption_policy="absorb",
        is_promotional=True,
    ),
    FeeScheduleRule(
        id="asaas-pix-dynamic-standard",
        catalog_version=FEE_CATALOG_VERSION,
        provider="asaas",
        method="pix",
        cycle="any",
        installments_min=1,
        installments_max=1,
        percent_fee=Decimal("0"),
        fixed_fee=Decimal("1.59"),
        fixed_fee_incidence="per_charge",
        effective_from=dt.date(2027, 3, 1),
        effective_until=None,
        settlement_days=0,
        absorption_policy="absorb",
    ),
    # --- Pix Automático (dependente de KYC/Open Finance + homologação) ---
    FeeScheduleRule(
        id="asaas-pix-automatic",
        catalog_version=FEE_CATALOG_VERSION,
        provider="asaas",
        method="pix_automatic",
        cycle="monthly",
        installments_min=1,
        installments_max=1,
        percent_fee=None,
        fixed_fee=None,
        fixed_fee_incidence="none",
        effective_from=dt.date(2026, 11, 1),
        effective_until=None,
        settlement_days=None,
        absorption_policy="pass_through",
        notes="Tarifa e permissão Pix Automático não habilitadas na conta Asaas (HTTP 403 em /v3/pix/automatic/authorizations).",
        source="Asaas GET /v3/pix/automatic/authorizations -> 403",
        verification="unverified",
    ),
    # --- Cartão de Débito (tarifa padrão Asaas confirmada em /v3/myAccount/fees; fluxo em homologação) ---
    FeeScheduleRule(
        id="asaas-debit-card-standard",
        catalog_version=FEE_CATALOG_VERSION,
        provider="asaas",
        method="debit_card",
        cycle="any",
        installments_min=1,
        installments_max=1,
        percent_fee=Decimal("0.0189"),
        fixed_fee=Decimal("0.35"),
        fixed_fee_incidence="per_charge",
        effective_from=dt.date(2026, 11, 1),
        effective_until=None,
        settlement_days=1,
        absorption_policy="pass_through",
        notes="Tarifa padrão debitCard confirmada na conta Asaas; sujeito a restrição de recorrência sem captura antecipada.",
        source="Asaas GET /v3/myAccount/fees (debitCard)",
        verification="verified",
    ),
    # --- Boleto Bancário (promo R$ 0,79 até 28/02/2027; padrão R$ 1,59 depois) ---
    FeeScheduleRule(
        id="asaas-boleto-promo-202702",
        catalog_version=FEE_CATALOG_VERSION,
        provider="asaas",
        method="boleto",
        cycle="any",
        installments_min=1,
        installments_max=1,
        percent_fee=Decimal("0.0000"),
        fixed_fee=Decimal("0.79"),
        fixed_fee_incidence="per_charge",
        effective_from=dt.date(2026, 11, 1),
        effective_until=dt.date(2027, 2, 28),
        settlement_days=1,
        absorption_policy="pass_through",
        is_promotional=True,
        notes="Tarifa promocional Asaas válida até 28/02/2027.",
    ),
    FeeScheduleRule(
        id="asaas-boleto-standard",
        catalog_version=FEE_CATALOG_VERSION,
        provider="asaas",
        method="boleto",
        cycle="any",
        installments_min=1,
        installments_max=1,
        percent_fee=Decimal("0.0000"),
        fixed_fee=Decimal("1.59"),
        fixed_fee_incidence="per_charge",
        effective_from=dt.date(2027, 3, 1),
        effective_until=None,
        settlement_days=1,
        absorption_policy="pass_through",
        is_promotional=False,
        notes="Tarifa padrão Asaas após término da promoção em 28/02/2027.",
    ),
    # --- Cartão de crédito à vista (1,99% + R$ 0,49 até 28/02/2027; 2,99% + R$ 0,49 depois) ---
    FeeScheduleRule(
        id="asaas-card-1x-promo-202702",
        catalog_version=FEE_CATALOG_VERSION,
        provider="asaas",
        method="credit_card",
        cycle="any",
        installments_min=1,
        installments_max=1,
        percent_fee=Decimal("0.0199"),
        fixed_fee=Decimal("0.49"),
        fixed_fee_incidence="per_charge",
        effective_from=dt.date(2026, 11, 1),
        effective_until=dt.date(2027, 2, 28),
        settlement_days=32,
        absorption_policy="pass_through",
        is_promotional=True,
        notes="Cartão à vista promo Asaas (32 dias; válida até 28/02/2027).",
    ),
    FeeScheduleRule(
        id="asaas-card-1x-standard",
        catalog_version=FEE_CATALOG_VERSION,
        provider="asaas",
        method="credit_card",
        cycle="any",
        installments_min=1,
        installments_max=1,
        percent_fee=Decimal("0.0299"),
        fixed_fee=Decimal("0.49"),
        fixed_fee_incidence="per_charge",
        effective_from=dt.date(2027, 3, 1),
        effective_until=None,
        settlement_days=32,
        absorption_policy="pass_through",
        is_promotional=False,
        notes="Cartão à vista padrão Asaas após 28/02/2027.",
    ),
    # --- Cartão de crédito 2 a 6 parcelas (2,49% + R$ 0,49 até 28/02/2027; 3,49% depois) ---
    FeeScheduleRule(
        id="asaas-card-2to6x-promo-202702",
        catalog_version=FEE_CATALOG_VERSION,
        provider="asaas",
        method="credit_card",
        cycle="annual",
        installments_min=2,
        installments_max=6,
        percent_fee=Decimal("0.0249"),
        fixed_fee=Decimal("0.49"),
        fixed_fee_incidence="per_charge",
        effective_from=dt.date(2026, 11, 1),
        effective_until=dt.date(2027, 2, 28),
        settlement_days=32,
        absorption_policy="pass_through",
        is_promotional=True,
        notes="Parcelamento anual cartão 2-6x promo Asaas (até 28/02/2027).",
    ),
    FeeScheduleRule(
        id="asaas-card-2to6x-standard",
        catalog_version=FEE_CATALOG_VERSION,
        provider="asaas",
        method="credit_card",
        cycle="annual",
        installments_min=2,
        installments_max=6,
        percent_fee=Decimal("0.0349"),
        fixed_fee=Decimal("0.49"),
        fixed_fee_incidence="per_charge",
        effective_from=dt.date(2027, 3, 1),
        effective_until=None,
        settlement_days=32,
        absorption_policy="pass_through",
        is_promotional=False,
        notes="Parcelamento anual cartão 2-6x padrão Asaas após 28/02/2027.",
    ),
    # --- Cartão de crédito 7 a 12 parcelas (2,99% + R$ 0,49 até 28/02/2027; 3,99% depois) ---
    FeeScheduleRule(
        id="asaas-card-7to12x-promo-202702",
        catalog_version=FEE_CATALOG_VERSION,
        provider="asaas",
        method="credit_card",
        cycle="annual",
        installments_min=7,
        installments_max=12,
        percent_fee=Decimal("0.0299"),
        fixed_fee=Decimal("0.49"),
        fixed_fee_incidence="per_charge",
        effective_from=dt.date(2026, 11, 1),
        effective_until=dt.date(2027, 2, 28),
        settlement_days=32,
        absorption_policy="pass_through",
        is_promotional=True,
        notes="Parcelamento anual cartão 7-12x promo Asaas (até 28/02/2027).",
    ),
    FeeScheduleRule(
        id="asaas-card-7to12x-standard",
        catalog_version=FEE_CATALOG_VERSION,
        provider="asaas",
        method="credit_card",
        cycle="annual",
        installments_min=7,
        installments_max=12,
        percent_fee=Decimal("0.0399"),
        fixed_fee=Decimal("0.49"),
        fixed_fee_incidence="per_charge",
        effective_from=dt.date(2027, 3, 1),
        effective_until=None,
        settlement_days=32,
        absorption_policy="pass_through",
        is_promotional=False,
        notes="Parcelamento anual cartão 7-12x padrão Asaas após 28/02/2027.",
    ),
)


def _quantize_money(value: Decimal) -> Decimal:
    return value.quantize(_MONEY_QUANTUM, rounding=ROUND_HALF_UP)


def resolve_fee_rule(
    *,
    method: str,
    cycle: str,
    installments: int = 1,
    provider: str = "asaas",
    as_of: dt.date | None = None,
    standard_reference: bool = False,
) -> FeeScheduleRule:
    ref_date = as_of or dt.datetime.now(ZoneInfo("America/Fortaleza")).date()
    clean_method = method.strip().lower()
    clean_cycle = "annual" if cycle.strip().lower() in {"annual", "anual"} else "monthly"

    future_standard = []
    for rule in FEE_SCHEDULE_RULES:
        if rule.provider != provider or rule.method != clean_method:
            continue
        if rule.cycle not in {"any", clean_cycle}:
            continue
        if not (rule.installments_min <= installments <= rule.installments_max):
            continue
        if standard_reference and rule.is_promotional:
            continue
        if ref_date < rule.effective_from:
            if standard_reference:
                future_standard.append(rule)
            continue
        if rule.effective_until is not None and ref_date > rule.effective_until:
            continue
        return rule

    if future_standard:
        return min(future_standard, key=lambda rule: rule.effective_from)

    raise ValueError(
        f"Regra de tarifa não cadastrada para provider={provider}, method={clean_method}, cycle={clean_cycle}, installments={installments}."
    )


def calculate_final_price(
    *,
    net_desired: Decimal,
    rule: FeeScheduleRule,
    installments: int = 1,
    force_absorb: bool = False,
) -> dict[str, Decimal | int | str | tuple[Decimal, ...] | None]:
    """A absorção parcial incide sobre a tarifa efetiva estimada do provedor."""
    base_net = max(Decimal("0.00"), _quantize_money(Decimal(str(net_desired))))
    count = max(1, int(installments))
    policy = "absorb" if force_absorb else rule.absorption_policy
    known_fee = rule.percent_fee is not None and rule.fixed_fee is not None
    final_total = base_net
    fixed_total = None
    fee_total = None

    if known_fee:
        rate = rule.percent_fee
        fixed = rule.fixed_fee
        if not Decimal("0") <= rate < _PERCENT_SCALE or fixed < 0:
            raise ValueError("Tarifa do provedor inválida.")
        multiplier = {"per_charge": 1, "per_installment": count, "none": 0}[rule.fixed_fee_incidence]
        fixed_total = _quantize_money(fixed * multiplier)
        absorption = {
            "absorb": Decimal("1"),
            "pass_through": Decimal("0"),
            "partial": rule.partial_absorption_share,
        }[policy]
        if not Decimal("0") <= absorption <= _PERCENT_SCALE:
            raise ValueError("Percentual de absorção inválido.")
        passed_share = _PERCENT_SCALE - absorption
        if base_net:
            final_total = _quantize_money(
                (base_net + fixed_total * passed_share) / (_PERCENT_SCALE - rate * passed_share)
            )
        fee_total = _quantize_money(final_total * rate + fixed_total) if final_total else Decimal("0.00")
    elif policy != "absorb":
        raise ValueError("Não é permitido repassar tarifa ainda não verificada.")

    cents, remainder = divmod(int(final_total * 100), count)
    installments_amounts = tuple(
        Decimal(cents + (index < remainder)).scaleb(-2) for index in range(count)
    )
    surcharge = final_total - base_net
    return {
        "net_desired": base_net,
        "fixed_fee_total": fixed_total,
        "percent_fee": rule.percent_fee,
        "surcharge": surcharge,
        "final_total": final_total,
        "installment_amount": installments_amounts[0],
        "installment_amounts": installments_amounts,
        "installments": count,
        "applied_policy": policy,
        "estimated_fee": fee_total,
        "estimated_net": final_total - fee_total if fee_total is not None else None,
        "absorbed_fee": fee_total - surcharge if fee_total is not None else None,
    }


def _flag_enabled(name: str, default: bool = False) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def method_availability_flags() -> dict[str, tuple[bool, AvailabilityStatus, str | None]]:
    """Retorna disponibilidade real sem nunca simular métodos ainda bloqueados/não homologados."""
    from .saas_billing_provider import resolve_active_saas_provider

    provider = resolve_active_saas_provider()
    asaas_live = provider == "asaas"
    pix_available = provider != "unavailable"
    pix_status = "available" if pix_available else "pending_homologation"
    pix_reason = {
        "unavailable": "Pix temporariamente indisponível.",
        "manual_pix": "Contingência Pix pós-trial auditada ativa até liberação final do gateway.",
    }.get(provider)

    # Métodos adicionais suportados pela API Asaas v3 são controlados por flags explícitas
    # (desligadas por padrão em produção até homologação/autorização comercial).
    boleto_enabled = _flag_enabled("KOMA_SAAS_ASAAS_BOLETO_ENABLED", False)
    card_enabled = _flag_enabled("KOMA_SAAS_ASAAS_CREDIT_CARD_ENABLED", False)
    # Cartão de débito não é suportado diretamente no payload da API Asaas (/v3/payments ou /v3/subscriptions);
    # apenas via fatura hospedada (invoiceUrl) quando habilitado na conta.
    debit_enabled = False
    # Pix Automático (Jornada 3 /v3/pix/automatic/authorizations) retornou HTTP 403 na conta Asaas KÔMA.
    pix_auto_enabled = False

    return {
        "pix": (pix_available, pix_status, pix_reason),
        "credit_card": (
            bool(asaas_live and card_enabled),
            "available" if (asaas_live and card_enabled) else "pending_homologation",
            None if (asaas_live and card_enabled) else "Em homologação via fatura hospedada Asaas (sem captura antecipada).",
        ),
        "debit_card": (
            bool(asaas_live and debit_enabled),
            "available" if (asaas_live and debit_enabled) else "pending_homologation",
            None
            if (asaas_live and debit_enabled)
            else "Cartão de débito não é suportado diretamente via API Asaas; apenas via fatura hospedada quando habilitado.",
        ),
        "boleto": (
            bool(asaas_live and boleto_enabled),
            "available" if (asaas_live and boleto_enabled) else "pending_homologation",
            None if (asaas_live and boleto_enabled) else "Em homologação no Asaas.",
        ),
        "pix_automatic": (
            bool(asaas_live and pix_auto_enabled),
            "available" if (asaas_live and pix_auto_enabled) else "blocked_kyc",
            None
            if (asaas_live and pix_auto_enabled)
            else "Aguardando desbloqueio KYC/Open Finance (HTTP 403 em /v3/pix/automatic/authorizations) e homologação no Asaas.",
        ),
    }


def estimate_charge_financials(
    *,
    method: str,
    billing_cycle: str,
    net_desired: Decimal,
    installments: int = 1,
    is_founder: bool = False,
    force_absorb: bool = False,
    as_of: dt.date | None = None,
) -> dict[str, Any]:
    """Calcula valor base, repasse permitido, bruto, tarifa estimada do provedor e líquido estimado."""
    clean_method = (method or "pix").strip().lower()
    try:
        rule = resolve_fee_rule(
            method=clean_method,
            cycle=billing_cycle,
            installments=installments,
            as_of=as_of,
            standard_reference=False,
        )
    except ValueError:
        rule = resolve_fee_rule(
            method=clean_method,
            cycle=billing_cycle,
            installments=installments,
            as_of=as_of,
            standard_reference=True,
        )
    quote = calculate_final_price(
        net_desired=net_desired,
        rule=rule,
        installments=installments,
        force_absorb=bool(is_founder or force_absorb),
    )
    return {
        "ruleId": rule.id,
        "catalogVersion": rule.catalog_version,
        "appliedPolicy": quote["applied_policy"],
        "baseAmount": _quantize_money(Decimal(str(quote["net_desired"]))),
        "surchargeAmount": _quantize_money(Decimal(str(quote["surcharge"]))),
        "grossAmount": _quantize_money(Decimal(str(quote["final_total"]))),
        "estimatedFeeAmount": (
            _quantize_money(Decimal(str(quote["estimated_fee"])))
            if quote["estimated_fee"] is not None
            else None
        ),
        "estimatedNetAmount": (
            _quantize_money(Decimal(str(quote["estimated_net"])))
            if quote["estimated_net"] is not None
            else None
        ),
        "absorbedFeeAmount": (
            _quantize_money(Decimal(str(quote["absorbed_fee"])))
            if quote["absorbed_fee"] is not None
            else None
        ),
    }


def build_checkout_payment_options(
    *,
    plan_id: str,
    billing_cycle: str = "mensal",
    as_of: dt.date | None = None,
    net_override: Decimal | None = None,
    is_founder: bool = False,
    force_absorb: bool = False,
) -> dict[str, Any]:
    """Calcula no backend todas as condições comerciais e opções por método para exibição transparente."""
    clean_plan = plan_id.strip().lower()
    if clean_plan not in {"pocket", "pro", "premium"}:
        raise ValueError(f"Plano inválido: {plan_id}")

    clean_cycle = "annual" if billing_cycle.strip().lower() in {"annual", "anual"} else "monthly"
    monthly_base = _quantize_money(Decimal(str(subscription_monthly_price(clean_plan))))
    annual_base = _quantize_money(Decimal(str(subscription_annual_total(clean_plan))))
    annual_discount = _quantize_money(monthly_base * Decimal("12") - annual_base)

    if net_override is not None:
        base_net = _quantize_money(Decimal(str(net_override)))
        effective_monthly = base_net if clean_cycle == "monthly" else _quantize_money(base_net / Decimal("12"))
        effective_annual = base_net if clean_cycle == "annual" else annual_base
    elif is_founder:
        founder_monthly = FOUNDERS_MONTHLY_PRICE
        effective_monthly = founder_monthly
        effective_annual = _quantize_money(founder_monthly * Decimal("12") * (Decimal("1.00") - ANNUAL_DISCOUNT_RATE))
        base_net = effective_monthly if clean_cycle == "monthly" else effective_annual
    else:
        effective_monthly = monthly_base
        effective_annual = annual_base
        base_net = monthly_base if clean_cycle == "monthly" else annual_base

    absorb_all = bool(is_founder or force_absorb)
    avail_map = method_availability_flags()

    specs: list[tuple[str, str, int, str]] = (
        [
            ("pix", "Pix imediato", 1, "Um novo QR Code/Copia e Cola a cada vencimento mensal"),
            ("boleto", "Boleto mensal", 1, "Emissão mensal após os 7 dias grátis"),
            ("credit_card", "Cartão de crédito", 1, "Em homologação sem captura antecipada"),
            ("debit_card", "Cartão de débito", 1, "Em homologação no Asaas"),
            ("pix_automatic", "Pix Automático", 1, "Autorização oficial após liberação da conta"),
        ]
        if clean_cycle == "monthly"
        else [
            ("pix", "Pix imediato anual", 1, "QR Code/Copia e Cola único para 12 meses"),
            ("boleto", "Boleto anual à vista", 1, "Boleto único após os 7 dias grátis"),
            ("credit_card", "Cartão de crédito (1x)", 1, "Cobrança única anual após o trial"),
            ("credit_card", "Cartão de crédito (3x)", 3, "Parcelamento em 3x"),
            ("credit_card", "Cartão de crédito (6x)", 6, "Parcelamento em 6x"),
            ("credit_card", "Cartão de crédito (12x)", 12, "Parcelamento em 12x"),
            ("debit_card", "Cartão de débito", 1, "Em homologação no Asaas"),
        ]
    )

    options: list[dict[str, Any]] = []
    pix_reference_total = base_net
    for method, label, installments, description in specs:
        rule = resolve_fee_rule(
            method=method, cycle=clean_cycle, installments=installments,
            as_of=as_of, standard_reference=True,
        )
        available, status_code, reason = avail_map[method]
        known_fee = rule.percent_fee is not None and rule.fixed_fee is not None
        is_recurring = method in {"credit_card", "pix_automatic"}
        if not known_fee and rule.absorption_policy != "absorb" and not absorb_all:
            options.append(
                {
                    "id": f"{method}-{clean_cycle}-{installments}x",
                    "method": method,
                    "label": label,
                    "description": description,
                    "cycle": clean_cycle,
                    "installments": installments,
                    "installmentAmount": None,
                    "installmentAmounts": [],
                    "totalAmount": None,
                    "surchargeAmount": None,
                    "differenceVsPix": None,
                    "appliedPolicy": rule.absorption_policy,
                    "isRecurring": is_recurring,
                    "feeVerification": rule.verification,
                    "feeSource": rule.source,
                    "feeRuleId": rule.id,
                    "feeCatalogVersion": rule.catalog_version,
                    "isPromotionalFee": rule.is_promotional,
                    "feeEffectiveUntil": rule.effective_until.isoformat() if rule.effective_until else None,
                    "settlementDays": rule.settlement_days,
                    "available": False,
                    "availabilityStatus": status_code,
                    "availabilityReason": reason,
                }
            )
            continue

        quote = calculate_final_price(
            net_desired=base_net,
            rule=rule,
            installments=installments,
            force_absorb=absorb_all,
        )
        final_total = Decimal(str(quote["final_total"]))
        diff_vs_pix = _quantize_money(final_total - pix_reference_total)
        options.append(
            {
                "id": f"{method}-{clean_cycle}-{installments}x",
                "method": method,
                "label": label,
                "description": description,
                "cycle": clean_cycle,
                "installments": installments,
                "installmentAmount": f"{quote['installment_amount']:.2f}",
                "installmentAmounts": [f"{amount:.2f}" for amount in quote["installment_amounts"]],
                "totalAmount": f"{final_total:.2f}",
                "surchargeAmount": f"{quote['surcharge']:.2f}",
                "differenceVsPix": f"{diff_vs_pix:.2f}",
                "appliedPolicy": quote["applied_policy"],
                "isRecurring": is_recurring,
                "feeVerification": rule.verification,
                "feeSource": rule.source,
                "feeRuleId": rule.id,
                "feeCatalogVersion": rule.catalog_version,
                "isPromotionalFee": rule.is_promotional,
                "feeEffectiveUntil": rule.effective_until.isoformat() if rule.effective_until else None,
                "settlementDays": rule.settlement_days,
                "available": available,
                "availabilityStatus": status_code,
                "availabilityReason": reason,
            }
        )

    return {
        "catalogVersion": FEE_CATALOG_VERSION,
        "provider": "asaas",
        "plan": clean_plan,
        "billingCycle": "anual" if clean_cycle == "annual" else "mensal",
        "trialDays": SAAS_TRIAL_DAYS,
        "chargeToday": "0.00",
        "isFounder": is_founder,
        "baseMonthlyPrice": f"{effective_monthly:.2f}",
        "annualDiscountRate": f"{ANNUAL_DISCOUNT_RATE:.2f}",
        "annualDiscountAmount": "0.00" if is_founder or net_override is not None else f"{annual_discount:.2f}",
        "annualTotal": f"{effective_annual:.2f}",
        "netDesiredTotal": f"{base_net:.2f}",
        "renewalTerms": (
            "Renovação anual com aviso prévio; cancelável antes do vencimento sem cobrança futura."
            if clean_cycle == "annual"
            else "Renovação mensal; cancelável a qualquer momento antes do próximo ciclo."
        ),
        "options": options,
    }
