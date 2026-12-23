"""Multi-agent work coordination board (read via MCP, claim/release via authenticated HTTP)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from .database import tenant_session_scope
from .mcp_db_guard import DEFAULT_STATEMENT_TIMEOUT_MS, configure_readonly_tx
from .mcp_ops_queries import (
    EXCLUDED_PROTECTED_RESTAURANT_IDS,
    _as_utc,
    _discover_restaurant_ids,
)
from .models import SuperAdminAuditLog
from .services.sanitized_ops_notifier import mask_operational_text

CLAIM_ACTION = "AGENT_WORK_CLAIM"
RELEASE_ACTION = "AGENT_WORK_RELEASE"
DEFAULT_CLAIM_TTL_MINUTES = 60
MAX_CLAIM_TTL_MINUTES = 240
PLATFORM_PARTITION_TENANT_ID = 1


def _fold_coordination_rows(rows: list[SuperAdminAuditLog], *, ref_now: datetime) -> dict[str, list[dict[str, Any]]]:
    claims_by_id: dict[str, dict[str, Any]] = {}
    for row in rows:
        data = dict(row.after_data or {}) if isinstance(row.after_data, dict) else {}
        claim_id = str(data.get("claim_id") or "").strip()
        if not claim_id:
            continue
        if row.action == CLAIM_ACTION:
            expires_at = _as_utc(data.get("expires_at"))
            created_at = _as_utc(row.created_at) or ref_now
            claims_by_id[claim_id] = {
                "claim_id": claim_id,
                "actor": str(row.actor),
                "declared_actor": data.get("declared_actor"),
                "tenant_id": data.get("scope_tenant_id"),
                "storage_partition_id": int(row.restaurante_id),
                "scope": str(data.get("scope") or "general"),
                "area": str(data.get("area") or "general"),
                "summary": mask_operational_text(str(row.reason or ""))[:240],
                "claimed_at": created_at.isoformat(),
                "expires_at": expires_at.isoformat() if expires_at is not None else None,
                "_expires_dt": expires_at,
                "released": False,
                "released_at": None,
                "released_by": None,
                "outcome": None,
            }
        elif row.action == RELEASE_ACTION:
            target = claims_by_id.get(claim_id)
            if target is not None:
                target["released"] = True
                target["released_at"] = (_as_utc(row.created_at) or ref_now).isoformat()
                target["released_by"] = str(row.actor)
                target["outcome"] = str(data.get("outcome") or "completed")

    active: list[dict[str, Any]] = []
    expired: list[dict[str, Any]] = []
    released: list[dict[str, Any]] = []

    for item in claims_by_id.values():
        expires_dt = item.pop("_expires_dt", None)
        if item["released"]:
            released.append(item)
        elif expires_dt is not None and expires_dt > ref_now:
            active.append(item)
        else:
            expired.append(item)

    active.sort(key=lambda x: x["claimed_at"], reverse=True)
    expired.sort(key=lambda x: x["claimed_at"], reverse=True)
    released.sort(key=lambda x: x["released_at"] or "", reverse=True)
    return {"active": active, "expired": expired, "released": released}


def _collect_coordination_rows(
    db: Session,
    *,
    partition_ids: list[int],
    statement_timeout_ms: int | None = None,
) -> list[SuperAdminAuditLog]:
    all_rows: list[SuperAdminAuditLog] = []
    for pid in partition_ids:
        with tenant_session_scope(db, pid):
            if statement_timeout_ms is not None:
                configure_readonly_tx(db, statement_timeout_ms=statement_timeout_ms)
            rows = (
                db.query(SuperAdminAuditLog)
                .filter(
                    SuperAdminAuditLog.restaurante_id == pid,
                    SuperAdminAuditLog.action.in_((CLAIM_ACTION, RELEASE_ACTION)),
                )
                .order_by(SuperAdminAuditLog.created_at.asc(), SuperAdminAuditLog.id.asc())
                .limit(200)
                .all()
            )
            all_rows.extend(rows)
    return all_rows


def get_agent_coordination_board(
    db: Session,
    *,
    tenant_id: int | None = None,
    include_recent_released: bool = False,
    now: datetime | None = None,
    statement_timeout_ms: int = DEFAULT_STATEMENT_TIMEOUT_MS,
) -> dict[str, Any]:
    """Read active and optionally released agent work claims in READ ONLY."""
    ref_now = _as_utc(now) or datetime.now(UTC)
    if tenant_id is not None:
        partitions = [int(tenant_id)]
    else:
        discovered = _discover_restaurant_ids(db, exclude=EXCLUDED_PROTECTED_RESTAURANT_IDS, limit=50)
        partitions = sorted({PLATFORM_PARTITION_TENANT_ID, *discovered} - set(EXCLUDED_PROTECTED_RESTAURANT_IDS))

    rows = _collect_coordination_rows(
        db,
        partition_ids=partitions,
        statement_timeout_ms=statement_timeout_ms,
    )
    folded = _fold_coordination_rows(rows, ref_now=ref_now)
    active = folded["active"]
    if tenant_id is not None:
        active = [c for c in active if c.get("tenant_id") in (int(tenant_id), None)]

    result: dict[str, Any] = {
        "status": "normal",
        "observed_at": ref_now.isoformat(),
        "tenant_id": int(tenant_id) if tenant_id is not None else None,
        "active_claims_count": len(active),
        "active_claims": active,
        "expired_claims_count": len(folded["expired"]),
        "coverage": {
            "source": "authoritative_database_readonly",
            "protected_tenants_excluded": True,
            "pii_included": False,
        },
    }
    if include_recent_released:
        result["recent_released"] = folded["released"][:20]
    return result


def claim_agent_work(
    db: Session,
    *,
    actor: str,
    declared_actor: str | None = None,
    scope: str,
    area: str,
    summary: str,
    tenant_id: int | None = None,
    ttl_minutes: int = DEFAULT_CLAIM_TTL_MINUTES,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Register an exclusive non-overlapping agent work claim for up to 240 minutes."""
    if tenant_id in EXCLUDED_PROTECTED_RESTAURANT_IDS:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Tenant ID 6 é operação real protegida e não aceita reivindicação de escrita de agentes.",
        )
    if ttl_minutes < 1 or ttl_minutes > MAX_CLAIM_TTL_MINUTES:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"ttl_minutes deve estar entre 1 e {MAX_CLAIM_TTL_MINUTES}.",
        )

    clean_scope = mask_operational_text(scope).strip()[:120]
    clean_area = mask_operational_text(area).strip().lower()[:64]
    clean_summary = mask_operational_text(summary).strip()[:240]
    if not clean_scope or not clean_area or len(clean_summary) < 3:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="scope, area e summary (>= 3 chars) são obrigatórios.",
        )

    ref_now = _as_utc(now) or datetime.now(UTC)
    storage_rid = int(tenant_id) if tenant_id is not None else PLATFORM_PARTITION_TENANT_ID
    rows = _collect_coordination_rows(db, partition_ids=[storage_rid], statement_timeout_ms=None)
    folded = _fold_coordination_rows(rows, ref_now=ref_now)

    for existing in folded["active"]:
        same_target = (
            existing.get("tenant_id") == (int(tenant_id) if tenant_id is not None else None)
            and str(existing.get("area") or "").lower() == clean_area
            and str(existing.get("scope") or "").lower() == clean_scope.lower()
        )
        if same_target and existing["actor"] != actor:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "code": "CLAIM_CONFLICT",
                    "message": "Já existe claim ativo de outro agente para este escopo.",
                    "existing_claim": existing,
                },
            )

    claim_id = f"claim-{uuid.uuid4().hex[:12]}"
    expires_at = ref_now + timedelta(minutes=ttl_minutes)
    payload_data = {
        "claim_id": claim_id,
        "scope_tenant_id": int(tenant_id) if tenant_id is not None else None,
        "scope": clean_scope,
        "area": clean_area,
        "ttl_minutes": int(ttl_minutes),
        "expires_at": expires_at.isoformat(),
        "declared_actor": mask_operational_text(declared_actor or "")[:80] or None,
    }
    with tenant_session_scope(db, storage_rid):
        entry = SuperAdminAuditLog(
            restaurante_id=storage_rid,
            actor=actor,
            action=CLAIM_ACTION,
            reason=clean_summary,
            after_data=payload_data,
            created_at=ref_now,
        )
        db.add(entry)
        db.commit()

    return {
        "claimed": True,
        "claim_id": claim_id,
        "actor": actor,
        "tenant_id": int(tenant_id) if tenant_id is not None else None,
        "scope": clean_scope,
        "area": clean_area,
        "summary": clean_summary,
        "claimed_at": ref_now.isoformat(),
        "expires_at": expires_at.isoformat(),
    }


