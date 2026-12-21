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

[Runbook do piloto](piloto-ifood-food.md) · [Contratos](contratos-ifood.md).
