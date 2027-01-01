# iFood Food — evidências da homologação e checklist operacional

O [B7 no Guia Vivo](../GUIA_VIVO_EVOLUCAO_KOMA_B0_B13.md#b7--integrações-oficiais-com-marketplaces-foco-principal-ifood) é a única leitura de estado vigente. Esta página guarda as provas e o roteiro operacional; checkboxes só mudam com evidência anexada.

## Verificação de 28/12/2026

- [x] #2075 integrada em `4ffd270e3`. A [#2079](https://github.com/Georlan/sistema-gourmet-bistro/pull/2079) preservou o catálogo bidirecional, integrou às 17h54 BRT e foi publicada em `72544fbc727eb8e5fbd4a3d73ddabac315380b28`. [CI da candidata](https://github.com/Georlan/sistema-gourmet-bistro/pull/2079/checks), [convergência](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52383643617) (API e frontend confirmados no SHA às 17h56 BRT, smoke sem falhas) e [Safety Gate](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52383643431) verdes. Não é liberação do piloto.
- [x] Portal do Parceiro autenticado às 20h20 BRT, Developer exibia permissão da candidata ativa e Webhook desativado antes de recarregar. Sessão Developer expirou ao atualizar; reautenticação na nuvem travou na verificação Cloudflare, o fundador adiou. Confirmação do responsável/escopo interno e custódia da credencial continuam pendentes.
- [ ] Consulta pontual nas cinco caixas autorizadas localizou a aprovação Order/Events de 21/12, sem resposta oficial localizada ao ticket 38571169 Merchant/Catalog. A ausência de e-mail localizado não é recusa do escopo; retomar consulta autenticada posteriormente.
- [x] #2079 em PG17 e RLS com transporte simulado. Em `test_pg17_concluded_and_ack_survive_restart_and_redelivery`, a conexão independente vê a gravação antes do ACK. CONCLUDED persiste após 503 sem recibo. A reentrega 202 grava o primeiro horário de confirmação. Replay preserva seis envelopes, seis recibos, uma comanda finalizada, um GET de detalhe e nenhum pagamento local. A migração aditiva `20261228b7ack1` deixa o histórico sem recibo desconhecido como nulo.
- [x] Merchant distingue falha anterior ao envio, rejeição, timeout, limite de requisições e confirmação divergente. Após envio incerto só permite consultar. Merchant, Financial mensal e mutações de catálogo não repetem o comando em 401. Vínculo de produto exige identidade e releitura consistentes. Opções e categorias sem confirmação independente ficam pendentes de conferência.
- [x] Conferidos os dois comunicados do iFood Developer sobre vouchers. O adiamento substitui 01/01/2027 por **01/03/2027** para o novo tratamento, condicionado à opção do cliente. Até 28/02 o voucher do iFood sobre itens ou carrinho segue como recebível, sem desconto fiscal. Para optantes, a partir de março o desconto passa ao documento fiscal do produto, sem nota de débito nessa mecânica e com ajuste da comissão. O repasse não muda. QA em 28/02 e 01/03 confere cobrança de R$ 28 e repasse esperado de R$ 33 no mesmo exemplo de patrocínio dividido. Essa prova não emite documento fiscal.
- [ ] Fiscal e responsável da unidade devem validar adesão e documento fiscal antes de usar a nova mecânica. Não aplicar a regra por data a todos os benefícios nem confundir com vale-refeição. Sem alteração automática de tributação, emissão ou baixa nesta entrega.

- [x] #2078 em `f56f19739` com Railway, Safety Gate e convergência verdes. Pré-voo local de produção sem chamada ao iFood indica desligado, sem credencial, sem autorização local e recuperação pendente. Presença desativada.
- [x] Sandbox #1989 em PG17. Commit verificado antes do ACK, retomada após 62 s com um GET de detalhe, uma comanda, replay sem duplicidade. Aceite manual, um PrintJob, KDS e expedição. Evento CONCLUDED visto depois, sem ACK final.
- [ ] QA deve repetir no sandbox oficial com a mesma base até persistir e confirmar o evento final. Validar impressão e entrega físicas separadamente.
- [x] Merchant de teste com sete turnos. Criação 201 e remoção 204 tiveram leituras imediatas defasadas. Consultas posteriores mostraram uma e depois zero pausas. Evitar reenvio. A candidata aceita TEST sem alterar permissões. Catálogo lido duas vezes com seis itens e sete grupos estáveis.
- [ ] Financial retornou 202 com referência, mas o GET 200 divergiu em unidade, mês e ID. Obter resultado coerente antes de qualquer conciliação externa. Conflito 409 e CSV.gz validados apenas localmente. Nenhum download ou lançamento.
- [ ] Operação e responsável técnico devem cumprir o [roteiro do primeiro turno](piloto-ifood-food.md#primeiro-turno-autorizado) antes de ativar. Aguardar escopos adicionais em separado.

## Candidata local de horários (01/01/2027; base #2090)

- [x] Recibo durável sandbox em vínculo existente, claim antes do PUT, aceite persistido e leitura posterior autenticada sem repetir escrita; `202` enquanto só há leitura antiga, estado de conflito bloqueante e agenda exibida sempre observada. Revisão inclui geração do recibo, mesmo após ciclo A→B→A.
- [x] Regressão de replay A→B→A, 370 pytest iFood sem falhas, teste PG17 dedicado de dois claims e RLS em role restrita, migração e reversão protegida validadas em banco descartável, Playwright 390/1366.
- [ ] Revisão independente, merge autorizado, migration em ambiente alvo, CI e homologação oficial Merchant com Portal. Candidata local, não liberada.
- [ ] Definir fluxo supervisionado de resolução de envio ambíguo/crash/conflito antes de liberar nova alteração bloqueada; nunca desbloquear com nova escrita automática. Esta candidata preserva o recibo e fecha somente aceite já conhecido com readback estrito.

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
- [ ] **Ainda bloqueado.** Concluir os requisitos operacionais do turno. A #2075 foi publicada em `4ffd270e3` com a #2078. Provar a limpeza e o recebimento dos alertas no ambiente alvo, inclusive depois da parada. A flag de recuperação continua sem alteração. Merchant e Catalog ainda precisam de escopo comercial e homologação. Financial tem trilha própria. Essas extensões não impedem o piloto básico de Order/Events autorizado.

Para reverter o código, preservar a tabela de solicitações, os recibos e os vínculos. Não apagar evidências nem reproduzir ações no portal. O downgrade destrutivo foi exercitado somente em QA descartável.

[Runbook do piloto](piloto-ifood-food.md) · [Contratos](contratos-ifood.md).

### Candidata 01/01/2027 — transporte webhook centralizado (base `01f71ffbb842`)

- Rota única proposta `POST /api/webhooks/ifood`, montada no FastAPI, classificada como `public_signed_webhook`. Usa os bytes exatos, HMAC SHA-256 e a credencial pinada do piloto; 128 KiB no transporte, confirmação 202 após commit, replays deduplicados, erro de persistência 503, validação/lock do vínculo na mesma sessão. KEEPALIVE responde 200 e lista exclusivamente o merchant autorizado quando presença foi explicitamente habilitada. Não habilita piloto, presença, polling ou consumo no startup. O runner supervisionado continua responsável pelo inbox. Não amplia escopo de merchant, não usa ID 1/6, não expõe segredo.
- Em 01/01, consulta somente leitura: `https://api.komafood.com.br/health` respondeu 522; `https://sistema-gourmet-bistro-production.up.railway.app/health` respondeu 200, raiz mostrou `01f71ffbb842`. Antes da publicação, `GET /api/webhooks/ifood` retornou 404. URL candidata (não pronta para cadastro antes de deploy autorizado e prova do piloto) `https://sistema-gourmet-bistro-production.up.railway.app/api/webhooks/ifood`.
- Portal Developer autenticado: webhook do app comercial estava desativado, URL vazia; não alterado. Loja de teste Food Restaurante 4374668/27ce3e14-4ad9-410c-a258-23a939a17f37. Ticket 38571169 em análise, escopo Food confirmado e checklist publicado. Portal Parceiro da loja de teste exige login. Não houve envio de pedido oficial nesta rodada. Evidência local de webhook → inbox → tradutor → endpoint de pendentes do Kanban **não é** homologação visual/externa.
- [ ] Merchant vídeos separados: (1) listar lojas, detalhes, disponibilidade; (2) cadastrar pausa, listar, remover, verificar cada estado no Portal Parceiro; (3) sábado 10–19h, domingo 09–12/13–16/17–23h, consultar e reler no Portal preservando a semana; usar exclusivamente a loja de teste.
- [ ] Catalog vídeos separados: (1) categoria `Teste Homologação`, item `Produto Teste` ativo, preço e upload de foto; (2) grupo e dois complementos ativos com nome, preço, foto; (3) alterar nome/foto e usar PATCH oficiais de preço/status de item/complementos, reler estado e preservar IDs. Lacuna detectada: `OptionDraft` e `OpcaoModificador` não têm foto; grafo de `PUT /items` precisa ser validado contra produtos/optionGroups/optionIds/productId e UUIDs oficiais antes de gravar. Não declarar cenário aprovado com mock.
- [ ] Após gravação, seis links de vídeo com acesso verificado, data/hora, client_id de teste e logs de HTTP Requests no Developer Portal; nenhum segredo, dado real ou publicação comercial. Pedido teste real e conexão HTTPS dependem de credencial/ambiente autorizado, deploy e worker. Não cadastrar URL no app comercial ou habilitar webhook antes da prova supervisionada.
- Prova local desta candidata: rota antes ausente (teste vermelho 404), regressão focal 105 passaram/15 pulados por PG17; bancada PG17 descartável com role sem BYPASSRLS: 35 passaram (inclui 8 callbacks concorrentes, 1 inbox e isolamento do segundo tenant), container removido. Playwright desktop 1366: 1 cenário completo passou (27,44s de vídeo; retirada/entrega por POST real da rota assinada, detalhe do provedor simulado, projeção na tela em 522/511ms e replay sem duplicar). O Portal Parceiro autenticado pelo titular listou somente a loja real Bagueteria; acesso à unidade Food de teste não disponível por essa conta. Sem vídeo oficial nem logs externos novos, nenhuma alteração em loja real.

## Rechecagem 01/01/2027 — 14h35 Ceará

- [x] PRs #2088, #2089, #2090 integradas, main `44d8eb1f56507e877d8ab5867e912312fc671ef4`. [Convergência API/frontend](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/53173838615), [Safety Gate](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/53173838500) e [scan](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/53173838656) verdes. POST no Railway 503 intencional com webhook desativado; domínio público 522, não cadastrar URL.
- [x] Logs oficiais HTTP Requests Teste C: 113 registros até 17h17 UTC, incluindo pausa e horários. Relatório de bancada separado. Três clipes Merchant parciais, nenhuma homologação visual no Portal.
- [x] Categoria C1 criada no TEST 4374668 (201, readback), upload de foto (201). Produto 400 e sete leituras em 91 s sem item; não repetir.
- [ ] Recuperar corpo do erro do PUT às 17:25:25 UTC; Portal trunca logs e ainda não mostrou essa janela. Candidato C3 local `9b9d4427` para PATCH de preço/status em complemento existente, testes sintéticos 50 backend + 6 Playwright. C2 grafo e fotos, C3 completo e C1 continuam pendentes.
- [ ] Revisar candidata local Merchant horários `f4cbe6b09`, migration aditiva e registro durável de envio pendente. Não integrar sem review/gates; produção ainda sem esta correção.
- [ ] Ticket 38822232: reativar acesso ao Portal Parceiro da loja TEST. Ticket 38571169: anexar seis provas oficiais apenas após completá-las e conferir permissão de acesso; pacote parcial serve a diagnóstico.
- [ ] DNS dedicado API no Railway/Cloudflare e prova HTTPS isolada; não usar credencial de teste em produção nem habilitar piloto/presença.

## #2096 integrada — 01/01/2027 (main `df8fdb04da5d`)

- [x] Provar e corrigir rascunho inexato (pizza 40/44 e 55/65 cujo modelo aditivo chegava a 59, combos e subopções) e divergência DEFAULT (base 10, preço efetivo 13; status DEFAULT pausado). Estruturas incompatíveis ficam em revisão manual, não são importadas nem ativadas pela bancada.
- [x] Provar pedido Pix iFood já vendido após troca da vitrine própria: produto de-parado ativo, valor externo 40 versus local 99; comanda no Caixa, Pix aprovado sem pagamento local. Vitrine local e produto globalmente pausado ainda bloqueiam a venda nos respectivos fluxos.
- [x] Evidência local: 63 Python SQLite, incluindo quatro regressões RED/GREEN de regras de opção (contexto/horário/customização/preço promocional), 17 PG17 restrito, 87 assinatura/ACK/dedupe/recuperação com PG17, 4 Playwright e TypeScript. Base `171a111445af`, commits `3f167da18` e `d49270755`.
- [x] Gates verdes, revisão e integração da #2096 na main `df8fdb04da5d`; deploy e homologação são provas separadas. Não há novas provas oficiais de homologação, não aciona piloto/comercial. Revisar de-para de opção fora do grupo e preservar plano #2093 sem afrouxar seus bloqueios.

## Candidata separada: de-para de complemento — 01/01/2027

- [x] Reproduzir complemento errado de outro grupo do mesmo tenant aceito/resolvido, mas rejeitado pelo domínio do pedido. Corrigir preview/apply e sugestão com os mesmos grupos efetivos do domínio, verificar raiz no lote/vínculo existente, revalidar no apply e negar remapeamento de raiz que invalide filhos.
- [x] Testar retenção da pendência após tentativa errada, aplicação correta, herança de grupo, opção arquivada, drift e remapeamento explícito coerente; PG17 restrito com escrita concorrente e isolamento de outro tenant. 51 testes verdes, zero skips; suíte focal incluída no gate PostgreSQL crítico, que falha em skip.
- [ ] Revisão independente e gates, decidir tratamento supervisionado dos vínculos preexistentes incoerentes e confirmar integração sem misturar #2093/#2096. Nenhuma operação real nem homologação externa nesta etapa.

### Verificação de 01/01/2027 — pedido oficial em bancada local isolada

- [x] TEST app autorizado; vínculo efêmero de QA isolado, GET Merchant/Catalog, seis itens e 20 vínculos.
- [x] Um pedido FOOD oficial após READY; inbox durável, ACK, retenção correta por dois SKUs do simulador fora do catálogo; resolução explícita na bancada sem alterar provedor.
- [x] Kanban HTTP 200, um pedido R$27, pré-pago e sem cobrança local; replay local sem duplicação; vídeo registrado.
- [ ] Prova integral do workflow efêmero sem intervenção de mapping, outros eventos retidos supervisionados, aceite/expedição novo pedido, seis evidências Merchant/Catalog e aceite iFood.
- [ ] Preparação por ID, promoção comercial e observabilidade completas, com credenciais comerciais protegidas, escopo/autorizações, sem usar lojas reais como testes.

Base de execução `84edc81cc4f7`; main publicada `57fd9bb9d064`. Dados pessoais, identificação exata do pedido e credenciais não entram nesta documentação pública.

## Candidata: observabilidade operacional local — 01/01/2027

- [x] GET /api/integracoes/canais/ifood/operacao, RBAC de configuração, escopo por ID da sessão e merchant atual exato, sem chamar iFood nem executar fila.
- [x] Backlog completo separado de amostra recente e atrasos; últimas evidências persistidas sem IDs/payload e sem inferir heartbeat, Kanban ou ambiente do histórico.
- [x] Testes locais 23 verdes sem skips, PG17/RLS e SQLite; gate PG recebe suíte focal.
- [x] Interface integrada à Sincronização, sem mostrar erro bruto nem inferir heartbeat; CTA só navega para prévia inativa elegível.
- [ ] Revisão independente, gates e deploy em etapas separadas. Prova de funcionamento TEST/comercial depende evidência oficial no ambiente correspondente.
