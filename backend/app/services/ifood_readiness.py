"""Read-only, tenant-scoped checks. Neither an OAuth grant nor a provider probe."""
import os
from uuid import UUID

from sqlalchemy import or_
from sqlalchemy.orm import Session

from ..adapters.orders.ifood_api import IfoodApplicationCredentials
from ..application.orders.service import ELIGIBLE_ONLINE_ORDER_ROLES
from ..config import is_homologation_environment, is_production_environment
from ..models import MarketplaceCatalogPendingItem, OpcaoModificador, Produto, Usuario
from .ifood_catalog_linking import load_catalog_mapping_for_merchant
from .ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig, _require_only_binding


# Public portal IDs from the B7 checklist. They are deny-list hints only.
_TEST_APP = UUID("8bc6826f-3cef-4738-a04c-7dfa57214f07")
_COMMERCIAL_APP = UUID("cf78fb43-f763-4af8-8076-6766953784f0")


def pilot_credentials(config: IfoodPilotConfig) -> IfoodApplicationCredentials:
    """Pin the approved commercial client independently of the supplied credential."""
    client = os.getenv("KOMA_IFOOD_CLIENT_ID", "")
    secret = os.getenv("KOMA_IFOOD_CLIENT_SECRET", "")
    if not client.strip() or not secret.strip():
        raise IfoodPilotBlocked("credencial_ausente")
    approved = os.getenv("KOMA_IFOOD_APPROVED_CLIENT_ID", "")
    try:
        app_id = UUID(client.strip())
    except ValueError:
        app_id = None
    if client.strip() != client or secret.strip() != secret:
        raise IfoodPilotBlocked("credencial_divergente")
    if config.environment == "production":
        if not is_production_environment() or app_id == _TEST_APP or client != approved:
            raise IfoodPilotBlocked("credencial_divergente")
    elif not is_homologation_environment() or app_id == _COMMERCIAL_APP or client == approved:
        raise IfoodPilotBlocked("credencial_divergente")
    return IfoodApplicationCredentials(client, secret)


def _catalog_ready(db: Session, cfg: IfoodPilotConfig) -> bool:
    rid, mid = cfg.restaurant_id, str(cfg.merchant_id)
    if db.query(MarketplaceCatalogPendingItem.id).filter_by(
        restaurante_id=rid, merchant_id=mid, provider="ifood", status="pending",
    ).first():
        return False
    try:
        links = load_catalog_mapping_for_merchant(db, restaurant_id=rid, merchant_id=mid).links
    except ValueError:
        return False
    products = {link.local_id for link in links if len(link.path) == 1}
    options = {link.local_id for link in links if len(link.path) > 1}
    paths = {link.path for link in links}
    if not products or any(len(path) > 3 or (len(path) > 1 and path[:-1] not in paths) for path in paths):
        return False
    for model, ids in ((Produto, products), (OpcaoModificador, options)):
        if ids and db.query(model.id).filter(
            model.restaurante_id == rid, model.ativo.is_(True), model.id.in_(ids),
        ).count() != len(ids):
            return False
    return True


def _operation_blocker(db: Session, cfg: IfoodPilotConfig) -> str | None:
    if not _catalog_ready(db, cfg):
        return "catalogo_pendente"
    # Same fallback as OrderApplicationService. No user would leave
    # Comanda.garcom_id null after the provider has already received its ACK.
    if not db.query(Usuario.id).filter(
        Usuario.restaurante_id == cfg.restaurant_id,
        Usuario.status == "ativo",
        or_(Usuario.role.in_(ELIGIBLE_ONLINE_ORDER_ROLES), Usuario.cargo.in_(ELIGIBLE_ONLINE_ORDER_ROLES)),
    ).first():
        return "operador_ausente"
    return None


def verify_preflight(db: Session, cfg: IfoodPilotConfig) -> None:
    """Check the persisted catalog at commercial startup, not on every polling cycle."""
    if not cfg.enabled or cfg.environment != "production":
        raise IfoodPilotBlocked("invalid_pilot_scope")
    _require_only_binding(db, cfg)
    if blocker := _operation_blocker(db, cfg):
        raise IfoodPilotBlocked(blocker)


def diagnose_pilot(db: Session, *, restaurant_id: int, merchant_id: UUID) -> dict:
    """Show every local blocker, even with the opt-in off. Never modify a binding."""
    target = IfoodPilotConfig(restaurant_id, merchant_id, environment="production")
    blockers = []
    if os.getenv("KOMA_IFOOD_PILOT_ENABLED") != "1":
        blockers.append("desligado")
    try:
        pilot_credentials(target)
    except IfoodPilotBlocked as exc:
        blockers.append(str(exc))
    try:
        configured = (
            int(os.getenv("KOMA_IFOOD_PILOT_RESTAURANT_ID", "")),
            UUID(os.getenv("KOMA_IFOOD_PILOT_MERCHANT_ID", "")),
            os.getenv("KOMA_IFOOD_PILOT_ENVIRONMENT"),
        )
    except ValueError:
        configured = None
    if configured != (restaurant_id, merchant_id, "production"):
        blockers.append("escopo_divergente")
    try:
        _require_only_binding(db, target)
    except IfoodPilotBlocked:
        blockers.append("loja_nao_autorizada")
    else:
        if blocker := _operation_blocker(db, target):
            blockers.append(blocker)
    if os.getenv("KOMA_IFOOD_DETAIL_RECOVERY_VERIFIED") != "1":
        blockers.append("recuperacao_pendente")
    return {
        "estado": blockers[0] if blockers else "pronto_para_piloto",
        "bloqueios": blockers,
        "verificacao": "local_sem_chamada_ao_ifood",
        "presenca_configurada": os.getenv("KOMA_IFOOD_PILOT_PRESENCE") == "1",
    }
