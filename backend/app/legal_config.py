from __future__ import annotations

import datetime as dt
import os
import re
from dataclasses import dataclass

from .tax_ids import is_valid_cnpj, is_valid_cpf, normalize_cnpj, normalize_cpf


DEFAULT_PROVIDER_NAME = "Georlan Gomes e Silva Júnior"
# Select only a complete frozen bundle. The candidate stays off until an
# explicit publication enables the matching backend + frontend build flags.
_PF_BUNDLE_V38 = (
    "3.8",
    "be7f6014f4cdcf41516bc76a1cb774bfb71c9665",
    "db431d6aa89a8d9173c066d5b5161105006f29e7",
)
_PF_BUNDLE_V381 = (
    "3.8.1",
    "203f789e6c1eea3a1893bd1e7482ae0274877525",
    "bf1a0b2a6dfc56417b359e5c0f7b9d97e4855cd4",
)

def select_pf_legal_bundle(prospective: bool) -> tuple[str, str, str]:
    return _PF_BUNDLE_V381 if prospective else _PF_BUNDLE_V38

LEGAL_PF_381_ENABLED = os.getenv("KOMA_LEGAL_PF_381_ENABLED", "false").strip().lower() == "true"
_PF_BUNDLE = select_pf_legal_bundle(LEGAL_PF_381_ENABLED)
LEGAL_VERSION, LEGAL_SOURCE_COMMIT, LEGAL_SOURCE_BLOB_SHA = _PF_BUNDLE

# A futura publicação jurídica deve apontar para o pacote efetivamente
# aprovado para PJ. Alterar apenas variáveis de ambiente não habilita a PJ.
PJ_APPROVED_LEGAL_BUNDLE: tuple[str, str, str] | None = None
PF_381_DOCUMENT_HASHES = {'terms': 'a209c18037590b9cce2b343858bdf3ec23508eaac6f0a20c0699f8e676d776cd', 'commercial': '316891a1939b733cac55a29e720107ce08dd280b6fabf11329c8be720986af81', 'dpa': '9a247899fdd3d7cdb6d2c6db229b0af6479a6f7008564d54d428df1a7e459a3f', 'privacy': '53fadac32032d681666a177d9b46905b102e2a7dca8972acd2713b0abecf74d8'}
_PJ_PREFIX = "KOMA_LEGAL_PROVIDER_PJ_"


@dataclass(frozen=True)
class LegalProviderIdentity:
    name: str
    tax_id: str
    address: str
    location: str
    tax_id_kind: str
    identity_version: str
    trade_name: str | None = None
    representative_name: str | None = None
    representative_role: str | None = None
    effective_at: dt.datetime | None = None

    def receipt_snapshot(self) -> dict[str, object]:
        result: dict[str, object] = {
            "name": self.name,
            "taxId": self.tax_id,
            "taxIdKind": self.tax_id_kind,
            "address": self.address,
            "location": self.location,
            "identityVersion": self.identity_version,
        }
        if self.trade_name:
            result["tradeName"] = self.trade_name
        if self.representative_name and self.representative_role:
            result["representative"] = {
                "name": self.representative_name,
                "role": self.representative_role,
            }
        if self.effective_at:
            result["effectiveAt"] = self.effective_at.isoformat()
        return result


def _optional_env(key: str) -> str | None:
    return os.getenv(key, "").strip() or None


