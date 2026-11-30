#!/usr/bin/env python3
"""Homologação controlada no Sandbox Asaas para cobrança SaaS KÔMA.

Uso seguro:
  KOMA_SAAS_ASAAS_ENABLED=true \
  KOMA_SAAS_ASAAS_ENV=sandbox \
  KOMA_SAAS_ASAAS_API_KEY=... \
  KOMA_SAAS_ASAAS_WEBHOOK_TOKEN=... \
  python backend/scripts/verify_asaas_sandbox.py

Nunca executa em produção nem usa dados de restaurantes reais.
"""
from __future__ import annotations

import datetime as dt
import os
import sys
import uuid
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.services.saas_asaas import SaasAsaasError, SaasAsaasService


def main() -> int:
    asaas = SaasAsaasService()
    if asaas.asaas_env != "sandbox":
        print("ERRO: verify_asaas_sandbox.py exige KOMA_SAAS_ASAAS_ENV=sandbox.", file=sys.stderr)
        return 2
    try:
        asaas._ensure_ready()
    except SaasAsaasError as exc:
        print(f"BLOQUEADO: {exc}", file=sys.stderr)
        return 2

    run_id = uuid.uuid4().hex[:8]
    tenant_id = int(os.getenv("KOMA_SANDBOX_SYNTHETIC_TENANT_ID", "999901"))
    cpf_cnpj = os.getenv("KOMA_SANDBOX_SYNTHETIC_CPF_CNPJ", "24971563792").strip()
    email = os.getenv("KOMA_SANDBOX_SYNTHETIC_EMAIL", f"sandbox+{run_id}@komafood.example").strip()

    print(f"[1/5] Criando/recuperando cliente sintético KOMA-TENANT-{tenant_id} no Sandbox...")
    customer = asaas.ensure_customer(
        tenant_id=tenant_id,
        name=f"Restaurante Sintetico Founder {run_id}",
        cpf_cnpj=cpf_cnpj,
        email=email,
    )
    print("      cliente sintético confirmado")

    ref = f"KOMA-SAAS-SANDBOX-{tenant_id}-{run_id}"
    due_date = dt.date.today() + dt.timedelta(days=1)
    print("[2/5] Emitindo cobrança Pix Founder R$ 79,90...")
    payment = asaas.create_payment(
        customer_id=customer.customer_id,
        value=Decimal("79.90"),
        due_date=due_date,
        description=f"KÔMA Founders Sandbox Smoke {run_id}",
        external_reference=ref,
        billing_type="PIX",
    )
    payment_id = str(payment["id"])
    print(f"      status={payment.get('status')}")

    print("[3/5] Obtendo QR Code Pix e validando recuperação por externalReference...")
    qr = asaas.get_pix_qr_code(payment_id)
    found = asaas.find_payment_by_external_reference(ref)
    if not (qr.get("payload") and qr.get("encodedImage")):
        raise RuntimeError("Pix Sandbox sem imagem ou código copia e cola.")
    if not found or str(found.get("id")) != payment_id:
        raise RuntimeError("Não foi possível recuperar a mesma cobrança por referência.")
    print("      imagem e copia e cola retornados, referência recuperada")

    print("[4/5] Confirmando pagamento via endpoint oficial de Sandbox...")
    confirmed = asaas.confirm_sandbox_payment(payment_id)
    print(f"      confirm_status={confirmed.get('status')}")

    print("[5/5] Consultando estado autoritativo final no Asaas Sandbox...")
    final_payment = asaas.get_payment(payment_id)
    normalized = asaas.normalize_payment(final_payment, pix_qr=qr)
    if (
        normalized.status not in {"CONFIRMED", "RECEIVED"}
        or normalized.gross_amount != Decimal("79.90")
        or normalized.customer_id != customer.customer_id
        or normalized.external_reference != ref
    ):
        raise RuntimeError("Estado, valor ou identidade no Asaas divergiu da cobrança de teste.")
    print(
        f"      final_status={normalized.status} gross={normalized.gross_amount} "
        f"fee={normalized.fee_amount} net={normalized.net_amount}"
    )
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SaasAsaasError as exc:
        print(f"Falha do Asaas Sandbox (HTTP {exc.status_code or 'indisponível'}).", file=sys.stderr)
        raise SystemExit(1) from None
