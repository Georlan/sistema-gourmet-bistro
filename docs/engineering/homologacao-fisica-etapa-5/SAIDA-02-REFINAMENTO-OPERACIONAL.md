# KÔMA — saída 02 para revisão externa — 06/12/2026

## Erros encontrados e corrigidos

1. **Confirmação padrão do navegador ao cancelar item.** A apresentação chamava `window.confirm`. O dono da jornada agora abre confirmação própria do KÔMA com produto, consequência, desistência, foco contido, Escape e retorno ao acionador. Desistir não envia PUT. [PR #1732](https://github.com/Georlan/sistema-gourmet-bistro/pull/1732), integrado e publicado em `0abe8bb3f3f318c08719c884ea50f2c408b3c808`; smoke GET/OPTIONS passou. Red/green, lint, unitários, build e98 E2E; Galaxy USB e KDS desktop local.

2. **Reconciliação completa repetida após o próprio cancelamento.** ACK e WS disparavam GET da mesma projeção. Correlação opcional, registrada antes de enviar, deixa a reconciliação com o comando e preserva eventos de outros operadores, legados, simultâneos e recursos financeiros. Memória limitada, sem novo timer, polling ou retry. [PR #1733](https://github.com/Georlan/sistema-gourmet-bistro/pull/1733), integrado e frontend/backend publicados em `e5595ba171f124f2635412da43749d28e53c2308`; smoke passou. Gate:92 backend,104 E2E, lint/unitários/build. Galaxy+KDS: n30 antes e n30 depois; GETs completos **60→30**, todos os60 cancelamentos refletidos no outro terminal e último item protegido.

3. **Identidade da mesa relida por alteração irrelevante do array.** O efeito dependia da referência de `orders`. Agora depende de Comandas/Lançamentos, mesa e sessão, mantendo a fonte original dos números persistidos. [PR #1734](https://github.com/Georlan/sistema-gourmet-bistro/pull/1734), integrado; publicação frontend confirmada em `682c6f7f1290d2a033c5545279d58735ddc25e2f`, backend permanece `e5595ba171f124f2635412da43749d28e53c2308`. Gate:92 backend,106 E2E e lint/unitários/build. Mais30 cancelamentos:30 GETs completos e **zero leitura de família**, contra60 leituras de família na condição anterior. Novo pedido113-C, com a mesa aberta, exigiu uma leitura de família e apareceu no Galaxy e KDS sem recarga.

4. **Avisos padrão no cadastro/ajuste de ingrediente e fechar pequeno.** Reproduzido alerta nativo “Preencha os campos obrigatórios!” sem escrever. Fechar media26×26 no desktop; primeira correção ainda media44×40 no Galaxy por regra global mobile fora das camadas de utilitários. Correção focal validada no Galaxy:9 alertas do fluxo usam aviso existente do Caixa; falhas mantêm formulário; mensagens estruturadas da API recebem fallback textual; validação HTML é preservada sem popup e os três fechamentos têm nome acessível e mínimo44×44 explícito. Reteste final mediu44×44, completou cadastro e ajuste real de2kg, tratou422 controlado com rascunho preservado e terminou sem popup. [PR #1736](https://github.com/Georlan/sistema-gourmet-bistro/pull/1736): gates locais verdes (lint/unitários/build e16 E2E); integrado e frontend publicado em `c919be204e7d70205f1af4ce12851b20998ceccd`, backend preservado em `e5595ba171f124f2635412da43749d28e53c2308`; CI final e smoke GET/OPTIONS verdes.

## Contagens físicas e métricas

| Condição | Cancelamentos | GET pedidos | GET família durante os cancelamentos |
|---|---:|---:|---:|
| Confirmação própria, antes da correlação |30|60|88|
| Com correlação ACK/WS |30|30|60|
| Com invalidação por composição |30|30|0|

São90 cancelamentos instrumentados adicionais, no mesmo Galaxy USB e KDS desktop, com cargos persistidos distintos e dados locais. Não são testes em restaurante real ou homologação de produção. Os90 resultados foram adicionados às métricas preservando os bytes anteriores; contagens próprias em `refinamento-02/LEITURAS-POR-CANCELAMENTO.csv` e `LEITURAS-IDENTIDADE.csv`.

Headers, início da requisição, DOM e próximo frame foram registrados. A terceira condição também rastreia consumo/JSON nas respostas clonadas:30 leituras, mediana2,1ms, **incluindo leitura do corpo**, sem equivaler a CPU pura. Latências são exploratórias: dados e carga local mudaram durante a campanha e alguns gates executavam simultaneamente. CPU/commit React permanecem não isolados; não anunciar ganho causal de latência, RTT, LCP ou INP.

## Limites e ocorrências de instrumentação

- Primeiro piloto desktop usou `view=kds`, rota incorreta; abriu a página pública. Foi separado e não usado como prova de sincronização. Os retestes usam `view=caixa`, cargo cozinha e verificam o card antes/depois.
- Navegação do Chrome em aba de fundo travou antes de qualquer cancelamento; aba QA foi trazida ao primeiro plano e a condição repetida.
- A primeira extensão do terceiro ensaio exigiu `display_number` opcional no POST e parou após os30 cancelamentos já concluídos. A fonte persistida continha113-B. Repetição focal criou113-C distinto e aprovou a atualização em ambos os terminais. Não classificado como defeito do produto.
- A saída tardia do antigo104 permanece observação anterior sem causa determinada. Não foi reinterpretada nem reproduzida nesta campanha.
- Impressão QA permaneceu parada; nenhuma nova via física, atualização do APK operacional, cobrança real ou escrita em tenants reais, especialmente6.

## Pendências para a próxima revisão

- Migrar por jornada os demais avisos nativos: inventário inicial após #1732 tinha47 chamadas/22 arquivos. O fluxo de ingredientes remove9 chamadas; os demais requerem tratamento e reteste próprios, incluindo decisões destrutivas de impressão, catálogo e fornecedores.
- Investigar destinos de notificações e CTAs que levem a configuração genérica: a correção de janelas nativas não prova revisão completa de todos os destinos.
- Isolar CPU/commit React, aumentar catálogo representativo, seguir concorrência entre módulos, redes representativas, ergonomia humana, PWA e turno prolongado.
- Matriz permanece10 aprovados funcionais de bancada e18 pendentes. RT02–RT05 separados; Etapa6 não liberada. Conferências antigas de papel e equipamentos ausentes não foram presumidas aprovadas.

Evidências novas em `outputs/refinamento-02/`; anteriores preservadas. A bancada usa volume local persistente, substituindo o antigo laboratório tmpfs interrompido, com dump privado histórico como fixture. Nenhum segredo deve integrar o pacote público de evidências.

## Destinos de avisos

O destino `koma-open=orders` foi exercitado no Galaxy, partindo do Estoque: abriu Vendas/Pedidos, consumiu o parâmetro e não enviou escrita. Não prova entrega de push pelo Android. A inspeção complementar de rotas está em `refinamento-02/DESTINOS-AVISOS-INSPECAO.md`. Confirmações nativas migradas não provam correção de todos os CTAs. Push de equipe encaminha para pedidos; suporte e opções têm donos próprios. A notificação permanente do Android Print abreMainActivity; Bluetooth/bateria usam atalhos explícitos do sistema. O agente QA não foi reativado e os trabalhos locais acumulados não foram enviados ao papel.

## Continuidade registrada

[Issue #1737 — avisos restantes e destinos](https://github.com/Georlan/sistema-gourmet-bistro/issues/1737), aberta com prioridades e critérios de aceite. Restam38 chamadas em19 arquivos. O aplicativo operacional foi reconferido:1.1.0/code2. QA Print está parado e nenhuma das filas sintéticas desta rodada foi enviada ao papel. HEAD remoto consultado ao fechamento dos quatro ciclos: `c919be204e7d70205f1af4ce12851b20998ceccd`. Não presumir que continuará sendo HEAD.
