# KÔMA — Tasklist de organização e facilidade de uso

Este tracker é executável: cada item deve resultar em mudança concreta, teste e PR. Auditoria passiva não conta como conclusão.

## P0 — Operação diária

- [x] Caixa: remover Pix presumido do checkout e exigir escolha explícita do método.
- [x] Caixa: abrir recebimento de mesa sem pré-selecionar itens prontos; o saldo pode vir preenchido, mas permanece visível e editável.
- [x] Caixa: revisar hierarquia visual do checkout em mobile e desktop com fluxo real de recebimento; ação principal agora explicita contexto + valor e modais ficam acima do chrome móvel.
- [x] Caixa: reconciliar pedidos digitais e turno imediatamente ao retomar aba/janela, sem adicionar polling concorrente ao WebSocket.
- [x] Caixa: impedir respostas de leitura fora de ordem de regredirem pedidos/turno após retomada do background.
- [x] Caixa: avanço do Kanban digital otimista, com trava por pedido, rollback em erro e proteção contra leituras/realtime que tentem regredir a mutação pendente.
- [x] Caixa: adicionar aba de Retiradas como visão operacional derivada do Kanban, com pendentes, prontas, atrasadas e concluídas do dia sem criar uma segunda máquina de estados.
- [x] App do Garçom — onda 1: compactar o Salão, remover métricas duplicadas e deixar explícita a ação de cada mesa antes do toque.
- [x] App do Garçom — onda 2: simplificar mesa → cardápio → revisão → lançamento; opções obrigatórias não passam pelo quick-add, CTAs mostram quantidade/valor/mesa e o rascunho fica travado durante envio.
- [x] App do Garçom — onda 3: consumo → itens prontos → pagamento/fechamento, removendo estados ambíguos e ações redundantes (`integrado` em `main` via PR [#1839](https://github.com/Georlan/sistema-gourmet-bistro/pull/1839) / `6827b942d`; homologação física/Wi-Fi real ainda `bloqueado`).
- [ ] App do Garçom & Entregador — homologação física: validar consumo, `Só prontos`, trava de `AWAITING_PAYMENT` e reconciliação em aparelho/Wi-Fi/4G real (`bloqueado`).
- [x] Impressão — onda única: consolidar diagnóstico, configuração, teste e status da fila em uma sequência operacional curta (`integrado` na `main` via PR [#1859](https://github.com/Georlan/sistema-gourmet-bistro/pull/1859) / `9ab9c0990`: 4 passos em `CashierPrintingSettings.tsx`, separando fila da `Cozinha` e explicitando limite até agente/spooler).
- [ ] Impressão — homologação física: validar saída real em papel, perda de rede/spooler e hardware térmico no estabelecimento (`bloqueado`).

### B2 · PDV com resposta perdida · 12/12/2026

Dono Astra 6.3, [#1827](https://github.com/Georlan/sistema-gourmet-bistro/pull/1827). Base [#1826](https://github.com/Georlan/sistema-gourmet-bistro/pull/1826) em `b9f1e5f`. Bancada isolada, sem dispositivos ou serviços externos.

- [x] **Antes** em 390 px, após perder a resposta 200 de uma venda já gravada, o carrinho voltava a oferecer “Lançar Pedido”. O reenvio idêntico já era idempotente. Faltava informar a incerteza. Na regressão Playwright, uma resposta 200 sem ID também chegava a ser tratada como sucesso.
- [x] **Depois** em Chromium 360, 390 e 1366 px, Vite + FastAPI + PG17.9, uma base limpa por largura. Playwright aguardou o POST real, descartou a resposta, desligou a rede e reconectou. “Sem confirmação”, envio bloqueado sem conexão e “Tentar novamente” na volta. Nenhum envio automático. Após ação manual, dois POSTs idênticos devolveram o mesmo ID em cada execução. Um cartão #100 em Retiradas, em preparo, R$ 35 a cobrar. Uma comanda aberta, um lançamento, um item, um evento, um job lógico e R$ 0 pagos por execução.
- [x] **Cliente novo, 390 px, API e PG17 reais**. Em `47789da`, ao perder só a resposta, a consulta do telefone mudava de 404 para 200 após o cadastro e o PDV acusava edição sem o operador ter alterado o pedido. Com a correção, o carrinho restaurado não refaz essa consulta para o mesmo telefone. Mesmo com toque duplo houve só um reenvio, com corpo e chave originais. Um cartão, uma comanda, R$ 0 pagos. Regressão falhou antes e passou em 390 e 1366 px.
- [x] **Prioridade de aviso**. O rastreamento de 502/503 mostrou o erro de venda substituído por um aviso de ofertas inválidas no retorno ao PDV. Regressão reproduzida em 390 px. Corrigido o aviso concorrente durante a operação pendente, preservando a leitura de ofertas. Validação focal final com 56 testes de navegador aprovados e 12 pulados por projeto. A seleção complementar sobre a árvore combinada com `37360b3` passou 39/39 em 360, 390 e 1366 px, com sobreposição.
- [x] **Só com respostas controladas** em `e2e/cashier-pdv-product-card.spec.ts` também cobrimos 200 incompleto e edição após perda. Uma alteração exige confirmação de que o operador conferiu Pedidos antes de permitir nova chave. O botão de conferência não envia venda.
- [ ] A proteção do carrinho vale na sessão montada. Após recarregar ou encerrar o app, consultar Pedidos antes de começar outra venda. Sem fila offline. Próximo ensaio em pico sustentado com pedidos de vários itens.

### B11 Onda 2 e B2 · 12/12/2026 · QA isolado

Dono Astra 6.3, base `71b84be`, correção `85d322c`. Um par por escala, PG 17.9 descartável migrado, `worker_test` membro de `koma_app` sem bypass, Uvicorn com um worker. Mesmo script `backend/scripts/benchmark_b11_scale_1_10_100.py --sim-rtt-ms 25 --extra-stages`, pool 4 + 0, timeout 15 s. Ordem histórica 1, 10, 100, 25, 50. Sem agente físico. O mix tem seis operações, apenas uma em cada seis é venda direta de retirada. Escala indica lojas do mix, não vendas simultâneas em todas as lojas.

| Lojas / concorrência | HTTP 2xx / total | p95 mix ms | HTTP 500 | Timeouts pool | PDV 2xx / envios | p95 PDV ms | Banco C/L/I |
|---|---|---|---|---|---|---|---|
| 1 / 8 | 24→24 /24 | 3392→2841 | 0→0 | 0→0 | 4→4 /4 | 3654→3248 | 4→4 |
| 10 / 24 | 60→60 /60 | 6286→5129 | 0→0 | 0→0 | 10→10 /10 | 7180→5719 | 10→10 |
| 25 / 24 | 50→50 /50 | 5998→5076 | 0→0 | 0→0 | 8→8 /8 | 7495→5866 | 8→8 |
| 50 / 50 | 49→100 /100 | 30561→9269 | 51→0 | 51→0 | 7→16 /16 | 33417→10273 | 7→16 |
| 100 / 50 | 89→180 /180 | 30607→10431 | 91→0 | 98→0 | 11→30 /30 | 32297→11123 | 11→30 |

Contagem por prefixo da chave da etapa. Comandas, lançamentos, itens e chaves distintas tiveram a mesma contagem em cada célula C/L/I. Nenhuma falha do cliente HTTP. Timeouts contam tentativas de conexão, inclusive internas. Em 100 lojas, 19 dos 91 erros eram do PDV. As quatro conexões ficaram retidas por cerca de 14 s entre detalhes do Caixa e autenticação dos agentes. A fila assíncrona agora limita a disputa por threads antes da sessão nas rotas síncronas PG. Ao exceder o limite de espera, responde 503 antes de criar a sessão.

| Lojas | Fila antes da sessão ms | Espera no pool ms | Transação de gravação ms | SQL ms | SQLs por envio OK | SQLs em create_order |
|---|---|---|---|---|---|---|
| 1 | —→0 | 1211→766 | 2817→2643 | 2696→2317 | 53→52 | 23→22 |
| 10 | —→3290 | 5304→1096 | 2132→1842 | 1892→1442 | 55,8→53,6 | 25,8→23,6 |
| 25 | —→2973 | 5360→1588 | 1988→1847 | 1544→1441 | 58,25→54 | 28,25→24 |
| 50 | —→7631 | 18155→1409 | 2046→1875 | 1572→1444 | 59→53,5 | 29→23,5 |
| 100 | —→8120 | 27390→1276 | 2083→2133 | 1561→1511 | 60→55,6 | 30→25,6 |

Tempos p95 dos envios PDV concluídos. Instrumentação local por requisição, espera somada em QueuePool, última transação de begin até commit, SQL do HTTP inteiro incluindo RTT simulado. Tempos sobrepostos, não somar. Contagens médias de execuções de cursor. Sonda isolada com cadastro novo caiu de 60 para 56 no HTTP e de 30 para 26 no serviço. A composição dos sucessos mudou. O p50 do mix piorou de 649 para 819 ms, 2553 para 3095 ms e 2865 para 3339 ms em 1/10/25. A transação p95 em 100 cresceu 50 ms.

- [x] PG17 real, duas tentativas concorrentes e replay entregaram a mesma conta. Um lançamento de R$ 35 em produção, saldo pago zero, estoque 10→8, um evento e um job lógico. Chave conflitante 409, item de outra loja 422 sem gravação parcial, leitura por outra loja 404 e invisível sob RLS.
- [ ] Repetir com carga sustentada e mais itens. A fila p95 de 8,12 s em 100 continua cara. Teste histórico de InitPlan encontrou as mesmas 90 políticas fora do padrão na base e após o patch. Sem alteração de políticas.

### Vendas → Pedidos · QA de 11/12/2026

Dono da correção e da prova: Astra 6.3, branch `fix/pedidos-sincronia-1112`, base `87a28e59`. Estado local de QA, sem publicação.

- [x] **Abertura e retorno** · `da6a7e46`. Antes, a barra já existia sob o bloqueio de turno e o autoaceite permitia alterar “Manual” com a consulta em trânsito. Agora, filtros e cartões entram juntos após a leitura do turno e da fila. O turno fechado deixa o quadro inerte. O aceite aguarda a política e a confirmação da alteração. Ao voltar de Preparo, a fila de Retiradas preservou os 286 px de rolagem nas três larguras. Antes voltava a zero.
- [x] **Reconciliação** · `32acd918`. A volta da rede, o catálogo e o socket provocavam três leituras de `/comandas/delivery/ativos`. Agora houve uma. O socket existente retoma imediatamente e o HTTP cobre uma abertura demorada a partir de 250 ms. Sem rede, a tela sinaliza a última leitura e bloqueia avanço e aceite digitais. Um aviso digital invalida a leitura em curso antes de publicar a próxima. O backend e as regras de quitação permanecem iguais.
- [x] **Navegador com persistência real** · Build local, Chromium, Playwright e DevTools. Dois contextos autenticados por login na mesma loja sintética isolada, FastAPI e SQLite descartável. A sessão B marcou #10 pronto com A online e #09 pronto com A offline. A passou de um para dois prontos sem F5. Dois PUTs 200. A leitura do banco confirmou dez números distintos, dez lançamentos, dois prontos ainda abertos, zero pagos e zero jobs de impressão. Nenhuma perda ou duplicação reproduzida em nenhuma das versões.

Um par por largura, mesma cópia inicial com dez retiradas. Latência acrescentada às respostas reais na abertura de A em ms — salão 160, digitais 330, turno 1000, resumo 1150, política 1350, demais 65. Depois, 35 ms. Sem cache de navegador ou service worker. Queda por modo offline e encerramento do socket de A. CDP para o handshake e DOM para os cartões. Valores antes → depois em ms, exceto contagens.

| Tela | Abrir até ação utilizável | GETs abrir / voltar | B → A online | Volta da rede até #09 pronto | Até WS aberto | GETs na reconexão |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| 360 × 844 | 2207 → 2213 | 16 / 0 → 16 / 0 | 718 → 734 | 442 → 545 | 1179 → 19 | 21 → 16 |
| 390 × 844 | 2321 → 2418 | 16 / 0 → 16 / 0 | 692 → 793 | 168 → 584 | 1196 → 15 | 21 → 16 |
| 1366 × 768 | 2271 → 2231 | 16 / 0 → 16 / 0 | 745 → 763 | 519 → 282 | 1127 → 21 | 22 → 17 |

Abertura inclui selecionar Retiradas e confirmar que “Pronto para retirada” aceita interação sem disparar a ação. GETs de A incluem a abertura do stream de conversas, excluem assets e login. Retorno medido até 850 ms após a barra reaparecer. Reconexão observada até 1550 ms após cartão e socket voltarem. Um WS ativo por sessão antes e depois, zero em A durante a queda. O cartão isolado demorou mais nos celulares. A fila atualizada com o canal restabelecido ficou disponível mais cedo nas três telas. Amostras individuais não medem capacidade de pico.

- [x] **Só automação controlada** · Cinco regressões em `e2e/cashier-orders-resume.spec.ts` falharam na base e passaram em 390 e 1366. Incluem resposta vazia antiga entre dois avisos e política atrasada. `tests/onlineOrdersControlRace.test.ts` cobre cache e isolamento entre autorizações. TypeScript, unitários, build e 34 cenários focais passaram. Aplicação local sobre #1820 (`b0afc637`) sem conflito, 29 passaram e o redimensionamento exclusivo de desktop foi ignorado no celular. Na área compartilhada, só o contrato e a disponibilidade dos controles mudaram. Layout e filtros seguem com #1820.
- [ ] **Liberação** · Engenharia revisa a composição com #1820 e os checks do SHA final antes de integrar. QA deve repetir em PWA física com sinal instável e carga de pico, acompanhando o tempo do cartão nos celulares. Este ensaio não homologa produção, hardware, PostgreSQL remoto ou operação simultânea de várias lojas.

## P1 — Organização do produto

- [ ] Cardápio Online — onda 1: reconstruir bloqueio do cliente + motivo da recusa do PR #328 sobre a main atual.
- [ ] Cardápio Online — onda 2: consolidar navegação/configurações e manter poucos fluxos canônicos.
- [x] Super Admin — organização: ficha 360° por tarefa (implantação, plano, equipe, pagamentos, operação e histórico), suporte auditado e ações de status com motivo/confirmação. A ficha assume o foco ao abrir, preservando a lista/filtros ao voltar.
- [x] Super Admin — diagnóstico: leitura canônica para implantação administrativa sem assinatura comercial; resumo agrupa alertas iguais, mantendo evidências e executores individuais na Operação. Liberação comercial continua exigindo assinatura.
- [x] Super Admin — integrações: saúde baseada em evidência, Telegram por leitura, auditoria por tenant e links/ações reais Linear/PostHog. PostHog sem consulta autenticada fica não verificado; falha de atualização remove resultados antigos.
- [ ] Super Admin — pendências operacionais e próximas ondas: seguir prioridades abaixo; não encerrar incidentes apenas porque uma melhoria de interface foi entregue.
- [x] Onboarding — essenciais: dados e horários são salvos na implantação canônica, com confirmação de prontidão, proteção de alterações e passagem para revisão KÔMA (#1030). Arquivo de cardápio recebido não conclui catálogo; a liberação explícita permanece necessária.
- [x] Equipe: espelhar Pessoas e Funções e acessos na mesma árvore canônica do menu vertical e da barra horizontal.
- [ ] Equipe: manter gestão de pessoas e acessos sem telas paralelas.
- [ ] Equipe — onda única: tornar cargos/permissões explícitos e impedir ações administrativas ambíguas.

## P1 — Integridade que afeta a operação

- [ ] Integridade — onda 1: Outbox idempotente também na colisão do mesmo `event_id` entre transações concorrentes.
- [ ] Integridade — onda 2: serializar writers restantes de estoque de entrada manual/XML/movimentações administrativas.
- [x] Entregador: timeout no POST de confirmar entrega, sem retry automático; após timeout o PWA reconcilia por GET antes de permitir nova tentativa.

## P2 — Limpeza e simplificação

- [ ] Chat: reavaliar e reconstruir a retenção de 90 dias do PR #317 sobre a arquitetura atual.
- [ ] Navegação do Caixa: validar agrupamentos, nomes e destinos com uso real; remover rotas/atalhos redundantes (Fricções 2 e 3 integradas no PR [#1840](https://github.com/Georlan/sistema-gourmet-bistro/pull/1840) / `662c564ae`; separação canônica de `Entregas` em `Vendas → Entregas`, `Equipe → Entregadores` e `Relatórios → Entregas` + correção do título `"Equipe"` integradas no PR [#1854](https://github.com/Georlan/sistema-gourmet-bistro/pull/1854) / `3787355fd`; pendente apenas validação com uso real).

### Classificação canônica das rotas da `main` (Onda 4 — verificada em `c58a8b3e4`)

Classificação completa das rotas reais da `main` (`src/App.tsx`, `src/domain/komaHost.ts`, `src/components/caixa/navigation/cashierNavigation.ts` e `src/super-admin/`) nas 4 categorias de uso operacional (`operação do turno`, `cadastro e configuração`, `relatórios e histórico`, `conta e administração`), além das superfícies de entrada e da Central Super Admin, no formato `tarefa → destino correto → manter/mover/unificar → prova`:

#### 1. Operação do turno
- Acompanhar fila unificada do turno (`operacao:pedidos` / `vendas_pedidos`) → `Vendas → Pedidos` → `manter` → Centraliza Salão, Retiradas e Entregas sem duplicar máquina de estados.
- Lançar pedido rápido no balcão/PDV (`operacao:balcao` / `vendas_novo_pedido`) → `Vendas → Novo pedido` → `manter` → Ação `open-counter` preserva inicialização exclusiva do PDV.
- Operar ocupação e consumo de mesas (`operacao:mesas` / `vendas_salao`) → `Vendas → Salão` → `manter` → Estado em tempo real das mesas separado do cadastro de mesas.
- Produzir e despachar itens na cozinha (`operacao:kds` ou `operacao:preparo` / `vendas_cozinha`) → `Vendas → Cozinha` → `manter` → Adapta KDS/Preparo conforme capability sem duplicar rota.
- Acompanhar retiradas do turno (`operacao:retiradas` / `vendas_retiradas`, oculta na barra principal) → `Vendas → Retiradas` → `manter` → Visão derivada do Kanban acessível por busca e deep-link.
- Operar fila de entregas, despacho e acerto do turno (`operacao:entregas` / `vendas_entregas`, alias compatível `operacao:entregadores`) → `Vendas → Entregas` → `mover` → Expõe a fila operacional em `Vendas`, separada de cadastro de motoboys e histórico (`#1854`).
- Abrir e acompanhar turno de caixa (`financeiro:turno_atual` / `caixa_turno_atual`) → `Caixa → Turno atual` → `manter` → Controla abertura, resumo e bloqueio operacional do turno.
- Registrar sangrias e suprimentos (`financeiro:movimentacoes` / `caixa_movimentacoes`) → `Caixa → Movimentações` → `manter` → Fluxo diário de ajustes de gaveta sem sair de Caixa.
- Conferir e fechar o turno (`financeiro:fechamento` / `caixa_fechamento`) → `Caixa → Fechamento` → `manter` → Consolida pendências e conferência cega no encerramento.
- Controlar lotes, validade e perdas (`estoque:lotes` / `estoque_lotes`) → `Estoque & compras → Lotes e perdas` → `manter` → Rotina diária FEFO e registro operacional de avarias.
- Registrar produção interna e sub-receitas (`estoque:producao` / `estoque_producao`) → `Estoque & compras → Produção` → `manter` → Execução operacional de preparo e rendimento.
- Realizar contagem de inventário (`estoque:inventario` / `estoque_inventario`) → `Estoque & compras → Inventário` → `manter` → Ajuste operacional periódico de saldos.
- Executar ações diárias de CRM (`clientes:oportunidades` / `clientes_oportunidades`) → `Relacionamento → Hoje` → `manter` → Lista acionável de reativação e contato do dia.

#### 2. Cadastro e configuração
- Gerir produtos, preços e disponibilidade (`cardapio:produtos` / `cardapio_produtos`) → `Cardápio → Produtos` → `manter` → Cadastro principal de catálogo e turnos.
- Configurar grupos de complementos (`cardapio:complementos` / `cardapio_complementos`) → `Cardápio → Complementos` → `manter` → Separação clara entre variação, escolha e adicional pago.
- Configurar ofertas e vitrine (`cardapio:promocoes` / `cardapio_promocoes`) → `Cardápio → Promoções e vitrine` → `manter` → Regras promocionais sem misturar com edição de produto.
- Definir categorias e destinos de preparo (`cardapio:categorias` / `cardapio_preparo`) → `Cardápio → Preparo e impressão` → `manter` → Roteamento de cozinha/bar por categoria.
- Configurar loja e aparência online (`cardapio_digital:cardapio_perfil` / `online_perfil`) → `Cardápio online → Loja e aparência` → `manter` → Identidade, logo, capa e perfil público.
- Editar marca e tema da loja online (`cardapio_digital:cardapio_marca` / `online_marca`, oculta) → `Cardápio online → Loja e aparência` → `unificar` → Já consolidada em `online_perfil`, preservada como deep-link.
- Configurar horários e regras de pedido online (`cardapio_digital:cardapio_pedidos` / `online_pedidos`) → `Cardápio online → Horários e pedidos` → `manter` → Janelas de funcionamento, agendamento e pedido mínimo.
- Consultar bloqueios de clientes online (`cardapio_digital:cardapio_bloqueios` / `online_bloqueios`, oculta) → `Cardápio online → Horários e pedidos` → `unificar` → Mantida em `online_pedidos` com busca e deep-link sem tab extra.
- Configurar taxas e área de entrega (`cardapio_digital:cardapio_entrega` / `online_entrega`) → `Cardápio online → Entrega` → `manter` → Regras de frete e raio do cardápio digital.
- Configurar pagamentos online (`cardapio_digital:cardapio_pagamentos` / `online_pagamentos`) → `Cardápio online → Pagamentos` → `manter` → Meios habilitados no checkout público.
- Gerar link público e QR Code (`cardapio_digital:cardapio_qr_links` / `online_divulgacao`) → `Cardápio online → Divulgação` → `manter` → Materiais de compartilhamento da loja.
- Cadastrar ingredientes e fichas técnicas (`estoque:insumos` / `estoque_ingredientes`) → `Estoque & compras → Ingredientes` → `manter` → Base de insumos e composição de produtos.
- Cadastrar fornecedores (`estoque:fornecedores` / `estoque_fornecedores`) → `Estoque & compras → Fornecedores` → `manter` → Catálogo de distribuidores e lead time.
- Manter base de clientes (`clientes:clientes` / `clientes_cadastro`) → `Relacionamento → Clientes` → `manter` → Cadastro e ficha individual do cliente.
- Configurar campanhas de relacionamento (`clientes:campanhas` / `clientes_campanhas`) → `Relacionamento → Campanhas` → `manter` → Criação e disparo de campanhas.
- Configurar fidelidade e cupons (`clientes:beneficios` / `clientes_beneficios`) → `Relacionamento → Benefícios` → `manter` → Unifica regras de pontos e descontos sob capability.
- Acessar fidelidade legada (`clientes:fidelidade` / `clientes_fidelidade`, oculta) → `Relacionamento → Benefícios` → `unificar` → Consolidada em `clientes_beneficios` com deep-link preservado.
- Acessar cupons legados (`clientes:cupons` / `clientes_cupons`, oculta) → `Relacionamento → Benefícios` → `unificar` → Consolidada em `clientes_beneficios` com deep-link preservado.
- Cadastrar mesas físicas e capacidade (`impressao_salao:mesas` / `config_mesas`) → `Configurações → Mesas` → `manter` → Cadastro estrutural isolado do estado operacional do Salão.
- Configurar taxa de serviço e App do Garçom (`impressao_salao:atendimento` / `config_atendimento`) → `Configurações → Atendimento` → `manter` → Unifica gorjeta e permissões de atendimento.
- Configurar impressoras e layout de cupom (`impressao_salao:impressao` / `config_impressao`) → `Configurações → Impressão` → `manter` → Diagnóstico de agente, teste curto e vias de delivery.
- Configurar emissão fiscal NFC-e (`impressao_salao:fiscal` / `config_fiscal`) → `Configurações → Fiscal` → `manter` → Certificado, tributação e emissão eletrônica.
- Configurar gateways e WhatsApp (`impressao_salao:integracoes` / `config_integracoes`) → `Configurações → Integrações` → `manter` → Conexões externas e avisos operacionais.
- Configurar tema e tamanho de texto local (`impressao_salao:aparencia` / `config_aparencia`) → `Configurações → Aparência` → `manter` → Preferências locais claro/escuro e escala tipográfica.

#### 3. Relatórios e histórico
- Consultar histórico de entradas e compras XML (`estoque:historico` / `estoque_historico`) → `Estoque & compras → Compras` → `manter` → Registro histórico de notas e entradas de estoque.
- Medir conversão de campanhas e benefícios (`clientes:resultados` / `clientes_resultados`) → `Relacionamento → Resultados` → `manter` → Retorno histórico das ações de CRM.
- Analisar visão geral de vendas e metas (`relatorios:visao_geral` / `relatorios_visao_geral`) → `Relatórios → Visão geral` → `manter` → Receita líquida, picos e projeção de meta.
- Conciliar recebimentos e estornos (`relatorios:financeiro` / `relatorios_financeiro`) → `Relatórios → Recebimentos` → `manter` → Bruto, estornos e líquido por meio de pagamento.
- Consultar DRE gerencial (`relatorios:dre` / `relatorios_dre`) → `Relatórios → DRE Gerencial` → `manter` → Resultado financeiro por competência.
- Consultar fluxo de caixa (`relatorios:fluxo_caixa` / `relatorios_fluxo_caixa`) → `Relatórios → Fluxo de Caixa` → `manter` → Saldo realizado, previsto e liquidez.
- Gerir histórico e baixas de contas (`relatorios:contas_financeiras` / `relatorios_contas_financeiras`) → `Relatórios → Contas a pagar e receber` → `manter` → Lançamentos e liquidações financeiras.
- Analisar vendas por produto (`relatorios:produtos` / `relatorios_produtos`) → `Relatórios → Vendas por produto` → `manter` → Volume e margem estimada por item.
- Simular preços e CMV do cardápio (`relatorios:gestao_cardapio` / `relatorios_cardapio`) → `Relatórios → Inteligência do Cardápio` → `manter` → Matriz de popularidade, margem e simulador.
- Avaliar desempenho da equipe (`relatorios:equipe` / `relatorios_equipe`) → `Relatórios → Desempenho da equipe` → `manter` → Atendimentos, ticket médio e serviço proporcional por membro.
- Analisar histórico, tempos, desempenho e acertos de entregas (`relatorios:entregas` / `relatorios_entregas`) → `Relatórios → Entregas` → `mover` → Extrai histórico e acertos da tela operacional para análise por período (`#1854`).

#### 4. Conta e administração
- Cadastrar e gerenciar pessoas da equipe (`permissoes_cargos:pessoas` / `equipe_pessoas`) → `Equipe → Pessoas` → `manter` → Convites, status e acesso dos colaboradores.
- Consultar cargos e matriz de permissões (`permissoes_cargos:cargos_permissoes` / `equipe_funcoes_acessos`) → `Equipe → Funções e acessos` → `manter` → Visão explícita do escopo de cada cargo.
- Cadastrar entregadores e gerenciar acesso PWA (`permissoes_cargos:entregadores` / `equipe_entregadores`) → `Equipe → Entregadores` → `mover` → Desacopla gestão de pessoas/PWA da fila do turno e exibe cabeçalho `"Equipe"` com `aria-current="page"` (`#1854`).
- Reabrir fluxo de implantação inicial (`impressao_salao:implantacao` / `config_implantacao`) → `Configurações → Implantação inicial` → `manter` → Administração do setup guiado da loja.
- Gerenciar plano atual e faturas KÔMA (`assinatura_pix:meu_plano` / `assinatura_meu_plano`) → `Conta & assinatura → Meu Plano` → `manter` → Situação comercial e cobranças SaaS.
- Comparar planos e contratar upgrade (`assinatura_pix:planos_upgrade` / `assinatura_planos_upgrade`) → `Conta & assinatura → Planos & Upgrade` → `manter` → Mudança de plano e capacidades.
- Consultar contrato e documentos (`assinatura_pix:contrato_documentos` / `assinatura_contrato_documentos`) → `Conta & assinatura → Contrato e documentos` → `manter` → Aceite contratual e documentos jurídicos vigentes.

#### 5. Superfícies de entrada (`src/App.tsx` e `src/domain/komaHost.ts`)
- Apresentação comercial e planos (`surface: 'landing'`, `/`, `/planos`, `/landing`, `?view=landing`) → `LandingPage` → `manter` → Alinhada ao `product-contract.json` (`2026-11-business-v4`) sem hardcode paralelo de preços (`#1844`).
- Cardápio digital do cliente (`surface: 'public'`, `<slug>.komafood.com.br`, `/cardapio`, `/c/:slug`, `?view=cardapio`) → `CardapioPage` → `manter` → Vitrine pública única V2 com sacola e checkout integrados (`#1837`, `#1856`).
- Acompanhamento público do pedido (`surface: 'acompanhar'`, `/acompanhar`, `?view=acompanhar`) → `OrderTrackingPage` → `manter` → Rastreio por token sem autenticação de operador (`#1837`).
- Aceite contratual de uso único (`surface: 'aceitar-contrato'`, `/aceitar-contrato`, `?view=aceitar-contrato`) → `ContractInviteAcceptPage` → `manter` → Aceite jurídico isolado por token.
- Ativação e primeiro acesso da loja (`surface: 'ativar'`, `/ativar`, `?view=ativar`) → `CaixaAtivarPage` / `FirstAccessOnboarding` → `manter` → Prepara loja no celular com 1º item inline e passo a passo guiado (`#1844`, `#1862`).
- App do Entregador (`surface: 'entregador'`, `/entregador`, `?view=entregador`, `<slug>-entregador`) → `MotoboyPwaPage` → `manter` → Fila móvel dedicada com foco único na parada atual e distinção `Já pago` vs `Receber na entrega` (`#1839`, `#1856`).
- Terminal de Cozinha / KDS (`portal: 'garcom'|'caixa'`, `activeRole === 'cozinha'`) → `KitchenPanel` → `manter` → Separação explícita entre fila de preparo da cozinha e configuração de impressoras (`#1838`, `#1859`).
- Lançamento rápido de atendente (`activeRole === 'atendente'`) → `AttendantQuickOrderPanel` → `manter` → Lançamento direto no balcão sem expor gestão financeira do Caixa (`#1838`).
- App do Garçom / Salão (`activeRole === 'garcom'`) → `MesasView` + `MesaDetailsModal` → `manter` → Fluxo salão → prontos → solicitação de conta alinhado ao estado real (`#1839`, `#1856`).
- Painel gerencial do restaurante (`isManagementRole`: `'admin' | 'gerente' | 'caixa'`) → `MemoizedCaixaPanel` → `manter` → Consome exclusivamente `CASHIER_SIDEBAR_GROUPS` + `cashierDeepLink.ts` + `useCashierNavigation.ts` (`#1854`).
- Central administrativa KÔMA (`surface: 'central'`, `central.komafood.com.br`, `/super-admin`, bridge sem sessão de suporte) → `SuperAdminGate` → `SuperAdminPanel` → `manter` → Isolada das superfícies operacionais dos restaurantes (`#1861`).

#### 6. Central Super Admin (`src/super-admin/`)
- Triagem diária de alertas e fila acionável (`activeTab: 'overview'`) → `Hoje` (`SuperAdminOverviewTab`) → `manter` → Consolida restaurantes reais, pendências e atalhos para 360°/Operação (`#1861`).
- Gestão de restaurantes, cadastros e cobrança por loja (`activeTab: 'restaurants'` via `SuperAdminClientsHub`: `new` [`signups` / `contracts`], `restaurants`, `trials`, `access`, `payments`, `billing`) → `Restaurantes` (`SuperAdminClientsHub` / `SuperAdminTenantsTab`) → `manter` → Ficha 360°, controles cross-tenant mascarados (`SuperAdminAccessTab`) e bloqueios de inadimplência (`#1861`).
- Funil comercial e contratos (`activeTab: 'commercial'` via `SuperAdminCommercialHub`: `leads`, `signups`, `contracts`, `trials`) → `Comercial` (`SuperAdminCommercialHub`) → `manter` → Separa entrada comercial e contratações da operação de lojas ativas.
- Dispositivos, impressoras e incidentes (`activeTab: 'operations'` via `SuperAdminOperationsHub`: `devices`, `incidents`) → `Operação` (`SuperAdminOperationsHub`) → `manter` → Separa frota de agentes/SmartPOS de atendimento e incidentes com evidência redigida (`#1861`).
- Recebimentos e custos SaaS KÔMA (`activeTab: 'finance'`) → `Financeiro` (`SuperAdminBillingTab`) → `manter` → Faturas/custos internos da KÔMA separados do financeiro dos restaurantes (`?panel=finance`).
- Plataforma, relatórios, diagnóstico técnico e evoluções (`activeTab: 'more'` via `SuperAdminMoreHub`: `platform` [`health`, `integrations`, `operators`, `audit`, `lgpd`, `settings`], `reports`, `diagnostics`, `evolution`) → `Configurações` (`SuperAdminMoreHub`) → `manter` → Concentra saúde/WhatsApp/RBAC/auditoria/LGPD, CSVs, SHAs e prévias protegidas `Redes & Sugestões` B15/B17 (`#1861`).
- [x] Conta & assinatura: espelhar Meu Plano, Planos & Upgrade e Contrato e documentos na mesma árvore canônica do menu vertical e da barra horizontal, removendo as pills internas paralelas.
- [x] Relatórios: espelhar Visão Geral, Financeiro, Produtos e Equipe na mesma árvore canônica do menu vertical e da barra horizontal.
- [ ] Relatórios: manter somente atalhos e indicadores que levam a decisão operacional clara.
- [x] Configurações: unificar Aparência, Impressão, Mesas, App do Garçom, Taxa de Serviço, Implantação inicial e Integrações na mesma árvore canônica, espelhada no menu vertical e na barra horizontal, sem cards internos de navegação.
- [ ] Configurações: consolidar owners existentes e impedir novas telas paralelas para a mesma regra.

## Ondas 1, 2 e 3 — Reconciliação em `main` (15/12/2026)

Base verificada: `origin/main` (`d3ccbd262`). Estados permitidos: `proposto`, `implementado local`, `integrado`, `publicado`, `homologado`, `bloqueado`. Todos os PRs `#1836`–`#1844` estão **`integrado`** na `main` (ainda não declarados `publicado` nem `homologado` em aparelho/produção real). Tenant ID 6 preservado intacto e R$ 0 adicional de infraestrutura.

### Checklists atualizados (Ondas 1–3)

- [x] **Onda 1 — Catálogo, editor por intenção e multi-cardápio** (`integrado`, PR [#1836](https://github.com/Georlan/sistema-gourmet-bistro/pull/1836) / `c5241f850`): editor organizado por intenção, fechamento por `Escape` + retorno de foco, filtro `Sem preço`, badges de cardápio/turno e distinção entre variação, escolha inclusa e adicional pago.
- [ ] **Onda 1 — Pendências preexistentes de Marmitaria** (`bloqueado`/pendente na `main`): `marmitaria-product-onboarding` (botão `Editar` vs `aria-label`) e `marmitaria-free-garnishes` (texto no modal público) já existiam antes do `#1836` e seguem abertos para correção própria.
- [x] **Onda 2 — Cardápio Digital, sacola, checkout e tracking** (`integrado`, PR [#1837](https://github.com/Georlan/sistema-gourmet-bistro/pull/1837) / `1efc789a6`): retorno fluido preservando sacola, transparência de fechado/pausado com próxima abertura, bloqueios acionáveis e guarda anti-race.
- [x] **Onda 2 — PDV, Caixa, Salão, KDS e Turno/Fechamento** (`integrado`, PR [#1838](https://github.com/Georlan/sistema-gourmet-bistro/pull/1838) / `c5e7eee3b`): `.cashier-shell` no atendimento rápido, `inert` no bloqueio de turno fechado, pluralização e retry inline no KDS, e guardas síncronas/retry no Turno/Fechamento.
- [x] **Onda 2 — App do Garçom Onda 3 e App do Entregador** (`integrado`, PR [#1839](https://github.com/Georlan/sistema-gourmet-bistro/pull/1839) / `6827b942d`): `AWAITING_PAYMENT`, `Só prontos`, trava de duplo toque, `Já pago` vs `Receber na entrega` e reconciliação `409`/`404`.
- [x] **Onda 2 — Navegação (Fricções 2 e 3), Design System e Telas Legadas** (`integrado`, PR [#1840](https://github.com/Georlan/sistema-gourmet-bistro/pull/1840) / `662c564ae`): subaba `equipe_entregadores`, correção de `aria-current`, busca por recursos de planos superiores, remoção de atalho duplicado de `Fiscal` em `CashierOnboardingShortcut`, correção de IP em `public/theme-init.js` e contraste/tokens em telas legadas.
- [x] **Onda 2 — Ressalva de cabeçalho em Entregadores** (`integrado` na Onda 4 via PR [#1854](https://github.com/Georlan/sistema-gourmet-bistro/pull/1854) / `3787355fd`): separação de `operacao:entregas` (`Vendas → Entregas`), `permissoes_cargos:entregadores` (`Equipe → Entregadores`, com cabeçalho `"Equipe"` e `aria-current="page"`) e `relatorios:entregas` (`Relatórios → Entregas`) resolveu a exibição incorreta de `"Vendas"` na gestão de entregadores.
- [x] **Onda 3 — Escala B2/B11 (PG17.11), Contrato IA Ops, RBAC/Telemetria zero-PII e Ativação/QR/Landing** (`integrado`, PRs [#1841](https://github.com/Georlan/sistema-gourmet-bistro/pull/1841)–[#1844](https://github.com/Georlan/sistema-gourmet-bistro/pull/1844)): otimizações SQL/pool/RLS InitPlan, `ops-contract.mjs` (`Prévia -> Confirmação -> Aplicação`), isolamento `estoque.py`/`tables.py`, analytics zero-PII + `worker_telemetry.py`, 1º item inline no onboarding, QR PNG+WhatsApp e landing alinhada ao `product-contract.json` (`2026-11-business-v4`).
- [ ] **Onda 3 — Métricas de ativação sem PII** (`proposto`, originado no PR [#1844](https://github.com/Georlan/sistema-gourmet-bistro/pull/1844)): instrumentar `onboarding_viewed`, conclusão de `steps.catalog` por método (`inline_first_item` vs `bulk_import` vs `manual`) e ações de divulgação mantendo separação de QA/ID 6.

### Registro detalhado das entregas e pendências (15/12/2026)

| Item | Estado | Agente | Data | SHA / PR | Evidência | Risco | Bloqueio | Próximo passo |
|---|---|---|---|---|---|---|---|---|
| Mapa IA & Navegação (Fricções 1–3) | `integrado` *(referência de auditoria aplicada em `#1836` e `#1840`)* | `ia-navigator` | 15/12/2026 | `3d9422397` / board `#7` | Inspeção em `origin/main` + Chromium `390px`/`1366px`, 0 `pageerror` | Desalinhamento futuro caso rotas hidden cresçam sem busca | Validação real de SEFAZ/aparelhos físicos fora de escopo | Manter revisão contínua de `cashierNavigation.ts` |
| Onda 1 — Editor de Produto, Escape, `Sem preço` e Multi-cardápio | `integrado` | `catalog-builder` (QA `#16`) | 15/12/2026 | `c5241f850` / [#1836](https://github.com/Georlan/sistema-gourmet-bistro/pull/1836) (`feat/onda1-catalog-ux`) | `focus:check -- --e2e` (12/12) + 24/24 E2E (`complementos-management`, `catalog-category-strip`, `catalog-complements-dialog`) em `390px`/`1366px` | `marmitaria-product-onboarding` e `marmitaria-free-garnishes` falham na `main` por bugs preexistentes | Não publicado/validado em produção; 2 specs preexistentes de Marmitaria pendentes | Confirmar deploy Cloudflare Pages e abrir fix focal para os 2 specs preexistentes |
| Onda 2 — Cardápio Digital, Sacola, Checkout e Tracking | `integrado` | `public-menu` (QA `#57`) | 15/12/2026 | `1efc789a6` / [#1837](https://github.com/Georlan/sistema-gourmet-bistro/pull/1837) | `106 passed, 16 skipped` (viewport) + `16 passed` acessibilidade/Marmitaria em `mobile-390`/`desktop-1366` | Regressão de interação mobile fora do fluxo simulado | Falta validação em aparelho físico com rede móvel real | Confirmar deploy e testar fluxo real pós-publicação |
| Onda 2 — PDV, Caixa, Salão, KDS e Turno/Fechamento | `integrado` | `pdv-kitchen` (QA `#57`) | 15/12/2026 | `c5e7eee3b` / [#1838](https://github.com/Georlan/sistema-gourmet-bistro/pull/1838) | `85 passed, 13 skipped` + `97 passed, 13 skipped` recovery em `mobile-390`/`desktop-1366` | Condições de turno aberto/fechado sob queda real de rede no balcão | Não validado em dispositivo/turno real publicado | Validar deploy em navegador real fora do ID 6 |
| Onda 2 — Garçom Onda 3 (`AWAITING_PAYMENT`, `Só prontos`, trava) e Entregador (`Já pago` vs `Receber na entrega`, `409`/`404`) | `integrado` (código) / `bloqueado` (campo) | `waiter-courier` (QA `#57`) | 15/12/2026 | `6827b942d` / [#1839](https://github.com/Georlan/sistema-gourmet-bistro/pull/1839) | `116 passed` + `167 passed, 7 skipped` em `mobile-390`/`desktop-1366` | Falhas em Wi-Fi/4G instável e impressão/aparelho em campo não exercitadas | Hardware/Wi-Fi real ainda `bloqueado`/não homologado | Executar homologação controlada com celular real e rede instável |
| Onda 2 — Fricções 2 e 3, Busca por Planos, `theme-init.js` e DS/A11y/Legadas | `integrado` | `ds-legacy` (QA `#57`) | 15/12/2026 | `662c564ae` / [#1840](https://github.com/Georlan/sistema-gourmet-bistro/pull/1840) | `audit:light`, `audit:perf`, `45 passed, 1 skipped` + `110 passed, 2 skipped` | Header superior ainda mostra `Vendas` ao abrir `Equipe -> Entregadores` via `operacao:entregadores` | Ressalva não bloqueante no `CaixaPanel`; pendente validação de uso real | Alinhar título do header em `CaixaPanel` e validar agrupamentos em uso real |
| Onda 3 — Escala B2/B11 PG17.11 e Migration `20261215b11o3` | `integrado` | `ops-scale-telemetry` (QA `#56`/`#57`) | 15/12/2026 | `ead651979` / [#1841](https://github.com/Georlan/sistema-gourmet-bistro/pull/1841) | `pool=4+0, RTT=25ms`: 100 lojas `p95: 9342 -> 6842 ms`, RPS `6.07 -> 7.91`; 1 loja `p95: 2880 -> 1497 ms`; `pdv_venda_direta 56 -> 37` SQLs; `91 -> 0` RLS sem InitPlan; `4 -> 0` índices duplicados; `182 passed` + `7 passed` | Bancada sintética PG17 não equivale a carga em produção | Deploy Railway + aplicação da migration `20261215b11o3` em produção pendentes | Acompanhar deploy/migration em produção e ler `/health` sem carga sintética |
| Onda 3 — IA Ops (`ops-contract.mjs`, `ops-index.mjs`, ID 6) | `integrado` | `ai-ops` (QA `#64`) | 15/12/2026 | `223a1e99a` / [#1842](https://github.com/Georlan/sistema-gourmet-bistro/pull/1842) | `Prévia -> Confirmação -> Aplicação` com re-hash + `deepFreeze`, `19/19` entrypoints, bloqueio ID 6 verificado, `15/15` `production-deploy-gate.test.mjs`, `15 passed` `ops*.test.ts` | Evolução paralela de scripts sem registrar no `ops-index.mjs` | Ausência de `.venv`/Python neste worktree para checks combinados | Manter `ops-index.mjs --verify` no fluxo de manutenção |
| Onda 3 — Segurança Defensiva (`estoque.py`/`tables.py`) e Telemetria zero-PII | `integrado` | `security-telemetry` (QA `#69`) | 15/12/2026 | `d3ccbd262` / [#1843](https://github.com/Georlan/sistema-gourmet-bistro/pull/1843) | RBAC/tenant isolation, analytics zero-PII + lazy load (`jsRawBytes: 852632 <= 860000`), `worker_telemetry.py` não bloqueante por falhas tratadas, `85 passed` pytest + `20 passed` unit + CI verde | Cobertura perdida local: MCPs Supabase/PostHog/BeeFood indisponíveis nos workers e `test_engineering_mcp.py` sem `mcp` no `.venv` local (testado no CI) | Validação live de eventos no PostHog e deploy em produção pendentes | Conferir deploy + saúde `/health`/PostHog sem PII após publicação |
| Onda 3 — Ativação 1º Item Inline, Parser BRL, QR PNG/WhatsApp e Landing | `integrado` | `marketing-activation` (QA `#64`) | 15/12/2026 | `14f142d7d` / [#1844](https://github.com/Georlan/sistema-gourmet-bistro/pull/1844) | Preserva categorias existentes, parser BRL rigoroso (`1.299,90` ok / `-10` rejeitado), QR PNG+WhatsApp, landing alinhada ao `product-contract.json` (`2026-11-business-v4`), `94/94` E2E + `audit:light` + `audit:perf` | Métricas de conversão reais pós-mudança ainda não medidas | Publicação em produção e instrumentação dos eventos propostos | Confirmar deploy Cloudflare Pages e avaliar proposta de eventos de ativação |
| Onda 3 — Proposta de Métricas de Ativação (funil sem PII) | `proposto` | `marketing-activation` | 15/12/2026 | — (proposta associada ao [#1844](https://github.com/Georlan/sistema-gourmet-bistro/pull/1844)) | Especificação do funil (`onboarding_viewed` -> `steps.catalog` por método -> `configurationComplete` -> ações QR/WhatsApp -> 1º pedido) | Medição mista com tráfego QA/ID 6 se filtro não for preservado | Aguarda priorização e implementação coordenada em `src/analytics/` | Abrir entrega dedicada com `@security-telemetry` mantendo zero PII |

## Ondas 4, 5 e 6 — Reconciliação em `main` (15/12/2026)

Base verificada: `origin/main` (`c58a8b3e4`). Estados permitidos: `proposto`, `implementado local`, `integrado`, `publicado`, `homologado`, `bloqueado`. Todos os 10 PRs abaixo (`#1853`–`#1862`) encontram-se **`integrado`** na `main` após checks verdes de CI, pendentes de comprovação de publicação (`publicado`) e homologação operacional/física (`homologado`). Tenant ID 6 preservado intacto e R$ 0 adicional de infraestrutura.

### Checklists atualizados (Ondas 4–6)

- [x] **Onda 4 — Chrome de cobrança, navegação Entregas, fluxo Sacola/PDV/Garçom/Entregador e Catálogo por turno** (`integrado`, PRs [#1853](https://github.com/Georlan/sistema-gourmet-bistro/pull/1853) / `d72087c17`, [#1854](https://github.com/Georlan/sistema-gourmet-bistro/pull/1854) / `3787355fd`, [#1856](https://github.com/Georlan/sistema-gourmet-bistro/pull/1856) / `e5fbcaadd`, [#1855](https://github.com/Georlan/sistema-gourmet-bistro/pull/1855) / `d9164657b`).
- [x] **Onda 5 — Áreas de entrega/iFood, Equipamentos/Impressão/Agendados, Fichas/Custos/Promoções e Gestão Estoque/Financeiro/CRM** (`integrado`, PRs [#1857](https://github.com/Georlan/sistema-gourmet-bistro/pull/1857) / `f745f39ce`, [#1859](https://github.com/Georlan/sistema-gourmet-bistro/pull/1859) / `9ab9c0990`, [#1860](https://github.com/Georlan/sistema-gourmet-bistro/pull/1860) / `d70ef94e1`, [#1858](https://github.com/Georlan/sistema-gourmet-bistro/pull/1858) / `c547fcbf1`).
- [x] **Onda 6 — Central Super Admin B0–B2/B11–B12/B15/B17 e Conta/Fiscal vs SaaS/Implantação/Prévias QA** (`integrado`, PRs [#1861](https://github.com/Georlan/sistema-gourmet-bistro/pull/1861) / `f3baa9f6f`, [#1862](https://github.com/Georlan/sistema-gourmet-bistro/pull/1862) / `c58a8b3e4`).

### Separação explícita: Flags/Ambiente QA vs Homologação física/externa

- **Prévias e flags restritas ao ambiente QA (desligadas em produção):**
  - `src/config/qaPreviews.ts` (`isQaPreviewsEnabled()`): habilita em `CommercialModulesCatalog.tsx` e `CashierInitialSetupPanel.tsx` o componente `QaFeaturePreviews.tsx` (**Totem & Tablet**, **Balança & Prato por peso** e **Rodízio & Buffet por pessoa**, selo `"Prévia QA · depende de homologação"`), apenas com `VITE_KOMA_QA_PREVIEWS=1` ou opt-in explícito em `127.0.0.1`/`localhost` (`?qa_previews=1` ou `sessionStorage.koma_qa_previews=1`). Permanecem **desligadas em produção**, fora do fluxo de pico, sem salvar configuração, cobrar ou prometer prazo.
  - `src/super-admin/evolutionContract.ts` (`isEvolutionPreviewEnabled()`): habilita na aba `Configurações → Redes & Sugestões` (`SuperAdminEvolutionTab.tsx`) a prévia somente leitura de **B15 (Redes/franquias)** e **B17 (Sugestões/automação)**, apenas com `VITE_SA_EVOLUTION_PREVIEWS=true` ou `runtimeEnvironment !== "production"` + `localStorage.koma_sa_evolution_preview`. Permanece **desligada em produção**, sem CTA falso de salvar/ativar nem ampliação de acesso.
- **Dependências de homologação física ou externa (`bloqueado` até validação real):**
  - **Impressora física / hardware:** confirmação física no papel (USB/Rede/Bluetooth, `print-agent` / `print-android`), queda real de spooler/rede e integração física de balança comercial (Toledo/Filizola/Urano).
  - **iFood produção comercial:** `CashierIfoodChannelSettings.tsx` separa explicitamente bancada/piloto de produção efetivamente liberada; credenciamento oficial iFood, OAuth produtivo, webhook/polling comercial, catálogo publicado e conciliação de repasses seguem pendentes.
  - **Fiscal SEFAZ real (NFC-e):** `CashierFiscalSettings.tsx` separa Fiscal do restaurante (NFC-e · SEFAZ) de Faturamento SaaS KÔMA; mantém `0` providers registrados em `fiscal_providers`, sem assinatura XMLDSig/SOAP/emissão SEFAZ real nem homologação contábil.
  - **Pagamento/cartão real e campo:** SmartPOS físico (PlugPag sem assinatura de hardware em `resultado-terminal`), cartão online/TEF/Pinpad, PagBank Connect (estorno/webhook pendente de confirmação formal) e validação de Garçom/Entregador/PDV em aparelho e Wi-Fi/4G reais.

### Registro detalhado das entregas Ondas 4–6 (15/12/2026)

| Item | Estado | Agente | Data | SHA / PR | Evidência (testes / prints) | Risco | Bloqueio | Próximo passo |
|---|---|---|---|---|---|---|---|---|
| Onda 4 — Chrome de cobrança (portal `z-75`, barra fina mobile, fatura+contrato juntos) | `integrado` | `billing-chrome` (PR `#1853`, QA `#87`) | 15/12/2026 | `d72087c17` / [#1853](https://github.com/Georlan/sistema-gourmet-bistro/pull/1853) | `focus:check -- --e2e` (`1632/1632` unit, `42`+`4` E2E em `390`/`1366`) + `mobile-360` (`4 passed, 5 skipped`), `audit:light`, `audit:perf`, prints `360`/`390`/`1366` claro/escuro | Sobreposição de outros modais ou variação de altura com teclado virtual em aparelhos reais | Publicação Cloudflare Pages e validação em celular real pendentes | Confirmar deploy e testar bloqueio/aceite em aparelho fora do ID 6 |
| Onda 4 — Separação canônica de Entregas (`Vendas → Entregas`, `Equipe → Entregadores`, `Relatórios → Entregas`) | `integrado` | `nav-entregas` (PR `#1854`, QA `#89`) | 15/12/2026 | `3787355fd` / [#1854](https://github.com/Georlan/sistema-gourmet-bistro/pull/1854) | `focus:check -- --e2e` (`1637/1637` unit, `53/53` E2E em `390`/`1366`), `cashier-nav-ds-onda2` (`12/12` em `360`/`390`/`1366`), `audit:light`, `audit:perf`, prints `360`/`390`/`1366` claro/escuro | Desalinhamento futuro caso novas rotas ignorem `CASHIER_SIDEBAR_GROUPS` | Publicação e validação com uso real de operação pendentes | Confirmar deploy e validar atribuição/histórico com uso real |
| Onda 4 — Hierarquia Sacola, PDV cheio (10+ itens), Garçom e Entregador (fila simultânea) | `integrado` (código) / `bloqueado` (campo) | `flow-polish` (PR `#1856`, QA `#94`) | 15/12/2026 | `e5fbcaadd` / [#1856](https://github.com/Georlan/sistema-gourmet-bistro/pull/1856) | `focus:check -- --e2e` (`1641` unit, `176 passed, 16 skipped` em `390`/`1366`), `courier-refinement` (`81 passed` em `360`/`390`/`1366`), `audit:light`, `audit:perf`, prints `360`/`390`/`1366` claro/escuro | Teclado virtual real no Android/iOS ou queda de Wi-Fi/4G no salão/rua | Homologação física em aparelho real e rede instável segue `bloqueado` | Executar ensaio em campo controlado (celular real + rede móvel) após deploy |
| Onda 4 — Catálogo por turnos (`Publicado agora` vs `Visualizando`), chip `Sem preço` e editor comparativo | `integrado` | `catalog-turns` (PR `#1855`, QA `#99`) | 15/12/2026 | `d9164657b` / [#1855](https://github.com/Georlan/sistema-gourmet-bistro/pull/1855) | Fix `flex-wrap` no mobile verificado pós-devolução (`#91`->`#93`); `focus:check -- --e2e` (`14/14` E2E em `390`/`1366`), `16/16` em `mobile-360`, `audit:light`, `audit:perf`, prints `360`/`390`/`1366` claro/escuro | Os 2 specs preexistentes de Marmitaria (`marmitaria-product-onboarding` e `marmitaria-free-garnishes`) continuam fora de escopo | Publicação Cloudflare Pages e correção separada dos 2 specs preexistentes | Confirmar deploy e manter fix focal dos 2 specs de Marmitaria na fila |
| Onda 5 — Áreas de entrega por bairro, iFood bancada vs produção e histórico de sincronização | `integrado` (UI) / `bloqueado` (iFood prod) | `b7-marketplaces` (PR `#1857`, QA `#104`) | 15/12/2026 | `f745f39ce` / [#1857](https://github.com/Georlan/sistema-gourmet-bistro/pull/1857) | `focus:check -- --e2e` (`6/6` E2E em `390`/`1366`), `mobile-360` (`3/3`), `audit:light`, `audit:perf`, prints `360`/`390`/`1366` claro/escuro | Interpretar estado de bancada/piloto como produção comercial liberada se backend/credenciais faltarem | Credenciamento oficial e homologação comercial iFood em produção continuam `bloqueado` | Concluir trilha oficial iFood (`#1749`/`#1755`/`#1809`) e credenciamento antes de liberar lojas |
| Onda 5 — Equipamentos/Impressão (4 passos) e Agendados/Retirada/Expedição | `integrado` (UI) / `bloqueado` (papel físico) | `b4-equip-expedicao` (PR `#1859`, QA `#109`) | 15/12/2026 | `9ab9c0990` / [#1859](https://github.com/Georlan/sistema-gourmet-bistro/pull/1859) | `focus:check -- --e2e` (`29 passed, 1 skipped` em `390`/`1366`), `mobile-360` (`2 passed`), `audit:light`, `audit:perf`, prints `360`/`390`/`1366` claro/escuro | Operador assumir job em spooler como papel impresso apesar do aviso explícito | Impressão física real no papel (Windows/Linux/Android BT) segue `bloqueado` | Confirmar deploy e executar prova física controlada em impressora de bancada |
| Onda 5 — Fichas técnicas, custos/margem teórica vs CMV histórico, Cardápio Diário e Promoções | `integrado` | `b8-fichas-custos` (PR `#1860`, QA `#113`) | 15/12/2026 | `d70ef94e1` / [#1860](https://github.com/Georlan/sistema-gourmet-bistro/pull/1860) | Fix P2 (`#110`->`#112`: `/b8/supply/custos-produtos` com sub-receitas e `null` se incompleta); `focus:check -- --e2e` (`106 passed, 16 skipped`), `11 passed, 4 skipped` em `360`/`390`/`1366`, `audit:light`, `audit:perf`, prints claro/escuro | Produtos sem ficha ou com sub-receita incompleta exibem `"Sem custo cadastrado"` até preenchimento real | Publicação e validação contábil com dados reais de restaurante pendentes | Confirmar deploy e validar fechamento de fichas + CMV em loja de QA |
| Onda 5 — Gestão Estoque/Compras, Conciliação por período e CRM/Fidelidade/Cupons | `integrado` | `b8-b9-gestao-crm` (PR `#1858`, QA `#119`) | 15/12/2026 | `c547fcbf1` / [#1858](https://github.com/Georlan/sistema-gourmet-bistro/pull/1858) | Fixes P2/CI (`#106`/`#111`->`#117`: `recebido_parcial`, `role="tab"`, SPA nav); `focus:check -- --e2e` (`2 passed, 4 skipped` de `KOMA_B8_E2E_API`), suíte roteada `18 passed` em `390`/`1366`, `audit:light`, `audit:perf`, prints `360`/`390`/`1366` claro/escuro *(nota não bloqueante: 1 `transition-all` em `FinanceiroGestaoTab.tsx`)* | Campanhas WhatsApp continuam desligadas por flag; adquirentes/recebíveis dependem de B5/B7 | Publicação e homologação comercial de B8/campanhas WA autorizadas pendentes | Confirmar deploy e validar conciliação/inventário pós-publicação |
| Onda 6 — Central Super Admin (Saúde, Acessos/Auditoria redigidos, WCAG 2.2 e B15/B17 protegidas) | `integrado` (Central) / `bloqueado` (B15/B17 flag) | `central-evolucao` (PR `#1861`, QA `#128`) | 15/12/2026 | `f3baa9f6f` / [#1861](https://github.com/Georlan/sistema-gourmet-bistro/pull/1861) | Fix P2 (`#124`->`#126`: `tenantsAvailable`/`tenantsStatus` evitam zero falso em `evolutionContract.ts`); `focus:check -- --e2e` (`8 passed` em `390`/`1366`), suíte Super Admin `78 passed` (3 specs legados preexistentes fora de escopo), `audit:light`, `audit:perf`, prints `360`/`390`/`1366` claro/escuro | `isEvolutionPreviewEnabled` fechada em produção; 3 specs legados (`360-focus`, `finance`, `fast-control`) seguem com seletores/WS preexistentes | Publicação da Central e evolução comercial real B15/B17 pendentes | Confirmar deploy em `central.komafood.com.br` e manter B15/B17 somente leitura até contrato |
| Onda 6 — Conta & assinatura, Fiscal (NFC-e) vs SaaS, Implantação/Ajuda e Prévias QA (`Totem`/`Balança`/`Rodízio`) | `integrado` (UI) / `bloqueado` (SEFAZ/hardware/QA flag) | `b6-b10-conta-fiscal` (PR `#1862`, QA `#131`) | 15/12/2026 | `c58a8b3e4` / [#1862](https://github.com/Georlan/sistema-gourmet-bistro/pull/1862) | Fix P2 (`#127`->`#130`: `CatalogAssistanceUpload` aguarda `loadState === 'loaded'` em `/api/onboarding/status`); `focus:check -- --e2e` (`96 passed` em `390`/`1366`), `audit:light`, `audit:perf`, prints `360`/`390`/`1366` claro/escuro *(nota não bloqueante: 1 `transition-all` em `CashierInitialSetupPanel.tsx`)* | Confundir prévia QA (`qaPreviews.ts`, desligada em produção) com capacidade vendável/homologada | Emissão SEFAZ NFC-e real (`0` providers), hardware Totem/Balança e fluxo Rodízio seguem `bloqueado` | Confirmar deploy Cloudflare Pages e manter prévia QA desligada em produção até homologação |

## Super Admin — controle do proprietário, revisão de 09/10/2026

Esta onda parte da main `c6c030a2` e incorpora as atualizações paralelas até `af303a2d` sem conflito. Os itens abaixo descrevem implementação e verificações desta branch; merge e publicação exigem checks verdes e revisão servida. A reconciliação de 08/10 permanece abaixo como histórico.

### Entregue nesta onda

- [x] Expor **Recursos e exceções** na ficha 360°: liberar, bloquear ou seguir o plano para uma loja, mostrando antes/depois e exigindo motivo. Reutiliza o executor canônico e a auditoria; não muda plano nem cobrança. Proteção contra clique duplicado e teste de concessão/revogação/restauração.
- [x] Abrir diretamente os controles autenticados por `?tenant=ID&panel=resources`, a ficha por `?tenant=ID` e o financeiro por `?panel=finance`. O atalho de recursos evita carregar as demais consultas da ficha. O link não realiza alterações nem dispensa autenticação.
- [x] Unificar os atalhos de suporte do cockpit com a árvore canônica do Caixa; preservar aliases válidos e o fluxo auditado de suporte, sem encaminhar a sessão para outro domínio.
- [x] Substituir a referência de catálogo no Início por acesso ao **Financeiro KÔMA**. Catálogo continua disponível, recolhido e identificado como referência comercial.
- [x] Apurar faturas consolidadas KÔMA recebidas no mês por `paid_at`, com corte de Fortaleza, e valores em aberto da competência. Não somar vendas dos restaurantes ou preços do catálogo como receita.
- [x] Registrar custos mensais em reais (ChatGPT, banco, Railway, ferramentas/domínio, impostos/tarifas e outros), com responsável, motivo e evidência antes/depois. Campo vazio é desconhecido; zero precisa ser confirmado. O resultado permanece incompleto enquanto houver custos desconhecidos e explicita recebimentos externos não cobertos.
- [x] Proteger os custos em tabelas privadas: ENABLE/FORCE RLS, sem acesso `anon`/`authenticated`, acesso mínimo do backend e auditoria sem UPDATE/DELETE para a role da aplicação. Migração e permissões exercitadas em PostgreSQL isolado, sem dados de produção.
- [x] Remover o segundo inventário de credenciais em Integrações e sua consulta redundante. Manter diagnóstico Telegram; mover consultas opcionais de hospedagem/DNS para seção recolhida da Saúde.
- [x] Corrigir a classificação do Resend: uma leitura administrativa rejeitada fica não verificada, não prova falha de envio; resposta administrativa positiva também não prova entrega de e-mail. Nenhum e-mail de teste enviado.
- [x] Conferir PostHog pelo plugin no projeto KÔMA Production `648305`, janela de sete dias e exclusão padrão de contas internas/testes: há eventos recentes de cardápio e envio de pedido. Isso não habilita uma credencial de consulta no backend.
- [x] Reconsultar Telegram por leitura em produção em 09/10 às 09:42 (Fortaleza): bot, destino e participação verificados. Entrega continua não testada.

- [x] Reconciliar novas entregas paralelas de impressão: #1052 reduz reconexões da wake stream e #1054 limita retries de heartbeat/claim; incorporadas na main em 09/10. São mudanças do agente local e não encerram incidentes sem atualização do aparelho e prova física.
- [x] Incorporar as entregas #1053 (inscrição com uma etapa aberta por vez) e #1055 (erros de imports preservados e identificados pela versão servida); não reimplementar esses fluxos no Super Admin. A versão combinada passa novamente pelos gates e pela navegação administrativa.

- [x] Incorporar #1057: diagnóstico HTTP separa latência normal, streams, falhas de autenticação e erros de disponibilidade. Não usar duração de SSE/WebSocket como evidência de endpoint lento.

- [x] Incorporar #1058: relatório de backups explicita a cobertura e registra restore isolado. Não confundir backup do volume Railway com restauração do banco Supabase ou prova de recuperação total da produção.

### Prioridades que continuam abertas

- [ ] **P0 — impressão:** em 09/10 a central mostrou três incidentes altos: falha antiga de documento da Quentinha #6 e agentes sem heartbeat nas lojas #6/#8. A redução de 16 para 3 alertas não prova impressão física. Reconsultar fonte, corrigir o agente local e decidir cada documento; não reenviar nem encerrar em lote.
- [ ] **P0 — implantação:** revisar os blockers e a liberação comercial da Espetaria #7 com o responsável. Não liberar por ausência de incidentes.
- [ ] **P1 — resultado financeiro completo:** informar os valores reais dos custos e reconciliar recebimentos recorrentes/avulsos externos à fatura consolidada. A busca no histórico acessível não localizou os valores de ChatGPT/banco/Railway; não preencher preços presumidos. O painel entregue calcula resultado registrado, sem afirmar lucro total.
- [ ] **P1 — integrações necessárias:** habilitar credencial mínima do backend para Linear/PostHog somente se as consultas/ações dentro do painel forem usadas. Railway e DNS Cloudflare são consultas administrativas opcionais, não requisitos de disponibilidade. Não reutilizar credenciais OAuth do plugin como segredo do produto.
- [ ] **P1 — canais:** diagnosticar a instância Evolution/WhatsApp que continua em `close`, preservando a instância pessoal; confirmar entrega dos avisos existentes de leads/cobrança por recibos, sem novos envios para testar. Resend com leitura não verificada não deve provocar troca de chave de envio funcional.
- [ ] **P2 — simplicidade:** agrupar incidentes na central sem esconder evidências/executores por documento e medir consultas antes de cache/polling. Os atalhos financeiros e de recursos não criam serviços pagos adicionais.

Guia de operação e limites: [controle do proprietário](../operations/super-admin-owner-controls.md).

## Super Admin — prioridades reconciliadas em 08/10/2026

Base desta reconciliação: main `8a7dd7c22e76`, comparada à entrega #1033 (`366b6f39696f`). Código, contratos/documentação e PRs incorporadas foram conferidos. Leitura pública em 08/10: frontend `8a7dd7c22e76`; backend `/health/ready` respondeu 200, banco saudável e revisão `ce90157fc2e8` (#1048). A diferença corresponde à #1049, que altera apenas frontend/teste. Esta revisão da tasklist não repetiu diagnóstico autenticado dos tenants, pagamentos, mensagens ou testes físicos: observações operacionais de 07/10 abaixo são históricas e precisam de nova leitura antes de execução.

A entrega #1029 continua incorporada: diagnóstico sob escopo do tenant, estados desconhecidos explícitos e resumo agrupado. Na validação de 07/10, backend/frontend serviram `83cfcf4a5eae`; smoke GET/OPTIONS e checks passaram, com 2184 testes de backend, 962 unitários e 32 de navegador. Esses números pertencem àquela entrega, não à main atual.

### Mudanças incorporadas desde a última rodada

- [x] CRM de leads e aquisição Siará: #1026, #1035, #1041 e #1044 incorporaram acompanhamento comercial, origem/evento, QR e captação de demonstração persistida no CRM. Avisos por e-mail/Telegram reutilizam a fila existente, com deduplicação; código enfileirado não comprova entrega real.
- [x] Multilojas: #1043/#1045 implementaram rede explícita, unidade matriz e autorização por gestor/direção em Equipe do 360°. O seletor mostra somente unidades autorizadas; vincular uma loja à rede não concede acesso automaticamente. Não criar outro cadastro ou inferir rede por e-mail/ID.
- [x] Cobrança no Super Admin: #1046 adicionou situação da assinatura/faturas, restrição de novas vendas e histórico das últimas 24 competências por restaurante. Fatura KÔMA e recebimento das vendas continuam distintos; ausência de fatura não comprova pagamento.
- [x] Pix próprio: #1047 acrescentou liberação explícita para lojas de teste sem contrato; #1049 corrigiu QR e confirmação manual ao reabrir pagamento. A chave própria permanece manual; esta reconciliação não autoriza movimentação financeira ou ativação de tenants.
- [x] Pocket Android: #1048 incorporou ativação de avisos por aparelho e preparo móvel legível usando a outbox existente. A allowlist vazia mantém o recurso desativado; recebimento na tela bloqueada depende de Android real, e tenant #6 ficou fora da ativação dessa entrega.
- [x] Segurança: #999/#1031/#1034 incorporaram hardening, isolamento de notificações WhatsApp e proteção dos contatos globais. Pendências de manutenção continuam no tracker canônico `docs/security/tenant-boundaries-20261007.md`.
- [x] Operação cotidiana: #1036/#1038 recuperaram avisos discretos de mesa compartilhada e corrigiram rodapé/escolhas obrigatórias; #1039/#1040 corrigiram troco solicitado, fila de aceitação concluída e contraste de avisos. Isso não encerra a onda de pagamento/fechamento do Garçom.

- [x] Super Admin — horários operacionais: Início, lista e 360° reutilizam o conversor canônico de timestamps UTC legados, preservando offsets explícitos e sem transformar data inválida em horário atual.

### P0 — operação real antes de novos indicadores

- [ ] Revisar fila de impressão e agente da Quentinha (#6), incluindo falha antiga de 03/10 e os dois agentes sem heartbeat vistos em 07/10 às 02:34; reconsultar a fonte antes de decidir o que ainda existe; decidir documento por documento o que ainda deve ser impresso. Não reenviar em lote nem apagar histórico. Papel e alerta sonoro continuam validação manual.
- [x] Reconciliar a leitura da fila do D8 (#8): após a correção publicada, o diagnóstico autenticado retornou pendentes=0, em processo=0, falhas=0 e nenhum incidente atual. O agente `desktop-0BRBobKlLYTz` estava configurado, com heartbeat de 26 segundos. Os 14 alertas iniciais não estavam mais presentes; esta onda não alterou documentos nem atribui sua resolução à mudança de interface.
- [ ] D8 (#8): verificar falha local de impressão apesar de heartbeat recente (estado degradado, “Falha ao enviar à impressora local.”) e concluir o primeiro pedido de teste indicado pela fonte de implantação. Fila vazia não comprova impressão física.
- [x] Super Admin — acesso ao diagnóstico: consultas de impressão, links e tarefas aplicam o escopo do restaurante antes da primeira leitura. Erros e respostas inválidas mostram fonte não verificada e valores indisponíveis; sincronização de tarefas libera SQL antes de aguardar o Linear.
- [ ] Revisar blockers canônicos e liberação da Espetaria (#7). Somente o responsável pode confirmar que a implantação está pronta; ausência de atividade não comprova falha.

### P1 — fechar integrações e trabalho paralelo com evidência

- [ ] Homologar cobrança/Pix por etapas: conferir migração publicada, vencimento contratual e allowlists apenas de lojas autorizadas; validar demonstrativo, confirmação de fatura no gateway, desbloqueio e entrega dos avisos. Não ativar `DIRECT_PIX_BILLING_TENANT_IDS` ou `DIRECT_PIX_TEST_TENANT_IDS` nesta reconciliação. Pix próprio não possui confirmação bancária automática.
- [ ] Validar rede/unidades com um gestor autorizado: ida/retorno, cancelamento, revogação e isolamento entre abas. Conservar lojas independentes e tenant #6; não vincular unidades apenas para testar.
- [ ] Validar alertas Pocket em aparelho Android real autorizado, incluindo tela bloqueada, permissão e ausência de duplicação; só depois decidir ativação por loja. WhatsApp Business é outra implantação e não deve substituir a instância pessoal existente.
- [ ] Homologar avisos de leads e cobrança usando evidência da fila/recibo e canal correto; evitar novo envio apenas para verificar. O teste de bot em 07/10 não comprova os novos fluxos de #1044/#1046.

- [ ] Incorporar falhas atuais de diagnóstico da impressora à fonte canônica de incidentes/atenção. No D8, o cartão de impressão mostrou estado degradado por erro local, enquanto a lista de incidentes retornou vazia; centralizar essa evidência no owner de incidentes, reutilizando a leitura existente de agentes e preservando a distinção entre fila e impressão física.

- [x] Impressão no 360° já tem diagnóstico de agente/fila e links operacionais em #1021; não criar outro executor ou painel concorrente.
- [x] Linear/PostHog já têm registry, links e rastreabilidade por restaurante em #1021; não reimplementar KOM-8/9/10.
- [ ] Validar a utilidade do dashboard PostHog com eventos de negócio reais e janela explícita. Projeto conectado: KÔMA Production `648305`; consulta de erros ativos de sete dias retornou vazia em 07/10, sem provar ausência de falhas. Na consulta de 07/10, dados de teste do tenant #8 estavam excluídos por padrão no projeto; respeitar esse filtro e explicitar quando comparar esse restaurante.
- [ ] Reconciliar a PR #1027 com a implementação de CRM #1026 já incorporada em `2fd88b38875d` e preservada na rodada de segurança. #1027 segue aberta; revisar diferenças úteis sem duplicar painel, rotas ou schema.
- [x] Telegram: bot, destino e participação verificados por leitura em produção em 07/10 às 01:51 (Fortaleza). Nenhuma mensagem enviada; entrega continua não testada.
- [ ] Habilitar acesso do backend ao Linear se a criação de issues dentro do KÔMA for usada: a última leitura autenticada de 07/10 informou `LINEAR_API_KEY` ausente; reconsultar antes de configurar. Plugin conectado no Codex não configura o runtime do produto.
- [ ] Reavaliar a consulta administrativa do Resend que retornou HTTP 401 em 07/10, separando permissão de consulta e permissão de envio. Não trocar uma chave de envio funcional para corrigir leitura administrativa sem necessidade; os novos avisos exigem prova de entrega própria.

### P2 — eficiência e redução de ruído

- [ ] Reconciliar PRs sobrepostas antes de outra implementação: #1027 frente ao CRM incorporado; #1037 frente ao rodapé/escolhas já entregues em #1038; #1022 frente à ordenação canônica #1025. #1042 (pagamento dividido) continua aberta e não é funcionalidade entregue. As ondas #1006 (impressão) e #1010/#1011/#1012 (entrega/atribuição) também permanecem abertas; revisar diferenças e checks sem merge em lote ou encerramento automático.
- [ ] Revisar as novas telas de cobrança/rede/leads pela regra Estado → Evidência → Próximo passo, preservando paginação limitada e atualização por navegação/ação; padronizar datas pelo conversor canônico antes de acrescentar métricas.

- [ ] Consolidar informações repetidas entre Início, Saúde e Integrações somente quando cada remoção preservar estado, evidência e próximo passo. Catálogo de taxas e referência mensal não representam receita recebida.
- [ ] Agrupar visualmente incidentes repetidos na central com expansão por documento, preservando executores individuais e tenant; medir ganho antes de adicionar novos indicadores.
- [ ] Medir duração/volume das consultas do diagnóstico antes de adicionar cache; manter atualização por navegação/ação, sem polling, novos serviços pagos ou consultas analíticas no banco operacional.

## Regra de execução — modo ondas

1. Partir sempre da `main` mais recente.
2. Cada rodada deve resolver **um fluxo inteiro**, agrupando de 2 a 4 melhorias coerentes no mesmo owner/PR; micro-PR só quando houver risco financeiro, tenant, estoque, migração ou irreversibilidade.
3. O ChatGPT implementa o máximo possível primeiro. O Gemini recebe apenas teste visual/click-through ou uma correção concreta que dependa do navegador dele; nada de auditoria passiva ou ping-pong.
4. Rodar unit/typecheck/build/E2E relevantes **uma vez por onda**, não uma vez por microajuste.
5. Mergear somente com CI verde e head estável. Depois do merge, o Gemini testa a onda concluída enquanto o ChatGPT já avança para a próxima frente sem sobreposição de arquivos.
6. Achados manuais entram na próxima onda do mesmo fluxo; não reabrir uma sequência de PRs microscópicos salvo regressão crítica.

## Segurança e RLS — rodada publicada em 07/10/2026

Evidência canônica: [contrato, simulações e publicação](../security/tenant-boundaries-20261007.md).
Backend servido `be7c39639867`, após publicação compatível em duas etapas.

- [x] Restringir contatos e impressão do evento ao Super Admin; preservar CRM paralelo e proteger contatos existentes de alterações por reenvio público.
- [x] Preparar lookup mínimo para callbacks assinados e ativar ENABLE/FORCE RLS nas notificações WhatsApp, com leitura/escrita cross-tenant bloqueadas nas simulações PostgreSQL.
- [x] Revogar grants/policies browser legados, preservando o cardápio pela API.
- [x] Manter SQL do callback fora do event loop; testar resposta concorrente, replay, contexto e estado monotônico.
- [x] Corrigir dependências vulneráveis, limitar importação XML e publicar scans de dependências/segredos. PRs #1031/#999 incorporadas; #1032 encerrada como incluída em #999.
- [x] Confirmar versão servida, migração/policy reais e saúde passiva, sem QA destrutivo no D6. Cadastro e contagens preservados; cardápio HTTP 200.
- [x] Ensaiar restauração do backup Supabase em PostgreSQL 17 isolado, escopo `public` + `koma_internal` (#1058): 117 tabelas conferidas, 154 policies/ACL restauradas e isolamento do runtime exercitado. Não cobre schemas gerenciados, mídias, configuração ou banco Evolution; recuperar toda a produção continua pendente.
- [ ] Medir capacidade sob carga multitenant fora do D6; preservar orçamento de conexões e validar overlap de deploy antes de aumentar workers/réplicas.

As pendências de impressão física, incidentes e integrações acima não são encerradas por esta rodada de segurança.

### Detalhe e confirmação de fechamento (Caixa) · 15/12/2026

- Detalhe: ação principal no rodapé; contato e ferramentas de impressão, vínculo, transferência e cancelamento recolhidos. O recebimento mostra a identidade disponível do pedido.
- Fechamento: aviso fora do modal, após conclusão confirmada. Pedido digital exige confirmação do encerramento; mesa exige recebimento aprovado e uma leitura válida sem comanda de mesa aberta. Se houver saldo, atualização concorrente ou confirmação insuficiente, não promete liberação.
- Não muda valores, forma de cobrança, transições do backend ou permissões. A divergência B4/B5 de aprovação online com saldo parcial permanece fora deste escopo.

### Vendas → Pedidos: histórico operacional do turno atual

- **Pedidos** mantém a fila existente sem uma barra extra. **Histórico** fica na navegação superior de Vendas; só ali aparecem **Concluídos** e **Cancelados**, em leitura sob demanda, sem duplicar estado ou relatório de faturamento.
- O servidor recorta pelo momento de encerramento da comanda no turno aberto do restaurante, da abertura (inclusive) até o instante de leitura (exclusive). Não usa a data do navegador, o momento em que o pedido entrou nem o turno de um pagamento. Sem turno aberto, não exibe outro período por padrão.
- Exibe os 50 encerramentos mais recentes por situação, com aviso quando existe mais. Não retorna telefone, endereço ou dados de pagamento. O pedido que perdeu só alguns itens permanece na sua fila original; cancelamentos integrais e recusas entram em Cancelados.
- Não inclui, nesta primeira fatia, outros turnos, filtros de período, motivos, nem cancelamentos de um lançamento quando a comanda segue ativa. O fluxo legado de cancelamento parcial não possui uma associação estruturada ao turno por lançamento. Não use o texto livre da auditoria como chave de produto.
