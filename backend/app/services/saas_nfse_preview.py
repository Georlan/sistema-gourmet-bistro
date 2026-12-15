"""Projeção interna das faturas SaaS. Sem emissor, escrita ou consulta externa."""
import datetime as dt
from collections import Counter
from zoneinfo import ZoneInfo


def _instant(value):
    try:
        stamp = dt.datetime.fromisoformat(value)
        return stamp if stamp.tzinfo else None
    except (TypeError, ValueError):
        return None


def _name(value):
    return value.strip() if isinstance(value, str) and value.strip() else None


def previews(invoices, terms, tenant_id, conflict):
    rows = [inv for inv in invoices if inv.restaurante_id == tenant_id]
    references = Counter(inv.external_reference for inv in rows)
    payments = Counter(inv.provider_payment_id for inv in rows)
    periods = Counter(inv.period for inv in rows)
    result = {}
    for inv in rows:
        issues = []
        ref = inv.external_reference
        payload = inv.payment_payload if isinstance(inv.payment_payload, dict) else {}
        cycle = payload.get("asaas_paid_cycle")
        cycle = cycle if isinstance(cycle, dict) else {}
        start, end = _instant(cycle.get("start")), _instant(cycle.get("end"))
        month = None
        if start and end and start < end:
            month = start.astimezone(ZoneInfo("America/Fortaleza")).strftime("%Y-%m")
        else:
            issues.append("Ciclo de prestação ausente ou inválido")
        if (ref and references[ref] > 1) or periods[inv.period] > 1 or (
            inv.provider_payment_id and payments[inv.provider_payment_id] > 1
        ):
            issues.append("Possível duplicidade")
        if inv.provider != "asaas" or ref != f"KOMA-SAAS-INV-{tenant_id}-{inv.id}" or not inv.provider_payment_id:
            issues.append("Cobrança sem vínculo Asaas comprovado")
        refund = payload.get("asaas_refund_state") or {}
        if (inv.status == "refunded" or payload.get("refundedAt")
                or payload.get("asaas_settled_partial_refund_total")
                or not isinstance(refund, dict) or refund.get("status") not in (None, "none")
                or any(tag in str(inv.provider_status).upper() for tag in ("REFUND", "CHARGEBACK"))):
            issues.append("Estorno ou contestação a conferir")
        if inv.status != "paid":
            issues.append("Conferir situação da cobrança")
        if conflict:
            issues.append("Conflito comercial")
        provider = customer = gross = None
        accepted = _instant(getattr(terms, "receipt_accepted_at", None))
        if not terms or not terms.protocol or not month or not accepted or accepted > start:
            issues.append("Sem contrato comprovado no início do ciclo")
        elif terms.billing_cycle not in ("mensal", "monthly"):
            issues.append("Fora da mensalidade SaaS")
        else:
            customer = _name(terms.receipt_customer_name)
            name = _name(terms.receipt_provider_name)
            kind = {11: "PF", 14: "PJ"}.get(len(terms.provider_tax_id or ""))
            effective = _instant(terms.receipt_effective_at)
            if name and kind and (
                (kind == "PF" and not terms.receipt_effective_at)
                or (effective and effective <= accepted)
            ):
                provider = f"{name} ({kind})"
            if not provider or not customer:
                issues.append("Identidade ou vigência incompleta")
            if terms.billing_amount > 0:
                gross = f"{terms.billing_amount:.2f}"
            if not gross or inv.subscription_amount != terms.billing_amount:
                issues.append("Mensalidade divergente ou ausente")
            issues.append("Confirmar vínculo do aceite com a fatura")
        issues.append("Validar competência, cadastro fiscal, código e ISS")
        result[inv.id] = dict(provider=provider, customer=customer, gross=gross,
                              cycleMonth=month, issues=issues)
    return result
