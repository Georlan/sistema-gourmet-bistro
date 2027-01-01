"""FastAPI entry point used exclusively by the marketplace Playwright spec."""

from decimal import Decimal
from typing import Literal
from uuid import NAMESPACE_URL, uuid5

from sqlalchemy import select

from app.application.orders.commands import CustomerInput
from app.application.orders.marketplace_ingress import (
    MarketplaceOrderIntake,
    MarketplaceOrderItem,
    MarketplaceOrderLogistics,
    MarketplaceOrderPayment,
)
from app.database import SessionLocal
from app.domain.orders.types import FulfillmentType
from app.main import app
from app.models import IfoodInboxEvent
from app.services.marketplace_inbox_consumer import run_inbox_cycle


@app.post("/_e2e/marketplace-inbox/{kind}")
def simulate_marketplace_inbox(kind: Literal["retirada", "entrega"]):
    tenant = 992281  # Loja criada do zero pelo spec no banco descartável.
    merchant_id = str(uuid5(NAMESPACE_URL, "koma-e2e-inbox-merchant"))
    order_id = str(uuid5(NAMESPACE_URL, f"koma-e2e-inbox-{kind}"))
    # The actual signed HTTP route must have persisted the event first. This
    # test-only endpoint merely runs the consumer with mock provider details.
    with SessionLocal(restaurante_id=tenant) as db:
        rows = db.scalars(select(IfoodInboxEvent).where(
            IfoodInboxEvent.merchant_id == merchant_id,
            IfoodInboxEvent.event_id == f"placed-{kind}",
        )).all()
        inbox_count = len(rows)
        assert inbox_count == 1

    def fetcher(provider, mid, oid):
        assert (mid, oid) == (merchant_id, order_id)
        pickup = kind == "retirada"
        return MarketplaceOrderIntake(
            provider=provider, merchant_id=mid, external_order_id=oid,
            customer=CustomerInput(name=f"Inbox ao vivo {kind}", phone="11955550001"),
            logistics=MarketplaceOrderLogistics(
                fulfillment=FulfillmentType.PICKUP if pickup else FulfillmentType.DELIVERY,
                delivered_by="pickup" if pickup else "marketplace",
            ),
            items=(MarketplaceOrderItem("test-item", "prod-e2e-burger", Decimal("1"), Decimal("35.00")),),
            payment=MarketplaceOrderPayment(status="prepaid", customer_total=Decimal("35.00")),
        )

    results = run_inbox_cycle(SessionLocal, worker_id="playwright-inbox", details_fetcher=fetcher)
    return {"inbox_count": inbox_count, "created": sum(result.created for result in results.get(tenant, []))}
