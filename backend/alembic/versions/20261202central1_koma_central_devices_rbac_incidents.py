"""Create KÔMA Central tables (managed_devices, remote_device_commands, incident_states, operators, releases) with RLS."""

from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "20261202central1"
down_revision: Union[str, Sequence[str], None] = "20261201blockctl"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_TENANT_ISOLATION_EXPR = (
    "restaurante_id = NULLIF((SELECT current_setting('app.current_restaurante_id', true)), '')::integer"
)

_TENANT_TABLES = (
    "managed_devices",
    "remote_device_commands",
    "super_admin_incident_states",
)

_GLOBAL_TABLES = (
    "super_admin_operators",
    "device_app_releases",
)


def _harden_tenant_table(table_name: str) -> None:
    op.execute(f"ALTER TABLE public.{table_name} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE public.{table_name} FORCE ROW LEVEL SECURITY")
    op.execute(f"REVOKE ALL ON TABLE public.{table_name} FROM PUBLIC")
    op.execute(
        f"""
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
                REVOKE ALL ON TABLE public.{table_name} FROM anon;
            END IF;
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
                REVOKE ALL ON TABLE public.{table_name} FROM authenticated;
            END IF;
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'koma_app') THEN
                REVOKE ALL ON TABLE public.{table_name} FROM koma_app;
                GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.{table_name} TO koma_app;
            END IF;
        END
        $$;
        """
    )
    policy_name = f"{table_name}_tenant_isolation"
    op.execute(f"DROP POLICY IF EXISTS {policy_name} ON public.{table_name}")
    op.execute(
        f"""
        CREATE POLICY {policy_name} ON public.{table_name}
        AS PERMISSIVE FOR ALL TO PUBLIC
        USING ({_TENANT_ISOLATION_EXPR})
        WITH CHECK ({_TENANT_ISOLATION_EXPR})
        """
    )


