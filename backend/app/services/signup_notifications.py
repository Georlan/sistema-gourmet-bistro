"""Durable at-least-once delivery, encrypted payloads, bounded retry and lease."""
import asyncio
import datetime as dt
import json
import logging
import os
import re
import threading
import time
import uuid

import httpx
from sqlalchemy import text

from ..config import settings
from ..crypt import decrypt_field, encrypt_field
from ..database import SessionLocal
from ..signup_models import RestaurantSignup, SignupNotification
from .email_delivery import send_email, provider_email_id, record_acceptance
from .worker_telemetry import record_connector_status, record_worker_cycle_async

logger = logging.getLogger(__name__)

_worker_wakeup_loop: asyncio.AbstractEventLoop | None = None
_worker_wakeup_event: asyncio.Event | None = None
_WORKER_MIN_IDLE_SECONDS = 30.0
_WORKER_MAX_IDLE_SECONDS = 300.0
_WORKER_ACTIVE_POLL_SECONDS = 2.0
_CONTRACT_REMINDER_INTERVAL_SECONDS = 1800.0
_CONTRACT_REMINDER_ID_RE = re.compile(r"^contract-offer-(\d+):contract-reminder-")
_monotonic = time.monotonic
_DISPATCH_SUMMARY_LOCK = threading.Lock()
_LAST_DISPATCH_SUMMARY: dict[str, object] = {"handled_errors": 0, "error_codes": []}


def _record_dispatch_summary(handled_errors: int, error_codes: list[str]) -> None:
    with _DISPATCH_SUMMARY_LOCK:
        _LAST_DISPATCH_SUMMARY["handled_errors"] = int(handled_errors)
        _LAST_DISPATCH_SUMMARY["error_codes"] = list(error_codes[:5])


def consume_last_signup_dispatch_summary() -> dict[str, object]:
    with _DISPATCH_SUMMARY_LOCK:
        summary = {
            "handled_errors": int(_LAST_DISPATCH_SUMMARY.get("handled_errors") or 0),
            "error_codes": list(_LAST_DISPATCH_SUMMARY.get("error_codes") or []),
        }
        _LAST_DISPATCH_SUMMARY["handled_errors"] = 0
        _LAST_DISPATCH_SUMMARY["error_codes"] = []
        return summary


def _signal_worker_wakeup() -> None:
    loop = _worker_wakeup_loop
    event = _worker_wakeup_event
    if loop is not None and event is not None and not loop.is_closed():
        try:
            loop.call_soon_threadsafe(event.set)
        except RuntimeError:
            pass


def _owner_telegram_chat():
    if not os.getenv("TELEGRAM_BOT_TOKEN", "").strip():
        return None
    return os.getenv("TELEGRAM_CHAT_ID", "").strip() or None


def enqueue(
    db, *, protocol, kind, email, phone, subject, message,
    telegram_chat=None, expires_hours=72,
):
    now = dt.datetime.now(dt.timezone.utc)
    channels = []
    inserted = False
    if email:
        channels.append(("email", email))
    # Inscrições e convites usam Resend; Telegram é reservado ao proprietário.
    # phone permanece no contrato para compatibilidade, sem criar envio WhatsApp.
    if telegram_chat:
        channels.append(("telegram", telegram_chat))
    for channel, recipient in channels:
        values = dict(
            id=f"{protocol}:{kind}:{channel}",
            payload_encrypted=encrypt_field(
                json.dumps(
                    dict(
                        channel=channel,
                        recipient=recipient,
                        subject=subject,
                        message=message,
                    )
                )
            ),
            status="pending",
            attempts=0,
            next_attempt_at=now,
            expires_at=now + dt.timedelta(hours=expires_hours),
        )
        if db.get_bind().dialect.name == "postgresql":
            from sqlalchemy.dialects.postgresql import insert as pg_insert

            result = db.execute(
                pg_insert(SignupNotification.__table__)
                .values(**values)
                .on_conflict_do_nothing()
            )
            inserted = inserted or bool(getattr(result, "rowcount", 0))
        else:
            from sqlalchemy.dialects.sqlite import insert as sqlite_insert

            result = db.execute(
                sqlite_insert(SignupNotification.__table__)
                .values(**values)
                .on_conflict_do_nothing()
            )
            inserted = inserted or bool(getattr(result, "rowcount", 0))
    if inserted:
        _signal_worker_wakeup()
    return inserted


