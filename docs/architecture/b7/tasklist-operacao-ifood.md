# iFood Food — da homologação ao piloto

## Já comprovado (anteriormente)
- [x] O Portal iFood aprovou `Events` e `Order` do `KÔMA PDV` (`cf78fb43-f763-4af8-8076-6766953784f0`). Isso não concede `Catalog`, `Financeiro`, `Logística` nem acesso a lojas reais.
- [x] Sessão autenticada no Portal iFood confirmou Perfil Profissional (`KOMA INOVA SIMPLES I.S.`, CNPJ `70.475.779/0001-87`), aba `Permissões` desbloqueada no `KÔMA PDV`, app de teste `georlan-gomes-e-silv - Teste (C)` (`8bc6826f-3cef-4738-a04c-7dfa57214f07`) e loja FOOD de teste `4374668` (UUID `27ce3e14-4ad9-410c-a258-23a939a17f37`).
- [x] `#1790` entregou o mapa multicanal e impediu atribuição de entregador local a entrega do parceiro.
- [x] `#1789` integrou a base homologada na `main` (`0c6f46d7`): ingestão durável antes do ACK, reconciliação de mutações incertas, pedidos agendados, cancelamento e taxa pré-paga separada.
- [x] `#1793` e `#1794` integrados na `main` (`04eaaf0b`); bancada isolada (provedor simulado) validou intenção de conexão inativa, mapeamentos e fila de produtos/complementos: sem vínculo não cria comanda; depois do vínculo cria uma; replay não duplica.
- [x] Em 08/12/2026, o Portal iFood confirmou a geração de um pedido FOOD na loja de teste `4374668`: `a0264e29-d24f-41b9-ad4e-b86cf8e2e498`. A busca por esse pedido nos logs dos dois apps do portal não retornou eventos na janela consultada (inconclusivo; geração não prova ingestão, ACK ou entrada no Caixa).
- [x] Controle histórico no sandbox oficial: [PR #1749](https://github.com/Georlan/sistema-gourmet-bistro/pull/1749) registrou ACK após persistência, uma comanda preservada após reinício, aceite no Caixa e despacho até `DISPATCHED` (antecede `#1794`; não substitui prova da versão atual).

## Comprovado nesta rodada (QA + prova ao vivo na API oficial, base `b038db36` / PR #1799)
- [x] `classify_ifood_payment_for_display` conectado à ingestão (`MarketplaceIngressService.ingest_order` + `IfoodOrderTranslator.translate`), persistido em `ExternalOrderReference.raw_payload["payment_classification"]` e projetado até o Caixa (`/comandas/delivery/pendentes`, `deliveryOrderProjection.ts`, `KanbanOrderDetails.tsx`).
- [x] Regressão ponta a ponta (`backend/tests/test_ifood_payment_ingest_to_caixa.py`, 6/6) e PostgreSQL 17 com role `koma_app` sem `BYPASSRLS` (25/25) comprovaram:
  - Pago no iFood (`CREDIT` e `PIX` online) com `prepaid_platform_fee` separada, sem gerar `Pagamento` local, `payout_received=False` e sem converter PIX online em Pix manual KÔMA.
  - Dinheiro na entrega (`CASH`) mantido em aberto (`courier_payment.status == "collect"`, `amount_due == total`).
  - Pagamento misto bloqueado no tradutor (`split_or_mixed_payment_not_supported`) sem gerar `Comanda` ou `Pagamento`.
  - Método desconhecido e vínculo interno inativo marcados com `payment_needs_review=True` no Caixa, sem `Pagamento` local.
  - Replay idempotente e preservação do histórico após alteração posterior de `MarketplacePaymentMapping`.
- [x] **Prova ao vivo na API oficial (Teste C `8bc6826f-3cef-4738-a04c-7dfa57214f07`, loja FOOD `4374668` / UUID `27ce3e14-4ad9-410c-a258-23a939a17f37`, bancada PG17 isolada com `koma_app`):**
  - Pedido anterior `a0264e29-d24f-41b9-ad4e-b86cf8e2e498` (`displayId=2652`) respondeu `HTTP 200` em `GET /order/v1.0/orders/...`, porém sem eventos pendentes em `events:polling` (`count=0`).
  - Pedido novo `5d296571-2cfd-480c-bc36-87948290518a` (`displayId=3012`, evento `PLC` `dae84873-739e-4a49-b284-d584138928f7`) recebido em `events:polling` (`HTTP 200`), persistido em `ifood_inbox_events`, confirmado com `ACK` (`HTTP 202`) e retido em `needs_review` sem gerar comanda enquanto havia itens/complementos/customizações sem vínculo.
  - Vínculos aplicados via `POST /api/integracoes/canais/ifood/catalogo/vinculos/aplicar`, recuperado uma única vez para a comanda `c-ecc959d1` no Caixa (`online_payment_status=approved`, `prepaid_platform_fee=1.0`, `payment_needs_review=False`, `0` pagamentos locais) e replay sem duplicação (`COMANDAS_COUNT=1`).
  - Jornada operacional completa despachada pela `IntegrationOutbox` (`HTTP 202`) e confirmada de volta pelo iFood em `events:polling`: aceite manual (`CFM` / `CONFIRMED`), pronto (`RTP` / `READY_TO_PICKUP`), despacho (`DSP` / `DISPATCHED`) e finalização local (`finalizado`).
  - **Limitação observada no sandbox:** o gerador de "Pedidos de teste" do Portal iFood Developer não permite escolher forma de pagamento (gerou apenas `CREDIT` pré-pago) nem selecionar itens manualmente.

## Bloqueado / Pendente antes de operar
- [ ] (Opcional em teste manual) Testar pedido com dinheiro na entrega e cancelamento em pedido separado na API oficial caso seja utilizado fluxo com usuário de teste no app iFood; o comportamento de dinheiro na entrega, pagamento misto e revisão já está provado em regressão automatizada sobre o código atual.
- [ ] Validar recuperação de itens/complementos da fila em operação assistida sem depender de recaptura indefinida de pedidos antigos. Não prometer sincronização de catálogo sem acesso ao módulo `Catalog`.
- [ ] Confirmar nos chamados `#37518600` e `#37574237` (sem reabrir chamados duplicados) se houve necessidade de reemissão de credencial; antes de produção, substituir qualquer credencial exposta do `KÔMA PDV` e gravar no gestor de segredos do backend (Railway).
- [ ] **Checklist de liberação do piloto comercial (somente após aval do Georlan + loja piloto):**
  1. Solicitar permissão para a única loja piloto na aba `Permissões` do `KÔMA PDV`, obter aprovação no Portal do Parceiro, gerar novo token e ativar o vínculo exato (`restaurante_id` ≠ 1 e 6).
  2. Conferir SHA em execução (API + frontend), `auto_accept=False` (aceite manual obrigatório) e worker poller singleton (lock local único).
  3. Confirmar alertas de fila/atraso (`ifood_inbox_events` / `integration_outbox`), plano de parada imediata e reconciliação pós-primeiro turno antes de ampliar.

[Runbook do piloto](piloto-ifood-food.md) · [Contratos](contratos-ifood.md).
