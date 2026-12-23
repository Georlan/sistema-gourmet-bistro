# Saída01 —06/12/2026

Estado vigente:10 aprovados de bancada funcional,18 pendentes. HF09 corrigido; HF17/HF18/HF19 avançaram com jornadas completas. Novo bug de rótulo HF20 corrigido e publicado. Papéis de jornadas/reimpressão ainda aguardam conferência específica.

Fonte vigente: `SAIDA-01-ERROS-E-CORRECOES.md` e matriz atual. RT02–RT05 preservados; Etapa6 bloqueada.

---

Histórico anterior, preservado:

# Registro acumulativo — original preservado

KÔMA — Registro acumulativo de homologação física
Atualização: 05/12/2026 — Etapas 1–4.1 integradas; homologação de campo pendente; RT01 corrigido para revisão v1; RT02–RT05 abertos.
Referência: Etapa 1 c8e9305b24d4, PRs #1683–#1686 e #1688; Etapa 2 fc645bc71055, PRs #1690–#1692; API publicada informada c331418783dc. Etapa 3: #1697–#1700; API publicada informada c106846f, frontend 7e6c5a2f. Etapa 4: #1701–#1704 e #1706; publicação informada de API e frontend em c0d1733066f4, CI e smoke confirmados no GitHub. Etapa 4.1: #1713 (API 0cb2582f7c4a200ee756e2fcaa928d3766859e64) e #1714 (frontend e main f69285dee33d28bcd4ea16397b2ebf435dbe9452). Merge e Main Push Safety Gate confirmados no GitHub; publicação informada pelo executor. APK Android oficial 1.4.2 identificado na auditoria anterior (#1603); confirmar versão vigente antes de testar.

