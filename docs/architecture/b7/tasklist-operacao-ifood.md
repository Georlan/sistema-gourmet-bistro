# iFood Food — evidências da homologação e checklist operacional

O [B7 no Guia Vivo](../GUIA_VIVO_EVOLUCAO_KOMA_B0_B13.md#b7--integrações-oficiais-com-marketplaces-foco-principal-ifood) é a única leitura de estado vigente. Esta página guarda as provas e o roteiro operacional; checkboxes só mudam com evidência anexada.

## Verificação de 28/12/2026

- [x] #2078 em `f56f19739` com Railway, Safety Gate e convergência verdes. Pré-voo local de produção sem chamada ao iFood indica desligado, sem credencial, sem autorização local e recuperação pendente. Presença desativada.
- [x] Sandbox #1989 em PG17. Commit verificado antes do ACK, retomada após 62 s com um GET de detalhe, uma comanda, replay sem duplicidade. Aceite manual, um PrintJob, KDS e expedição. Evento CONCLUDED visto depois, sem ACK final.
- [ ] QA deve manter a mesma base até persistir e confirmar o evento final. Validar impressão e entrega físicas separadamente.
- [x] Merchant de teste com sete turnos. Criação 201 e remoção 204 tiveram leituras imediatas defasadas. Consultas posteriores mostraram uma e depois zero pausas. Evitar reenvio. A candidata aceita TEST sem alterar permissões. Catálogo lido duas vezes com seis itens e sete grupos estáveis.
- [ ] Financial retornou 202 com referência, mas o GET 200 divergiu em unidade, mês e ID. Obter resultado coerente antes de qualquer conciliação externa. Conflito 409 e CSV.gz validados apenas localmente. Nenhum download ou lançamento.
- [ ] Operação e responsável técnico devem cumprir o [roteiro do primeiro turno](piloto-ifood-food.md#primeiro-turno-autorizado) antes de ativar. Aguardar escopos adicionais em separado.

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
- [ ] **Custódia da credencial comercial.** Em 26/12 o Railway não mostrou variáveis iFood no serviço da API nem nas compartilhadas da produção. O protocolo #37574237 está encerrado e não comprova rotação. Confirmar a custódia e o histórico de exposição. Se houve exposição, substituir somente pelo procedimento autorizado. Manter o cliente aprovado, ID e segredo comerciais exclusivamente no cofre do backend. Nunca transportar o segredo de teste para produção.
- [x] **Aprovação externa registrada.** A aba Permissões e o Portal do Parceiro mostram a candidata com acesso autorizado. O app comercial está configurado como “Não listado”. Não alterar a visibilidade nem confundir o programa Super Integradoras com a publicação normal.
- [ ] **Conferência interna.** A candidata já tem cadastro em preparação. Usar Configurações → Integrações na própria unidade e recuperar a aprovação existente. Comparar UUID, responsável e módulos no Super Admin. Só após conferência do vínculo inativo, credencial segura e autorização específica, validar o OAuth e liberar o par exato com aceite manual. Manter 1 e 6 fora do piloto.
- [ ] **Roteiro operacional do primeiro turno (após aval):**
  1. **Vínculo de itens e adicionais:** conferir catálogo permitido e tratar pendências em `Integrações → Canais → iFood` (`/api/integracoes/canais/ifood/catalogo/pendencias` → `/vinculos/aplicar`).
  2. **Consumidor único e aceite manual:** conferir SHA em produção, manter `auto_accept=False` e rodar um único poller (`run_ifood_pilot.py` com lock exclusivo + `KOMA_IFOOD_PILOT_ENABLED=1`, `KOMA_IFOOD_PILOT_RESTAURANT_ID`, `KOMA_IFOOD_PILOT_MERCHANT_ID`).
  3. **Verificação Caixa/Kanban:** confirmar chegada como `pendente`, aceite manual, preparo/pronto/despacho, revisão de recebimentos (`payment_needs_review`) e ausência de cobrança duplicada.
  4. **Reversão segura:** parar o worker, remover `KOMA_IFOOD_PILOT_ENABLED`, inativar apenas o `MarketplaceMerchantBinding` da loja piloto (sem apagar inbox/outbox/pedidos) e conciliar eventos em voo no Portal do Parceiro.

## Cadastro em dois caminhos · 22/12/2026

- [x] O restaurante avulso usa Configurações → Integrações → Canais iFood. A permissão `configuracoes:administrar` permite consultar ou solicitar o vínculo da própria unidade. O CNPJ vem do perfil fiscal quando disponível. A solicitação não cria outro restaurante.
- [x] Quem já vende no iFood escolhe esse caminho em `/comecar`. O formulário pede dados de contato, CNPJ, senha própria do KÔMA e, se conhecido, ID da unidade. O pré-cadastro não reserva CNPJ ou unidade, não cria loja e não pede plano. Se a primeira resposta se perder, o formulário repete o POST com a mesma chave UUIDv4 em `X-Idempotency-Key` e os mesmos dados. A retomada usa o token opaco em `X-Resume-Token` por 14 dias. O servidor guarda apenas os hashes da senha e do token. Só se corrige a unidade antes do envio ao portal.
- [x] Super Admin → Onboarding iFood exige `platform:integrations:manage` e evidência em cada etapa. O operador registra a solicitação no portal (`mark_requested`). O responsável aprova no Portal do Parceiro. O operador registra essa aprovação (`record_approval`) e depois confere o mesmo UUID e os módulos Events e Order (`verify`). Não há consulta automática ao portal.
- [x] Somente a verificação cria a nova loja em preparação. O motor usa o plano interno padrão, mantém os termos sem contratação e não inicia trial, cobrança ou janela de operação. A retomada confere o recibo da solicitação e o administrador exato, inclusive depois de falha entre os commits. Divergência de conta, CNPJ ou unidade interrompe a operação.
- [x] O vínculo final fica autorizado e inativo, sem autoaceite. A unicidade do vínculo ativo continua no índice parcial de provedor e unidade. Um vínculo ativo legado permanece intacto. A API recusa `release_operational`. O fluxo não importa pedidos.
- [x] Regressões em `test_ifood_onboarding.py`, `test_ifood_channel_settings_pr1.py` e `test_ifood_onboarding_postgres.py` cobrem os dois caminhos, RBAC, RLS com dois restaurantes, concorrência e falha parcial. O cenário PostgreSQL usa banco descartável e papel membro de `koma_app` sem BYPASSRLS. A migração `20261222b7onb1` sucede `20261222addonintent` (#1936).
- [x] **Recuperação confiável e expurgo offline (22/12/2026, #1941 substituiu #1915):** migração `20261221b7rec1` reconciliada sobre `20261222b7onb1` (head único, `upgrade`/`downgrade`/`upgrade` validados em PostgreSQL 17). Testes PG17 com `koma_app` (sem `BYPASSRLS`), `FORCE RLS` e dois tenants sintéticos validam ACK + falha na gravação, retomada sem duplicar comanda, revogação antes e durante a busca/retomada, corrida concorrente entre 2 workers (`1` `GET`, `1` comanda), expurgo offline com importador parado (atraso medido de `90s` após janela de `8 min` sob ciclo de `180s`) e watchdog QA (`ifood_recovery_maintenance.py check` retornando `execution_missing` / exit `1` sem serviço pago). Piloto comercial permanece desligado (`auto_accept=False`).
- [x] **Recuperação no sandbox oficial em 26/12.** No pedido de teste #8756 em `a3edffe1f` (#2061), o polling respondeu 200. Outra conexão confirmou o commit antes do ACK 202. Houve um GET 200 do detalhe e interrupção forçada após salvar a projeção cifrada, antes da comanda. Após reinício e 62 segundos, o polling 204 deixou a recuperação concluir uma única comanda, um pedido e uma referência, sem outro GET. Taxa separada e nenhum pagamento local ou impressão antes do aceite. Nenhum novo aceite ou despacho nesta prova.
- [x] **Limites da prova.** Dois leitores, exclusão do segundo poller, isolamento RLS, replay, revogação e reativação foram exercitados em PostgreSQL 17 local com papel restrito. Nenhuma autorização foi removida do portal. Se o processo cair entre o GET e a gravação, o marcador exige revisão.
- [ ] **Ainda bloqueado.** Concluir os requisitos operacionais do turno. A #2078 foi publicada em `f56f19739`. Provar a limpeza e o recebimento dos alertas no ambiente alvo, inclusive depois da parada. A flag de recuperação continua sem alteração. Merchant e Catalog ainda precisam de escopo comercial e homologação. Financial tem trilha própria. Essas extensões não impedem o piloto básico de Order/Events autorizado.

Para reverter o código, preservar a tabela de solicitações, os recibos e os vínculos. Não apagar evidências nem reproduzir ações no portal. O downgrade destrutivo foi exercitado somente em QA descartável.

[Runbook do piloto](piloto-ifood-food.md) · [Contratos](contratos-ifood.md).