def enqueue_trial_started(
    db, *, tenant_id, restaurant_name, plan, billing_cycle,
    customer_name, customer_email, customer_phone, trial_ends_at,
):
    """Queue the customer trial confirmation; the Super Admin already approved the release."""
    protocol = f"tenant-{tenant_id}"
    cycle = "anual" if billing_cycle in {"annual", "anual"} else "mensal"
    end_label = trial_ends_at.strftime("%d/%m/%Y às %H:%M UTC")
    from .acceptance_trial_policy import has_acceptance_anchored_calendar
    from ..saas_billing_models import SaaSSubscription
    sub=db.query(SaaSSubscription).filter_by(restaurante_id=tenant_id).one_or_none()
    prospective=has_acceptance_anchored_calendar(db,sub)
    enqueue(
        db,
        protocol=protocol,
        kind="trial-started-customer",
        email=customer_email,
        phone=customer_phone,
        subject="Seus 7 dias grátis começaram — KÔMA",
        message=(
            f"Olá, {customer_name}! O período grátis do {restaurant_name} foi contado desde o primeiro aceite e tem término em {end_label}. "
            f"Plano {plan} ({cycle}). Conclua as configurações essenciais para operar; a data não reinicia. "
            f"Acesse {settings.KOMA_PUBLIC_APP_URL}/?view=caixa para continuar."
            if prospective else (
            f"Olá, {customer_name}! A operação do {restaurant_name} foi liberada. "
            f"Seus 7 dias grátis começaram agora e terminam em {end_label}. "
            f"Plano {plan} ({cycle}). Nenhuma mensalidade fixa foi cobrada na liberação. "
            f"Acesse {settings.KOMA_PUBLIC_APP_URL}/?view=caixa para continuar."
        )),
    )

def enqueue_acceptance(
    db, *, protocol, restaurant_name, representative_name, email, phone, commercial_policy=None
):
    message = (
        f"Olá, {representative_name}! A inscrição do {restaurant_name} no KÔMA foi recebida. "
        f"Protocolo: {protocol}. Agora escolha o meio de pagamento. A mensalidade fixa é R$ 0 hoje. "
        "Depois da liberação você configura o restaurante com calma; os 7 dias grátis só começam "
        "após os 4 itens essenciais da implantação e a liberação da operação pela equipe KÔMA."
    )
    if commercial_policy and commercial_policy.get("trialPolicy")=="acceptance_anchored_v1":
        message=(f"Olá, {representative_name}! O aceite do {restaurant_name} foi registrado. Protocolo: {protocol}. "
            "Se esta for a primeira contratação comercial elegível, os 7 dias grátis são contados desde o aceite, sem cobrança no aceite. "
            "A implantação e a criação de senha não reiniciam o período. Acompanhe ou cancele antes da ativação na inscrição privada; depois, em Meu Plano.")
    elif commercial_policy and commercial_policy.get("trialPolicy")=="no_new_trial":
        message=(f"Olá, {representative_name}! O aceite do {restaurant_name} foi registrado. Protocolo: {protocol}. "
            "O aceite não concede novo período grátis. O calendário anterior permanece preservado.")
    enqueue(
        db,
        protocol=protocol,
        kind="accepted",
        email=email,
        phone=phone,
        subject="Inscrição recebida — KÔMA",
        message=message,
    )

def is_deliverable_contract_email(email: str | None) -> bool:
    clean = str(email or "").strip().lower()
    if not clean or "@" not in clean:
        return False
    domain = clean.rsplit("@", 1)[-1]
    if not domain or "." not in domain:
        return False
    if domain.endswith((".invalid", ".test", ".example", ".localhost")):
        return False
    return True


