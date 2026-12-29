# KÔMA — Operação Scale Up Tracker

## Complemento AI-first de 29/12/2026 — situação vigente

Corte `b9171ef82eac94c5e3c394d7768d61518fefa51c`: #2081–#2085 integrados. [Evidência e limites no Guia Vivo](../architecture/GUIA_VIVO_EVOLUCAO_KOMA_B0_B13.md#painel-de-situação-b0b18-28122026).

- **B0/B1/B12:** diagnóstico correlacionado e recuperação sintética (#2081), descoberta segura/contrato por intenção (#2083). Não prova correção automática de incidente real nem revogação de conexão aberta.
- **B3/B6/B13:** foto/PDF → rascunho aditivo pausado com prévia e releitura (#2082), CLI protegido e replay do mesmo recibo (#2084), cartão rápido externo (#2085). Sem publicação, trial ou cobrança decorrente da importação. Sessão de agente independente limitada por tenant não homologada; edição de produtos existentes permanece manual.
- **Publicação técnica:** #2084/#2085 com Safety Gate, secret scan e strict smoke verdes. Frontend `b9171ef82eac` confirmado pelo [CI 52456218187](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52456218187); API `a0255d5a09b3f63b59b04382c28a28e67314044b`, readiness 200/banco healthy/Legal 3.8 confirmados por leitura pública. Sem novo deploy de backend nos dois PRs (CLI/docs).
- **Próximo gate B1/B13:** sessão exclusiva de rascunho, concedida/revogável por tenant autorizado, sem privilégios implícitos; provar fluxo independente e negativas de publicação, outro tenant, billing e revogação em QA sintético. Depois, edição de catálogo existente por prévia e B8 CMV/margem por canal. #2064/#2065 continuam abertos, sem merge nesta revisão. B7 piloto desligado; não alterar o estado da operação.

## Reconciliação de 28/12/2026 — corte histórico

Main `72544fbc727eb8e5fbd4a3d73ddabac315380b28` em 28/12 às 22h02 BRT. [Guia Vivo atualizado (B0–B18)](../architecture/GUIA_VIVO_EVOLUCAO_KOMA_B0_B13.md#painel-de-situação-b0b18-28122026) · [Inventário de 179 PRs, evidências e limites](../architecture/guia-vivo-reconciliacao-2026-12-28.md). O corte de 21/12 está 221 commits atrás; sem reclassificar pontuação histórica.

- **Publicado:** #2079, API e frontend em `72544fbc727e` às 17h56 BRT, [convergência e strict smoke](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52383643617) e [Safety Gate](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52383643431) verdes. Health e database healthy, Legal 3.8. Sem novo deploy nesta revisão.
- **B1/B2/B11/B12:** #1941/#1994/#2050–#2052 endurecem isolamento, concorrência, canal/pedido e reconexão; #2054 sanitiza diagnóstico SQL; #2055 retira cinco índices PK redundantes e #2058 adia leitura do histórico. Sem nova prova representativa de escala 1–100/RTT=25 ms nem restore integral. Não assumir ganho percentual de performance. Revalidar custo, consultas e p95, sem dimensionar produção por números de QA.
- **B3/B4/B5/B8:** produtos densos e descrição/ações recuperadas (#2077); Início e Caixa com canais independentes, períodos e gráfico sem falso zero; fila de recebimento Pix por pedido (#2067/#2069/#2071). Gate de impressão física ainda distinto. Validar primeira venda, conciliação completa e CMV real/teórico.
- **B7:** #2079 persistência de ACK, mutações incertas Merchant/Catalog/Financial e migração aditiva. Piloto segue desligado; escopos adicionais e Financial oficial não homologados. Usar a [tasklist canônica](../architecture/b7/tasklist-operacao-ifood.md) sem criar fila paralela.
- **B6/B13:** preparação iFood reusa cadastro; [#2064](https://github.com/Georlan/sistema-gourmet-bistro/pull/2064) e [#2065](https://github.com/Georlan/sistema-gourmet-bistro/pull/2065) permanecem abertos; não contabilizar como melhoria implantada. Próximo marco: retomada QA e primeiro pedido sem depender do fundador.
- **B14:** Legal 3.8 vigente, 3.9 não ativada; não houve confirmação nova de deferimento do Simples ou habilitação fiscal. Consultar [B14](../legal/b14-conformidade.md). B15–B18 candidatos, sem oferta comercial nova.

**Sequência operacional:** retenção e primeiro pedido → gates B7 (QA/local, sem piloto real) → Pix/financeiro → restauração/latência e homologação física → expansão condicionada. Preservar orçamento, ID 6 e operação de terceiros; nenhum gasto, mutação de produção ou liberação de nova oferta nesta reconciliação.


**04/12/2026 | B5 (Decisão estratégica — Cancelada):** a iniciativa de diferenciação de preços para cobertura de tarifas do Pix integrado foi **cancelada definitivamente por decisão do fundador** (não é pendência técnica). O Draft PR `#1657` foi encerrado sem merge, a branch `feat/b5-pix-fee-pricing` foi removida e a migration `20261204b5pixfee` nunca foi integrada à `main` nem aplicada ao banco (verificado `alembic_version = 20261202asaas1`). O KÔMA mantém 0% de comissão, sem acréscimos automáticos no checkout.

**01/12/2026 | B1/B13:** registrada a [regressão de links contextuais](support-deep-link-incident-2026-12-01.md), reproduzida em bancada. Correção de retorno ao login separada do incidente PagBank (B5). Não contar merge, deploy ou homologação física sem evidência própria.

## Billing V5 e B14 — primeira cobrança

- Integrados `#1570`, `#1574`, `#1576`, `#1584`, `#1623`, `#1625`, `#1626`, `#1643`–`#1663`, `#1725`, `#1727`, `#1731`, `#1735`, `#1742`, `#1747`, `#1750`, `#1753`, `#1756`, `#1758`, `#1762` (`7915f81b`), `#1763` (`a6bef0cb`), `#1764` (`edf2af68`), `#1765`, `#1766` (PF padrão preservado), `#1767`, `#1768`, `#1769` (candidato Legal 3.9), `#1770`, `#1800` (conversão Asaas PF→PJ `KOMA INOVA SIMPLES (I.S.)` submetida em `08/12/2026`, em análise até 2 dias úteis), `#1803`, `#1804` (`9f3d9263`) e `#1805` (`7cecc508`). Webhook `KOMA Billing V5` (`34aee9f5-5aa4-4ad6-87ae-64000bfbd157`) ativo (`API OK · Webhook OK`), **Legal 3.8 publicada (`#1653` + `#1654`)**, banner global clicável abrindo aceite inline (`#1753`/`#1756`), trial automático aprovado em produção (`#1750`), correções P0 backend/UI (`#1762`–`#1767`, `#1804`, `#1805`) e correção de `test_operational_intelligence_rpc_veracity_and_rbac`. **Prova produtiva real concluída — ID `15.21` (Forno 27 / ID 3):** fatura `pay_0_de5dqxrgnikuyk` (competência `2026-11`, bruto `R$ 99,90`, tarifa `R$ 0,79`, líquido `R$ 99,11`) liquidada via webhook `PAYMENT_RECEIVED` em `06/12/2026 23h48min47s BRT`, processamento `615ms`, status `paid`/`RECEIVED`, assinatura `active`, próximo vencimento `28/12/2026` e `0` duplicidade. **No Sandbox (`run 48421645337`, `sandbox-ops-audit-report-48421645337`):** recuperados e conciliados os lançamentos da `23917076` (`pay_0_a7cwxmsscd2m0z`: bruto `R$ 79,90`, **tarifa não devolvida `R$ 0,99`** `ftn_000012182625`, líquido `R$ 78,91`, estornos `DONE` `R$ -5,00` + `R$ -74,90`, saldo `/finance` `R$ 475,49`), preservada `23918140` (`pay_0_2zz5cr4kq1ksj0`: `RECEIVED` `R$ 79,90` / tarifa `R$ 0,99`), validada troca de token de webhook ao vivo (`401`→`200`→reconciliação idempotente, `02.10`) e fechados `05.08`, `05.09`, `05.11`, `05.12`, `15.11`. **Pós-`#1805`:** corrigida corrida P0 cancelamento × emissão (`.populate_existing()` pós-`FOR UPDATE`), blindada `koma_internal.cancel_pending_subscription_reminders` (`20261209cancelrem2_harden_cancel_reminders.py`), atualizados E2Es V5 e fechados passos obrigatórios da Jornada B (`03.11`). Seguem abertos: `05.10` (bloqueada por limitação oficial do Sandbox com Ação Crítica/SMS), rotação da chave Sandbox com secret temporário (`02.10`), webhook `#koma-ops-alertas` no Railway (`02.09`/`01.10`), prova live e-mail+Sandbox da Jornada B (`03.11`), conclusão da análise cadastral PJ no Asaas, aceite autorizado do **ID 6 (preservado protegido e intocado: `Founders R$ 79,90`, dia `30`, `manual_pix`, `first_charge_eligible_at=2026-12-01`, `next_emission_at=2026-12-01`, `delinquency_block_enabled=false`, 0 faturas)** e validação fiscal B14.
- **BILL-02 (30/11, nuvem):** [saldo fictício suficiente em conta distinta](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/46526039389/job/142251433482); [trial, ausência de emissão antecipada e fatura única de R$ 79,90 do worker com QR dinâmico verificados](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/46534369887/job/142256480267). API da pagadora retornou HTTP 403; no [ensaio pelo painel](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/46534877754/job/142258230613), a prévia leu a fatura, mas a finalização retornou “QR Code não encontrado” e não debitou. Callback real conciliado, extrato, renovação e estorno desta fatura continuam abertos. Não substituir por confirmação simulada.
- **Próxima evidência financeira:** fatura de tenant sintético no Sandbox, callback autenticado, acesso restaurado, lançamento líquido confrontado com extrato e reversão auditada.
- **Próxima evidência jurídica:** validar identificação prévia e recuperação do comprovante vinculado ao aceite no piloto autorizado. A Legal 3.8 já formaliza o Pix convencional por ciclo e preserva os aceites anteriores.
- A [matriz B14](../legal/b14-conformidade.md) atribui os demais controles e os critérios de encerramento.


> Atualizado continuamente durante a execução das Waves 1 a 5 a partir de `origin/main`.

**Retomada V5.1 (30/11/2026).** O Sandbox confirmou na rodada anterior a cobrança automática, o webhook e a renovação. A chave aleatória segue pendente e o painel retornou 504 no cadastro. O #1584 comprovou a recuperação sem callback usando a API do Sandbox e inclui um simulador testado localmente. Exigir QR dinâmico, jornada de pagamento entre duas contas Sandbox e estorno final antes de liberar produção. O painel de produção confirmou Pix dinâmico a R$ 1,59 padrão e R$ 0,79 até 28/02/2027. Pix Automático segue sem tarifa verificada. O e-mail pretendido para produção já está vinculado ao Banco do Brasil. Separar essa decisão da EVP pendente no Sandbox e do chamado Asaas 2114367. Registrar separadamente código, testes simulados, homologação e deploy. A regra do fundador para V5.2 usa tarifas padrão na formação de preço. Promoções servem à comparação de custo e líquido, sem mudança no valor apresentado ou pactuado.

**Retomada V5.3 (30/11/2026).** Configuração parcial do Asaas bloqueia novas
seleções Pix em vez de gravar um provedor alternativo. O cenário foi exercitado
em PG17 isolado e a jornada de interface passou em 390 e 1366 px com API simulada.
Produção permanece sem as variáveis de ativação verificadas. A publicação do
checkout segue condicionada à continuidade operacional e à aprovação jurídica.
A EVP foi ativada na retomada do Sandbox. O Pix dinâmico de R$ 5,00 foi
pago entre duas contas e o estorno sintético de R$ 79,90 foi concluído no
painel. Ainda falta a prova de uma única fatura emitida e conciliada pelo KÔMA.

**Retomada V5.4 (30/11/2026).** O bloqueio por ausência de assinatura
canônica exige inclusão expressa na allowlist de enforcement. Conciliação
manual de fatura Asaas liquidada pode recuperar estorno integral sem
webhook, com deduplicação e proteção contra evento de recebimento tardio.
Os dois caminhos foram testados com dados locais sintéticos. O PR segue em
rascunho enquanto a transição do checkout e o ensaio integrado estão abertos.

**Retomada V5.5 (30/11/2026).** O commit `a52080d6` audita estornos
parciais apenas pelo incremento do valor concluído (`DONE`) no Asaas,
por callback ou consulta autoritativa. Valores pendentes/cancelados não
integram o acumulado. O V5.5 acrescenta lançamento reverso auditável
somente para crédito registrado e registro interno de versões tarifárias com
vigência, aprovação e snapshots que não alteram checkout ou contratos aceitos.
Essa cobertura é local: falta comprovar callback
final, parcial, falha e estorno da mesma fatura emitida pelo KÔMA no Sandbox.

**Validação do corte no #1584 (30/11/2026).** O checkout publicado continua
disponível antes do corte. Protocolos de mudança de plano são barrados antes
do provedor. Com o corte ligado, a rota recorrente antiga retorna HTTP 410.
A suíte focal verifica que a rejeição não altera assinatura ou cria fatura.

**Sincronização e diagnóstico Sandbox V5.5 (01/12/2026):** PR `#1584` sincronizado com `origin/main` (`79804b8e`), preservando integralmente PagBank, Pix Direto, Caixa/PDV e links de suporte. Bancada PG17 descartável (`20261201billrefund`), `test_direct_pix.py` (`46/46`), `test_saas_tariff_revisions.py` (`4/4`), estorno/rollback (`13/13` + `4/4`), segurança/RLS (`7/7`), compatibilidade `13.08` (`63/63` backend + `18/18` frontend main) e E2E Playwright (`36/36` billing/checkout + `18/18` PagBank) aprovados. Diagnóstico live somente leitura no Sandbox ([run `46688745854`](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/46688745854)) em `2026-12-01T16:14:35Z` confirmou `pay_0_2a8bz4dep86i6c` `OVERDUE`, EVP ativa, saldo pagador suficiente, 0 webhooks residuais e `GET /pixQrCode` respondendo **HTTP 200** (`Expiração: 2027-11-30 23:59:59`); homologação externa `04.12B`–`05.11`, ativação em produção e validação jurídica/contábil B14 permanecem abertas nesta entrega.

Formação de preço usa a tabela padrão: Pix dinâmico R$ 1,59; boleto
R$ 1,59; cartão 1x R$ 0,49 + 2,99%, 2–6x R$ 0,49 + 3,49% e 7–12x
R$ 0,49 + 3,99%. Promoções e descontos do provedor alimentam somente
previsão e apuração de custo. Não mudam oferta aceita nem habilitam
repasse, boleto, cartão ou Pix Automático.


## Baseline Verificado vs Estado Pós-Scale Up (Métricas Observáveis)

| Fluxo / Métrica | Antes (`origin/main` `0c067614`) | Depois (Waves 1–3) | Redução / Ganho |
|---|---|---|---|
| **Cadastro de cardápio inicial (WhatsApp/Planilha)** | Exigia envio de arquivo para a equipe KÔMA (espera assíncrona) ou criação manual item a item (6+ cliques/campos por produto) | Importação self-service determinística (`QuickMenuImportModal`) direto no onboarding e no Caixa: colar texto/CSV → prévia editável → publicar `merge` | Elimina dependência de suporte manual para cardápios estruturados/planilhas |
| **Alterações em lote no catálogo** | `PATCH /produtos/edicao-lote` suportava apenas `%` e mover para categoria já existente; sem grupos de complementos em lote; duplicação abria modal manual | `PATCH /produtos/edicao-lote` com `%`, `+/- R$`, `R$ fixo`, `destaque`, `somente_promocao`, adicionar/remover `GrupoModificador` em lote, `+ Nova` categoria inline, filtro `Sem preço` e `POST /produtos/{id}/duplicar` 1-clique | Operação coletiva de 30+ itens sem abrir formulários individuais nem sair da tela |
| **Categorias iniciais por segmento** | Criação manual uma a uma (nome + destino de impressão por categoria) | `segmentCategoryPresets.ts`: 1 toque cria 3–5 categorias com roteamento correto (`COZINHA`/`NENHUM`) para 6 segmentos | Reduz criação inicial de categorias de ~15 cliques para 2 toques |
| **Impressão Bluetooth Android** | `/register` não retornava `is_primary`/`restaurant_name`, UI sem botão para `/set-primary`, copy fixo em Kapbom 58mm sem aviso iOS, self-test Android fixo 58mm | `/register` retorna `is_primary` + `restaurant_name`, UI com botão 1-toque `/set-primary`, guia 4 passos 58/80mm, detecção iOS/Safari, `print-android` adaptável 58/80mm e lista expandida | Elimina SQL manual / ambiguidade de agente primário e cobre térmicas 58mm e 80mm |
| **Operação Mobile & Super Admin** | `useCashierRealtime` não ouvia `pageshow`/`online`; botões `.orders-card__action` com `h-8`; Super Admin `Resumo` sem painel consolidado de impressão+catálogo+blockers | `pageshow`/`online` para retorno do WhatsApp, alvos táteis `>= 44px`, card `Prontidão operacional e impressão` no `SuperAdminRestaurant360` com atalhos diretos em Modo Suporte | Recuperação imediata pós-background no celular e triagem sem SQL no Super Admin |
| **Modo Pizzaria (`meio_a_meio`)** | `OrderPricingService` e Cardápio/PDV somavam os preços de todos os sabores; `limits_by_product` sobrescrevia `tipo = meio_a_meio` | Regra configurável `regra_preco_meio_a_meio` (`maior_preco`, `media`, `soma`) no backend + frontend (`modifierPricing.ts`), badges `Inteira`/`1/2` e frações na comanda | Precificação autoritativa sem somar sabores indevidamente; suporta limites por tamanho |
| **Inscrição `/contratar/pro` & UX Mobile/Admin** | Etapa 1→2 reutilizava botão `<button>` e disparava validação HTML5 prematura; modal `CheckoutDialog` expandia para `1015px` no mobile; títulos do PDV sobrepunham botão `(i)` | Keys distintas na transição 1→2, `min-w-0` no grid/fieldset de recebimento (`390px` sem overflow), espaçamento para `(i)` no PDV, opções estáveis em `ComplementosTab` e estado claro no QA card | Zero falsos erros de validação na inscrição e operação 100% utilizável em `390x844` |
| **Provisionamento Universal (Wave 5)** | Inscrição pública salvava rascunho criptografado; criação do tenant dependia de Step 3 contratual ou UI do Super Admin; rotas `super_admin_onboarding` e `super_admin_profile_onboarding` duplicavam lógica de criação | Motor central único (`universal_provisioning.py`) + `/comecar` autônomo (guiado e Expresso) + `POST /api/provisioning/express` + `scripts/koma-provision.mjs` + Super Admin delegado ao mesmo núcleo | Qualquer restaurante nasce em modo preparação sem Super Admin (7 cliques/5 campos no guiado ou 6 cliques/2 campos no expresso) com categorias, horários, modalidades e cardápio na criação |

---

## Status das Missões (Definition of Done)

| Frente | Escopo | Classificação DoD | Branch / PR | Evidência |
|---|---|---|---|---|
| **Wave 1 — Missão D** | Impressão Térmica Bluetooth (Backend + UI + `print-android`) | Implementado, aguardando homologação física | PR #1519 (`87aeadc0`) merged | 12/12 checks CI verdes; `test_print_agents.py` (76) + `test_print_primary_agent_queue.py` (21) + `print-local-connection.spec.ts` (16) + `KOMA Print Android` CI verde |
| **Wave 1 — Missão C** | Mobile como equipamento principal (`min-h-11` + reconciliação `pageshow`/`online`) | Implementado e verificado | PR #1519 (`87aeadc0`) merged | `cashier-fulfillment-workspaces.spec.ts` + `cashier-delivery-stages.spec.ts` (22 passed em `mobile-390` e `desktop-1366`) |
| **Wave 2 — Missão B** | Motor de Cadastro Rápido (Lote completo + Duplicação + Importador Universal) | Implementado e verificado | PR #1521 (`a35b1b41`) merged | 7/7 checks CI verdes; `test_products_bulk_and_import.py` (3) + `test_signup_catalog_import.py` + `test_product_highlights_and_promo_price.py` (11) + `menuImportParser.test.ts` + `catalog-bulk-and-import.spec.ts` (106 passed) |
| **Wave 3 — Missões A, E, F** | Onboarding Ultrarrápido + Presets de Segmento + Super Admin Operacional | Implementado e verificado | PR #1524 (`a4cd054f`) merged | `focus:check -- --e2e` (lint, unit tests, build, 98 Playwright passed) + 4 passed (`super-admin-360-focus`, `signup-catalog-import`); CI & Production Smoke verdes |
| **Wave 4 — Modo Pizzaria & QA Real no Navegador** | `regra_preco_meio_a_meio` full-stack, `/contratar/pro` 1→2, UX mobile Caixa/PDV/Complementos e jornada completa em Desktop (`1366x768`) + Mobile (`390x844`) | Implementado e verificado | PR #1537 (`691a1283`) merged | QA real no navegador em servidor local full-stack (`Pizzaria Laboratório KÔMA` tenant local `#2` e `Pizzaria Laboratório KÔMA QA2` `#3`, slug `pizzaria-lab-qa2`, 34 itens importados + pedidos #1–#4 Retirada/Delivery/Balcão); `focus:check -- --e2e` + `test_pizza_meio_a_meio_pricing.py` + `modifierPricing.test.ts` + `pizza-meio-a-meio-flow.spec.ts` |
| **Wave 5 — Provisionamento Universal & Cadastro Sem Atrito** | Motor central (`universal_provisioning.py`), parser determinístico Python/TS, rotas `/api/provisioning/public/{preview,start}` e `/api/provisioning/express`, CLI `scripts/koma-provision.mjs`, UI autônoma `/comecar` (guiado + expresso) e refatoração do Super Admin | Implementado e verificado | `feat/scaleup-w5-universal-provisioning` | 47/47 pytest onboarding+universal, `expressOnboardingParser.test.ts`, `focus:check -- --e2e` (`mobile-390` + `desktop-1366`), QA real no navegador nos 3 cenários (`#3`, `#4`, `#5`) e CLI (`#2` QA Lab) |

---

## Wave 5 — Comparativo Medido dos 3 Caminhos de Provisionamento (QA Local Full-Stack)

| Cenário | Caminho Executado | Tempo de Resposta Backend | Interações Medias (Browser QA) | Resultado & Evidência |
|---|---|---|---|---|
| **A — Cliente Público Autônomo (Mobile `390x844`)** | `/contratar/pro` → `/comecar?plano=pro` (Guiado) → `/?view=caixa` | `1487 ms` (`POST /api/provisioning/public/start` -> `201`) | 7 cliques / 5 preenchimentos, sem sessão Super Admin | Tenant `#3` (`bistro-mobile-autonomo`), `pending_setup`, 5 categorias + 2 itens visíveis no Caixa (`3 de 4` prontos imediatamente) |
| **B — Expresso Estruturado (`/comecar` Desktop `1366x768` + CLI)** | Colar texto estruturado (`Pizzaria Don Romano`) → preview local → criar → `/?view=caixa`; e `scripts/koma-provision.mjs --qa-lab` | `531 ms` (`public/start` -> `201`) / CLI `--dry-run` + real (`201`) | Browser: 6 cliques / 2 preenchimentos; CLI: 1 comando determinístico com `--idempotency-key` | Browser: Tenant `#4` (`pizzaria-don-romano`, 5 categorias, 3 pizzas). CLI: Tenant `#2` (`pizzaria-laboratorio-koma`, `qaLab=true`, `qaMenuPath` ativo) |
| **C — Super Admin Refatorado (Desktop `1366x768`)** | `/super-admin` → `+ Novo restaurante` → Modo Expresso (`Colar dados`) → `POST /api/provisioning/express` | `201 Created` via mesmo motor central | 7 cliques / 4 preenchimentos | Tenant `#5` (`hamburgueria-central-qa`), `Etapa A — Em preparação (7 dias preservados)` |

### Classificação Wave 5 (Concluído / Bloqueia agora / Pode ficar para depois)
- **Concluído:** Núcleo único de provisionamento (`universal_provisioning.py`), proteção de preparação e bloqueio comercial (`is_provisional_preparation` em `UNIVERSAL_TENANT_PROVISION`), parser determinístico Python/TS, `/comecar` autônomo com preview + login imediato no Caixa, `/api/provisioning/express` com token escopado (`KOMA_PROVISIONING_API_TOKEN`) + `X-Idempotency-Key` + `dry_run` + `qa_lab`, CLI `scripts/koma-provision.mjs`, CORS compatível e delegação do Super Admin sem regressão.
- **Bloqueia agora (produção permanente QA Lab sem sessão navegador):** Caso `KOMA_PROVISIONING_API_TOKEN` ainda não esteja definido no serviço Railway de produção, configurar a variável no ambiente oficial antes de executar:
  ```bash
  printf 'Nome: Pizzaria Laboratório KÔMA\nSegmento: Pizzaria\nResponsável: Equipe QA KÔMA\nEmail: qa-lab@komafood.com.br\nAtendimento: Delivery, Retirada, Consumo no local\nHorário: 18h às 23h\n' | KOMA_PROVISIONING_TOKEN="$TOKEN" node scripts/koma-provision.mjs --stdin --qa-lab --idempotency-key prod-pizzaria-lab-koma
  ```
- **Pode ficar para depois:** Wrapper MCP fino chamando `POST /api/provisioning/express` caso seja útil expor diretamente em agentes externos; adição de novos presets além dos 6 segmentos atuais.

---

## Homologações Físicas e Externas Pendentes
1. Pareamento e impressão física em celular Android real + impressora Bluetooth real (58 mm ou 80 mm) do 3º cliente seguindo `docs/operations/homologacao-fisica-bluetooth.md` (**obrigatório usar build atualizado pós-Wave 1**, pois a tag `android-print-v1.1.0-preview` é anterior ao suporte 80 mm e ao fix `#1470`).
2. Teste de tela bloqueada por 2+ minutos no aparelho real do cliente (One UI / HyperOS / Motorola).
3. Teste de desconexão física durante expediente real e verificação de não-duplicação no papel via `PrintJournalStore`.
4. Execução autorizada de `scripts/koma-provision.mjs --qa-lab` (ou criação autenticada em `central.komafood.com.br`) para registrar o tenant QA permanente **"Pizzaria Laboratório KÔMA"** em produção.

---

## Wave 6 — Consolidação, Inteligência Técnica, Segurança e Gargalos Reais

### Correções P0 Entregues na Wave 6
- **Segurança & anti-abuso em `/api/provisioning/public/start`:** bloqueio explícito (`409 Conflict`) contra colisão cross-tenant de e-mail via `_admin_email_exists_anywhere`, rate limiting mais restrito por IP (`3/min` e `6/hora`), limite de `250` itens no bootstrap autônomo e busca de idempotência limitada (`slug_owner_id` O(1) + janela de até 25 tenants recentes).
- **Convergência `/comecar` → `/contratar/:plan?vincular=1`:** novo endpoint autenticado `POST /api/contracts/self-accept` e fluxo `?vincular=1` em `FirstAccessOnboarding.tsx` + `PlanContractPageV2.tsx`, vinculando o contrato e o trial de 7 dias ao **mesmo restaurante já preparado** (preservando cardápio/horários, ocultando cartão até retorno recorrente, respeitando `KOMA_SAAS_MANUAL_RELEASE_REQUIRED` e pré-preenchendo operador/e-mail/telefone via `/api/onboarding/status`).
- **Desbloqueio imediato do checkout público em novos restaurantes:** `universal_provisioning.py` inicializa `formas_pagamento_aceitas=["Pix", "Dinheiro"]`, evitando bloqueio `"Pagamento indisponível"` em `/c/<slug>` mesmo quando o checklist do Caixa já marca `4 de 4`.
- **Atualização do roteiro de impressão Bluetooth:** `docs/operations/homologacao-fisica-bluetooth.md` atualizado com alerta explícito sobre a defasagem da tag `android-print-v1.1.0-preview` (`d9f6d0c4`).

### Evidência Browser QA & Telemetria (Wave 6 — Sem Super Admin)
- **Jornada mobile `390x844` + desktop `1366x768` concluída ponta a ponta:** `/comecar` criou Tenant `#2` (`Pizzaria Laboratório W6`, `pizzaria-laboratorio-w6`, `201 Created`) → logout e re-login com `w6-lab@komafood.com.br` (`200`) → tentativa com mesmo e-mail barrada com `409 Conflict` → `/contratar/pro?vincular=1` aceito (`201`, protocolo `KOMA-CTR-20261128-53509A16693E`, trial ativo no mesmo Tenant `#2`) → `Abrir Caixa` (`201`) → primeiro pedido em `/c/pizzaria-laboratorio-w6` (`Pedido #1`, `R$ 49,90`, `Retirada`) entregue e aceito no Kanban do Caixa.
- **Achados técnicos/UX observados (para backlog P1–P3):** erros repetidos `WebSocket connection error` em `App.tsx:946`, requisições GET duplicadas abortadas (`status: 0`) em transições de rota/login, overlap pontual da barra de busca na aba `Produtos` em viewport intermediário/desktop, truncamento `"Confira seu pedi..."` no checkout `390px`, além de dívida estrutural (`CaixaPanel` `495 KB` JS + `148 KB` CSS em `dist/assets/`, PNGs brutos em `src/assets/`, `~27` `setInterval`, 4 `declarative_base()`, e rate limiter em memória no backend).

---

## Billing V5 — Transição SaaS para Asaas, Preço Autoritativo e Emissão Server-Side

- **Integrado na `main` (`#1570`, `#1574`, `#1576`, `#1584` -> `94108215` + dark launch Wave A + Wave B Super Admin Manager `20261201submgr`):** avisos D-3/último dia grátis/tolerância de 5 dias, migrations `20261129billing5`, `20261130asaas_tariffs`, `20261201billrefund` e `20261201submgr` (PG17 com RLS e agenda `America/Fortaleza`), adaptador Asaas v3 com `PUT/DELETE/GET /payments`, fatura única por período com commit prévio de `external_reference`, proteção Founder (`R$ 79,90` + até 5 slots históricos não reutilizáveis + `FounderPriceConflictError`), gerenciamento completo no Super Admin com pré-visualização obrigatória, cancelamento somente de faturas não pagas e linha do tempo no `Meu Plano`. Dark launch ativo no Railway sem alteração em ID 6/ID 7; pendentes apenas Token SMS Sandbox (`04.12B`–`05.11`/`15.11`), login/KYC/chave Pix de Produção e segredos de produção.
- **Complemento V5 (`feat/saas-billing-v5-complete`):** catálogo versionado de tarifas com gross-up autoritativo (`GET /api/contracts/payment-options` e `GET /api/subscription/payment-options`), desativação de novas assinaturas Mercado Pago (`POST /billing/setup` -> `410 Gone`, remoção de `tokenizeCard`/campos crus de cartão em `/contratar`, preservação do webhook legado para o ID 7), `notificationDisabled=true` por padrão para evitar notificações do provedor; a tarifa do Pix é separada, worker automático server-side pós-trial com elegibilidade estrita, CLIs auditáveis sem depender da UI do Super Admin (`regularize_commercial_tenant.py` e `emit_saas_billing_cycle.py`), rota `/planos` funcional no domínio público, e revisão jurídica/B14 em `docs/legal/billing-v5-legal-3.8-review.md`.

### Classificação Atualizada (`Concluído / Bloqueia agora / Pode ficar para depois`)
- **Concluído:** Hardening de provisionamento público (`409` cross-tenant + limites), vínculo único `/comecar` → `?vincular=1` sem duplicar tenant, padrão `["Pix", "Dinheiro"]` no cardápio público de novos restaurantes e diagnóstico CTO consolidado das Waves 1–6.
- **Bloqueia agora (dependências externas / decisões do fundador):**
  1. Configurar `KOMA_PROVISIONING_API_TOKEN` no serviço `Kôma` do Railway para liberar `scripts/koma-provision.mjs --qa-lab` em produção (criação do QA Lab permanente **"Pizzaria Laboratório KÔMA"** sem sessão manual no Super Admin).
  2. Gerar/publicar nova tag de release do **KÔMA Print Android** a partir de `main` antes da homologação física no 3º cliente (tag `v1.1.0-preview` está obsoleta).
  3. Validar fisicamente celular Android + térmica Bluetooth no 3º cliente (`docs/operations/homologacao-fisica-bluetooth.md`).
- **Pode ficar para depois:** Decisão FinOps sobre serviços auxiliares no Railway (`evolution-api` com volume de 5 GB, `Postgres` e `Redis` paralelos ao Supabase), mover `IPRateLimiter` crítico para store compartilhado (Redis), dividir chunks pesados (`CaixaPanel` / `SuperAdminGate` / imagens Landing), e wrapper MCP fino de provisionamento apontando para `/api/provisioning/express`.

---

## Encerramento da Operação Scale Up — Consolidação Final, Desprovisionamento, Android v1.2.0 & Guia de Agentes

### Entregas Finais Integradas
1. **Motor Oficial de Desprovisionamento e Desligamento Isolado (`backend/app/services/tenant_deprovisioning.py` + `scripts/koma-deprovision.mjs`):**
   - Rotas `POST /api/provisioning/tenants/{tenant_id}/deprovision` (modos `qa_purge` e `client_offboarding`, `dry_run` + `fingerprint` + confirmação literal) e `GET /api/provisioning/tenants/{tenant_id}/deprovision/verify`.
   - Proteção fail-closed: bloqueia IDs `{1, 6}`, grants `Founders` (`saas_commercial_grants.active`), assinaturas pagas ativas, `fiscal_documents` e pagamentos liquidados em `qa_purge`, preservando `super_admin_audit_logs` (FK desacoplada na migration `20261128scale1`) e garantindo política de não-reutilização de IDs históricos (`reusable: false`).
   - Status verificado do **Tenant ID 10 em produção** (somente leitura pública): `GET /api/cardapio-digital/public?restaurante_id=10` e `GET /cardapio/modificadores/publico/10` retornam `404 Restaurante não encontrado` (não existe restaurante público #10 ativo em produção). Auditoria de resíduos internos/auditoria na base oficial requer definir `KOMA_PROVISIONING_API_TOKEN` no Railway ou sessão Super Admin.
2. **Guia Operacional Único para Agentes Autorizados (`docs/operations/agent-operations-guide.md`):**
   - Consolida CLIs (`scripts/koma-provision.mjs`, `scripts/koma-deprovision.mjs`, `scripts/support-preflight.mjs`, `scripts/production-smoke.mjs`), endpoints reais, dry-runs, idempotência, tratamento de erros (`401/403/404/409/422/429`), regras de segurança e limites sem expor segredos.
3. **KÔMA Print Android `v1.2.0` (`versionCode = 3`) & Estabilidade CI/UX:**
   - Bump `1.2.0` em `print-android/app/build.gradle.kts`, correção da race condition de `pg_isready` em `.github/workflows/quality-gate.yml`, correção de truncamento do cabeçalho `"Confira seu pedido"` em `390px` (`CardapioDigital.tsx`) e redução de ruído de reconexão WebSocket no console (`App.tsx`).

### Pendências Finais Restantes (Transferência para Homologação Fundador + KÔM.A.I.)
- **Atualizado no Checkpoint Final:** ver seção abaixo e [`docs/operations/scale-up-architecture-and-cto-diagnosis.md`](./scale-up-architecture-and-cto-diagnosis.md).

---

## Checkpoint Final — Prontidão para Homologação Independente (Fundador + Komandinha)

1. **Separação estrita de escopos e identidade de agentes (`backend/app/services/agent_auth.py`):**
   - `KOMA_AGENT_READ_TOKEN` (`agent:read`), `KOMA_PROVISIONING_API_TOKEN` (`agent:read`, `agent:provision`), `KOMA_OFFBOARDING_API_TOKEN` (`agent:read`, `agent:deprovision_offboard`), `KOMA_DEPROVISIONING_API_TOKEN` (`agent:read`, `agent:deprovision_offboard`, `agent:deprovision_qa_purge`) e `KOMA_AGENT_TOKENS_JSON` (rotação e revogação por agente).
   - Identidade gravada em auditoria derivada do slot autenticado + fingerprint SHA-256; `X-Provisioning-Actor` é apenas metadado declarativo.
2. **Limpeza verificada de Supabase Storage no desligamento (`backend/app/services/tenant_deprovisioning.py`):**
   - Inventaria logos, banners, imagens primárias, galeria e `product_image_retirements`; valida posse `<tenant_id>/(products|logo|banner)/<arquivo>` e ausência de referência cross-tenant antes de remover por objeto no `qa_purge`, registra `TENANT_STORAGE_CLEANUP`, suporta `--retry-storage` e preserva assets em `client_offboarding`.
3. **Consistência comercial & multi-loja (`universal_provisioning.py`):**
   - Novos tenants nascem com `formas_pagamento_aceitas=["Dinheiro"]` (modalidade imediatamente recebível sem setup prévio; `"Pix"` habilitado ao conectar Mercado Pago ou Pix Direto).
   - `POST /api/provisioning/public/start` continua bloqueando `409 Conflict` para anônimos com e-mail duplicado, mas libera donos já autenticados (`Authorization: Bearer <owner_jwt>`) para cadastrar estabelecimento adicional com seu e-mail.
4. **Expansão do servidor MCP ao vivo para a Komandinha (`backend/app/mcp_edge.py` + `mcp_ops_queries.py`):**
   - Novas ferramentas READ ONLY sem PII sob `mcp:ops:read`: `ops_list_restaurants`, `ops_get_restaurant_readiness`, `ops_preview_restaurant_provisioning` e `ops_verify_tenant_deprovision`, além dos endpoints HTTP `GET /api/provisioning/tenants` e `GET /api/provisioning/tenants/{id}/readiness`.
5. **Ativação comercial autônoma & documentação consolidada:**
   - Configurada liberação autônoma em produção (`KOMA_SAAS_MANUAL_RELEASE_REQUIRED=false`), mantendo Super Admin para exceções e preservando condições `Founders` (`R$ 79,90`).
   - Guia completo de operação + Blueprint Pizzaria em [`docs/operations/agent-operations-guide.md`](./agent-operations-guide.md) e Diagnóstico CTO + FinOps + Android consolidado em [`docs/operations/scale-up-architecture-and-cto-diagnosis.md`](./scale-up-architecture-and-cto-diagnosis.md).

---

## Missão KÔMA CENTRAL (02/12/2026 — Evidências em Bancada / Simulação, Pré-PR)

- **Estado de entrega:** consolidado no branch `feat/koma-central-qa` (aguardando PR e checks obrigatórios de CI; não publicado em produção; tenant ID 6 não tocado).
- **Arquitetura & Segurança entregues e verificadas em bancada:**
  - Schema `20261202central1` com `ENABLE` + `FORCE ROW LEVEL SECURITY` em `managed_devices`, `remote_device_commands` e `super_admin_incident_states`, mais `super_admin_operators` e `device_app_releases`.
  - RBAC de 6 papéis (`founder`, `engineering`, `support`, `finance`, `commercial`, `ai_agent`) com confirmação obrigatória de impacto (`dry_run` + `confirm_impact`) e auditoria em `SuperAdminAuditLog`.
  - Motor de comandos remotos (`remote_command_engine.py`) em catálogo fechado tipado (HMAC-SHA256 + `nonce` + TTL + bloqueio de v1 incompatível sem corromper `PrintJob`), ponte v2 em `print_agents.py`, heartbeat em `smartpos.py` e cliente `print-agent/remote_commands.py` (allowlist HTTPS + SHA-256 + sanitização de logs sem shell/eval).
  - Central de Suporte (agrupamento de incidentes, `ack` vs `resolve` com evidência >= 10 chars, 9 playbooks fechados, rebaixamento de agentes não primários >7d para `LOW`), 5 relatórios canônicos com `value: null`/`dataQuality: "unavailable"` (nunca `0`) e CSV seguro contra CSV injection, separação financeira dos 3 domínios, fix das contradições Asaas/onboarding e nova UI de 8 áreas em `src/super-admin/`.
- **Bateria executada no branch integrado `feat/koma-central-qa`:**
  - **PG17 Docker efêmero (`worker_test` sem bypassrls):** `alembic upgrade head -> downgrade -1 -> upgrade head` (`20261202central1`), `test_central_control_rls_postgres.py` (`2/2`), `test_super_admin_incidents_postgres.py` (`1/1`), `test_security_rls_postgres.py` (`1/1`), `test_koma_central_e2e_scenarios.py` (`11/11` cobrindo os 14 cenários).
  - **SQLite:** `255 passed, 1 skipped` (PG17-only) + `167 passed` (`test_print_agents.py` + `test_smartpos*.py`).
  - **Frontend & Browser (com APIs simuladas):** `npm run lint`, `npm run test:unit` (`1557/1557`), `npm run build`, `npm run audit:perf`, `npm run audit:light` e `playwright test e2e/super-admin*.spec.ts` (`34/34` em `mobile-390` e `desktop-1366`, temas claro/escuro, sem overflow horizontal).
- **Limitações físicas explícitas (não homologado em hardware real):**
  - Módulos Kotlin (`print-android/` e `smartpos-android/`) não compilados localmente neste container por ausência de Gradle/Android SDK; dependem do workflow Gradle no CI e de teste físico em aparelho real.
  - SmartPOS (PagBank A930/GPOS700/adquirentes) permanece restrito ao SDK de pagamento/impressão local e às lojas fechadas da adquirente (sem instalação silenciosa ou controle de SO pelo KÔMA).
  - Android comum exige confirmação local do operador para instalação/atualização de APK (`requires_local_confirmation`).
  - Atualização autônoma Windows/Linux via `print-agent` e impressão térmica física pós-comando remoto ainda exigem prova em bancada física antes de marcar homologação operacional.


## KÔMA Central — retomada de 02/12/2026

Entrega dos PRs #1628/#1629 recupera `df680c6d`, preservando #1630. Backend
candidato `19641314`: permissões aplicadas às rotas legadas, confirmação assinada
vinculada a estado, concorrência ACK/cancelamento, journal durável e substituição
pela autoridade canônica da impressão. A interface de oito áreas sincroniza
prévia, token, idempotência, expiração, negativas e ação dedicada de revogação.

Validação local da retomada: 425 testes backend aprovados (1 PG ignorado nessa
rodada SQLite e exercitado separadamente), 45 regressões finais de impacto e
playbooks, 252 Print Agent aprovados com 29 dependentes de plataforma ignorados,
1.564 unitários frontend, lint/build/audit:perf/audit:light e 40 cenários
Playwright desktop 1366/mobile 390 em claro/escuro com APIs simuladas. PostgreSQL
17 temporário: migration upgrade/downgrade/upgrade, RLS e disputa ACK/cancelamento
(4 testes), incidentes/segurança/14 cenários (13 testes) aprovados. Stress SmartPOS
(5) e billing (4) aprovados isoladamente: fixtures antigas removem schema SQLite.
O container temporário foi removido.

Não aumentar percentuais de homologação. Impressão física USB/Bluetooth,
pacotes instalados Windows/Linux, APKs em aparelhos reais e distribuição por
adquirente continuam pendentes. Worker sem instalador autônomo; staging não é
instalação e limpeza não prova rollback. Fila genérica e playbook alternativo
não revogam vínculo: usar ação dedicada com permissão e prévia assinada.
Nenhuma escrita em produção ou teste no ID 6 durante essa validação.

A [matriz de dispositivos](../engineering/remote-device-management-matrix.md)
detalha comandos disponíveis/bloqueados e fontes oficiais PagBank, Stone e Cielo.
Contas individuais e MCP de leitura têm contratos preparados, sem criar
credenciais, ativar mensagens Slack ou declarar novas ferramentas publicadas.
Merge, migration e SHA servido são evidências separadas; consultar PRs e deploy.

### B1/B13 · Links de suporte e navegador confiável (02/12/2026)

- Baseline `57df2847` / API `61420d49`: retorno contextual e alias `/?go=` mantidos; rota pública de retomada respondeu HTTP 200 sem cookie. Isso não comprova sessão autenticada nem liberação geral.
- Piloto D8 em Chrome na nuvem: seis destinos e alias legado abriram corretamente após lembrar a conta; fechar e reabrir abas retomou a sessão, e Sair voltou a exigir login. Aceite de rollout ainda exige evidência dos checks no candidato, saúde pós-publicação e reversão para o login convencional. Android/WhatsApp e iOS/PWA físicos continuam separados da evidência automatizada. Consulte o [runbook](../engineering/operator-browser-pilot.md).

## KÔMA MCP V2 — continuidade, veracidade e conhecimento (07/12/2026)

- **Entregas integradas:** PR `#1777` (OAuth V2 multi-operador/multi-cliente, KV->DO `migration.mjs`, paridade `CORE_TOOL_SPECS`), PR `#1779` (envelope `veracity`, janela móvel de 15 min para timeout do pool DB, singleflight/orçamento SQL e carga 5/10/20 agentes), PR `#1782` (6 jornadas consolidadas READ ONLY + Asaas em `ops_get_restaurant_billing_and_contract` + `guided_support`), PR `#1784` (índice institucional versionado em `backend/mcp-knowledge-index.json`, MCP Resources/Prompts e busca paginada segura) e PR de fechamento (auto-observabilidade, coordenação HTTP + board READ ONLY, registro na Central 360° e `scripts/mcp-continuity-soak.mjs`).
- **Limites preservados:** `/mcp` permanece estritamente `SET LOCAL TRANSACTION READ ONLY` e zero PII; tenant `ID 6` segue protegido sem escritas sintéticas; Worker `koma-mcp-oauth-staging` (`b5876077`) não foi republicado e o cutover KV->DO aguarda autorização explícita do fundador.

---

## Ondas 1, 2 e 3 — Consolidação Operacional e Bancada PG17 (15/12/2026)

Base verificada: `origin/main` (`d3ccbd262`). Todos os PRs `#1836`–`#1844` encontram-se em estado **`integrado`** na `main` (ainda não declarados `publicado` nem `homologado` em produção/aparelho real). Tenant ID 6 preservado intacto e R$ 0 adicional de infraestrutura.

Estados utilizados estritamente: `proposto` · `implementado local` · `integrado` · `publicado` · `homologado` · `bloqueado`.

### Diagnóstico B2/B11 — Bancada Sintética PG17.11 (Pré vs Pós-Onda 3, PR #1841)

- **Escopo da medição:** bancada PostgreSQL 17.11 descartável local (`pool=4+0`, `timeout=15s`, `--sim-rtt-ms 25 --extra-stages`, role restrita `worker_test` sem bypassRLS, container destruído após a execução). **Não equivale a carga ou capacidade em produção**, não altera limites do plano Hobby e depende de deploy + aplicação da migration `20261215b11o3` em produção.
- **Achado operacional somente leitura no Railway (24h pré-Onda 3):** `11.869` `2xx`, `10.309` `4xx` (`10.227` respostas `401`, sendo `6.575` em `/api/print-agents/jobs/claim-batch` e `3.625` em `/api/print-agents/heartbeat` = `45,8%` do tráfego observado). O PR `#1841` introduziu cache in-process de `1800s` exclusivamente para tokens inválidos em `print_agents.py`, preservando compatibilidade com agentes v1/v2 instalados.

| Cenário (`pool=4+0, RTT=25ms`) | Baseline pré-Onda 3 (`3d9422397`) | Pós-Onda 3 ([PR #1841](https://github.com/Georlan/sistema-gourmet-bistro/pull/1841) / `ead651979`) | Ganho observado em bancada |
|---|---|---|---|
| `stage_a` (1 loja, `conc=8`) | `p95: 2879.66 ms` · `4.76 rps` · `409 SQLs` · `40 chk` | `p95: 1497.38 ms` · `7.88 rps` · `318 SQLs` · `28 chk` | `-48,0%` no `p95` / `+65,5%` RPS |
| `stage_b` (10 lojas, `conc=24`) | `p95: 4561.58 ms` · `6.23 rps` · `1111 SQLs` · `121 chk` | `p95: 3310.19 ms` · `8.27 rps` · `851 SQLs` · `79 chk` | `-27,4%` no `p95` / `+32,7%` RPS |
| `stage_25_tenants` (25 lojas, `conc=24`) | `p95: 4627.52 ms` · `6.14 rps` · `954 SQLs` · `102 chk` | `p95: 3078.28 ms` · `8.15 rps` · `719 SQLs` · `61 chk` | `-33,5%` no `p95` / `+32,7%` RPS |
| `stage_50_tenants` (50 lojas, `conc=50`) | `p95: 8415.07 ms` · `6.62 rps` · `1889 SQLs` · `205 chk` | `p95: 6332.09 ms` · `8.57 rps` · `1436 SQLs` · `129 chk` | `-24,8%` no `p95` / `+29,5%` RPS |
| `stage_c` (100 lojas, `conc=50`) | `p95: 9342.05 ms` · `6.07 rps` · `3659 SQLs` · `436 chk` | `p95: 6842.12 ms` · `7.91 rps` · `2796 SQLs` · `264 chk` | `-26,8%` no `p95` / `+30,3%` RPS (`admit p95: 7307 -> 5353 ms`, `timeouts=0`, `duplicates=0`) |
| Endpoints & Auditoria PG17 | `pdv_venda_direta: 56` SQLs; `91` RLS sem InitPlan; `4` índices duplicados | `pdv_venda_direta: 37` SQLs (`1710 -> 1120 ms`); `0` RLS sem InitPlan; `0` índices duplicados (`20261215b11o3`) | `-34%` SQLs no PDV + auditoria RLS/índices zerada na bancada |

### Operação de IA, Segurança Defensiva e Cobertura Perdida (PRs #1842 e #1843)

- **Manutenção & Contrato IA Ops ([PR #1842](https://github.com/Georlan/sistema-gourmet-bistro/pull/1842) / `223a1e99a`):** `scripts/lib/ops-contract.mjs` formaliza `Prévia -> Confirmação -> Aplicação` com re-hash canônico e `deepFreeze`, `scripts/ops-index.mjs` cataloga `19/19` entrypoints operacionais, proteção de bloqueio contra Tenant ID 6 confirmada e documentação consolidada em [`docs/operations/ai-maintenance-and-conversational-ops.md`](./ai-maintenance-and-conversational-ops.md).
- **Segurança Defensiva & Telemetria zero-PII ([PR #1843](https://github.com/Georlan/sistema-gourmet-bistro/pull/1843) / `d3ccbd262`):** RBAC e isolamento por `restaurante_id` reforçados em `backend/app/routes/estoque.py` e `backend/app/routes/tables.py`, analytics frontend zero-PII com lazy load (`jsRawBytes: 852632 <= 860000`) e `worker_telemetry.py` não bloqueante derivado também de falhas tratadas.
- **Cobertura perdida registrada (15/12/2026):** nos workers do swarm, os MCPs de **Supabase**, **PostHog** e **BeeFood** estiveram indisponíveis (sem acesso live a `pg_stat_statements`, Advisors de produção, RUM/Web Vitals ou consultas BeeFood), e `test_engineering_mcp.py` falhou na coleta local por ausência do pacote `mcp` no `.venv` compartilhado (validado no CI do GitHub Actions).

### Matriz de Rastreabilidade das Ondas 1, 2 e 3 (15/12/2026)

| Frente / Entrega | Estado | Agente | Data | SHA / PR | Evidência | Risco | Bloqueio | Próximo passo |
|---|---|---|---|---|---|---|---|---|
| **Onda 1 · Catálogo & Multi-cardápio** | `integrado` | `catalog-builder` (QA `#16`) | 15/12/2026 | `c5241f850` / [#1836](https://github.com/Georlan/sistema-gourmet-bistro/pull/1836) (`feat/onda1-catalog-ux`) | Editor por intenção, Escape/foco, filtro `Sem preço`, badges multi-cardápio/turno, distinção variação/inclusa/pago; `focus:check -- --e2e` (12/12) + 24/24 E2E (`390px`/`1366px`) | `marmitaria-product-onboarding` e `marmitaria-free-garnishes` preexistentes continuam falhando na `main` | Sem validação em loja publicada | Confirmar deploy Cloudflare Pages e corrigir os 2 specs preexistentes |
| **Onda 2 · Cardápio Digital & Tracking** | `integrado` | `public-menu` (QA `#57`) | 15/12/2026 | `1efc789a6` / [#1837](https://github.com/Georlan/sistema-gourmet-bistro/pull/1837) | `106 passed, 16 skipped` (viewport) + `16 passed` acessibilidade/Marmitaria | Comportamento sob rede móvel intermitente em aparelho real | Sem homologação em aparelho real | Validar jornada mobile pós-deploy |
| **Onda 2 · PDV, Caixa, Salão, KDS & Turno** | `integrado` | `pdv-kitchen` (QA `#57`) | 15/12/2026 | `c5e7eee3b` / [#1838](https://github.com/Georlan/sistema-gourmet-bistro/pull/1838) | `85 passed, 13 skipped` + `97 passed, 13 skipped` recovery em `390px`/`1366px` | Resiliência em turno real com perda de rede não exercitada em campo | Sem publicação/validação de balcão real | Conferir deploy e executar smoke não destrutivo |
| **Onda 2 · Garçom Onda 3 & Entregador** | `integrado` (código) / `bloqueado` (campo) | `waiter-courier` (QA `#57`) | 15/12/2026 | `6827b942d` / [#1839](https://github.com/Georlan/sistema-gourmet-bistro/pull/1839) | `AWAITING_PAYMENT`, `Só prontos`, trava duplo toque, `Já pago` vs `Receber na entrega`, reconciliação `409`/`404`; `116 passed` + `167 passed, 7 skipped` | Falhas em Wi-Fi/4G real e hardware não comprovadas | Hardware/Wi-Fi real ainda `bloqueado`/não homologado | Realizar piloto controlado em aparelho e rede reais |
| **Onda 2 · Navegação Fricções 2/3 & DS/A11y** | `integrado` | `ds-legacy` (QA `#57`) | 15/12/2026 | `662c564ae` / [#1840](https://github.com/Georlan/sistema-gourmet-bistro/pull/1840) | `equipe_entregadores`, `aria-current`, busca de planos superiores, remoção de atalho `Fiscal` em `CashierOnboardingShortcut`, `theme-init.js` IP, `audit:light`/`audit:perf`, `45 passed, 1 skipped` + `110 passed, 2 skipped` | Header superior do `CaixaPanel` ainda exibe `Vendas` ao abrir `Equipe -> Entregadores` via `operacao:entregadores` | Ressalva não bloqueante no header e validação de uso real pendente | Ajustar título do header e validar agrupamentos em uso real |
| **Onda 3 · Escala B2/B11 PG17.11** | `integrado` | `ops-scale-telemetry` (QA `#56`/`#57`) | 15/12/2026 | `ead651979` / [#1841](https://github.com/Georlan/sistema-gourmet-bistro/pull/1841) | `pool=4+0, RTT=25ms`: 100 lojas `p95: 9342 -> 6842 ms`, RPS `6.07 -> 7.91`, 1 loja `p95: 2880 -> 1497 ms`, `pdv_venda_direta 56 -> 37` SQLs, `91 -> 0` RLS InitPlan, `4 -> 0` dup idx (`20261215b11o3`); `182 passed` + `7 passed` | Bancada sintética PG17 não equivale a carga real de produção | Deploy Railway + aplicação da migration `20261215b11o3` em produção pendentes | Acompanhar deploy/migration e checar `/health` em leitura |
| **Onda 3 · IA Ops & Contrato de Execução** | `integrado` | `ai-ops` (QA `#64`) | 15/12/2026 | `223a1e99a` / [#1842](https://github.com/Georlan/sistema-gourmet-bistro/pull/1842) | `ops-contract.mjs` (`Prévia -> Confirmação -> Aplicação` com re-hash + `deepFreeze`), `ops-index.mjs` (`19/19`), bloqueio ID 6, `15/15` `production-deploy-gate.test.mjs`, `15 passed` `ops*.test.ts` | Scripts novos criados sem registro no catálogo | `.venv`/Python ausente naquele worktree | Manter `ops-index.mjs --verify` nos checks operacionais |
| **Onda 3 · Segurança & Telemetria zero-PII** | `integrado` | `security-telemetry` (QA `#69`) | 15/12/2026 | `d3ccbd262` / [#1843](https://github.com/Georlan/sistema-gourmet-bistro/pull/1843) | `estoque.py`/`tables.py` RBAC/tenant isolation, analytics zero-PII + lazy load (`jsRawBytes: 852632 <= 860000`), `worker_telemetry.py` não bloqueante, `85 passed` + `20 passed` + CI verde | Cobertura perdida: MCPs Supabase/PostHog/BeeFood indisponíveis nos workers e `test_engineering_mcp.py` sem `mcp` no `.venv` local (testado no CI) | Deploy e leitura live de saúde/PostHog pendentes | Validar publicação e ausência de PII em eventos após deploy |
| **Onda 3 · Ativação 1º Item, QR & Landing** | `integrado` | `marketing-activation` (QA `#64`) | 15/12/2026 | `14f142d7d` / [#1844](https://github.com/Georlan/sistema-gourmet-bistro/pull/1844) | 1º item inline preservando categorias + parser BRL rigoroso, QR PNG+WhatsApp, landing alinhada ao `product-contract.json` (`2026-11-business-v4`), `94/94` E2E + `audit:light` + `audit:perf` | Conversão real pós-mudança ainda não medida | Deploy Cloudflare Pages e coleta de métricas propostos pendentes | Confirmar deploy e avaliar implantação da telemetria |
| **Onda 3 · Métricas de Ativação (funil sem PII)** | `proposto` | `marketing-activation` | 15/12/2026 | — (proposta associada ao [#1844](https://github.com/Georlan/sistema-gourmet-bistro/pull/1844)) | Proposta de eventos sem PII (`onboarding_viewed` -> `steps.catalog` por método -> `configurationComplete` -> ações QR/WhatsApp -> 1º pedido) | Mistura com sessões de QA/ID 6 se filtro não for explícito | Aguarda priorização e implementação coordenada em `src/analytics/` | Implementar em PR dedicado com `@security-telemetry` |

---

## Missão P0 — Frente A2 (Escalabilidade PG17) e Frente C (FinOps Railway, 16/12/2026)

Base verificada: `origin/main` (`e3a23e501`), branch `perf/p0-pg17-scale-and-finops`.

### Frente A2 — Redução de roundtrips SQL e checkouts em PG17 (`RTT=25ms`, `pool=4+0`)

1. **Cardápio público (`GET /api/cardapio-digital/public`):** `public_tenant_scope(..., fast_numeric_id=True)` evita a consulta prévia `koma_internal.resolve_public_restaurant` + `db.rollback()` quando `restaurante_id` é inteiro positivo (`1..2147483647`) e `slug` está ausente, pois `obter_cardapio_publico` valida imediatamente `Restaurante.id == rest_id` sob RLS (`2 -> 1` checkouts, `16 -> 14` SQLs, `505.81 -> 431.26 ms`).
2. **Caixa/Kanban (`GET /comandas/detalhes/todos`):** remoção da carga duplicada de `Lancamento.itens` (`selectinload(Comanda.lancamentos)` + `set_committed_value` a partir de `Comanda.itens` já carregados; `10 -> 9` SQLs, `330.35 -> 287.17 ms`).
3. **Core de Impressão (`enqueue_print_job`):** em PostgreSQL, `INSERT ... ON CONFLICT (restaurante_id, idempotency_key) DO NOTHING RETURNING *` elimina `SAVEPOINT`/`RELEASE SAVEPOINT` (`db.begin_nested()`) por item enfileirado (`-2` roundtrips por pedido).
4. **Gate de venda (`new_sales_allowed`):** `outerjoin(SaaSSubscription)` a partir de `Restaurante` popula `_koma_restaurant_snapshot_by_rid` mesmo sem assinatura ativa, evitando reconsultas de `Restaurante` na impressão/outbox (`pdv_venda_direta`: `37 -> 33` SQLs, `1232.79 -> 1092.25 ms`).

| Cenário (`RTT=25ms`, PG17 isolado) | Antes (`pool=4+0`) | Depois (`pool=4+0`) | Sensibilidade (`pool=8+4`, Supavisor) |
|---|---|---|---|
| `stage_a` (1 loja, `conc=8`, 24 reqs) | `p50: 646.62 ms` · `p95: 1902.59 ms` · `p99: 2134.29 ms` · `7.28 rps` · `313 SQLs` · `28 chk` | `p50: 655.54 ms` · `p95: 1312.47 ms` (**`-31.0%`**) · `p99: 1398.63 ms` · `8.73 rps` · `290 SQLs` · `24 chk` | `p95: 1592.53 ms` · `8.72 rps` · `0 slow_waits` |
| `stage_b` (10 lojas, `conc=24`, 60 reqs) | `p50: 2677.34 ms` · `p95: 3522.82 ms` · `p99: 3883.59 ms` · `7.63 rps` · `851 SQLs` · `79 chk` | `p50: 2258.61 ms` · `p95: 2994.08 ms` (**`-15.0%`**) · `p99: 3143.72 ms` · `8.74 rps` · `781 SQLs` · `69 chk` | `p95: 1972.43 ms` · `16.07 rps` · `0 slow_waits` |
| `stage_25_tenants` (25 lojas, `conc=24`, 50 reqs) | `p50: 2448.75 ms` · `p95: 3160.81 ms` · `p99: 3732.24 ms` · `7.80 rps` · `723 SQLs` · `61 chk` | `p50: 2239.05 ms` · `p95: 2980.67 ms` (**`-5.7%`**) · `p99: 3117.95 ms` · `8.85 rps` · `652 SQLs` · `52 chk` | `p95: 1892.01 ms` · `15.60 rps` · `0 slow_waits` |
| `stage_50_tenants` (50 lojas, `conc=50`, 100 reqs) | `p50: 5074.15 ms` · `p95: 6506.58 ms` · `p99: 7191.06 ms` · `8.52 rps` · `1432 SQLs` · `129 chk` | `p50: 4843.58 ms` · `p95: 6089.33 ms` (**`-6.4%`**) · `p99: 6317.57 ms` · `9.10 rps` · `1329 SQLs` · `112 chk` | `p95: 3495.20 ms` · `16.13 rps` · `2 slow_waits` |
| `stage_c` (100 lojas, `conc=50`, 180 reqs) | `p50: 6100.96 ms` · `p95: 7186.84 ms` · `p99: 7401.47 ms` · `7.59 rps` · `2796 SQLs` · `264 chk` | `p50: 5615.01 ms` · `p95: 6487.55 ms` (**`-9.7%`**) · `p99: 6664.90 ms` · `8.44 rps` · `2586 SQLs` · `234 chk` | `p95: 3795.62 ms` · `16.45 rps` · `3 slow_waits` |

> Nota de capacidade: com `pool=4+0` e `RTT=25ms`, 50 requisições concorrentes ficam limitadas pela Lei de Little atrás das 4 conexões (`wait_ms p95 = 784.63 ms`). Ao escalar para 25–100 lojas via Supavisor Transaction Pooler (porta 6543), elevar `DB_POOL_SIZE=8` / `DB_MAX_OVERFLOW=4` reduz `wait_ms p95` para `387.04 ms` e `stage_c p95` para `3.80 s` sem custo adicional de réplica no Railway.

### Frente C — Achados FinOps Railway (somente leitura em `passionate-truth`, `16/12/2026`)

- **Fatura e projeção (`get-bill`, ciclo `2026-12-10 → 2027-01-10`, 19,6% decorrido):** uso acumulado de `$1.31` (containers/volumes), crédito incluso `-$1.31`, plano Hobby `$5.00`, projeção `$3.51` (fatura projetada `$5.00`, alerta `$5.00`, Agent `$0.00` com teto rígido `$0.00`). Faturas anteriores: `$6.00` (11/12), `$5.92` (10/11), `$13.51` (10/10).
- **Serviço legado 24/7 candidato a corte (`describe-environment` / `describe-service`):** `pre-purge-backup-20260916` (`b88eb31b`, `postgres-ssl:18`, 1 réplica em `sfo`, deployado em `2026-09-16`, sem volume anexado) + bucket `pre-purge-backup-20260916` (`sjc`, `$0.00` atual). Validar exportação/retenção e desligar o container 24/7 reduz desperdício imediato de RAM/CPU.
- **Volume órfão (`describe-environment`):** `sistema-gourmet-bistro-volume` (`771f6abb`, `500 MB`, `sfo`, `unattached`). Verificar conteúdo antes de remover (`~$0.075/mês`).
- **Conjunto auxiliar WhatsApp (`evolution-api` + `Postgres` + `Redis` + `Postgres S3 Backup`):** `evolution-api` (`5000 MB` volume `~$0.75/mês`) + `Postgres` (`500 MB` volume) + `Redis` (`500 MB` volume) + cron `Postgres S3 Backup` (`0 3 * * *`). Preservar até concluir a paridade Web Push + tracking nativo descrita no Checkpoint B11 acima.
- **Backups (`list-service-backups`):** `Postgres` do Railway possui 1 backup manual/pré-patch (`Pre-Security-Patch Backup`, `2026-12-12`, `127 MB`, expira `2027-01-11`, `Schedules: none`) complementado pelo cron S3 diário. O banco autoritativo do KÔMA permanece no Supabase.
