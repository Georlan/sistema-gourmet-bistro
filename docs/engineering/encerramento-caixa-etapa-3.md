# Encerramento KÔMA · Etapa 3

## Ambiente e método

A linha de base partiu de `e03de9bd12caff6f8564bbb260a2d90a7032aa87`. O ensaio rodou com Chromium e FastAPI reais, WebSocket de loopback, SQLite descartável, restaurante sintético e fila local de impressão. Os quatro tamanhos foram 360×640, 390×720, 390×844 e 1366×768. A API local forneceu dados de teste para abrir a mesa e criar as entradas digitais. A medição de tela começou no primeiro controle de cada percurso. Em Retirada e Delivery, os números abaixo começam com a fila aberta.

A indicação visual mede o intervalo entre o início da interação Playwright e a mudança de tela ou card. A confirmação mede até a última resposta da mutação observada pelo navegador. A última leitura da projeção de pedidos é uma aproximação da reconciliação. Requisições que terminam na janela de 520 ms após o feedback entram na contagem. Os tempos variam com a carga local e o volume do snapshot. Cada tamanho contribuiu com uma amostra; o ensaio não estima percentis de produção.

## Correções confirmadas

| Sintoma | Causa | Correção |
| --- | --- | --- |
| Pronto disparava um PUT por item e o card mudava antes da resposta | O Salão chamava o endpoint individual e atualizava os itens no cliente antes do ACK | Reusa o lote do KDS, mantém o card durante a escrita e só aplica os IDs confirmados. Lançamentos com mais de 40 linhas são processados em lotes sucessivos. [#1697](https://github.com/Georlan/sistema-gourmet-bistro/pull/1697) |
| Lançamento de mesa continuava em produção com os itens prontos | A promoção após o último item consultava o ciclo digital da comanda; a mesa tem lançamento por rodada | O backend verifica itens ativos do lançamento, incluindo os que ainda estão sem status. Persiste o lançamento como pronto e deixa o estado digital da comanda intacto. O evento tem escopo Salão. [#1697](https://github.com/Georlan/sistema-gourmet-bistro/pull/1697) |
| Foco atrás do recebimento, Escape sem efeito | A sobreposição não tinha gerenciamento de foco | O diálogo mantém foco, devolve ao acionador quando disponível e oferece alvo de 44 px. O fechamento continua protegido durante a baixa. A paleta de Caixa atende também ao diálogo renderizado fora da árvore do painel. [#1698](https://github.com/Georlan/sistema-gourmet-bistro/pull/1698) |
| Pedido pago podia ser concluído cedo pela rota de fechamento | A rota validava saldo, mas pulava a validação operacional | Validação pela máquina existente. Em laboratório, Retirada em produção com R$ 8,00 e Delivery sem despacho com R$ 15,00 passaram de HTTP 200 e encerramento para HTTP 409 com o valor preservado e a comanda em aberto. [#1699](https://github.com/Georlan/sistema-gourmet-bistro/pull/1699) |

## Antes e depois

| Tela | GETs após Pronto | PUTs | Eventos de mesa | Feedback visual (ms) | Confirmação HTTP (ms) | Última leitura de pedidos (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| 360×640 | 9 → 4 | 2 → 1 | 2 → 1 | 183 → 107 | 300 → 92 | 647 → 191 |
| 390×720 | 9 → 4 | 2 → 1 | 2 → 1 | 144 → 205 | 301 → 101 | 744 → 229 |
| 390×844 | 9 → 4 | 2 → 1 | 2 → 1 | 159 → 264 | 328 → 228 | 873 → 391 |
| 1366×768 | 10 → 4 | 2 → 1 | 2 → 1 | 119 → 253 | 203 → 150 | 405 → 240 |
| Mediana | 9 → 4 | 2 → 1 | 2 → 1 | 152 → 229 | 301 → 126 | 696 → 235 |

Antes, o card podia sumir sem confirmação. Depois, a transição visível depende da resposta da API. O segundo GET de pedidos ainda pode ocorrer porque o terminal que executou a ação atualiza seu snapshot e também recebe o evento compartilhado. A quitação integral usa um POST e permanece sujeita a leituras financeiras, de turno e de pedidos. Houve variação na latência dessa quitação, inclusive uma amostra após a mudança mais lenta do que a anterior. Não se atribui ganho de quitação ao lote de preparo.

| Percurso no navegador real | Ações antes → depois | Escritas por percurso | Estado persistido |
| --- | --- | --- | --- |
| Mesa com dois itens, marcar pronto e receber em dinheiro | 4 → 4 | Pronto 2 PUTs → 1 PUT; quitação 1 POST | Itens prontos, lançamento `producao` → `pronto`, comanda paga e fechada com R$ 36,30. Consumo de R$ 33,00 e serviço de R$ 3,30. Estado digital vazio. |
| Balcão no PDV, abrir, escolher e enviar para preparo | 3 → 3 no desktop, 4 → 4 no celular | 1 POST | Pedido entra em preparo. O passo extra de celular abre o carrinho. Venda direta paga, troco e métodos alternativos foram avaliados também pelas regressões. |
| Retirada digital com aceite manual e recebimento em dinheiro | 5 → 5 | 3 PUTs e 1 POST | Pendente, aceita, pronta e concluída após o operador receber e confirmar a retirada. R$ 25,00 aprovados. |
| Delivery com frota e recebimento na entrega | 7 → 7 | 4 PUTs e 2 POSTs | Pendente, aceito, pronto, atribuído e em rota. Concluído após confirmação pelo operador, com R$ 15,00 aprovados. |

Na Retirada e no Delivery, o preparo pode sair de aceito para pronto com a ação explícita. A etapa intermediária de início continua disponível onde já faz sentido. Retirada tem a ação Receber e concluir retirada. Delivery tem Receber e marcar entregue quando a entrega está em rota. O teste de fechamento pago também verificou o bloqueio de conclusão antes do respectivo estágio. O aceite manual, a atribuição, o despacho e a confirmação de entrega atendem a decisões operacionais próprias.

A mesa e a retirada geraram uma via de produção na fila local. Delivery gerou uma via de produção no aceite e duas vias distintas no despacho, para cozinha e entregador conforme a configuração. Os identificadores de impressão preservaram o contexto, e a bancada não executou o agente de impressão. A retirada usou um produto com ficha técnica e registrou duas saídas de insumo. O refrigerante usado no Delivery não tinha ficha para esse ensaio. O estoque não andou novamente por confirmar preparo ou receber. A amostra de banco relaciona pagamentos, lançamentos, itens, movimentos e trabalhos de impressão.

## Cobertura financeira e operacional

| Recorte | Evidência |
| --- | --- |
| 1–8. Saldo integral, parcial, itens, misto, taxa, cancelamentos e troco | Mesa real com quitação e taxa. Cobertura de alocação, pagamentos mistos e segurança do escopo por item em `test_critical_pdv_caixa_flow.py`, `test_financial_cash_stage3c.py`, `cashier-explicit-checkout.spec.ts` e `cashier-mixed-payment.spec.ts`. Troco e cancelamento de item pago têm regressões complementares. |
| 9–13. Pix, autoaceite, vínculo à mesa, transferência e mesclagem | A fixture de PDV e os testes do provedor comprovam Pix declarado e confirmação sem aceite implícito. Regressões anteriores de Pix, garantia de família e atendimento continuam aplicáveis. O ensaio do navegador real mediu dinheiro. |
| 14–17. KDS, serviço e conclusão | Lançamentos irmãos, itens ainda em preparo, cancelados e reenvio cobertos em `test_order_lifecycle_authority.py`. Serviço em lote de #1684 coberto pela matriz anterior. O cenário Delivery de `test_delivery_flow.py` preserva saldo e pronto, exige despacho e aceita reenvio do fechamento. |
| 18–24. Repetição, rede, ordem de eventos, impressão, isolamento, RBAC e turno | Os casos de Browser e PostgreSQL cobrem reconexão, recuperação, concorrência de ordens e isolamento. Há testes de identidade e histórico por turno, além de homologação histórica da virada em #1685. A virada em operação real, o troco e a saída física em impressora seguem para campo. |

## Mapa histórico

- Argon P1-3, D02, G01 e G02. Saldo integral, parcial e misto já integrados. Atualização decorrente de preparo foi reduzida. A leitura dupla de pedidos após o lote segue mensurada.
- Argon P1-5, A11, D05, D06, D18, D21, D22 e G12. Lote do Salão, persistência do lançamento e fechamento prematuro corrigidos. C12–C14 preservam serviço em lote e a visibilidade introduzidos antes. D04 segue com aceite explícito e ação direta para pronto. D07 preserva duas escritas recuperáveis para a ação combinada; a confirmação operacional passou a ser validada.
- Argon P2-1, D19 e D20. Foco, Escape e alvo de fechamento resolvidos no recebimento. Atalhos de outras áreas e ergonomia física ficam em acompanhamento.
- D01, D03, D08–D13, D15, D17, G03 e G11. Feedback contextual, divisão, filas, troco, correção de item, estorno, movimentações, resumo, busca, controles online e separação do Pix já integrados. D14 ainda carece de ensaio comparativo de turnos.
- Hydrogen OPT-07 e D16. Debounce no retorno e polling de contingência já existem no Caixa. Os ganhos medidos aqui são referentes ao evento de preparo do Salão.
- Hydrogen OPT-08. O item histórico inclui transferência e leitura de turno. A rota do turno serializa detalhes e solicita cálculo dos totais. A transferência em lote ainda faz verificações e refresh por item. Medir e priorizar com PostgreSQL representativo na Etapa 4.

## Publicação e homologação

Os três PRs operacionais passaram por Merge verdict, Browser targeted regressions, Gitleaks e PostgreSQL critical boundaries nos respectivos SHAs. A revisão operacional publicada `c106846f` foi verificada na API e no frontend pelo smoke de produção em GET e OPTIONS. O ensaio de browser exercitou 44 cenários direcionados em mobile e desktop, com seis repetições adicionais de foco e paleta.

A Etapa 4 pode iniciar a partir do perfil de snapshots pós-mutação, retomada e contingência do WebSocket, leitura de turno e transferência em lote. Campo acumulado no Galaxy A17 5G por USB: virada real do turno, rede representativa, retomada após perda de rede, dinheiro e troco, cartão e Pix integrado e conferência de vias em papel.