def enqueue_activation(
    db,
    *,
    protocol,
    restaurant_name,
    representative_name,
    email,
    phone,
    token,
    kind="activation",
    prospective=False,
):
    link = f"{settings.KOMA_PUBLIC_APP_URL}/ativar#token={token}"
    if kind == "qa_owner_handoff":
        subject = f"Seu acesso e contrato do {restaurant_name} estão prontos — KÔMA"
        message = (
            f"Olá, {representative_name}! A implantação do {restaurant_name} no KÔMA está pronta. "
            f"1) Crie sua senha no link pessoal (válido por 72h): {link} . "
            "2) Entre no painel e acesse Meu Plano para revisar e aceitar o contrato comercial diretamente no sistema "
            "(sem precisar de outro link). O período grátis só inicia após a confirmação do aceite."
        )
    else:
        subject = "Seu acesso ao KÔMA está pronto — crie sua senha"
        message = (
            f"Olá, {representative_name}! O acesso administrativo do {restaurant_name} está pronto. Crie sua senha para o "
            f"primeiro acesso: {link} . O link é pessoal e válido por 72 horas. Depois do login, "
            "conclua dados do restaurante, horários, cardápio e modalidades de operação. Seus 7 dias grátis ainda não estão "
            "correndo: depois dos 4 itens essenciais, a equipe KÔMA liberará a operação e iniciará o período grátis."
        )
    if prospective and kind!="qa_owner_handoff":
        message=(f"Olá, {representative_name}! O acesso administrativo do {restaurant_name} está pronto. "
            f"Crie sua senha: {link} . Link pessoal válido por 72 horas. "
            "Se esta for a primeira contratação comercial elegível, o período grátis é contado desde o primeiro aceite; "
            "conclua os quatro itens essenciais para operar. A data não reinicia. Consulte o calendário em Meu Plano.")
    enqueue(
        db,
        protocol=protocol,
        kind=kind,
        email=email,
        phone=phone,
        subject=subject,
        message=message,
    )


def enqueue_contract_offer(
    db,
    *,
    tenant_id: int,
    restaurant_name: str,
    representative_name: str,
    email: str | None,
    phone: str | None = None,
    plan_label: str = "Kôma",
    amount_label: str = "",
    billing_cycle: str = "mensal",
    has_password: bool = True,
    activation_token: str | None = None,
    kind: str = "contract-offer",
    protocol_suffix: str = "",
) -> bool:
    """Enfileira comunicação única de oferta contratual (painel direto ou ativação + painel)."""
    if not is_deliverable_contract_email(email):
        return False
    clean_email = str(email).strip().lower()
    protocol = f"contract-offer-{int(tenant_id)}{protocol_suffix}"
    panel_url = f"{settings.KOMA_PUBLIC_APP_URL}/?view=caixa"
    price_part = f" ({amount_label}/{billing_cycle})" if amount_label else f" ({billing_cycle})"

    if not has_password and activation_token:
        activate_url = f"{settings.KOMA_PUBLIC_APP_URL}/ativar#token={activation_token}"
        subject = f"Ative sua senha e aceite o contrato do {restaurant_name} — KÔMA"
        message = (
            f"Olá, {representative_name}! A proposta comercial do {restaurant_name} ({plan_label}{price_part}) está pronta. "
            f"1) Crie sua senha em: {activate_url} (válido por 72h). "
            "2) Ao entrar no painel, clique em 'Revisar e aceitar contrato' em Meu Plano ou no aviso do Caixa."
        )
    else:
        subject = f"Contrato disponível no painel ({restaurant_name}) — KÔMA"
        message = (
            f"Olá, {representative_name}! O contrato comercial do {restaurant_name} ({plan_label}{price_part}) já está "
            f"disponível diretamente no seu painel KÔMA: {panel_url} . "
            "Acesse Meu Plano (ou o aviso no Caixa) e clique em 'Revisar e aceitar contrato'."
        )

    return enqueue(
        db,
        protocol=protocol,
        kind=kind,
        email=clean_email,
        phone=phone,
        subject=subject,
        message=message,
        expires_hours=168,
    )


def enqueue_contract_reminder(
    db,
    *,
    tenant_id: int,
    restaurant_name: str,
    representative_name: str,
    email: str | None,
    plan_label: str,
    amount_label: str,
    billing_cycle: str,
    stage: str,
) -> bool:
    """Enfileira lembrete moderado (24h ou 72h) somente para ofertas ainda não aceitas."""
    if stage not in {"24h", "72h"} or not is_deliverable_contract_email(email):
        return False
    panel_url = f"{settings.KOMA_PUBLIC_APP_URL}/?view=caixa"
    price_part = f" ({amount_label}/{billing_cycle})" if amount_label else f" ({billing_cycle})"
    return enqueue(
        db,
        protocol=f"contract-offer-{int(tenant_id)}",
        kind=f"contract-reminder-{stage}",
        email=str(email).strip().lower(),
        phone=None,
        subject=f"Lembrete ({stage}): revise e aceite o contrato do {restaurant_name} — KÔMA",
        message=(
            f"Olá, {representative_name}! O contrato do {restaurant_name} ({plan_label}{price_part}) segue "
            f"aguardando sua revisão em Meu Plano no painel KÔMA: {panel_url} ."
        ),
        expires_hours=72,
    )


