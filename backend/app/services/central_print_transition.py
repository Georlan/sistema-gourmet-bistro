"""Safe, transactional Print Agent replacement from the Central control plane.

The printing token owns claim authority. Inventory flags alone never transfer it.
The caller owns commit/rollback and cache invalidation after a successful commit.
"""
from __future__ import annotations

import datetime as dt
from typing import Any

from sqlalchemy import and_, or_
from sqlalchemy.orm import Session

from ..application.printing.failure_lifecycle import actionable_print_failure, print_retry_cutoff
from ..central_control_models import ManagedDevice, RemoteDeviceCommand
from ..models import PrintAgentToken, PrintJob


def assert_no_inflight_print_jobs(
    db: Session,
    *,
    restaurante_id: int,
    token: PrintAgentToken,
) -> None:
    """Fence concurrent claims and refuse retirement until physical work settles.

    The caller must retire the token in this same transaction. Revoking a link
    cannot retract bytes already sent to a spooler or thermal printer, and must
    not prevent the installed agent from reporting its outstanding ACK.
    """
    from .remote_command_engine import RemoteCommandError
    from ..routes.print_agents import _lock_print_agent_admin

    _lock_print_agent_admin(db, restaurante_id)
    locked = db.query(PrintAgentToken).filter(
        PrintAgentToken.id == token.id,
        PrintAgentToken.restaurante_id == restaurante_id,
    ).populate_existing().with_for_update().one_or_none()
    if locked is None:
        raise RemoteCommandError("print_agent_not_found", "Agente não encontrado neste restaurante.", status_code=404)
    active_failure = actionable_print_failure(print_retry_cutoff(dt.datetime.now(dt.timezone.utc)))
    in_flight = db.query(PrintJob.id).filter(
        PrintJob.restaurante_id == restaurante_id,
        or_(PrintJob.agent_id == locked.agent_id, PrintJob.printer_route_agent_id == locked.agent_id),
        or_(
            PrintJob.status.in_(("claimed", "printing")),
            and_(active_failure, PrintJob.printer_endpoint_id.is_not(None), PrintJob.claimed_at.is_not(None)),
        ),
    ).first()
    if in_flight:
        raise RemoteCommandError(
            "print_jobs_in_flight",
            "Há impressão reservada ou sem confirmação neste equipamento. Aguarde ou concilie o resultado antes de revogar; o vínculo não cancela papel já enviado.",
            status_code=409,
        )


