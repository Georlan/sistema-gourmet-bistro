# iFood Food — evidências da homologação e checklist operacional

O [B7 no Guia Vivo](../GUIA_VIVO_EVOLUCAO_KOMA_B0_B13.md#b7--integrações-oficiais-com-marketplaces-foco-principal-ifood) é a única leitura de estado vigente. Esta página guarda as provas e o roteiro operacional; checkboxes só mudam com evidência anexada.

## Provado no sandbox oficial
- [x] O Portal iFood aprovou `Events` e `Order` do `KÔMA PDV` (`cf78fb43-f763-4af8-8076-6766953784f0`). Isso não concede `Catalog`, `Financeiro`, `Logística` nem acesso a lojas reais.
- [x] Sessão autenticada no Portal confirmou Perfil Profissional (`KOMA INOVA SIMPLES I.S.`, CNPJ `70.475.779/0001-87`), aba `Permissões` desbloqueada no `KÔMA PDV`, app de teste `georlan-gomes-e-silv - Teste (C)` (`8bc6826f-3cef-4738-a04c-7dfa57214f07`) e loja FOOD de teste `4374668` (UUID `27ce3e14-4ad9-410c-a258-23a939a17f37`).
- [x] Controle histórico no sandbox oficial ([PR #1749](https://github.com/Georlan/sistema-gourmet-bistro/pull/1749)): validou ACK após persistência, comanda preservada após reinício, aceite e despacho até `DISPATCHED` (antecede `#1794`; não substitui prova da versão atual).
- [x] **Prova ao vivo na versão de `PR #1799` (app `Teste (C)`, loja `4374668`, bancada PostgreSQL 17 com `koma_app` sem `BYPASSRLS`):**
  - Pedido anterior `a0264e29-d24f-41b9-ad4e-b86cf8e2e498` (`#2652`) respondeu `HTTP 200` em `GET /order/v1.0/orders/...`, com `events:polling` vazio (`count=0`).
  - Pedido `#3012` (`5d296571-2cfd-480c-bc36-87948290518a`, evento `PLC` `dae84873-739e-4a49-b284-d584138928f7`) recebido em `events:polling` (`HTTP 200`), persistido em `ifood_inbox_events`, confirmado por `ACK` (`HTTP 202`) e retido em `needs_review` sem criar comanda enquanto havia itens/complementos/customizações sem vínculo.
  - Após aplicar os vínculos em `/api/integracoes/canais/ifood/catalogo/vinculos/aplicar`, o pedido entrou no Caixa como uma única comanda (`c-ecc959d1`, `online_payment_status=approved`, `delivery_forma_pagamento=credit`, `prepaid_platform_fee=1.0`, `0` pagamentos locais) e o replay não duplicou.
  - A `IntegrationOutbox` despachou (`HTTP 202`) e o iFood devolveu em `events:polling` os eventos de aceite (`CFM`), pronto (`RTP`) e despacho (`DSP`); fechamento concluído no KÔMA sem pagamento local.
  - **Escopo real dessa prova:** comprova cartão pré-pago (`CREDIT`) no sandbox, **não** operação real nem conciliação de repasses (o gerador de pedidos de teste do Portal não permite escolher pagamento ou itens).

## Coberto apenas por regressão automatizada (sem prova na API oficial)
- [x] `#1790`, `#1789`, `#1793`, `#1794` integrados na `main` (`ca0ce5f3`): mapa multicanal, ingestão durável antes do ACK, reconciliação de mutações incertas, agendamento, cancelamento, taxa pré-paga separada, fila de catálogo e bloqueio de atribuição de motoboy local em entrega parceira.
- [x] `PR #1799` (`backend/tests/test_ifood_payment_ingest_to_caixa.py` + `tests/ifoodPaymentReviewCaixaUi.test.tsx` + PG17 RLS):
  - **Pago no iFood (`CREDIT` e `PIX` online):** `prepaid_platform_fee` separada, `payout_received=False`, `0` registros em `Pagamento`, sem converter PIX online em Pix manual KÔMA.
  - **Dinheiro na entrega (`CASH`):** permanece em aberto (`courier_payment.status == "collect"`, `amount_due == total`).
  - **Pagamento misto:** bloqueado no tradutor (`split_or_mixed_payment_not_supported`), com `0` comandas e `0` pagamentos locais.
  - **Forma desconhecida, bandeira específica inativa (`card.brand`) e vínculo interno inativo:** sinalizados com `payment_needs_review=True` até a UI do detalhe no Caixa (`useCashierOrders.ts` + `KanbanOrderDetails.tsx`), sem gerar `Pagamento` local.
  - **Preservação histórica:** alteração posterior de `MarketplacePaymentMapping` não reescreve pedidos já persistidos.

## Depende da loja piloto real e ação do Georlan (piloto preparado, desligado)
- [ ] **Credenciais de produção (`KÔMA PDV`):** conferência no Railway mostrou `RAILWAY_IFOOD_KEYS: []`. Nunca usar credenciais do `Teste (C)` nem segredo exposto em print. Confirmar nos chamados `#37518600` e `#37574237` (sem abrir chamado duplicado) se houve reemissão e gravar `KOMA_IFOOD_CLIENT_ID` e `KOMA_IFOOD_CLIENT_SECRET` do `KÔMA PDV` no cofre do Railway.
- [ ] **Autorizar uma única loja piloto:** com aval da loja (preservando IDs `1` e `6` fora do piloto), solicitar acesso na aba `Permissões` do `KÔMA PDV`, aguardar aprovação no Portal do Parceiro, gerar novo token e ativar o `MarketplaceMerchantBinding` para o par exato `(restaurante_id, merchant_id)` com `auto_accept=False`.
- [ ] **Roteiro operacional do primeiro turno (após aval):**
  1. **Vínculo de itens e adicionais:** conferir catálogo permitido e tratar pendências em `Integrações → Canais → iFood` (`/api/integracoes/canais/ifood/catalogo/pendencias` → `/vinculos/aplicar`).
  2. **Consumidor único e aceite manual:** conferir SHA em produção, manter `auto_accept=False` e rodar um único poller (`run_ifood_pilot.py` com lock exclusivo + `KOMA_IFOOD_PILOT_ENABLED=1`, `KOMA_IFOOD_PILOT_RESTAURANT_ID`, `KOMA_IFOOD_PILOT_MERCHANT_ID`).
  3. **Verificação Caixa/Kanban:** confirmar chegada como `pendente`, aceite manual, preparo/pronto/despacho, revisão de recebimentos (`payment_needs_review`) e ausência de cobrança duplicada.
  4. **Reversão segura:** parar o worker, remover `KOMA_IFOOD_PILOT_ENABLED`, inativar apenas o `MarketplaceMerchantBinding` da loja piloto (sem apagar inbox/outbox/pedidos) e conciliar eventos em voo no Portal do Parceiro.

## Onboarding em dois caminhos (backend em revisão, 22/12/2026)

Fluxo implementado no backend (frontend ainda não existe; nada publicado nem ativado):

- **Loja nova (pré-tenant):** `POST /api/ifood-onboarding/requests` com contato, nome do restaurante, CNPJ (só dígitos, com dígito verificador) e `merchant_id` opcional. Retorna token de retomada opaco (só o hash SHA-256 é guardado; expira em 14 dias). Retomada por `GET/PATCH /api/ifood-onboarding/requests/current` com header `X-Resume-Token` (PATCH só enquanto pendente, para informar/corrigir o `merchant_id`). Pré-cadastro **não reserva CNPJ nem merchant**: solicitações pendentes iguais coexistem, inclusive unidades da mesma rede.
- **Restaurante existente:** `GET/POST /api/integracoes/canais/ifood/onboarding` (`configuracoes:administrar`, escopo do tenant; CNPJ pré-preenchido do perfil fiscal quando houver). Com `merchant_id`, registra também a intenção pendente no binding existente — formulário nunca concede autorização.
- **Operador:** `GET /api/super-admin/ifood-onboarding` e `POST /api/super-admin/ifood-onboarding/{id}/transitions` (`platform:integrations:manage`), evidência obrigatória em toda ação:
  1. `mark_requested` — solicitação registrada no Portal do Parceiro (Order+Events) → `awaiting_store_approval`. Quem aprova é o dono da loja, no Portal dele.
  2. `verify` — exige `merchant_id` exato + evidência da autorização no Portal. Merchant já ativo em outro tenant, ou e-mail já existente no caminho novo, viram `conflict` para revisão (sem expor a outra loja; o operador pode repetir informando `target_restaurante_id` explícito). Loja nova é provisionada só em preparação (`defer_trial=True`, termos `not_contracted`, sem plano comercial escolhido na UI e sem cobrança/trial novo; o motor de provisionamento grava o plano interno padrão `pro`). Binding nasce `authorized`, módulos events/order conforme evidência, `active=False`, `auto_accept=False`: pronto para teste, **sem receber pedidos**. Replay de `verify` não provisiona nem duplica binding.
  3. `release_operational` — só de `verified_ready_for_test`, com evidência do checklist; ativa o binding mantendo `auto_accept=False`.
  4. `reject` / `conflict` / `revoke` — saídas com evidência; `revoke` inativa o binding e cancela a solicitação.
- Estados: `received → awaiting_store_approval → verifying → verified_ready_for_test → operational_released`; saídas `rejected`/`expired`/`conflict`/`cancelled`. Expiração preguiçosa derruba pendente vencida ao ser lida.

Dependências e limites:

- [ ] **Merchant/Catalog não homologados:** não há vínculo automático de loja nem cardápio pronto a partir do onboarding; módulos catalog/financial/shipping nunca são marcados como autorizados por este fluxo. A autorização continua manual no Portal do Parceiro e a conferência de catálogo/de-para segue o roteiro do piloto.
- [ ] **Migração `20261222b7onb1`** (`ifood_onboarding_requests`, RLS tenant próprio ou contexto 0 do operador/pré-tenant, sem DELETE para `koma_app`, função `koma_internal.ifood_active_binding_owner` só com ids): fazer rebase se o PR #1915 (expurgo/watchdog/receptor) trouxer migração nova antes do merge, para manter um único head.
- [ ] **Ativação do dono da loja nova:** o token de convite do admin gerado pelo provisionamento não é retornado nem guardado no onboarding (segredo fora); a entrega do acesso segue o fluxo existente de convite/recuperação — definir esse passo antes de abrir o caminho público.
- [ ] **Frontend** dos dois caminhos (formulário público com retomada, tela do tenant e fila do operador) e prova em PostgreSQL com `koma_app` sem `BYPASSRLS` antes de qualquer ativação comercial. Nunca pedir senha do iFood em nenhum passo.

[Runbook do piloto](piloto-ifood-food.md) · [Contratos](contratos-ifood.md).
