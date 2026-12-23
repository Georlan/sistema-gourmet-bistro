"""One store, one poller, virtual 30 s ticks. No external traffic or live data."""
import argparse
from contextlib import nullcontext
from datetime import datetime, timezone
import json
import os
from pathlib import Path
from time import perf_counter, sleep
from urllib.parse import urlparse
from uuid import UUID, uuid5, NAMESPACE_DNS

import httpx
from sqlalchemy import event, func, select

from scripts.benchmark_b7_ingress import (
    FIRST_TENANT, SyntheticProvider, latency, require_synthetic_database, seed_and_count,
)

MERCHANT = uuid5(NAMESPACE_DNS, "b7-pilot-qa")
ITEM = uuid5(MERCHANT, "product")
RID = FIRST_TENANT


class PilotProvider(SyntheticProvider):
    def __init__(self, latency_ms):
        super().__init__(latency_ms)
        self.orders = {}
        self.ack_at = self.poll_at = 0
        self.inject_429 = False

    def handle(self, request):
        path = request.url.path
        if path.startswith("/order/v1.0/orders/"):
            self.calls["detail"] += 1
            sleep(self.delay)
            return httpx.Response(200, json=self.orders[path.rsplit("/", 1)[1]])
        if path.endswith(":polling"):
            self.poll_at = perf_counter()
            if self.inject_429:
                self.calls.update(["poll", "429"])
                self.inject_429 = False
                return httpx.Response(429, headers={"Retry-After": "30"})
        response = super().handle(request)
        if path.endswith("/acknowledgment"):
            self.ack_at = perf_counter()
        return response

    def wave(self, count, wave):
        events = {}
        raw = json.loads((Path(__file__).parents[1] / "tests/fixtures/ifood_prepaid_platform_fee.json").read_text())
        raw["items"] = [{**raw["items"][0], "id": str(ITEM), "price": 21, "totalPrice": 21, "unitPrice": 21}]
        for i in range(count):
            oid = str(uuid5(MERCHANT, f"{count}-{wave}-{i}"))
            eid = str(uuid5(UUID(oid), "placed"))
            now = datetime.now(timezone.utc).isoformat()
            self.orders[oid] = {**raw, "id": oid, "merchant": {"id": str(MERCHANT)}, "createdAt": now}
            events[eid] = dict(id=eid, merchantId=str(MERCHANT), orderId=oid,
                               createdAt=now, code="PLC", fullCode="PLACED")
        self.publish(events)
        return events


