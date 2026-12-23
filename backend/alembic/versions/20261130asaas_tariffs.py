"""Keep immutable internal tariff and candidate offer records.

Revision ID: 20261130asaas_tariffs
Revises: 20261201operatorbrowser
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "20261130asaas_tariffs"
down_revision = "20261201operatorbrowser"
branch_labels = None
depends_on = None

TABLES = ("saas_tariff_revisions", "saas_tariff_approvals")


def upgrade() -> None:
    pg = op.get_bind().dialect.name == "postgresql"
    schema = "koma_internal" if pg else None
    prefix = f"{schema}." if schema else ""
    op.create_table(
        TABLES[0],
        sa.Column("version", sa.String(64), primary_key=True),
        sa.Column("effective_from", sa.Date(), nullable=False),
        sa.Column("catalog_version", sa.String(64), nullable=False),
        sa.Column("tariff_snapshot", sa.JSON(), nullable=False),
        sa.Column("offer_snapshot", sa.JSON(), nullable=False),
        sa.Column("actor", sa.String(254), nullable=False),
        sa.Column("reason", sa.String(500), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("version", "effective_from", name="uq_saas_tariff_revisions_version_date"),
        schema=schema,
    )
    op.create_table(
        TABLES[1],
        sa.Column("version", sa.String(64), primary_key=True),
        sa.Column("effective_from", sa.Date(), nullable=False),
        sa.Column("actor", sa.String(254), nullable=False),
        sa.Column("reason", sa.String(500), nullable=False),
        sa.Column("approved_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["version", "effective_from"],
            [f"{prefix}{TABLES[0]}.version", f"{prefix}{TABLES[0]}.effective_from"],
            name="fk_tariff_approval_revision_date",
        ),
        sa.UniqueConstraint("effective_from", name="uq_saas_tariff_approvals_effective_from"),
        schema=schema,
    )

    if pg:
        for table in TABLES:
            name = f"{prefix}{table}"
            op.execute(f"ALTER TABLE {name} ENABLE ROW LEVEL SECURITY")
            op.execute(f"ALTER TABLE {name} FORCE ROW LEVEL SECURITY")
            op.execute(f"REVOKE ALL ON TABLE {name} FROM PUBLIC")
            op.execute(
                f"""DO $$ BEGIN
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
                    REVOKE ALL ON TABLE {name} FROM anon;
                END IF;
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
                    REVOKE ALL ON TABLE {name} FROM authenticated;
                END IF;
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'koma_app') THEN
                    GRANT USAGE ON SCHEMA koma_internal TO koma_app;
                    REVOKE ALL ON TABLE {name} FROM koma_app;
                    GRANT SELECT, INSERT ON TABLE {name} TO koma_app;
                    CREATE POLICY {table}_backend_read ON {name}
                        FOR SELECT TO koma_app USING (true);
                    CREATE POLICY {table}_backend_append ON {name}
                        FOR INSERT TO koma_app WITH CHECK (true);
                END IF;
                END $$"""
            )


def downgrade() -> None:
    bind = op.get_bind()
    schema = "koma_internal" if bind.dialect.name == "postgresql" else None
    prefix = f"{schema}." if schema else ""
    if schema:
        # If this role does not see all rows because of RLS, fail instead
        # of mistaking an invisible audit trail for an empty table.
        bind.execute(sa.text("SELECT set_config('row_security', 'off', true)"))
    for table in TABLES:
        # Keep the audit trail. Roll back application code/flags without dropping
        # history once the internal catalog has been used.
        if bind.execute(sa.text(f"SELECT 1 FROM {prefix}{table} LIMIT 1")).first():
            raise RuntimeError("Downgrade abortado: o histórico tarifário deve ser preservado.")
    for table in reversed(TABLES):
        op.drop_table(table, schema=schema)
