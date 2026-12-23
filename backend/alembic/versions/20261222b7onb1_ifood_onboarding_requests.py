"""Onboarding iFood: solicitações pré-tenant e de restaurante existente.

Pré-cadastro não reserva CNPJ nem merchant_id (sem unique pendente); a
exclusividade continua só no binding ativo. RLS PostgreSQL: o tenant vê a
própria solicitação e o contexto 0 (operador/pré-tenant, protegido na
aplicação por token hash e RBAC do Super Admin) vê a fila. Sem DELETE para
``koma_app``: solicitação é trilha de auditoria, sai por status terminal.

Revision ID: 20261222b7onb1
Revises: 20261222addonintent
"""

from alembic import op
import sqlalchemy as sa


revision = "20261222b7onb1"
down_revision = "20261222addonintent"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "ifood_onboarding_requests",
        sa.Column("id", sa.String(length=64), primary_key=True),
        sa.Column(
            "restaurante_id",
            sa.Integer(),
            sa.ForeignKey("restaurantes.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("resume_token_hash", sa.String(length=64), nullable=True),
        # Hash bcrypt da senha do admin KÔMA (nunca texto puro);
        # limpo após o provisionamento.
        sa.Column("admin_password_hash", sa.String(length=255), nullable=True),
        sa.Column(
            "source", sa.String(length=16), nullable=False, server_default="new"
        ),
        sa.Column("contact_name", sa.String(length=160), nullable=False),
        sa.Column("contact_email", sa.String(length=160), nullable=False),
        sa.Column("contact_phone", sa.String(length=32), nullable=False),
        sa.Column("restaurant_name", sa.String(length=200), nullable=False),
        sa.Column("cnpj", sa.String(length=14), nullable=False),
        sa.Column("merchant_id", sa.String(length=128), nullable=True),
        sa.Column("merchant_name", sa.String(length=160), nullable=True),
        sa.Column(
            "status", sa.String(length=32), nullable=False, server_default="received"
        ),
        sa.Column("evidence", sa.JSON(), nullable=True),
        sa.Column("operator_actor", sa.String(length=160), nullable=True),
        sa.Column("requested_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("verified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "provisioned_restaurante_id",
            sa.Integer(),
            sa.ForeignKey("restaurantes.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "binding_id",
            sa.String(length=64),
            sa.ForeignKey("marketplace_merchant_bindings.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.CheckConstraint(
            "source IN ('existing', 'new')", name="ck_ifood_onboarding_source"
        ),
        sa.CheckConstraint(
            "status IN ('received', 'awaiting_store_approval', 'verifying', "
            "'verified_ready_for_test', 'operational_released', 'rejected', "
            "'expired', 'conflict', 'cancelled')",
            name="ck_ifood_onboarding_status",
        ),
    )
    op.create_index(
        "uq_ifood_onboarding_resume_token_hash",
        "ifood_onboarding_requests",
        ["resume_token_hash"],
        unique=True,
    )
    op.create_index(
        "ix_ifood_onboarding_status_created",
        "ifood_onboarding_requests",
        ["status", "created_at"],
    )
    op.create_index(
        "ix_ifood_onboarding_restaurante",
        "ifood_onboarding_requests",
        ["restaurante_id", "status"],
    )
    op.create_index(
        "ix_ifood_onboarding_merchant",
        "ifood_onboarding_requests",
        ["merchant_id", "status"],
    )
    op.create_index(
        "ix_ifood_onboarding_cnpj", "ifood_onboarding_requests", ["cnpj"]
    )
    op.create_index(
        "ix_ifood_onboarding_expires", "ifood_onboarding_requests", ["expires_at"]
    )

    if op.get_bind().dialect.name != "postgresql":
        return

    # Contexto 0 = operador/pré-tenant (a aplicação protege com token hash e
    # RBAC); tenant autenticado só enxerga a própria solicitação. InitPlan:
    # current_setting avaliado uma vez por consulta.
    ctx = "(SELECT NULLIF(current_setting('app.current_restaurante_id', true), '')::integer)"
    expression = f"({ctx} = 0 OR restaurante_id = {ctx})"
    op.execute(
        "ALTER TABLE public.ifood_onboarding_requests ENABLE ROW LEVEL SECURITY"
    )
    op.execute(
        "ALTER TABLE public.ifood_onboarding_requests FORCE ROW LEVEL SECURITY"
    )
    table = "public.ifood_onboarding_requests"
    op.execute(f"REVOKE ALL ON TABLE {table} FROM PUBLIC, koma_app")
    for role in ("anon", "authenticated", "service_role"):
        op.execute(f"""DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{role}') THEN
                REVOKE ALL ON TABLE {table} FROM {role};
            END IF;
        END $$""")
    for command, clause in (
        ("SELECT", f"USING ({expression})"),
        ("INSERT", f"WITH CHECK ({expression})"),
        ("UPDATE", f"USING ({expression}) WITH CHECK ({expression})"),
    ):
        op.execute(
            f"CREATE POLICY ifood_onboarding_requests_tenant_{command.lower()} "
            f"ON public.ifood_onboarding_requests FOR {command} TO koma_app {clause}"
        )
    # Sem DELETE: trilha de auditoria sai por status terminal, não por remoção.
    op.execute(
        "GRANT SELECT, INSERT, UPDATE ON TABLE public.ifood_onboarding_requests TO koma_app"
    )

    # O operador (contexto 0) precisa saber se um merchant já está ATIVO em
    # outro tenant, mas a RLS do binding é só do tenant dono. A função
    # retorna apenas ids — nunca nome/dados da outra loja.
    op.execute("CREATE SCHEMA IF NOT EXISTS koma_internal")
    op.execute(
        """
        CREATE FUNCTION koma_internal.ifood_active_binding_owner(
            p_merchant_id text
        ) RETURNS TABLE (restaurante_id integer, binding_id text)
        LANGUAGE sql SECURITY DEFINER STABLE
        SET search_path = pg_catalog
        SET row_security = off
        AS $$
            SELECT b.restaurante_id, b.id::text
            FROM public.marketplace_merchant_bindings AS b
            WHERE b.provider = 'ifood'
              AND b.merchant_id = p_merchant_id
              AND b.active IS TRUE
              AND current_setting('app.current_restaurante_id', true) = '0'
              AND pg_has_role(session_user, 'koma_app', 'member')
        $$
        """
    )
    # A transação de provisionamento pode ter sido concluída antes da
    # gravação do vínculo. Recuperar só os IDs do recibo exato, inclusive
    # se o cadastro já saiu da janela recente do motor universal.
    op.execute(
        """
        CREATE FUNCTION koma_internal.ifood_provision_receipt(p_request_id text)
        RETURNS TABLE (restaurante_id integer, admin_user_id text)
        LANGUAGE sql SECURITY DEFINER STABLE
        SET search_path = pg_catalog
        SET row_security = off
        AS $$
            SELECT a.restaurante_id, a.after_data->>'admin_user_id'
            FROM public.super_admin_audit_logs AS a
            WHERE a.action = 'UNIVERSAL_TENANT_PROVISION'
              AND a.after_data->>'origin' = 'ifood_onboarding'
              AND a.after_data->>'idempotency_key' = 'ifood-onboarding:' || p_request_id
              AND current_setting('app.current_restaurante_id', true) = '0'
              AND pg_has_role(session_user, 'koma_app', 'member')
        $$
        """
    )
    for name in ("ifood_active_binding_owner", "ifood_provision_receipt"):
        function = f"koma_internal.{name}(text)"
        op.execute(f"REVOKE ALL ON FUNCTION {function} FROM PUBLIC")
        for role in ("anon", "authenticated", "service_role"):
            op.execute(f"""DO $$ BEGIN
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{role}') THEN
                    REVOKE ALL ON FUNCTION {function} FROM {role};
                END IF;
            END $$""")
        op.execute(f"GRANT EXECUTE ON FUNCTION {function} TO koma_app")


def downgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        for name in ("ifood_active_binding_owner", "ifood_provision_receipt"):
            op.execute(f"DROP FUNCTION IF EXISTS koma_internal.{name}(text)")
        for command in ("select", "insert", "update"):
            op.execute(
                f"DROP POLICY IF EXISTS ifood_onboarding_requests_tenant_{command} "
                "ON public.ifood_onboarding_requests"
            )
    op.drop_index("ix_ifood_onboarding_expires", table_name="ifood_onboarding_requests")
    op.drop_index("ix_ifood_onboarding_cnpj", table_name="ifood_onboarding_requests")
    op.drop_index("ix_ifood_onboarding_merchant", table_name="ifood_onboarding_requests")
    op.drop_index("ix_ifood_onboarding_restaurante", table_name="ifood_onboarding_requests")
    op.drop_index("ix_ifood_onboarding_status_created", table_name="ifood_onboarding_requests")
    op.drop_index(
        "uq_ifood_onboarding_resume_token_hash", table_name="ifood_onboarding_requests"
    )
    op.drop_table("ifood_onboarding_requests")
