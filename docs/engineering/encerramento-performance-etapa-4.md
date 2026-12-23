# Encerramento KÔMA · Etapa 4

## Escopo e método

Referência confirmada em `7e6c5a2fffee3807b695c6ca0fe97fe07211225a`. A revisão usou a documentação de B2/B11, a matriz da Etapa 3 e os diagnósticos históricos de Argon e Hydrogen. O PostgreSQL 17.11 rodou em Docker local com base descartável, Uvicorn de um processo, role de runtime sem SUPERUSER/BYPASSRLS e RLS das migrações. O usuário proprietário foi usado só para montar as bases sintéticas e coletar métricas administrativas locais. O ensaio B11 injeta atraso no cliente SQL por instrução e por commit, com a exceção histórica de `SET LOCAL`. Não é RTT de rede medido em produção.

A carga reproduz a matriz mista do B11, com catálogo, pedidos do Caixa, heartbeat e claim de impressão, venda PDV e relatório. O cenário preservado de 100 restaurantes tem 180 requisições e concorrência 50. Timings locais variaram com concorrência de outras validações no mesmo host. Os resultados registram alcance, falha, leitura e reconciliação. Eles não substituem RUM, teste de campo ou SLO de produção.

## Mudanças e evidência

| Recorte | O que foi reproduzido e corrigido |
| --- | --- |
| Snapshots do Caixa | O terminal operador lia a mesma projeção após a resposta HTTP e após seu próprio evento WebSocket. Uma correlação efêmera da aba permite ignorar somente a segunda invalidação relativa àquela escrita. O terminal mantém a leitura autoritativa após a resposta ou falha. O navegador real registrou 2 → 1 GET de `/comandas/detalhes/todos` nos quatro tamanhos, com 2–3 GETs totais na janela atual. Outro terminal ainda atualiza. [#1701](https://github.com/Georlan/sistema-gourmet-bistro/pull/1701) |
| Transferência de itens | PostgreSQL não permite bloquear o lado anulável da junção usada na transferência. Todos os cinco tamanhos inicialmente falharam com HTTP 500. O novo join preserva os locks de item e comanda. Verificação de replay, identidade e resposta passaram a ser lidas em conjunto. Join, fonte e destino continuam com escopo do tenant. [#1702](https://github.com/Georlan/sistema-gourmet-bistro/pull/1702) |
| Impressão e pool | A inspeção de tabela tomava um segundo slot durante a autenticação. O heartbeat ainda podia manter um slot aberto enquanto seus avisos em background esperavam outro. A inspeção usa e memoriza o resultado na própria sessão. A rota devolve a conexão depois de montar a resposta e antes dos callbacks. O teste de pool unitário verifica que a inspeção sucede com um único slot. [#1703](https://github.com/Georlan/sistema-gourmet-bistro/pull/1703) |
| Referências de imagem | O decodificador percorria todas as URLs caractere a caractere. Em 10.600 produtos sintéticos, duas buscas sem referência levaram 18,0–18,4 s antes e 141–178 ms depois. A função retorna texto intacto quando não há escapes e mantém o decodificador de legado. A suíte PG17 verifica escopo, alias de galeria entre tenants, concorrência e rollback. [#1704](https://github.com/Georlan/sistema-gourmet-bistro/pull/1704) |

A latência de feedback do Salão continua condicionada à resposta. As amostras de tela da Etapa 4 foram feitas enquanto o host media carga fora do navegador. A melhoria sustentada pelo teste controlado é a leitura evitada, com cobertura de evento antes e depois do ACK, evento originado em outro terminal e reconexão. As filas e leituras financeiras das demais ações conservam seus contratos. Não se atribui a #1701 alteração de tráfego no aceite digital, serviço, transferência, cancelamento, pagamento ou conclusão de Retirada.

## Orçamentos SQL e checkout

A transferência parcial de 1, 5, 10, 20 e 40 itens passa com **24 SELECTs, 2 UPDATEs e 4 INSERTs no nível de chamadas ao driver, 1 commit** por lote. Escritas em lote podem conter várias linhas. Replay permanece em **12 SELECTs e zero commits** e preserva a ordem da seleção. Misturar itens já movidos com itens da origem segue retornando HTTP 409. A amostra anterior executou 8, 12, 17, 27 e 47 SELECTs até o erro. Ela demonstra a inclinação antiga, sem representar o custo de uma transferência bem-sucedida. O ensaio PG17 também cobre concorrência na transferência total e o lançamento original na transferência parcial.

O turno expandido apresentou **7 SELECTs** nas duas versões, sem commit. Ele devolve listas de movimentos e pagamentos e uma projeção SQL que cruza estornos e regras de exclusão financeira. O cálculo agregado é uma única instrução. Reusar os detalhes em Python exigiria assumir os filtros de onboarding, a precisão decimal e a semântica de estornos. Falta um ensaio com turnos longos para escolher entre reduzir o conjunto serializado, separar histórico paginado ou consolidar o cálculo.

| Operação B11 ou cenário dedicado | Instruções observadas |
| --- | --- |
| GET do cardápio público, fixture do B11 | 16 na referência a 0 ms |
| GET do cardápio com a fixture de checkout de duas linhas | 18 SELECTs, zero commits |
| GET de comandas do Caixa, fixture do B11 | 12 |
| Venda direta PDV, fixture do B11 | 60, um commit |
| Lote KDS, fixture do B11 | 11 na referência, um commit |
| POST público com frete e dinheiro, fixture do B11 | 47 na referência, três commits conforme instrumento B11 |
| POST Retirada, duas linhas e dinheiro, ensaio dedicado | 32 SELECTs e 46 instruções incluindo savepoints/escritas, dois commits. São contadores diferentes dos 37 da referência SQLite da Etapa 2. |
| Reenvio idempotente da mesma Retirada | 10 SELECTs, zero commits |

A validação de produto e modificadores carrega relações em conjunto e o caminho público já repassa o contexto de configuração ao validador. Não foi estabelecido um orçamento equivalente para promoção, cupom, marmitaria, pizzaria e Pix integrado em PostgreSQL. Os testes de contrato e regressão continuam válidos, e o rollback da autenticação fica preservado. Antes de reduzir travas ou consultas nesses caminhos, separar tempos de autenticação, limites, pedido, estoque, impressão e gateway simulado.

**Corrida reproduzida entre o GET e o POST.** Duas linhas de R$ 35 e R$ 40 foram alteradas para R$ 37 e R$ 38 com o mesmo total de R$ 75. O POST retornou 201 e persistiu os novos valores. O reenvio com a mesma chave retornou o pedido gravado. O GET pré-envio permanece. Ele detecta drift ocorrido antes da consulta, enquanto o total transacional protege contra mudança de total até a gravação.

### Contrato proposto para o checkout

Um próximo PR pode enviar uma revisão versionada da seleção, validada no mesmo contexto e transação que precifica e cria o pedido. A representação precisa vincular tenant, SKU, quantidade, preço base, grupos e opções com preços, descontos, frete e a composição efetiva da promoção. Mudanças relevantes de disponibilidade ou limites precisam invalidar a revisão. A rejeição usa HTTP 409, mantém a sacola e pede que o cliente revise antes de gerar nova chave. Um retry após criação continua retornando o pedido original. Preserve clientes anteriores, sem retirar o GET até que exista paridade comprovada em produto simples, opções repetidas, marmitaria, pizzaria, cupom, promoção e Pix simulado.

## Capacidade no PG17 local

| Versão e atraso adicionado, 100 tenants / concorrência 50 | Sucesso | RPS | p95 | Esperas de pool expiradas |
| --- | --- | --- | --- | --- |
| Referência, 0 ms, pool 4 | 31/180 | 2,35 | 30,73 s | 166 |
| Referência, 25 ms, pool 4 | 27/180 | 2,26 | 32,02 s | 162 |
| Só inspeção na sessão, 0 ms, pool 4 | 56/180 | 2,59 | 30,41 s | 132 |
| Inspeção e liberação antes dos callbacks, 0 ms, pool 4 | 180/180 | 3,53 | 19,28 s | 0 |
| Mesma correção, 25 ms, pool 4 | 114/180 | 2,41 | 34,19 s | 71 |
| Mesma correção, 25 ms, pool 8 | 180/180 | 6,55 | 12,37 s | 0 |
| Repetição da correção, 25 ms, pool 8 | 179/180 | 5,78 | 15,07 s | 1 |

A série adicional com atraso de 5 ms e pool 4 executou primeiro 1/10/100 e depois 25/50, sem reiniciar entre os estágios. Os resultados de 100 se mantiveram abaixo da meta mesmo com atraso baixo. Escalas de 25 e 50 foram observadas com concorrências diferentes, conforme a matriz.

| Tenants | Concorrência | Sucesso | HTTP 500 | Sem resposta | RPS | p95 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 8 | 24/24 | 0 | 0 | 10,64 | 1,22 s |
| 10 | 24 | 60/60 | 0 | 0 | 12,03 | 3,03 s |
| 25 | 24 | 50/50 | 0 | 0 | 7,51 | 4,71 s |
| 50 | 50 | 81/100 | 19 | 0 | 4,31 | 18,51 s |
| 100 | 50 | 128/180 | 51 | 1 | 3,29 | 30,08 s |

Na série estendida, a base ocupou cerca de 24 MB. O processo que executa API e harness usou 37,58 segundos de CPU no agregado. A métrica de pico RSS também captura dependências e variações do host. Não equivale ao consumo de RAM no Railway.

A 25 ms com pool 4, 1 e 10 tenants passaram com 24/24 e 60/60 depois da correção. Com 100, a saturação persistiu. Pool 8 reduziu as falhas para zero numa execução e uma na repetição. A repetição registrou um HTTP 500 e p95 de 15,07 s. As contagens de espera do pool podem superar o número de requisições que falharam. A métrica histórica de 5xx no harness também agrupava falha do cliente. A nova saída separa HTTP 500, outros 5xx e chamadas sem resposta, além de tempo de CPU total do processo da API e do harness. RSS não é memória cobrável em produção.

## Advisors e FinOps

No Supabase em 05/12/2026, os checks reportaram 90 ocorrências de InitPlan em RLS, quatro pares de índices, 74 FKs sem índice coberto e 110 índices sem uso observado. O check de segurança trouxe um INFO em `koma_internal.transaction_reset_backups`, com RLS e sem política permissiva. Esses resultados são triagem de diagnóstico, sem evidência de vazamento. [InitPlan](https://supabase.com/docs/guides/database/database-linter?lint=0003_auth_rls_initplan) · [Índices duplicados](https://supabase.com/docs/guides/database/database-linter?lint=0009_duplicate_index) · [RLS sem política](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy)

Os pares de `order_conversations`, `saas_billing_setups`, `saas_plan_changes` e `saas_subscriptions` foram confirmados no catálogo. Cada par é B-tree UNIQUE e o `uq_*` sustenta a constraint. Os candidatos `ix_*` não têm constraint ou dependentes catalogados pela consulta e somam 176 KiB. A maior parte das leituras do índice de conversas tem usado o `ix_*`. Um eventual PR precisa medir planos antes e depois em banco descartável, preservar as constraints e ter recriação concorrente do índice como reversão. Não houve alteração de índices e políticas nesta entrega.

O inventário atual confirma KÔMA com uma réplica em `sfo`, Supabase em `us-west-2`, volume sem montagem de 500 MB e ambiente Railway sem alterações pendentes. O backup e os serviços auxiliares continuam tratados pelo contrato de infraestrutura. O conector não forneceu fatura do ciclo, egress faturado ou custo por restaurante. O dado de laboratório é eficiência, não economia financeira da operação contratada.

| Opção | Decisão a partir das medições |
| --- | --- |
| Manter topologia e reduzir trabalho duplicado | Aplicado por código. Acompanhar espera da fila, p95 por rota e taxa de falhas em horários reais. |
| Colocalizar regiões | Medir primeiro o RTT da API ao runtime do Supabase. Uma eventual troca requer ensaio de backup, encaminhamento, réplicas e reversão da região anterior. |
| Supavisor Transaction Mode e pool dedicado | Isolar a DSN de LISTEN em modo de sessão. Homologar RLS transacional, prepared statements do driver, locks, failover e reconexão. A mudança requer autorização específica. |
| Pool 8 em produção | O ensaio a 25 ms é evidência para uma proposta. Somar LISTEN e sobreposição de duas réplicas temporárias excede a referência histórica de 15 slots em Session Mode. Calcular o orçamento atual antes de decidir. |
| Worker separado ou plano maior | Aguardar perfil da ocupação e fatura. Na referência publicada, Railway Hobby parte de US$ 5/mês e Supabase Pro de US$ 25/mês. Usar consumo medido, créditos e custos de RAM/CPU/egress para a proposta, sem inferir a fatura atual. [Railway](https://docs.railway.com/pricing) · [Supabase](https://supabase.com/docs/guides/platform/manage-your-usage/compute) |

## Carregamento, conciliação e rastreabilidade

O orçamento vigente do Caixa foi aprovado. O chunk de entrada ficou em **246.405 bytes** ante o teto de 400 kB. O grafo inicial do Caixa foi de 842.372 para 842.048 bytes brutos na compilação local, com cerca de 265 kB comprimidos e teto de 950 kB. O CSS inicial, fontes, chunks independentes e observabilidade continuam no perfil de navegador. O conjunto de JS inicial exclui CSS, fontes e tráfego de API. As mudanças de peso muito pequenas variam com as variáveis do build e não representam uma otimização de carregamento por si só.

| Journey e tela | LCP local | CLS local | Interação de laboratório | Primeira tela operacional |
| --- | --- | --- | --- | --- |
| Caixa, 390×844 | 1,60 s | 0,000 | 64 ms | 3,41 s |
| Caixa, 1366×768 | 0,30 s | 0,001 | 32 ms | 1,40 s |
| Catálogo, 390×844 | 1,42 s | 0,000 | Sem amostra instrumentável | 1,51 s |
| Catálogo, 1366×768 | 0,45 s | 0,044 | 16 ms | 0,44 s |

Foram três execuções por tela em build de produção servida localmente, cache vazio e perfil de celular com CPU duas vezes mais lenta, atraso de 50 ms e download limitado a 3 Mb/s. A tela operacional foi detectada pela fila do Caixa ou pelo primeiro produto. A duração da interação é uma amostra da Event Timing API, não o INP de campo. Nessas execuções, o catálogo carregou 30 arquivos JS e 4 CSS. O Caixa, incluindo a navegação de teste, carregou 62–67 JS e 7–8 CSS. Fontes e eventos analíticos externos não foram estimados pelo ensaio, que restringiu as origens ao loopback.

A conciliação do Pix passou em duas rodadas com limite padrão de oito tenants, 12 elegíveis e um excluído. O teste confirma rotação e allowlist com o provedor simulado. SSE, polling adaptativo, comando v2, autenticação, revogação e fila de impressão mantêm os gatilhos existentes. A confirmação da via impressa está na Etapa 5.

- **Encerrados no recorte entregue:** C03, C09/D16, E16, E22 (decodificação), P1-3 (duplo GET do preparo), P1-6/OPT-05 (conexões do heartbeat), OPT-07 (preparo), OPT-08 (transferência), P2-3 (justiça do reconciliador confirmada).
- **Revalidados em código/testes:** E02/E07/E09–E15/E18–E21/E25–E27 e o recorte já entregue de OPT-03/06/09. A etapa não reimplementa essas otimizações.
- **Residuais:** B09/P0-4/OPT-04 e E04–E06 para o checkout, E17 para turno expandido, E23/E24 para índices/RLS, E08/OPT-02 para autenticação com RLS, E01/E03/F13/OPT-10 para o limite da topologia atual. C04/L03 precisam de tempos representativos do Garçom. F11/F12 e L05/L07 exigem acesso a dados de consumo e faturas. L04/L06 ficam delimitados pelo recorte de snapshots e pela grade local, sem extrapolar a 500 tenants. OPT-01 permanece administrativo.

## Etapa 5

A homologação física pode começar com operação controlada no Galaxy A17 por USB, rede do estabelecimento, impressão USB/LAN conforme o agente, perda e retorno de rede, virada de turno e RUM. A ampliação comercial exige repetir o benchmark e validar os objetivos de latência e confirmação em volume real. Os resultados de 100 restaurantes no laboratório não autorizam dimensionamento, mudança de faturamento ou configuração em produção.
