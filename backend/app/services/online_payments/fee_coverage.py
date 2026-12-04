"""Motor autoritativo de cobertura de tarifa do Pix integrado (B5).

Mantém comissão KÔMA estritamente em R$ 0,00. O acréscimo opcional pertence
exclusivamente à venda do restaurante e é congelado na criação do pedido/cobrança.
"""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal, ROUND_HALF_UP

from sqlalchemy.orm import Session

from ...config import settings
from ...models import RestaurantPaymentFeePolicy

MONEY = Decimal("0.01")
PERCENT_SCALE = Decimal("100")
MAX_PERCENT_FEE = Decimal("10.0000")
MAX_FIXED_FEE = Decimal("20.00")
INTEGRATED_PIX_PROVIDERS = frozenset({"pagbank", "mercado_pago"})
SUPPORTED_FEE_COVERAGE_METHODS = frozenset({"pix"})


class PixFeePolicyValidationError(ValueError):
    """Erro de validação para parâmetros da política de cobertura de tarifa."""


@dataclass(frozen=True)
class PixFeeCoverageQuote:
    policy_mode: str
    percent_fee: Decimal
    fixed_fee: Decimal
    net_order_amount: Decimal
    surcharge_amount: Decimal
    gross_amount: Decimal
    estimated_provider_fee: Decimal
    estimated_net_received: Decimal
    applied: bool


def _money(value: object) -> Decimal:
    return Decimal(str(value or 0)).quantize(MONEY, rounding=ROUND_HALF_UP)


def validate_fee_parameters(
    *,
    payment_method: str,
    policy_mode: str,
    percent_fee: Decimal,
    fixed_fee: Decimal,
) -> tuple[str, str, Decimal, Decimal]:
    method = str(payment_method or "pix").strip().lower()
    if method not in SUPPORTED_FEE_COVERAGE_METHODS:
        raise PixFeePolicyValidationError(
            "Nesta etapa, a cobertura de tarifa é suportada apenas para Pix integrado."
        )
    mode = str(policy_mode or "absorb").strip().lower()
    if mode not in {"absorb", "cover"}:
        raise PixFeePolicyValidationError("Modo de política inválido. Use 'absorb' ou 'cover'.")

    try:
        pct = Decimal(str(percent_fee))
        fix = Decimal(str(fixed_fee))
    except Exception as exc:
        raise PixFeePolicyValidationError("Valores de tarifa inválidos.") from exc

    if not pct.is_finite() or pct < Decimal("0") or pct > MAX_PERCENT_FEE:
        raise PixFeePolicyValidationError(
            f"A tarifa percentual estimada deve estar entre 0,00% e {MAX_PERCENT_FEE:.2f}%."
        )
    if not fix.is_finite() or fix < Decimal("0") or fix > MAX_FIXED_FEE:
        raise PixFeePolicyValidationError(
            f"A tarifa fixa estimada deve estar entre R$ 0,00 e R$ {MAX_FIXED_FEE:.2f}."
        )
    if mode == "cover" and pct == Decimal("0") and fix == Decimal("0"):
        raise PixFeePolicyValidationError(
            "Informe uma tarifa percentual ou fixa maior que zero para cobrir a tarifa no Pix."
        )

    return method, mode, pct.quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP), _money(fix)


