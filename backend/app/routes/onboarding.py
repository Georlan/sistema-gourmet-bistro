from __future__ import annotations

import datetime
import hashlib
import json
import math
import uuid
from typing import Any, Literal

from fastapi import APIRouter, Depends, File, HTTPException, Response, UploadFile, status
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from sqlalchemy import func, insert, select, update
from sqlalchemy.orm import Session

from ..catalog_assistance import (
    MAX_CATALOG_SOURCE_SIZE,
    catalog_assistance_requests,
    detect_catalog_source_type,
    safe_catalog_filename,
    utc_now,
)
from ..database import get_db, require_tenant_id
from ..models import (
    ActivityLog,
    Comanda,
    ConfiguracaoRestaurante,
    Mesa,
    Pagamento,
    Produto,
    RestaurantPaymentAccount,
    Restaurante,
    Usuario,
)
from ..restaurant_profile_models import RestauranteOperationProfile
from ..saas_billing_models import SaaSSubscription
from ..security import get_current_user
from ..services.image_optimization import ImageOptimizerBusy, InvalidImage, optimize_image
from ..services.onboarding_readiness import evaluate_operation_readiness
from ..services.operational_modes import explicit_order_types, set_global_order_types
from ..services.signup_notifications import enqueue_onboarding_ready_owner
from ..services.table_bootstrap import bootstrap_standard_tables
from .super_admin_onboarding import DEFAULT_TRIAL_DAYS, restaurant_trials


router = APIRouter(prefix="/api/onboarding", tags=["Onboarding"])

class OnboardingOperationsRequest(BaseModel):
    order_types: list[Literal["consumo_local", "retirada", "delivery"]] = Field(min_length=1)

    model_config = {"extra": "forbid"}


class OnboardingOperationProfileRequest(BaseModel):
    operation_profile: Literal["generic", "pizzaria", "acai", "churrasco", "marmitaria"]

    model_config = {"extra": "forbid"}


class OnboardingTableBootstrapRequest(BaseModel):
    count: int = Field(ge=1, le=300)
    default_capacity: int = Field(default=4, ge=1, le=50)

    model_config = {"extra": "forbid"}


def _as_utc(value: datetime.datetime | None) -> datetime.datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=datetime.timezone.utc)
    return value.astimezone(datetime.timezone.utc)


def _structured_has_items(value: Any) -> bool:
    if value is None:
        return False
    if isinstance(value, (list, tuple, set, dict)):
        return len(value) > 0
    return bool(str(value).strip())


def _trial_status_payload(row: dict[str, Any] | None, *, setup_pending: bool = False) -> dict[str, Any]:
    if not row:
        if setup_pending:
            return {
                "status": "setup",
                "startsAt": None,
                "endsAt": None,
                "daysRemaining": DEFAULT_TRIAL_DAYS,
            }
        return {
            "status": "unavailable",
            "startsAt": None,
            "endsAt": None,
            "daysRemaining": None,
        }

    now = datetime.datetime.now(datetime.timezone.utc)
    starts_at = _as_utc(row.get("trial_started_at"))
    ends_at = _as_utc(row.get("trial_ends_at"))
    stored_status = str(row.get("trial_status") or "active").strip().lower()
    effective_status = stored_status
    days_remaining: int | None = None

    if ends_at is not None:
        seconds_remaining = (ends_at - now).total_seconds()
        days_remaining = max(0, math.ceil(seconds_remaining / 86_400))
        if seconds_remaining <= 0 and stored_status == "active":
            effective_status = "expired"

    return {
        "status": effective_status,
        "startsAt": starts_at.isoformat() if starts_at else None,
        "endsAt": ends_at.isoformat() if ends_at else None,
        "daysRemaining": days_remaining,
    }


