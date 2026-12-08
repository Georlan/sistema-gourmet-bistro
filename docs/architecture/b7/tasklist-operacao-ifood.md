# iFood Food — da homologação ao piloto

## Já comprovado (anteriormente)
- [x] O Portal iFood aprovou `Events` e `Order` do `KÔMA PDV` (`cf78fb43-f763-4af8-8076-6766953784f0`). Isso não concede `Catalog`, `Financeiro`, `Logística` nem acesso a lojas reais.
- [x] Sessão autenticada no Portal iFood confirmou Perfil Profissional (`KOMA INOVA SIMPLES I.S.`, CNPJ `70.475.779/0001-87`), aba `Permissões` desbloqueada no `KÔMA PDV`, app de teste `georlan-gomes-e-silv - Teste (C)` (`8bc6826f-3cef-4738-a04c-7dfa57214f07`) e loja FOOD de teste `4374668` (UUID `27ce3e14-4ad9-410c-a258-23a939a17f37`).
- [x] `#1790` entregou o mapa multicanal e impediu atribuição de entregador local a entrega do parceiro.
- [x] `#1789` integrou a base homologada na `main` (`0c6f46d7`): ingestão durável antes do ACK, reconciliação de mutações incertas, pedidos agendados, cancelamento e taxa pré-paga separada.
- [x] `#1793` e `#1794` integrados na `main` (`04eaaf0b`); bancada isolada (provedor simulado) validou intenção de conexão inativa, mapeamentos e fila de produtos/complementos: sem vínculo não cria comanda; depois do vínculo cria uma; replay não duplica.
- [x] Em 08/12/2026, o Portal iFood confirmou a geração de um pedido FOOD na loja de teste `4374668`: `a0264e29-d24f-41b9-ad4e-b86cf8e2e498`. A busca por esse pedido nos logs dos dois apps do portal não retornou eventos na janela consultada (inconclusivo; geração não prova ingestão, ACK ou entrada no Caixa).
- [x] Controle histórico no sandbox oficial: [PR #1749](https://github.com/Georlan/sistema-gourmet-bistro/pull/1749) registrou ACK após persistência, uma comanda preservada após reinício, aceite no Caixa e despacho até `DISPATCHED` (antecede `#1794`; não substitui prova da versão atual).

## Comprovado nesta rodada (QA / bancada local, base `ca0ce5f3`)
- [x] `classify_ifood_payment_for_display` conectado à ingestão (`MarketplaceIngressService.ingest_order` + `IfoodOrderTranslator.translate`), persistido em `ExternalOrderReference.raw_payload["payment_classification"]` e projetado até o Caixa (`/comandas/delivery/pendentes`, `deliveryOrderProjection.ts`, `KanbanOrderDetails.tsx`).
- [x] Regressão ponta a ponta (`backend/tests/test_ifood_payment_ingest_to_caixa.py`) comprovou:
  - Pago no iFood (`CREDIT` e `PIX` online) com `prepaid_platform_fee` separada, sem gerar `Pagamento` local, `payout_received=False` e sem converter PIX online em Pix manual KÔMA.
  - Dinheiro na entrega (`CASH`) mantido em aberto (`courier_payment.status == "collect"`, `amount_due == total`).
  - Pagamento misto bloqueado no tradutor (`split_or_mixed_payment_not_supported`) sem gerar `Comanda` ou `Pagamento`.
  - Método desconhecido e vínculo interno inativo marcados com `payment_needs_review=True` no Caixa, sem `Pagamento` local.
  - Replay idempotente e preservação do histórico após alteração posterior de `MarketplacePaymentMapping`.

## Bloqueado / Pendente antes de operar
- [ ] **Prova ao vivo na API oficial (Teste C / loja `4374668` / UUID `27ce3e14-4ad9-410c-a258-23a939a17f37`):** bloqueado nesta estação por ausência das credenciais privadas `KOMA_IFOOD_CLIENT_ID` e `KOMA_IFOOD_CLIENT_SECRET` no cofre/ambiente. Assim que carregadas no backend, executar um único consumidor supervisionado em bancada (`python -m scripts.run_ifood_pilot --catalogo-da-bancada --lock-file <caminho-privado> --cycles 1` a partir de `backend/`), gerar pedido com item já mapeado se o antigo expirou e registrar `evento → persistência → ACK → comanda no Caixa → aceite manual → preparo → pronto → finalização` (e cancelamento em cenário separado).
- [ ] Validar recuperação de itens/complementos da fila contra o provedor oficial sem depender de recaptura indefinida de pedidos antigos. Não prometer sincronização de catálogo sem acesso ao módulo `Catalog`.
- [ ] Confirmar nos chamados `#37518600` e `#37574237` (sem reabrir chamados duplicados) se houve necessidade de reemissão de credencial; antes de produção, substituir qualquer credencial exposta e gravar no gestor de segredos.
- [ ] **Checklist de liberação do piloto comercial (somente após prova oficial e aval do Georlan + loja piloto):**
  1. Solicitar permissão para a única loja piloto na aba `Permissões`, obter aprovação no Portal do Parceiro, gerar novo token e ativar o vínculo exato (`restaurante_id` ≠ 1 e 6).
  2. Conferir SHA em execução (API + frontend), `auto_accept=False` (aceite manual obrigatório) e worker poller singleton (lock local único).
  3. Confirmar alertas de fila/atraso (`ifood_inbox_events` / `integration_outbox`), plano de parada imediata e reconciliação pós-primeiro turno antes de ampliar.

[Runbook do piloto](piloto-ifood-food.md) · [Contratos](contratos-ifood.md).
