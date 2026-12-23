# Vendas → Pedidos: card operacional e distribuição das filas

**Correção de endereço às 10h20 de 23/12:** manter logradouro, número, bairro, complemento, referência e CEP (quando disponíveis) diretamente no card, sem truncamento. Retirar município/UF quando identificável pelo formato canônico; legado ambíguo mantém texto para evitar perda de instruções de entrega. Detalhe e impressão permanecem intactos.

**Ajuste aprovado pelo fundador às 10h08 de 23/12:** telefone volta para logo abaixo do nome em 14 px e peso 600. Remover rótulo genérico Online; omitir visualmente Em preparo quando a próxima ação é marcar pronto, preservando estado na descrição acessível e no detalhe. Estados de despacho, entrega, agendamento, cobrança e falha de impressão continuam explícitos. QA sintético: 36 E2E em 390/1366 e mais 2 de reconexão; nenhuma transição ou contrato alterado. A comparação histórica abaixo documenta a primeira versão (#1990).

Base da comparação: `f9018eb126bb`. Escopo: grade e cards das filas Mesas, Retiradas e Entregas. Sem alteração da regra de pedidos, pagamento, impressão, cardápio público, Garçom ou Cozinha. O único acréscimo no contrato compartilhado é o campo opcional `delivery_bairro` em `ComandaDetail`, já existente no modelo persistido; não acrescenta query, gravação nem migração. O endereço completo original continua preservado.

## Contratos revisados

- `CaixaOrdersWorkspace.tsx`: os quatro renderizadores delegam as ações existentes ao owner. A identidade persistida (pedido/mesa), fatia financeira, forma de pagamento e confirmação logística não mudam.
- `useCashierOrders.ts`: Pronto para servir marca apenas itens em preparo em lotes; iniciar preparo/marcar pronto usa `getDigitalOrderActionCapability`; despachar mantém seleção de entregador e guardas; recuperação da primeira via mantém o pedido e a chave canônica.
- `useCheckoutController.ts`: Receber mesa abre seleção/pagamento; finalizar pedido pago usa fechamento existente; pedido não pago abre checkout sem declarar quitação automaticamente.
- `backend/app/security.py:53–77`: `caixa:operar` e `pedidos:operar_logistica` pertencem a admin, gerente e caixa; `pedidos:alterar_status` também inclui cozinha. Garçom não ganha gestão logística/caixa por esta interface; permissões específicas permanecem. Impressão compatível segue `require_waiter_permission(..., "perm_garcom_print")`, isolamento e política do Core (rota `atendimento_printing.py`).
- `deliveryOrderProjection.ts` mapeia `delivery_endereco`, `delivery_telefone`, origem, canal e bairro persistido. `KanbanOrderDetails.tsx` continua com endereço completo e telefone. Referência extraída somente da etiqueta explícita Ref.: já escrita pela serialização canônica. Legado sem bairro: rua/número reconhecíveis ou "Ver endereço no detalhe", sem inventar local.
- `acceptance.py:55`: aviso só corresponde a erro registrado e primeira via ainda sem job canônico, não simples ausência de job. Mantido se houver impressão habilitada/ação disponível.

## Decisões visuais

- Endereço de entrega curto, com bairro e referência, em uma linha. Telefone no detalhe; origem discreta e logos de canais preservados. Uma única marca "Mais recente" (mecanismo existente).
- Observações e composição usam corpo de 14 CSS px e cor de leitura do cartão. Mantém até três grupos de itens em resumo; detalhes a um toque. Sem impressão, mantém todos os itens legíveis, conforme contrato existente. Não trunca silenciosamente uma instrução de produção dentro de um item.
- Idade textual: Novo <15 min, Atenção 15–25 min, Atrasado 26–119 min, Antigo ≥120 min. Estas são faixas de apresentação coerentes com o SLA visual existente; não mudam o estado, ordenação, filtros ou prioridade real. Agendamento futuro não aparece como atrasado por idade de criação.
- Faixas de largura com peso 0,68 / 1 / 1,15 / 1,4 para 0, 1, 2–4 e ≥5 cards por coluna. Mantém todas as filas e abas existentes no móvel/narrow/texto gigante. Casos de coluna filtrada e vazio preservados.

## Evidência local

Dados sintéticos (tenant fixture 99001); nenhum pedido enviado a produção, nenhum teste em ID 6/8 real. Capturas 390 e 1366, claro e escuro, com os mesmos pedidos artificiais. Teste inicial novo falhou corretamente com cidade/CEP expostos. A revisão de tela detectou o token de atenção azul escuro em fundo verde; corrigido e AA testado. Contraste observado da composição de 14 px: 7,67:1 escuro e 8,38:1 claro.

Perf: React Profiler em Chromium dev, componente real isolado, sem rede/backend/layout completo (não é INP de produção). Sete amostras após aquecimento; mesmo lockfile, 1 worker e mesmo equipamento. Commit síncrono em ms (mediana), montagem inicial e atualização após chegada de um item:

| Viewport | Pedidos | Mount antes → depois | Chegada antes → depois |
|---|---:|---:|---:|
| 390 | 50 | 10,7 → 12,1 | 8,2 → 8,4 |
| 390 | 200 | 37,4 → 41,2 | 27,3 → 28,8 |
| 1366 | 50 | 11,1 → 11,5 | 8,3 → 8,0 |
| 1366 | 200 | 37,4 → 37,7 | 27,5 → 28,8 |

Todos os 50/200 cards renderizados (sem virtualização). Pequena diferença de tempo na amostra, até 3,8 ms; não alegamos ganho nem ausência estatística de regressão. Sem evidência de gargalo que justifique virtualização ou reescrita. Repetir em dispositivo físico representativo antes de afirmar performance de produção. Benchmark reproduzível via `KOMA_E2E_PORT=4288 npm run test:e2e -- e2e/kanban-render-benchmark.spec.ts --project=mobile-390 --project=desktop-1366 --workers=1`.

- Suite E2E focal final: 48 aprovações em 390/1366, incluindo aceite, Pix/troco, recuperação da via, identidade e detalhe (além de 2 benchmarks).
- Unit total: 1.730 aprovados; TypeScript e build aprovados com lockfile exato. A primeira execução com node_modules legado apresentou três falhas de glob que não ocorreram após npm ci.
- Backend HTTP: 8/8 em SQLite isolado, inclusive bairro persistido e endereço integral. Não foi executada prova PG17 específica porque não há nova consulta/migração/alteração transacional.
- A homologação visual de produção e os checks do PR são evidências distintas, ainda pendentes no momento de escrever.