def process_contract_offer_reminders(db, *, now: dt.datetime | None = None) -> dict[str, int]:
    """Envia lembretes 24h e 72h para ofertas pendentes de restaurantes reais sem aceite vinculado."""
    from ..contract_models import RestaurantContractAcceptance
    from ..models import Restaurante, Usuario
    from ..saas_billing_models import SaaSSubscription

    now = now or dt.datetime.now(dt.timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=dt.timezone.utc)

    accepted_ids = {
        row[0]
        for row in db.query(RestaurantContractAcceptance.restaurante_id).all()
    }
    subs = (
        db.query(SaaSSubscription, Restaurante)
        .join(Restaurante, Restaurante.id == SaaSSubscription.restaurante_id)
        .filter(
            Restaurante.account_type == "real",
            SaaSSubscription.status.in_(["onboarding", "trialing", "active", "past_due"]),
        )
        .all()
    )
    pg_sent_offer_ids: set[str] | None = None
    if db.get_bind().dialect.name == "postgresql":
        from sqlalchemy import text
        rows = db.execute(text("SELECT id, status FROM koma_internal.signup_delivery_status()")).mappings().all()
        pg_sent_offer_ids = {
            str(r["id"]) for r in rows if str(r.get("status") or "") == "sent"
        }

    queued_24h = 0
    queued_72h = 0
    for sub, rest in subs:
        if rest.id in accepted_ids:
            continue
        if pg_sent_offer_ids is not None:
            has_sent_offer = any(
                nid.startswith(f"contract-offer-{rest.id}:") or nid.startswith(f"contract-offer-{rest.id}-")
                for nid in pg_sent_offer_ids
            )
            if not has_sent_offer:
                continue
            created_at = getattr(sub, "created_at", None) or getattr(rest, "criado_em", None)
            if created_at is None:
                continue
        else:
            base_notice = (
                db.query(SignupNotification)
                .filter(
                    (SignupNotification.id.like(f"contract-offer-{rest.id}:%"))
                    | (SignupNotification.id.like(f"contract-offer-{rest.id}-%")),
                    SignupNotification.status == "sent",
                )
                .order_by(SignupNotification.next_attempt_at.asc())
                .first()
            )
            if base_notice is None or base_notice.next_attempt_at is None:
                continue
            created_at = base_notice.next_attempt_at
        if created_at.tzinfo is None:
            created_at = created_at.replace(tzinfo=dt.timezone.utc)
        age = now - created_at
        if age < dt.timedelta(hours=24):
            continue

        admin_user = (
            db.query(Usuario)
            .filter(Usuario.restaurante_id == rest.id, Usuario.cargo == "admin", Usuario.status == "ativo")
            .order_by(Usuario.id.asc())
            .first()
        )
        target_email = (sub.payer_email or (admin_user.email if admin_user else None) or "").strip()
        if not is_deliverable_contract_email(target_email):
            continue
        rep_name = (sub.payer_name or (admin_user.nome if admin_user else None) or rest.nome or "Responsável").strip()
        cycle = "anual" if str(sub.billing_cycle or "").lower() in {"annual", "anual"} else "mensal"

        if age >= dt.timedelta(hours=24):
            if enqueue_contract_reminder(
                db,
                tenant_id=rest.id,
                restaurant_name=rest.nome,
                representative_name=rep_name,
                email=target_email,
                plan_label=f"Kôma {str(rest.plano or 'pocket').title()}",
                amount_label="",
                billing_cycle=cycle,
                stage="24h",
            ):
                queued_24h += 1
        if age >= dt.timedelta(hours=72):
            if enqueue_contract_reminder(
                db,
                tenant_id=rest.id,
                restaurant_name=rest.nome,
                representative_name=rep_name,
                email=target_email,
                plan_label=f"Kôma {str(rest.plano or 'pocket').title()}",
                amount_label="",
                billing_cycle=cycle,
                stage="72h",
            ):
                queued_72h += 1

    return {"queued24h": queued_24h, "queued72h": queued_72h}


