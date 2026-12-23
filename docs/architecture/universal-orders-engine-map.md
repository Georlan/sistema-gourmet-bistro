# Mapa do Motor Universal de Pedidos — Caminhos, Autoridade e Gaps (PR A)

**Base auditada (`origin/main`):** `672bdb6ba16c66e5f5a957dfc8a29c968a9cb909`  
**PR de referência (não integrado):** `PR #1789` (`a0fe4e1440585848a059c75a404f4d8e8e0bddde`, draft)  
**Dependência do PR A em relação ao PR #1789:** **Nenhuma.** Todas as análises, correções e testes deste PR executam diretamente sobre `origin/main` (`672bdb6b`).

---

## 1. Mapa dos Caminhos Reais na `main` (`672bdb6b`)

Todos os canais convergem para `OrderApplicationService.create_order` (`backend/app/application/orders/service.py`) e para `OrderLifecycleCoordinator` (`backend/app/application/orders/lifecycle.py`):

| Origem / Canal | Entrada HTTP / Worker | Adapter de Borda | `OrderChannel` | Modalidades (`FulfillmentType`) | Estado Inicial (`delivery_status` / `Lancamento.status`) |
|---|---|---|---|---|---|
| **PDV / Balcão / Caixa** | `routes/orders_core.py` | `pos_adapter.py` | `POS` | `DINE_IN`, `PICKUP`, `DELIVERY` | `producao` (exceto mesa vinculada: `delivery_status=None`, `Lancamento=producao`) |
| **Garçom / Salão** | `routes/orders_core.py` | `waiter_adapter.py` / `waiter_modifiers_adapter.py` | `WAITER` | `DINE_IN`, `PICKUP`, `DELIVERY` | Salão: `delivery_status=None`, `Lancamento=producao` |
| **Cardápio Próprio / QR Mesa** | `routes/cardapio*.py` | `web_adapter.py` | `WEB_CARDAPIO`, `QR_MESA` | `DINE_IN`, `PICKUP`, `DELIVERY` | `pendente` (`await_manual_acceptance` ou fluxo digital); Pix manual nasce `online_payment_status="pending"` sem baixa financeira |
| **Marketplace (iFood)** | `ifood_event_ingress.py` → `ifood_inbox_events` → `marketplace_inbox_consumer.py` | `ifood_order_translator.py` → `MarketplaceIngressService` | `IFOOD` | `DELIVERY`, `PICKUP` | `pendente` (`await_manual_acceptance=True`); `ExternalOrderReference` gravado na mesma transação |
| **Adapter Genérico Legado** | Chamada direta | `MarketplaceProviderAdapter` (`provider_adapter.py`) | Configurado pelo adapter | Configurado pelo adapter | Chama `OrderApplicationService.create_order` direto (sem `MarketplaceIngressService` nem `merchant_id`) |

---

## 2. Fontes de Autoridade

