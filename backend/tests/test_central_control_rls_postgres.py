"""Testes de schema SQLite/PG17, Alembic upgrade/downgrade/upgrade e FORCE RLS da KÔMA Central."""

from __future__ import annotations

import datetime
import os
import subprocess
import sys
import uuid
from pathlib import Path

import pytest
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.central_control_models import (
    DeviceAppRelease,
    ManagedDevice,
    RemoteDeviceCommand,
    SuperAdminIncidentState,
    SuperAdminOperator,
)
from app.database import Base, current_restaurante_id
from app.models import PrintAgentToken, Restaurante


PG_URL = os.getenv("KOMA_CENTRAL_PG_TEST_URL") or (
    os.getenv("KOMA_SECURITY_TEST_DATABASE_URL")
    or (
        os.getenv("DATABASE_URL")
        if (os.getenv("DATABASE_URL") or "").startswith("postgresql")
        else ""
    )
)
BACKEND_DIR = Path(__file__).resolve().parents[1]


def test_central_control_models_sqlite_constraints_and_tenant_defaults():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    for tbl in (
        Restaurante.__table__,
        PrintAgentToken.__table__,
        ManagedDevice.__table__,
        RemoteDeviceCommand.__table__,
        SuperAdminIncidentState.__table__,
        SuperAdminOperator.__table__,
        DeviceAppRelease.__table__,
    ):
        tbl.create(engine, checkfirst=True)

    Session = sessionmaker(bind=engine)
    tok = current_restaurante_id.set(10)
    try:
        with Session() as db:
            db.add(Restaurante(id=10, nome="Rest 10", slug="rest-10", plano="pro"))
            db.flush()

            dev = ManagedDevice(
                device_uid="pc-caixa-01",
                friendly_name="Caixa Principal",
                device_type="print_agent_pc",
                os_family="windows",
                app_name="koma-print-agent",
                app_version="2.0.0",
                protocol_version=2,
            )
            db.add(dev)
            db.flush()
            assert dev.restaurante_id == 10

            cmd = RemoteDeviceCommand(
                device_id=dev.id,
                command_type="request_diagnostics",
                actor_username="founder",
                actor_role="founder",
                correlation_id="corr-1",
                idempotency_key="idem-1",
                nonce="nonce-1",
                signature_hmac="sig-1",
                expires_at=datetime.datetime.now(datetime.timezone.utc)
                + datetime.timedelta(minutes=10),
            )
            db.add(cmd)
            inc = SuperAdminIncidentState(
                incident_key="print_offline:10",
                group_key="print_offline",
                state="open",
            )
            db.add(inc)
            op = SuperAdminOperator(
                username="support.ana",
                display_name="Ana Suporte",
                password_hash="hashed",
                role="support",
                session_generation="gen-1",
                created_by="founder",
            )
            rel = DeviceAppRelease(
                app_name="koma-print-agent",
                platform="windows",
                version="2.0.1",
                channel="stable",
                sha256="a" * 64,
                download_url="https://github.com/Georlan/sistema-gourmet-bistro/releases/download/v2.0.1/agent.exe",
                created_by="founder",
            )
            db.add_all([op, rel])
            db.commit()
            assert cmd.restaurante_id == 10
            assert inc.restaurante_id == 10

            # Duplicate idempotency_key for same tenant+device must fail
            db.add(
                RemoteDeviceCommand(
                    device_id=dev.id,
                    command_type="sync_config",
                    actor_username="founder",
                    actor_role="founder",
                    correlation_id="corr-2",
                    idempotency_key="idem-1",
                    nonce="nonce-2",
                    signature_hmac="sig-2",
                    expires_at=datetime.datetime.now(datetime.timezone.utc)
                    + datetime.timedelta(minutes=5),
                )
            )
            with pytest.raises(IntegrityError):
                db.commit()
            db.rollback()

            # Invalid CheckConstraint on role must fail
            db.add(
                SuperAdminOperator(
                    username="invalid.role",
                    display_name="Invalid",
                    password_hash="hashed",
                    role="superuser",
                    session_generation="gen-2",
                    created_by="founder",
                )
            )
            with pytest.raises(IntegrityError):
                db.commit()
            db.rollback()
    finally:
        current_restaurante_id.reset(tok)
        engine.dispose()


