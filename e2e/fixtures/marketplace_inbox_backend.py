"""FastAPI entry point used exclusively by the marketplace Playwright spec."""

from datetime import datetime, timezone
from decimal import Decimal
from typing import Literal
from uuid import NAMESPACE_URL, uuid5

from sqlalchemy import select

from app.adapters.orders.ifood_event_payload import IfoodOrderEvent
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
from app.models import MarketplaceMerchantBinding
from app.services.ifood_inbox import store_ifood_events
from app.services.marketplace_inbox_consumer import run_inbox_cycle


@app.post("/_e2e/marketplace-inbox/{kind}")
def simulate_marketplace_inbox(kind: Literal["retirada", "entrega"]):
    tenant = 992281  # Loja criada do zero pelo spec no banco descartável.
    merchant_id = str(uuid5(NAMESPACE_URL, "koma-e2e-inbox-merchant"))
    order_id = str(uuid5(NAMESPACE_URL, f"koma-e2e-inbox-{kind}"))
    event = IfoodOrderEvent(f"placed-{kind}", merchant_id, order_id, "PLC", "PLACED",
                           datetime.now(timezone.utc), "FOOD", "IFOOD")

    with SessionLocal(restaurante_id=tenant) as db:
        binding = db.scalar(select(MarketplaceMerchantBinding).where(
            MarketplaceMerchantBinding.restaurante_id == tenant,
            MarketplaceMerchantBinding.merchant_id == merchant_id,
        ))
        if binding is None:
            db.add(MarketplaceMerchantBinding(restaurante_id=tenant, provider="ifood", merchant_id=merchant_id))
        inserted = store_ifood_events(db, restaurant_id=tenant, events=[event])
        db.commit()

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
    return {"inserted": inserted, "created": sum(result.created for result in results.get(tenant, []))}
