"""Catálogo versionado de tarifas e motor autoritativo de preços por meio de pagamento SaaS."""
from __future__ import annotations

import datetime as dt
import os
from dataclasses import dataclass
from decimal import Decimal, ROUND_HALF_UP
from typing import Any, Literal

from ..config import settings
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
    percent_fee: Decimal
    fixed_fee: Decimal
    fixed_fee_incidence: FixedFeeIncidence
    effective_from: dt.date
    effective_until: dt.date | None
    settlement_days: int
    absorption_policy: AbsorptionPolicy
    partial_absorption_share: Decimal = Decimal("0.00")
    is_promotional: bool = False
    notes: str = ""


FEE_CATALOG_VERSION = "2026-11-asaas-v1"

# Referência comercial Asaas (conta KÔMA em 29/11/2026 + fallback padrão após 28/02/2027).
# Tarifas promocionais nunca são tratadas como constantes permanentes.
FEE_SCHEDULE_RULES: tuple[FeeScheduleRule, ...] = (
    # --- Pix convencional (gratuito; absorvido integralmente) ---
    FeeScheduleRule(
        id="asaas-pix-promo",
        catalog_version=FEE_CATALOG_VERSION,
        provider="asaas",
        method="pix",
        cycle="any",
        installments_min=1,
        installments_max=1,
        percent_fee=Decimal("0.0000"),
        fixed_fee=Decimal("0.00"),
        fixed_fee_incidence="none",
        effective_from=dt.date(2026, 11, 1),
        effective_until=None,
        settlement_days=0,
        absorption_policy="absorb",
        notes="Pix dinâmico gratuito na conta Asaas KÔMA; acréscimo R$ 0,00.",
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
        percent_fee=Decimal("0.0000"),
        fixed_fee=Decimal("0.00"),
        fixed_fee_incidence="none",
        effective_from=dt.date(2026, 11, 1),
        effective_until=None,
        settlement_days=0,
        absorption_policy="absorb",
        notes="Oferta pós-primeiro Pix mediante autorização oficial no Asaas.",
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
) -> FeeScheduleRule:
    ref_date = as_of or dt.datetime.now(dt.timezone.utc).date()
    clean_method = method.strip().lower()
    clean_cycle = "annual" if cycle.strip().lower() in {"annual", "anual"} else "monthly"

    for rule in FEE_SCHEDULE_RULES:
        if rule.provider != provider or rule.method != clean_method:
            continue
        if rule.cycle not in {"any", clean_cycle}:
            continue
        if not (rule.installments_min <= installments <= rule.installments_max):
            continue
        if ref_date < rule.effective_from:
            continue
        if rule.effective_until is not None and ref_date > rule.effective_until:
            continue
        return rule

    raise ValueError(
        f"Regra de tarifa não cadastrada para provider={provider}, method={clean_method}, cycle={clean_cycle}, installments={installments}."
    )


def calculate_final_price(
    *,
    net_desired: Decimal,
    rule: FeeScheduleRule,
    installments: int = 1,
    force_absorb: bool = False,
) -> dict[str, Decimal | int | str]:
    """Aplica gross-up oficial: preco_final = (valor_liquido_desejado + tarifa_fixa_total) / (1 - tarifa_percentual)."""
    base_net = _quantize_money(Decimal(str(net_desired)))
    if base_net <= Decimal("0.00"):
        return {
            "net_desired": Decimal("0.00"),
            "fixed_fee_total": Decimal("0.00"),
            "percent_fee": Decimal("0.0000"),
            "surcharge": Decimal("0.00"),
            "final_total": Decimal("0.00"),
            "installment_amount": Decimal("0.00"),
            "installments": max(1, installments),
            "applied_policy": "absorb",
        }

    fixed_fee_total = (
        rule.fixed_fee * max(1, installments)
        if rule.fixed_fee_incidence == "per_installment"
        else rule.fixed_fee
        if rule.fixed_fee_incidence == "per_charge"
        else Decimal("0.00")
    )
    fixed_fee_total = _quantize_money(fixed_fee_total)

    effective_policy: AbsorptionPolicy = "absorb" if force_absorb else rule.absorption_policy
    if effective_policy == "absorb" or (rule.percent_fee == 0 and fixed_fee_total == 0):
        final_total = base_net
    else:
        denominator = _PERCENT_SCALE - rule.percent_fee
        if denominator <= Decimal("0"):
            raise ValueError("Tarifa percentual inválida (>= 100%).")
        full_gross_up = _quantize_money((base_net + fixed_fee_total) / denominator)
        if effective_policy == "pass_through":
            final_total = full_gross_up
        else:
            share = min(max(rule.partial_absorption_share, Decimal("0.00")), Decimal("1.00"))
            surcharge_full = full_gross_up - base_net
            final_total = _quantize_money(base_net + surcharge_full * (Decimal("1.00") - share))

    # Garantia invariante: se a taxa do provedor é zero (Pix), nunca há acréscimo.
    if rule.percent_fee == 0 and fixed_fee_total == 0:
        final_total = base_net

    surcharge = _quantize_money(max(Decimal("0.00"), final_total - base_net))
    count = max(1, int(installments))
    installment_amount = _quantize_money(final_total / Decimal(count))

    return {
        "net_desired": base_net,
        "fixed_fee_total": fixed_fee_total,
        "percent_fee": rule.percent_fee,
        "surcharge": surcharge,
        "final_total": final_total,
        "installment_amount": installment_amount,
        "installments": count,
        "applied_policy": effective_policy,
    }


def _env_flag(name: str, default: bool = False) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() == "true"


def method_availability_flags() -> dict[str, tuple[bool, AvailabilityStatus, str | None]]:
    """Retorna disponibilidade real sem nunca simular métodos ainda bloqueados/não homologados."""
    asaas_live = _env_flag("KOMA_SAAS_ASAAS_ENABLED", bool(settings.KOMA_SAAS_ASAAS_ENABLED)) and bool(
        (os.getenv("KOMA_SAAS_ASAAS_API_KEY") or settings.KOMA_SAAS_ASAAS_API_KEY or "").strip()
    )
    # Until a verified hosted/recurring flow persists the accepted price and authorization,
    # configuration flags alone cannot publish a payment method.
    boleto_enabled = False
    card_enabled = False
    pix_auto_enabled = False

    return {
        "pix": (
            True,
            "available",
            None if asaas_live else "Contingência Pix pós-trial auditada ativa até liberação final do gateway.",
        ),
        "credit_card": (
            bool(asaas_live and card_enabled),
            "available" if (asaas_live and card_enabled) else "pending_homologation",
            None if (asaas_live and card_enabled) else "Em homologação sem captura antecipada no Asaas.",
        ),
        "boleto": (
            bool(asaas_live and boleto_enabled),
            "available" if (asaas_live and boleto_enabled) else "pending_homologation",
            None if (asaas_live and boleto_enabled) else "Em homologação no Asaas.",
        ),
        "pix_automatic": (
            bool(asaas_live and pix_auto_enabled),
            "available" if (asaas_live and pix_auto_enabled) else "blocked_kyc",
            None if (asaas_live and pix_auto_enabled) else "Aguardando desbloqueio KYC/Open Finance e homologação no Asaas.",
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
            ("pix", "Pix mensal", 1, "Um novo QR Code/Copia e Cola a cada vencimento mensal"),
            ("credit_card", "Cartão de crédito recorrente", 1, "Em homologação sem captura antecipada"),
            ("boleto", "Boleto mensal", 1, "Emissão mensal após os 7 dias grátis"),
            ("pix_automatic", "Pix Automático mensal", 1, "Autorização oficial no primeiro Pix elegível"),
        ]
        if clean_cycle == "monthly"
        else [
            ("pix", "Pix anual à vista", 1, "QR Code/Copia e Cola único para 12 meses"),
            ("credit_card", "Cartão anual à vista (1x)", 1, "Cobrança única anual após o trial"),
            ("credit_card", "Cartão anual em 3x", 3, "Parcelamento em 3x com cálculo transparente"),
            ("credit_card", "Cartão anual em 6x", 6, "Parcelamento em 6x"),
            ("credit_card", "Cartão anual em 12x", 12, "Parcelamento em 12x"),
            ("boleto", "Boleto anual à vista", 1, "Boleto único após os 7 dias grátis"),
        ]
    )

    options: list[dict[str, Any]] = []
    pix_reference_total = base_net
    for method, label, installments, description in specs:
        rule = resolve_fee_rule(method=method, cycle=clean_cycle, installments=installments, as_of=as_of)
        quote = calculate_final_price(
            net_desired=base_net,
            rule=rule,
            installments=installments,
            force_absorb=absorb_all,
        )
        available, status_code, reason = avail_map[method]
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
                "totalAmount": f"{final_total:.2f}",
                "surchargeAmount": f"{quote['surcharge']:.2f}",
                "differenceVsPix": f"{diff_vs_pix:.2f}",
                "appliedPolicy": quote["applied_policy"],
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
