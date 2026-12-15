from __future__ import annotations

import datetime as dt
import os
import re
from dataclasses import dataclass

from .tax_ids import is_valid_cnpj, is_valid_cpf, normalize_cnpj, normalize_cpf


DEFAULT_PROVIDER_NAME = "Georlan Gomes e Silva Júnior"
LEGAL_VERSION = "3.8"
LEGAL_SOURCE_COMMIT = "be7f6014f4cdcf41516bc76a1cb774bfb71c9665"
LEGAL_SOURCE_BLOB_SHA = "db431d6aa89a8d9173c066d5b5161105006f29e7"

# A futura publicação jurídica deve apontar para o pacote efetivamente
# aprovado para PJ. Alterar apenas variáveis de ambiente não habilita a PJ.
PJ_APPROVED_LEGAL_BUNDLE: tuple[str, str, str] | None = None
# Lista fechada. Uma troca parcial de versão, commit ou blob não pode
# fazer a configuração PF validar um candidato ainda em revisão.
_PF_BUNDLE = (
    "3.8",
    "be7f6014f4cdcf41516bc76a1cb774bfb71c9665",
    "db431d6aa89a8d9173c066d5b5161105006f29e7",
)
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