def get_legal_provider_identity(*, at: dt.datetime | None = None) -> LegalProviderIdentity:
    flag = os.getenv(f"{_PJ_PREFIX}ENABLED", "false").strip().lower()
    if flag not in {"true", "false"}:
        raise RuntimeError("Ativação do prestador PJ inválida.")

    bundle = (LEGAL_VERSION, LEGAL_SOURCE_COMMIT, LEGAL_SOURCE_BLOB_SHA)
    bundle_allows_pj = PJ_APPROVED_LEGAL_BUNDLE == bundle
    if flag == "true":
        if not bundle_allows_pj:
            raise RuntimeError("Não há pacote jurídico vigente aprovado para o prestador PJ.")
        return _legal_entity_identity(at=at or dt.datetime.now(dt.timezone.utc))

    if bundle_allows_pj:
        # O rollback operacional precisa recuperar também os termos PF: não
        # emitir comprovante PF sob termos que descrevem uma contraparte PJ.
        raise RuntimeError("O pacote jurídico vigente exige prestador PJ ativo.")

    if bundle != _PF_BUNDLE:
        raise RuntimeError("Pacote jurídico não aprovado para o prestador PF.")

    name = os.getenv("KOMA_LEGAL_PROVIDER_NAME", DEFAULT_PROVIDER_NAME).strip()
    raw_tax_id = os.getenv("KOMA_LEGAL_PROVIDER_TAX_ID", "").strip()
    address = os.getenv("KOMA_LEGAL_PROVIDER_ADDRESS", "").strip()
    location = os.getenv("KOMA_LEGAL_PROVIDER_LOCATION", "Limoeiro do Norte/CE").strip()

    if (
        not name or not re.fullmatch(r"[0-9.\-\s]+", raw_tax_id)
        or not is_valid_cpf(raw_tax_id) or not address or not location
    ):
        raise RuntimeError(
            "Identificação jurídica do prestador incompleta. Configure "
            "KOMA_LEGAL_PROVIDER_NAME, KOMA_LEGAL_PROVIDER_TAX_ID, "
            "KOMA_LEGAL_PROVIDER_ADDRESS e KOMA_LEGAL_PROVIDER_LOCATION."
        )

    return LegalProviderIdentity(
        name=name,
        tax_id=normalize_cpf(raw_tax_id),
        address=address,
        location=location,
        tax_id_kind="cpf",
        identity_version="pf-v1",
    )


def _legal_entity_identity(*, at: dt.datetime) -> LegalProviderIdentity:
    name = _optional_env(f"{_PJ_PREFIX}NAME")
    raw_tax_id = _optional_env(f"{_PJ_PREFIX}TAX_ID")
    address = _optional_env(f"{_PJ_PREFIX}ADDRESS")
    location = _optional_env(f"{_PJ_PREFIX}LOCATION")
    version = _optional_env(f"{_PJ_PREFIX}IDENTITY_VERSION")
    representative_name = _optional_env(f"{_PJ_PREFIX}REPRESENTATIVE_NAME")
    representative_role = _optional_env(f"{_PJ_PREFIX}REPRESENTATIVE_ROLE")
    if (
        not name or not address or not location or not version
        or not re.fullmatch(r"pj-[a-zA-Z0-9._-]{1,64}", version)
        or not is_valid_cnpj(raw_tax_id)
        or bool(representative_name) != bool(representative_role)
    ):
        raise RuntimeError("Identificação jurídica do prestador PJ incompleta ou inválida.")

    raw_effective = _optional_env(f"{_PJ_PREFIX}EFFECTIVE_AT")
    try:
        if not raw_effective or "T" not in raw_effective:
            raise ValueError("missing datetime")
        effective_at = dt.datetime.fromisoformat(raw_effective)
    except ValueError:
        raise RuntimeError("Vigência do prestador PJ inválida.") from None
    if effective_at.utcoffset() is None or at.utcoffset() is None:
        raise RuntimeError("Vigência do prestador PJ exige fuso horário explícito.")
    if at < effective_at:
        raise RuntimeError("O prestador PJ ainda não está vigente.")

    return LegalProviderIdentity(
        name=name,
        tax_id=normalize_cnpj(raw_tax_id),
        address=address,
        location=location,
        tax_id_kind="cnpj",
        identity_version=version,
        trade_name=_optional_env(f"{_PJ_PREFIX}TRADE_NAME"),
        representative_name=representative_name,
        representative_role=representative_role,
        effective_at=effective_at.astimezone(dt.timezone.utc),
    )