def _profile_is_configured(
    restaurant: Restaurante,
    *,
    require_essentials: bool = False,
    require_address: bool = True,
) -> bool:
    """New commercial setup requires identity; preparation mode allows deferring definitive address."""
    socials = getattr(restaurant, "socials", None)
    if isinstance(socials, str):
        try:
            socials = json.loads(socials)
        except (TypeError, ValueError):
            socials = {}
    whatsapp = socials.get("whatsapp") if isinstance(socials, dict) else None
    if require_essentials:
        has_name = bool(str(getattr(restaurant, "nome", "") or "").strip())
        has_whatsapp = bool(str(whatsapp or "").strip())
        has_address = bool(str(getattr(restaurant, "endereco", "") or "").strip())
        if not require_address:
            return has_name and (has_whatsapp or has_address)
        return has_name and has_address and has_whatsapp
    return bool(str(whatsapp or "").strip()) or any(
        bool(str(value).strip())
        for value in (
            restaurant.endereco,
            restaurant.subtitulo,
            restaurant.sobre_nos,
            restaurant.logo_url,
            restaurant.banner_url,
        )
        if value is not None
    )


def _required_progress(steps: dict[str, bool]) -> dict[str, int]:
    """Progresso da implantação sem transformar passos opcionais em bloqueadores."""
    required_ids = ("profile", "hours", "catalog", "operations")
    completed = sum(1 for step_id in required_ids if steps.get(step_id, False))
    total = len(required_ids)
    return {
        "completed": completed,
        "total": total,
        "percent": round((completed / total) * 100),
    }


def _operations_step_is_complete(operations: dict[str, Any]) -> bool:
    """Modalidades salvas concluem o passo; prontidão operacional fica separada.

    Bloqueios de configuração específica, como taxa/cobertura do delivery,
    mapa de mesas ou taxa de serviço, continuam expostos em operations.ready
    e operations.blockers sem reabrir o passo obrigatório de modalidades.
    """
    return bool(operations.get("configured"))


def _require_onboarding_role(current_user: Usuario) -> None:
    role = str(current_user.cargo or current_user.role or "").strip().lower()
    if role not in {"admin", "gerente"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Somente administradores e gerentes podem configurar o onboarding do restaurante.",
        )


def _catalog_assistance_payload(db: Session, tenant_id: int) -> dict[str, Any] | None:
    row = db.execute(
        select(
            catalog_assistance_requests.c.id,
            catalog_assistance_requests.c.original_filename,
            catalog_assistance_requests.c.content_type,
            catalog_assistance_requests.c.file_size,
            catalog_assistance_requests.c.status,
            catalog_assistance_requests.c.created_at,
            catalog_assistance_requests.c.updated_at,
        )
        .where(catalog_assistance_requests.c.restaurante_id == tenant_id)
        .order_by(catalog_assistance_requests.c.created_at.desc())
        .limit(1)
    ).mappings().first()
    if row is None:
        return None
    return {
        "id": str(row["id"]),
        "filename": str(row["original_filename"]),
        "contentType": str(row["content_type"]),
        "fileSize": int(row["file_size"]),
        "status": str(row["status"]),
        "createdAt": _as_utc(row["created_at"]).isoformat() if row["created_at"] else None,
        "updatedAt": _as_utc(row["updated_at"]).isoformat() if row["updated_at"] else None,
    }


