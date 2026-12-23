# Core Universal de Impressão

Direção aprovada em 31/08/2026: toda solicitação de impressão deve convergir para
uma única entrada de aplicação. A origem (Garçom, Caixa, Cardápio, SmartPOS,
reimpressão, fechamento e alteração de item) declara somente a intenção; política,
snapshot, documento, destino e `PrintJob` pertencem ao Core de Impressão.

## Invariantes

1. Rotas e adapters não escolhem formatter nem montam texto térmico.
2. `destino_impressao=NENHUM` significa "sem via setorial própria", não
   "o pedido inteiro pode desaparecer".
3. Consumo local pode continuar silencioso quando todos os itens são `NENHUM`.
4. Retirada/delivery sempre produzem ao menos uma via operacional quando o pedido
   entra em produção, inclusive pedidos somente de bebidas. Agendados imprimem
   na chegada, com data e horário locais destacados em cada via; o aceite posterior
   reutiliza a mesma chave de impressão para evitar uma segunda via automática.
5. Reimpressão usa o mesmo modelo lógico da primeira via e acrescenta apenas
   metadado explícito de reimpressão.
6. Alteração/adição de item usa uma via delta: somente o item afetado é renderizado,
   sem transformar a edição em reimpressão do pedido inteiro.
7. O destino da via delta vem da categoria persistida do produto; a borda não
   escolhe `COZINHA`, `BAR` ou outro setor.
8. `PrintJob` continua sendo a fronteira com o Print Agent; o agente não conhece
   regra de pedido, cliente, modalidade ou produto.
9. Migração é Strangler: URLs antigas podem permanecer como aliases, mas devem
   delegar ao Core antes de serem removidas.
10. Todo `backend/app` é protegido por teste de ownership: criação de `PrintJob`,
    enqueue e chamadas de renderer térmico são proibidas fora do namespace do
    Core e das exceções de infraestrutura explicitamente documentadas.

## Fluxo atual

```text
Garçom / Caixa / Cardápio / SmartPOS / Reimpressão / Fechamento / Edição de item
                                      |
                                      v
                                 PrintIntent
                                      |
                                      v
                        PrintingApplicationService
                         (resolve origem + política)
                                      |
              +-----------------------+-----------------------+
              |                       |                       |
              v                       v                       v
      render_canonical_comanda   renderers validados      item_change
       (pedidos operacionais)  (mesa/caixa/despacho)    (via delta)
              |                       |                       |
              +-----------------------+-----------------------+
                                      |
                                      v
                                 PrintJob
                                      |
                                      v
                                Print Agent
```

A entrada HTTP canônica é `POST /impressao`:

```json
{
  "source_type": "pedido",
  "source_id": "l-12345678",
  "action": "reimprimir",
  "table_id": null,
  "values_only": false
}
```

Uma alteração de item usa a mesma entrada sem enviar texto nem impressora:

```json
{
  "source_type": "item",
  "source_id": "i-12345678",
  "action": "alteracao_item",
  "quantity_added": 2
}
```

O cliente não envia texto, preço, destino de impressora ou nome de formatter.
Esses dados são reconstruídos do banco e da configuração do restaurante.

Para reimpressões confirmadas pelo operador no Caixa/Garçom e no histórico,
o cliente envia `Idempotency-Key: print-<UUID v4>`. Cada ação intencional
tem uma chave nova; uma resposta incerta pode ser consultada novamente com a
mesma chave pela mesma tela. O servidor reaproveita os trabalhos já criados
para essa chave, restaurante, pedido/fatia ou documento original, não pelo
intervalo entre cliques. Clientes antigos sem chave preservam a proteção por
conteúdo. A deduplicação automática e o diário local continuam independentes.

Uma falha pode ser tentada novamente na fila usando seu trabalho original.
O operador deve conferir o papel antes de reenviar: o transporte não confirma
que a via saiu fisicamente. A fila recebe um sinal interno após o commit de
entrada, reserva e devolução do lote, sem aumentar o polling do agente.

