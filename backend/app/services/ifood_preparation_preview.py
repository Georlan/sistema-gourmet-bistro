"""Local-only preparation for a verified, inactive commercial onboarding.

No route, remote read/write, credentials, operational links, promotion or claim.
The manifest's provenance is declared by an authorized operator, not verified
with iFood. A later confirmation must revalidate the revision, evidence, actor
and exact scope and must remain separate from operational activation.
"""
from hashlib import sha256
import json
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.orm import Session

from ..database import _effective_tenant_id
from ..models import IfoodOnboardingRequest, MarketplaceMerchantBinding
from .ifood_catalog_linking import _normalize_path_key, _preview_catalog_links_for_checked_scope
from .ifood_onboarding import STATUS_VERIFIED


class PreparationEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)
    external_path_key: str = Field(min_length=36, max_length=110)
    local_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")

    @field_validator("external_path_key")
    @classmethod
    def canonical_path(cls, value):
        if _normalize_path_key(value) != value:
            raise ValueError("Informe os UUIDs exatos do caminho do item.")
        return value

    @field_validator("local_id")
    @classmethod
    def canonical_local_id(cls, value):
        if value.strip() != value:
            raise ValueError("Informe o ID local exato.")
        return value


class PreparationManifest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)
    merchant_id: str = Field(min_length=36, max_length=36)
    onboarding_id: str = Field(min_length=36, max_length=36)
    binding_id: str = Field(min_length=36, max_length=36)
    source: Literal["owner_authorized_manifest"]
    evidence_reference: str = Field(pattern=r"^(?:ticket:[0-9]{5,18}|sha256:[0-9a-f]{64})$")
    entries: tuple[PreparationEntry, ...] = Field(min_length=1, max_length=500, strict=False)

    @field_validator("merchant_id", "onboarding_id", "binding_id")
    @classmethod
    def canonical_merchant(cls, value):
        if str(UUID(value)) != value or not UUID(value).int:
            raise ValueError("Identidade inválida.")
        return value

    @field_validator("evidence_reference")
    @classmethod
    def nonblank_evidence(cls, value):
        if len(value.strip()) < 10 or value != value.strip():
            raise ValueError("Informe a referência da evidência de autorização, sem credenciais.")
        return value


def _digest(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()


def preview_preparation(db: Session, *, restaurant_id: int, manifest: PreparationManifest):
    """Verify the exact inactive binding and project de-para without mutating any record."""
    if (type(restaurant_id) is not int or restaurant_id <= 0 or restaurant_id in {1, 6}
            or _effective_tenant_id(db) != restaurant_id):
        raise ValueError("Restaurante não elegível para preparação.")
    with db.no_autoflush:
        # Same lock order as onboarding revocation: request, then binding.
        request = db.query(IfoodOnboardingRequest).filter_by(
            id=manifest.onboarding_id, restaurante_id=restaurant_id, merchant_id=manifest.merchant_id,
            binding_id=manifest.binding_id, status=STATUS_VERIFIED,
        ).populate_existing().with_for_update(read=True).one_or_none()
        if request is None:
            raise ValueError("Solicitação verificada da unidade exata não encontrada.")
        rows = db.query(MarketplaceMerchantBinding).filter(
            MarketplaceMerchantBinding.restaurante_id == restaurant_id,
            MarketplaceMerchantBinding.provider == "ifood",
            MarketplaceMerchantBinding.active.is_(True)
            | (MarketplaceMerchantBinding.authorization_status != "not_connected"),
        ).populate_existing().with_for_update(read=True).limit(2).all()
        binding = rows[0] if len(rows) == 1 else None
        if (binding is None or binding.id != manifest.binding_id or binding.merchant_id != manifest.merchant_id
                or binding.environment != "production" or binding.active is not False or binding.auto_accept is not False
                or binding.authorization_status != "authorized" or not isinstance(binding.authorized_modules, dict)
                or not all(binding.authorized_modules.get(key) is True for key in ("events", "order"))):
            raise ValueError("Confira o vínculo comercial autorizado e inativo da unidade.")
        entries = [entry.model_dump() for entry in manifest.entries]
        projection = _preview_catalog_links_for_checked_scope(
            db, restaurant_id=restaurant_id, clean_merchant=manifest.merchant_id,
            entries=entries, provider="ifood", allow_overwrite=False,
        )
        # Require the whole parent chain in the manifest; avoid mistaking a
        # partial graph for a usable preparation. No remote completeness claim.
        paths = {entry["external_path_key"] for entry in entries}
        missing_parents = sorted({path for path in paths if "/" in path and path.rsplit("/", 1)[0] not in paths})
        if missing_parents:
            projection["conflicts"].extend({"external_path_key": path, "reason": "manifest_parent_required"}
                                           for path in missing_parents)
            projection["new"] = [row for row in projection["new"] if row["external_path_key"] not in missing_parents]
            projection["existing"] = [row for row in projection["existing"] if row["external_path_key"] not in missing_parents]
        revision = f"{binding.id}:{binding.updated_at.isoformat()}"
        evidence_digest = _digest(manifest.evidence_reference)
        material = [restaurant_id, request.id, manifest.merchant_id, revision, request.updated_at.isoformat(),
                    manifest.source, evidence_digest, entries, projection]
        # Unknown local IDs are untrusted inputs. Keep the path/reason but do
        # not reflect arbitrary strings from a malformed manifest in responses.
        for conflict in projection["conflicts"]:
            conflict.pop("local_id", None)
        return {
            "state": "preparacao_com_conflitos" if projection["conflicts"] else "preparacao_estrutural_previa",
            "scope": {"restaurant_id": restaurant_id, "merchant_id": manifest.merchant_id,
                      "binding_id": binding.id, "binding_revision": revision, "onboarding_id": request.id},
            "preview_id": _digest(material),
            "source_verification": "declarada_nao_verificada_no_ifood",
            "evidence_digest": evidence_digest,
            "promotion": "blocked", "commercial_ready": False, "applied": False,
            "message": "Preparação local; integração comercial não ativada.",
            "blockers": ["manifest_source_unverified", "catalog_completeness_unverified", "operational_release_blocked"]
                        + (["mapping_conflicts"] if projection["conflicts"] else []),
            **projection,
        }