def cancel_pending_contract_offer_reminders(db, tenant_id: int) -> int:
    """Cancela lembretes `contract-offer-{id}:contract-reminder-*` ainda `pending` após aceite contratual."""
    prefix = f"contract-offer-{int(tenant_id)}:contract-reminder-"
    update_values = {
        "status": "canceled",
        "last_error": "contract_accepted",
        "payload_encrypted": "",
        "claim_token": None,
    }
    if db.get_bind().dialect.name == "postgresql":
        try:
            with db.begin_nested():
                updated = (
                    db.query(SignupNotification)
                    .filter(
                        SignupNotification.id.like(f"{prefix}%"),
                        SignupNotification.status == "pending",
                    )
                    .update(update_values, synchronize_session=False)
                )
            return int(updated or 0)
        except Exception as exc:
            logger.warning(
                "Could not directly cancel pending contract reminders for tenant %s: %s",
                tenant_id,
                type(exc).__name__,
            )
            return 0

    from sqlalchemy import inspect as sa_inspect

    if not sa_inspect(db.get_bind()).has_table("signup_notifications"):
        return 0
    updated = (
        db.query(SignupNotification)
        .filter(
            SignupNotification.id.like(f"{prefix}%"),
            SignupNotification.status == "pending",
        )
        .update(update_values, synchronize_session=False)
    )
    return int(updated or 0)


def cancel_pending_subscription_reminders(db, tenant_id: int, *, reason: str = "subscription_canceled") -> int:
    """Cancela lembretes pendentes de oferta contratual e vencimento de assinatura após cancelamento."""
    tid = int(tenant_id)
    if tid <= 0:
        raise ValueError("tenant_id inválido para cancelar lembretes.")
    contract_prefix = f"contract-offer-{tid}:contract-reminder-"
    billing_due_soon_pattern = f"tenant-{tid}:invoice-%:billing-due_soon:%"
    billing_overdue_pattern = f"tenant-{tid}:invoice-%:billing-overdue:%"
    update_values = {
        "status": "canceled",
        "last_error": reason[:120],
        "payload_encrypted": "",
        "claim_token": None,
    }
    filter_expr = (
        SignupNotification.id.like(f"{contract_prefix}%")
        | SignupNotification.id.like(billing_due_soon_pattern)
        | SignupNotification.id.like(billing_overdue_pattern)
    )
    if db.get_bind().dialect.name == "postgresql":
        from sqlalchemy import text

        row = db.execute(
            text("SELECT koma_internal.cancel_pending_subscription_reminders(:tenant_id, :reason)"),
            {"tenant_id": tid, "reason": reason[:120]},
        ).scalar()
        return int(row or 0)

    from sqlalchemy import inspect as sa_inspect

    if not sa_inspect(db.get_bind()).has_table("signup_notifications"):
        return 0
    updated = (
        db.query(SignupNotification)
        .filter(filter_expr, SignupNotification.status == "pending")
        .update(update_values, synchronize_session=False)
    )
    return int(updated or 0)


def _is_contract_already_accepted_for_reminder(notification_id: str) -> bool:
    match = _CONTRACT_REMINDER_ID_RE.match(str(notification_id or ""))
    if not match:
        return False
    tenant_id = int(match.group(1))
    from ..contract_models import RestaurantContractAcceptance
    from ..database import tenant_session_scope

    try:
        with SessionLocal() as db:
            with tenant_session_scope(db, tenant_id):
                return (
                    db.query(RestaurantContractAcceptance.id)
                    .filter(RestaurantContractAcceptance.restaurante_id == tenant_id)
                    .first()
                    is not None
                )
    except Exception:
        return False


def run_contract_offer_reminders_cycle(*, now: dt.datetime | None = None) -> dict[str, int]:
    """Executa um ciclo isolado de enfileiramento de lembretes 24h/72h de ofertas pendentes."""
    with SessionLocal() as db:
        result = process_contract_offer_reminders(db, now=now)
        if (result.get("queued24h") or 0) > 0 or (result.get("queued72h") or 0) > 0:
            db.commit()
        else:
            db.rollback()
        return result


