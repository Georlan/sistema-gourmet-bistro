#!/usr/bin/env python3
"""Exercita o polling e o inbox B7 com PostgreSQL 17 e transporte iFood sintético."""

import argparse
from collections import Counter
from contextlib import closing
from datetime import datetime, timedelta, timezone
from functools import partial
import json
import os
import resource
from time import perf_counter, sleep
from urllib.parse import urlparse
from uuid import NAMESPACE_DNS, uuid5

import httpx
import psycopg2

from scripts.benchmark_b11_scale_1_10_100 import BenchSqlRecorder, _assert_local_postgres, _pct

STAGES = (1, 10, 25, 50, 100)
ORDER_EVENTS = (
    ("PLC", "PLACED"),
    ("CFM", "CONFIRMED"),
    ("DSP", "DISPATCHED"),
    ("CON", "CONCLUDED"),
)
FIRST_TENANT = 20_001


def require_synthetic_database(url: str) -> None:
    _assert_local_postgres(url, "Banco da bancada B7")
    if not urlparse(url).path.startswith("/b7_bench_"):
        raise RuntimeError("Use um banco local descartável com prefixo b7_bench_.")
    with closing(psycopg2.connect(url)) as connection, connection.cursor() as cursor:
        if not 170000 <= connection.server_version < 180000:
            raise RuntimeError("A bancada requer PostgreSQL 17.")
        cursor.execute("SELECT relrowsecurity, relforcerowsecurity FROM pg_class "
                       "WHERE oid = 'public.ifood_inbox_events'::regclass")
        if cursor.fetchone() != (True, True):
            raise RuntimeError("O inbox deve impor RLS.")


def seed_and_count(url, bindings):
    # A role runtime da aplicação não recebe INSERT na tabela restaurantes.
    with closing(psycopg2.connect(url)) as connection, connection, connection.cursor() as cursor:
        cursor.execute("SELECT count(*) FROM public.ifood_inbox_events")
        if cursor.fetchone() != (0,):
            raise RuntimeError("O banco da bancada deve começar com inbox vazio.")
        cursor.executemany(
            "INSERT INTO restaurantes (id, nome, plano) VALUES (%s, %s, 'pocket') "
            "ON CONFLICT (id) DO NOTHING",
            [(tenant, f"B7 Bench {tenant}") for tenant in bindings.values()],
        )


def event_batch(bindings, label):
    events = {}
    first = datetime(2026, 12, 4, 12, tzinfo=timezone.utc)
    for merchant in bindings:
        order_id = str(uuid5(merchant, label))
        for offset, (code, full_code) in enumerate(ORDER_EVENTS):
            event_id = str(uuid5(merchant, f"{label}-{code}"))
            events[event_id] = {
                "id": event_id,
                "merchantId": str(merchant),
                "orderId": order_id,
                "createdAt": (first + timedelta(minutes=offset)).isoformat(),
                "code": code,
                "fullCode": full_code,
            }
    return events


class SyntheticProvider:
    def __init__(self, latency_ms):
        self.delay = latency_ms / 1000
        self.calls = Counter()
        self.events = {}
        self.available_since = 0.0
        self.ack_ms = []
        self.fail_first_ack = False

    def publish(self, events, *, fail_first_ack=False):
        if self.events:
            raise RuntimeError("A onda anterior ainda tem eventos sem ack.")
        self.events = events.copy()
        self.available_since = perf_counter()
        self.fail_first_ack = fail_first_ack

    def handle(self, request):
        if request.url.host != "merchant-api.ifood.com.br":
            raise RuntimeError("Host inesperado no MockTransport.")
        if self.delay:
            sleep(self.delay)
        if request.url.path.endswith("/oauth/token"):
            self.calls["token"] += 1
            return httpx.Response(200, json={
                "accessToken": "bench-token", "type": "bearer", "expiresIn": 21600,
            })
        if request.headers.get("authorization") != "Bearer bench-token":
            raise RuntimeError("A API deixou de enviar o token da bancada.")
        if request.url.path.endswith("/events:polling"):
            self.calls["poll"] += 1
            merchants = set(request.headers["x-polling-merchants"].split(","))
            return httpx.Response(200, json=[
                event for event in self.events.values() if event["merchantId"] in merchants
            ])
        if request.url.path.endswith("/events/acknowledgment"):
            self.calls["ack"] += 1
            if self.fail_first_ack:
                self.fail_first_ack = False
                self.calls["ack_503"] += 1
                return httpx.Response(503)
            for entry in json.loads(request.content):
                self.events.pop(entry["id"])
                self.ack_ms.append(1000 * (perf_counter() - self.available_since))
            return httpx.Response(202)
        raise RuntimeError(f"Rota inesperada no MockTransport: {request.url.path}")