def transition_print_agent_replacement(
    db: Session,
    *,
    restaurante_id: int,
    old_device: ManagedDevice,
    new_device: ManagedDevice,
) -> dict[str, Any] | None:
    """Validate and retire only the replaced print token, without committing.

    Generic devices have no Print Agent token and need no printing transition.
    Returned ``transferred_primary`` comes from the canonical token, so callers
    can synchronize inventory. Never copy endpoint IDs/config across computers.
    The old token is retired even when the inventory link is only 'disabled'.
    """
    from .remote_command_engine import RemoteCommandError
    from ..routes.print_agents import (
        UNRESOLVED_JOB_STATUSES,
        _agent_has_multiple_print_queues,
        _agent_printer_state,
        _lock_print_agent_admin,
        _routing_config,
    )

    def reject(code: str, message: str, status_code: int = 409) -> None:
        raise RemoteCommandError(code, message, status_code=status_code)

    if not old_device.print_agent_token_id:
        return None
    if old_device.restaurante_id != restaurante_id or new_device.restaurante_id != restaurante_id:
        reject("replacement_tenant_mismatch", "Os dois equipamentos devem pertencer ao restaurante selecionado.", 404)
    if old_device.id == new_device.id:
        reject("invalid_replacement", "Escolha dois equipamentos diferentes.", 422)
    if not new_device.print_agent_token_id or new_device.device_type not in {"print_agent_pc", "print_agent_android"}:
        reject("replacement_print_agent_required", "Vincule um agente de impressão ativo no computador substituto.")
    if old_device.print_agent_token_id == new_device.print_agent_token_id:
        reject("replacement_token_reused", "Os equipamentos não podem compartilhar o mesmo vínculo de impressão.")
    if new_device.link_state not in {"paired", "active"}:
        reject("replacement_unavailable", "O vínculo do equipamento substituto não está ativo.")

    # Same tenant advisory lock and token row-lock order as transfer-primary.
    # Claimants hold a shared token lock, so a claim already in progress commits
    # before the backlog check; a later stale claimant sees ativo=False.
    _lock_print_agent_admin(db, restaurante_id)
    candidates = (
        db.query(PrintAgentToken)
        .filter(
            PrintAgentToken.restaurante_id == restaurante_id,
            or_(
                PrintAgentToken.id.in_((old_device.print_agent_token_id, new_device.print_agent_token_id)),
                and_(PrintAgentToken.ativo == True, PrintAgentToken.is_primary == True),
            ),
        )
        .order_by(PrintAgentToken.agent_id)
        .populate_existing()
        .with_for_update()
        .all()
    )
    by_id = {row.id: row for row in candidates}
    previous = by_id.get(old_device.print_agent_token_id)
    target = by_id.get(new_device.print_agent_token_id)
    if previous is None or target is None or not target.ativo:
        reject("replacement_print_agent_missing", "Agente original ou substituto ausente ou inativo neste restaurante.", 404)
    primary = [row for row in candidates if row.ativo and row.is_primary]
    if not previous.ativo:
        if (old_device.replaced_by_device_id == new_device.id
                and old_device.link_state in {"disabled", "revoked"}
                and not previous.is_primary):
            return {
                "transferred_primary": bool(target.is_primary),
                "previous_token_id": previous.id,
                "replacement_token_id": target.id,
                "retired_token_hash": previous.token_hash,
                "replayed": True,
            }
        reject("replacement_source_inactive", "O vínculo original mudou. Atualize o inventário antes de substituir.")
    was_primary = bool(previous.is_primary)
    if (was_primary and primary != [previous]) or (not was_primary and target.is_primary):
        reject("replacement_primary_changed", "O computador principal mudou. Confira os vínculos antes de substituir.")

    routes = _routing_config(db, restaurante_id).get("routes", {})
    if any(isinstance(pair, dict) and pair.get("agent_id") == previous.agent_id for pair in routes.values()):
        reject("replacement_has_dedicated_routes", "O computador antigo possui destinos configurados. Preserve as rotas antes de substituir.")
    if _agent_has_multiple_print_queues(previous):
        reject("replacement_has_multiple_queues", "O computador antigo tem mais de uma fila. Preserve as outras impressoras antes de substituir.")
    now = dt.datetime.now(dt.timezone.utc)
    if _agent_printer_state(previous, now)["online"]:
        reject("replacement_source_online", "Desligue o agente antigo e aguarde o painel indicar ausência de comunicação.")
    if previous.pending_command or target.pending_command:
        reject("replacement_command_pending", "Há ação de impressora sem confirmação. Resolva-a antes de substituir.")
    active_remote = db.query(RemoteDeviceCommand.id).filter(
        RemoteDeviceCommand.restaurante_id == restaurante_id,
        RemoteDeviceCommand.device_id.in_((old_device.id, new_device.id)),
        RemoteDeviceCommand.status.in_(("requested", "pending", "delivered", "running")),
    ).first()
    if active_remote:
        reject("replacement_command_pending", "Há comando remoto sem confirmação nos equipamentos selecionados.")
    if not _agent_printer_state(target, now)["printer_dispatchable"]:
        reject("replacement_printer_unverified", "Conecte e confira a impressora do substituto antes da troca.")

    active_failure = actionable_print_failure(print_retry_cutoff(now))
    assigned = db.query(PrintJob.id).filter(
        PrintJob.restaurante_id == restaurante_id,
        or_(PrintJob.agent_id == previous.agent_id, PrintJob.printer_route_agent_id == previous.agent_id),
        or_(
            PrintJob.status.in_(UNRESOLVED_JOB_STATUSES),
            and_(active_failure, PrintJob.printer_endpoint_id.is_not(None), PrintJob.claimed_at.is_not(None)),
        ),
    ).first()
    if assigned:
        reject("replacement_printing_unresolved", "Há impressão pendente ou reservada no computador antigo. Concilie a fila antes de substituir.")

    # No PrintJob changes, requeue, token reactivation, or blanket role updates.
    previous.is_primary = False
    previous.ativo = False
    db.flush()
    if was_primary:
        target.is_primary = True
    db.flush()
    return {
        "transferred_primary": was_primary,
        "previous_token_id": previous.id,
        "replacement_token_id": target.id,
        "retired_token_hash": previous.token_hash,
        "replayed": False,
    }