def enqueue_release_required(db, *, protocol, restaurant_name, plan, billing_cycle, payment_method_type, prospective=False):
    """Describe the selected billing method without claiming an upfront payment."""
    if payment_method_type == "pix":
        is_annual = str(billing_cycle or "").strip().lower() in {"annual", "anual"}
        billing_message = (
            f"Pix {'anual' if is_annual else 'mensal'} selecionado. "
            "Nenhuma mensalidade fixa foi cobrada hoje. "
            "Depois da implantação e dos 7 dias grátis, "
            + (
                "será gerado um único QR Code e Pix Copia e Cola do valor anual. "
                if is_annual
                else "será gerado um novo QR Code e Pix Copia e Cola a cada vencimento mensal. "
            )
            + "Não há débito automático. "
        )
        next_steps = (
            "Revise e libere o acesso. Os 7 dias grátis só começarão depois dos 4 itens "
            "essenciais e da liberação pelo SuperAdmin: "
        )
    elif payment_method_type == "no_fixed":
        billing_message = "Contrato sem mensalidade fixa. Nenhuma autorização recorrente é necessária. "
        next_steps = "Revise e libere o acesso para a implantação pelo SuperAdmin: "
    else:
        billing_message = "Autorização recorrente confirmada. Nenhuma mensalidade fixa foi cobrada hoje. "
        next_steps = (
            "Revise e libere o acesso. A recorrência ficará pausada durante a implantação e os 7 dias "
            "grátis só começarão depois dos 4 itens essenciais e da liberação pelo SuperAdmin: "
        )
    if prospective:
        billing_message="Pix selecionado sem cobrança no aceite. O prazo gratuito da primeira contratação elegível é contado desde o aceite; vencimento ao término dos 7 dias. Não há débito automático. "
        next_steps="Confira a implantação essencial e libere a operação sem reiniciar o relógio: "
    message = (
        f"Restaurante aguardando liberação: {restaurant_name}. Protocolo: {protocol}. "
        f"Plano: {plan} ({billing_cycle}). {billing_message}{next_steps}"
        f"{settings.KOMA_PUBLIC_APP_URL}/super-admin"
    )
    enqueue(
        db,
        protocol=protocol,
        kind="release-required",
        email=settings.KOMA_OWNER_EMAIL,
        phone=None,
        telegram_chat=_owner_telegram_chat(),
        subject="Restaurante aguardando liberação — KÔMA",
        message=message,
    )


def enqueue_onboarding_ready_owner(
    db, *, tenant_id, restaurant_name, plan,
):
    """Queue one durable owner alert when the four essential setup items are complete."""
    owner_email = settings.KOMA_OWNER_EMAIL
    owner_telegram = _owner_telegram_chat()
    if not (owner_email or owner_telegram):
        return

    plan_label = str(plan or "").strip() or "não informado"
    message = (
        f"Implantação concluída: {restaurant_name} (#{tenant_id}) completou os 4 itens essenciais "
        f"e está aguardando liberação KÔMA. Plano: {plan_label}. "
        "Revise a implantação e libere a operação no SuperAdmin: "
        f"{settings.KOMA_PUBLIC_APP_URL}/super-admin"
    )
    return enqueue(
        db,
        protocol=f"tenant-{tenant_id}",
        kind="onboarding-ready-owner",
        email=owner_email,
        phone=None,
        telegram_chat=owner_telegram,
        subject="Implantação pronta para liberação — KÔMA",
        message=message,
    )


def enqueue_billing_owner(db, *, tenant_id, invoice_id, period, event, amount):
    """A durable event per invoice/channel, using the established owner destinations."""
    if event not in {'issued', 'paid', 'due_soon', 'overdue'}:
        raise ValueError('Evento de cobrança inválido.')
    labels = {'issued': 'Fatura emitida', 'paid': 'Fatura paga',
              'due_soon': 'Fatura próxima do vencimento', 'overdue': 'Fatura em atraso'}
    return enqueue(db, protocol=f'tenant-{tenant_id}:invoice-{invoice_id}',
        kind=f'billing-{event}', email=settings.KOMA_OWNER_EMAIL, phone=None,
        telegram_chat=_owner_telegram_chat(), subject=f'{labels[event]} — KÔMA',
        message=f'{labels[event]}: restaurante #{tenant_id}. Período: {period}. '
                f'Valor: R$ {amount}. Fatura: {invoice_id}. '
                f'Acompanhe o histórico no SuperAdmin: {settings.KOMA_PUBLIC_APP_URL}/super-admin')


