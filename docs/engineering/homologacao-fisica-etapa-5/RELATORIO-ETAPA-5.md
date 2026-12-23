# Estado vigente da Etapa 5

HF21 corrigido e publicado. Matriz acumulada: **6 IDs aprovados em bancada funcional, 1 reprovado (HF09) e 21 pendentes**. Veja o [relatório da continuação](RELATORIO-CONTINUACAO-HF21.md) e a [matriz atual](MATRIZ-HF01-HF28.md). Abaixo está a sessão anterior preservada como histórico; seus estados não são os mais recentes.

---

# Etapa 5 — sessão física instrumentada

Atualização: 2026-12-05T16:56:12-03:00.

**Execução parcial:1 ID aprovado no critério funcional de bancada (HF28),1 reprovado (HF21),26 pendentes. A Etapa 5 permanece aberta e a Etapa 6 não foi liberada.** A impressão direta58 mm possui aprovação própria, sem fechar HF08 inteiro.

## Ambiente e versões

Galaxy A17 5G SM-A176B, Android 16, Chrome 158.0.8127.107 confirmado por CDP,384×725 CSS px no catálogo e DPR 2.8125; tela física1080×2340, densidade 450. USB autorizado selecionado explicitamente a cada comando de teste/instalação; nenhum emulador ou Android por Wi-Fi.

Código congelado em `4029320e676e239dffb4f0b018085341b30eb27e`, diferente da referência recebida `f69285de`. Download de snapshot em diretório próprio; clone histórico preservado com arquivos não rastreados. Build frontend concluído; campanhas de carregamento e reteste final executadas no build compilado. Pilotos iniciais usaram Vite de desenvolvimento, identificados nas evidências.

Leitura sem escrita de produção: frontend `4029320e676e`, API `14b8504085b2`. CI atual em `ci-main.json`: checks executados com sucesso e um job de atividade recente skipped; isso não é prova física. [Commit](https://github.com/Georlan/sistema-gourmet-bistro/commit/4029320e676e239dffb4f0b018085341b30eb27e).

API FastAPI real e PostgreSQL 17 descartável em Docker, portas apenas loopback. Migrações canônicas aplicadas. Runtime `etapa5_runtime` membro de `koma_app`, sem SUPERUSER/BYPASSRLS, RLS forçada nas tabelas verificadas. Tenants sintéticos 2001/2002; o ID 1 da base resulta das migrações, não foi usado nos cenários. Banco, role e tokens exclusivamente locais. Nenhum acesso a credenciais de produção; nenhum pedido ou impressão no ID 6.

Desktop Commander confirmou dispositivo online na conta acessível. GitHub respondeu. MCP KÔMA pediu reautenticação. Railway/Supabase/PostHog/Cloudflare como conectores não foram presumidos acessíveis nem usados para alegar telemetria produtiva.

## Resultados

**HF28:** corrida entre GET e POST,35+40→37+38 mantendo R$75. Android mostrou revisão após409; contadores comerciais do PG17 permaneceram iguais. Contato e sacola preservados; revisão explícita,201 com preços37/38. No reteste final, o executor descartou a resposta 201 e a UI ofereceu Tentar novamente. A mesma chave recuperou a mesma comanda; replay adicional preservou os contadores. Caixa no Galaxy e SQL corroboram o pedido único. O proxy `route.fetch` fez as escritas no backend local e injetou a falha de resposta; não é teste de perda de rede móvel. Material em `hf28/`, `pedido-replay-unico.json` e `caixa-evidencia.json`.

**HF18, piloto n 1:** dois itens em um PUT 200,1 evento `tables_updated`,1 GET da projeção de pedidos. HTTP PUT45,391ms; comandoCDP→card confirmado326ms. Banco confirmou lançamento e ambos os itens prontos, conta aberta e nenhum valor recebido. Observação de outros terminais, KDS e Garçom continua pendente.

**HF21:** foco inicial interno, Escape fechou e foco voltou ao acionador. Botão fechar 44×40px falhou no critério 44×44. Proposta focal no registro de pendências; não houve alteração do código de produto.

**Impressão:** compilado e instalado app QA separado `br.com.koma.print.app.qa`, versão de código1.4.2(7), origem4029320e com apenas pacote/rótulo de isolamento. Gradle9.3.1 e Java17; falhas prévias de dependências/Gradle preservadas. Um toque enviou página direta à KA-1445,58 mm/32 col. Fundador confirmou uma via visualmente correta. App QA sem vínculo/automático pausado; pacote operacional1.1.0 preservado. Manifesto oficial1.4.2 tem assinatura verificada, mas o APK QA de debug não é o oficial assinado. Ver `CONFIRMACAO-PAPEL.md`.

## Métricas locais

| Condição | Sucessos/tentativas | Mediana comando→catálogo | p95 exploratório | IQR | Mín–máx |
|---|---|---|---|---|---|
| Cache desabilitado no alvoCDP |29/30|905ms|996.4ms|56.0ms|806–1026ms|
| Cache aquecido |30/30|892.0ms|1067.25ms|82.75ms|683–1229ms|

Falha 1/30 em cache desabilitado: interrupção do servidor da bancada; preservada, sem atribuição causal ao produto. Estatísticas temporais usam somente sucessos e expõem o denominador. Percentis e quartis com interpolação linear no índice(n−1)×p. Amostra insuficiente para cauda de produção. Cache desabilitado por alvo não equivale a limpeza global nem cold-start do aparelho; cache pessoal não foi apagado.

Coleta de LCP/CLS observados 500ms após o produto ficar visível; CLS 0 na janela das 59 tentativas bem-sucedidas, sem extrapolação para a jornada completa. Catálogo sintético de 6 produtos, sem carga/RTT representativos. Recurso e GET contados pelo Resource Timing; GET de sessão e catálogo estão separados dos comandos de checkout. Sem Event Timing de campo ou INP alegado. Não há comparação causal com as Etapas 1–4.1.

Tempos de ação e navegação medem comandosCDP/Playwright e relógio do executor, incluindo automação; não são toques humanos. HTTP foi observado pelo Chrome; onde POST foi interceptado, o tempo inclui o proxy e instrumentação. Correlação por `x-request-id`, logs e SQL locais. Telemetria produtiva e RTT API→DB não foram coletados.

## Entregáveis e limites

`MATRIZ-HF01-HF28.md`, `METRICAS-BRUTAS.csv`, `RESUMO-METRICAS.csv`, `PENDENCIAS-E-RETESTES.md`, `REGISTRO-HF-ATUALIZADO.md`, imagens e JSONs sanitizados. Arquivos originais e contratos fixados em `fontes/`. Índices dos cincoZIPs históricos verificados; conteúdo integral não examinado, conforme `inventario-fontes.json`.

RT02–RT05 seguem abertos. GET pré-envio preservado e clientes legados não recebem garantia v1 por inferência. Nenhuma alteração de infraestrutura, cobrança, estorno, fiscal ou carga em produção. Nenhuma pontuação do Guia Vivo alterada.


## Encerramento da bancada

As abas QA, encaminhamentos USB e serviços locais foram encerrados. O contêiner descartável foi removido após exportação privada para retomada. O app QA isolado foi desinstalado; o pacote operacional permaneceu instalado em 1.1.0, sem reconfiguração. Nenhum serviço de teste foi criado na nuvem.