def _harden_global_table(table_name: str) -> None:
    op.execute(f"ALTER TABLE public.{table_name} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE public.{table_name} FORCE ROW LEVEL SECURITY")
    op.execute(f"REVOKE ALL ON TABLE public.{table_name} FROM PUBLIC")
    policy_name = f"{table_name}_backend_access"
    op.execute(f"DROP POLICY IF EXISTS {policy_name} ON public.{table_name}")
    op.execute(
        f"""
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
                REVOKE ALL ON TABLE public.{table_name} FROM anon;
            END IF;
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
                REVOKE ALL ON TABLE public.{table_name} FROM authenticated;
            END IF;
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'koma_app') THEN
                REVOKE ALL ON TABLE public.{table_name} FROM koma_app;
                GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.{table_name} TO koma_app;
                CREATE POLICY {policy_name} ON public.{table_name}
                AS PERMISSIVE FOR ALL TO koma_app
                USING (true)
                WITH CHECK (true);
            END IF;
        END
        $$;
        """
    )


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    existing = set(inspector.get_table_names())

    if "managed_devices" not in existing:
        op.create_table(
            "managed_devices",
            sa.Column("id", sa.String(length=36), primary_key=True),
            sa.Column(
                "restaurante_id",
                sa.Integer(),
                sa.ForeignKey("restaurantes.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("device_uid", sa.String(length=128), nullable=False),
            sa.Column("friendly_name", sa.String(length=160), nullable=False),
            sa.Column("device_type", sa.String(length=32), nullable=False),
            sa.Column("os_family", sa.String(length=24), nullable=False),
            sa.Column("os_version", sa.String(length=64), nullable=True),
            sa.Column("app_name", sa.String(length=64), nullable=False),
            sa.Column("app_version", sa.String(length=64), nullable=True),
            sa.Column("protocol_version", sa.Integer(), nullable=False, server_default=sa.text("1")),
            sa.Column("capabilities_json", sa.JSON(), nullable=False, server_default="[]"),
            sa.Column("link_state", sa.String(length=24), nullable=False, server_default="active"),
            sa.Column("observed_state", sa.String(length=24), nullable=False, server_default="unverified"),
            sa.Column("is_primary", sa.Boolean(), nullable=False, server_default=sa.text("false")),
            sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("last_working_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("desired_config_json", sa.JSON(), nullable=False, server_default="{}"),
            sa.Column("desired_config_rev", sa.Integer(), nullable=False, server_default=sa.text("0")),
            sa.Column("applied_config_json", sa.JSON(), nullable=False, server_default="{}"),
            sa.Column("applied_config_rev", sa.Integer(), nullable=False, server_default=sa.text("0")),
            sa.Column("diagnostics_json", sa.JSON(), nullable=True),
            sa.Column(
                "print_agent_token_id",
                sa.String(),
                sa.ForeignKey("print_agent_tokens.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("replaced_by_device_id", sa.String(length=36), nullable=True),
            sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("revoked_reason", sa.Text(), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.UniqueConstraint("restaurante_id", "device_uid", name="uq_managed_devices_tenant_uid"),
            sa.CheckConstraint(
                "device_type IN ('print_agent_pc','print_agent_android','smartpos_terminal','waiter_mobile','web_kiosk')",
                name="ck_managed_devices_device_type",
            ),
            sa.CheckConstraint(
                "os_family IN ('windows','linux','android','web','unknown')",
                name="ck_managed_devices_os_family",
            ),
            sa.CheckConstraint(
                "link_state IN ('paired','active','disabled','revoked')",
                name="ck_managed_devices_link_state",
            ),
            sa.CheckConstraint(
                "observed_state IN ('working','degraded','offline','unverified')",
                name="ck_managed_devices_observed_state",
            ),
        )
        op.create_index("ix_managed_devices_restaurante_id", "managed_devices", ["restaurante_id"])
        op.create_index(
            "ix_managed_devices_tenant_states",
            "managed_devices",
            ["restaurante_id", "link_state", "observed_state"],
        )
        op.create_index("ix_managed_devices_print_token", "managed_devices", ["print_agent_token_id"])

    if "remote_device_commands" not in existing:
        op.create_table(
            "remote_device_commands",
            sa.Column("id", sa.String(length=36), primary_key=True),
            sa.Column(
                "restaurante_id",
                sa.Integer(),
                sa.ForeignKey("restaurantes.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "device_id",
                sa.String(length=36),
                sa.ForeignKey("managed_devices.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("command_type", sa.String(length=64), nullable=False),
            sa.Column("params_json", sa.JSON(), nullable=False, server_default="{}"),
            sa.Column("status", sa.String(length=24), nullable=False, server_default="requested"),
            sa.Column("actor_username", sa.String(length=128), nullable=False),
            sa.Column("actor_role", sa.String(length=32), nullable=False),
            sa.Column("correlation_id", sa.String(length=64), nullable=False),
            sa.Column("idempotency_key", sa.String(length=128), nullable=False),
            sa.Column("nonce", sa.String(length=64), nullable=False, unique=True),
            sa.Column("signature_hmac", sa.String(length=128), nullable=False),
            sa.Column("min_protocol_version", sa.Integer(), nullable=False, server_default=sa.text("1")),
            sa.Column("priority", sa.Integer(), nullable=False, server_default=sa.text("50")),
            sa.Column("attempts", sa.Integer(), nullable=False, server_default=sa.text("0")),
            sa.Column("max_attempts", sa.Integer(), nullable=False, server_default=sa.text("3")),
            sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("acked_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("result_code", sa.String(length=64), nullable=True),
            sa.Column("result_message", sa.Text(), nullable=True),
            sa.Column("evidence_json", sa.JSON(), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.UniqueConstraint(
                "restaurante_id",
                "device_id",
                "idempotency_key",
                name="uq_remote_device_commands_idempotency",
            ),
            sa.CheckConstraint(
                "command_type IN ("
                "'request_diagnostics','collect_sanitized_logs','sync_config',"
                "'request_app_update','restart_component','update_print_config',"
                "'deactivate_legacy_agent','revoke_device_link','recover_communication',"
                "'disable_koma_feature','request_managed_install_action'"
                ")",
                name="ck_remote_device_commands_command_type",
            ),
            sa.CheckConstraint(
                "status IN ('requested','pending','delivered','running','succeeded','failed','expired','canceled')",
                name="ck_remote_device_commands_status",
            ),
        )
        op.create_index("ix_remote_device_commands_restaurante_id", "remote_device_commands", ["restaurante_id"])
        op.create_index(
            "ix_remote_device_commands_poll",
            "remote_device_commands",
            ["restaurante_id", "device_id", "status", "expires_at"],
        )
        op.create_index("ix_remote_device_commands_correlation", "remote_device_commands", ["correlation_id"])

    if "super_admin_incident_states" not in existing:
        op.create_table(
            "super_admin_incident_states",
            sa.Column("id", sa.String(length=36), primary_key=True),
            sa.Column(
                "restaurante_id",
                sa.Integer(),
                sa.ForeignKey("restaurantes.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("incident_key", sa.String(length=192), nullable=False),
            sa.Column("group_key", sa.String(length=128), nullable=False),
            sa.Column("state", sa.String(length=24), nullable=False, server_default="open"),
            sa.Column("acknowledged_by", sa.String(length=128), nullable=True),
            sa.Column("acknowledged_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("resolved_by", sa.String(length=128), nullable=True),
            sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("resolution_evidence", sa.Text(), nullable=True),
            sa.Column("notes", sa.Text(), nullable=True),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.UniqueConstraint(
                "restaurante_id",
                "incident_key",
                name="uq_super_admin_incident_states_tenant_key",
            ),
            sa.CheckConstraint(
                "state IN ('open','acknowledged','resolved')",
                name="ck_super_admin_incident_states_state",
            ),
        )
        op.create_index(
            "ix_super_admin_incident_states_restaurante_id",
            "super_admin_incident_states",
            ["restaurante_id"],
        )
        op.create_index(
            "ix_super_admin_incident_states_group_key",
            "super_admin_incident_states",
            ["group_key"],
        )

    if "super_admin_operators" not in existing:
        op.create_table(
            "super_admin_operators",
            sa.Column("id", sa.String(length=36), primary_key=True),
            sa.Column("username", sa.String(length=128), nullable=False, unique=True),
            sa.Column("display_name", sa.String(length=160), nullable=False),
            sa.Column("email", sa.String(length=254), nullable=True),
            sa.Column("password_hash", sa.String(length=255), nullable=False),
            sa.Column("role", sa.String(length=24), nullable=False),
            sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("session_generation", sa.String(length=64), nullable=False),
            sa.Column("allowed_scopes_json", sa.JSON(), nullable=False, server_default="[]"),
            sa.Column("created_by", sa.String(length=128), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.CheckConstraint(
                "role IN ('founder','engineering','support','finance','commercial','ai_agent')",
                name="ck_super_admin_operators_role",
            ),
        )

    if "device_app_releases" not in existing:
        op.create_table(
            "device_app_releases",
            sa.Column("id", sa.String(length=36), primary_key=True),
            sa.Column("app_name", sa.String(length=64), nullable=False),
            sa.Column("platform", sa.String(length=24), nullable=False),
            sa.Column("version", sa.String(length=64), nullable=False),
            sa.Column("channel", sa.String(length=16), nullable=False, server_default="stable"),
            sa.Column("min_protocol_version", sa.Integer(), nullable=False, server_default=sa.text("1")),
            sa.Column("sha256", sa.String(length=64), nullable=False),
            sa.Column("download_url", sa.String(length=512), nullable=False),
            sa.Column("rollback_version", sa.String(length=64), nullable=True),
            sa.Column("release_notes", sa.Text(), nullable=True),
            sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("created_by", sa.String(length=128), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.UniqueConstraint(
                "app_name",
                "platform",
                "version",
                name="uq_device_app_releases_app_platform_version",
            ),
            sa.CheckConstraint(
                "platform IN ('windows','linux','android','smartpos','web')",
                name="ck_device_app_releases_platform",
            ),
            sa.CheckConstraint(
                "channel IN ('stable','beta','canary')",
                name="ck_device_app_releases_channel",
            ),
        )

    if bind.dialect.name != "postgresql":
        return

    op.execute("SET LOCAL lock_timeout = '5s'")
    for table_name in _TENANT_TABLES:
        _harden_tenant_table(table_name)
    for table_name in _GLOBAL_TABLES:
        _harden_global_table(table_name)


def downgrade() -> None:
    bind = op.get_bind()
    is_pg = bind.dialect.name == "postgresql"
    if is_pg:
        op.execute("SET LOCAL lock_timeout = '5s'")
        for table_name in reversed(_GLOBAL_TABLES):
            op.execute(f"DROP POLICY IF EXISTS {table_name}_backend_access ON public.{table_name}")
        for table_name in reversed(_TENANT_TABLES):
            op.execute(f"DROP POLICY IF EXISTS {table_name}_tenant_isolation ON public.{table_name}")

    inspector = sa.inspect(bind)
    existing = set(inspector.get_table_names())

    if "device_app_releases" in existing:
        op.drop_table("device_app_releases")
    if "super_admin_operators" in existing:
        op.drop_table("super_admin_operators")
    if "super_admin_incident_states" in existing:
        op.drop_index("ix_super_admin_incident_states_group_key", table_name="super_admin_incident_states")
        op.drop_index("ix_super_admin_incident_states_restaurante_id", table_name="super_admin_incident_states")
        op.drop_table("super_admin_incident_states")
    if "remote_device_commands" in existing:
        op.drop_index("ix_remote_device_commands_correlation", table_name="remote_device_commands")
        op.drop_index("ix_remote_device_commands_poll", table_name="remote_device_commands")
        op.drop_index("ix_remote_device_commands_restaurante_id", table_name="remote_device_commands")
        op.drop_table("remote_device_commands")
    if "managed_devices" in existing:
        op.drop_index("ix_managed_devices_print_token", table_name="managed_devices")
        op.drop_index("ix_managed_devices_tenant_states", table_name="managed_devices")
        op.drop_index("ix_managed_devices_restaurante_id", table_name="managed_devices")
        op.drop_table("managed_devices")