def release_agent_work(
    db: Session,
    *,
    actor: str,
    claim_id: str,
    outcome: str = "completed",
    notes: str = "",
    tenant_id: int | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Release an existing agent work claim cleanly."""
    clean_claim_id = str(claim_id or "").strip()
    if not clean_claim_id:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="claim_id obrigatório.")

    ref_now = _as_utc(now) or datetime.now(UTC)
    if tenant_id is not None:
        partitions = [int(tenant_id)]
    else:
        discovered = _discover_restaurant_ids(db, exclude=EXCLUDED_PROTECTED_RESTAURANT_IDS, limit=50)
        partitions = sorted({PLATFORM_PARTITION_TENANT_ID, *discovered} - set(EXCLUDED_PROTECTED_RESTAURANT_IDS))
    rows = _collect_coordination_rows(db, partition_ids=partitions, statement_timeout_ms=None)
    folded = _fold_coordination_rows(rows, ref_now=ref_now)

    target: dict[str, Any] | None = None
    for bucket in (folded["active"], folded["expired"], folded["released"]):
        for item in bucket:
            if item["claim_id"] == clean_claim_id:
                target = item
                break
        if target is not None:
            break

    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Claim não encontrado.")
    if target["released"]:
        return {
            "released": True,
            "already_released": True,
            "claim_id": clean_claim_id,
            "released_at": target["released_at"],
            "outcome": target["outcome"],
        }

    storage_rid = int(target["storage_partition_id"])
    clean_outcome = mask_operational_text(outcome or "completed").strip()[:40] or "completed"
    clean_notes = mask_operational_text(notes or clean_outcome).strip()[:240]

    with tenant_session_scope(db, storage_rid):
        entry = SuperAdminAuditLog(
            restaurante_id=storage_rid,
            actor=actor,
            action=RELEASE_ACTION,
            reason=clean_notes,
            after_data={
                "claim_id": clean_claim_id,
                "outcome": clean_outcome,
                "scope_tenant_id": target.get("tenant_id"),
                "released_at": ref_now.isoformat(),
            },
            created_at=ref_now,
        )
        db.add(entry)
        db.commit()

    return {
        "released": True,
        "already_released": False,
        "claim_id": clean_claim_id,
        "actor": actor,
        "outcome": clean_outcome,
        "released_at": ref_now.isoformat(),
    }