@pytest.mark.skipif(
    not PG_URL,
    reason="PostgreSQL 17 não configurado (defina KOMA_CENTRAL_PG_TEST_URL).",
)
def test_postgres17_alembic_upgrade_downgrade_and_force_rls_isolation():
    env = os.environ.copy()
    env["DATABASE_URL"] = PG_URL
    env["MIGRATION_DATABASE_URL"] = PG_URL
    env.setdefault("SECRET_KEY", "pg17-central-test-secret")
    env["PYTHONPATH"] = str(BACKEND_DIR)

    # 1. Verify downgrade to 20261201blockctl removes the 5 tables, then upgrade back to head
    res_down = subprocess.run(
        [sys.executable, "-m", "alembic", "-c", "alembic.ini", "downgrade", "20261201blockctl"],
        cwd=str(BACKEND_DIR),
        env=env,
        capture_output=True,
        text=True,
    )
    assert res_down.returncode == 0, res_down.stderr + res_down.stdout

    admin_engine = create_engine(PG_URL)
    try:
        insp = inspect(admin_engine)
        tables_after_down = set(insp.get_table_names(schema="public"))
        for table_name in (
            "managed_devices",
            "remote_device_commands",
            "super_admin_incident_states",
            "super_admin_operators",
            "device_app_releases",
        ):
            assert table_name not in tables_after_down

        res_up = subprocess.run(
            [sys.executable, "-m", "alembic", "-c", "alembic.ini", "upgrade", "head"],
            cwd=str(BACKEND_DIR),
            env=env,
            capture_output=True,
            text=True,
        )
        assert res_up.returncode == 0, res_up.stderr + res_up.stdout

        with admin_engine.begin() as conn:
            # Verify ENABLE + FORCE ROW LEVEL SECURITY on all 5 tables
            rls_rows = conn.execute(
                text(
                    """
                    SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
                    FROM pg_class c
                    JOIN pg_namespace n ON n.oid = c.relnamespace
                    WHERE n.nspname = 'public'
                      AND c.relname IN (
                        'managed_devices',
                        'remote_device_commands',
                        'super_admin_incident_states',
                        'super_admin_operators',
                        'device_app_releases'
                      )
                    """
                )
            ).mappings().all()
            assert len(rls_rows) == 5
            for row in rls_rows:
                assert row["relrowsecurity"] is True, row
                assert row["relforcerowsecurity"] is True, row

            # Verify InitPlan policy syntax on the 3 tenant-scoped tables
            policies = conn.execute(
                text(
                    """
                    SELECT tablename, policyname, qual, with_check
                    FROM pg_policies
                    WHERE schemaname = 'public'
                      AND tablename IN (
                        'managed_devices',
                        'remote_device_commands',
                        'super_admin_incident_states'
                      )
                    """
                )
            ).mappings().all()
            assert len(policies) == 3
            for pol in policies:
                assert "( SELECT current_setting(" in pol["qual"]
                assert "( SELECT current_setting(" in pol["with_check"]

            # Verify zero grants to PUBLIC, anon, authenticated on all 5 tables
            bad_grants = conn.execute(
                text(
                    """
                    SELECT table_name, grantee, privilege_type
                    FROM information_schema.role_table_grants
                    WHERE table_schema = 'public'
                      AND table_name IN (
                        'managed_devices',
                        'remote_device_commands',
                        'super_admin_incident_states',
                        'super_admin_operators',
                        'device_app_releases'
                      )
                      AND grantee IN ('PUBLIC', 'anon', 'authenticated')
                      AND privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')
                    """
                )
            ).all()
            assert bad_grants == [], f"Privilégios indevidos detectados: {bad_grants}"

            # Seed two tenants under admin connection
            for rid, slug in ((941, "pg-central-941"), (942, "pg-central-942")):
                conn.execute(
                    text(
                        "INSERT INTO restaurantes (id, nome, slug, plano, saas_status) "
                        "VALUES (:id, :nome, :slug, 'pro', 'active') ON CONFLICT (id) DO NOTHING"
                    ),
                    {"id": rid, "nome": f"Central Rest {rid}", "slug": slug},
                )

        # Connect as non-superuser runtime role (worker_test -> member of koma_app)
        runtime_url = os.getenv("KOMA_CENTRAL_PG_RUNTIME_URL") or ""
        if not runtime_url and "postgres:pg-ci-test-only-password" in PG_URL:
            runtime_url = PG_URL.replace(
                "postgres:pg-ci-test-only-password",
                "worker_test:pg-ci-test-only-password",
            )
        runtime_engine = create_engine(runtime_url) if runtime_url else admin_engine
        try:
            with runtime_engine.connect() as conn:
                if runtime_engine is admin_engine:
                    conn.execute(text("SET ROLE koma_app"))
                    conn.commit()
                role_info = conn.execute(
                    text(
                        "SELECT current_user AS u, rolsuper, rolbypassrls "
                        "FROM pg_roles WHERE rolname = current_user"
                    )
                ).mappings().one()
                assert role_info["rolsuper"] is False
                assert role_info["rolbypassrls"] is False

                dev_a_id = str(uuid.uuid4())
                cmd_a_id = str(uuid.uuid4())
                inc_a_id = str(uuid.uuid4())

                # Fail-closed with unset or '0' tenant GUC (no bypass!)
                conn.execute(text("SELECT set_config('app.current_restaurante_id', '0', false)"))
                assert conn.execute(text("SELECT count(*) FROM managed_devices")).scalar() == 0
                assert conn.execute(text("SELECT count(*) FROM remote_device_commands")).scalar() == 0
                assert conn.execute(text("SELECT count(*) FROM super_admin_incident_states")).scalar() == 0

                with pytest.raises(Exception):
                    conn.execute(
                        text(
                            "INSERT INTO managed_devices "
                            "(id, restaurante_id, device_uid, friendly_name, device_type, os_family, app_name) "
                            "VALUES (:id, 941, 'bypass-attempt', 'Bypass', 'print_agent_pc', 'windows', 'agent')"
                        ),
                        {"id": str(uuid.uuid4())},
                    )
                conn.rollback()

                # Scope 941: insert device, command, incident state
                conn.execute(text("SELECT set_config('app.current_restaurante_id', '941', false)"))
                conn.execute(
                    text(
                        "INSERT INTO managed_devices "
                        "(id, restaurante_id, device_uid, friendly_name, device_type, os_family, app_name) "
                        "VALUES (:id, 941, 'dev-941', 'PC 941', 'print_agent_pc', 'windows', 'koma-print-agent')"
                    ),
                    {"id": dev_a_id},
                )
                conn.execute(
                    text(
                        "INSERT INTO remote_device_commands "
                        "(id, restaurante_id, device_id, command_type, status, actor_username, actor_role, "
                        "correlation_id, idempotency_key, nonce, signature_hmac, expires_at) "
                        "VALUES (:id, 941, :dev_id, 'request_diagnostics', 'pending', 'founder', 'founder', "
                        "'corr-941', 'idem-941', :nonce, 'hmac-941', now() + interval '10 minutes')"
                    ),
                    {"id": cmd_a_id, "dev_id": dev_a_id, "nonce": str(uuid.uuid4())},
                )
                conn.execute(
                    text(
                        "INSERT INTO super_admin_incident_states "
                        "(id, restaurante_id, incident_key, group_key, state) "
                        "VALUES (:id, 941, 'inc-941', 'print', 'open')"
                    ),
                    {"id": inc_a_id},
                )
                conn.commit()

                # Scope 942: zero visibility into 941, zero cross-tenant UPDATE/DELETE/INSERT
                conn.execute(text("SELECT set_config('app.current_restaurante_id', '942', false)"))
                assert (
                    conn.execute(
                        text("SELECT count(*) FROM managed_devices WHERE id = :id"),
                        {"id": dev_a_id},
                    ).scalar()
                    == 0
                )
                assert (
                    conn.execute(
                        text("SELECT count(*) FROM remote_device_commands WHERE id = :id"),
                        {"id": cmd_a_id},
                    ).scalar()
                    == 0
                )
                assert (
                    conn.execute(
                        text("SELECT count(*) FROM super_admin_incident_states WHERE id = :id"),
                        {"id": inc_a_id},
                    ).scalar()
                    == 0
                )

                upd_dev = conn.execute(
                    text("UPDATE managed_devices SET friendly_name = 'HACKED' WHERE id = :id"),
                    {"id": dev_a_id},
                )
                assert upd_dev.rowcount == 0

                del_cmd = conn.execute(
                    text("DELETE FROM remote_device_commands WHERE id = :id"),
                    {"id": cmd_a_id},
                )
                assert del_cmd.rowcount == 0

                upd_inc = conn.execute(
                    text("UPDATE super_admin_incident_states SET state = 'resolved' WHERE id = :id"),
                    {"id": inc_a_id},
                )
                assert upd_inc.rowcount == 0

                # Cross-tenant INSERT blocked by WITH CHECK
                with pytest.raises(Exception):
                    conn.execute(
                        text(
                            "INSERT INTO super_admin_incident_states "
                            "(id, restaurante_id, incident_key, group_key, state) "
                            "VALUES (:id, 941, 'cross-inc', 'print', 'open')"
                        ),
                        {"id": str(uuid.uuid4())},
                    )
                conn.rollback()
        finally:
            runtime_engine.dispose()
    finally:
        admin_engine.dispose()