def run(waves, provider_ms):
    if os.getenv("ENVIRONMENT") != "test":
        raise RuntimeError("Somente ENVIRONMENT=test.")
    runtime, seed = (os.environ[key] for key in ("DATABASE_URL", "MIGRATION_DATABASE_URL"))
    for url in (runtime, seed):
        require_synthetic_database(url)
    def location(url):
        parsed = urlparse(url)
        return parsed.hostname, parsed.port, parsed.path
    if location(runtime) != location(seed):
        raise RuntimeError("Use o mesmo banco descartável.")
    from app.adapters.orders.ifood_api import IfoodAPI, IfoodAPIError, IfoodApplicationCredentials
    from app.database import SessionLocal, engine, validate_postgres_runtime_role
    from app.models import (Categoria, Comanda, IfoodInboxEvent, MarketplaceCatalogLink,
                            MarketplaceMerchantBinding, Produto, Usuario, CaixaTurno)
    from app.services.ifood_pilot import IfoodPilotConfig, run_ifood_pilot_cycle
    try:
        from app.services.ifood_pilot_lock import exclusive_ifood_poller
    except ModuleNotFoundError as exc:
        if exc.name != "app.services.ifood_pilot_lock":
            raise
        exclusive_ifood_poller = None  # Run this same probe on the pre-lock revision.

    validate_postgres_runtime_role()
    seed_and_count(seed, {MERCHANT: RID})
    with SessionLocal(restaurante_id=RID) as db:
        operator = Usuario(restaurante_id=RID, nome="Operador B7", email="b7@example.test", senha_hash="x",
                           role="admin", cargo="admin", status="ativo")
        db.add(operator)
        db.flush()
        db.add(CaixaTurno(restaurante_id=RID, aberto_por_id=operator.id, status="aberto", saldo_inicial=0))
        db.add(Categoria(id="b7-food", restaurante_id=RID, nome="Lanches"))
        db.flush()
        db.add(Produto(id="b7-item", restaurante_id=RID, categoria_id="b7-food", nome="Item B7", preco=21, ativo=True))
        db.add(MarketplaceMerchantBinding(
            restaurante_id=RID, merchant_id=str(MERCHANT), provider="ifood", environment="test",
            active=True, auto_accept=False, authorization_status="authorized",
            authorized_modules={"events": True, "order": True},
        ))
        db.add(MarketplaceCatalogLink(restaurante_id=RID, merchant_id=str(MERCHANT),
                                      external_path_key=str(ITEM), local_id="b7-item"))
        db.commit()

    commits = []

    @event.listens_for(SessionLocal, "after_flush")
    def mark_order(session, _):
        if any(isinstance(row, Comanda) for row in session.new):
            session.info["new_order"] = True

    @event.listens_for(SessionLocal, "after_commit")
    def record_order(session):
        if session.info.pop("new_order", False):
            commits.append(perf_counter())

    provider = PilotProvider(provider_ms)
    cfg = IfoodPilotConfig(RID, MERCHANT, enabled=True)
    stages = []
    lock = exclusive_ifood_poller(engine, MERCHANT) if exclusive_ifood_poller else nullcontext()
    with lock as check, httpx.Client(transport=httpx.MockTransport(provider.handle)) as transport:
        api = IfoodAPI(transport, IfoodApplicationCredentials("bench-client", "bench-secret"),
                       **({"before_request": check} if check else {}))

        def cycle():
            return run_ifood_pilot_cycle(
                SessionLocal, config=cfg, mapping=None, api=api, worker_id="b7-bench",
                **({"check_lock": check} if check else {}),
            )

        for count in (1, 10):
            waits, acks, orders = [], [], []
            calls = provider.calls.copy()
            for wave in range(waves):
                events = provider.wave(count, wave)
                commits.clear()
                result, outcomes = cycle()
                if (result.inserted != count or result.rejected or result.duplicates or provider.events
                        or len(commits) != count or sum(o.created for o in outcomes) != count):
                    raise RuntimeError(f"Falha na onda {wave}: {result}, {[o.status for o in outcomes]}")
                # Uniform arrival phases on a virtual clock. Do not sleep or
                # shorten the real launcher interval to make the numbers look better.
                waits.extend([30_000 * (wave + 0.5) / waves] * count)
                acks.append(1000 * (provider.ack_at - provider.poll_at))
                orders.extend(1000 * (stamp - provider.ack_at) for stamp in commits)
            with SessionLocal(restaurante_id=RID) as db:
                backlog = db.scalar(select(func.count()).select_from(IfoodInboxEvent).where(
                    IfoodInboxEvent.processing_status != "completed"))
                retries = db.scalar(select(func.count()).select_from(IfoodInboxEvent).where(IfoodInboxEvent.attempts > 1))
            stages.append(dict(
                orders=count * waves, burst=count, order_to_poll_virtual=latency(waits), poll_to_ack=latency(acks),
                ack_to_committed_order=latency(orders), calls=dict(provider.calls - calls),
                peak_queue=count, oldest_at_drain_ms=round(max(orders), 2), final_queue=backlog, retries=retries,
            ))
        provider.publish(events)
        provider.inject_429 = True
        try:
            cycle()
        except IfoodAPIError as exc:
            if exc.status != 429 or exc.retry_after != "30":
                raise
        else:
            raise RuntimeError("O 429 simulado não interrompeu a chamada.")
        replay, outcomes = cycle()  # next virtual tick, after Retry-After
        with SessionLocal(restaurante_id=RID) as db:
            actual = db.scalar(select(func.count()).select_from(Comanda))
        expected = 11 * waves
        if (actual != expected or provider.calls["detail"] != expected or replay.duplicates != 10
                or outcomes or provider.events or provider.calls["token"] != 1):
            raise RuntimeError("Replay, cache ou total divergente.")
        print(json.dumps(dict(waves=waves, provider_ms=provider_ms, lock=bool(check), stages=stages,
                              calls=dict(provider.calls), replay_deduplicated=replay.duplicates,
                              duplicate_orders=actual - expected), indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--waves", type=int, default=20)
    parser.add_argument("--provider-ms", type=float, default=10)
    args = parser.parse_args()
    if args.waves < 1 or args.provider_ms < 0:
        parser.error("Ondas positivas e latência não negativa.")
    run(args.waves, args.provider_ms)