def latency(samples):
    return {f"p{p}_ms": _pct(samples, p) for p in (50, 95, 99)}


def assert_stage_data(runtime_url, expected_by_tenant):
    with closing(psycopg2.connect(runtime_url)) as db, db.cursor() as cursor:
        for tenant, expected in expected_by_tenant.items():
            cursor.execute("SELECT set_config('app.current_restaurante_id', %s, true)", (str(tenant),))
            cursor.execute("SELECT event_id FROM public.ifood_inbox_events")
            actual = {entry[0] for entry in cursor.fetchall()}
            if actual != expected:
                raise RuntimeError(f"Perda, duplicação ou visibilidade entre tenants no cenário {tenant}.")
        cursor.execute("SELECT set_config('app.current_restaurante_id', '0', true)")
        cursor.execute("SELECT count(*) FROM public.ifood_inbox_events")
        if cursor.fetchone() != (0,):
            raise RuntimeError("A role runtime percebeu eventos sem identidade tenant.")


def run(args):
    runtime_url = os.environ["DATABASE_URL"]
    seed_url = os.environ["MIGRATION_DATABASE_URL"]
    if urlparse(runtime_url)[2:3] != urlparse(seed_url)[2:3]:
        # Runtime e migração usam credenciais distintas para o mesmo host/porta.
        runtime_parsed, seed_parsed = urlparse(runtime_url), urlparse(seed_url)
        if (runtime_parsed.hostname, runtime_parsed.port) != (seed_parsed.hostname, seed_parsed.port):
            raise RuntimeError("As conexões devem compartilhar o mesmo servidor descartável.")
    if urlparse(runtime_url).path != urlparse(seed_url).path:
        raise RuntimeError("As conexões devem compartilhar o mesmo banco descartável.")
    require_synthetic_database(seed_url)

    from app.adapters.orders.ifood_api import IfoodAPI, IfoodAPIError, IfoodApplicationCredentials
    from app.database import SessionLocal, engine, validate_postgres_runtime_role
    from app.database_diagnostics import get_pool_metrics_snapshot
    from app.services.ifood_event_ingress import IfoodEventIngress

    validate_postgres_runtime_role()
    bindings = {
        uuid5(NAMESPACE_DNS, f"b7-bench-{tenant}"): tenant
        for tenant in range(FIRST_TENANT, FIRST_TENANT + max(STAGES))
    }
    seed_and_count(seed_url, bindings)
    expected_by_tenant = {tenant: set() for tenant in bindings.values()}
    tenant_by_merchant = {str(merchant): tenant for merchant, tenant in bindings.items()}

    def prepare(events):
        for event_id, event in events.items():
            expected_by_tenant[tenant_by_merchant[event["merchantId"]]].add(event_id)

    recorder = BenchSqlRecorder(sim_rtt_ms=args.db_rtt_ms)
    recorder.attach(engine)
    provider = SyntheticProvider(args.provider_rtt_ms)
    pool_snapshot = partial(get_pool_metrics_snapshot, engine)
    stages = []
    with httpx.Client(transport=httpx.MockTransport(provider.handle)) as transport:
        api = IfoodAPI(transport, IfoodApplicationCredentials("bench-client", "bench-secret"))
        for count in STAGES:
            subset = dict(list(bindings.items())[:count])
            ingress = IfoodEventIngress(SessionLocal, subset)
            provider.ack_ms.clear()
            calls = provider.calls.copy()
            recorder.reset()
            pool_before = pool_snapshot()
            polls = []
            accepted = duplicates = rejected = 0
            start_cpu = resource.getrusage(resource.RUSAGE_SELF)
            start = perf_counter()
            for wave in range(args.waves):
                events = event_batch(subset, f"stage-{count}-wave-{wave}")
                prepare(events)
                provider.publish(events)
                poll_start = perf_counter()
                result = ingress.poll(api)
                polls.append(1000 * (perf_counter() - poll_start))
                accepted += result.inserted
                duplicates += result.duplicates
                rejected += result.rejected
                if provider.events:
                    raise RuntimeError("Restaram eventos sem acknowledgment.")
            elapsed = perf_counter() - start
            end_cpu = resource.getrusage(resource.RUSAGE_SELF)
            queries = recorder.snapshot()
            pool_after = pool_snapshot()
            if accepted != count * args.waves * len(ORDER_EVENTS) or duplicates or rejected:
                raise RuntimeError("Resultado do ingresso não bate com a carga sintética.")
            stages.append({
                "tenants": count,
                "synthetic_orders": count * args.waves,
                "persisted_events": accepted,
                "seconds": round(elapsed, 3),
                "events_per_s": round(accepted / elapsed, 2),
                "event_to_ack": latency(provider.ack_ms),
                "poll_cycle": latency(polls),
                "peak_upstream_backlog": count * len(ORDER_EVENTS),
                "remaining_upstream_backlog": len(provider.events),
                "rejected_events": rejected,
                "reported_duplicates": duplicates,
                "provider_calls": dict(provider.calls - calls),
                "sql": queries,
                "statements_plus_commit_per_synthetic_order": (
                    (queries["total_queries"] + queries["commit_queries"]) / (count * args.waves)
                ),
                "pool_checkout_delta": pool_after["checkouts_total"] - pool_before["checkouts_total"],
                "pool_timeout_delta": pool_after["wait_timeouts_total"] - pool_before["wait_timeouts_total"],
                "pool_wait_window": pool_after["wait_ms"],
                "process_cpu_ms": round(1000 * (
                    end_cpu.ru_utime + end_cpu.ru_stime - start_cpu.ru_utime - start_cpu.ru_stime
                ), 2),
                "process_max_rss_mib": round(end_cpu.ru_maxrss / 1024, 2),
            })

        subset = dict(list(bindings.items())[:10])
        recovery = IfoodEventIngress(SessionLocal, subset)
        events = event_batch(subset, "recovery")
        prepare(events)
        provider.publish(events, fail_first_ack=True)
        try:
            recovery.poll(api)
        except IfoodAPIError as error:
            if error.status != 503:
                raise
        else:
            raise RuntimeError("A resposta externa 503 deveria interromper o polling.")
        recovery_start = perf_counter()
        retry_result = recovery.poll(api)
        if provider.events or retry_result.duplicates != len(events) or retry_result.inserted:
            raise RuntimeError("A repetição não deduplicou todos os eventos já confirmados no banco.")
        recovery_result = {
            "tenants": len(subset),
            "upstream_backlog_before_retry": len(events),
            "upstream_backlog_after_retry": len(provider.events),
            "durable_duplicate_events": retry_result.duplicates,
            "newly_inserted_events": retry_result.inserted,
            "retry_to_backlog_drained_ms": round(1000 * (perf_counter() - recovery_start), 2),
        }
    assert_stage_data(runtime_url, expected_by_tenant)
    print(json.dumps({"db_rtt_ms": args.db_rtt_ms, "provider_rtt_ms": args.provider_rtt_ms,
                      "waves": args.waves, "stages": stages, "recovery": recovery_result}, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db-rtt-ms", type=float, default=0.0)
    parser.add_argument("--provider-rtt-ms", type=float, default=0.0)
    parser.add_argument("--waves", type=int, default=3)
    args = parser.parse_args()
    if args.waves < 1 or args.db_rtt_ms < 0 or args.provider_rtt_ms < 0:
        parser.error("Ondas devem ser positivas; latências, não negativas.")
    run(args)