## Estado atual — 04/09/2026

Os produtores migrados declaram `PrintIntent` e delegam ao
`PrintingApplicationService`. Existe uma única classe pública com esse nome: o
pacote `app.application.printing` reexporta diretamente o orquestrador canônico,
sem wrapper ou segunda implementação. Pedidos remotos são renderizados pelo
modelo canônico de comanda; `PrintItem` e `group_items_by_print_destination`
permanecem como primitivas de domínio para roteamento setorial. Extrato de mesa,
fechamento de caixa e despacho continuam atrás do mesmo serviço de aplicação
usando os renderers já validados para cada documento.

A edição/adição de item também convergiu. `PrintSourceType.ITEM` com
`PrintAction.ITEM_CHANGE` carrega novamente o item persistido, sua comanda,
produto e categoria, renderiza somente a via delta e usa `enqueue_print_job` do
Core. A rota `/comandas/itens/{item_id}` não contém mais texto térmico nem cria
`PrintJob`. O caminho antigo sempre chamava `print_in_background("cozinha", ...)`
depois de apenas testar se o destino não era `NENHUM`; isso podia mandar uma
alteração de item de `BAR` para `COZINHA`. A migração corrige essa divergência e
passa a respeitar o destino real da categoria.

A limpeza pós-migração removeu o antigo `PrintDocumentService`, seus DTOs
`OrderPrintData`/`CommandPrintData`/`DeliveryOrderPrintData` e os formatters de
produção/fechamento/delivery que já não tinham consumidor de produção. Também
foram removidos de `orders_core.py` os helpers antigos que criavam `PrintJob`,
faziam reimpressão fora do Core Universal ou enfileiravam a antiga via delta.

A proteção arquitetural deixou de depender apenas de uma lista fixa de produtores.
O teste de ownership percorre todos os arquivos Python em `backend/app` e falha se
um arquivo novo tentar instanciar `PrintJob`, enfileirar impressão ou chamar os
geradores térmicos diretamente fora do Core. Isso torna a regra executável para
canais futuros, mesmo que quem os implemente não conheça o histórico da migração.

## Exceção de infraestrutura: diagnóstico do Print Agent

`app/routes/print_agents.py` é uma exceção deliberada ao ownership do Core porque
implementa transporte, fila, recuperação e diagnóstico físico. A rota
administrativa `POST /api/print-agents/jobs/inject` pode criar um `PrintJob` com
payload fornecido pelo painel **Imprimir teste** para validar agente, spooler e
impressora sem depender da existência de um pedido.

No Caixa, **Imprimir teste** usa `POST /impressao/teste?agent_id=...`:
duas linhas curtas, sem produto, valor, pedido ou dados de cliente, no agente
conectado deste computador. As duas URLs antigas de teste extremo aceitam
abas ainda em cache, mas geram somente a mesma amostra curta. A etiqueta
não substitui validação física, e a aba confirma apenas o envio à fila.

Essa exceção não é API de negócio. Pedido, mesa, caixa, delivery, item, totem,
marketplace ou qualquer canal futuro não podem usar `/jobs/inject` como atalho;
esses fluxos devem criar `PrintIntent` e passar pelo `PrintingApplicationService`.

## Pareamento, isolamento e migração sem trocar a rota ativa

- A fila PostgreSQL, o destino lógico e a política de quem pode reservar são
  do backend. O agente executa o transporte local, sem escolher regra de
  pedido. Instalações antigas continuam usando os contratos de claim/ACK
  existentes; aparelho secundário só recebe trabalhos destinados a ele,
  mesmo quando o principal está sem sinal. Não há failover automático para o
  computador do suporte. Uma instalação antiga única continua funcionando.
- Modo Suporte auditado consulta o monitor e o simulador do restaurante
  selecionado. Não pareia aparelho operacional nem troca o principal. Essas
  ações ficam com o operador autorizado do próprio restaurante. Um token
  operacional antigo não identifica a finalidade "suporte"; não reutilizar
  esse token para a bancada, nem assumir que um aparelho previamente pareado
  permanece secundário se for a única instalação ativa após desativação.
