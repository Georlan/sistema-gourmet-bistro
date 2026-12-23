"""Rate limiting e barreiras operacionais para pedidos públicos do cardápio digital."""

from __future__ import annotations

import datetime
from fastapi import HTTPException, Request, status
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ...models import PublicRateLimit
from ..customer_auth import hash_public_rate_key
from ..online_order_control import (
    CapacityGateResult,
    capacity_gate_before_order,
    customer_is_blocked,
)

MAX_PUBLIC_ORDER_UNITS = 200
PUBLIC_ORDER_RATE_WINDOW_SECONDS = 15 * 60
MAX_PUBLIC_ORDERS_PER_PHONE = 8
MAX_PUBLIC_ORDERS_PER_IP = 120


from ..client_ip import resolve_client_ip


def client_ip(request: Request) -> str:
    """Extrai o IP confiável do cliente via resolvedor centralizado."""
    return resolve_client_ip(request)


def consume_rate_limit(
    db: Session,
    *,
    restaurante_id: int,
    scope: str,
    raw_key: str,
    max_requests: int,
    window_seconds: int,
    detail: str | None = None,
) -> None:
    """Consome uma cota e persiste somente o fingerprint da chave."""
    now = datetime.datetime.now(datetime.timezone.utc)
    key_hash = hash_public_rate_key(restaurante_id, scope, raw_key)
    bind = db.get_bind() if hasattr(db, "get_bind") else None
    if getattr(getattr(bind, "dialect", None), "name", "") == "postgresql":
        cutoff = now - datetime.timedelta(seconds=window_seconds)
        row = db.execute(
            text(
                """
                INSERT INTO public_rate_limits (
                    restaurante_id, scope, key_hash, janela_iniciada_em, requisicoes
                ) VALUES (:rid, :scope, :key_hash, :now, 1)
                ON CONFLICT ON CONSTRAINT uq_public_rate_limits_tenant_scope_key
                DO UPDATE SET
                    requisicoes = CASE
                        WHEN public_rate_limits.janela_iniciada_em <= :cutoff THEN 1
                        ELSE public_rate_limits.requisicoes + 1
                    END,
                    janela_iniciada_em = CASE
                        WHEN public_rate_limits.janela_iniciada_em <= :cutoff THEN :now
                        ELSE public_rate_limits.janela_iniciada_em
                    END
                WHERE public_rate_limits.janela_iniciada_em <= :cutoff
                   OR public_rate_limits.requisicoes < :max_requests
                RETURNING requisicoes
                """
            ),
            {
                "rid": restaurante_id,
                "scope": scope,
                "key_hash": key_hash,
                "now": now,
                "cutoff": cutoff,
                "max_requests": max_requests,
            },
        ).first()
        if row is None:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=detail or "Limite de pedidos excedido temporariamente. Tente novamente mais tarde.",
            )
        return

    rate = (
        db.query(PublicRateLimit)
        .filter(
            PublicRateLimit.restaurante_id == restaurante_id,
            PublicRateLimit.scope == scope,
            PublicRateLimit.key_hash == key_hash,
        )
        .with_for_update()
        .first()
    )

    if rate is None:
        try:
            nested = db.begin_nested()
            candidate = PublicRateLimit(
                restaurante_id=restaurante_id,
                scope=scope,
                key_hash=key_hash,
                requisicoes=1,
                janela_iniciada_em=now,
            )
            db.add(candidate)
            nested.commit()
            return
        except IntegrityError:
            nested.rollback()
            rate = (
                db.query(PublicRateLimit)
                .filter(
                    PublicRateLimit.restaurante_id == restaurante_id,
                    PublicRateLimit.scope == scope,
                    PublicRateLimit.key_hash == key_hash,
                )
                .with_for_update()
                .first()
            )
            if rate is None:
                raise  # pragma: no cover

    janela_iniciada = rate.janela_iniciada_em
    if janela_iniciada.tzinfo is None:
        janela_iniciada = janela_iniciada.replace(tzinfo=datetime.timezone.utc)

    segundos_decorridos = (now - janela_iniciada).total_seconds()
    if segundos_decorridos >= window_seconds:
        rate.requisicoes = 1
        rate.janela_iniciada_em = now
        return

    if rate.requisicoes >= max_requests:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=detail or "Limite de pedidos excedido temporariamente. Tente novamente mais tarde.",
        )

    rate.requisicoes += 1


def enforce_public_order_rate_limits(
    db: Session,
    *,
    request: Request,
    restaurante_id: int,
    telefone: str,
) -> CapacityGateResult:
    """Aplica bloqueio, quotas e o gate serializado de capacidade.

    As quotas são commitadas primeiro. Em seguida, quando auto-pausa está ativa,
    ``capacity_gate_before_order`` adquire ``FOR UPDATE`` na linha operacional e
    NÃO commita se houver vaga. O WebAdapter continua usando a mesma sessão e
    mantém esse lock até o commit da própria criação da comanda. Isso impede que
    duas compras concorrentes em 29/30 ocupem simultaneamente a 30ª vaga.
    """
    if customer_is_blocked(
        db,
        restaurante_id=restaurante_id,
        telefone=telefone,
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Não foi possível receber um novo pedido com estes dados neste momento.",
        )

    consume_rate_limit(
        db,
        restaurante_id=restaurante_id,
        scope="public_order_phone",
        raw_key=telefone,
        max_requests=MAX_PUBLIC_ORDERS_PER_PHONE,
        window_seconds=PUBLIC_ORDER_RATE_WINDOW_SECONDS,
    )
    consume_rate_limit(
        db,
        restaurante_id=restaurante_id,
        scope="public_order_ip",
        raw_key=client_ip(request),
        max_requests=MAX_PUBLIC_ORDERS_PER_IP,
        window_seconds=PUBLIC_ORDER_RATE_WINDOW_SECONDS,
    )
    db.commit()

    gate = capacity_gate_before_order(db, restaurante_id=restaurante_id)
    if gate.blocked:
        if gate.state_changed:
            # Auto-pausa precisa sobreviver ao rollback do adapter que ocorre ao
            # transformar a barreira em HTTP 409.
            db.commit()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Novos pedidos estão temporariamente pausados. Tente novamente mais tarde.",
        )
    # Se gate.blocked == False e auto_pause estiver habilitada, há um lock vivo
    # deliberado. NÃO adicionar commit aqui; a transação canônica do pedido é a
    # dona desse commit e libera o slot/lock de forma atômica.
    return gate
