"""Bounded TEST-only polling window orchestration. No provider operations of its own."""
from collections import Counter
from time import monotonic, sleep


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
        total["cycles"] = idx + 1
        if total["created"] > 0 and not total["queue"]:
            # A wrong readback must stop, not silently become another poll.
            proof = verify(total)
            if (not isinstance(proof, dict) or proof.get("estado") != "kanban_pendente_confirmado"
                    or proof.get("kanban_http") != 200 or proof.get("pedidos") != total["created"]):
                raise ValueError("Releitura do Kanban não comprovada.")
            total["kanban_proof"] = proof
            total["estado"] = "pedido_test_comprovado"
            break
        if idx + 1 < cycles and clock() < deadline:
            pause(max(0, min(30 - (clock() - cycle_started), deadline - clock())))
    total.setdefault("estado", "janela_encerrada_sem_prova")
    total["elapsed_ms"] = round((clock() - started) * 1000, 2)
    return total