- A proposta #1018 evolui o endpoint e a política pelo backend, em piloto
  separado, sem ativação global nem migração automática do restaurante 6.
  O caso simples mantém a impressora padrão já configurada; múltiplos
  aparelhos ou destinos são configuração explícita, nunca requisito para
  continuar imprimindo em modo simples.
- Uma troca de consumidor exige duas fases: primeiro, pausar **novos claims**
  do aparelho de origem e confirmar que trabalhos em curso e ACKs locais
  foram conciliados; só depois executar a troca explícita e retomar a fila.
  Se o estado do papel estiver incerto, não devolver o trabalho
  automaticamente à fila: conferir a saída com o operador antes de pedir
  nova via. Aceite pelo spooler não confirma papel; preservar journal,
  credenciais e a rota anterior para reversão.

- **Troca integral de computador (manutenção autorizada em Impressão → Impressoras):** a primeira fase
  é operacional, com parada segura e conferência das filas KÔMA/Windows;
  não há parada remota. A segunda usa `POST /api/print-agents/transfer-primary`
  com o principal esperado e o novo destino pronto no mesmo restaurante.
  A transação desativa a credencial antiga e promove o novo principal, sem
  transferir trabalhos atribuídos ou repetir o que já foi enviado.
  Locks coordenam a transferência com pareamento, troca de papel, heartbeat
  e reserva concorrente. Uma confirmação repetida não altera o resultado.
  O novo pareamento é obrigatório para voltar. Ver [procedimento Windows](../operations/onboarding/windows-printing.md#troca-integral-de-computador-procedimento-de-manutenção).

## Histórico da migração

### Etapa 1 — ponte segura

A primeira etapa criou `PrintIntent`, `PrintingApplicationService` e `POST
/impressao`, preservando contratos existentes. Comprovante de fechamento e
reimpressão ganharam aliases para a entrada universal. A política de pedidos
remotos foi caracterizada para garantir que Retirada/Delivery com itens
`NENHUM` ainda produzam uma via operacional e que itens sem destino não sejam
duplicados entre setores.

Naquela etapa, partes da geração ainda passavam pelo antigo
`PrintDocumentService`. Esse detalhe é histórico e não descreve mais a base
atual; o serviço e seus formatters foram removidos após os consumidores de
produção migrarem para o renderer canônico.

### Etapa 2 — migração dos produtores

Os produtores foram migrados incrementalmente, preservando URL e resposta:

1. criação/aceite de pedido remoto;
2. PDV/SmartPOS;
3. lançamento automático do Garçom;
4. extrato e fechamento de mesa;
5. expedição/motoboy;
6. fechamento de caixa e documentos auxiliares;
7. edição/adição de item com documento delta próprio.

A proteção arquitetural atual varre `backend/app` inteiro. Qualquer novo produtor
que tente criar `PrintJob`, escolher formatter ou chamar os geradores antigos
fora das fronteiras permitidas faz o CI falhar automaticamente.

### Etapa 3 — convergência visual

O modelo canônico de comanda concentra o layout de pedidos operacionais sem criar
um formatter monolítico para documentos semanticamente diferentes. Cabeçalho,
identidade, itens, valores, observações, rodapé e metadados são compostos pelo
Core; extratos financeiros, documentos de despacho e deltas de item preservam
seus contratos específicos quando a semântica é diferente.

## Validação obrigatória

- local somente `NENHUM` -> zero via automática;
- retirada somente `NENHUM` -> uma via operacional;
- retirada mista -> item `NENHUM` aparece em uma única via primária;
- setores diferentes -> itens setoriais continuam indo ao setor correto;
- alteração de item `BAR` -> via delta em `BAR`, nunca forçada para `COZINHA`;
- alteração de item `NENHUM` -> nenhuma via delta;
- quantidade adicionada -> via delta contém apenas o acréscimo informado;
- reimpressão -> mesmo conteúdo lógico da primeira via + `REIMPRESSÃO`;
- URLs antigas preservam status/resposta enquanto forem aliases;
- nenhuma alteração no Print Agent/hardware nesta etapa.

Antes de merge: backend completo, frontend, browser matrix e PostgreSQL conforme
`AGENTS.md`; sem bypass de branch protection e sem testes destrutivos em produção.


## Simulador térmico local

A bancada em `/ferramentas/simulador-impressao` é uma ferramenta interna de engenharia da plataforma,
não uma funcionalidade do restaurante. Ela exige Super Admin + Modo Suporte auditado no tenant alvo
e não cria um segundo sistema de impressão.

Fluxo:

```text
PrintJob persistido (backend, tenant-scoped, somente leitura)
        |
        v
página do simulador
        |
        | localhost 127.0.0.1:17654-17664
        v
Kôma Print Agent
        |
        | build_escpos_payload(..., encoding="cp860")
        v
bytes ESC/POS exatos
        |
        +--> parser visual / trace de comandos
        |
        X    CUPS / Spooler / /dev/usb/lp* NÃO são chamados
```

A ponte local reaproveita a faixa de portas já autorizada pelo CSP para o
pareamento do agente. Ela permanece bindada exclusivamente em
`127.0.0.1` e aceita as origens oficiais do KÔMA e os hosts loopback usados
em desenvolvimento/teste.

A simulação usa o mesmo `build_escpos_payload` dos adapters Linux/Windows.
Por isso, tamanho RAW, encoding CP860, inicialização, feed e corte são
observações do pipeline real. O parser visual reconhece somente os comandos
que o KÔMA emite hoje (fonte A/B, negrito, altura dupla, espaçamento, quebra de
linha e corte). Sequências desconhecidas são exibidas como desconhecidas em
vez de receberem uma interpretação presumida.

### Tempos

A tela pode exibir somente medidas observáveis:

- `agent_render_ms`: `perf_counter_ns` em torno da construção ESC/POS e do
  parser local;
- roundtrip navegador ↔ agente: medido pelo navegador na requisição localhost;
- fila backend → claim: apenas quando o PrintJob real possui
  `created_at` e `claimed_at`.

Não existe estimativa automática de velocidade do motor, avanço físico ou
guilhotina. O agente atual confirma aceitação pelo spooler, não a saída física
do papel; portanto `physical_print_time_ms` permanece `null`.

### Fonte dos dados

`GET /api/print-agents/simulator/sources` lista metadados recentes e
`GET /api/print-agents/simulator/sources/{job_id}` entrega o `payload_text`
exato somente quando a requisição vem de um Modo Suporte auditado da plataforma.
Um admin/gerente/caixa normal do restaurante recebe `403`. Ambas são leituras
tenant-scoped: não reservam, reabrem, reimprimem nem alteram o job. A ferramenta
não é anunciada nem linkada nas configurações operacionais do restaurante.

O campo de edição manual da página é uma entrada técnica. Regras de pedido,
mesa, delivery, preço e roteamento continuam pertencendo ao Core de Impressão;
o frontend não possui formatter térmico próprio.


### Simulação automática em modo sombra

A bancada interna pode ativar uma observação automática do fluxo real de
PrintJobs. Esse modo existe para medir o caminho **criação do PrintJob → wake-up
do agente → leitura do backend → conversão ESC/POS**, sem confundir a medição com
uma impressão física.

O contrato é deliberadamente não autoritativo:

- a ativação começa com um cursor do relógio do backend e ignora backlog anterior;
- o feed do agente é autenticado pelo token tenant-scoped já usado pelo Print Agent;
- cada item observado mantém o `PrintJob` intacto: sem claim, sem `agent_id`,
  sem `claimed_at`, sem `printed_at` e sem mudança de status;
- o daemon reaproveita `simulate_payload` e, portanto, o mesmo
  `build_escpos_payload(..., encoding="cp860")` da impressão real;
- nenhum adapter físico, CUPS, Spooler ou `/dev/usb/lp*` é chamado;
- a bancada mostra separadamente latência observada no servidor, roundtrip do
  feed e tempo de renderização; um valor agregado é identificado apenas como
  limite superior conservador, nunca como tempo físico.

O modo sombra é opt-in e local. Reiniciar o agente o deixa desligado novamente.
A fila PostgreSQL continua sendo a única autoridade da impressão física.

## Android 1.4.3: indisponibilidade e envio incerto (HF09 / #1720)

O limite legado do servidor permanece em três falhas. O Android distingue duas
situações sem inferir papel impresso de um ACK:

- Falha de conexão antes de qualquer escrita: devolve o mesmo job por
  `release-batch`, sem consumir tentativa. O serviço aguarda 15, 30 e até 60 s
  entre ciclos Bluetooth; sinais de fila não antecipam esse prazo. Os três
  métodos de abertura do socket continuam limitados ao mesmo ciclo.
- A partir da primeira escrita: persiste `ENVIO_INCERTO` antes de tocar no
  `OutputStream`. Uma exceção não abre outro socket nem repete o payload.
  `/fail` com `failure_kind=transport_uncertain` retém o job como `failed` já
  na primeira falha. O campo é opcional; agentes instalados preservam o contrato
  legado. Reinício ou retry administrativo do mesmo job não apaga a incerteza,
  não reenvia bytes e não gera ACK de impressão. O operador confere o papel e,
  se necessário, solicita uma reimpressão explícita identificada, com nova chave.

Sucesso de transporte continua sendo gravado como `ENVIADO_TRANSPORTE`, seguido
pela reconciliação do ACK sem reenvio. A verificação física continua separada.
Os testes de regressão incluem escrita parcial, reinício do diário, cinco ciclos
sem conexão, retomada e replay sem segunda transmissão. A campanha física é
registrada na matriz da Etapa 5; build verde não substitui confirmação em papel.

Rollback: o backend pode voltar ao contrato anterior sem apagar fila ou diário.
Não instalar APK anterior sobre um diário com `ENVIO_INCERTO`: versões antigas
não conhecem esse estágio. Pausar o agente, preservar os arquivos e conferir os
trabalhos incertos antes de qualquer recuperação assistida. Não alterar o app
operacional do fundador como parte da bancada QA.

## Validação de entrega no Android

A jornada tem quatro marcos independentes: APK baixado, instalado pelo
Android, aplicativo vinculado à loja e impressora apta ao envio. A confirmação
do primeiro não prova os demais. Em caso de atualização, conferir pacote,
assinatura e `versionCode` antes de instruir qualquer reinstalação; nunca
desinstalar o aplicativo operacional para contornar uma recusa do Android.
No Chrome, o fim do download não abre o instalador automaticamente: o operador
precisa abrir o arquivo e seguir a confirmação do sistema. Gestos explícitos
para abrir o app instalado preservam o fallback quando o navegador não entrega
o vínculo.

Para validar a experiência, conferir em ambiente isolado uma instalação limpa,
a tentativa de abrir um APK anterior a uma versão já instalada, vínculo da loja
no aplicativo, Bluetooth sem pareamento, impressora pareada disponível para
tentativa e entrega confirmada pelo transporte. A evidência do papel é separada.
Imprimir no máximo uma via curta de teste físico se autorizada. Checar a fila
de falhas e o caminho do suporte em modo de leitura, sem reinviar via incerta
nem alterar o roteamento dos setores.

A falha fica acionável por até seis horas desde a criação do trabalho,
padrão do limite operacional da fila. Depois, aparece como arquivada no
histórico disponível e não pode ser reenviada pela fila. Os metadados seguem
a retenção técnica já existente. Resultado de transporte incerto nunca gera
um novo envio automático.