| Dimensão | Fonte de Autoridade (Fontes Próprias) | Fonte de Autoridade (Pedidos Importados / Marketplace) | Observação na `main` (`672bdb6b`) |
|---|---|---|---|
| **Tenant (`restaurante_id`)** | Sessão autenticada / slug da loja (`require_tenant_id`) | `MarketplaceMerchantBinding` ativo `(provider, merchant_id) -> restaurante_id` | Nunca confiar em `restaurant_id` vindo de payload JSON externo |
| **Modalidade (`FulfillmentType`)** | Comando do canal (`DINE_IN`, `PICKUP`, `DELIVERY`) | Tradutor do provedor (`DELIVERY` ou `PICKUP` no `MarketplaceOrderLogistics`) | `DINE_IN` externo ainda bloqueado no `MarketplaceOrderLogistics` |
| **Logística (`delivered_by`)** | Sempre `merchant` (delivery) ou `pickup` (retirada) | `MarketplaceOrderLogistics.delivered_by` (`merchant`, `marketplace`, `pickup`) | **Gap corrigido neste PR:** `dispatch_order` e `atribuir_entregador_delivery` não bloqueavam expedição local quando `delivered_by == "marketplace"` |
| **Preço / Taxas / Descontos** | Catálogo + `OrderPricingService` + `resolve_server_delivery_fee` no servidor | `ExternalPricingSnapshot` (preços de itens, modificadores, frete, descontos e `customer_total` do canal) | `main` bloqueia `service_fee > 0` em `ExternalPricingSnapshot` (tratado no `#1789` via `prepaid_platform_fee`) |
| **Financeiro** | `Pagamento` aprovado; Pix manual (`PR #1786`) aceita pedido sem quitar | `MarketplaceOrderPayment.status` (`prepaid` vs `collect_on_delivery`); pré-pago não gera `Pagamento` local | `comanda.online_payment_status = "approved"` quando `prepaid=True`, com guarda em `_ensure_no_approved_payment_before_cancel_or_reject` |
| **Operacional** | `Comanda.delivery_status` + `Lancamento.status` via `OrderStateMachine` | Mesma máquina de estados + `apply_external_status` (sem regredir estado terminal) | `OrderApplicationService` unifica Kanban, KDS e Caixa |
| **Externo (`external_sync`)** | N/A | `ExternalOrderReference.raw_payload["external_sync"]` + `IfoodOutboundSyncService` | `IfoodOutboundSyncService` na `main` filtra `provider == "ifood"` e não é chamado pelo `dispatcher.py` padrão |
| **Impressão & Outbox** | `PrintIntent` (Core Universal de Impressão) + `IntegrationOutbox` | Mesmos motores; `enqueue_outbox_event_in_session` na mesma transação | Preserva idempotência por `idempotency_key` |

---

## 3. O que está na `main` (`672bdb6b`) vs. no `PR #1789` (`a0fe4e14`)

| Capacidade | Na `main` (`672bdb6b`) | No `PR #1789` (`a0fe4e14`, draft) |
|---|---|---|
| `MarketplaceIngressService` + `MarketplaceMerchantBinding` + `IfoodInboxEvent` | Sim | Sim (estendido) |
| Pix manual Cardápio → Caixa → Kanban (`PR #1786`) | Sim (`dda64579`) | Sim (base `672bdb6b`) |
| Taxa de serviço pré-paga do canal (`prepaid_platform_fee`) | Não (rejeita `service_fee != 0`) | Sim |
| Agendamento iFood (`IfoodScheduleWindow`) | Não (rejeita `scheduled_for`) | Sim |
| Cancelamento oficial com códigos e dialog no Caixa | Não | Sim |
| `outbox/dispatcher.py` encaminhando status ao iFood quando piloto ativo | Não (apenas webhooks/push/WhatsApp) | Sim (acoplado a `IfoodPilotConfig`) |
| Bloqueio de expedição local quando `delivered_by == "marketplace"` | **Não (bug reproduzível)** | Não |
| Validação de `ExternalOrderReference.merchant_id` na coluna dedicada | **Parcial (só olha `raw_payload`)** | Igual à `main` |

---

## 4. Desvios Reproduzíveis Corrigidos neste PR A

1. **Vínculo de entregador local indevido com entrega do parceiro (`delivered_by == "marketplace"`):**
   - `OrderApplicationService.dispatch_order` e `PUT /comandas/{comanda_id}/delivery/entregador` permitiam vincular `courier_id`/`motoboy_id` próprio a pedidos cuja logística pertence ao marketplace (`delivered_by == "marketplace"`).
   - **Correção:** bloquear atribuição de `courier_id`/`motoboy_id` local quando `delivered_by == "marketplace"` (exceto via transição externa autorizada `db.info["order_outbox_external_origin"]`), preservando o fluxo existente sem motoboy.
2. **Validação de `merchant_id` em `ExternalOrderReference`:**
   - `_require_reference_merchant` verificava apenas `raw_payload["merchant_id"]`, ignorando a coluna dedicada `ExternalOrderReference.merchant_id`.
   - **Correção:** validar usando `ref.merchant_id` como fonte primária (com fallback explícito para `raw_payload["merchant_id"]` apenas quando a coluna for nula) e não aceitar `merchant_id IS NULL` em `resolve_external_reference` quando `merchant_id` for exigido estritamente.