def calculate_pix_fee_coverage(
    net_order_amount: object,
    *,
    policy_mode: str,
    percent_fee: object,
    fixed_fee: object = "0.00",
) -> PixFeeCoverageQuote:
    """Calcula o valor bruto autoritativo em centavos (ROUND_HALF_UP).

    Fórmula:
        valor_bruto = (valor_liquido_pretendido + tarifa_fixa) / (1 - tarifa_percentual)
    """
    net_amount = max(Decimal("0.00"), _money(net_order_amount))
    pct = Decimal(str(percent_fee or 0))
    fix = _money(fixed_fee or 0)
    mode = str(policy_mode or "absorb").strip().lower()
    if mode not in {"absorb", "cover"}:
        mode = "absorb"
    if not pct.is_finite() or pct < Decimal("0") or pct > MAX_PERCENT_FEE:
        raise PixFeePolicyValidationError("Tarifa percentual fora dos limites permitidos.")
    if not fix.is_finite() or fix < Decimal("0") or fix > MAX_FIXED_FEE:
        raise PixFeePolicyValidationError("Tarifa fixa fora dos limites permitidos.")

    rate = pct / PERCENT_SCALE
    if net_amount <= Decimal("0.00"):
        return PixFeeCoverageQuote(
            policy_mode=mode,
            percent_fee=pct,
            fixed_fee=fix,
            net_order_amount=Decimal("0.00"),
            surcharge_amount=Decimal("0.00"),
            gross_amount=Decimal("0.00"),
            estimated_provider_fee=Decimal("0.00"),
            estimated_net_received=Decimal("0.00"),
            applied=False,
        )

    if mode == "cover" and (rate > Decimal("0") or fix > Decimal("0")):
        gross_amount = ((net_amount + fix) / (Decimal("1") - rate)).quantize(
            MONEY, rounding=ROUND_HALF_UP
        )
        surcharge = (gross_amount - net_amount).quantize(MONEY, rounding=ROUND_HALF_UP)
        estimated_fee = (gross_amount * rate + fix).quantize(MONEY, rounding=ROUND_HALF_UP)
        estimated_net = max(Decimal("0.00"), (gross_amount - estimated_fee).quantize(MONEY, rounding=ROUND_HALF_UP))
        return PixFeeCoverageQuote(
            policy_mode="cover",
            percent_fee=pct,
            fixed_fee=fix,
            net_order_amount=net_amount,
            surcharge_amount=surcharge,
            gross_amount=gross_amount,
            estimated_provider_fee=estimated_fee,
            estimated_net_received=estimated_net,
            applied=surcharge > Decimal("0.00"),
        )

    estimated_fee = (net_amount * rate + fix).quantize(MONEY, rounding=ROUND_HALF_UP)
    estimated_net = max(Decimal("0.00"), (net_amount - estimated_fee).quantize(MONEY, rounding=ROUND_HALF_UP))
    return PixFeeCoverageQuote(
        policy_mode="absorb",
        percent_fee=pct,
        fixed_fee=fix,
        net_order_amount=net_amount,
        surcharge_amount=Decimal("0.00"),
        gross_amount=net_amount,
        estimated_provider_fee=estimated_fee,
        estimated_net_received=estimated_net,
        applied=False,
    )


def get_pix_fee_policy(db: Session, restaurant_id: int) -> RestaurantPaymentFeePolicy | None:
    return (
        db.query(RestaurantPaymentFeePolicy)
        .filter(
            RestaurantPaymentFeePolicy.restaurante_id == restaurant_id,
            RestaurantPaymentFeePolicy.payment_method == "pix",
        )
        .first()
    )


def resolve_and_quote_pix_fee_coverage(
    db: Session,
    restaurant_id: int,
    *,
    net_order_amount: object,
    provider: str | None,
) -> PixFeeCoverageQuote:
    """Resolve a política ativa do restaurante apenas para Pix integrado e com flag ligada."""
    net_amount = max(Decimal("0.00"), _money(net_order_amount))
    if (
        not settings.PIX_FEE_COVERAGE_ENABLED
        or (provider or "").strip().lower() not in INTEGRATED_PIX_PROVIDERS
    ):
        return calculate_pix_fee_coverage(
            net_amount,
            policy_mode="absorb",
            percent_fee=Decimal("0"),
            fixed_fee=Decimal("0.00"),
        )

    policy = get_pix_fee_policy(db, restaurant_id)
    if policy is None or not bool(policy.enabled) or policy.policy_mode != "cover":
        return calculate_pix_fee_coverage(
            net_amount,
            policy_mode="absorb",
            percent_fee=Decimal(str(policy.percent_fee or 0)) if policy else Decimal("0"),
            fixed_fee=Decimal(str(policy.fixed_fee or 0)) if policy else Decimal("0.00"),
        )

    return calculate_pix_fee_coverage(
        net_amount,
        policy_mode="cover",
        percent_fee=Decimal(str(policy.percent_fee or 0)),
        fixed_fee=Decimal(str(policy.fixed_fee or 0)),
    )


def public_pix_fee_coverage_payload(
    db: Session,
    restaurant_id: int,
    *,
    online_payment_enabled: bool,
    is_direct_pix: bool,
) -> dict[str, object] | None:
    """Retorna metadados públicos somente quando a flag, Pix integrado e política ativa permitem."""
    if not settings.PIX_FEE_COVERAGE_ENABLED or not online_payment_enabled or is_direct_pix:
        return None
    policy = get_pix_fee_policy(db, restaurant_id)
    if policy is None or not bool(policy.enabled) or policy.policy_mode != "cover":
        return None
    pct = Decimal(str(policy.percent_fee or 0))
    fix = _money(policy.fixed_fee or 0)
    if pct <= Decimal("0") and fix <= Decimal("0"):
        return None
    return {
        "enabled": True,
        "policy_mode": "cover",
        "percent_fee": float(pct),
        "fixed_fee": float(fix),
        "estimated": True,
    }
