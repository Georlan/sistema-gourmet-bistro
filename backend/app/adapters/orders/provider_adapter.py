"""Adapter canônico para Ingress de Marketplaces e Canais Externos (iFood, 99Food, Keeta, etc).

Regra Fundamental:
'O marketplace não cria pedido. O marketplace pede ao KÔMA para criar um pedido.'
"""

from __future__ import annotations

import abc
import datetime
import uuid
from typing import TYPE_CHECKING, Any, Optional

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ...application.orders.commands import CreateOrderCommand
from ...application.orders.dto import OrderDTO
from ...application.orders.service import OrderApplicationService
from ...models import ExternalOrderReference

if TYPE_CHECKING:
    from ...application.orders.marketplace_ingress import (
        MarketplaceIngressResult,
        MarketplaceMerchantBinding,
        MarketplaceOrderIntake,
    )


def resolve_external_reference(
    db: Session,
    restaurant_id: int,
    provider: str,
    external_order_id: str,
    *,
    merchant_id: Optional[str] = None,
) -> Optional[ExternalOrderReference]:
    """Busca se uma referência externa já foi processada anteriormente."""
    query = db.query(ExternalOrderReference).filter(
        ExternalOrderReference.restaurante_id == restaurant_id,
        ExternalOrderReference.provider == provider.lower().strip(),
        ExternalOrderReference.external_order_id == str(external_order_id).strip(),
    )
    if merchant_id is not None:
        clean_merchant = str(merchant_id).strip()
        query = query.filter(
            (ExternalOrderReference.merchant_id == clean_merchant)
            | (ExternalOrderReference.merchant_id.is_(None))
        )
    return query.first()


def record_external_reference(
    db: Session,
    restaurant_id: int,
    provider: str,
    external_order_id: str,
    internal_order_id: str,
    raw_payload: Optional[dict[str, Any]] = None,
    *,
    merchant_id: Optional[str] = None,
) -> ExternalOrderReference:
    """Registra o vínculo unívoco entre o pedido do marketplace e o ID interno do KÔMA."""
    clean_merchant = str(merchant_id).strip() if merchant_id is not None and str(merchant_id).strip() else None
    ref = ExternalOrderReference(
        id=str(uuid.uuid4()),
        restaurante_id=restaurant_id,
        provider=provider.lower().strip(),
        merchant_id=clean_merchant,
        external_order_id=str(external_order_id).strip(),
        internal_order_id=str(internal_order_id),
        raw_payload=raw_payload,
        created_at=datetime.datetime.now(datetime.timezone.utc),
    )
    db.add(ref)
    db.flush()
    return ref


class MarketplaceIntakeAdapter(abc.ABC):
    """Contrato base obrigatório para adapters de parceiros e marketplaces externos."""

    @property
    @abc.abstractmethod
    def provider_name(self) -> str:
        """Nome do provedor externo (ex: 'ifood', '99food', 'keeta')."""

    @abc.abstractmethod
    def translate_to_intake(
        self,
        restaurant_id: int,
        merchant_id: str,
        raw_payload: dict[str, Any],
    ) -> MarketplaceOrderIntake:
        """Converte payload bruto no contrato canônico MarketplaceOrderIntake."""

    def handle_external_intake(
        self,
        db: Session,
        *,
        binding: MarketplaceMerchantBinding,
        raw_payload: dict[str, Any],
        commit: bool = True,
        broadcast: bool = False,
    ) -> MarketplaceIngressResult:
        """Processa um payload externo usando a fronteira canônica MarketplaceIngressService."""
        from ...application.orders.marketplace_ingress import MarketplaceIngressService

        binding = MarketplaceIngressService.require_binding(
            binding, provider=self.provider_name, merchant_id=binding.merchant_id if binding else "",
        )
        intake = self.translate_to_intake(
            binding.restaurant_id,
            binding.merchant_id,
            raw_payload,
        )
        return MarketplaceIngressService.ingest_order(
            db,
            intake,
            binding=binding,
            commit=commit,
            broadcast=broadcast,
        )


class MarketplaceProviderAdapter(MarketplaceIntakeAdapter):
    """Compatibilidade com provedores anteriores à entrada normalizada."""

    @abc.abstractmethod
    def translate_to_command(
        self,
        restaurant_id: int,
        raw_payload: dict[str, Any],
    ) -> tuple[str, CreateOrderCommand]:
        """Converte o payload bruto do provedor em (external_order_id, CreateOrderCommand)."""

    def translate_to_intake(
        self,
        restaurant_id: int,
        merchant_id: str,
        raw_payload: dict[str, Any],
    ) -> MarketplaceOrderIntake:
        """Converte payload bruto no contrato canônico MarketplaceOrderIntake."""
        raise NotImplementedError("Este adapter deve implementar translate_to_intake ou translate_to_command.")

    def handle_external_order(
        self,
        db: Session,
        restaurant_id: int,
        raw_payload: dict[str, Any],
        *,
        merchant_id: Optional[str] = None,
        commit: bool = True,
    ) -> OrderDTO:
        """Processa a chegada de um pedido externo com garantia de idempotência estrita."""
        external_order_id, cmd = self.translate_to_command(restaurant_id, raw_payload)
        external_order_id_clean = str(external_order_id).strip()
        provider_clean = self.provider_name.lower().strip()

        # 1. Verifica se já foi recebido anteriormente (Idempotência externa)
        existing_ref = resolve_external_reference(
            db=db,
            restaurant_id=restaurant_id,
            provider=provider_clean,
            external_order_id=external_order_id_clean,
            merchant_id=merchant_id,
        )
        if existing_ref:
            # Retorna o pedido já existente sem re-executar validações ou estoque
            order_dto = OrderApplicationService.get_order(
                db=db,
                restaurant_id=restaurant_id,
                order_id=existing_ref.internal_order_id,
            )
            if order_dto:
                return order_dto

        # 2. Executa a criação pelo OrderApplicationService do KÔMA
        try:
            with db.begin_nested():
                order_dto = OrderApplicationService.create_order(db=db, cmd=cmd, commit=False)

                # 3. Registra a referência externa na mesma transação
                record_external_reference(
                    db=db,
                    restaurant_id=restaurant_id,
                    provider=provider_clean,
                    merchant_id=merchant_id,
                    external_order_id=external_order_id_clean,
                    internal_order_id=str(order_dto.order_id),
                    raw_payload=raw_payload,
                )
            if commit:
                db.commit()
            return order_dto

        except IntegrityError:
            if commit:
                db.rollback()
            # Em caso de corrida concorrente de webhook: busca a referência recém-gravada
            existing_ref = resolve_external_reference(
                db=db,
                restaurant_id=restaurant_id,
                provider=provider_clean,
                external_order_id=external_order_id_clean,
                merchant_id=merchant_id,
            )
            if existing_ref:
                order_dto = OrderApplicationService.get_order(
                    db=db,
                    restaurant_id=restaurant_id,
                    order_id=existing_ref.internal_order_id,
                )
                if order_dto:
                    return order_dto
            raise
