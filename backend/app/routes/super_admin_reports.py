"""Rotas Super Admin para relatórios de inteligência operacional, exportação CSV e fila de ação."""
from __future__ import annotations

import datetime as dt
import re
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status

from ..database import SessionLocal
from ..services.super_admin_reports import (
    REPORT_TIMEZONE,
    ReportTargetNotFoundError,
    ReportValidationError,
    build_activation_report,
    build_business_report,
    build_operation_report,
    build_overview_action_queue,
    build_reliability_report,
    build_report,
    build_support_report,
    export_report_csv,
)
from .super_admin import get_current_admin

try:
    from ..services.super_admin_rbac import (
        has_super_admin_permission as _has_perm,
        require_super_admin_permission as _require_perm,
    )
except ImportError:  # pragma: no cover - fallback antes da integração com RBAC
    _require_perm = None
    _has_perm = None


def _permission_dep(permission: str):
    if _require_perm is not None:
        return _require_perm(permission)
    return get_current_admin


router = APIRouter(prefix="/reports", tags=["SuperAdmin"])

_DATE_ONLY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _parse_bound(raw: Optional[str], *, is_end: bool) -> Optional[dt.datetime]:
    if raw is None:
        return None
    cleaned = raw.strip()
    if not cleaned:
        return None
    try:
        if _DATE_ONLY_RE.fullmatch(cleaned):
            day = dt.date.fromisoformat(cleaned)
            local_dt = dt.datetime(day.year, day.month, day.day, tzinfo=REPORT_TIMEZONE)
            if is_end:
                local_dt = local_dt + dt.timedelta(days=1)
            return local_dt.astimezone(dt.timezone.utc)
        normalized = f"{cleaned[:-1]}+00:00" if cleaned.endswith("Z") else cleaned
        parsed = dt.datetime.fromisoformat(normalized)
        if parsed.tzinfo is None:
            return parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.astimezone(dt.timezone.utc)
    except ValueError as exc:
        field_name = "end" if is_end else "start"
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Parâmetro '{field_name}' inválido. Use ISO-8601 ou YYYY-MM-DD.",
        ) from exc


def _run_domain_report(
    builder,
    *,
    start: Optional[str],
    end: Optional[str],
    tenant_id: Optional[int],
) -> dict:
    start_dt = _parse_bound(start, is_end=False)
    end_dt = _parse_bound(end, is_end=True)
    with SessionLocal() as db:
        try:
            return builder(db, start_dt=start_dt, end_dt=end_dt, tenant_id=tenant_id)
        except ReportValidationError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=str(exc),
            ) from exc
        except ReportTargetNotFoundError as exc:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=str(exc),
            ) from exc


@router.get("/business")
def get_business_report(
    start: Optional[str] = Query(default=None),
    end: Optional[str] = Query(default=None),
    tenant_id: Optional[int] = Query(default=None, gt=0),
    admin: dict = Depends(_permission_dep("reports:business")),
):
    del admin
    return _run_domain_report(build_business_report, start=start, end=end, tenant_id=tenant_id)


@router.get("/activation")
def get_activation_report(
    start: Optional[str] = Query(default=None),
    end: Optional[str] = Query(default=None),
    tenant_id: Optional[int] = Query(default=None, gt=0),
    admin: dict = Depends(_permission_dep("reports:activation")),
):
    del admin
    return _run_domain_report(build_activation_report, start=start, end=end, tenant_id=tenant_id)


@router.get("/operation")
def get_operation_report(
    start: Optional[str] = Query(default=None),
    end: Optional[str] = Query(default=None),
    tenant_id: Optional[int] = Query(default=None, gt=0),
    admin: dict = Depends(_permission_dep("reports:operation")),
):
    del admin
    return _run_domain_report(build_operation_report, start=start, end=end, tenant_id=tenant_id)


@router.get("/reliability")
def get_reliability_report(
    start: Optional[str] = Query(default=None),
    end: Optional[str] = Query(default=None),
    tenant_id: Optional[int] = Query(default=None, gt=0),
    admin: dict = Depends(_permission_dep("reports:reliability")),
):
    del admin
    return _run_domain_report(build_reliability_report, start=start, end=end, tenant_id=tenant_id)


@router.get("/support")
def get_support_report(
    start: Optional[str] = Query(default=None),
    end: Optional[str] = Query(default=None),
    tenant_id: Optional[int] = Query(default=None, gt=0),
    admin: dict = Depends(_permission_dep("reports:support")),
):
    del admin
    return _run_domain_report(build_support_report, start=start, end=end, tenant_id=tenant_id)


@router.get("/{domain}/export.csv")
def export_domain_report_csv(
    domain: Literal["business", "activation", "operation", "reliability", "support"],
    start: Optional[str] = Query(default=None),
    end: Optional[str] = Query(default=None),
    tenant_id: Optional[int] = Query(default=None, gt=0),
    admin: dict = Depends(_permission_dep("reports:export")),
):
    if _has_perm is not None and not _has_perm(admin, f"reports:{domain}"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Acesso negado: papel '{admin.get('sa_role')}' não possui permissão 'reports:{domain}'.",
        )
    start_dt = _parse_bound(start, is_end=False)
    end_dt = _parse_bound(end, is_end=True)
    with SessionLocal() as db:
        try:
            payload = build_report(db, domain, start_dt=start_dt, end_dt=end_dt, tenant_id=tenant_id)
        except ReportValidationError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=str(exc),
            ) from exc
        except ReportTargetNotFoundError as exc:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=str(exc),
            ) from exc

    csv_content = export_report_csv(domain, payload)
    filename = f"koma-report-{domain}.csv"
    return Response(
        content=csv_content.encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


@router.get("/overview-action-queue")
@router.get("/overview/action-queue", include_in_schema=False)
def get_overview_action_queue(
    include_test: bool = Query(default=False),
    admin: dict = Depends(_permission_dep("overview:read")),
):
    del admin
    with SessionLocal() as db:
        return build_overview_action_queue(db, include_test=include_test)
