"""Normalize remaining 91 RLS InitPlan policies and drop 4 duplicate unique indexes (B11 Onda 3).

Revision ID: 20261215b11o3
Revises: 20261214menuextra
Create Date: 2026-12-15 05:25:00.000000
"""

from __future__ import annotations

from typing import Sequence, Union

from alembic import op

revision: str = "20261215b11o3"
down_revision: Union[str, Sequence[str], None] = "20261214menuextra"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_INITPLAN_TENANT_EXPR = (
    "restaurante_id = NULLIF((SELECT current_setting('app.current_restaurante_id', true)), '')::integer"
)
_LEGACY_DIRECT_EXPR = (
    "restaurante_id = NULLIF(current_setting('app.current_restaurante_id', true), '')::integer"
)
_LEGACY_WRAPPED_EXPR = (
    "restaurante_id = (SELECT NULLIF(current_setting('app.current_restaurante_id', true), '')::integer)"
)

_B8_TABLES = (
    "b8_finance_categorias",
    "b8_finance_contas",
    "b8_finance_recorrencias",
    "b8_contas_pagar",
    "b8_contas_pagar_parcelas",
    "b8_contas_pagar_baixas",
    "b8_contas_receber",
    "b8_contas_receber_baixas",
    "b8_finance_movimentacoes",
    "b8_finance_auditoria_logs",
    "b8_sub_receitas",
    "b8_sub_receita_ingredientes",
    "b8_fichas_tecnicas_componentes",
    "b8_itens_custo_snapshots",
    "b8_fornecedor_insumo_depara",
    "b8_pedidos_compra",
    "b8_pedidos_compra_itens",
    "b8_lotes_estoque",
    "b8_ordens_producao",
    "b8_ordens_producao_consumos",
    "b8_registros_buffet_lotes",
)


def _apply_select_insert_update_policies(table: str, role: str, expr: str) -> None:
    op.execute(f"DROP POLICY IF EXISTS {table}_tenant_select ON public.{table}")
    op.execute(
        f"CREATE POLICY {table}_tenant_select ON public.{table} FOR SELECT TO {role} USING ({expr})"
    )
    op.execute(f"DROP POLICY IF EXISTS {table}_tenant_insert ON public.{table}")
    op.execute(
        f"CREATE POLICY {table}_tenant_insert ON public.{table} FOR INSERT TO {role} WITH CHECK ({expr})"
    )
    op.execute(f"DROP POLICY IF EXISTS {table}_tenant_update ON public.{table}")
    op.execute(
        f"CREATE POLICY {table}_tenant_update ON public.{table} FOR UPDATE TO {role} "
        f"USING ({expr}) WITH CHECK ({expr})"
    )


def _apply_b8_policies(table: str, expr: str) -> None:
    _apply_select_insert_update_policies(table, "koma_app", expr)
    op.execute(f"DROP POLICY IF EXISTS {table}_tenant_delete ON public.{table}")
    op.execute(
        f"CREATE POLICY {table}_tenant_delete ON public.{table} FOR DELETE TO koma_app USING ({expr})"
    )


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return

    op.execute("SET LOCAL lock_timeout = '5s'")

    # 1. Normalize the 91 RLS policies to InitPlan `(SELECT current_setting(...))`.
    _apply_select_insert_update_policies("support_investigations", "PUBLIC", _INITPLAN_TENANT_EXPR)
    _apply_select_insert_update_policies("saas_commercial_grants", "PUBLIC", _INITPLAN_TENANT_EXPR)

    for table in _B8_TABLES:
        _apply_b8_policies(table, _INITPLAN_TENANT_EXPR)

    op.execute("DROP POLICY IF EXISTS tenant_isolation ON public.produto_cardapios_extras")
    op.execute(
        f"""
        CREATE POLICY tenant_isolation ON public.produto_cardapios_extras
        AS PERMISSIVE FOR ALL TO PUBLIC
        USING ({_INITPLAN_TENANT_EXPR})
        WITH CHECK ({_INITPLAN_TENANT_EXPR})
        """
    )

    # 2. Drop 4 duplicate unique indexes (each table already enforces an identical uq_* constraint).
    op.execute("DROP INDEX IF EXISTS public.ix_order_conversations_token_hash")
    op.execute("DROP INDEX IF EXISTS public.ix_saas_plan_changes_acceptance_id")
    op.execute("DROP INDEX IF EXISTS public.ix_saas_billing_setups_protocol")
    op.execute("DROP INDEX IF EXISTS public.ix_saas_subscriptions_restaurante_id")


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return

    op.execute("SET LOCAL lock_timeout = '5s'")

    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS ix_order_conversations_token_hash
        ON public.order_conversations (public_access_token_hash)
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS ix_saas_plan_changes_acceptance_id
        ON public.saas_plan_changes (acceptance_id)
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS ix_saas_billing_setups_protocol
        ON public.saas_billing_setups (protocol)
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS ix_saas_subscriptions_restaurante_id
        ON public.saas_subscriptions (restaurante_id)
        """
    )

    op.execute("DROP POLICY IF EXISTS tenant_isolation ON public.produto_cardapios_extras")
    op.execute(
        f"""
        CREATE POLICY tenant_isolation ON public.produto_cardapios_extras
        AS PERMISSIVE FOR ALL TO PUBLIC
        USING ({_LEGACY_DIRECT_EXPR})
        WITH CHECK ({_LEGACY_DIRECT_EXPR})
        """
    )

    for table in _B8_TABLES:
        _apply_b8_policies(table, _LEGACY_WRAPPED_EXPR)

    _apply_select_insert_update_policies("saas_commercial_grants", "PUBLIC", _LEGACY_WRAPPED_EXPR)
    _apply_select_insert_update_policies("support_investigations", "PUBLIC", _LEGACY_DIRECT_EXPR)
