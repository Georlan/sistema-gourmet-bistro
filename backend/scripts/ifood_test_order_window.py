"""Bounded TEST-only polling window orchestration. No provider operations of its own."""
from collections import Counter
from datetime import datetime, timezone
from time import monotonic, sleep


class ProviderOrderAgeRecorder:
    """TEST-only wrapper: retain only confirmed order identity and provider creation time."""
    def __init__(self, api, merchant, ready_at):
        self._api = api
        self._merchant = str(merchant)
        self._ready_at = ready_at
        self._seen = {}

    def __getattr__(self, name):
        return getattr(self._api, name)

    def get_order(self, order_id, *, merchant_id):
        raw = self._api.get_order(order_id, merchant_id=merchant_id)
        key = str(order_id)
        if (isinstance(raw, dict) and raw.get("id") == key
                and str(merchant_id) == self._merchant and raw.get("isTest") is True
                and isinstance(raw.get("merchant"), dict)
                and raw["merchant"].get("id") == self._merchant):
            try:
                timestamp = datetime.fromisoformat(raw["createdAt"].replace("Z", "+00:00"))
                if timestamp.tzinfo is not None:
                    timestamp = timestamp.astimezone(timezone.utc)
                    if timestamp <= datetime.now(timezone.utc):
                        self._seen[key] = timestamp
            except (KeyError, ValueError, TypeError, AttributeError):
                pass
        return raw

    def classify(self, order_ids):
        counts = {"pedidos_novos": 0, "pedidos_retidos": 0, "pedidos_sem_data": 0}
        for order_id in order_ids:
            timestamp = self._seen.get(str(order_id))
            if timestamp is None:
                counts["pedidos_sem_data"] += 1
            elif timestamp > self._ready_at:
                counts["pedidos_novos"] += 1
            else:
                counts["pedidos_retidos"] += 1
        return counts


def await_test_order(poll_once, verify, notify, *, cycles, clock=monotonic, pause=sleep):
    """Aggregate results, stopping only after a readback proves a created order."""
    if not 2 <= cycles <= 10:
        raise ValueError("A janela TEST exige de 2 a 10 ciclos.")
    started = clock()
    deadline = started + cycles * 30
    total = {
        "poll": Counter(), "outcomes": Counter(), "created": 0,
        "deduplicated_orders": 0, "queue": {}, "cycles": 0,
    }
    notify(f"READY: bancada TEST disponível; novas consultas por até {cycles * 30}s, sem presença.")
    for idx in range(cycles):
        cycle_started = clock()
        if cycle_started >= deadline:
            break
        result = poll_once()
        total["poll"].update(result["poll"])
        total["outcomes"].update(result["outcomes"])
        total["created"] += result["created"]
        total["deduplicated_orders"] += result["deduplicated_orders"]
        total["queue"] = result["queue"]
        total.pop("kanban_proof", None)
        total["cycles"] = idx + 1
        if total["created"] > 0 and not total["queue"]:
            # A wrong readback must stop, not silently become another poll.
            proof = verify(total)
            if (not isinstance(proof, dict) or proof.get("estado") != "kanban_pendente_confirmado"
                    or proof.get("kanban_http") != 200 or proof.get("pedidos") != total["created"]):
                raise ValueError("Releitura do Kanban não comprovada.")
            counts = [proof.get(key) for key in ("pedidos_novos", "pedidos_retidos", "pedidos_sem_data")]
            if any(type(n) is not int or n < 0 for n in counts) or sum(counts) != total["created"]:
                raise ValueError("Classificação temporal do pedido não comprovada.")
            total["kanban_proof"] = proof
            if proof["pedidos_novos"] > 0:
                total["estado"] = "pedido_test_comprovado"
                break
        if idx + 1 < cycles and clock() < deadline:
            pause(max(0, min(30 - (clock() - cycle_started), deadline - clock())))
    total.setdefault("estado", "janela_encerrada_sem_prova")
    total["elapsed_ms"] = round((clock() - started) * 1000, 2)
    return total