def get_pj_transition_readiness(*, at: dt.datetime | None = None) -> dict[str, object]:
    """Read-only readiness check for PF->PJ transition without activating Legal 3.9 or exposing PII."""
    bundle = (LEGAL_VERSION, LEGAL_SOURCE_COMMIT, LEGAL_SOURCE_BLOB_SHA)
    pj_approved_bundle_configured = PJ_APPROVED_LEGAL_BUNDLE == bundle and PJ_APPROVED_LEGAL_BUNDLE is not None
    raw_flag = os.getenv(f"{_PJ_PREFIX}ENABLED", "false").strip().lower()
    pj_flag_enabled = raw_flag == "true"

    try:
        active_provider_kind = get_legal_provider_identity(at=at).tax_id_kind
    except RuntimeError:
        active_provider_kind = "unconfigured"

    missing_or_invalid: list[str] = []
    if not _optional_env(f"{_PJ_PREFIX}NAME"):
        missing_or_invalid.append("NAME")
    if not is_valid_cnpj(_optional_env(f"{_PJ_PREFIX}TAX_ID")):
        missing_or_invalid.append("TAX_ID")
    if not _optional_env(f"{_PJ_PREFIX}ADDRESS"):
        missing_or_invalid.append("ADDRESS")
    if not _optional_env(f"{_PJ_PREFIX}LOCATION"):
        missing_or_invalid.append("LOCATION")
    version = _optional_env(f"{_PJ_PREFIX}IDENTITY_VERSION")
    if not version or not re.fullmatch(r"pj-[a-zA-Z0-9._-]{1,64}", version):
        missing_or_invalid.append("IDENTITY_VERSION")
    rep_name = _optional_env(f"{_PJ_PREFIX}REPRESENTATIVE_NAME")
    rep_role = _optional_env(f"{_PJ_PREFIX}REPRESENTATIVE_ROLE")
    if bool(rep_name) != bool(rep_role):
        missing_or_invalid.append("REPRESENTATIVE")

    raw_effective = _optional_env(f"{_PJ_PREFIX}EFFECTIVE_AT")
    effective_valid = False
    if raw_effective and "T" in raw_effective:
        try:
            parsed_eff = dt.datetime.fromisoformat(raw_effective)
            effective_valid = parsed_eff.utcoffset() is not None
        except ValueError:
            effective_valid = False
    if not effective_valid:
        missing_or_invalid.append("EFFECTIVE_AT")

    pj_env_complete = len(missing_or_invalid) == 0

    technical_blockers: list[dict[str, str]] = []
    if not pj_approved_bundle_configured:
        technical_blockers.append({
            "id": "legal_3_9_bundle_publication",
            "status": "blocked",
            "detail": "PJ_APPROVED_LEGAL_BUNDLE permanece None; Legal 3.8 segue vigente.",
        })
    if not pj_env_complete:
        technical_blockers.append({
            "id": "pj_provider_env_configuration",
            "status": "blocked",
            "detail": f"Variáveis {_PJ_PREFIX}* pendentes/inválidas: {', '.join(missing_or_invalid)}.",
        })
    if not pj_flag_enabled:
        technical_blockers.append({
            "id": "pj_activation_flag",
            "status": "blocked",
            "detail": f"{_PJ_PREFIX}ENABLED=false (virada controlada não ativada).",
        })

    third_party_blockers: list[dict[str, str]] = [
        {
            "id": "simples_nacional_approval",
            "owner": "Receita Federal / Contabilidade",
            "status": "pending",
            "detail": "Processo digital 13031.566402/2026-02 em análise (não deferido).",
        },
        {
            "id": "municipal_registration_nfse",
            "owner": "Município (Limoeiro do Norte/CE) + Fundador",
            "status": "pending",
            "detail": "Confirmação de inscrição municipal, código de serviço e autorização para NFS-e.",
        },
        {
            "id": "asaas_pj_pix_and_webhook_continuity",
            "owner": "Asaas + Fundador",
            "status": "pending",
            "detail": "Cadastro de chave Pix empresarial e comprovação de entrega de webhooks/liquidação pós-conversão.",
        },
        {
            "id": "professional_legal_approval",
            "owner": "Jurídico + Contabilidade",
            "status": "pending",
            "detail": "Aprovação profissional dos 8 documentos da Legal 3.9 em revisão.",
        },
    ]

    return {
        "activeLegalVersion": LEGAL_VERSION,
        "activeProviderKind": active_provider_kind,
        "pjApprovedBundleConfigured": pj_approved_bundle_configured,
        "pjFlagEnabled": pj_flag_enabled,
        "pjEnvComplete": pj_env_complete,
        "missingOrInvalidPjFields": missing_or_invalid,
        "transitionAllowed": bool(pj_approved_bundle_configured and pj_flag_enabled and pj_env_complete),
        "blockers": {
            "thirdParty": third_party_blockers,
            "technical": technical_blockers,
        },
    }
