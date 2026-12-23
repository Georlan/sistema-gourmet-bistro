# Frente B — Fila de Preparação B2C / C10 (Independente do Billing SaaS)

> **Status:** Proposta arquitetural candidata (`C10`). Não autoriza alterações produtivas, contratação de gateways, aumento de planos de infraestrutura ou mistura com o Asaas das assinaturas SaaS.
> **Prioridade:** Secundária frente ao fechamento operacional do Asaas SaaS (Frente A / P0).

## Premissas aprovadas para preparação local

- Repositório B2C separado (Expo / React Native + backend FastAPI dedicado).
- Contratos OpenAPI e tokens de design versionados (`--koma-*`).
- Integração com PDV via `B2CBridge` (APIs e eventos), sem acoplamento de banco direto.
- Isolamento estrito de dados, permissões e ledger financeiro independente do Asaas SaaS.
- Orçamento inicial de infraestrutura: até **R$ 500/mês** (teto de **R$ 50/mês** para IA).

## Fila de execução preparada (sem bloquear o Billing SaaS)

| ID | Frente B2C / C10 | Estado | Critério de saída |
|---|---|---|---|
| `B2C-01` | ADRs e documentação C10 | Pendente (local) | ADRs de separação de repositório, ledger, identidade e limites financeiros aprovados. |
| `B2C-02` | Estrutura inicial do repositório B2C | Pendente (local) | Monorepo/repo Expo + FastAPI + OpenAPI + tokens de design versionados. |
| `B2C-03` | Contrato `B2CBridge` (PDV ↔ B2C) | Pendente (local) | Schema OpenAPI + eventos idempotentes validados sem acoplar tabelas do PDV. |
| `B2C-04` | Testes em PostgreSQL 17 descartável e provas de isolamento | Pendente (local) | Suíte RLS/isolamento B2C × PDV aprovada em PG17 efêmero. |
| `B2C-05` | Benchmark de carga, falhas e revisão Supabase Advisors | Pendente (análise abaixo) | Tratar achados do Supabase Advisors (`auth_rls_initplan`, `duplicate_index`, `unindexed_foreign_keys`, `rls_enabled_no_policy` em `koma_internal.transaction_reset_backups`). |
| `B2C-06` | Validação Expo, Next.js/vinext, mapas e publicação mobile | Pendente (local) | Matriz de builds e requisitos Apple/Google para clube de benefícios documentada. |
| `B2C-07` | Comparativo de gateways B2C (tarifas padrão, split, estorno, chargeback) | Pendente (local) | Matriz comparativa com tarifas padrão (sem promoções temporárias), mantendo Asaas SaaS isolado. |