def _deliver(payload, delivery_id):
    started = _monotonic()
    if payload["channel"] == "email":
        if not settings.RESEND_API_KEY or not settings.EMAIL_FROM:
            record_connector_status(
                "resend",
                status="not_configured",
                source="signup_notifications",
                error_code="email_not_configured",
            )
            raise RuntimeError("email_not_configured")
        try:
            response = send_email({'from': settings.EMAIL_FROM, 'to': [payload['recipient']],
                'subject': payload['subject'], 'text': payload['message']}, delivery_id, timeout=15)
        except Exception as exc:
            record_connector_status(
                "resend",
                status="unavailable",
                source="signup_notifications",
                error_code=type(exc).__name__,
                latency_ms=(_monotonic() - started) * 1000.0,
            )
            raise
        if not response.is_success:
            record_connector_status(
                "resend",
                status="unavailable" if response.status_code >= 500 else "degraded",
                source="signup_notifications",
                error_code=f"http_{response.status_code}",
                latency_ms=(_monotonic() - started) * 1000.0,
            )
            raise RuntimeError("email_provider_rejected")
        record_connector_status(
            "resend",
            status="connected",
            source="signup_notifications",
            latency_ms=(_monotonic() - started) * 1000.0,
        )
        return provider_email_id(response)
    elif payload["channel"] == "telegram":
        bot_token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
        if not bot_token or not payload["recipient"]:
            record_connector_status(
                "telegram",
                status="not_configured",
                source="signup_notifications",
                error_code="telegram_not_configured",
            )
            raise RuntimeError("telegram_not_configured")
        try:
            response = httpx.post(
                f"https://api.telegram.org/bot{bot_token}/sendMessage",
                timeout=15,
                json={"chat_id": payload["recipient"], "text": payload["message"]},
            )
        except Exception as exc:
            record_connector_status(
                "telegram",
                status="unavailable",
                source="signup_notifications",
                error_code=type(exc).__name__,
                latency_ms=(_monotonic() - started) * 1000.0,
            )
            raise
        if not response.is_success or not response.json().get("ok"):
            record_connector_status(
                "telegram",
                status="unavailable" if response.status_code >= 500 else "degraded",
                source="signup_notifications",
                error_code=f"http_{response.status_code}",
                latency_ms=(_monotonic() - started) * 1000.0,
            )
            raise RuntimeError("telegram_provider_rejected")
        record_connector_status(
            "telegram",
            status="connected",
            source="signup_notifications",
            latency_ms=(_monotonic() - started) * 1000.0,
        )
    else:
        raise RuntimeError("unknown_notification_channel")


def dispatch_batch():
    from ..database_diagnostics import db_operation_scope

    with db_operation_scope("worker:signup_notifications"):
        return _dispatch_batch_inner()