@router.post("/catalog-assistance", status_code=status.HTTP_201_CREATED)
async def submit_catalog_assistance(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Recebe PDF/foto do cardápio para implantação assistida pela equipe KÔMA."""
    _require_onboarding_role(current_user)
    if getattr(current_user, "is_support_mode", False):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Modo Suporte pode consultar, mas não alterar o onboarding do cliente.",
        )
    tenant_id = require_tenant_id()
    restaurant = (
        db.query(Restaurante)
        .filter(Restaurante.id == tenant_id)
        .one_or_none()
    )
    if restaurant is None:
        raise HTTPException(status_code=404, detail="Restaurante não encontrado.")

    try:
        content = await file.read(MAX_CATALOG_SOURCE_SIZE + 1)
    finally:
        await file.close()
    if not content:
        raise HTTPException(status_code=422, detail="O arquivo do cardápio está vazio.")
    if len(content) > MAX_CATALOG_SOURCE_SIZE:
        raise HTTPException(
            status_code=413,
            detail="O arquivo deve ter no máximo 10 MB.",
        )
    try:
        content_type = detect_catalog_source_type(file.content_type, content)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    if content_type.startswith("image/"):
        db.rollback()
        try:
            optimized = await run_in_threadpool(optimize_image, content, "catalog_source")
        except InvalidImage as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except ImageOptimizerBusy as exc:
            raise HTTPException(status_code=429, detail=str(exc), headers={"Retry-After": "2"}) from exc
        content, content_type = optimized.content, optimized.content_type

    now = utc_now()
    request_id = str(uuid.uuid4())
    filename = safe_catalog_filename(file.filename, content_type)
    digest = hashlib.sha256(content).hexdigest()

    db.execute(
        update(catalog_assistance_requests)
        .where(
            catalog_assistance_requests.c.restaurante_id == tenant_id,
            catalog_assistance_requests.c.status.in_(("pending", "processing")),
        )
        .values(status="superseded", updated_at=now)
    )
    db.execute(
        insert(catalog_assistance_requests).values(
            id=request_id,
            restaurante_id=tenant_id,
            original_filename=filename,
            content_type=content_type,
            file_size=len(content),
            file_sha256=digest,
            file_content=content,
            status="pending",
            created_at=now,
            updated_at=now,
        )
    )
    db.commit()

    return {
        "id": request_id,
        "filename": filename,
        "contentType": content_type,
        "fileSize": len(content),
        "status": "pending",
        "message": "Cardápio recebido. A equipe KÔMA vai preparar a estrutura para revisão e publicação.",
    }


def _test_order_type_values(order_types: list[str]) -> list[str]:
    values: list[str] = []
    if "consumo_local" in order_types:
        values.append("Consumo no Local")
    if "retirada" in order_types:
        values.append("Retirada")
    if "delivery" in order_types:
        values.extend(["Delivery", "Entrega"])
    return values


def _build_onboarding_status(
    db: Session,
    *,
    current_user: Usuario | Any | None = None,
) -> dict[str, Any]:
    tenant_id = require_tenant_id()
    restaurant = (
        db.query(Restaurante)
        .filter(Restaurante.id == tenant_id)
        .one_or_none()
    )
    if restaurant is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Restaurante não encontrado.",
        )

    profile = (
        db.query(RestauranteOperationProfile)
        .filter(RestauranteOperationProfile.restaurante_id == tenant_id)
        .one_or_none()
    )
    operation_profile = str(profile.profile_key) if profile else "generic"
    config = (
        db.query(ConfiguracaoRestaurante)
        .filter(ConfiguracaoRestaurante.restaurante_id == tenant_id)
        .one_or_none()
    )
    from ..services.restaurant_provisioning import is_provisional_preparation

    provisional_preparation = is_provisional_preparation(db, tenant_id, allow_qa=False)
    subscription = (
        db.query(SaaSSubscription)
        .filter(SaaSSubscription.restaurante_id == tenant_id)
        .one_or_none()
    )
    subscription_status = str(getattr(subscription, "status", "") or "").strip().lower()
    from ..services.acceptance_trial_policy import has_acceptance_anchored_calendar, has_acceptance_setup_completed
    anchor_setup_pending = bool(
        subscription and has_acceptance_anchored_calendar(db,subscription)
        and not has_acceptance_setup_completed(db,subscription)
    )
    commercial_setup_pending = bool(
        anchor_setup_pending or (subscription
        and subscription.trial_started_at is None
        and subscription_status in {"onboarding", "suspended"})
    )
    setup_pending = bool(provisional_preparation or commercial_setup_pending)
    legacy_policy_allowed = bool(
        not provisional_preparation
        and (
            subscription is None
            or subscription.trial_started_at is not None
            or subscription_status not in {"onboarding", "suspended"}
        )
    )

    product_count = int(
        db.query(func.count(Produto.id))
        .filter(Produto.restaurante_id == tenant_id)
        .scalar()
        or 0
    )
    active_product_count = int(
        db.query(func.count(Produto.id))
        .filter(
            Produto.restaurante_id == tenant_id,
            Produto.ativo.is_(True),
        )
        .scalar()
        or 0
    )
    order_count = int(
        db.query(func.count(Comanda.id))
        .filter(Comanda.restaurante_id == tenant_id)
        .scalar()
        or 0
    )
    table_count = int(
        db.query(func.count(Mesa.pk))
        .filter(Mesa.restaurante_id == tenant_id)
        .scalar()
        or 0
    )

    payment_account = (
        db.query(RestaurantPaymentAccount)
        .filter(
            RestaurantPaymentAccount.restaurante_id == tenant_id,
            RestaurantPaymentAccount.provider == "mercado_pago",
            RestaurantPaymentAccount.status == "active",
        )
        .first()
    )
    mercado_pago_connected = bool(
        payment_account
        and payment_account.access_token
        and payment_account.webhook_secret
    )

    operations = evaluate_operation_readiness(
        config=config,
        restaurant=restaurant,
        table_count=table_count,
        legacy_policy_allowed=legacy_policy_allowed,
    )

    trial_row = db.execute(
        select(restaurant_trials).where(restaurant_trials.c.restaurante_id == tenant_id)
    ).mappings().one_or_none()
    trial_snapshot = _trial_status_payload(
        dict(trial_row) if trial_row else None,
        setup_pending=setup_pending,
    )
    onboarding_mode = (
        "commercial"
        if (subscription is not None or provisional_preparation)
        else "administrative"
    )
    trial_started = bool(subscription and subscription.trial_started_at is not None)
    administrative_window_active = bool(
        onboarding_mode == "administrative"
        and trial_snapshot["status"] in {"active", "converted"}
    )
    operation_released = bool((trial_started and not anchor_setup_pending) or administrative_window_active)

    explicit_modes = explicit_order_types(config)
    test_order_detected = False
    if operation_released:
        query = (
            db.query(Comanda)
            .join(
                Pagamento,
                (Pagamento.comanda_id == Comanda.id)
                & (Pagamento.restaurante_id == Comanda.restaurante_id),
            )
            .filter(
                Comanda.restaurante_id == tenant_id,
                Comanda.onboarding_test.is_(True),
                Comanda.fechada.is_(True),
                Pagamento.restaurante_id == tenant_id,
                Pagamento.status == "aprovado",
            )
        )
        test_window_start = (
            subscription.trial_started_at
            if subscription and subscription.trial_started_at is not None
            else (trial_row["trial_started_at"] if trial_row else None)
        )
        if test_window_start is not None:
            query = query.filter(Comanda.criado_em >= test_window_start)
        if explicit_modes:
            query = query.filter(Comanda.tipo.in_(_test_order_type_values(explicit_modes)))
        test_order_detected = query.first() is not None

    steps = {
        "profile": _profile_is_configured(
            restaurant,
            require_essentials=setup_pending,
            # Endereço definitivo não bloqueia preparação nem onboarding comercial antes do trial.
            require_address=not (provisional_preparation or commercial_setup_pending),
        ),
        "hours": _structured_has_items(restaurant.horarios_funcionamento),
        "catalog": active_product_count > 0,
        "operations": _operations_step_is_complete(operations),
        "mercadoPago": mercado_pago_connected,
        "firstOrder": test_order_detected,
    }
    progress = _required_progress(steps)
    configuration_complete = (
        progress["total"] > 0
        and progress["completed"] >= progress["total"]
    )
    ready_to_operate = configuration_complete and operation_released and test_order_detected

    if not configuration_complete:
        release_state = "configuring"
    elif onboarding_mode == "commercial" and (not trial_started or anchor_setup_pending):
        release_state = "awaiting_koma"
    else:
        release_state = "released"

    if subscription_status in {"past_due", "unpaid", "suspended", "canceled"} or trial_snapshot["status"] == "expired":
        canonical_stage = "past_due"
    elif subscription_status == "active" and (subscription.trial_ends_at is None or trial_snapshot["status"] in {"converted", "expired"}):
        canonical_stage = "active"
    elif operation_released:
        canonical_stage = "trialing"
    elif configuration_complete:
        canonical_stage = "pronto_para_teste"
    else:
        canonical_stage = "preparando"

    essential_blockers = [
        key
        for key in ("profile", "hours", "catalog", "operations")
        if not steps[key]
    ]
    blockers = list(essential_blockers)
    if configuration_complete and onboarding_mode == "commercial" and (not trial_started or anchor_setup_pending):
        if provisional_preparation and subscription is None:
            blockers.append("contract")
        blockers.append("trial")
    elif configuration_complete and operation_released and not test_order_detected:
        blockers.append("test_order")

    blockers_now = list(essential_blockers)
    if provisional_preparation and subscription is None:
        blockers_now.append("contract_terms")
    elif onboarding_mode == "commercial" and (not trial_started or anchor_setup_pending):
        blockers_now.append("koma_release")

    from ..services.acceptance_trial_policy import pending_acceptance_trial_preview
    anchor_preview=pending_acceptance_trial_preview(db,subscription)
    return {
        **(anchor_preview or {}),
        "restaurant": {
            "id": str(tenant_id),
            "name": str(restaurant.nome or "Seu restaurante"),
            "slug": str(restaurant.slug or ""),
            "plan": str(restaurant.plano or ""),
            "operationProfile": operation_profile,
        },
        "operator": {
            "name": str(getattr(current_user, "nome", "") or ""),
            "email": str(getattr(current_user, "email", "") or ""),
            "phone": str(getattr(current_user, "telefone", "") or ""),
        }
        if current_user is not None
        else None,
        "trial": trial_snapshot,
        "onboarding": {
            "mode": onboarding_mode,
            "stage": canonical_stage,
            "provisionalPreparation": provisional_preparation,
            "contractLinked": subscription is not None,
            "releaseState": release_state,
            "operationReleased": operation_released,
            "requiresKomaRelease": bool(onboarding_mode == "commercial" and (not trial_started or anchor_setup_pending)),
            "blockersNow": blockers_now,
            "canConfigureLater": [
                "definitive_address",
                "cpf_cnpj_fiscal",
                "online_payment_gateway",
                "thermal_printer",
                "delivery_zones_and_couriers",
                "team_and_waiter_app",
            ],
        },
        "readyForRelease": bool(
            commercial_setup_pending
            and configuration_complete
            and not getattr(current_user, "is_support_mode", False)
        ),
        "trialCanStart": False,
        "payments": {
            "mercadoPagoConnected": mercado_pago_connected,
            "pixOnlineAvailable": mercado_pago_connected,
        },
        "counts": {
            "products": product_count,
            "activeProducts": active_product_count,
            "orders": order_count,
            "tables": table_count,
        },
        "operations": operations,
        "catalogAssistance": _catalog_assistance_payload(db, tenant_id),
        "steps": steps,
        "progress": progress,
        "readiness": {
            "configurationComplete": configuration_complete,
            "trialStarted": trial_started,
            "operationReleased": operation_released,
            **({"acceptanceTrialSetupPending":True} if anchor_setup_pending else {}),
            "readyToOperate": ready_to_operate,
            "blockers": blockers,
        },
    }


def _enqueue_release_ready_owner_notification(
    db: Session,
    snapshot: dict[str, Any],
) -> bool:
    """Persist one idempotent owner alert when commercial setup reaches 4/4."""
    onboarding = snapshot.get("onboarding") or {}
    readiness = snapshot.get("readiness") or {}
    if onboarding.get("mode") != "commercial":
        return False
    if onboarding.get("releaseState") != "awaiting_koma":
        return False
    if readiness.get("configurationComplete") is not True:
        return False

    restaurant = snapshot.get("restaurant") or {}
    return bool(
        enqueue_onboarding_ready_owner(
            db,
            tenant_id=restaurant.get("id"),
            restaurant_name=str(restaurant.get("name") or "Restaurante"),
            plan=restaurant.get("plan"),
        )
    )


@router.post("/qa-menu")
def open_preparation_qa_menu(
    response: Response,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Entrega o link efêmero no próprio painel, sob a sessão operacional do restaurante."""
    _require_onboarding_role(current_user)
    if getattr(current_user, "is_support_mode", False):
        raise HTTPException(403, "Abra o cardápio de teste com uma conta do restaurante.")

    from ..services.restaurant_provisioning import get_or_start_preparation_qa, preparation_qa_menu_path

    restaurant = db.query(Restaurante).filter_by(id=require_tenant_id()).with_for_update().one_or_none()
    if restaurant is None:
        raise HTTPException(404, "Restaurante não encontrado.")
    record = get_or_start_preparation_qa(db, restaurant, actor=str(current_user.id))
    path = preparation_qa_menu_path(restaurant, record)
    db.commit()
    response.headers["Cache-Control"] = "private, no-store"
    return {"path": path, "expiresAt": record["expires_at"]}


@router.get("/status")
def get_onboarding_status(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Project readiness and enqueue the durable owner alert after the 4th item."""
    _require_onboarding_role(current_user)
    snapshot = _build_onboarding_status(db, current_user=current_user)
    if _enqueue_release_ready_owner_notification(db, snapshot):
        db.commit()
    return snapshot


@router.put("/operation-profile")
def update_onboarding_operation_profile(
    payload: OnboardingOperationProfileRequest,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Confirma o tipo operacional do próprio tenant sem alterar catálogo ou preços."""
    _require_onboarding_role(current_user)
    if getattr(current_user, "is_support_mode", False):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Modo Suporte pode consultar, mas não alterar o onboarding do cliente.",
        )

    tenant_id = require_tenant_id()
    restaurant = (
        db.query(Restaurante)
        .filter(Restaurante.id == tenant_id)
        .with_for_update()
        .one_or_none()
    )
    if restaurant is None:
        raise HTTPException(status_code=404, detail="Restaurante não encontrado.")

    profile = (
        db.query(RestauranteOperationProfile)
        .filter(RestauranteOperationProfile.restaurante_id == tenant_id)
        .with_for_update()
        .one_or_none()
    )
    previous = str(profile.profile_key) if profile else "generic"
    next_profile = payload.operation_profile

    if previous != next_profile:
        if profile is None:
            db.add(
                RestauranteOperationProfile(
                    restaurante_id=tenant_id,
                    profile_key=next_profile,
                )
            )
        else:
            profile.profile_key = next_profile

        db.add(
            ActivityLog(
                restaurante_id=tenant_id,
                garcom_id=current_user.id,
                action="ONBOARDING_OPERATION_PROFILE_UPDATE",
                details=json.dumps(
                    {
                        "before": previous,
                        "after": next_profile,
                        "catalog_changed": False,
                    },
                    ensure_ascii=False,
                    separators=(",", ":"),
                ),
            )
        )
        db.commit()

    _maybe_start_trial_after_essential_config(db, current_user)
    return _build_onboarding_status(db, current_user=current_user)


@router.post("/tables/bootstrap")
def bootstrap_onboarding_tables(
    payload: OnboardingTableBootstrapRequest,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Cria em lote as mesas padronizadas faltantes para o salão."""
    _require_onboarding_role(current_user)
    if getattr(current_user, "is_support_mode", False):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Modo Suporte pode consultar, mas não alterar o onboarding do cliente.",
        )

    tenant_id = require_tenant_id()
    config = (
        db.query(ConfiguracaoRestaurante)
        .filter(ConfiguracaoRestaurante.restaurante_id == tenant_id)
        .one_or_none()
    )
    if "consumo_local" not in explicit_order_types(config):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Ative Consumo no local antes de configurar as mesas do salão.",
        )

    try:
        result = bootstrap_standard_tables(
            db,
            tenant_id=tenant_id,
            count=payload.count,
            default_capacity=payload.default_capacity,
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    db.add(
        ActivityLog(
            restaurante_id=tenant_id,
            garcom_id=current_user.id,
            action="ONBOARDING_TABLES_BOOTSTRAP",
            details=json.dumps(
                {
                    "requested_count": result.requested_count,
                    "default_capacity": result.default_capacity,
                    "existing_before": result.existing_before,
                    "created_ids": list(result.created_ids),
                    "total_after": result.total_after,
                    "destructive": False,
                },
                ensure_ascii=False,
                separators=(",", ":"),
            ),
        )
    )
    db.commit()
    return _build_onboarding_status(db, current_user=current_user)


@router.put("/operations")
def update_onboarding_operations(
    payload: OnboardingOperationsRequest,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Persist only the canonical fulfillment policy; specialized settings stay separate."""
    _require_onboarding_role(current_user)
    if getattr(current_user, "is_support_mode", False):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Modo Suporte pode consultar, mas não alterar o onboarding do cliente.",
        )
    tenant_id = require_tenant_id()
    # Shared lock order with the online-channel and physical-salon routes.
    db.query(Restaurante.id).filter(Restaurante.id == tenant_id).with_for_update().one_or_none()
    config = (
        db.query(ConfiguracaoRestaurante)
        .filter(ConfiguracaoRestaurante.restaurante_id == tenant_id)
        .with_for_update(of=ConfiguracaoRestaurante)
        .one_or_none()
    )
    if config is None:
        raise HTTPException(status_code=409, detail="Configurações do restaurante não encontradas.")

    before = explicit_order_types(config)
    after = list(dict.fromkeys(payload.order_types))
    set_global_order_types(config, after)
    db.add(
        ActivityLog(
            restaurante_id=tenant_id,
            garcom_id=current_user.id,
            action="ONBOARDING_OPERATION_MODES_UPDATE",
            details=json.dumps(
                {"before": before, "after": after},
                ensure_ascii=False,
                separators=(",", ":"),
            ),
        )
    )
    db.commit()
    _maybe_start_trial_after_essential_config(db, current_user)
    return _build_onboarding_status(db, current_user=current_user)


def _maybe_start_trial_after_essential_config(db: Session, current_user: Usuario) -> None:
    from ..config import settings

    if settings.KOMA_SAAS_MANUAL_RELEASE_REQUIRED:
        return
    tenant_id = int(current_user.restaurante_id)
    status_snapshot = _build_onboarding_status(db, current_user=current_user)
    if not bool((status_snapshot.get("readiness") or {}).get("configurationComplete")):
        return
    from ..saas_billing_models import SaaSSubscription
    from ..services.billing_service import tenant_commercial_terms
    from ..services.onboarding_trial import ensure_trial_started_after_onboarding

    if tenant_commercial_terms(db, tenant_id) is None:
        return
    sub = db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == tenant_id).one_or_none()
    if sub is not None and sub.trial_started_at is not None:
        from ..services.acceptance_trial_policy import has_acceptance_anchored_calendar, has_acceptance_setup_completed, record_acceptance_setup_completed
        if has_acceptance_anchored_calendar(db,sub) and not has_acceptance_setup_completed(db,sub):
            record_acceptance_setup_completed(db,tenant_id,configuration_complete=True,actor=f"onboarding_complete:{current_user.id}")
        return
    if sub is None or str(sub.status or "").lower() != "onboarding":
        return
    result = ensure_trial_started_after_onboarding(
        db,
        restaurante_id=tenant_id,
        actor=f"onboarding_complete:{current_user.id}",
    )
    if result is not None:
        from ..services.acceptance_trial_policy import record_acceptance_setup_completed
        if result.get("trial_policy") == "acceptance_anchored_v1":
            record_acceptance_setup_completed(db,tenant_id,configuration_complete=True,actor=f"onboarding_complete:{current_user.id}")
        db.commit()


@router.post("/start-trial")
def start_trial_after_readiness(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Legacy route: only the SuperAdmin may release a commercial trial."""
    _require_onboarding_role(current_user)
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="A liberação da operação e dos 7 dias grátis é feita pelo SuperAdmin.",
    )