Este registro separa implementação, publicação e homologação física. Nenhum item pendente é considerado defeito confirmado apenas por falta de teste. Acrescentar novos itens a cada etapa, preservando evidências anteriores.
ID	Origem	Verificação física / de campo	Estado	Critério de aceite
HF01	Etapa 1 / C04, L01	Lançar pedido pelo Garçom em Android real	Pendente	Identidade, itens e saldo corretos; medir toque→feedback, HTTP e confirmação
HF02	Etapa 1 / C03, C09	Transferência total/parcial e mesclagem em celular real	Pendente	Destino correto, itens e valores preservados; medir feedback e reconciliação
HF03	Etapa 1 / C11, C18	Cancelar item em celular real	Pendente	Confirmação adequada, retorno correto, nenhuma perda financeira; repetir amostras (laboratório 791→803 ms)
HF04	Etapa 1 / C05–C08	Histórico em turno real atravessando meia-noite	Pendente	Pedido anterior à meia-noite permanece no turno; filtro por data disponível
HF05	Etapa 1 / C10, L01	Perda e retorno de conexão em operação autorizada	Pendente	Reconciliação sem duplicações ou perda de dados; medir recuperação
HF06	Etapa 1 / C12–C13	Servir dois itens do mesmo lançamento pelo celular	Pendente	Uma ação, um comando, serviço individual disponível e conta preservada
HF07	Etapa 2 / L02, B01–B25	Jornada completa de Cardápio Digital no Android físico; iOS em aparelho disponível	Pendente	Montagem, sugestão configurável, retorno à sacola, rascunho, retirada e delivery; repetir contagem de toques e latência com rede representativa. Referência local: 8→7 toques com sacola montada, 15→14 ações no percurso mobile
HF08	Etapa 5 / E11–E13	APK oficial Print Android, vinculação e impressão Bluetooth	Pendente de novas capacidades	Papel legível, largura 58/80 mm conforme hardware disponível, primeira via única e reimpressão identificada
HF09	Etapa 5 / B12	Impressão com tela bloqueada, alternância de apps e reconexão Bluetooth	Pendente	Fila recuperada; nenhum pedido perdido ou impresso em duplicidade
HF10	Etapa 5	Instalação/atualização e impressão física Windows	Pendente	Spooler, agente principal, reinício e impressão real sem duplicação; exige computador e impressora compatíveis
HF11	Etapa 5 / G09–G10	SmartPOS PagBank PlugPag em terminal real	Pendente	Transação autorizada, recuperação, vínculo com pedido e conciliação; sem cobrança real sem autorização
HF12	Etapa 5 / G07–G09	PagBank: webhook, confirmação, estorno e extrato	Pendente de homologação externa	Quitação única, aceite conforme configuração, conciliação e estorno conforme suporte disponível; usar sandbox quando possível
HF13	Etapa 2 / B07–B08, B23, B25	Revisão do total e clareza dos pagamentos no celular real	Pendente	Total junto ao envio, distinguir Pix antecipado/manual/automático conforme oferta, pedido recebido, quitação e aceite. Testar retorno do app do banco somente em ambiente e pagamento autorizados; confirmar aceite manual/automático sem duplicação
HF14	Etapa 2 / B04, B09	Revisão da sacola quando o catálogo muda	Pendente de verificação de campo controlada	Em tenant QA, preço/total alterado deve solicitar revisão sem pedido indevido, estoque baixado, impressão ou cobrança; manter GET para drift anterior à consulta. A corrida de mudanças por linha com total constante ENTRE GET e POST foi corrigida na Etapa 4.1 para clientes v1 (#1713/#1714); verificar em HF28. Clientes legados conservam a proteção de total quando enviado; não declarar paridade legada nem homologação física. Verificar recuperação e retry idempotente; reproduzir corridas em laboratório, não em produção real
HF15	Etapa 2 / B10–B22, K09	Ergonomia mobile, barra inferior, categorias, teclado, tema e rolagem	Pendente	Confirmar ausência de obstrução, acesso ao CTA/últimos itens, toque funcional na barra, safe area, retorno, contraste e fluidez; testar claro/escuro. Asserção antiga de CSS falha na referência original, teste funcional de toque passou; não tratar como regressão confirmada
HF16	Etapa 2 / B21, B09, Hydrogen OPT-07	Retorno à aba, atualização e recuperação em Wi-Fi e rede móvel	Pendente	Com socket ativo e retorno em <10 s, não emitir GET extra; expiração, reconexão e eventos atualizam catálogo; medir HTTP, feedback, confirmação e erros. Não confundir GET de retomada com GET pré-envio, que permanece
HF17	Etapa 2 / L02, B25	Conferência integrada Cardápio → Caixa → estoque e KDS	Pendente	Pedido recebido uma única vez, valor revisado, estoque e aceite coerentes; pagamento e preparo independentes; executar com dados de QA autorizados
HF18	Etapa 3 / D05–D06, C14	Marcar dois itens prontos no Salão e conferir KDS/Garçom em aparelhos reais	Pendente	Um PUT e um evento de atualização por lote; card avança após confirmação; lançamento irmão e itens em preparo permanecem corretos; medir GETs, HTTP e retorno visual. Baseline local: 2→1 PUT, 2→1 evento, 9–10→4 GETs, HTTP 301→126 ms, mudança visual 152→229 ms
HF19	Etapa 3 / A11, D07, D18, D21–D22, G12	Retirada/Delivery pagos: confirmar preparo, despacho e entrega	Pendente	Retirada em preparo e Delivery sem despacho não finalizam (409); saldo pago preservado e comanda aberta. Retirada pronta e entrega confirmada após despacho concluem corretamente. Testes de bloqueio e retry em tenant QA, sem pedidos reais indevidos
HF20	Etapa 3 / D02–D03, G01–G03, G11	Recebimento integral, parcial, por item, misto, taxa e troco no Caixa	Pendente	Valor e saldo correspondem aos registros persistidos, seleção parcial não vira quitação integral; Pix declarado não equivale a recebido; nenhuma duplicação; conferir recibos/vias físicas
HF21	Etapa 3 / D19–D20, P2-1	Ergonomia do diálogo de recebimento em celular e desktop reais	Pendente	Paleta e contraste corretos, foco, Escape fora do processamento, retorno ao controle de origem, botão de fechar de 44 px; nenhuma baixa por interação de navegação
HF22	Etapa 3 / D16, OPT-07, C10	Caixa: retorno à aba, WebSocket, reconexão e leituras após mutações	Pendente	Sem dados perdidos, card prematuro ou pagamento duplicado; último estado válido e recuperação coerente; contar GETs e eventos, medir com rede representativa. Etapa 4 #1701: GET da projeção de pedidos 2→1 após preparo do Salão; 2–3 GETs totais na janela medida. Confirmar no campo, inclusive evento próprio antes/depois do ACK, outro terminal e fallback; não extrapolar para outras mutações
HF23	Etapa 3 / D14, C13, OPT-08	Ciclo completo Mesa/Balcão/Retirada/Delivery e comparação de turnos	Pendente	Conferir contagem de intervenções, estados de preparo/serviço/entrega, fechamento, histórico por turno, operador, valores e vias em papel; virada de turno vinculada a HF04, sem repetir ensaio desnecessariamente
HF24	Etapa 4 / P1-4, OPT-08, E16	Transferência parcial em lote em PG17 e rede real	Pendente de campo	Repetir HF02 com tamanhos representativos e ambiente QA; 1–40 itens passaram em bancada com 24 SELECTs, 2 UPDATEs, 4 INSERTs no contador de chamadas ao driver e 1 commit; replay 12 SELECTs e zero commits. Conferir identidade, saldo, origem/destino e medir tempos. Não usar carga em produção
HF25	Etapa 4 / P1-6, OPT-05	Heartbeat, presença e fila dos agentes em operação física	Pendente	Em HF08–HF10, conferir presença, impressão, reconexão, last_error, reenvio e volume em repouso; nenhuma duplicação ou perda de via. Não confundir melhoria do pool em laboratório com entrega em papel
HF26	Etapa 4 / E19–E21, E25–E27, L03	Carregamento real do catálogo e Caixa no Galaxy A17	Pendente	Medir cache frio/quente, LCP/CLS, interações e tempo até tela operacional; registrar rede, número de amostras, versão, erros e percentis quando suficientes. Event Timing de bancada não equivale a INP de campo
HF27	Etapa 4 / E01/E03, F13, L03	Latência e ocupação em operação representativa	Pendente	Correlacionar HTTP, espera do pool, p95 por rota, erros e recuperação em operação controlada; obter RTT API→DB se autorizado. Não inferir capacidade de 100 lojas nem executar teste de carga em produção; benchmark de escala é separado
HF28	Etapa 4.1 / RT01, B09, Argon P0-4/P1-2, Hydrogen OPT-04	Revisão transacional v1 no Android físico	Pendente	Em bancada isolada PG17, usar duas linhas de R$ 35 e R$ 40, alterar para R$ 37 e R$ 38 após GET e antes do POST; confirmar 409, ausência de pedido/cobrança/estoque/impressão, contato e sacola preservados, revisão explícita e novo envio. Confirmar pedido único no Caixa e replay com a mesma chave após perda de resposta; manter GET. Não provocar corrida em restaurante real.


Referências locais da Etapa 2 (não são resultados de campo)
- Guia Vivo: https://github.com/Georlan/sistema-gourmet-bistro/blob/fc645bc71055e8c5e73d9f080dd96bdbca35495d/docs/architecture/GUIA_VIVO_EVOLUCAO_KOMA_B0_B13.md
- PRs: https://github.com/Georlan/sistema-gourmet-bistro/pull/1690 ; https://github.com/Georlan/sistema-gourmet-bistro/pull/1691 ; https://github.com/Georlan/sistema-gourmet-bistro/pull/1692
- 9 requisições à API (mediana mantida), 15 SQLs no catálogo, 37 SQLs no POST presencial (3 transações, 2 commits), 5 no status. Feedback mediano 30→32 ms; confirmação 1.038→706 ms em amostra local. Não extrapolar nem atribuir causalidade sem ensaio controlado.
- Evidências informadas pelo executor: /home/testuser/Documents/Codex/2026-12-05/opera-o-encerramento-k-ma-etapa/outputs/etapa-2/evidencias.html e outputs/koma-etapa-2-evidencias.zip. Pacote não examinado integralmente nesta atualização.
Referências locais da Etapa 3 (não são resultados de campo)
- Guia Vivo: https://github.com/Georlan/sistema-gourmet-bistro/blob/7e6c5a2fffee3807b695c6ca0fe97fe07211225a/docs/architecture/GUIA_VIVO_EVOLUCAO_KOMA_B0_B13.md
- Matriz técnica: https://github.com/Georlan/sistema-gourmet-bistro/blob/7e6c5a2fffee3807b695c6ca0fe97fe07211225a/docs/engineering/encerramento-caixa-etapa-3.md
- PRs #1697, #1698, #1699 e #1700 confirmados mergeados. 151 testes backend e 44 cenários browser informados pelo executor. Smoke de produção informado em leitura: https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/47542987274.
- A ação de marcar dois itens prontos continua com um toque. Mudança visual deliberadamente aguarda confirmação do servidor. Não tratar o maior tempo até mudança do card como motivo para voltar a confirmar antes do servidor.
- Evidências locais informadas: outputs/etapa-3/matriz-e-causas.md e outputs/KOMA-Etapa-3-evidencias.zip sob /home/testuser/Documents/Codex/2026-12-05/opera-o-encerramento-k-ma-etapa/. Pacote não examinado integralmente nesta atualização.
Referências locais da Etapa 4 (não são resultados de campo)
- Matriz técnica: https://github.com/Georlan/sistema-gourmet-bistro/blob/c0d1733066f40f13bf456cac818b92aba561276a/docs/engineering/encerramento-performance-etapa-4.md
- PRs #1701, #1702, #1703, #1704 e #1706 confirmados mergeados. Main Push Safety Gate https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/47546432437 e smoke https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/47546432393 confirmados como sucesso em c0d1733066f4.
- Benchmark PG17 local, 100 tenants / concorrência 50 / 180 requisições: pool 4, 0 ms adicionais, 31→180 sucessos, p95 30,73→19,28 s; pool 4, 25 ms adicionais, 27→114 sucessos, p95 32,02→34,19 s; pool 8, 25 ms adicionais, 180/180 e 179/180, p95 12,37 e 15,07 s. Atraso injetado por instrução e commit não é RTT real medido. Pool de produção inalterado. Não homologar escala de 100 restaurantes com base nessas amostras.
- Busca de imagem sem referência em 10.600 produtos sintéticos: 18,0–18,4 s → 141–178 ms; preservação de galeria e escapes testada. Orçamento de chunk de entrada Caixa: 246.405 bytes (teto 400 kB); grafo inicial 842.048 bytes brutos (teto 950 kB). Reconciliador testado com 12 elegíveis, limite 8 por rodada.
- Evidências informadas: /home/testuser/Documents/Codex/2026-12-05/opera-o-encerramento-k-ma-etapa/outputs/KOMA-Etapa-4-evidencias.zip. ZIP não examinado integralmente nesta atualização.
Referências locais da Etapa 4.1 (não são resultados de campo)
- PRs confirmados mergeados: https://github.com/Georlan/sistema-gourmet-bistro/pull/1713 e https://github.com/Georlan/sistema-gourmet-bistro/pull/1714. Main Push Safety Gate confirmado em f69285de: https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/47549770600.
- PostgreSQL 17 com RLS: corrida de preços com total constante passa de 201 para 409 para revisão v1; relatório informa oito perfis de tela, replay idempotente, concorrência Pix simulada e recuperação de timeout. POST de duas linhas: 29→28 SELECTs, dois commits, +461 bytes no corpo. Não comparar diretamente com contadores de outras fixtures.
- Guia Vivo: https://github.com/Georlan/sistema-gourmet-bistro/blob/f69285dee33d28bcd4ea16397b2ebf435dbe9452/docs/architecture/GUIA_VIVO_EVOLUCAO_KOMA_B0_B13.md
- Relatório e pacote informados: /home/testuser/Documents/Codex/2026-12-05/opera-o-encerramento-k-ma-etapa/outputs/etapa-4.1/01-RESUMO.md e outputs/KOMA-Etapa-4.1-evidencias.zip. ZIP não examinado integralmente.
Prontidão USB em 05/12/2026
- Desktop Commander online; ADB /usr/bin/adb, versão 1.0.41 / Platform Tools 34.0.4-debian confirmado diretamente. adb devices -l retornou lista vazia: nenhum Android detectado nesta checagem.
- Roteiro local consultado: outputs/etapa-4.1/08-ROTEIRO-HOMOLOGACAO-FISICA.md. Preflight indicado: /home/testuser/.cache/komi-qa-build/require-komi-usb.sh. Verificar sua validade e selecionar dispositivo autorizado antes de qualquer comando de teste.
- Conectar Galaxy A17 5G com cabo de dados, desbloquear e autorizar depuração USB. Registrar versão/modelo, viewport real, Chrome, SHA e rede. Distinguir teste isolado via ADB reverse de Wi-Fi/rede móvel. Não iniciar testes com efeitos sem ambiente QA comprovado.
- Campanhas: A Garçom (HF01–HF06/HF24); B Cardápio (HF07/HF13–HF17/HF28); C Caixa/KDS (HF18–HF23); D rede/performance (HF05/HF16/HF22/HF26/HF27); E equipamentos (HF08–HF12/HF25); F turno (HF04/HF23). IDs compartilhados podem ser atendidos pelo mesmo ensaio. Impressoras, SmartPOS, iOS e virada de turno dependem de condições próprias.
Resíduos técnicos separados da homologação física
ID	Prioridade proposta	Pendência e condição de conclusão
RT01	Corrigido para v1 — campo pendente	#1713/#1714: revisão por linha, HTTP 409 sem efeitos comerciais, revisão explícita e replay preservado. GET mantido. Legados têm proteção do total quando informado, sem garantia v1. HF28 cobre campo. B09/P0-4/OPT-04 conservam recortes de performance em RT03; não declarar remoção do GET.
RT02	Alta antes da ampliação	E01/E03/F13/OPT-10: capacidade e latência no PG17. Definir SLO, medir RTT real e slots incluindo overlap de deploy e LISTEN; comparar topologias em laboratório. Nenhuma alteração de produção sem autorização.
RT03	P1	E04–E08/E17: orçamento SQL do checkout por cenário, locks/rollback RLS e turno expandido com histórico volumoso. PG17 retirada 32 SELECTs, 46 instruções, 2 commits; turno 7 SELECTs. Não misturar com baseline SQLite.
RT04	P1/P2	E23/E24: advisors de 05/12 documentados: 90 InitPlan, 4 pares de índices, 74 FKs sem cobertura, 110 índices sem uso observado, INFO de RLS sem política. Triar por evidência; não excluir índices/políticas indiscriminadamente.
RT05	Administrativo/FinOps	F11/F12/L05/L07/OPT-01: fatura, egress cobrado, custo por restaurante ativo, volume desanexado e restore. Sem acesso confirmado à fatura/egress; não declarar economia em dinheiro nem alterar recursos.


Protocolo de medição
- Registrar commit do frontend/API, modelo/versão Android, navegador ou APK, resolução, rede, ambiente e cenário.
- Se ADB estiver acessível no computador autorizado, usar conexão USB para inspeção/automação, Chrome DevTools e logs quando disponíveis. USB não substitui rede representativa nem equipamento físico adicional.
- Medir separadamente toque→primeiro feedback, duração HTTP, confirmação visível, reconciliação, número de ações/requisições, erros e duplicações. Medir em Wi-Fi e rede móvel quando disponíveis; não confundir emulação com campo.
- Repetir cenários sob condições comparáveis; registrar n, mediana, p95 (com amostra suficiente), mínimo/máximo e variação. Comparar com baseline da mesma metodologia, sem misturar tempos HTTP históricos com feedback visual.
- Preservar capturas, logs sanitizados e resultados. Não expor credenciais, clientes ou dados pessoais.
- Usar ambiente/tenant QA autorizado. Não criar cobranças reais, testes de carga ou operações destrutivas em produção sem autorização específica. Turno real atravessando 00h requer evidência própria; simulação isolada não equivale a campo.
- Registrar por item: data, evidência, resultado (aprovado/reprovado/bloqueado), causa e reteste. Não substituir evidências de testes físicos anteriores por suposições.

---

# Atualizacao desta sessao — estados vigentes

O texto anterior e historico; a tabela abaixo define o estado apos esta sessao. RT02–RT05 permanecem separados e abertos. RT01 segue corrigido somente para clientes v1; HF28 possui agora evidencia funcional em Android fisico, ambiente local isolado. Nenhuma pontuacao alterada.

Atualizacao: 2026-12-05T16:56:12-03:00. Aprovacao de HF28 restrita ao criterio funcional em bancada PG17 no aparelho fisico; nao significa homologacao geral de producao.

| ID | Verificacao original | Estado vigente | Evidencia, causa e reteste |
|---|---|---|---|
| HF01 | Lançar pedido pelo Garçom em Android real | Pendente | Nao executado nesta sessao. Preservado o criterio original; depende de campanha propria e condicoes confirmadas. Ausencia de ensaio nao e defeito confirmado. |
| HF02 | Transferência total/parcial e mesclagem em celular real | Pendente | Nao executado nesta sessao. Preservado o criterio original; depende de campanha propria e condicoes confirmadas. Ausencia de ensaio nao e defeito confirmado. |
| HF03 | Cancelar item em celular real | Pendente | Nao executado nesta sessao. Preservado o criterio original; depende de campanha propria e condicoes confirmadas. Ausencia de ensaio nao e defeito confirmado. |
| HF04 | Histórico em turno real atravessando meia-noite | Pendente | Nao executado nesta sessao. Preservado o criterio original; depende de campanha propria e condicoes confirmadas. Ausencia de ensaio nao e defeito confirmado. |
| HF05 | Perda e retorno de conexão em operação autorizada | Pendente | Nao executado nesta sessao. Preservado o criterio original; depende de campanha propria e condicoes confirmadas. Ausencia de ensaio nao e defeito confirmado. |
| HF06 | Servir dois itens do mesmo lançamento pelo celular | Pendente | Nao executado nesta sessao. Preservado o criterio original; depende de campanha propria e condicoes confirmadas. Ausencia de ensaio nao e defeito confirmado. |
| HF07 | Jornada completa de Cardápio Digital no Android físico; iOS em aparelho disponível | Pendente | Retirada de dois produtos exercitada no Galaxy, com revisao e recuperacao; jornada completa, delivery e iOS ainda pendentes. |
| HF08 | APK oficial Print Android, vinculação e impressão Bluetooth | Pendente | Teste direto 58 mm aprovado pelo fundador: uma via visualmente correta na KA-1445. App QA separado; vinculo oficial, fila e reimpressao pendentes. CONFIRMACAO-PAPEL.md. |
| HF09 | Impressão com tela bloqueada, alternância de apps e reconexão Bluetooth | Pendente | App QA sem vinculo e automatico pausado. Sem ensaio da fila com tela bloqueada ou queda Bluetooth. |
| HF10 | Instalação/atualização e impressão física Windows | Pendente | Nao executado nesta sessao. Preservado o criterio original; depende de campanha propria e condicoes confirmadas. Ausencia de ensaio nao e defeito confirmado. |
| HF11 | SmartPOS PagBank PlugPag em terminal real | Pendente | Nao executado nesta sessao. Preservado o criterio original; depende de campanha propria e condicoes confirmadas. Ausencia de ensaio nao e defeito confirmado. |
| HF12 | PagBank: webhook, confirmação, estorno e extrato | Pendente | Nao executado nesta sessao. Preservado o criterio original; depende de campanha propria e condicoes confirmadas. Ausencia de ensaio nao e defeito confirmado. |
| HF13 | Revisão do total e clareza dos pagamentos no celular real | Pendente | Revisao de R$75 e dinheiro na retirada observados. Pix e retorno de app bancario nao exercitados. |
| HF14 | Revisão da sacola quando o catálogo muda | Pendente | Corrida de duas linhas com total constante recebeu 409 sem novos efeitos no PG17 local; ver HF28. Demais mudancas de catalogo pendentes. |
| HF15 | Ergonomia mobile, barra inferior, categorias, teclado, tema e rolagem | Pendente | Temas claro/escuro observados a 384x725 CSS e DPR2.8125. Falha com teclado aberto e selectors da automacao registrada; sem classificacao de regressao de produto. Reteste apos blur prosseguiu. |
| HF16 | Retorno à aba, atualização e recuperação em Wi-Fi e rede móvel | Pendente | Nao executado nesta sessao. Preservado o criterio original; depende de campanha propria e condicoes confirmadas. Ausencia de ensaio nao e defeito confirmado. |
| HF17 | Conferência integrada Cardápio → Caixa → estoque e KDS | Pendente | Pedido revisado visto no Caixa e banco; estoque funcional/KDS e aceite ainda nao completaram o criterio. |
| HF18 | Marcar dois itens prontos no Salão e conferir KDS/Garçom em aparelhos reais | Pendente | Piloto: dois itens prontos, 1 PUT200 (45,391ms), 1 tables_updated e 1 GET da projecao; 326ms comando ate visual. Banco: lancamento/itens prontos, conta aberta e valor_pago0. Outros terminais/KDS/Garcom nao observados. |
| HF19 | Retirada/Delivery pagos: confirmar preparo, despacho e entrega | Pendente | Nao executado nesta sessao. Preservado o criterio original; depende de campanha propria e condicoes confirmadas. Ausencia de ensaio nao e defeito confirmado. |
| HF20 | Recebimento integral, parcial, por item, misto, taxa e troco no Caixa | Pendente | Nao executado nesta sessao. Preservado o criterio original; depende de campanha propria e condicoes confirmadas. Ausencia de ensaio nao e defeito confirmado. |
| HF21 | Ergonomia do diálogo de recebimento em celular e desktop reais | Reprovado | REPROVADO: fechar mediu 44x40px, abaixo de44x44. Foco interno, Escape e retorno ao acionador passaram. Regra global mobile min-height40px pode sobrepor utility em camada. Correcao proposta em PENDENCIAS-E-RETESTES.md. |
| HF22 | Caixa: retorno à aba, WebSocket, reconexão e leituras após mutações | Pendente | Nao executado nesta sessao. Preservado o criterio original; depende de campanha propria e condicoes confirmadas. Ausencia de ensaio nao e defeito confirmado. |
| HF23 | Ciclo completo Mesa/Balcão/Retirada/Delivery e comparação de turnos | Pendente | Nao executado nesta sessao. Preservado o criterio original; depende de campanha propria e condicoes confirmadas. Ausencia de ensaio nao e defeito confirmado. |
| HF24 | Transferência parcial em lote em PG17 e rede real | Pendente | Nao executado nesta sessao. Preservado o criterio original; depende de campanha propria e condicoes confirmadas. Ausencia de ensaio nao e defeito confirmado. |
| HF25 | Heartbeat, presença e fila dos agentes em operação física | Pendente | Nao executado nesta sessao. Preservado o criterio original; depende de campanha propria e condicoes confirmadas. Ausencia de ensaio nao e defeito confirmado. |
| HF26 | Carregamento real do catálogo e Caixa no Galaxy A17 | Pendente | 60 navegacoes: cache desabilitado29/30 (uma falha da bancada), aquecido30/30. Medianas905/892ms. LCP e CLS observados em janela de500ms. Falta Wi-Fi/rede movel e carga representativa. |
| HF27 | Latência e ocupação em operação representativa | Pendente | Runtime sem superuser/bypassrls e RLS forcada confirmados localmente. Nenhuma medicao de RTT API-DB ou pool produtivo. |
| HF28 | Revisão transacional v1 no Android físico | Aprovado — bancada funcional | APROVADO na bancada funcional com Android fisico: 35+40→37+38; 409 sem novos efeitos, sacola e contato preservados; revisao explicita; pedido unico no Caixa; resposta201 descartada e Tentar novamente recuperou a mesma comanda; replay extra sem efeitos. POST interceptado pelo executor, nao medicao de rede de campo. |


---

# Continuacao: HF21 corrigido e novas verificacoes

A tabela abaixo sucede os estados anteriores sem apagar evidencias. RT02–RT05 permanecem abertos e separados.

Atualizacao: 2026-12-05T17:32:45-03:00. **6 aprovados funcionalmente em bancada fisica,1 reprovado e21 pendentes.** As aprovacoes nao equivalem a rede/producao ou artefatos oficiais sem as evidencias especificadas.

| ID | Verificacao original | Estado vigente | Evidencia, causa e reteste |
|---|---|---|---|
| HF01 | Lançar pedido pelo Garçom em Android real | Aprovado — bancada funcional | Piloto no Galaxy: dois itens35/40, familia e sequencia persistidas, nenhum recebimento. Feedback223.5ms e confirmacao visual716.7ms em relogio monotono da pagina; n1, comando CDP. hf01-piloto.json/hf01-persistido.json. |
| HF02 | Transferência total/parcial e mesclagem em celular real | Aprovado — bancada funcional | Transferencia parcial40 para mesa5, total45 da mesa4 para31 e mesclagem31→32 passaram. Identidade persistida2/familia103/sequencia1 conservada, sem duplicar valor ou pagamento. Pilotos n1 por variante. garcom-movimentos.json/hf02-identidade-apos-movimentos.jsonl. |
| HF03 | Cancelar item em celular real | Aprovado — bancada funcional | 30/30 cancelamentos no Galaxy. Banco:30 cancelados,1 ativo de R$35 em itens, zero recebimento novo; ultimo item bloqueado. Metricas completas em RESUMO-METRICAS-CONTINUACAO.csv; sem ganho causal alegado. |
| HF04 | Histórico em turno real atravessando meia-noite | Pendente | Nao executado; exige condicoes proprias confirmadas. Preservar criterio original; ausencia de teste nao e defeito confirmado. |
| HF05 | Perda e retorno de conexão em operação autorizada | Pendente | Falha offline injetada somente no alvo CDP preservou sacola e recuperou HTTP200, sem envio de pedido. Sem troca real de radio; queda de rede representativa e reconciliacao de operacao permanecem pendentes. |
| HF06 | Servir dois itens do mesmo lançamento pelo celular | Aprovado — bancada funcional | Servico de dois itens em lote e dois servicos individuais passaram no Galaxy, apos preparo por API local. Um PUT no lote; conta e valores preservados, sem baixa financeira. hf06-individual-e-lote.json. |
| HF07 | Jornada completa de Cardápio Digital no Android físico; iOS em aparelho disponível | Pendente | Retirada instrumentada e componentes do cardapio passaram no Galaxy; percurso completo de delivery, sugestoes e iOS ainda pendentes. |
| HF08 | APK oficial Print Android, vinculação e impressão Bluetooth | Pendente | Vinculo oficial da API local, primeira via automatica58mm e reimpressao marcada/idempotente passaram; papel confirmado pelo fundador. Pacote QA separado com CA debug de localhost, nao o artefato oficial. Atualizacao oficial e80mm ainda pendentes. |
| HF09 | Impressão com tela bloqueada, alternância de apps e reconexão Bluetooth | Reprovado | REPROVADO no recorte de recuperacao automatica prolongada: A ficou failed apos3 falhas e B imprimiu ao religar. Reenvio oficial do mesmo job recuperou A, confirmado uma via102 sem repetir103. Tela bloqueada por128s e impressao sem desbloqueio passaram. Issue1720. |
| HF10 | Instalação/atualização e impressão física Windows | Pendente | Nao executado; exige condicoes proprias confirmadas. Preservar criterio original; ausencia de teste nao e defeito confirmado. |
| HF11 | SmartPOS PagBank PlugPag em terminal real | Pendente | Nao executado; exige condicoes proprias confirmadas. Preservar criterio original; ausencia de teste nao e defeito confirmado. |
| HF12 | PagBank: webhook, confirmação, estorno e extrato | Pendente | Nao executado; exige condicoes proprias confirmadas. Preservar criterio original; ausencia de teste nao e defeito confirmado. |
| HF13 | Revisão do total e clareza dos pagamentos no celular real | Pendente | Revisao de valores observada; Pix manual no Caixa testado sem baixa pela mera selecao. Checkout Pix antecipado/gateway/retorno do banco ainda pendentes. |
| HF14 | Revisão da sacola quando o catálogo muda | Pendente | Corrida de total constante coberta por HF28; demais variantes de alteracao de catalogo seguem pendentes. |
| HF15 | Ergonomia mobile, barra inferior, categorias, teclado, tema e rolagem | Pendente | Temas claro/escuro e pontos funcionais testados no Galaxy; cobertura completa de teclado, rolagem, categorias e ergonomia permanece pendente. Falhas anteriores de selectors mantidas como instrumentacao. |
| HF16 | Retorno à aba, atualização e recuperação em Wi-Fi e rede móvel | Pendente | Retorno real de aba em1755ms (<10s), zero GET adicional do catalogo. Sacola preservada na falha offline do alvo. Sem Wi-Fi/rede movel representativos. |
| HF17 | Conferência integrada Cardápio → Caixa → estoque e KDS | Pendente | Cardapio→Caixa→pedido unico coberto em HF28; estoque com receita, KDS e aceite em jornada integrada completa ainda pendentes. |
| HF18 | Marcar dois itens prontos no Salão e conferir KDS/Garçom em aparelhos reais | Pendente | Preparo em lote corroborado em API/banco e posterior servico observado no Garcom fisico. Falta encadeamento completo em KDS e outros aparelhos/terminais, com lancamento irmao e eventos em ordens diversas. |
| HF19 | Retirada/Delivery pagos: confirmar preparo, despacho e entrega | Pendente | Android instrumentado: Retirada paga75 e Delivery pago42 retornaram409 sem encerrar nem perder saldo. Retirada pronta concluiu200; Delivery pronto sem despacho continuou409. Falta despacho/entrega completos. |
| HF20 | Recebimento integral, parcial, por item, misto, taxa e troco no Caixa | Pendente | UI Android e ledger:38.50 dinheiro por item +38.50 Pix manual, total77 com taxa7; Pix apenas selecionado nao baixou saldo. Dinheiro informado100 gerou ledger77 e troco23. Tres pagamentos aprovados locais; comprovante financeiro em papel e demais variantes pendentes. |
| HF21 | Ergonomia do diálogo de recebimento em celular e desktop reais | Aprovado — bancada funcional | CORRIGIDO e APROVADO:44x44 CSSpx nos dois temas do Galaxy; toque inferior, foco, Escape e retorno passaram, zero escrita de pagamento. Regressao red/green mobile/desktop. PR1719 integrado e frontend83219dee publicado; smoke GET/OPTIONS passou. |
| HF22 | Caixa: retorno à aba, WebSocket, reconexão e leituras após mutações | Pendente | Caixa usado em varias mutacoes e sessoes QA; campanha especifica de eventos proprios antes/depois do ACK, outro terminal, fallback e rede real ainda pendente. |
| HF23 | Ciclo completo Mesa/Balcão/Retirada/Delivery e comparação de turnos | Pendente | Nao executado; exige condicoes proprias confirmadas. Preservar criterio original; ausencia de teste nao e defeito confirmado. |
| HF24 | Transferência parcial em lote em PG17 e rede real | Pendente | Transferencia parcial real de um item no Galaxy passou; tamanhos maiores representativos e medicao SQL correspondente permanecem pendentes. |
| HF25 | Heartbeat, presença e fila dos agentes em operação física | Pendente | Android: primary/heartbeat/last_error, claim/complete, journal de6 jobs e reenvio oficial observados. Recuperacao exigiu uma intervencao; Windows/agentes adicionais e volume representativo em repouso nao homologados. |
| HF26 | Carregamento real do catálogo e Caixa no Galaxy A17 | Pendente | Preservadas60 navegacoes USB da sessao1; sem nova medicao em Wi-Fi/rede movel ou carga representativa. |
| HF27 | Latência e ocupação em operação representativa | Pendente | Sem medicao produtiva de RTT/pool e sem carga. Apenas runtime local sob RLS e latencias de comandos isolados. |
| HF28 | Revisão transacional v1 no Android físico | Aprovado — bancada funcional | Aprovacao funcional da sessao1 preservada:409 sem efeitos, revisao explicita, sacola/contato, pedido unico, perda de resposta e replay no Android fisico/PG17 isolado. GET mantido; sem inferir paridade legada. |


## Refinamento operacional —06/12/2026

PRs1732/1733/1734 corrigiram confirmação nativa de cancelamento, GET completo duplicado ACK/WS e leituras de identidade por referência de array. Houve90 cancelamentos físicos adicionais, proteção do último item e sincronização KDS em todos. Novo113-C confirmou invalidação de identidade na mesma conta. Ingredientes receberam avisos próprios, erro estruturado controlado com rascunho preservado, cadastro e ajuste real local de2kg, sem popup; fechar44×44. Aprovações HF permanecem10, com18 pendências, sem produção/Etapa6. Ver saída02 para estados de publicação de cada ciclo. Nenhuma nova impressão física.