def _dispatch_batch_inner():
    now = dt.datetime.now(dt.timezone.utc)
    claim = str(uuid.uuid4())
    with SessionLocal() as db:
        if db.get_bind().dialect.name == "postgresql":
            rows = db.execute(
                text("SELECT * FROM koma_internal.claim_signup_notifications(:claim)"),
                {"claim": claim},
            ).mappings().all()
            has_db_changes = True
        else:
            deleted_signups = db.query(RestaurantSignup).filter(
                RestaurantSignup.expires_at < now
            ).delete(synchronize_session=False)
            expired_notices = db.query(SignupNotification).filter(
                SignupNotification.expires_at < now,
                SignupNotification.status.in_(["pending", "sending", "failed"]),
                SignupNotification.payload_encrypted != "",
            ).update(
                {
                    "status": "failed",
                    "last_error": "expired",
                    "payload_encrypted": "",
                },
                synchronize_session=False,
            )
            candidates = db.query(SignupNotification).filter(
                SignupNotification.status.in_(["pending", "sending"]),
                SignupNotification.next_attempt_at <= now,
                SignupNotification.expires_at > now,
            ).limit(10).all()
            rows = []
            for row in candidates:
                row.status = "sending"
                row.claim_token = claim
                row.attempts += 1
                row.next_attempt_at = now + dt.timedelta(minutes=5)
                rows.append(
                    {c.name: getattr(row, c.name) for c in SignupNotification.__table__.columns}
                )
            has_db_changes = bool(rows or deleted_signups or expired_notices)
        if has_db_changes:
            db.commit()
        else:
            db.rollback()

    handled_errors = 0
    error_codes: list[str] = []
    for row in rows:
        error = None
        email_id = None
        if _is_contract_already_accepted_for_reminder(row["id"]):
            state = "canceled"
            error = "contract_accepted"
        else:
            try:
                email_id = _deliver(json.loads(decrypt_field(row["payload_encrypted"])), row["id"])
            except Exception as exc:
                error = str(exc) if isinstance(exc, RuntimeError) else type(exc).__name__
                error = error[:100]
                handled_errors += 1
                if error not in error_codes and len(error_codes) < 5:
                    error_codes.append(error)
            state = (
                "sent"
                if error is None
                else "failed"
                if row["attempts"] >= 12
                else "pending"
            )
        due = now + dt.timedelta(seconds=min(3600, 30 * 2 ** min(row["attempts"], 7)))
        with SessionLocal() as db:
            if email_id:
                record_acceptance(db, email_id, row["id"])
            values = dict(
                id=row["id"], claim=claim, status=state, error=error, due=due
            )
            if db.get_bind().dialect.name == "postgresql":
                db.execute(
                    text(
                        "SELECT koma_internal.settle_signup_notification(:id,:claim,:status,:error,:due)"
                    ),
                    values,
                )
            else:
                db.query(SignupNotification).filter(
                    SignupNotification.id == row["id"],
                    SignupNotification.claim_token == claim,
                ).update(
                    {
                        "status": state,
                        "last_error": error,
                        "next_attempt_at": due,
                        "claim_token": None,
                        **({"payload_encrypted": ""} if state in {"sent", "canceled"} else {}),
                    }
                )
            db.commit()
    _record_dispatch_summary(handled_errors, error_codes)
    return len(rows)


async def run_worker():
    global _worker_wakeup_loop, _worker_wakeup_event
    _worker_wakeup_loop = asyncio.get_running_loop()
    wakeup_event = asyncio.Event()
    _worker_wakeup_event = wakeup_event
    idle_seconds = _WORKER_MIN_IDLE_SECONDS
    last_reminder_check: float | None = None
    try:
        try:
            from .event_acquisition import backfill_owner_notices
            await asyncio.to_thread(backfill_owner_notices)
        except Exception:
            logger.exception("Event lead notification reconciliation failed")
        while True:
            wakeup_event.clear()
            monotonic_now = _monotonic()
            if (
                last_reminder_check is None
                or (monotonic_now - last_reminder_check) >= _CONTRACT_REMINDER_INTERVAL_SECONDS
            ):
                last_reminder_check = monotonic_now
                try:
                    await asyncio.to_thread(run_contract_offer_reminders_cycle)
                except Exception:
                    logger.exception("Contract offer reminders cycle failed")
            processed = 0
            cycle_started = _monotonic()
            consume_last_signup_dispatch_summary()
            try:
                processed = int(await asyncio.to_thread(dispatch_batch) or 0)
                summary = consume_last_signup_dispatch_summary()
                handled_errors = int(summary.get("handled_errors") or 0)
                codes = summary.get("error_codes") or []
                await record_worker_cycle_async(
                    "signup_notifications",
                    ok=handled_errors == 0,
                    duration_ms=(_monotonic() - cycle_started) * 1000.0,
                    error_code=str(codes[0]) if handled_errors > 0 and codes else None,
                )
            except Exception as exc:
                await record_worker_cycle_async(
                    "signup_notifications",
                    ok=False,
                    duration_ms=(_monotonic() - cycle_started) * 1000.0,
                    error_code=type(exc).__name__,
                )
                logger.exception("Signup notification worker failed")
            if processed > 0:
                idle_seconds = _WORKER_MIN_IDLE_SECONDS
                wait_timeout = _WORKER_ACTIVE_POLL_SECONDS
            else:
                wait_timeout = idle_seconds
                idle_seconds = min(
                    _WORKER_MAX_IDLE_SECONDS,
                    idle_seconds * 2.0,
                )
            try:
                await asyncio.wait_for(wakeup_event.wait(), timeout=wait_timeout)
                idle_seconds = _WORKER_MIN_IDLE_SECONDS
            except asyncio.TimeoutError:
                pass
    finally:
        if _worker_wakeup_event is wakeup_event:
            _worker_wakeup_event = None
            _worker_wakeup_loop = None
