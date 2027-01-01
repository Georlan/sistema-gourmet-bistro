# GUIA VIVO DE EVOLUÇÃO KÔMA — PLANO MESTRE B0–B18 (inventário v3; histórico v2.0)

**Guia de acompanhamento estratégico, arquitetural e de homologação. Não é fonte canônica do produto.** Se houver divergência, prevalecem código, configuração, contratos e testes versionados na `main`; oferta aceita e ativação em produção exigem evidência própria.
**Repositório:** `Georlan/sistema-gourmet-bistro` (`main`)  
**Versão da metodologia:** `v2.0` (3 dimensões: Escopo Original `v1.0` + Escopo Ampliado `v2.0` + Homologação Operacional)  
**Baseline histórica da auditoria e das pontuações:** 28/11/2026 (00:40 BRT / 03:40 UTC).\
**SHA da auditoria histórica:** `e84d1429a9037b0bc92bd7929e57221e10547b64`.\
**Referência histórica da Seção L.7:** 30/11/2026, [main `fd8beeda`](https://github.com/Georlan/sistema-gourmet-bistro/commit/fd8beedac07691ce6107b84ed889b63c8ff4c74b). Ver também a [revisão de estabilidade de 04/12](#revisão-de-estabilidade-em-04122026).
**Base histórica preservada:** Auditoria independente ChatGPT de 22/11/2026 sobre SHA `96d3729f949ca3ff0f395777bdc37177000904dc`

---

**Escopo prospectivo e Auditoria Integral v3 (16/12/2026):** consultar a [Seção M](#se%C3%A7%C3%A3o-m--invent%C3%A1rio-mestre-de-capacidades-16122026-revis%C3%A3o-de-escopo-v3) para o inventário B0–B18, a [Seção N](#se%C3%A7%C3%A3o-n--auditoria-integral-b0b18-16122026--guia-vivo-v3) e o inventário estruturado [`guia-vivo-v3-inventory.json`](./guia-vivo-v3-inventory.json) para as notas consolidadas atuais de B0–B18. As tabelas numéricas `v2.0` abaixo são preservadas exclusivamente como histórico. A Seção N é o retrato auditado em 16/12, não um painel operacional em tempo real.

**Corte operacional atualizado em 28/12/2026:** [Painel B0–B18 e prioridades](#painel-de-situação-b0b18-28122026) · [Reconciliação integral dos PRs e evidências](./guia-vivo-reconciliacao-2026-12-28.md). Main e release confirmadas em `72544fbc727e`; preservadas as notas históricas de 16/12.

**Situação vigente do iFood:** consulte [B7](#b7--integrações-oficiais-com-marketplaces-foco-principal-ifood). As notas de B7 nas auditorias anteriores não representam a situação operacional atual.

## B14 — Conformidade jurídica, regulatória e governança

A frente transversal acompanha obrigações e evidências de B0–B13. Consultar a [matriz B14 e critérios de liberação](../legal/b14-conformidade.md) para decisões de oferta, privacidade e fiscal.

## Direção Permanente de Produto e Arquitetura

- **Visão:** Sistema universal de gestão gastronômica com experiências especializadas conforme o modelo de operação de cada restaurante — *"Completo internamente, simples para quem opera."*
- **Segmentos-alvo progressivos:** hamburguerias, pizzarias, marmitarias, à la carte, restaurantes populares, prato feito/executivo, self-service, buffets por peso, buffets de preço fixo, churrascarias, rodízios, japoneses, bares, cafeterias, açaíterias, sorveterias, padarias, redes e franquias.
- **Arquitetura Universal dos 5 Modelos de Venda** (compartilhando o **mesmo** catálogo, identidade de produto, núcleo de pedidos, comandas, Caixa, precificação autoritativa, pagamentos, estoque, auditoria, fiscal e relatórios — proibido construir arquiteturas paralelas por segmento):
  1. **Venda por unidade** (ex.: hambúrguer, bebida).
  2. **Venda por peso** (ex.: self-service, buffet por kg, açaí por peso).
  3. **Venda por pessoa** (ex.: rodízio, buffet livre preço fixo).
  4. **Venda por composição a preço fixo** (ex.: marmitaria, prato feito, prato executivo).
  5. **Venda mista** (ex.: rodízio com bebidas cobradas separadamente; buffet por peso + sobremesa unitária).
- **Meta do Plano Mestre:** evoluir progressivamente os **14 blocos oficiais (B0–B13)** até `>= 90%` do escopo aprovado, sem ignorar requisitos essenciais de segurança, integridade financeira ou homologação operacional.

---

## Metodologia de Evolução (v2.0)

Cada bloco é avaliado separadamente em **três dimensões**, preservando o histórico sem reduzir silenciosamente pontuações anteriores quando o denominador é ampliado:

1. **A. Escopo Original (`v1.0`):** critérios anteriores à ampliação de 24/11/2026, permitindo comparação histórica direta contra a auditoria de 22/11/2026 (`96d3729f`).
2. **B. Escopo Ampliado (`v2.0`):** incorpora os novos requisitos oficiais (5 modelos de venda, rodízio, balanças, prato por peso, prato feito dedicado, produção por lote/rendimento, DRE/CP/CR, TEF/Pinpad, recuperação integral de dependências, contingência offline e migração de concorrentes).
3. **C. Homologação Operacional:** mede comprovação real em produção, hardware físico, serviços externos (SEFAZ, adquirentes, iFood) e cenários reais de falha.

**Níveis de atendimento:** `0%` (inexistente/não identificado) · `25%` (preparação arquitetural comprovada) · `50%` (implementação parcial) · `75%` (funcional com testes relevantes, validação incompleta) · `100%` (atendido e homologado conforme sua natureza).  
**Fórmula:** `Progresso = Σ (peso_i × nível_i) / 100`, com `Σ peso_i = 100` por dimensão.  
**Trava anti-inflação:** proibido atribuir `>= 90%` a qualquer bloco com dependência essencial não comprovada; proibido contar trabalho não integrado em `main` (PRs abertos/branches locais) como entrega da `main`.

---

# RELATÓRIO DE AUDITORIA PARA AVALIAÇÃO INDEPENDENTE (CHATGPT)

## Seção A — Referência da auditoria de 28/11/2026

- **Data / hora da consolidação:** 28/11/2026 (00:40 BRT / 03:40 UTC).
- **Branch canônica:** `origin/main`.
- **SHA completo da `origin/main`:** `e84d1429a9037b0bc92bd7929e57221e10547b64`.
- **Último commit na `origin/main`:** `fix(ci): resolve remaining Backend Full Suite SQLite lock, tenant collision and TestClient overhead (#1541)`.
- **Entregas recentes integradas sobre `9fd40904` (sem inflar percentuais fora de auditoria formal):**
  - **B8 Finance & Production Engine (`#1532` `384f56d0` + `#1539` `f8e01569`):** motor financeiro/estoque/produção integrado, migration `20261127b801` aplicada em produção (`38808ceb`), B8 encerrado administrativamente e mantido em manutenção e homologação operacional.
  - **Ondas de Scale Up (`#1519`, `#1521`, `#1524`, `#1537`, `#1540`):** impressão Bluetooth 58/80mm e operação mobile (`#1519`), motor de cadastro rápido e importador de cardápio (`#1521`), fast onboarding e presets por segmento (`#1524`), modo pizza meio-a-meio e QA mobile (`#1537`), provisionamento universal e cadastro sem atrito (`#1540` `aa8339cb`).
  - **Hardening, Suporte e CI (`#1529`–`#1531`, `#1534`–`#1536`, `#1541`):** RBAC e isolamento (`#1530`, `#1534`), playbook prático N1 (`#1535`, `#1536`), correção definitiva das 3 falhas do `Backend Full Suite` (`#1541` `e84d1429`).
  - **Estratégia (`#1538` `94d53801`):** Seção K incorporada ao Guia Vivo.
- **Estado histórico base (`24/11/2026`, `9fd40904`):** **19 commits/PRs** (`#1467`–`#1488`), detalhados abaixo:
  - **Entregas recentes integradas sobre `78588d60`:**
    - **PR `#1485`** (`c01e5f9b`): deep links contextuais de cliente/suporte (`?go=`) e guia de respostas rápidas WhatsApp (`docs/operations/whatsapp-quick-replies.md`, `cashierDeepLink.ts`, `deepLinkStorage.ts`, testes unitário e E2E).
    - **PR `#1486`** (`f03a9cec`): autodiagnóstico de tenant (`backend/app/services/support_diagnostics.py`), feedback contextual com error ring buffer (`supportCode.ts`), alerta Telegram e testes (`test_support_diagnostics_and_context.py`, `supportCodeBuffer.test.ts`).
    - **PR `#1488`** (`808e2815`): correção das 3 falhas do `Backend Full Suite` (run `45450622399`) sem enfraquecer asserções.
    - **PR `#1487`** (`9fd40904`): correção da regressão real P0 de `motoboysLoadState` (causa raiz das 8 falhas do `Browser Targeted Gate`, run `45458203059`), com `Browser targeted regressions` **verde** no merge.
- **Estado dos deployments (verificação somente leitura em 24/11/2026):**
  - **Railway (`passionate-truth` / `production`, região `sfo`):** serviço `Kôma` operacional em `SUCCESS` (verificado em `e93633b1` no `78588d6` e acompanhando os merges recentes da `main`). Serviços presentes no projeto: `Kôma`, `Postgres S3 Backup`, `pre-purge-backup-20260916` (ocioso), `evolution-api`, `Redis`, `Postgres`.
  - **Supabase (PostgreSQL 17):** **Security Advisors = 0 erros/warnings** (apenas 1 `INFO` intencional: `rls_enabled_no_policy` em `koma_internal.transaction_reset_backups`). **Performance Advisors:** `auth_rls_initplan = 0` (zerado pelo PR `#1479`!), **`duplicate_index = 4` (`WARN`)** ainda presentes em produção, `unindexed_foreign_keys = 34` (`INFO`), `unused_index = 75` (`INFO`).
  - **Cloudflare:** autenticado (`whoami` validado); `Cloudflare Pages` verde nos PRs `#1485`, `#1486`, `#1487` e `#1488`.
  - **GitHub Actions (`main`):** `Merge verdict`, `Browser targeted regressions`, `Gitleaks secret scan` e `Cloudflare Pages` **100% verdes** nos merges `#1487` e `#1488`. As 3 falhas do `Backend Full Suite` (`45450622399`) e as 8 falhas do `Browser Targeted Gate` (`45458203059`) foram investigadas, classificadas e corrigidas em PRs separados (`#1488` e `#1487`, detalhados na Seção F).
- **Fontes consultadas (exclusivamente leitura):** `origin/main` via `git show`/`git grep`/`git ls-tree` (isolado do working tree local que estava em `feat/cardapio-v2-header-polish`), `product-contract.json`, `AGENTS.md`, `docs/` completo, `backend/`, `src/`, `print-agent/`, `print-android/`, `smartpos-android/`, GitHub CLI (`gh pr list`, `gh run list`, `gh run view`), Railway MCP (`list-projects`, `list-services`, `list-deployments`), Supabase MCP (`list_migrations`, `get_advisors`), Cloudflare MCP (`whoami`).
- **Limitações explicitadas da investigação:**
  1. O arquivo histórico `GUIA_VIVO_EVOLUCAO_KOMA_B0_B13_2026-11-22_AUDITADO.md` **não foi localizado** em `origin/main` nem no filesystem local (`/home/testuser`), portanto os critérios da auditoria anterior foram reconstruídos a partir da base numérica oficial fornecida no prompt (média `65,71%` verificada aritmeticamente: `920,00 / 14 = 65,7143%`) e das evidências documentais presentes no repositório (`b1-final-homologation.md`, `b2-final-homologation.md`, `b11-scale-efficiency-engine.md`, etc.).
  2. Não foram executados testes destrutivos, escritas em produção, leituras de segredos/PII ou testes físicos em hardware (balanças, SmartPOS, impressoras térmicas).
  3. Não foi consultado o painel de faturamento/custos do Railway nem métricas RUM em tempo real do PostHog além dos números já consolidados em `docs/engineering/b11-scale-efficiency-engine.md` (24/11/2026).

---

## Seção B — Memória Atualizada e Persistência Real

Com transparência sobre o que **realmente persiste** entre sessões e ferramentas:

1. **Memória persistente global do Antigravity (carregada automaticamente em todas as sessões):**
   - Atualizado: `/home/testuser/.gemini/config/rules/perfil-operacional.md` (Seção 6 — KÔMA).
   - **Garantia de persistência:** **SIM (alta)** — injetado automaticamente em `<user_rules>` em toda nova conversa do Antigravity.
   - **O que foi preservado:** todas as preferências operacionais, regras de segurança, histórico de projetos e diretrizes anteriores permaneceram intactos; adicionou-se a referência canônica ao Plano Mestre B0–B13 (`v2.0`), aos 5 Modelos de Venda, à Metodologia de 3 Dimensões e ao documento canônico do repositório.
2. **Documento canônico do repositório (este arquivo):**
   - Criado: `docs/architecture/GUIA_VIVO_EVOLUCAO_KOMA_B0_B13.md`.
   - Referenciado na tabela de roteamento de `AGENTS.md`.
   - **Garantia de persistência:** **SIM (alta)** após integração do PR documental na branch canônica `main`, passando a ser fonte única compartilhada entre todas as máquinas, sessões e ferramentas de IA (Antigravity, ChatGPT, Codex).
3. **Knowledge Items (`/home/testuser/.gemini/antigravity/knowledge/`):**
   - Verificado: diretório existe apenas com `knowledge.lock` vazio e o runtime atual não expõe ferramenta nativa de gravação de Knowledge Items. Portanto **não** se afirma persistência via Knowledge Items.
4. **Recuperação por futuras sessões e outras IAs:**
   - **Antigravity:** lê automaticamente `/home/testuser/.gemini/config/rules/perfil-operacional.md` + `AGENTS.md` → abre `docs/architecture/GUIA_VIVO_EVOLUCAO_KOMA_B0_B13.md`.
   - **ChatGPT / Codex / outras ferramentas:** após o PR documental em `main`, basta apontar para `docs/architecture/GUIA_VIVO_EVOLUCAO_KOMA_B0_B13.md` na `main` (ou encaminhar este relatório).

---

## Seção C — Painel dos 14 Blocos (B0–B13)

*Verificação aritmética da base histórica (`22/11/2026`, SHA `96d3729f`): soma `920,00 / 14 = 65,7143%` (`65,71%`).*

| Bloco | Avaliação histórica (22/11) | Escopo original atual (`v1.0`) | Delta vs. histórico | Escopo ampliado atual (`v2.0`) | Homologação operacional | Confiança | Status |
|---|---:|---:|---:|---:|---:|---|---|
| **B0** — Infra, disponibilidade e FinOps | 76,25% | **77,50%** | +1,25 pp | **71,25%** | **67,50%** | Alta | Estável com pendências FinOps/DR integral |
| **B1** — Integridade e segurança | 88,75% | **88,75%** | 0,00 pp | **76,25%** | **70,00%** | Alta | Forte no núcleo; aberto p/ equipamentos/webhooks |
| **B2** — Performance e eficiência | 80,00% | **86,25%** | +6,25 pp | **76,25%** | **76,25%** | Alta | Forte ganho B11/V2; resta `create_order` e 4 dup idx |
| **B3** — Cardápio Digital e modelos comerciais | 78,75% | **81,25%** | +2,50 pp | **60,00%** | **73,75%** | Alta | V2 maduro + contratos tema verdes (`#1488`); sem peso/rodízio/PF dedicado |
| **B4** — Operação, Caixa, PDV, Garçom e KDS | 82,50% | **83,75%** | +1,25 pp | **53,75%** | **58,75%** | Alta | Núcleo forte + regressão motoboys corrigida (`#1487`); 4 modos ausentes |
| **B5** — Pagamentos e conciliação | 66,25% | **66,25%** | 0,00 pp | **53,75%** | **52,50%** | Alta | MP Pix OK; PagBank/SmartPOS/TEF/recebíveis pendentes |
| **B6** — SaaS, planos e onboarding técnico | 82,50% | **82,50%** | 0,00 pp | **77,50%** | **70,00%** | Alta | Base madura; falta templates ativos e SaaS billing homol. |
| **B7** — Marketplaces (iFood prioritário) | 5,00% | **5,00%** | 0,00 pp | **5,00%** | **0,00%** | Alta | Linha histórica v2.0; [estado vigente do B7](#b7--integrações-oficiais-com-marketplaces-foco-principal-ifood) |
| **B8** — Financeiro, estoque, custos e produção | 63,75% | **92,50%** | +28,75 pp | **91,25%** | **67,50%** | Alta | Motor CP/CR, DRE, Fluxo, CMV histórico, FEFO, XML de-para e Produção/Buffet implementados |
| **B9** — CRM, fidelização e crescimento | 77,50% | **77,50%** | 0,00 pp | **68,75%** | **57,50%** | Alta | LGPD e manual sólidos; automação WA desligada por flag |
| **B10** — Fiscal | 48,75% | **48,75%** | 0,00 pp | **40,00%** | **22,50%** | Alta | Fundação/cofre prontos; **0% emissão real SEFAZ** |
| **B11** — Escalabilidade contínua (1→100) | 48,75% | **77,50%** | +28,75 pp | **66,25%** | **62,50%** | Alta | Maior salto (PR1–PR6); falta 100 lojas em `RTT=25ms` |
| **B12** — Continuidade operacional e contingência | 56,25% | **62,50%** | +6,25 pp | **52,50%** | **52,50%** | Alta | Filas server-side e journals OK; **0% offline real** |
| **B13** — Implantação, suporte e sucesso do cliente | 65,00% | **72,50%** | +7,50 pp | **60,00%** | **60,00%** | Alta | Deep links (`#1485`) + autodiagnóstico (`#1486`); migração catálogo manual |
| **MÉDIA GERAL (14 blocos)** | **65,71%** | **71,61%** | **+5,90 pp** | **60,89%** | **56,52%** | — | **B8 atingiu >= 90% no escopo ampliado (91,25%); trava de homologação real mantida** |

### Revisão histórica das pontuações — B8, B11 e B13

#### 1. B8 antes do motor financeiro integrado (`63,75%` → `52,50%` original, `-11,25 pp` | `41,25%` ampliado | `45,00%` homologação)

Os critérios abaixo registram a avaliação anterior a #1532 e #1539. A [Seção D](#b8--financeiro-estoque-custos-e-produção) detalha os pesos e os três percentuais vigentes do painel.
- **Por que caiu no escopo original sem perda de código:** não houve regressão de código em B8; houve **correção metodológica baseada em inspeção direta do código em `origin/main`**:
  - *Critério 1 — Estoque, Insumos, Fichas Técnicas e Inventário (peso 30%, nível 75% → `22,50`):* `Insumo`, `ProdutoInsumo`, `inventory.py`, `inventory_count.py` e testes (`test_b8_estoque_integrity.py`) funcionam, mas `ProdutoInsumo` só vincula `Produto` — **opções de modificadores não possuem ficha técnica** (`backend/app/services/menu_intelligence.py:64`).
  - *Critério 2 — Compras e Importação XML NF-e de Entrada (peso 20%, nível 75% → `15,00`):* `POST /estoque/importar-xml` (`routes/estoque.py:55`) funciona e tem testes (`test_estoque_xml.py`), porém o matching é por slug exato sem de-para de unidade/embalagem nem geração de contas a pagar.
  - *Critério 3 — CMV, Custo Médio e Engenharia de Cardápio (peso 20%, nível 75% → `15,00`):* custo médio ponderado e `menu_intelligence.py` funcionam (otimizado no `#1478`), mas usam custo médio atual (não histórico da data da venda) e ignoram modificadores.
  - *Critério 4 — Contas a Pagar/Receber, Fluxo de Caixa e DRE Gerencial Real (peso 30%, nível 0% → `0,00`):* **causa central da redução de `-11,25 pp`**. `product-contract.json` (`#1512`) já corrigiu a promessa comercial removendo `"DRE de Vendas"`, e os aliases de busca de Recebimentos foram limpos (`cashierFunctionSearch.ts`), mantendo apenas compatibilidade de URL em `cashierNavigation.ts` para `RelatorioFinanceiroTab.tsx` (que consulta `GET /comandas/estatisticas/geral`, recebimentos aprovados menos estornos). Não existem modelos, rotas ou telas de Contas a Pagar (o único modelo existente, `OwnerFinanceMonth`, é restrito às despesas internas da empresa KÔMA em `koma_internal`), Contas a Receber ou DRE real.
- **No escopo ampliado (`41,25%`):** acrescenta Perdas/Lotes/Validade (`15%×25% = 3,75`, apenas registro manual `tipo="perda"`) e Produção por Lote/Rendimento/Buffet (`15%×0% = 0,00`), reduzindo o denominador para refletir fielmente o que falta para buffets/self-service.

#### 2. B11 (`48,75%` histórico → `77,50%` original atual, `+28,75 pp` | `66,25%` ampliado | `62,50%` homologação)
- **Por que saltou `+28,75 pp` no escopo original (e por que NÃO passou de 90%):**
  - *Critério 1 — Eficiência de Pool, Workers, DB e Frontend para 1–10 lojas (peso 30%, nível 100% → `30,00`):* PRs `#1475`, `#1478`, `#1479`, `#1480` e `#1487` eliminaram o self-deadlock de 4 vias, `_DB_CLOSE_EXECUTOR`, zeraram `auth_rls_initplan` (`20261124b11a`), adicionaram 5 índices hot-path, `ETag/304`, fim do thundering herd SSE/Caixa e `-77,1%` micro-chunks.
  - *Critério 2 — Benchmarks PG17 1/10/100 e Testes de Regressão (peso 25%, nível 100% → `25,00`):* PR `#1484` versionou `backend/scripts/benchmark_b11_scale_1_10_100.py` e `backend/tests/test_b11_scale_1_10_100_pg17.py` provando `0%` erro para 1 loja (`24/24`) e 10 lojas (`60/60`) em `RTT=0ms` e `RTT=25ms`, e 100 lojas (`180/180`) em `RTT=0ms`.
  - *Critério 3 — Modelagem FinOps e Gatilhos Objetivos de Upgrade (peso 15%, nível 100% → `15,00`):* `docs/engineering/b11-scale-efficiency-engine.md` (Seções F e G) consolida custos marginais 1/10/100 e limiares objetivos de `/health`.
  - *Critério 4 — Capacidade Comprovada p/ 100 Lojas em RTT Real + Otimização de `create_order` (peso 30%, nível 25% → `7,50`):* **trava que mantém B11 em `77,50%`**. No benchmark `RTT=25ms` (Railway `sfo` ↔ Supabase), o Estágio C (100 lojas) ainda falhou (`131/180 OK`, `49× HTTP 500`, `52` timeouts com `pool=4`), `OrderApplicationService.create_order` ainda faz ~56 SQLs, restam `4 duplicate_index` WARN no Supabase e a colocalização/Transaction Pooler aguarda aprovação de infra.

#### 3. B13 (`65,00%` histórico → `72,50%` original atual, `+7,50 pp` | `60,00%` ampliado | `60,00%` homologação)
- **Por que subiu `+7,50 pp` frente a `96d3729f`:** entregas concretas integradas na `main` nos PRs `#1485` (`c01e5f9b`: deep links contextuais `?go=` + guia de respostas rápidas WhatsApp + testes unit/E2E) e `#1486` (`f03a9cec`: autodiagnóstico de tenant `support_diagnostics.py`, error ring buffer em `supportCode.ts`, alerta Telegram e `test_support_diagnostics_and_context.py`). O critério *Autonomia, Tutoriais e Sucesso* subiu de `25% → 50%` (`30%×50% = 15,00`), mantido abaixo de `75%` porque a migração de cardápios de PDF/foto/concorrentes continua manual.

### Explicação das demais alterações
- **B2 (`+6,25 pp`: `80,00% → 86,25%`) e B12 (`+6,25 pp`: `56,25% → 62,50%`):** reflexo direto da eliminação do self-deadlock de 4 vias (`#1478`), `_DB_CLOSE_EXECUTOR`, fim do thundering herd SSE/Caixa (`#1480` + `#1487`), `-77,1%` micro-chunks, TCP keepalives `LISTEN` (`#1475`), correção de WS duplicados mobile (`#1471`) e fix `401` Print Android (`#1470`).
- **Queda estrutural entre Escopo Original (`68,75%`) e Escopo Ampliado (`57,32%`, `-11,43 pp`):** explica-se integralmente pela mudança formal de denominador (`v2.0`), especialmente em **B4** (`83,75% → 53,75%`), **B3** (`81,25% → 60,00%`), **B8** (`52,50% → 41,25%`), **B5** (`66,25% → 53,75%`) e **B12** (`62,50% → 52,50%`).

---

## Seção D — Auditoria Individual (B0 a B13)

Os critérios, pesos e notas abaixo são da auditoria de referência. Atualizações verificadas de catálogo, cobrança e operação estão na Seção L.7 e não recalculam essas notas.

### B0 — Infraestrutura, disponibilidade e FinOps
- **Objetivo:** manter infraestrutura barata (meta Hobby Railway ~US\$ 5/mês na validação), confiável, monitorada e integralmente recuperável.
- **Critérios, pesos e cálculo:**
  - *Original (`77,50%`):* Topologia/Deploy/CI `25%×100` (`25,00`) + Backup/Restore PG `25%×75` (`18,75`) + Monitoramento/Smoke `20%×75` (`15,00`) + Segurança Operacional `15%×75` (`11,25`) + FinOps/Ociosos `15%×50` (`7,50`) = **`77,50%`**.
  - *Ampliado (`71,25%`):* Topologia/CI `20%×100` (`20,00`) + Backup/Restore PG `20%×75` (`15,00`) + Monitor/Smoke `20%×75` (`15,00`) + Seg. Op. `15%×75` (`11,25`) + FinOps/Ociosos `15%×50` (`7,50`) + Recuperação integral deps Storage/Redis/Evolution `10%×25` (`2,50`) = **`71,25%`**.
  - *Homologação (`67,50%`):* Prod estável `30%×100` (`30,00`) + Restore drill PG17 `30%×75` (`22,50`) + Smoke/alertas contínuos `20%×75` (`15,00`) + Drill integral deps `20%×0` (`0,00`) = **`67,50%`**.
- **Confirmado:** Cloudflare Pages + Railway `passionate-truth` (`Kôma` em `sfo`, `SUCCESS` no `78588d6`) + Supabase PG17; `Postgres S3 Backup` diário (`0 3 * * *` → `t3.storageapi.dev`, `MAX_BACKUPS=10`); pacote off-site `age` (`scripts/offsite_backup_package.py`); restore drill PG17 real em 15/11/2026 (`docs/operations/backup-restore-drill.md`, 126 tabelas, 166 policies, exit 0); `production-smoke.yml`, `backup-freshness-monitor.yml`, `external-availability-monitor.yml`, `ops:doctor`.
- **Parcial / Ausente:** backup S3 não cobre Postgres da Evolution API, Redis nem Supabase Storage; serviços Railway auxiliares consomem ~333 MB RAM (`evolution-api` ~232 MB, `Postgres` ~81 MB, `Redis` ~20 MB) + serviço ocioso `pre-purge-backup-20260916`; restore drill não testou boot do app nem Storage.
- **Evidências:** `docs/engineering/infra-contract.md`, `docs/engineering/offsite-backup-package.md`, `docs/operations/backup-restore-drill.md`, `scripts/production-smoke.mjs`, `scripts/ops-doctor.mjs`, Railway deployment `e93633b1`, PRs `#1481`, `#1484`.
- **Infraestrutura ociosa:** o projeto histórico de homologação não apareceu no inventário Railway acessível em 04/12. O serviço `pre-purge-backup-20260916` permanece candidato documentado à revisão. O bucket de mesmo nome recebe os backups diários e deve ser preservado.
- **Atualização 15/12/2026 (sem alteração de nota):** PR [#1842](https://github.com/Georlan/sistema-gourmet-bistro/pull/1842) (`223a1e99a`, `ai-ops`, `integrado`) consolidou `ops-contract.mjs`, `ops-index.mjs` (`19/19` entrypoints) e proteção de ID 6; PR [#1843](https://github.com/Georlan/sistema-gourmet-bistro/pull/1843) (`d3ccbd262`, `security-telemetry`, `integrado`) adicionou `worker_telemetry.py` não bloqueante e registrou cobertura perdida (MCPs Supabase/PostHog/BeeFood indisponíveis nos workers; `test_engineering_mcp.py` sem pacote `mcp` no `.venv` local, testado no CI). Na Onda 6, PR [#1861](https://github.com/Georlan/sistema-gourmet-bistro/pull/1861) (`f3baa9f6f`, `central-evolucao`, `integrado`) organizou saúde do núcleo, filas/contingência e diagnóstico técnico na Central (`SuperAdminOperationsTab`, `SuperAdminWhatsAppPanel`, `SuperAdminMoreHub`), ainda pendente de publicação verificada.
- **Para 90%:** remover/arquivar serviço ocioso `pre-purge-backup-20260916` (com aprovação), formalizar backup/restore de Storage + Evolution DB, manter `Backend Full Suite` verde. **Para 100%:** drill de recuperação integral (PG + Storage + boot API) comprovado e plano de colocalização Railway↔Supabase validado.
- **Próxima missão recomendada:** Faxina FinOps Railway (com aprovação) + script de backup/restore de Storage + correção dos 3 testes falhos na `Backend Full Suite`.

---

### B1 — Integridade e segurança

Links de suporte não transportam credenciais nem selecionam unidades. A correção do retorno ao login após sessão rejeitada não altera as regras de autenticação ou autorização; ver [evidência e limites](../operations/support-deep-link-incident-2026-12-01.md). Em B1/B13, a conta lembrada continua opcional em navegador confiável. Gateway respondendo sem cookie não comprova retomada com uma conta; publicação geral e WhatsApp/PWA físico têm critérios separados no [runbook](../engineering/operator-browser-pilot.md).
- **Objetivo:** impedir vazamento multi-tenant, inconsistências financeiras, fraudes e perdas.
- **Critérios, pesos e cálculo:**
  - *Original (`88,75%`):* RLS/FORCE RLS `30%×100` (`30,00`) + Auth/RBAC/Revogação `25%×75` (`18,75`) + Idempotência/Transacional `25%×100` (`25,00`) + Auditoria/Credenciais `20%×75` (`15,00`) = **`88,75%`**.
  - *Ampliado (`76,25%`):* RLS `25%×100` (`25,00`) + Auth/RBAC `20%×75` (`15,00`) + Idempotência `20%×100` (`20,00`) + Auditoria `15%×75` (`11,25`) + Seg. equipamentos/balanças/pesos `10%×25` (`2,50`) + Seg. webhooks externos `10%×25` (`2,50`) = **`76,25%`**.
  - *Homologação (`70,00%`):* Homologação B1 + Security Advisors `40%×100` (`40,00`) + Concorrência PG17 `30%×75` (`22,50`) + Hardening equipamentos `15%×50` (`7,50`) + Webhooks marketplaces `15%×0` (`0,00`) = **`70,00%`**.
- **Confirmado:** 119+ tabelas com RLS, 166+ policies, **0 policies sem InitPlan** (`20261124b11a`, PR `#1479`), `FORCE RLS` + `REVOKE` em `produto_familias*`, Supabase Security Advisors = 0 erros/warnings; `revoke_user_sessions` na troca de cargo já na `main` (`backend/app/routes/auth.py:539-544`); bloqueio de cancelamento de pedido pago (`#1399`); idempotência com fingerprint em pedidos/pagamentos/estornos/impressão; fix 401 no Print Android (`#1470`).
- **Parcial / Ausente:** WebSockets já abertos só desconectam no próximo ciclo de reconexão/verificação; `POST /smartpos/payment-intents/{id}/resultado-terminal` confia no `outcome` do operador autenticado sem assinatura criptográfica do hardware PlugPag; sem verificação HMAC/assinatura de webhooks de marketplaces (não existem rotas); sem protocolo de integridade de peso/balança.
- **Evidência de revogação:** [#1410](https://github.com/Georlan/sistema-gourmet-bistro/pull/1410) integrou a revogação por troca de cargo e o teste de tokens anteriores. O [registro da homologação](../engineering/b1-final-homologation.md) preserva a ressalva para WebSockets já abertos.
- **Atualização 15/12/2026 (sem alteração de nota):** PR [#1843](https://github.com/Georlan/sistema-gourmet-bistro/pull/1843) (`d3ccbd262`, `security-telemetry`, `integrado`) endureceu isolamento/RBAC em `estoque.py` (`restaurante_id == rest_id`) e `tables.py` (`require_order_reader`, bloqueando `motoboy` com 403), além de scrubbing zero-PII em analytics/logs; PR [#1841](https://github.com/Georlan/sistema-gourmet-bistro/pull/1841) (`ead651979`) normalizou 91 políticas RLS InitPlan via migration `20261215b11o3` (pendente de aplicação em produção). Na Onda 6, PR [#1861](https://github.com/Georlan/sistema-gourmet-bistro/pull/1861) (`f3baa9f6f`, `central-evolucao`, `integrado`) adicionou mascaramento de PII (`maskContact`) e redação de chaves sensíveis (`redactSensitiveData` em `redaction.ts`) em Acessos/Auditoria/Incidentes da Central, mantendo fechadas as flags de prévias em produção.
- **Para 90%:** encerramento imediato de WS em revogação de sessão + validação de integridade de `resultado-terminal` SmartPOS + contratos de segurança para balanças/pesos e webhooks iFood. **Para 100%:** auditoria adversarial cobrindo balanças, SmartPOS físico e webhooks iFood homologados.
- **Próxima missão recomendada:** Atualizar `b1-final-homologation.md` e acoplar requisitos de segurança (HMAC/idempotência/integridade de peso) diretamente nas entregas de B7 (iFood) e B4 (balanças).

---

### B2 — Performance e eficiência
- **Objetivo:** garantir baixa latência, eficiência de banco/frontend e rapidez operacional em equipamentos modestos.
- **Critérios, pesos e cálculo:**
  - *Original (`86,25%`):* SQL/Índices/Pool `30%×75` (`22,50`) + Hot-paths/Deadlocks `25%×100` (`25,00`) + Frontend/Chunks/ETag/CWV `25%×75` (`18,75`) + Filas/Polling/Realtime `20%×100` (`20,00`) = **`86,25%`**.
  - *Ampliado (`76,25%`):* SQL/Pool `25%×75` (`18,75`) + Hot-paths `20%×100` (`20,00`) + Frontend/CWV `20%×75` (`15,00`) + Filas/Realtime `15%×100` (`15,00`) + Equipamentos modestos `10%×50` (`5,00`) + Rapidez pesagem/fechamento `10%×25` (`2,50`) = **`76,25%`**.
  - *Homologação (`76,25%`):* Benchmarks PG17 `35%×100` (`35,00`) + Homologação B2 + RUM `35%×75` (`26,25`) + Validação pós-V2 disp. modestos `15%×50` (`7,50`) + Limpeza dup idx prod `15%×50` (`7,50`) = **`76,25%`**.
- **Confirmado:** PRs `#1468`, `#1469`, `#1475`, `#1478`, `#1479`, `#1480`, `#1482` — cura do self-deadlock de 4 vias, `_DB_CLOSE_EXECUTOR`, fast-paths 0-commit (`print_agents`, `online-orders/control`, `outbox`), `ETag`/`304` no cardápio público, `selectinload`, `SQL GROUP BY` em relatórios, fim do thundering herd SSE/Caixa, `-77,1%` micro-chunks (`96 → 22`), isolamento de CSS operacional e fix `metric_name` em `web_vitals_metric`.
- **Parcial / Ausente:** `OrderApplicationService.create_order` ainda executa **~56 SQLs** por pedido; Supabase Performance Advisors ainda reporta **4 `duplicate_index` (`WARN`)** em produção; `catalog_load_ms` 14d em `p95=2070,5ms` (antes do PR `#1482`, exige re-medição); lazy loading de `SuperAdminPanel` e sub-módulos do Caixa integrado em `#1483` (`957a497c`), ainda sem nova medição de RUM; fluxo de pesagem inexistente.
- **Atualização 15/12/2026 (sem alteração de nota):** PR [#1841](https://github.com/Georlan/sistema-gourmet-bistro/pull/1841) (`ead651979`, `ops-scale-telemetry`, `integrado`) reduziu em bancada PG17.11 (`pool=4+0, RTT=25ms`) `pdv_venda_direta` (`56 -> 37` SQLs), corrigiu `91 -> 0` RLS sem InitPlan e `4 -> 0` índices duplicados (`20261215b11o3`), e levou `100` lojas a `p95: 9342 -> 6842 ms` (`RPS: 6.07 -> 7.91`); PR [#1843](https://github.com/Georlan/sistema-gourmet-bistro/pull/1843) (`d3ccbd262`, `integrado`) tornou `./operational` e `./webVitals` lazy (`CardapioPage jsRawBytes: 852632 <= 860000`). Nas Ondas 4–6 (`#1853`–`#1862`), todos os bundles permaneceram dentro dos budgets (`audit:perf`: `Caixa` até `896.312 B` JS e `CardapioPage` até `853.410 B` JS / `283.195 B` CSS; `audit:light` AA). Bancada sintética e budgets de CI não equivalem a RUM/produção.
- **Para 90%:** reduzir `create_order` de 56 → `<20` SQLs, eliminar os 4 `duplicate_index` restantes no Supabase, comprovar `catalog_load_ms p95 < 1500ms` em mobile modesto. **Para 100%:** validação de latência em pesagem/fechamento rápido e 0 regressões de CWV.
- **Próxima missão recomendada:** Onda 2 de SQL em `create_order` (`56 → <20` queries) + limpeza dos 4 `duplicate_index` + medir novamente o carregamento em dispositivos modestos.

---

### B3 — Cardápio Digital e modelos comerciais
- **Objetivo:** comercializar produtos de diferentes segmentos sobre o mesmo Cardápio Universal V2 sem vitrines paralelas.
- **Critérios, pesos e cálculo:**
  - *Original (`81,25%`):* V2/Temas/UX Mobile `25%×75` (`18,75`) + Catálogo/Famílias/Modif./Promoções `25%×100` (`25,00`) + Sacola/Checkout/Agend./Rastreamento `25%×75` (`18,75`) + Perfis Iniciais `25%×75` (`18,75`) = **`81,25%`**.
  - *Ampliado (`60,00%`):* V2/Temas `20%×75` (`15,00`) + Catálogo/Famílias/Promo `20%×100` (`20,00`) + Sacola/Checkout `15%×75` (`11,25`) + Marmitaria/Composição `15%×75` (`11,25`) + PF/Executivo dedicado `10%×25` (`2,50`) + Peso/Buffet `10%×0` (`0,00`) + Rodízio `10%×0` (`0,00`) = **`60,00%`**.
  - *Homologação (`73,75%`):* V2 em operação real `40%×100` (`40,00`) + Marmitaria prod `30%×75` (`22,50`) + Suíte/contratos tema verdes `15%×75` (`11,25`, corrigido no `#1488`) + Demais perfis `15%×0` (`0,00`) = **`73,75%`**.
- **Confirmado:** Cardápio Universal V2 único (vitrines legadas removidas), multi-cardápio, `ProdutoFamilia`, modificadores compartilhados com `tipos`/`unidades` e `meio_a_meio`, Marmitaria P/M/G completa, promoções (`combo`, `compre_ganhe`, `desconto_item`), agendamento (`ScheduledOrder`), cupons, fidelidade, pausa/capacidade operacional, temas OKLCH claro/escuro.
- **Parcial / Ausente:** o onboarding persiste categorias iniciais de seis segmentos (#1524). Os templates completos de `restaurant_profile_templates.py` oferecem *preview em memória* para `pizzaria`, `acai`, `churrasco`; `commercial_role` no pairing não conectado ao DB; **ausentes:** configuração comercial por peso (`preco_kg`/unidades fracionárias), rodízio, buffet, prato feito/executivo dedicado, catálogo por canal, TV digital.
- **Bugs de contrato resolvidos:** os 2 testes legados de `backend/tests/test_cardapio_koma_theme_contract.py` foram alinhados ao contrato vigente V2 no PR `#1488` (`808e2815`).
- **Atualização 15/12/2026 (sem alteração de nota):** PR [#1836](https://github.com/Georlan/sistema-gourmet-bistro/pull/1836) (`c5241f850`, `catalog-builder`, `integrado`) organizou o editor por intenção, `Escape`/foco, filtro `Sem preço`, badges multi-cardápio/turno e distinção variação/inclusa/pago (mantendo pendentes os specs preexistentes `marmitaria-product-onboarding` e `marmitaria-free-garnishes`); PR [#1837](https://github.com/Georlan/sistema-gourmet-bistro/pull/1837) (`1efc789a6`, `public-menu`, `integrado`) refinou retorno fluido na sacola, transparência de loja fechada/pausada, bloqueios acionáveis e proteção anti-race no Cardápio Digital (`106 passed, 16 skipped` + `16 passed`). Nas Ondas 4–6 (`integrado`): PR [#1855](https://github.com/Georlan/sistema-gourmet-bistro/pull/1855) (`d9164657b`, `catalog-turns`) separou `Publicado agora` vs `Visualizando`, transformou `N sem preço` em chip-filtro e trouxe comparativo no editor; PR [#1856](https://github.com/Georlan/sistema-gourmet-bistro/pull/1856) (`e5fbcaadd`, `flow-polish`) alinhou o CTA de pedido mínimo na sacola (`CardapioCartDrawer.tsx`); PR [#1860](https://github.com/Georlan/sistema-gourmet-bistro/pull/1860) (`d70ef94e1`, `b8-fichas-custos`) refinou `CardapioDiarioEditor` e `PromotionsSettings`; PR [#1862](https://github.com/Georlan/sistema-gourmet-bistro/pull/1862) (`c58a8b3e4`) expôs prévias navegáveis apenas em QA (`qaPreviews.ts`, desligadas em produção) para balança/peso e rodízio sem alterar o contrato nem homologar modelos futuros.
- **Para 90% (ampliado):** introduzir `sale_model` (unidade, peso, pessoa, composição preço fixo) no catálogo + persistência idempotente de templates de perfis operacionais (PF/executivo, pizzaria, açaí, churrasco). **Para 100%:** homologar todos os 5 modelos comerciais no mesmo catálogo + vitrine/autoatendimento QR Code.
- **Próxima missão recomendada:** Desenhar o contrato de domínio unificado dos **5 Modelos de Venda** (compartilhado entre B3, B4, B8 e B10) antes de qualquer UI específica.

---

### B4 — Operação gastronômica, Caixa, PDV, Garçom e KDS
- **Objetivo:** operar diferentes segmentos no mesmo núcleo de pedidos, comandas, Caixa, KDS e impressão.
- **Critérios, pesos e cálculo:**
  - *Original (`83,75%`):* Pedidos/Mesas/Comandas/Salão `30%×100` (`30,00`) + PDV/Caixa/Turnos/Sangria `25%×100` (`25,00`) + Garçom/KDS/Entregador `25%×75` (`18,75`) + Impressão/SmartPOS Op. `20%×50` (`10,00`) = **`83,75%`**.
  - *Ampliado (`53,75%`):* Pedidos/Salão `20%×100` (`20,00`) + PDV/Caixa `15%×100` (`15,00`) + Garçom/KDS/Entregador `15%×75` (`11,25`) + Impressão/SmartPOS `10%×50` (`5,00`) + Modo Rodízio `10%×0` (`0,00`) + Balanças `10%×0` (`0,00`) + Prato por Peso `10%×0` (`0,00`) + Prato Feito Dedicado `10%×25` (`2,50`) = **`53,75%`**.
  - *Homologação (`58,75%`):* Caixa/Salão/Kanban/Delivery prod `35%×100` (`35,00`) + Print Windows piloto `25%×75` (`18,75`) + Print Android/SmartPOS campo `20%×25` (`5,00`) + Balanças/Peso/Rodízio físico `20%×0` (`0,00`) = **`58,75%`**.
- **Confirmado:** núcleo `AtendimentoMesa ≠ Comanda ≠ Lancamento ≠ Item`, salão completo (transferir, mesclar, dividir, reabrir), PDV, turno/sangria/suprimento/fechamento cego, KDS em tempo real sem self-deadlock (`#1478`), PWA entregador, chat de pedido, Core Universal de Impressão (vias setoriais, delta, Windows/Linux USB/Rede/BT + Android BT 58mm).
- **Parcial:** `smartpos-android/` pronto em código mas sem homologação física; KDS sem estações por produto/SLA.
- **KÔMA Print (29/11/2026):** a [release oficial Windows 2026.11.29.2](https://github.com/Georlan/koma-print-distribution/releases/tag/print-agent-1-5a4ce5cd59c1) está publicada com manifesto assinado e SHA-256. O instalador Linux 2026.11.29.3 foi integrado na [#1579](https://github.com/Georlan/sistema-gourmet-bistro/pull/1579); instalação e troca com recuperação foram verificadas em laboratório, sem release pública Linux. O [CI Android](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/46309324186) aprovou Kotlin e compilou APK debug; não confirma instalação em celular. Manter troca de agente legado numa janela com fila vazia, sem parada forçada. Falhas abruptas durante atualização, reinício completo e saída física seguem sem homologação nesta rodada. A confirmação do agente não prova saída de papel. A [#1581](https://github.com/Georlan/sistema-gourmet-bistro/pull/1581) corrige a primeira via no aceite digital: erro transitório recebe uma tentativa imediata pela mesma chave; se persistir, o Caixa avisa sem desfazer o aceite. Validado em PostgreSQL e navegador, sem impressão física.
- **Ausente (4 novos requisitos prioritários):** **Modo Rodízio** (0%), **Integração com Balanças** (0%), **Modo Prato por Peso** (0% — `Item` não suporta peso/quantidade fracionária), **Modo Prato Feito dedicado** (25% — atendível só via Marmitaria/modificadores genéricos). *Backlog competitivo (P2):* comanda/ficha física numerada, painel de senhas, reservas, fila de espera, totem.
- **Atualização 15/12/2026 (sem alteração de nota):** integrados PR [#1838](https://github.com/Georlan/sistema-gourmet-bistro/pull/1838) (`c5e7eee3b`, `pdv-kitchen`, `integrado`: PDV, Caixa, Salão, KDS e Turno/Fechamento com `inert`, pluralização, retry e guardas anti-duplo-envio), PR [#1839](https://github.com/Georlan/sistema-gourmet-bistro/pull/1839) (`6827b942d`, `waiter-courier`, `integrado`: App do Garçom Onda 3 com `AWAITING_PAYMENT`/`Só prontos`/trava duplo toque e App do Entregador com `Já pago` vs `Receber na entrega` e reconciliação `409`/`404`; homologação física/Wi-Fi real ainda `bloqueado`) e PR [#1840](https://github.com/Georlan/sistema-gourmet-bistro/pull/1840) (`662c564ae`, `ds-legacy`, `integrado`: subaba `equipe_entregadores`, `aria-current`, busca de planos, `theme-init.js` IP e DS/A11y). Nas Ondas 4–5 (`integrado`): PR [#1854](https://github.com/Georlan/sistema-gourmet-bistro/pull/1854) (`3787355fd`, `nav-entregas`) separou `Vendas → Entregas`, `Equipe → Entregadores` (corrigindo o cabeçalho `"Equipe"`) e `Relatórios → Entregas`; PR [#1856](https://github.com/Georlan/sistema-gourmet-bistro/pull/1856) (`e5fbcaadd`, `flow-polish`) corrigiu PDV cheio (10+ itens), CTA do Garçom por estado e foco único na fila do Entregador; PR [#1857](https://github.com/Georlan/sistema-gourmet-bistro/pull/1857) (`f745f39ce`, `b7-marketplaces`) aprimorou áreas/bairros de entrega; PR [#1859](https://github.com/Georlan/sistema-gourmet-bistro/pull/1859) (`9ab9c0990`, `b4-equip-expedicao`) consolidou `CashierPrintingSettings` em 4 passos (separando `Cozinha` e explicitando limite agente/spooler vs papel) e destacou agendados/retirada/expedição (`Entregar ao parceiro`). Saída física em papel, balanças e campo móvel seguem `bloqueado`.
- **15/12/2026 · Vendas → Pedidos, QA local, sem mudança de nota.** [Aviso #1864](https://github.com/Georlan/sistema-gourmet-bistro/pull/1864), [filas #1865](https://github.com/Georlan/sistema-gourmet-bistro/pull/1865) e [detalhe #1866](https://github.com/Georlan/sistema-gourmet-bistro/pull/1866). Chromium, claro e escuro, 24 pedidos sintéticos com novas vendas bloqueadas. Em relação a `dc23d70`, cartões inteiros antes da rolagem passaram de 1 para 2 em Retiradas (360×640 e 390×720), de 4 para 8 nas três filas em 1366×768 e de 8 para 13 em 1920×1080. Para marcar pronto com o detalhe aberto, 2 cliques passaram a 1. Direto na fila continua 1. Contagem por visibilidade do topo e da base do cartão, com API simulada. Em outra jornada com FastAPI e SQLite isolados, aceite → cozinha → despacho em Vendas → confirmação no app do entregador manteve R$ 12,90 pendentes e R$ 0,00 recebidos. Cadastro permanece em Equipe e histórico em Relatórios.
- [ ] **B4 · campo.** Validar legibilidade e alvos em aparelho físico, fonte ampliada e pico real supervisionado. Medir tempo e erros por operação. Repetir troca imediata entre Cozinha e Entregas após mutação sob latência e confirmar quanto dura a exibição transitória do estado anterior.
- [ ] **B4/B5 · saldo parcial.** Em `dc23d70` e na revisão, `e2e/cashier-paid-review.spec.ts` reproduz “Não cobrar” para pedido sintético de R$ 40 com `valor_pago=20` e `online_payment_status=approved`. A projeção digital trata a aprovação como quitação. Confrontar os lançamentos e o saldo autoritativo por meio e canal com a projeção do Entregador. Cobrir cartão parcial, valor desconhecido, Pix confirmado e marketplace pré-pago antes de alterar a regra. Não orientar nova cobrança apenas pelo teste.
- **Para 90% (ampliado):** implementar os 4 modos prioritários (PF, Rodízio, Prato por Peso e ponte local de Balanças sobre a arquitetura do Print Agent) + homologar SmartPOS/Print Android em campo. **Para 100%:** homologação física com balança comercial (Toledo/Filizola/Urano), comprovante com peso/tara/preço-kg e operação mista validada em restaurante real.
- **Próxima missão recomendada:** Especificação e implementação do **Núcleo de Venda por Peso/Pessoa/Composição** (`Item` com quantidade decimal, tara/peso bruto/líquido, cobrança por participante no rodízio) + extensão do `print-agent` como agente local de hardware (impressora + balança).

---

### B5 — Pagamentos e conciliação

O caminho de reautenticação dos links não altera credenciais, gateway nem callbacks. A recuperação do OAuth PagBank é tratada separadamente; ver [registro da ocorrência](../operations/support-deep-link-incident-2026-12-01.md).
- **Objetivo:** receber, dividir, estornar e conciliar pagamentos presenciais e online com segurança financeira real.
- **Limite do bloco:** pagamentos e conciliação dos pedidos do restaurante não são cobrança da mensalidade KÔMA (B6). A transição para Asaas no B6 não desativa Mercado Pago ou PagBank para pedidos.
- **Critérios, pesos e cálculo:**
  - *Original (`66,25%`):* Presenciais/Split/Estornos `25%×100` (`25,00`) + MP Pix Online `20%×100` (`20,00`) + PagBank Connect + Direct Pix + Concil. `30%×50` (`15,00`) + SmartPOS Fin. + Cartão Online `25%×25` (`6,25`) = **`66,25%`**.
  - *Ampliado (`53,75%`):* Presenciais/Split/Estornos `20%×100` (`20,00`) + MP Pix `20%×100` (`20,00`) + PagBank/Direct Pix `20%×50` (`10,00`) + SmartPOS Fin. `15%×25` (`3,75`) + TEF/Pinpad `10%×0` (`0,00`) + Taxas/Repasses/Recebíveis `15%×0` (`0,00`) = **`53,75%`**.
  - *Homologação (`52,50%`):* MP Pix prod `35%×100` (`35,00`) + PagBank Connect `25%×50` (`12,50`) + SmartPOS/TEF físico `20%×0` (`0,00`) + Conciliação/SaaS Billing isolado `20%×25` (`5,00`) = **`52,50%`**.
- **Confirmado:** pagamentos presenciais, split por valor/itens (`PagamentoAlocacao`), estornos auditados com bloqueio de cancelamento pago, MP Pix online completo (OAuth, webhook, worker de conciliação, estorno `OnlinePaymentRefund`), `FinancialPendingCenter`.
- **Parcial:** PagBank Connect (sem estorno na UI em `refunds.py`; incidentes de 28/10 no piloto 8 sobre `x-authenticity-token`/ECDSA ainda pendentes de confirmação formal do suporte PagBank); Direct Pix manual; SmartPOS apenas com `PagBankSimulatorProvider` (bloqueado em produção) e sem homologação física.
- **Ausente:** cartão crédito/débito online no cardápio digital; TEF/Pinpad (SiTef/PayGo/Stone/Cielo/Rede); conciliação de taxas de adquirentes, repasses e recebíveis efetivamente depositados.
- **Para 90%:** fechar homologação PagBank Connect (webhook + estorno), homologar SmartPOS fisicamente (ou habilitar provider real), implementar conciliação de taxas/recebíveis e validar cartão online. **Para 100%:** TEF/Pinpad homologado e conciliação bancária/adquirente automatizada.
- **Próxima missão recomendada:** Fechar pendências do PagBank Connect (webhook + estorno) e iniciar homologação física do SmartPOS Android + conciliação de taxas/recebíveis.

#### Pix PagBank em 01/12/2026

- **Ocorrência em BRT.** A conexão foi concluída às 08h50. O Railway registrou dez rejeições `missing_signature` da mesma conta de integração entre 08h59 e 11h26, sete com categoria `ORDER` e três sem categoria reconhecida. A validação rejeitou essas entregas. O [PR #1611](https://github.com/Georlan/sistema-gourmet-bistro/pull/1611) corrigiu a recuperação do callback OAuth. O token OAuth autoriza a consulta de pedidos do recebedor e a assinatura autentica a entrega do webhook.
- **Rota e causa.** A API preenche `notification_urls` com a URL pública do backend. A configuração ativa no Railway aponta diretamente ao domínio `up.railway.app`. O detalhe de rede do POST HTTP 401 às 11h26 confirmou esse host. Na zona Cloudflare, o roteador estava associado a `www.komafood.com.br/*` e a lista de transformações de cabeçalho de requisição estava vazia. Essas evidências localizam a entrega verificada na entrada direta do Railway. A origem da ausência dos cabeçalhos permanece indeterminada sem os metadados da saída do provedor. [Webhooks Order](https://developer.pagbank.com.br/reference/webhooks) · [SHA-256 legado](https://developer.pagbank.com.br/reference/confirmar-autenticidade-da-notificacao) · [ECDSA](https://developer.pagbank.com.br/reference/validacao-de-autenticidade)
- **Conciliação em produção.** O cruzamento, em leitura, da conta afetada no Railway e no Supabase encontrou quatro Pix autorizados pela consulta à API do PagBank. Cada um tinha uma única quitação e um único lançamento. Em dois casos, inclusive no Pix criado às 11h26, o identificador da intenção coincidiu com o log de aprovação autônoma. Nenhuma das quatro intenções tinha evento PagBank processado no KÔMA. Três pedidos aceitos tinham uma primeira via marcada como impressa no sistema. O quarto, já quitado, ainda aguardava aceite e sem via na fila no momento da observação. O PostHog mostrou aceitação de checkout na janela inicial. A fonte da baixa financeira foi o Supabase, correlacionado aos logs da aplicação.
- **Correção proposta.** O [PR #1617](https://github.com/Georlan/sistema-gourmet-bistro/pull/1617) autentica assinaturas ECDSA repetidas mesmo quando uma candidata é malformada, mantendo a rejeição de requisições sem assinatura válida. A consulta autenticada precisa devolver o mesmo pedido PagBank. A aplicação já confere a referência do KÔMA, o valor e o turno original antes da quitação. O worker usa a transação e a idempotência existentes, registra o provedor nas aprovações e sinaliza divergências na Central Financeira e no log `PAGBANK_RECONCILIATION_DIVERGENCE`. O Railway tem a conciliação para recebedores conectados habilitada. Na varredura atual, o worker cobre Pix pendentes ou com erro criados nas últimas 72 horas. A primeira via é enfileirada no aceite operacional.
- **Recebíveis.** O recorte de intenções do KÔMA permite auditar quitação e valor bruto registrado. O extrato da conta do estabelecimento é a evidência necessária para conferir operações externas ao KÔMA, tarifa debitada, líquido e horário de disponibilização. O KÔMA cobra R$ 0,00 de comissão sobre o Pix integrado. O Checkout PagBank anuncia referência de 1,89% e disponibilidade anunciada como “na hora”, sujeita às condições da conta. O D+1 da API EDI é o prazo de completude do extrato. [Tarifas PagBank](https://faq.pagbank.com.br/duvida/quanto-eu-pago-para-usar-o-pix/1160) · [Checkout PagBank](https://pagbank.com.br/para-seu-negocio/online/checkout) · [Extrato EDI](https://developer.pagbank.com.br/docs/api-do-extrato-edi)
- **Validação e reversão.** Passaram 38 testes focais e 222 complementares. A simulação cobriu cobrança aprovada sem webhook, assinatura inválida, entrega tardia e replay. No aceite repetido, persistiram uma quitação, um lançamento e uma primeira via. A recuperação real registrada acima ocorreu na versão já publicada durante o incidente. Após publicação autorizada do PR, conferir o SHA servido, repetir o smoke e observar o próximo Pix real em leitura. Confirmar o destino do alerta antes de dar o monitoramento externo por ativo. Reversão por PR, preservando pedidos, filas e quitações. A operação do restaurante protegido foi consultada somente em leitura.
- **Atualização 15/12/2026 (sem alteração de nota):** PR [#1858](https://github.com/Georlan/sistema-gourmet-bistro/pull/1858) (`c547fcbf1`, `b8-b9-gestao-crm`, `integrado`) reforçou em UI a separação entre Conciliação Financeira por período (`RelatorioFinanceiroTab` / `FinanceiroGestaoTab`), Fechamento de turno do Caixa e DRE Gerencial, sem alterar gateways, SmartPOS físico, cartão ou conciliação de adquirentes (pendências externas preservadas).

#### Decisão estratégica B5 em 04/12/2026 — Cobertura de tarifas do Pix integrado (Cancelada)

- **Status:** **Cancelada definitivamente por decisão estratégica do fundador** (não classificada como pendência técnica).
- **Escopo descartado:** diferenciação de preços / acréscimo automático no checkout para repasse ou cobertura da tarifa do provedor no Pix integrado (Draft PR `#1657`, branch `feat/b5-pix-fee-pricing` e migration `20261204b5pixfee` encerrados/removidos sem merge na `main` e sem aplicação em banco).
- **Diretriz comercial preservada:** o KÔMA mantém **0% de comissão** sobre pedidos online, não oferece acréscimos automáticos para compensar tarifas de pagamento no checkout e prioriza experiência simples e sem surpresas ao consumidor; o restaurante segue livre para definir normalmente os preços de seu cardápio considerando seus custos operacionais. PagBank Connect, Mercado Pago, Pix com chave própria, conciliação automática, segurança de webhooks, estornos e fechamento de caixa permanecem integralmente preservados.

---

### B6 — SaaS, planos e onboarding técnico
- **Objetivo:** provisionar, gerenciar, cobrar e controlar entitlements/multiloja de restaurantes com autonomia e auditoria.
- **Critérios, pesos e cálculo:**
  - *Original (`82,50%`):* Planos/Entitlements/Overrides `25%×100` (`25,00`) + Contratos/Trial/Cobrança SaaS `30%×75` (`22,50`) + Provisionamento/Super Admin `25%×100` (`25,00`) + Multiloja/Perfis `20%×50` (`10,00`) = **`82,50%`**.
  - *Ampliado (`77,50%`):* Planos/Entitlements `25%×100` (`25,00`) + Contratos/Trial/Billing `20%×75` (`15,00`) + Provisionamento/Super Admin `20%×100` (`20,00`) + Perfis Especializados `20%×50` (`10,00`) + Multiloja/Redes `15%×50` (`7,50`) = **`77,50%`**.
  - *Homologação (`70,00%`):* Provisionamento/Trial real `40%×100` (`40,00`) + Cobrança SaaS recorrente `30%×50` (`15,00`) + Multiloja/Perfis `30%×50` (`15,00`) = **`70,00%`**.
- **Confirmado:** `product-contract.json` (`2026-11-business-v4`: `pocket` R\$ 99,90 / `pro` R\$ 179,90 com `courier_app` incluído / `premium` R\$ 299,90 / `KÔMA Founders` R\$ 79,90 para 5 vagas com `free_addon_licenses: true` / onboarding padrão R\$ 0,00 e VIP R\$ 299,00; 0% comissão em todos os planos), 8 capabilities com override auditado (`RestauranteCapability`), trial diferido D+7 (`onboarding_trial.py`), multiloja isolada (`RestaurantNetwork*`, `/auth/lojas`), provisionamento sem SQL manual.
- **Business V4 (catálogo comercial):** publicado com Legal 3.7 histórica e sucedido, no pacote jurídico público, pela Legal 3.8. Preços canônicos sincronizados, 11 adicionais especializados com estados explícitos, referências mensais e nenhuma compra avulsa habilitada. Baseline Premium explícito (sem herança automática de capacidades futuras); direitos e snapshots anteriores, inclusive Founders, preservados. Motor de contratação avulsa e campanhas comerciais KÔMA, homologação B8 e integrações especializadas permanecem pendentes. Sem aumento de pontuação por atualização de catálogo.
- **Cobrança SaaS:** Billing V5 integrado na `main` (`#1570`, `#1574`, `#1576`, `#1584`, `#1643`–`#1663`, `#1727`, `#1731`, `#1735`, `#1742`, `#1747`, `#1750`, `#1753`, `#1756`, `#1758`, `#1762`, `#1763`, `#1764` até `edf2af68`), incluindo banner global clicável abrindo aceite inline, diagnóstico de trial automático (`KOMA_SAAS_MANUAL_RELEASE_REQUIRED=false` em produção), delegação granular MCP em `/api/mcp/billing`, leitura segura `signup_delivery_status()`/`list_contract_acceptances_for_admin()`, correções P0 backend/UI (`#1762`/`#1763`: MCP `snake_case`, liberação operacional `grace_until`, guarda out-of-order pós-`refunded`, banner após `owner-handoff`, resiliência e guards de race/sync) e broadcast WebSocket `billing_updated` após webhooks Asaas e mutações admin (`#1764`, `edf2af68`). Webhook produtivo `KOMA Billing V5` (`34aee9f5-5aa4-4ad6-87ae-64000bfbd157`, 9 `PAYMENT_*` + 4 `SUBSCRIPTION_*`), conta Asaas aprovada (`API OK · Webhook OK`), homologação live da Central + `Meu Plano` (`03.11`, em `#9`) e **Legal 3.8 publicada e ativa (`#1653` + `#1654`)**. No Sandbox (`23917076` / `pay_0_a7cwxmsscd2m0z` e `23918140` / `pay_0_2zz5cr4kq1ksj0`), fechados `02.05`, `04.12A–C`, e **conciliados via `run 48421645337` (`sandbox-ops-audit-report-48421645337`) os estornos `R$ -5,00` + `R$ -74,90` (`05.08`, `05.09`, `05.11`, `05.12`, `15.11`, saldo `/finance` `R$ 475,49`, tarifa Pix não devolvida `R$ 0,99` registrada em `ftn_000012182625`, `23918140` preservada)** + troca ao vivo do webhook token (`02.10`); `05.10` permanece bloqueada por limitação oficial do Sandbox (Ação Crítica/SMS impede estado `PENDING` antes da aprovação e retorna HTTP `400` em `/sandbox/payment/{id}/refund/fail`). **Prova produtiva real concluída — ID `15.21` (Forno 27 / ID 3):** fatura `pay_0_de5dqxrgnikuyk` (competência `2026-11`, bruto `R$ 99,90`, tarifa `R$ 0,79`, líquido `R$ 99,11`) liquidada via webhook `PAYMENT_RECEIVED` em `06/12/2026 23h48min47s BRT` com processamento em `615ms`, conciliada como `paid`/`RECEIVED`, assinatura `active`, próximo vencimento `28/12/2026` e `0` duplicidade. **ID 6 segue protegido e intocado** (`Founders R$ 79,90`, dia `30`, `manual_pix`, `first_charge_eligible_at=2026-12-01`, `next_emission_at=2026-12-01`, `delinquency_block_enabled=false`, 0 faturas, pendente de envio/aceite autorizado), mantendo pontuações de B6 inalteradas. Ver Seção L.7.
- **Parcial / Ausente:** os seis presets de categorias do onboarding podem ser aplicados. Seguem pendentes os templates completos de perfis operacionais e a administração consolidada de redes/franquias (relatórios e catálogo de rede).
- **Atualização 15/12/2026 (sem alteração de nota):** PR [#1840](https://github.com/Georlan/sistema-gourmet-bistro/pull/1840) (`662c564ae`, `integrado`) expôs recursos de planos superiores na busca lateral e removeu atalho duplicado de `Fiscal` em `setupMode`; PR [#1844](https://github.com/Georlan/sistema-gourmet-bistro/pull/1844) (`14f142d7d`, `marketing-activation`, `integrado`) alinhou a landing ao `product-contract.json` (`2026-11-business-v4`) sem alterar preços/planos e adicionou proposta de métricas de ativação (`proposto`). Nas Ondas 4 e 6 (`integrado`): PR [#1853](https://github.com/Georlan/sistema-gourmet-bistro/pull/1853) (`d72087c17`, `billing-chrome`) portalizou detalhes de cobrança (`z-75`), ajustou barra fina mobile e exibiu fatura+contrato juntos; PR [#1862](https://github.com/Georlan/sistema-gourmet-bistro/pull/1862) (`c58a8b3e4`, `b6-b10-conta-fiscal`) consolidou `Conta & assinatura` sobre `subscriptionPlans.ts` e separou módulos do sistema vs dispositivos (`CommercialModulesCatalog.tsx`) sem alterar preços, cobrança ou Legal 3.8/3.9.
- **Para 90%:** homologação financeira isolada de cobrança SaaS + aplicação idempotente de templates de perfis operacionais. **Para 100%:** gestão centralizada opcional para redes/franquias e inadimplência/suspensão/reativação 100% automatizada.
- **Próxima missão recomendada:** fechar a homologação do Pix por ciclo da mensalidade no Sandbox: reenvio idempotente do callback, renovação e estorno reconciliado. Validar compatibilidade com a oferta e os aceites antes do piloto. Cartão, boleto e Pix Automático não herdam homologação do Pix convencional.

---

### B7 — Integrações oficiais com marketplaces (foco principal: iFood)

<!-- B7-STATUS:START -->
**Estado vigente em 28/12/2026.** O KÔMA PDV tem `Order` e `Events` homologados em sandbox oficial. A base `4ffd270e3` (#2075, com #2078) foi sucedida pela [#2079](https://github.com/Georlan/sistema-gourmet-bistro/pull/2079), integrada e publicada em `72544fbc727eb8e5fbd4a3d73ddabac315380b28` (API e frontend confirmados às 17h56 BRT no [deploy convergence](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52383643617), [Safety Gate](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52383643431) verde). Inclui #2061, #2063, cadastro assistido #2068, integração multicanal #2070, Catalog/Merchant e persistência do primeiro ACK aceito no ambiente QA. Publicação não equivale a ativação da unidade. **Piloto comercial desligado e oferta indisponível.** O contrato `connect_ifood` continua `planned`, `available=false` e `purchasable=false`. A prova #8756 usou a correção proposta no [#2061](https://github.com/Georlan/sistema-gourmet-bistro/pull/2061) em `a3edffe1f`; a correção já está na main publicada.

**Primeiro pedido em QA.** No sandbox Food, o pedido de teste #1989 passou por aceite manual, KDS e expedição. O iFood devolveu CONCLUDED após o encerramento da base descartável. Falta repetir o fim do ciclo no sandbox externo com a base preservada. Na #2079, em PG17 com transporte simulado, CONCLUDED sobrevive ao ACK 503. A reentrega 202 grava o primeiro recibo e o replay preserva a mesma comanda e o horário de confirmação. O pré-voo comercial continua bloqueado. A #2079 reconhece o marcador TEST da API Merchant e oferece apenas consulta após uma alteração incerta. A conciliação mensal de QA rejeitou resultado externo de outra unidade, competência e solicitação. [Provas e pendências](b7/tasklist-operacao-ifood.md#verificação-de-28122026).

**Publicação de 27/12/2026.** [#2068](https://github.com/Georlan/sistema-gourmet-bistro/pull/2068) em `be9db3dab` exige aceite booleano e ID inteiro. A preparação assistida passou no navegador autenticado com FastAPI e PG17, em 360, 390 e 1366 px, claro e escuro. CNPJ divergente deu 409 sem linha nova. O correto deu 201, persistiu na fila e não ativou vínculo ou cobrança. O [ticket 38571169](https://developer.ifood.com.br/pt-BR/developer/tickets) pede checklist de Merchant e Catalog. Não houve ampliação comercial.

**Escopo de QA da integração.** Na loja Food de teste, a leitura Merchant informou indisponibilidade, sete turnos e nenhuma pausa. Catalog devolveu seis itens. Dois ficaram pausados no banco local e quatro exigiram revisão. A releitura confirmou os vínculos. Shipping retornou cotação sem contratação, Review uma página vazia e Analytics uma amostra D-1. O simulador Financial trouxe loja ou período divergente e a prévia recusou a conciliação. Logistics sem implementação dedicada. O [roteiro](b7/piloto-ifood-food.md#qa-de-módulos-food) separa as provas dos próximos testes.

**Retomada QA de 27/12/2026 (#2072).** A candidata reaproveita as frentes interrompidas: importação de complementos simples e grades de pizza representáveis com rascunhos pausados; edição Merchant somente sandbox com bloqueio de confirmação incerta; prévia Financial por competência, impacto e repasse; origem/saldo multicanal na impressão. A interface de canais mantém estado confirmado até a resposta do servidor. Provas locais: 96 backend, 2 PostgreSQL pendentes na CI, 1.831 unitários, 16 cenários Playwright em 390/1366, lint/build/perf verdes. A amostra anterior de Catalog reconheceu seis itens pausados; pausa remota 201 sem releitura coerente não conta como sucesso. Financial ainda exige CSV mensal e massa coerente, Merchant/Catalog aguardam homologação, Logistics/Shipping/Review/Analytics ainda incompletos. Não é liberação comercial. [Mapa dos próximos passos](b7/retomada-2026-12-27.md).

**Onda 1 — Merchant v1.0 (#2074, 27/12/2026).** Diagnosticada e corrigida a comparação/releitura de `POST /interruptions` (captura do `id` no corpo 201, normalização ISO UTC sem microssegundos e tolerância a `description` vazia), mantendo o bloqueio fail-closed (HTTP 502, sem retry automático) quando o sandbox omite a pausa na releitura. Completado o checklist Merchant v1.0: listagem paginada `GET /merchants`, detalhes da unidade, modalidades e validações com intervalo mínimo de 30 s, atualização de semana completa (`PUT /opening-hours`), pausas/retorno (`201`/`204`), tratamento de `400`/`401`/`403`/`404`/`409`/`429` (`Retry-After`) e UI `IfoodMerchantStatus.tsx` claro/escuro (`audit:light`, 48 pytest e 6 Playwright E2E verdes). Próxima pendência: confirmação no ticket `38571169` e gravação de vídeo oficial no sandbox. Não é liberação comercial.

**Pedido e caixa.** O Kanban filtra por origem e a DRE detalha o bruto por competência sem atribuir recebimento ou repasse. O adaptador de entrada compartilha a validação da unidade e o pedido canônico. Regras de recebimento usam loja e provedor. Canal sem regra exige revisão. Não há liberação de 99Food, Quero Delivery ou KÔMI. Em PG17 isolado, dois ciclos de expurgo espaçados em 60 s removeram 1 e 0 registros. O receptor local detectou parada do expurgo em 119,375 s e do monitor em 124,017 s. Falta a entrega externa no ambiente alvo.

**Retomada do primeiro pedido (27/12/2026).** Recuperadas as correções da bancada interrompida, sem nova ativação. A atividade considera o evento mais recente do merchant ativo; a UI diferencia autorização inativa, prontidão local de teste (app, unidade, vínculo, catálogo, operador e turno) e produção indisponível. Caixa mostra confirmação externa pendente/divergente e não infere quitação de pedido iFood sem pagamento confirmado. Merchant endurece a releitura da pausa e normaliza formatos observados em sandbox, preservando bloqueio de resultado incerto. Financial On-Demand continua segregado: a amostra oficial divergente não comprova CSV, conciliação nem baixa. Nenhum teste em loja real, alteração de flag ou credencial; o piloto comercial segue desligado.

**Próximo marco de operação.** Regularizar a credencial, confirmar a unidade e o responsável, validar o pré-voo e comprovar o expurgo e a entrega de alerta independentes no alvo. O turno depende de autorização explícita do fundador e do responsável. A [prova #8756](b7/tasklist-operacao-ifood.md) confirmou recuperação após ACK e persistência cifrada em 62 segundos, com um GET e uma comanda no sandbox. Revogação e concorrência foram locais. Conferir a versão do piloto no [runbook](b7/piloto-ifood-food.md).

**Onda 1 — Catalog v2 bidirecional e Implantação Expressa (#2075, 27/12/2026).** Implantação expressa concluída em rascunho pausado (preservando cadastro manual), cobrindo fotos validadas (HTTPS público), complementos/subopções, pizzas multi-sabor/frações, combos, horários (`shifts`) e contextos independentes por canal (`contextModifiers`) sem sobrescrever o cardápio próprio KÔMA. Saída bidirecional em sandbox autorizado (bloqueando IDs 1 e 6): criação de categoria, criação/atualização de item, PATCH de opção, lote 100+ com chunking/consulta de `batchId`, de-para persistente (`MarketplaceCatalogLink`), idempotência, resolução explícita de conflito 409 e confirmação por readback na UI `IfoodCatalogPublish.tsx`. Provas locais: 41 pytest focados, 33 testes Catalog e 14 Playwright E2E verdes. Próxima pendência: gravação de vídeo oficial no sandbox após retorno do ticket `38571169`. Não é liberação comercial.

**Histórico por versão.** Os registros abaixo da tabela preservam o contexto de cada ensaio. #1940 substituiu #1937 no cadastro, e #1941 substituiu #1915 na recuperação. As pendências de acesso ao sandbox e de prova de retomada registradas em 22/12 foram atendidas pelo ensaio de 26/12 no SHA indicado acima.

| Frente | Confirmado | Falta para avançar |
|---|---|---|
| App, credenciais e loja | Perfil Profissional, PDV centralizado. O Parceiro mostra o KÔMA e o integrador anterior ativos para a candidata autorizada em 21/12. A unidade foi cadastrada em preparação no KÔMA, sem vínculo iFood, trial ou assinatura. Em Marketplace a opção selecionada é “Não listado”. Os chamados #37518600 e #37574237 estão encerrados. | Confirmar o par exato, a autoridade do responsável e o escopo Order/Events. Preservar o integrador anterior e excluir IDs 1 e 6. A configuração não secreta do par foi preparada no Railway, piloto e presença desligados. A credencial comercial ainda não está no cofre do backend; resolver exposição e custódia antes de operar. Não solicitar autorização repetida nem inferir rejeição comercial. |
| Pedidos, Caixa e eventos | [#1789](https://github.com/Georlan/sistema-gourmet-bistro/pull/1789) consolidou #1749/#1755; [#1799](https://github.com/Georlan/sistema-gourmet-bistro/pull/1799) integrou classificação de pagamento; [#1857](https://github.com/Georlan/sistema-gourmet-bistro/pull/1857) separou bancada de operação real na UI; [#1809](https://github.com/Georlan/sistema-gourmet-bistro/pull/1809) ligou a recuperação pelo catálogo persistido ao runner supervisionado. #3012 provou inbox, ACK após commit, revisão de vínculos, uma comanda, replay sem duplicação e eventos oficiais de aceite/pronto/despacho. Há cancelamento oficial comprovado em teste separado. | Primeiro turno autorizado com um único poller supervisionado, aceite manual, de-para conferido e rollback sem apagar inbox/outbox. Correção ensaiada integrada; comprovar expurgo e alerta independentes no alvo antes de operar. Poller não sobe com a API; o serviço de webhook existe, mas não há rota HTTP montada. Webhook e operação contínua não são pré-requisitos do piloto supervisionado por polling. |
| Catálogo e financeiro | De-para e pendências de itens/adicionais integrados. Cartão pré-pago provado no sandbox; Pix online, dinheiro, forma desconhecida e bloqueio de pagamento misto cobertos em QA, sem equivalência a prova comercial. | Obter e homologar módulos adicionais para publicar catálogo/disponibilidade e conciliar repasses com extrato. Não cobrar de novo pedido pré-pago, nem confundir taxa do pedido com liquidação. |
| Outros marketplaces | Contrato comum, sem conector oficial operacional comprovado para 99Food, Keeta, Rappi ou aiqfome. | Trilha separada, após demanda e acesso oficial. |

**Caixa e cobrança na entrega (26/12/2026, base `d0dede0cf`).** Em QA, o cartão e o detalhe distinguem pré-pago iFood confirmado de dinheiro a receber, mostram troco e o motivo de revisão do de-para. Cobertura em `ifoodPaymentReviewCaixaUi.test.ts` e `marketplace-pdv-kanban.spec.ts`. A informação ao operador não confirma repasse nem gera pagamento local. Falta a conferência em turno autorizado.

**Cadastro iFood em dois caminhos (22/12/2026, revisão do #1937).** O restaurante avulso solicita o vínculo em Configurações → Integrações. Quem já vende no iFood pode fazer o pré-cadastro em `/comecar`, sem reservar CNPJ ou escolher plano. O operador registra a solicitação, registra a aprovação e confere a unidade exata e os módulos Order e Events. Só essa última etapa cria uma loja nova em preparação. O vínculo verificado permanece inativo e a liberação de pedidos está bloqueada. O contrato comercial não mudou. [Fluxo e evidências de QA](b7/tasklist-operacao-ifood.md) incluem concorrência, RLS e retomada após falha. Faltam homologações de Merchant e Catalog para verificação e importação automáticas.

**Preparação assistida de unidade existente (26/12/2026, candidata #2068, base `319fc919`).** Central → Onboarding iFood pode criar ou retomar a intenção no próprio tenant com permissão `platform:integrations:manage`, evidência da autorização, CNPJ e UUID conferidos. Não cria usuário, restaurante, contrato, trial, binding ou pedido; a confirmação do vínculo continua nas transições canônicas. O SHA `6811204c` passou 31 testes SQLite locais, 13 unitários de domínio, lint/build/perf, e na CI 5 testes de onboarding PostgreSQL com role restrita e 8 cenários de navegador em 390/1366, tema claro/escuro. Prova inicial da candidata. Ver atualização de 27/12 acima. A futura importação Merchant/Catalog deve reutilizar a API e o importador já existentes; ver [implantação expressa](b7/implantacao-ifood-express.md).

**Pré-voo depois do cadastro (26/12/2026, base `d0dede0cf`).** O verificador OAuth reconhece a solicitação verificada ligada ao vínculo inativo da mesma loja, sem refazer o pedido de acesso. A prévia preserva o vínculo. A gravação requer autorização específica e revisão exata, com piloto e presença desligados. A regressão `test_ifood_grant.py` usa OAuth simulado e PG17. A credencial comercial e o turno continuam pendentes.

**Proteção da fila (22/12/2026, base `488881c`):** o consumidor exige vínculo ativo do restaurante, provedor e unidade antes da consulta de detalhes e confere o vínculo novamente na gravação. O teste `test_placed_requires_active_merchant_before_and_after_fetch` cobre vínculo inativo sem consulta e revogação durante a busca sem ingestão. A recuperação oficial continua pendente.

**Recuperação protegida, expurgo independente e supervisão (22/12/2026, consolidação do #1915 sobre `cf94f006`):** tabela `ifood_order_recovery` reconciliada em cadeia linear (`20261222b7onb1 -> 20261221b7rec1`, head único, `upgrade`/`downgrade`/`upgrade` validados em PostgreSQL 17) com `FORCE RLS` para `koma_app` (sem `BYPASSRLS`). Suíte PostgreSQL 17 em dois tenants sintéticos cobriu: ACK seguido de falha no processamento/gravação com retomada cifrada sem novo `GET`, replay sem duplicar comanda, revogação de vínculo antes e durante a busca/retomada, corrida concorrente de 2 workers na recuperação (1 único `GET` e 1 única comanda), expurgo offline com importador parado (`purge_ifood_recovery.py` / `ifood_recovery_maintenance.py`, atraso medido de `90s` após janela de leitura de `8 min` sob cron de `180s`) e alerta QA de execução ausente (`check` -> exit `1` / `execution_missing`, sem serviço pago). Medição SQL/HTTP em PG17 (`koma_app`): poll ocioso `204` = `6` SQL / `1` HTTP; ingestão + recuperação = `44` SQL / `3` HTTP (`1 GET`); replay com novo `event_id` = `42` SQL / `2` HTTP (`0 GET`); expurgo offline = `2` SQL / `0` HTTP; benchmark (`55` pedidos em ondas de `1` e `10`) com `1` token reutilizado, `0` duplicatas e `10` replays deduplicados. **Piloto comercial segue desligado (`auto_accept=False`, sem polling comercial, sem ativação de loja).** Pendências externas mantidas separadas: acesso/revalidação no sandbox oficial (sem credencial local autorizada nesta bancada), credenciais de produção no Railway e homologação dos módulos `Merchant` e `Catalog`.

**Concorrência na retomada (26/12/2026, base `d0dede0cf`).** Em PG17, um replay que disputava a reserva com o commit da primeira comanda podia repetir a leitura de detalhe. A referência é checada após a disputa pela reserva. A regressão `test_pg17_replay_racing_with_commit_does_not_reserve_a_second_get` exige um GET e uma comanda. A prova local não libera o piloto.

**Próximo marco:** credencial segura, par exato cadastrado no KÔMA e recuperação homologada. Só depois fazer turno assistido com aceite manual e uma autoridade para confirmar, imprimir e despachar. Não mexer na integração anterior durante a preparação. Ver [evidências e checklist](b7/tasklist-operacao-ifood.md) e [runbook](b7/piloto-ifood-food.md).
<!-- B7-STATUS:END -->

**Como manter atualizado:** este trecho é a única leitura de estado atual do B7 no Guia. Atualizar o quadro no mesmo PR que muda comportamento, escopo, bloqueio ou evidência, com data, SHA e fonte; mudanças externas ficam em PR documental. Não inferir ativação ou homologação a partir de merge. A Seção N e as notas antigas são retratos nas datas auditadas, não estados concorrentes.

### B8 — Financeiro, estoque, custos e produção
- **Objetivo:** controlar estoque, compras, CMV, finanças gerenciais reais (DRE, contas a pagar/receber, fluxo de caixa) e produção gastronômica (lotes/rendimento/buffet).
- **Critérios, pesos e cálculo:**
  - *Original (`92,50%`):* Estoque/Insumos/Fichas/Inventário `30%×100` (`30,00`) + Compras/XML NF-e `20%×100` (`20,00`) + CMV/Custo Médio/Cardápio `20%×100` (`20,00`) + Contas a Pagar/Receber/Fluxo/DRE Real `30%×75` (`22,50`) = **`92,50%`**.
  - *Ampliado (`91,25%`):* Estoque/Fichas `20%×100` (`20,00`) + Compras/XML `15%×100` (`15,00`) + CMV/Margem `15%×100` (`15,00`) + CP/CR/Fluxo/DRE `20%×75` (`15,00`) + Perdas/Lotes/Validade `15%×100` (`15,00`) + Produção Lote/Rendimento/Buffet `15%×75` (`11,25`) = **`91,25%`**.
  - *Homologação (`67,50%`):* Estoque/XML/Inventário `40%×75` (`30,00`) + CMV/Relatórios `30%×75` (`22,50`) + Financeiro Gerencial/Produção `30%×50` (`15,00`) = **`67,50%`**.
- **Confirmado:** núcleo completo B8 implementado no backend (`b8_finance_models.py`, `b8_supply_models.py`, `services/b8_finance.py`, `services/b8_reports.py`, `services/b8_supply.py`, `routes/b8_finance.py`, `routes/b8_supply.py`, migration `20261127b801` com `ENABLE/FORCE ROW LEVEL SECURITY`) e UI (`RelatorioDreTab.tsx`, `RelatorioFluxoCaixaTab.tsx`, `FinanceiroGestaoTab.tsx`, `EstoqueLotesPerdasTab.tsx`, `EstoqueProducaoTab.tsx`):
  - Contas a pagar/receber com parcelamento, baixas idempotentes, juros/descontos, cancelamento com estorno auditável e recorrências;
  - DRE Gerencial por competência usando `ItemCustoSnapshot` (sem tratar compras de estoque como CMV e explicitando `lacunas`) + Fluxo de Caixa realizado/projetado;
  - `FichaTecnicaComponente` universal (produtos, opções de modificadores e sub-receitas) + `ItemCustoSnapshot` imutável na baixa/estorno;
  - `PedidoCompra`, `FornecedorInsumoDePara` com fator de conversão, preview/confirmação de XML NF-e com bloqueio de duplicidade, `LoteEstoque` FEFO e perdas detalhadas;
  - `SubReceita` (com proteção anti-ciclo), `OrdemProducao` com rendimento e geração de lote, e `RegistroBuffetLote`.
- **Parcial / Pendente:** integração de recebíveis confirmados por adquirentes/marketplaces (depende de B5/B7), integração física com balanças (B4) e homologação contábil/operacional em restaurantes reais.
- **Atualização 15/12/2026 (sem alteração de nota):** na Onda 5 (`integrado`), PR [#1860](https://github.com/Georlan/sistema-gourmet-bistro/pull/1860) (`d70ef94e1`, `b8-fichas-custos`) conectou `FichaTecnicaModal.tsx` à Inteligência do Cardápio e `PromotionsSettings.tsx` (lendo `/b8/supply/custos-produtos` com sub-receitas, exibindo `"Sem custo cadastrado"` em vez de `R$ 0,00`/`100%` e separando CMV histórico de margem teórica); PR [#1858](https://github.com/Georlan/sistema-gourmet-bistro/pull/1858) (`c547fcbf1`, `b8-b9-gestao-crm`) aprimorou hierarquia de `estoque/*` (incluindo `recebido_parcial`) e separou conciliação financeira por período de fechamento de turno/DRE. Homologação operacional e contábil em campo segue pendente.

---

### B9 — CRM, fidelização e crescimento
- **Objetivo:** reter clientes e aumentar recorrência com conformidade LGPD e mensuração real.
- **Critérios, pesos e cálculo:**
  - *Original (`77,50%`):* Pontos/Cashback/Cupons `30%×100` (`30,00`) + CRM/Segmentação/Mensuração `30%×75` (`22,50`) + LGPD/Opt-out `20%×100` (`20,00`) + Automação Campanhas WA `20%×25` (`5,00`) = **`77,50%`**.
  - *Ampliado (`68,75%`):* Pontos/Cashback/Cupons `25%×100` (`25,00`) + CRM/Segmentação `25%×75` (`18,75`) + LGPD/Opt-out `20%×100` (`20,00`) + Automação WA Ativa `20%×25` (`5,00`) + Indicações/Aniv./Expiração `10%×0` (`0,00`) = **`68,75%`**.
  - *Homologação (`57,50%`):* Fidelidade/Cupons/Opt-out `45%×100` (`45,00`) + CRM Manual `25%×50` (`12,50`) + Automação WA prod `30%×0` (`0,00`) = **`57,50%`**.
- **Confirmado:** pontos, cashback, cupons com validação atômica, calculadora de economia (`growth_economics.py`), CRM com 5 segmentações explicáveis e atribuição sem dupla contagem, opt-out LGPD granular (`marketing_only`), inbound de consentimento (`whatsapp_marketing_consent.py`) e fila de campanhas (`central_whatsapp_campaigns.py`).
- **Parcial / Ausente:** automação WhatsApp está **desligada por default** via env flags (`KOMA_CENTRAL_WA_CAMPAIGNS_ENABLED`, `KOMA_CENTRAL_WA_CONSENT_ENABLED`); sem expiração automática de pontos/cashback, bônus de aniversário/indicação ou prêmio em produto grátis. *Nota documental:* `docs/engineering/whatsapp-central-campaigns.md` precisa ser atualizado pois o endpoint inbound já existe em `origin/main`.
- **Atualização 15/12/2026 (sem alteração de nota):** PR [#1858](https://github.com/Georlan/sistema-gourmet-bistro/pull/1858) (`c547fcbf1`, `b8-b9-gestao-crm`, `integrado`) refinou clientes/segmentos, fidelidade e cupons/campanhas (`customers/*`, `CuponsTab.tsx`) com estados explícitos (`Ativo`, `Pausado`, `Expirado`, `Envio KÔMA pausado · apenas ambiente autorizado`) sem disparo real de mensagens.
- **Para 90%:** piloto controlado e homologado de campanhas WhatsApp com consentimento confirmado + expiração/bônus de aniversário. **Para 100%:** programa de indicações e mensuração de ROI comercial comprovada em múltiplos clientes.
- **Próxima missão recomendada:** Habilitar piloto controlado de campanhas WhatsApp com opt-in validado em tenant autorizado (não ID 6 sem aprovação) e atualizar `whatsapp-central-campaigns.md`.

---

### B10 — Fiscal
- **Objetivo:** emitir, cancelar, inutilizar, contingenciar e exportar documentos fiscais (NFC-e/NF-e) com segurança jurídica e suporte a todos os modelos de venda.
- **Critérios, pesos e cálculo:**
  - *Original (`48,75%`):* Modelagem/Sequência/Cofre A1/CSC `30%×100` (`30,00`) + Onboarding CE/Preflight/Watcher `20%×75` (`15,00`) + Tributação Editável por Produto `15%×25` (`3,75`) + Emissão/SEFAZ `35%×0` (`0,00`) = **`48,75%`**.
  - *Ampliado (`40,00%`):* Modelagem/Cofre `25%×100` (`25,00`) + Onboarding/Watcher `15%×75` (`11,25`) + Tributação Editável `15%×25` (`3,75`) + Emissão NFC-e/Contingência/Exportação `30%×0` (`0,00`) + NF-e 55/Multi-UF/Peso/Rodízio `15%×0` (`0,00`) = **`40,00%`**.
  - *Homologação (`22,50%`):* Cofre/Preflight `30%×75` (`22,50`) + Homologação SEFAZ `35%×0` (`0,00`) + Produção/Contingência SEFAZ `35%×0` (`0,00`) = **`22,50%`**.
- **Confirmado:** excelente fundação F0/F1 (`fiscal_models.py`, `FiscalSequence` atômico, `FiscalDocumentItem.quantity Numeric(14,4)` já pronto para fracionários, cofre A1/CSC cifrado, onboarding `BR-CE`, preflight, watcher de referências oficiais e calculadora RTC, 15 arquivos de teste).
- **Ausente (bloqueador comercial P0):** **0 providers registrados em `fiscal_providers`**; `issue_fiscal_document` não tem chamadores em produção; sem assinatura XMLDSig/SOAP/transmissão SEFAZ ou conector Focus/PlugNotas; `CashierFiscalProducts.tsx` é somente leitura (sem edição de NCM/CFOP/CSOSN); restrito por `CheckConstraint` ao modelo `65` (sem NF-e 55) e `BR-CE`; sem DANFE, exportação contábil ou contingência offline executável.
- **Atualização 15/12/2026 (sem alteração de nota):** PR [#1862](https://github.com/Georlan/sistema-gourmet-bistro/pull/1862) (`c58a8b3e4`, `b6-b10-conta-fiscal`, `integrado`) separou visualmente em `CashierFiscalSettings.tsx`, `AssinaturaPixTab.tsx` e `ContractDocumentsPanel.tsx` o **Fiscal do restaurante (NFC-e · SEFAZ)** do **Faturamento SaaS do KÔMA**, exibindo pendências reais sem simular emissão fiscal. A emissão real SEFAZ permanece `bloqueado` (`0` providers).
- **Para 90%:** editor de tributação por produto + materializador de venda + conector fiscal real (direto SEFAZ ou provedor homologado) + emissão/cancelamento/inutilização/DANFE/exportação XML em homologação e produção SEFAZ para NFC-e. **Para 100%:** contingência offline comprovada, multi-UF, NF-e 55 e cobertura fiscal validada para venda por kg e rodízio.
- **Próxima missão recomendada (P0 comercial):** Decisão arquitetural (provedor fiscal vs. emissão direta SEFAZ) + editor de NCM/CFOP/CSOSN + primeira emissão homologada em ambiente de homologação SEFAZ-CE.

---

### B11 — Escalabilidade contínua (1 → 10 → 25 → 50 → 100 restaurantes)
- **Objetivo:** manter custo mínimo com 1 loja, compartilhar eficientemente com 10 e escalar sustentavelmente até 100 sem regressão.
- **Critérios, pesos e cálculo:**
  - *Original (`77,50%`):* Eficiência Pool/Workers/DB/Front (1–10) `30%×100` (`30,00`) + Benchmarks PG17 1/10/100 `25%×100` (`25,00`) + FinOps e Gatilhos `15%×100` (`15,00`) + Capacidade 100 Lojas em `RTT=25ms` + `create_order` `30%×25` (`7,50`) = **`77,50%`**.
  - *Ampliado (`66,25%`):* Eficiência 1–10 `25%×100` (`25,00`) + Benchmarks PG17 `20%×100` (`20,00`) + FinOps `15%×100` (`15,00`) + 100 Lojas RTT real + Infra `25%×25` (`6,25`) + Novos equipamentos/marketplaces `15%×0` (`0,00`) = **`66,25%`**.
  - *Homologação (`62,50%`):* Benchmark PG17 `RTT=0/25ms` `40%×100` (`40,00`) + Deploy prod + telemetria `/health` `30%×75` (`22,50`) + Campo >=10 lojas e gatilhos 100 lojas `30%×0` (`0,00`) = **`62,50%`**.
- **Confirmado:** PR1–PR6 integrados na `main` (`#1475`, `#1478`, `#1479`, `#1480`, `#1481`, `#1484`), benchmark PG17 versionado (`backend/scripts/benchmark_b11_scale_1_10_100.py`, `test_b11_scale_1_10_100_pg17.py`), relatório FinOps (`docs/engineering/b11-scale-efficiency-engine.md` — US\$ 5/mês p/ 1 loja → US\$ 5–37/mês p/ 10 → US\$ 46–145/mês p/ 100).
- **Pendente (detalhado na Seção G):** 100 lojas em `RTT=25ms` falham (`49/180` HTTP 500) com `pool=4`; colocalização Railway↔Supabase ou Supavisor Transaction Mode + `pool=8–12`; redução `create_order` (`56 → <20` SQLs); limpeza de serviços auxiliares Railway; migração de PDFs BLOB (10 MB) em `catalog_assistance_requests` para Storage.
- **Atualização 15/12/2026 (sem alteração de nota):** PR [#1841](https://github.com/Georlan/sistema-gourmet-bistro/pull/1841) (`ead651979`, `ops-scale-telemetry`, `integrado`) elevou em bancada PG17.11 (`pool=4+0, RTT=25ms`) 100 lojas de `p95: 9342 -> 6842 ms` (`RPS: 6.07 -> 7.91`) e 1 loja de `p95: 2880 -> 1497 ms`, com `0` timeouts, batch `pg_notify` + `queue_committed`, single-checkout em rotas sync, cache 1800s de token inválido em `print_agents.py` e migration `20261215b11o3` (`91 -> 0` RLS sem InitPlan, `4 -> 0` índices duplicados). Validação em bancada sintética PG17 não comprova carga em produção nem dispensa deploy/monitoramento pós-migration.
- **Para 90%:** aprovar e aplicar colocalização ou Transaction Pooler + reduzir `create_order` para `<20` SQLs + provar `180/180 OK (0% erro)` no Estágio C (100 lojas) em `RTT` realista. **Para 100%:** validação em produção com >=10 lojas ativas simultâneas + cobertura de carga para webhooks de marketplaces e equipamentos.
- **Próxima missão recomendada:** Retomar B11 Onda 2 exatamente no item 1 da Seção G (`create_order` 56 → `<20` SQLs + plano de colocalização/Transaction Mode quando houver autorização).

---

### B12 — Continuidade operacional e contingência
- **Objetivo:** evitar perda de pedidos, duplicidades ou paralisação do restaurante diante de falhas temporárias de rede, backend ou equipamentos.
- **Critérios, pesos e cálculo:**
  - *Original (`62,50%`):* Filas duráveis server-side `25%×75` (`18,75`) + Resiliência WS/SSE/LISTEN/Idempotência `30%×75` (`22,50`) + Journal local equipamentos `20%×75` (`15,00`) + Recuperação formal de quedas `25%×25` (`6,25`) = **`62,50%`**.
  - *Ampliado (`52,50%`):* Filas server-side `25%×75` (`18,75`) + Resiliência Realtime `20%×75` (`15,00`) + Journal equipamentos `20%×75` (`15,00`) + Operação Offline Real `20%×0` (`0,00`) + Balanças/Totens/Pag. interrompidos `15%×25` (`3,75`) = **`52,50%`**.
  - *Homologação (`52,50%`):* Journal Print/WS/Pagamentos `45%×75` (`33,75`) + Contenção operacional `25%×75` (`18,75`) + Simulação real de queda total `30%×0` (`0,00`) = **`52,50%`**.
- **Separação rigorosa (o que existe vs. o que NÃO existe):**
  - *Cache de leitura / Shell PWA:* `courier-sw.js` (só shell `/entregador` + assets) e `courierSnapshotCache.ts` (snapshot cifrado AES-GCM, somente leitura); `koma-sw.js` é exclusivamente Web Push (sem fetch cache).
  - *Rascunho local / retry manual:* `cartDraftStorage.ts` (`sessionStorage`), `operationalRequest.ts` (chave idempotente em `localStorage` para retry manual), `smartpos-android` (`PendingOrderStore`, `FileOperationStore` para reconciliar PlugPag).
  - *Filas duráveis:* `PrintJob` + `IntegrationOutbox` (server-side PG), `journal.db` SQLite WAL no Print Agent e `PrintJournalStore` no Android (anti-duplicidade e reconfirmação), `reconciliation_worker.py` (pagamentos online).
  - *Operação efetivamente offline:* **INEXISTENTE (0%)** — não há fila local de mutações (abrir mesa, lançar item, pesar, fechar dinheiro/comanda) nem motor local de sincronização/resolução de conflitos.
- **Para 90%:** definir e implementar arquitetura de contingência local (ex.: fila local idempotente para PDV/balcão/comanda com sync seguro e bloqueio estrito de aprovação offline de pagamentos externos) + simulação formal de queda de internet/backend. **Para 100%:** teste de campo em restaurante real com queda controlada de link e recuperação 100% íntegra.
- **Próxima missão recomendada:** RFC + POC de contingência offline segura para PDV/Salão (fila idempotente local para lançamentos e pagamentos presenciais não-online, com reconciliação server-side).

---

### B13 — Implantação, suporte e sucesso do cliente

O retorno ao login que descartava o destino foi reproduzido em bancada. A validação física WhatsApp/Android e iOS permanece pendente; ver [registro e checklist de publicação](../operations/support-deep-link-incident-2026-12-01.md).
- **Objetivo:** permitir que restaurantes entrem em produção e operem com autonomia sem depender constantemente do fundador.
- **Critérios, pesos e cálculo:**
  - *Original (`72,50%`):* Onboarding Fast-Track/Provisionamento `25%×100` (`25,00`) + Central Incidentes/Suporte/Super Admin `20%×100` (`20,00`) + Importação Catálogo `25%×50` (`12,50`) + Autonomia/Diagnóstico/Sucesso `30%×50` (`15,00`, elevado pelos PRs `#1485` e `#1486`) = **`72,50%`**.
  - *Ampliado (`60,00%`):* Fast-Track `20%×100` (`20,00`) + Incidentes/Suporte `20%×100` (`20,00`) + Migração Concorrentes/CSV/PDF/Modif. `20%×25` (`5,00`) + Onboarding Segmento/Equipamentos `20%×25` (`5,00`) + Treinamento/Autodiagnóstico/Sucesso `20%×50` (`10,00`) = **`60,00%`**.
  - *Homologação (`60,00%`):* Fast-Track em clientes reais `40%×75` (`30,00`) + Suporte/Incidentes Super Admin `30%×75` (`22,50`) + Autonomia/Autodiagnóstico sem Fundador `30%×25` (`7,50`) = **`60,00%`**.
- **Confirmado:** `FirstAccessOnboarding.tsx` (4 passos bloqueantes mobile-first), `preparando → pronto_para_teste → trialing → active`, `SuperAdminIncidents` (5 fontes reais com ações corretivas), Modo Suporte auditado com TTL, `CustomerSupportWidget`, `SuperAdminRestaurant360`, **deep links contextuais (`?go=`) + WhatsApp quick replies (`#1485`)**, e **autodiagnóstico de tenant + error ring buffer + alerta Telegram (`#1486`)**.
- **Esforço manual ainda necessário (gargalo do fundador):**
  1. Migração de cardápios de PDF/imagem/concorrentes exige download manual de `catalog_assistance_requests` e transcrição manual para JSON; além disso, `POST /produtos/importar` **não importa grupos de modificadores/complementos**!
  2. O importador do onboarding/Caixa recebe texto estruturado, CSV e TSV com prévia editável (#1521). Ainda faltam importação nativa de XLSX e conectores de migração de concorrentes (iFood/Anota AI/Goomer/Cardápio Web).
  3. Liberação de trial/Pix manual e configuração de impressora/OAuth/fiscal ainda demandam acompanhamento humano.
- **Para 90%:** ampliar o importador estruturado existente para grupos de modificadores + assistente de extração de cardápio (PDF/foto → revisão pelo dono) + checklists guiados de impressora/pagamento/balança + painel de saúde de ativação/retenção. **Para 100%:** 5+ restaurantes implantados ponta a ponta sem intervenção manual do fundador.
- **Atualização 15/12/2026 (sem alteração de nota):** PR [#1842](https://github.com/Georlan/sistema-gourmet-bistro/pull/1842) (`223a1e99a`, `ai-ops`, `integrado`) formalizou `ops-contract.mjs` (`Prévia -> Confirmação -> Aplicação`), `ops-index.mjs` (`19/19` entrypoints) e `docs/operations/ai-maintenance-and-conversational-ops.md`; PR [#1844](https://github.com/Georlan/sistema-gourmet-bistro/pull/1844) (`14f142d7d`, `marketing-activation`, `integrado`) entregou 1º item inline em `FirstAccessOnboarding.tsx` preservando categorias existentes + parser BRL rigoroso e QR PNG + convite WhatsApp em `OnlineMenuQrLinks.tsx` (proposta de métricas de ativação segue `proposto`). Na Onda 6, PR [#1862](https://github.com/Georlan/sistema-gourmet-bistro/pull/1862) (`c58a8b3e4`, `b6-b10-conta-fiscal`, `integrado`) consolidou `Configurações → Implantação inicial` (`CashierInitialSetupPanel.tsx`, aguardando `/api/onboarding/status` antes de montar `CatalogAssistanceUpload` e preservando `QuickMenuImportModal.tsx` do `#1834`) e tópicos rápidos em `CustomerSupportWidget.tsx` e `FirstAccessOnboarding.tsx`.
- **Próxima missão recomendada:** Ampliar a importação estruturada para grupos de modificadores e famílias e criar fluxo semiautomático de revisão de cardápio importado pelo próprio dono.

---

## Seção E — Matriz histórica dos recursos investigados

O quadro preserva os achados anteriores às entregas B8. As três linhas de financeiro abaixo foram superadas pela implementação de #1532 e #1539; ver a [Seção L.2](#l2--entregas-integradas-reutilizar-não-reconstruir) para homologação e disponibilidade comercial.

| Funcionalidade | Bloco responsável | Blocos dependentes | Estado atual (`origin/main`) | Evidência objetiva | Prioridade | Esforço estimado |
|---|---|---|---|---|---|---|
| **Integração oficial iFood** | B7 | B1, B3, B4, B5, B11 | **Preparação arquitetural** | Apenas `MarketplaceProviderAdapter`, `ExternalOrderReference`, `IntegrationOutbox`, enum e logo; 0 conector/OAuth/webhook | **P0** | Alto (4–6 sem.) |
| **Emissão Fiscal real (NFC-e SEFAZ)** | B10 | B1, B4, B8, B12 | **Implementado parcialmente** | Cofre A1/CSC, preflight, watcher e `FiscalSequence` OK; **0 providers** em `fiscal_providers`, 0 emissão SEFAZ, UI produtos só leitura | **P0** | Alto (4–6 sem.) |
| **Contas a pagar** | B8 | B1, B5 | **Não identificado** | Só existe `OwnerFinanceMonth` interno do KÔMA (`koma_internal`); 0 modelo/rota para restaurantes | **P0** | Médio (2–3 sem.) |
| **Contas a receber** | B8 | B5, B1 | **Não identificado** | Apenas recebimentos imediatos (`Pagamento`) e faturas SaaS Direct Pix; 0 módulo de títulos/recebíveis futuros | **P0** | Médio (2–3 sem.) |
| **DRE gerencial real** | B8 | B5, B10 | **Não identificado** | `RelatorioFinanceiroTab` exibe só recebimentos - estornos; `product-contract.json` (`#1512`) e busca do Caixa já corrigidos | **P0** | Médio (2–3 sem.) |
| **Contingência offline real** | B12 | B1, B4, B5, B10 | **Não identificado** *(só cache/rascunho)* | `courier-sw.js` faz cache só de shell `/entregador`; `PrintJob`/journal não permitem criar pedidos offline | **P0** | Alto (4–6 sem.) |
| **Prato por peso (kg/g/tara)** | B4 | B3, B1, B8, B10 | **Não identificado (venda)** | `Produto` só tem `preco` unitário; `Item` sem peso/decimal; `unidade_medida` restrita a `Insumo`; `restaurant_profiles.md` marca como aberto | **P1** | Médio (2–3 sem.) |
| **Integração com balanças** | B4 | B1, B2, B12, B13 | **Não identificado** | 0 ocorrências de balança/tara/Serial/WebSerial/Toledo/Filizola/Urano no repo (incluindo `print-agent/`) | **P1** | Médio-Alto (3–4 sem.) |
| **Modo Rodízio (por pessoa)** | B4 | B3, B1, B8, B10 | **Não identificado** | 0 campos/rotas de cobrança por pessoa, adulto/criança ou controle de itens incluídos no rodízio | **P1** | Médio (2–3 sem.) |
| **Prato feito / Prato executivo** | B3 / B4 | B6, B13 | **Implementado parcialmente** | Marmitaria P/M/G completa; PF/executivo não tem perfil/template dedicado nem atalho rápido dedicado no PDV | **P1** | Baixo-Médio (1–2 sem.) |
| **Produção por lote e rendimento** | B8 | B4 | **Não identificado** | 0 modelos/rotas para ordens de produção, sub-receitas, fator de rendimento (`yield`), sobras ou descarte de buffet | **P1** | Médio-Alto (3–4 sem.) |
| **Migração de concorrentes / CSV / PDF** | B13 | B3, B6 | **Implementado parcialmente** | Só JSON estrito (sem modificadores) + upload PDF/foto para transcrição manual no Super Admin; 0 CSV/concorrentes | **P1** | Médio (2–3 sem.) |
| **TEF / Pinpad (PDV)** | B5 | B1, B4, B12 | **Não identificado** | 0 SiTef/PayGo/Stone/Cielo/Rede/Pinpad; SmartPOS Android PlugPag existe em código mas sem homologação física | **P1** | Alto (4–6 sem.) |
| **Buffet livre (preço fixo)** | B4 | B3, B8, B10 | **Não identificado** | Apenas menção `"selfservice"` em comentário de `ConfiguracaoRestaurante.nicho`; sem regra de cobrança por pessoa | **P1** | Baixo (reaproveita Rodízio) |
| **Controle de perdas / desperdícios** | B8 | B4 | **Implementado parcialmente** | `POST /estoque/movimentacoes` aceita `tipo="perda"` com motivo; sem relatório consolidado nem quebra técnica | **P1** | Baixo (1 sem.) |
| **Compras e XML NF-e** | B8 | B10, B1 | **Implementado e testado** *(parcial)* | `POST /estoque/importar-xml` + entrada manual + `Distribuidor` funcionam; falta de-para de embalagem e vínculo com Contas a Pagar | **P1** | Baixo-Médio (1–2 sem.) |
| **Validade e lotes (PEPS/FEFO)** | B8 | B4 | **Não identificado** | 0 colunas de lote/validade em `Insumo`, `ItemEntradaEstoque` ou `MovimentacaoEstoque` | **P2** | Médio (2 sem.) |
| **Comanda individual (cartão/ficha)** | B4 | B1, B5 | **Implementado parcialmente** | Suporta múltiplas comandas por mesa e divisão; falta cartão/ficha física numerada reutilizável independente de mesa | **P2** | Médio (2 sem.) |
| **Painel de senhas (retirada/TV)** | B4 | B3, B2 | **Não identificado** | Apenas `numero_pedido` e rastreamento web individual; sem tela TV/chamada sonora | **P2** | Baixo (1–2 sem.) |
| **Reservas de mesas** | B4 | B3, B9 | **Não identificado** | `Mesa` tem apenas `id/restaurante_id/capacidade/nome`; sem agenda ou status `reservada` | **P2** | Médio (2 sem.) |
| **Fila de espera** | B4 | B9 | **Não identificado** | Nenhuma estrutura de fila de espera de salão | **P2** | Baixo-Médio (1–2 sem.) |
| **Totem de autoatendimento** | B4 | B3, B5, B11 | **Preparação arquitetural** | Apenas enum `OrderChannel.KIOSK = "kiosk"` mapeado para `"cardapio"`; 0 UI/fluxo kiosk | **P2** | Alto (4–6 sem.) |
| **Outros marketplaces (99Food, Keeta, aiqfome)** | B7 | B1, B4, B5 | **Preparação arquitetural** *(99/Keeta)* / **Não identificado** *(aiqfome)* | Enums e ícones para 99Food/Keeta; 0 ocorrências de `aiqfome`; 0 conectores | **P2** | Médio/cada (pós-iFood) |

---

## Seção F — PRs, Branches, Trabalhos Paralelos e Investigação de CI

- **Integrado na `origin/main` desde `96d3729f` (19 PRs):** `#1467`, `#1468`, `#1469`, `#1470`, `#1471`, `#1472`, `#1473`, `#1474`, `#1475` (B11 PR1), `#1478` (B11 PR2), `#1479` (B11 PR3), `#1480` (B11 PR4), `#1481` (B11 PR5), `#1482`, `#1484` (B11 PR6), `#1485` (deep links `?go=` + WhatsApp quick replies), `#1486` (autodiagnóstico de tenant + error ring buffer), `#1488` (correção `Backend Full Suite`), `#1487` (correção regressão real motoboys / `Browser Targeted Gate`).
- **Investigação e resolução das falhas de CI (diferenciando regressões reais de testes desatualizados):**
  1. **`Browser Targeted Gate` — run `45458203059` (8 falhas): REGRESSÃO REAL P0 DE PRODUÇÃO (corrigida no PR `#1487`, `9fd40904`).**
     - *Sintoma:* todas as 8 falhas deram timeout de 30s esperando `combobox` (`Entregador do pedido 87 / 5002 / 5100`) ficar `enabled`.
     - *Causa raiz:* o B11 PR4 (`#1480`, `41ca6ba3`) alterou `src/components/caixa/realtime/useCashierRealtime.ts` para disparar `fetchMotoboys()` somente quando `motoboysLoadState === 'idle'`, mas `src/components/caixa/orders/useCashierOrders.ts:337` inicializava o estado em `'loading'` (sem `'idle'` no tipo). Com isso, `fetchMotoboys()` nunca disparava e o despacho de delivery ficava permanentemente bloqueado.
     - *Correção (`#1487`):* inicializado `motoboysLoadState` em `'idle'`, alinhados os tipos em `CaixaOrdersWorkspace.tsx`, `KanbanOrderDetails.tsx` e `CashierCouriers.tsx`, preservada a guarda anti-thundering-herd e adicionada regressão em `tests/b11-frontend-efficiency.test.ts`. Validado com `lint`, `test:unit`, `build` e `Browser targeted regressions` **100% verde**.
  2. **`Backend Full Suite` — run `45450622399` (3 falhas): 2 TESTES DESATUALIZADOS + 1 ERRO DE TEARDOWN SQLITE (corrigidos no PR `#1488`, `808e2815`).**
     - *2 testes desatualizados:* `backend/tests/test_cardapio_koma_theme_contract.py` (`test_appearance_only_exposes_logo_and_banner_editing` e `test_settings_keep_the_menu_on_the_koma_palette`) ainda exigiam ausência de `type="color"` e `KOMA_MENU_BACKGROUND = '#090a0f'`, contrato substituído intencionalmente pelo Cardápio Universal V2 (`#1456`). Atualizados para validar o contrato vigente (`normalizeConfigBrandColor`, `BRAND_COLOR_PRESETS`, `buildMenuThemeTokens`, ausência de `cor_fundo`, integridade de logo/capa e migration histórica `6c7d8e9f0a1b`).
     - *1 erro de teardown:* `test_multi_tenant_scoping_in_delivery_dispatch` passava todas as asserções (HTTP 404), mas falhava no `finally:` ao deletar `Restaurante(id=888)` por existir `ConfiguracaoRestaurante(restaurante_id=888)` com `NOT NULL`. Corrigido para limpar `ConfiguracaoRestaurante` do tenant temporário antes de excluir `Restaurante`.
- **PRs da triagem inicial confirmados em `main`:** lazy loading de Caixa/Super Admin (`#1483`, `957a497c`), atualização do Vite e restauração de teste (`#1477`, `d433aadb`) e retirada de código morto e mock-preview público (`#1476`, `1fa34c40`).
- **Higiene de branches:** ~1.140 branches remotas acumuladas; limpeza controlada recomendada como tarefa separada posterior.

---

## Seção G — Continuação Exata do B11 (Missão Interrompida)

**Descoberta chave:** A primeira onda completa da missão B11 (PR1 até PR6) **JÁ FOI CONCLUÍDA E INTEGRADA NA `origin/main`** (o PR6 `#1484` é o próprio `HEAD` `78588d60`, em produção no Railway `e93633b1`). **NÃO reiniciar a investigação do B11.**

### Etapas comprovadamente concluídas (preservar sem refazer)
1. **PR1 (`#1475`, `06fa29b5`):** otimização de pool/workers ociosos, cache de mappers e CORS, TCP keepalives `LISTEN`, `SESSION_REVALIDATION_SECONDS=180s`, contagem real WS, fechamento `httpx.Client` MP/PagBank, liberação DB pré-HTTP em reconciliação/fiscal.
2. **PR2 (`#1478`, `5954b137`):** cura do self-deadlock de 4 vias (`queue_committed_broadcast` + remoção de `db.refresh`), `_DB_CLOSE_EXECUTOR`, `selectinload`, fast-paths 0-commit (`print_agents`, `online-orders/control`, `outbox`), `SQL GROUP BY` relatórios, `ETag`/`304` no cardápio público.
3. **PR3 (`#1479`, `04f0b0ce`):** migração `20261124b11a` — **0 policies RLS sem InitPlan**, `FORCE RLS` + `REVOKE` em `produto_familias*`, `-3` índices duplicados, `+5` índices hot-path.
4. **PR4 (`#1480`, `41ca6ba3`):** fim do thundering herd no Caixa/SSE, `manualChunks` (`162 → 88` chunks, `-77,1%` micro-chunks `<2KB`), `public/_headers`.
5. **PR5 (`#1481`, `2ffcfd58`):** otimização CI Playwright (`on-first-retry`), inclusão `src/domain/*.test.ts` em `test:unit`, auditoria semanal garantida.
6. **PR6 (`#1484`, `78588d60`):** benchmark PG17 1/10/100 (`backend/scripts/benchmark_b11_scale_1_10_100.py`), teste de regressão PG17 (`backend/tests/test_b11_scale_1_10_100_pg17.py`) e relatório FinOps (`docs/engineering/b11-scale-efficiency-engine.md`).

### Resultados comprovados no benchmark PG17 (`pool=4, overflow=0`)
- **`RTT=0ms`:** Estágio A (1 loja) `24/24 OK` (`24,55 rps`, `p95=530ms`), Estágio B (10 lojas) `60/60 OK` (`24,82 rps`, `p95=1253ms`), Estágio C (100 lojas) `180/180 OK` (`22,27 rps`, `p95=3230ms`, `0` timeouts vs `131` antes).
- **`RTT=25ms` (Railway `sfo` ↔ Supabase):** Estágio A `24/24 OK` (`5,35 rps`), Estágio B `60/60 OK` (`7,49 rps`, `0` erros vs `51,7%` antes), **Estágio C (100 lojas): `131/180 OK`, `49× HTTP 500`, `52` timeouts** *(comprova gargalo físico do pool=4 com RTT=25ms)*.

### Onda 2 · prova local em 12/12/2026

B2/B11 em `85d322c` sobre `71b84be`. No mix PG 17.9 com RTT simulado de 25 ms e pool 4+0, a etapa de 100 lojas passou de 89/180 para 180/180 HTTP 2xx, 98→0 timeouts do pool e 11→30 retiradas persistidas em 30 tentativas. A sonda de criação isolada caiu de 30 para 26 execuções no serviço e de 60 para 56 no POST. Persistem 8,12 s de fila p95 antes da sessão e piora de mediana nas três escalas menores. [Prova por escala, limites e regressões](../ux/tasklist-organizacao-uso.md#b11-onda-2-e-b2--12122026--qa-isolado). A amostra não certifica capacidade sustentada.

B2 em `522db31` sobre #1826. Em QA local, o corte da resposta após o commit e a reconexão manual no PDV produziram uma única comanda #100 por execução em 360, 390 e 1366 px. O pedido permaneceu em preparo com R$ 35 a cobrar. O reenvio usa a chave existente na sessão. A [tasklist](../ux/tasklist-organizacao-uso.md) separa evidência com PG17 dos testes com respostas controladas.

### Ponto exato de retomada (Onda 2 do B11 — tarefas pendentes)
1. **Redução profunda de SQLs em `OrderApplicationService.create_order` (`56 → <20` SQLs)** — pré-requisito de código para suportar >30 lojas em `RTT=25ms`.
2. **Limpeza dos 4 `duplicate_index` (`WARN`) restantes no Supabase** (detectados ao vivo nos Performance Advisors de 24/11).
3. **Decisão + execução (com aprovação do fundador):** colocalização de região Railway↔Supabase (corta RTT `25ms → ~2ms` sem elevar plano) e/ou migração de `DATABASE_URL` para **Supavisor Transaction Mode** (mantendo `PostgresListenMultiplexer` em DSN Session dedicado) + `DB_POOL_SIZE=8–12`.
4. **Enxugamento FinOps Railway (com aprovação):** avaliar desligamento/remoção de `pre-purge-backup-20260916` (ocioso) e revisão de `evolution-api` + Postgres + Redis (~333 MB RAM).
5. **Migração de PDFs BLOB (até 10 MB) em `catalog_assistance_requests`** para Object Storage + GC automático de fotos de promoções substituídas + alinhamento de `requirements.lock` para Dependency Graph.

---

## Seção H — Ranking histórico das missões recomendadas

Preservado para rastreabilidade. Não usar as estimativas nem tarefas já entregues como fila atual; consultar a Seção L.7 para os próximos passos de financeiro e impressão.

| Ordem | Missão | Blocos | Prioridade | Risco / Valor | Esforço | Paralelizável? |
|---:|---|---|---|---|---|---|
| **1** | **Higiene de CI & Merge Seguro de PRs Prontos:** corrigir os 3 testes falhos na `Backend Full Suite` (`test_cardapio_koma_theme_contract.py` + `test_multi_tenant_scoping_in_delivery_dispatch`), avaliar merge de `#1477` (CVE Vite) e `#1483` (lazy loading) e remover os 4 `duplicate_index` do Supabase | B0, B1, B2, B3 | **P0** | Elimina regressão silenciosa na suíte completa e fecha CVE Vite | Baixo (2–3 dias) | Sim (independente) |
| **2** | **Emissão Fiscal Real NFC-e (SEFAZ-CE):** definir estratégia (provedor fiscal vs. emissão direta), criar editor de NCM/CFOP/CSOSN por produto, conectar `issue_fiscal_document` ao Caixa/PDV e homologar primeira emissão + cancelamento + DANFE em homologação SEFAZ | B10 (B4, B8) | **P0** | Barreira comercial/legal crítica para escalar base pagante | Alto (4–6 sem.) | Sim (trilha fiscal dedicada) |
| **3** | **iFood:** prioridade originalmente definida no ciclo v2.0. Para execução, usar o [estado vigente do B7](#b7--integrações-oficiais-com-marketplaces-foco-principal-ifood). | B7 (B1, B4, B5) | **P0** | Histórico de priorização. | — | — |
| **4** | **Financeiro Gerencial Real (CP/CR/Fluxo/DRE):** corrigir rótulo enganoso de `"DRE"`, implementar Contas a Pagar, Contas a Receber, Despesas, Fluxo de Caixa e DRE Gerencial real + ficha técnica em modificadores | B8 (B5) | **P0** | Elimina promessa falsa de DRE e entrega gestão financeira real | Médio (3–4 sem.) | Sim |
| **5** | **Arquitetura Universal dos 5 Modelos de Venda (Peso + Rodízio + PF):** estender `Produto`/`Item` para `sale_model` (`unit`, `weight`, `per_person`, `fixed_composition`), quantidades decimais, tara/peso bruto/líquido, cobrança por pessoa (adulto/criança) e atalho rápido PF/Executivo | B3, B4 (B1, B8, B10) | **P1** | Desbloqueia self-service, buffet, rodízio, churrascaria, açaí por peso e PF sem duplicar arquitetura | Médio-Alto (4–5 sem.) | Após fechar contrato de domínio |
| **6** | **Agente Local de Balanças (extensão do Print Agent):** protocolo serial/USB (Toledo/Filizola/Urano), leitura estável, tara, diagnóstico, prevenção de duplicidade e fallback manual auditado + homologação física | B4 (B1, B12, B13) | **P1** | Essencial para comercializar o modo prato por peso em campo | Médio-Alto (3–4 sem.) | Depende da Missão 5 |
| **7** | **B11 Onda 2 (100 Lojas em RTT Real) + Enxugamento FinOps:** reduzir `create_order` (`56 → <20` SQLs), colocalizar Railway↔Supabase ou Transaction Pooler (com aprovação) e revisar serviços auxiliares Railway | B11, B0, B2 | **P1** | Garante sustentabilidade de 10 → 100 lojas no piso mínimo de custo | Médio (2–3 sem.) | Sim |
| **8** | **PagBank Connect + SmartPOS Físico + Conciliação de Taxas/Recebíveis:** fechar assinatura webhook e estorno PagBank, realizar homologação física do SmartPOS Android PlugPag e estruturar conciliação de taxas/repasses | B5 (B4, B8) | **P1** | Fecha lacunas financeiras de pagamento presencial e online | Médio (3–4 sem.) | Sim |
| **9** | **Implantação Autônoma de Catálogo (B13):** evoluir `POST /produtos/importar` para CSV + grupos de modificadores/famílias e assistente de revisão pelo dono (reduzindo dependência manual do fundador) | B13 (B3, B6) | **P1** | Remove gargalo humano do fundador na aquisição de clientes | Médio (2–3 sem.) | Sim |
| **10** | **Contingência Offline Segura (B12) + Produção por Lote/Rendimento (B8):** RFC e implementação de fila local idempotente para PDV/Salão (sem aprovar pagamento externo offline) + controle de produção por lote/rendimento/sobras para buffets | B12, B8 | **P1** | Blindagem operacional e gestão real para buffets/self-service | Alto (4–6 sem.) | Após Missão 5 |

---

## Seção I — Histórico de Versões do Guia Vivo

| Versão | Data | SHA `origin/main` | Metodologia | Média Orig. | Média Ampl. | Média Homol. | Observação |
|---|---|---|---|---:|---:|---:|---|
| `v1.0` | 22/11/2026 | `96d3729f949ca3ff0f395777bdc37177000904dc` | Auditoria independente ChatGPT (1 dimensão) | 65,71% | — | — | Baseline histórico preservado integralmente |
| `v2.0` | 24/11/2026 | `9fd40904c92af3a4c8b11f1623bf600f4b2b000a` | 3 dimensões (Orig. `v1.0` / Ampl. `v2.0` / Homol.) | **68,75%** | **57,32%** | **54,91%** | Incorpora Plano Mestre B0–B13 ampliado, 5 modelos de venda, conclusão B11 PR1–PR6, entregas `#1485`/`#1486`, correções de CI `#1487`/`#1488` e revisão fundamentada de B8 e B11 |
| `v2.0-sync` | 27/11/2026 | `a4cd054fcfb32665005ce092f9d40f339900cccc` *(+ estabilização)* | 3 dimensões preservadas (pesos fixos, sem inflação por fix de CI) | **68,75%** | **57,32%** | **54,91%** | Sincroniza `product-contract.json` (`2026-11-business-v2a`: Pocket R\$ 99,90, Pro R\$ 179,90 + `courier_app`, Founders R\$ 79,90), registra correção de aliases DRE/fluxo na busca e vincula os 195 itens `A01–L08` aos blocos `B0–B13` |
| `v2.1-b8-closure` | 28/11/2026 | `e84d1429a9037b0bc92bd7929e57221e10547b64` | 3 dimensões preservadas (sem inflação de percentuais fora de B8) | **71,61%** | **60,89%** | **56,52%** | Encerramento administrativo do B8 (`#1532` + `#1539`, mantido em manutenção e homologação operacional), registro das ondas de Scale Up (`#1519`, `#1521`, `#1524`, `#1537`, `#1540`), Seção K (`#1538`), correção do `Backend Full Suite` (`#1541`) e prontidão para iniciar B7 (iFood oficial) |

---

## Seção J — Consolidação do Backlog: Vínculo dos 195 Itens (`A01–L08`) aos Blocos `B0–B13`

*Fonte canônica dos 195 itens: auditoria sobre `0c067614` (`RELATORIO_1_INVENTARIO_COMPLETO_A01_L08.md`, 26/11/2026), preservando classificação, evidências, histórico, dependências entre blocos e pendências reais sem duplicação.*

| Bloco | Critérios vinculados (Seção D) | IDs Resolvidos / Não Aplicáveis | IDs Parciais / Não Verificados | IDs Pendentes | Dependências entre Blocos |
|---|---|---|---|---|---|
| **B0 — Infra, Disponibilidade e FinOps** | Topologia/Deploy/CI · Backup/Restore PG · Monitor/Smoke · Seg. Op. · FinOps/Ociosos · Recup. Integral | `F06`, `F07`, `F11`, `F14`, `K07`, `K10`, `K12` | `F01` *(não verif.)*, `F02`, `F04`, `F05` *(não verif.)*, `F09`, `F10`, `F12`, `L05` | `F03`, `F08` | `B11` (FinOps/pool), aprovação do fundador (`F03`) |
| **B1 — Integridade e Segurança** | RLS/FORCE RLS · Auth/RBAC/Revogação · Idempotência/Transacional · Auditoria/Credenciais · Seg. Equipamentos/Webhooks | `A01`, `A06`, `A07`, `A08`, `A09`, `A10`, `A11` | `A02`, `E08` | `A12` | `B4` (balanças/salão), `B5` (PagBank/SmartPOS), `B7` (webhooks iFood) |
| **B2 — Performance e Eficiência** | SQL/Índices/Pool · Hot-paths/Deadlocks · Frontend/Chunks/ETag/CWV · Filas/Polling/Realtime · Equip. Modestos | `D06`, `D16`, `E02`, `E07`, `E09`, `E10`, `E11`, `E12`, `E14`, `E15`, `E16`, `E18`, `E19`, `E20`, `E21`, `E24`, `E25`, `E26`, `E27`, `L03`, `L04` | `B09`, `C03`, `C04`, `C09`, `E04`, `E05`, `E06`, `E17`, `E22`, `E23` | — | `B11` (Onda 2 `create_order` + 4 `duplicate_index`), `B3`/`B4` |
| **B3 — Cardápio Digital e Modelos Comerciais** | V2/Temas/UX Mobile · Catálogo/Famílias/Modif./Promoções · Sacola/Checkout/Agend. · Perfis Iniciais · 5 Modelos | `B01`, `B02`, `B03`, `B04`, `B05`, `B06`, `B08`, `B10`, `B11`, `B12`, `B13`, `B14`, `B15`, `B16`, `B17`, `B18`, `B20`, `B21`, `B22`, `B23`, `B24`, `B25`, `K14` | `B07`, `J15`, `K13` | `K09` *(viewport 390×844)* | `B4` (contrato único 5 modelos), `B6` (templates) |
| **B4 — Operação, Caixa, PDV, Garçom e KDS** | Pedidos/Mesas/Salão · PDV/Caixa/Turnos · Garçom/KDS/Entregador · Impressão/SmartPOS · 4 Novos Modos | `A03`, `A04`, `A05`, `C02`, `C08` *(não reprod.)*, `C14`, `C15` *(não reprod.)*, `C16`, `C17`, `D01`, `D02`, `D03`, `D05`, `D07`, `D08`, `D09`, `D10`, `D11`, `D12`, `D13`, `D15`, `D17`, `D18`, `D20`, `D21`, `D22`, `E13`, `J09` | `C01`, `C07`, `C11`, `C12`, `C13`, `C18`, `D04`, `D14`, `D19`, `L01` *(não verif.)*, `L02` *(não verif.)* | `C05`, `C06` | `B3` (5 modelos), `B1` (segurança peso), `B5` (SmartPOS) |
| **B5 — Pagamentos e Conciliação** | Presenciais/Split/Estornos · MP Pix Online · PagBank/Direct Pix · SmartPOS Fin. · TEF/Recebíveis | `G01`, `G02`, `G03`, `G04`, `G05`, `G06`, `G07`, `G08`, `G11`, `G12` | `G09`, `G10` | — | `B1` (assinatura/estorno), `B4` (SmartPOS/PDV) |
| **B6 — SaaS, Planos e Onboarding Técnico** | Planos/Entitlements · Contratos/Trial/Billing · Provisionamento/Super Admin · Perfis Especializados · Multiloja | `G13`, `H01`, `H02`, `H04`, `H05`, `H06`, `H07`, `H08` | `K06`, `L07` | — | `B5` (homologação da cobrança SaaS; ver L.7), `B13` (templates) |
| **B7 — Marketplaces (iFood Prioritário)** | Contrato Abstrato/Idempotência · Auth/Credenciamento/Eventos · Fluxo de Pedidos · Sync Catálogo/Conciliação | — | `I06`, `I08` *(apenas borda/outbox)* | `I01`, `I02`, `I03`, `I04`, `I05`, `I07`, `I09`, `I10`, `I11`, `I12` | `B1` (webhooks), `B3` (catálogo), `B4` (pedidos), `B5` (repasses), `B8` (estoque) |
| **B8 — Financeiro, Estoque, Custos e Produção** | Estoque/Insumos/Fichas · Compras/XML · CMV/Custo Médio · CP/CR/Fluxo/DRE · Perdas/Lotes · Produção/Buffet | `J01`, `J02`, `J03`, `J04`, `J05`, `J06`, `J07`, `J08` | `J14` *(acerto entregadores/equipe)* | — | `B5` (conciliação/recebíveis), `B4` (peso/balança), `B10` (XML/fiscal) |
| **B9 — CRM, Fidelização e Crescimento** | Pontos/Cashback/Cupons · CRM/Segmentação · LGPD/Opt-out · Automação WA · Indicações/Aniv./Expiração | `J10`, `J11` | `J12`, `J13` | — | Aprovação de piloto WA (`J13`) |
| **B10 — Fiscal** | Modelagem/Cofre A1/CSC · Onboarding/Watcher · Tributação Editável · Emissão NFC-e/SEFAZ · NF-e 55/Multi-UF | — | `J17`, `J18` | `J16` | `B4` (venda por peso/rodízio), `B8` (tributação/XML) |
| **B11 — Escalabilidade Contínua (1→100)** | Eficiência 1–10 · Benchmarks PG17 1/10/100 · FinOps/Gatilhos · 100 Lojas `RTT=25ms` + `create_order` | `K11` | `E01`, `E03`, `F13`, `L06` | — | `B0` (FinOps/colocalização), `B2` (`create_order` + 4 `duplicate_index`) |
| **B12 — Continuidade Operacional e Contingência** | Filas Server-Side · Resiliência Realtime/Idempotência · Journal Equipamentos · Operação Offline Real | `C10`, `H10` | — | *(0% offline real — Seção E)* | `B1` (idempotência), `B4` (PDV/Salão), `B5` (bloqueio pag. offline) |
| **B13 — Implantação, Suporte e Sucesso** | Fast-Track/Provisionamento · Incidentes/Suporte · Importação Catálogo · Autonomia/Diagnóstico/Sucesso | `B19` *(N/A código)*, `H03`, `H09` | — | *(grupos de modificadores e migração de PDF/imagem, Seção D/E)* | `B3` (catálogo/modificadores), `B6` (onboarding/planos) |
| **Governança / Processo / Transversais** | Higiene de repositório, documentação, escopo e diretrizes | `K04`, `K05`, `K08`, `K15`, `L08` | `J19` *(P3 sob demanda)* | `K01`, `K02`, `K03` | — |

**Conferência quantitativa:** `12 (A) + 25 (B) + 18 (C) + 22 (D) + 27 (E) + 14 (F) + 13 (G) + 10 (H) + 12 (I) + 19 (J) + 15 (K) + 8 (L) = 195 itens` integralmente vinculados sem duplicação.

---

## Seção K — Estratégia de adoção, diferenciação e evolução de longo prazo (27/11/2026)

**Natureza:** camada estratégica transversal proposta pelo fundador e analisada criticamente em 27/11/2026. Complementa A–J; não altera o denominador V2.0, os pesos, as notas, os 195 IDs históricos nem o contrato comercial. Não é autorização para executar todos os itens agora. Base de referência atualizada do repositório: `e84d1429a9037b0bc92bd7929e57221e10547b64`; PRs B8 `#1532` e `#1539` (continuação do `#1533`) já integrados em `main` (B8 em manutenção e homologação operacional). Preservar a arquitetura vigente e os cinco modelos de venda sobre núcleo único. Registrar hipóteses novas como propostas desta seção, não como defeitos ou entregas já realizadas. Somente incorporar critérios a uma futura versão formal da metodologia mediante decisão explícita, mantendo comparabilidade histórica.

### K.1 — Tese e limites das evidências

O KÔMA deve ser **mais fácil de adotar, operar, confiar e abandonar**, além de útil: não recriar lock-in. Reduzir o risco de migração e provar valor mensurável antes de exigir a troca do PDV. Vantagem pretendida: simplicidade, estabilidade observável, portabilidade dos dados, liberdade de escolha dentro das integrações homologadas e suporte eficaz e economicamente sustentável.

- **Custos de troca:** estudo B2B no setor de TIC ([DOI 10.1108/JOSM-04-2014-0101](https://doi.org/10.1108/JOSM-04-2014-0101)) e pesquisa [National Restaurant Association, 2026](https://restaurant.org/research-and-media/media/press-releases/new-research-from-the-national-restaurant-association-identifies-connected-technology-as-restaurants) sustentam a importância de custo, valor, treinamento e integração. Na pesquisa com 212 operadores, custo (48,8%), adequação/valor (43,8%), lacunas de equipe/conhecimento (41,3%) e integração (38,8%) foram obstáculos à adoção/expansão tecnológica. Contexto dos EUA, não estimativa de churn de PDVs brasileiros. Não afirmar que a maioria dos clientes fica apenas por medo, nem que gigantes são incapazes de inovar.
- **Concorrência já reage:** [Toast documenta sincronização local e limitações offline](https://doc.toasttab.com/doc/platformguide/adminOfflineModeOverview.html) e [Saipos oferece orientação/migração](https://saipos.com/sistema/restaurante/trocar-de-sistema-para-restaurante). Material comercial não comprova eficácia, mas refuta exclusividade. Relatos Reddit/RA servem para levantar casos a investigar, não medir prevalência nem imputar defeitos atuais sem reprodução.
- **Canal direto:** [iFood informa planos de 12% e 23% de comissão, além de taxa de pagamento aplicável](https://blog-parceiros.ifood.com.br/ifood-cadastro/). Contratos e condições variam; usar extratos do restaurante. Canal próprio também tem custos de pagamento, aquisição, entrega, suporte e promoções. Marketplace traz descoberta e logística; complementar antes de substituir. Não garantir economia de 20 pontos de margem, receita em 48h ou custo de aquisição quase zero.
- **Local-first:** [Ink & Switch (2019)](https://www.inkandswitch.com/essay/local-first/) e [Bailis et al., invariant confluence](https://arxiv.org/abs/1402.2237) justificam estudar operação local, mas convergência CRDT não garante estoque não negativo, unicidade de pagamento, numeração fiscal ou autoridade única. Sem reescrever o núcleo online; testar partições, conflitos e recuperação antes de promover uma arquitetura. Imutabilidade de eventos não significa código ou schema imutável; evoluir contratos versionados e preservar auditoria.
- **IA de margem e demanda:** [estudo de desperdício em restaurante japonês no Brasil](https://doi.org/10.1016/j.wmb.2025.100261) e [estudo de previsão em catering](https://www.sciencedirect.com/science/article/pii/S0959652623044232) dão base para experimentar previsão, não provam ganhos universais. Números 28%, 9%, 96,6%, 70%, 47% e redução pela metade não foram rastreados às pesquisas específicas no material recebido; não usar em vendas, metas ou projeções sem fonte e contexto. Começar por baselines simples, dados completos, backtests temporais e pilotos controlados.
- **Comércio agêntico:** [Adobe Digital Insights](https://business.adobe.com/blog/ai-traffic-surge-retail-sites-not-machine-readable) mediu +393% de tráfego referenciado por IA no varejo online dos EUA no 1º trimestre de 2026 em relação ao 1º trimestre de 2025 e conversão relativa +42% em março de 2026; não é demanda de restaurantes brasileiros nem conversão de pedidos autônomos. [McKinsey, 17/10/2025](https://www.mckinsey.com/capabilities/quantumblack/our-insights/the-agentic-commerce-opportunity-how-ai-agents-are-ushering-in-a-new-era-for-consumers-and-merchants) projeta US$ 3–5 tri em comércio de bens orquestrado por agentes até 2030, não receita KÔMA. [ACP](https://github.com/agentic-commerce-protocol/agentic-commerce-protocol), [UCP](https://ucp.dev/specification/overview/) e [Beckn](https://github.com/beckn/protocol-specifications) existem; adoção, adequação ao food service, autenticação e desempenho dependem do ecossistema. Não prometer callbacks <150 ms, substituição de smartphones ou demanda futura garantida.

### K.2 — Experimento comercial: conquistar confiança antes da virada (B6/B13, dependências B0–B12)

1. **Escolha de bolsão:** testar um segmento e território em que o fundador consiga dar suporte. Sugestão, não decisão comercial: hamburguerias ou pizzarias com delivery próprio, 3–5 pilotos de referência. Entrevistar dono, caixa, garçom, gerente e contador; identificar mudança de contrato, inauguração, expansão e dores de integração como sinais de intenção. Não explorar emergência com promessa impossível. Reclamações públicas agregadas para pesquisa; abordagem individual somente por canal apropriado e conforme LGPD/termos, sem spam.
2. **Demonstração personalizada:** catálogo público ou arquivo autorizado → importação em rascunho, categorias, preços, variações/adicionais, imagens autorizadas, validação e confirmação pelo restaurante. Não inventar fotos reais, ingredientes, alérgenos ou informações tributárias; não publicar loja, contatar clientes ou aceitar pedidos sem autorização. Medir tempo até prévia e até catálogo revisado (15 minutos é hipótese para catálogo simples, não SLA).
3. **Entrada gradual / shadow mode:** auditor de custo/CMV somente leitura sobre dados autorizados, demonstração QA isolada ou canal próprio para subconjunto explícito de pedidos, coexistindo com PDV anterior. Definir qual sistema é autoridade de cada pedido, estoque, cobrança, impressão, fiscal e fechamento; nunca emitir/baixar duas vezes ou captar pedido que a cozinha não possa atender. Dados reais de clientes só com base legal e necessidade. Medir valor líquido incremental antes da expansão; WhatsApp opcional, compra web sem exigência de aplicativo.
4. **Migração assistida (“luva branca”):** inventário de dados e dispositivos, importação dry-run com de-para, validação de contagens/valores, exportação de segurança, ensaio em QA, aceite do dono e contador, treinamento por função e virada em janela de menor risco definida pelo estabelecimento. Plano de rollback com fronteira de transações, congelamento da origem e reconciliação de pedidos/pagamentos/fiscal; preservar histórico e portabilidade. Treinar em 30 min é hipótese, não garantia. Sem importar senhas, tokens ou dados de cartões. Fornecer checklist de exportação/saída do próprio KÔMA.
5. **Primeiro pico e sucesso:** acompanhar primeiro turno real, com canal de atendimento, escala sustentável, severidades, escalonamento, comunicação de incidente e contingência documentados. Monitorar tempo de resposta/resolução e capacidade do fundador; “48h” é alvo experimental de melhoria pequena, não garantia nem permissão para ignorar testes. Medir tickets, ativação, retenção D30/D90 e resultado por coorte. Depoimentos somente autorizados, com metodologia e números comprovados; benefício comercial não condicionado a elogio.
6. **Validação econômica:** medir CAC incluindo horas do fundador, implantação, viagens, suporte e subsídios; custo direto mensal por tenant e margem de contribuição SaaS; retenção e expansão líquida, não apenas cadastros. Para o cliente: comparar contribuição por pedido/canal após CMV, taxas, entrega, descontos, marketing, estornos e custo incremental de suporte/embalagem. Economia líquida mensal = custos evitados + contribuição incremental − novos custos. Payback = custo de migração ÷ benefício líquido mensal positivo, com premissas/intervalos; se benefício incerto ou não positivo, não prometer payback. Não oferecer "risco zero", hardware universal, fidelidade inexistente ou SLA sem conferir o contrato vigente.

### K.3 — Vínculos ao Plano Mestre (backlog estratégico sem pontuação adicional)

Horizontes: **A** = após terminar integração B8, usar/reaproveitar e experimentar com poucos clientes; **B** = evoluir com fundamentos e evidências; **C** = opcional futuro condicionado a tração, viabilidade e aprovação. Não reabrir bloco já aceito apenas por adicionar uma hipótese.

| Bloco | Evolução pretendida e hipótese testável | Gate / dependência | Horizonte |
|---|---|---|---|
| B0 | Deploy controlado fora do pico, rollback testado, backup/restore integral inclusive dependências, observabilidade de falhas, custo por tenant. | Medir RTO/RPO e drill real isolado; não alterar infra/backup sem autorização. | A/B |
| B1 | Auditoria de ações críticas ligada a identidade/turno quando aplicável, autorização por operação, revogação e proteção antifraude; tokens de agente com escopos mínimos e trilha de ações. | Testes adversariais, replays, acesso cruzado, minimização de dados; log append-only/tamper-evident onde necessário, assinatura não substitui RBAC. | A/B/C |
| B2 | Velocidade de tarefas no balcão, mobile e notebook modesto; menos cliques sem eliminar confirmações críticas. | Comparar mesmas tarefas e operadores: p50/p95, erros, cliques, conclusão; meta "3 toques" só se medida e segura. | A |
| B3 | Cardápio estruturado e importável, canal próprio sem WhatsApp obrigatório, modificadores/preços/indisponibilidade corretos; metadados nutricionais/alérgenos apenas verificados. | Importação revisada, checkout correto, conversão e margem; preservar cinco modelos existentes. API de catálogo versionada apenas quando necessária. | A/B |
| B4 | PDV e salão ágeis; ponte de borda compatível com hardware testado; KDS por praças com tempos medidos e sincronização de conclusão, override do cozinheiro; depois balanças e IoT. | Piloto de turno, medir tempo/erros e qualidade de expedição; comparar FIFO e agendamento simples antes de otimizador. | A/B/C |
| B5 | Escolha entre provedores realmente homologados, conciliação e taxas transparentes; cartão online, SmartPOS/TEF/Tap-to-Pay conforme demanda. | Idempotência, estorno, comprovante/repasse, teste físico e taxas efetivas; roteamento não pode trocar autorização/contrato ou assumir pagamento offline. Embedded finance é hipótese C. | A/B/C |
| B6 | Planos/entitlements transparentes, onboarding gradual e contratual, CAC/LTV/custo de atendimento por coorte, Founders conforme regras atuais. | Não mudar preço nem take rate; comparar custo e retenção dos pilotos, revisar concessões e sustentabilidade. | A |
| B7 | Integração oficial iFood prioritária; outros canais por adapters, conciliação e deduplicação; rede aberta e logística multi-frota futuramente. | Credenciamento, homologação, pedidos/status/cardápio e reconciliação; não substituir iFood por promessa de rede própria. | A/B/C |
| B8 | CMV e financeiro confiáveis como porta de entrada; importação XML/de-para, custo histórico e rendimento, alertas de alteração de insumo com explicação; previsão de compras e sugestões de preço. | `#1532` e `#1539` integrados em `main` (B8 em manutenção e homologação operacional); dados completos/revisados, sem lucro inventado. Captura automática de XML só por integração autorizada, com regras fiscais e cobertura explícitas. | A/B |
| B9 | CRM com consentimento/base legal, retenção e campanhas mensuráveis, agente conversacional de pedidos opcional via Web/WhatsApp oficial. | Opt-in/opt-out, custo por pedido, controle de frequência, aprovação humana e taxa de correção/transferência; grupo controle para medir efeito incremental, sem contato invasivo. | B |
| B10 | Fiscal brasileiro real, exportação e fluxo do contador; interfaces por jurisdição quando existir segundo mercado. | NFC-e/SEFAZ homologada, contingência conforme regras vigentes e testes do contador; não programar pacotes tributários estrangeiros sem demanda/consultoria local. | A/B/C |
| B11 | Capacidade e custo marginal sustentáveis; contratos versionados/outbox, métricas e hot paths eficientes, sem microserviços prematuros. | Onda 2 e testes 25/50/100 com RTT, falhas e custos medidos; registrar compatibilidade/replay, não prometer estabilidade infinita. | A/B |
| B12 | Continuidade offline progressiva, journal local durável e replay idempotente; avaliar hub local e sincronização entre dispositivos antes de edge mesh/CRDT. | Modelo de ameaças e autoridade offline limitada; testes de internet/energia/LAN, crash do hub, relógio, conflitos, recuperação e reconciliação; nenhuma aprovação fictícia de Pix/cartão/fiscal. | A/B/C |
| B13 | Migração assistida, importação catálogo/CSV/PDF e modificadores com revisão, training por função, primeiro pico acompanhado, suporte e exportação de saída. | Pilotos voluntários, tempo até primeira venda correta, integridade da migração, custo de implantação, adesão da equipe, suporte e retenção. | A/B |

### K.4 — Roadmap condicionado, sem reiniciar o plano atual

- **A — Consolidar e validar:** B8 concluído em `main` e mantido em manutenção/homologação operacional; iniciar **B7 oficial (integração iFood)** mantendo B10 fiscal como frente comercial com dependências externas; puxar recorte mínimo de B13 (importação revisada, checklist de virada/rollback, treinamento e primeiro pico) e B12 (contingência demonstrável) para habilitar pilotos. B11 Onda 2 e B0 seguem conforme limites/risco medidos. Não bloquear primeiros pilotos seguros aguardando 100% de todos os blocos.
- **B — Diferenciação comprovada:** motor de margem com alertas acionáveis, previsão de compras baseada em histórico sazonal, KDS por praças, CRM autorizado, agente de pedidos opcional. Começar por média sazonal/mesmo dia da semana, regras explicáveis e revisão humana; comparar erro (MAE/WAPE quando definido), desperdício medido, ruptura, custo e margem. LSTM/RL só se superarem alternativas simples em validação fora da amostra e piloto econômico. Preços sugeridos, nunca alterar automaticamente sem decisão específica, limites e trilha. Para agente: interpretar áudio/texto como intenção não confiável, validar produto/modificadores, preço, disponibilidade, endereço, taxa e capacidade no núcleo canônico; confirmação humana do resumo e valor, pagamento por fluxo autorizado, idempotência, transferência ao atendimento. Usar documentação vigente [WhatsApp Business Messaging Policy](https://whatsappbusiness.com/policy/) e [ANPD legítimo interesse](https://www.gov.br/anpd/pt-br/assuntos/noticias/anpd-lanca-guia-orientativo-sobre-legitimo-interesse); não contornar restrições por automação não oficial.
- **C — Opções de longo prazo:** contratos de integração legíveis por máquina, descoberta e reserva temporária com expiração, APIs/módulos MCP/ACP/UCP/Beckn somente para canal com demanda comprovada; escopos, autenticação, consentimento do comprador, autorização de pagamento, revalidação de preços/capacidade, quotas, isolamento, proteção contra prompt injection e rollback. Não expor MCP nativo por tenant ou transferir autoridade de pedidos ao agente por antecipação. Internacionalização progressiva após validação local; currency/timezone/locale e fiscal como limites de módulo, sem refatoração global preventiva. IoT e visão computacional somente mediante custo, instalação, precisão, manutenção, segurança e privacidade aceitáveis. Bolsa de capacidade, leilão multi-frota e compras coletivas B2B somente com densidade local comprovada, parceiros, governança de qualidade/entrega e modelo econômico; não prometer rede que ainda não existe.
- **Receitas futuras são opções, não política:** preservar zero comissão KÔMA, preços e Founders do `product-contract.json` vigente. Take rate de 0,65%, taxa de 3,5%, rebate 2–5%, 12%/88% da receita e crédito em 1 clique são hipóteses não validadas, em parte conflitantes com posicionamento atual. Não alterar contrato, lançar crédito, reter dinheiro de terceiros ou cobrar taxa sem autorização. Estudar separadamente unit economics, risco/chargeback/inadimplência, conflitos de interesse, responsabilidade, parceiros e regulação. [BCB/CMN Resolução Conjunta 16/2025 — BaaS](https://www.bcb.gov.br/estabilidadefinanceira/exibenormativo?numero=16&tipo=Resolu%C3%A7%C3%A3o+Conjunta): eventual embedded finance com instituição autorizada, avaliação jurídica e contrato; não inferir que dados de caixa eliminam risco de crédito. Compras coletivas precisam de consentimento comercial e transparência de rebates; manter recomendações de fornecedores imparciais.

### K.5 — Regra permanente de validação

Para cada hipótese, registrar: problema observado, segmento, baseline medido, proposta, custo (incluindo suporte), experimento, amostra/limitações, risco, resultado e decisão continuar/ajustar/descartar. Separar níveis: proposta, protótipo, implementado, integrado, publicado, testado, homologado. Resultados de simulação não são resultados de campo. Métricas sem denominador, origem ou janela não são evidência. Antes/depois não prova causalidade sem controlar sazonalidade, promoções, mix e demanda; utilizar comparação por coorte ou teste controlado quando viável. Tratar dados pessoais conforme finalidade/base legal, retenção, exportação segura e minimização. Respeitar direitos de imagens, dados e contratos. Não usar benchmarking competitivo para prometer resultados não observados.

**Princípio de continuidade:** terminar o escopo aprovado de cada bloco com critérios de aceite e manutenção sustentável; preservar ideias de longo prazo no backlog sem aumentar indefinidamente os requisitos para fechar uma missão. Novos recursos só entram no denominador mediante versão formal aprovada, evidência e prioridade. O produto deve ser útil hoje e evoluível amanhã, não uma plataforma supostamente perfeita daqui a dez anos.


---

## Seção L — Guia de Expansão do KÔMA: catálogo vivo de capacidades e novas frentes (29/11/2026)

**Natureza:** atualização documental incremental e planejamento de produto. Este anexo preserva integralmente A–K, os 195 IDs históricos e os denominadores da metodologia v2.0. As notas oficiais continuam as da Seção C: 71,61% original, 60,89% ampliado e 56,52% homologação. Não usar esses valores como nova auditoria de campo. Autoatendimento e os blocos B15–B17 são **candidatos de expansão sem pontuação**, não quatro novos blocos oficiais já aprovados na metodologia. A eventual promoção ao painel exige nova versão, critérios ponderados, baseline, evidências e decisão explícita do fundador. Preservar os cinco modelos de venda e o núcleo único de pedido, catálogo, pagamentos, impressão, estoque e fiscal.

### L.1 — Referência verificada em 29/11/2026

- Main consultada: [`83bc1dda49f1056d6fb534c827f08073b486263e`](https://github.com/Georlan/sistema-gourmet-bistro/commit/83bc1dda49f1056d6fb534c827f08073b486263e), merge #1563, 12h09 BRT. [Comparação com o SHA auditado na Seção A](https://github.com/Georlan/sistema-gourmet-bistro/compare/e84d1429a9037b0bc92bd7929e57221e10547b64...83bc1dda49f1056d6fb534c827f08073b486263e): 19 commits posteriores, incluindo atualização documental #1542.
- Fontes primárias: [AGENTS.md](../../AGENTS.md) (regras de entrega, eficiência, isolamento), [Scale Up Tracker](../operations/scale-up-tracker.md), [contrato comercial](../../product-contract.json), histórico de commits e PRs, [Core Universal de Impressão](../engineering/universal-printing.md), [adapter de marketplaces](../../backend/app/adapters/orders/provider_adapter.py) e [contrato de provedor fiscal](../../backend/app/fiscal/providers.py). O diagnóstico fornecido pelo fundador de 29/11 sobre `d26b59f19dcd` e a análise competitiva/comercial anterior servem como insumos de priorização, não como provas independentes de implantação, ausência de função ou contrato.
- Gates no SHA consultado: [Main Push Safety Gate](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/46276768773), [Production smoke](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/46276768728), [Secret history scan](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/46276768735) e Cloudflare Pages verdes. Isso comprova os respectivos checks, não a versão em todos os serviços nem homologação real. Deploy Railway/Supabase e equipamentos não foram consultados independentemente nesta atualização.
- **Regressão de teste observada neste corte:** [Backend Full Suite 46278650382](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/46278650382): 3399 aprovados, 95 ignorados, 1 falha. `test_tenant_10_complete_deprovision_verification_and_no_reuse_policy` espera `10/logo/test-logo.webp` em uma lista vazia (linha 354). A [revisão de estabilidade de 04/12](#revisão-de-estabilidade-em-04122026) registra a reprodução e a causa nas fixtures.
- **Cortes de B8:** os 52,50%/41,25%/45,00% da revisão histórica antecedem o motor integrado. O painel e a Seção D registram 92,50%/91,25%/67,50%. Fechamento contábil operacional e disponibilidade comercial exigem evidência própria.

### L.2 — Entregas integradas: reutilizar, não reconstruir

| ID de atualização | Entrega integrada em main | Evidência | Dono / lacuna residual |
|---|---|---|---|
| L-INT-01 | Motor financeiro e produção: CP/CR, DRE, fluxo, custos e produção | #1532, #1539, Seção A | B8: manutenção, homologação mensal e conciliação; contrato Finance ainda indisponível |
| L-INT-02 | Importador estruturado, duplicação, lote, categorias e presets; pizza meio a meio | #1521, #1524, #1537, tracker Waves 2–4 | B3/B13: homologar segmentos; OCR/PDF e migração são incrementos, não outro importador |
| L-INT-03 | Cadastro guiado/expresso/CLI/Super Admin com motor único; contrato vinculado ao tenant preparado e hardening | #1540, #1546, #1553; tracker Waves 5–6 | B6/B13: primeiro pedido e cobrança em piloto autorizado; preparação não equivale a trial ativo |
| L-INT-04 | Desprovisionamento, auditoria, escopos e limpeza Storage protegida | #1547, #1553, #1554 | B1/B6: suíte completa vermelha em L.1; nenhum teste destrutivo real |
| L-INT-05 | MCP: contrato, health, checkout, impressão, inventário, prontidão, prévia de provisionamento, verificação de desligamento, anomalias de catálogo; OAuth e gates | #1548, #1550–#1555, #1557 | B0/B1/B6/B11/B13: verificar reconexão OAuth, renovação, scopes, opt-in e disponibilidade. MCP interno não é KÔMA API/IA comercial |
| L-INT-06 | Diagnóstico PDV e prevenção de produto ativo com grupo obrigatório inviável | #1556, #1558 | B3/B4: confirmar que todos os caminhos de manutenção, importação e pedido preservam o invariante |
| L-INT-07 | Android 58/80 mm, build v1.2.0; Core Universal já existente | #1519, #1547; tracker; contrato de impressão | B4/B12: instalação, papel real, Bluetooth bloqueado/reconexão, assinatura/distribuição e versão instalada |
| L-INT-08 | Segunda via com deduplicação de reenvios próximos; tela única conexão/fila/busca/histórico/reimpressão | [#1562](https://github.com/Georlan/sistema-gourmet-bistro/pull/1562), [#1563](https://github.com/Georlan/sistema-gourmet-bistro/pull/1563) | B4/B12/B13: validar papel e perda de conexão; não tratar aceite como impressão confirmada |
| L-AND-01 | Diagnóstico local somente leitura do Print Agent desktop, `/agent/status`, CLI de status | [#1564](https://github.com/Georlan/sistema-gourmet-bistro/pull/1564), integrado em `b055f8a0` | B4/B13: diagnóstico integrado; instalação, distribuição e saída física têm evidências próprias |
| L-AND-02 | Documentação Pocket e verificação de aceite | [#1559](https://github.com/Georlan/sistema-gourmet-bistro/pull/1559), **aberto** na consulta | B6: não altera preço, contrato aceito ou cobrança |

**Regra de status de cada capacidade:** usar `PROPOSTA`, `BASE INTEGRADA`, `PARCIAL`, `PR ABERTO`, `INTEGRADO`, `PUBLICADO`, `HOMOLOGADO` ou `A VERIFICAR`, com SHA/PR, evidência de deploy, evidência do fluxo e data. `A VERIFICAR` não significa inexistência. Itens abaixo são lacunas, recortes de homologação e propostas de expansão; conferir código e contrato antes de construir. Não duplicar critérios nem converter proposta em regressão. IDs L-EXP identificam capacidades complementares (não substituem A01–L08).

### L.3 — Expansão por bloco oficial (B0–B13)

**P0** = proteger integridade/turno ou resolver falha confirmada; **P1** = habilitar vendas e implantação; **P2** = expansão depois dos gates; **P3** = aposta dependente de demanda. Prioridades são propostas, não compromisso de prazo.

| ID / bloco dono | Capacidades a concluir, homologar ou validar | Prioridade / dependência | Aceite verificável |
|---|---|---|---|
| L-EXP-00 · B0 | Restore integral banco + Storage + dependências; inventário e custo por tenant/serviço; alertas e rollback fora do pico; revisar serviços auxiliares ociosos sem desativar por hipótese | P1; B12/B11 | Drill isolado com RTO/RPO medidos, integridade e evidência de dependências; custo marginal por loja |
| L-EXP-01 · B1 | Suíte de desligamento/Storage; revisar RLS e advisors após novas tabelas; segurança de sessão/ações críticas, webhooks, dispositivos, tokens e agentes; rate limit distribuído quando necessário | P0/P1; B0/B11 | Testes negativos/positivos entre tenants, revogação/replay, perda de conexão e suite verde; tenant 6 protegido |
| L-EXP-02 · B2 | Reduzir consultas de `create_order` (baseline histórico 56, alvo <20 sujeito a re-medição), polling/GET duplicados, índices redundantes, chunks/imagens; orçamento mobile; medir tarefas de balcão | P1; B11 | Mesma carga/fluxo antes-depois, consultas por transação, p95, cliques, erros e budgets sem regressão |
| L-EXP-03 · B3 | Consolidar cinco modelos de venda; peso, composição PF/executivo, rodízio e misto; preços por canal/horário e combos, ofertas programadas, disponibilidade, restrições/alérgenos verificados, variações e modificadores; importação revisável (reusar motor atual); catálogo consistente entre canais | P1/P2; B4/B7/Autoatendimento | Mesmo preço autoritativo, carrinho e estoque corretos em todos os canais; validar coexistência dos modelos sem arquitetura paralela |
| L-EXP-04 · B4 | Aperfeiçoar salão/garçom e PDV: balança/tara, peso/decimais, rodízio por pessoa, buffet/PF, divisão e transferência de mesa/comanda, reservas/fila de espera, pedidos agendados e expedição; KDS por praça, tempo e painel de retirada; escala e produtividade por função (sem virar RH genérico). Revisar o que já existe antes de desenvolver | P1/P2; B3/B5/B12 | Turno de teste com mesa, balcão, retirada/delivery e diferentes modelos; sem duplicar produção/serviço/quitação; hardware real em piloto autorizado |
| L-EXP-04P · B4 | Evolução KÔMA Print: instalador/update controlado no Windows e Android, estado local, central de equipamentos, diagnóstico acionável, pareamento preservado, baixo uso ocioso; migração com reversão e remoção de legado após comprovar troca, sem reinstalar para cada correção pequena | P0/P1; B1/B12/B13; diagnóstico local #1564 integrado | Um núcleo/uma fila; browser fechado, reboot, spooler, perda de rede, recuperação, cliques concorrentes e confirmação física; atualizar sem perder configuração nem deixar versão antiga concorrente |
| L-EXP-04D · B4 | Entregas próprias: mapa/zonas e cálculo de taxa, despacho e agrupamento por entregador, rastreio e ETA, confirmação de retirada/entrega, prestação de contas, gestão de capacidade e atrasos; garçom em maquininha como opção operacional | P2; B3/B5/B7 | Piloto de entregas com ETA honesto, trilha de custódia e reconciliação; avaliar roteamento simples antes de otimização avançada |
| L-EXP-05 · B5 | Concluir PagBank/SmartPOS, webhooks/estornos, pagamento integrado na maquininha, TEF/Pinpad e cartão online, Tap-to-Pay conforme demanda; conciliar taxas, recebíveis, antecipações, estornos, chargeback e repasse, com diferença explícita entre Pix próprio declarado e confirmação financeira | P1/P2; B1/B8 | Homologação por provedor/dispositivo; pagamento único, estorno correto, extrato conciliado; sem confirmar ficticiamente no offline |
| L-EXP-06 · B6 | Três planos base, entitlements e adicionais especializados; campanhas do próprio SaaS (ofertas temporárias por plano/módulo, desconto, início/fim, elegibilidade, trilha, expiração e renovação sem surpresa); portal de assinatura, upgrades/downgrades, prorrata quando aprovada, recorrência, inadimplência e reativação; CAC/LTV/retention e margem por coorte | P1; B1/B13/B15; contrato canônico | Uma fonte de verdade para landing/checkout/contrato/cobrança/UI/API; promoção não sobrescreve Founders; preço final e elegibilidade auditáveis; compra e revogação testadas |
| L-EXP-07 · B7 | iFood oficial primeiro: credenciamento, OAuth, catálogo e de-para, recebimento/ack/aceite/cancelamento, status, indisponibilidade, integração logística, repasse e reconciliação; depois outros marketplaces com demanda (99Food/Keeta etc. são opções, não conectores prontos) | P1; B1/B5/B8/B16 | [Contratos e bancada da fundação](b7/arquitetura.md). Gates: homologação oficial, replay e falhas, pedido único no Caixa/KDS/estoque pelo `OrderApplicationService` e repasses conferidos com extrato. |
| L-EXP-08 · B8 | Homologar CP/CR, DRE competência, fluxo caixa, inventário, XML, ficha técnica e produção/lote; custos/rendimento/perdas/validade e compras; conciliar financeiro com banco/adquirente/marketplace e exportar para contador; previsão e auditor inteligente como B17, sem reabrir motor inteiro | P0 para integridade; P1 homologação; B5/B7/B10 | Fechamento completo com saldos iniciais, inventário e DRE verificáveis; pagamento, estoque e fiscal reconciliados; dados faltantes explicitados |
| L-EXP-09 · B9 | CRM, pontos/cashback/cupons existentes: homologar; completar indicação, aniversário, expiração, abandono, recompra, segmentos, calendário e campanhas mensuráveis; canal próprio web e notificações autorizadas; WhatsApp oficial futuro condicionado à decisão de integração (sem Meta agora) | P2; B1/B3/B17 | Consentimento/opt-out, limite de frequência, grupo controle, custo por campanha e margem incremental; não confundir campanha do restaurante com campanha SaaS B6 |
| L-EXP-10 · B10 | Fiscal real: selecionar provedor, editor NCM/CFOP/CSOSN e regras vigentes, NFC-e 65, cancelamento/inutilização/contingência, DANFE/XML, exportação contador; NF-e 55 e múltiplas UFs/regimes depois de demanda | P1; B1/B5/B8 | Autorização SEFAZ com chave/protocolo/XML e eventos reais em ambiente autorizado; homologação com contador; não declarar emissão só por estrutura |
| L-EXP-11 · B11 | Onda 2: hot paths, Super Admin sem varredura O(N), reconciliação, pool/RTT, custo por pedido, workers e carga 25/50/100; quotas e performance para multi-loja/API/IA | P1; B0/B1/B2 | Repetir benchmark PG17 100 lojas/RTT25ms (histórico 131/180 sucesso) e demonstrar estabilidade, p95/erros/custo com workload representativo |
| L-EXP-12 · B12 | PDV offline progressivo, journal local durável, impressão local, replay idempotente, reconciliação, hub/LAN e falha de equipamento/energia; monitorar filas e backlog sem duplicação | P1/P2; B1/B4/B5/B10 | Internet cortada, reinício, conflitos e retorno, sem inventar quitação ou autorização fiscal; preservar operação online atual |
| L-EXP-13 · B13 | Migração de concorrentes com prévia/de-para e validação (PDF/foto/planilha, catálogo e modificadores, clientes/histórico só autorizados); treinamento por função, setup de equipamentos, checklist do primeiro pedido e pico, central de ajuda, diagnóstico de suporte, exportação de saída e custos de implantação | P1; B3/B4/B6 | Piloto voluntário, tempo até primeira venda correta, reconciliação de dados, rollback e aceite, medir tickets e retenção D30/D90 |

**Organização do produto (transversal, sem criar app por módulo):** mapear navegação atual antes de redesenhar. Organizar por papel e entitlements: Operação (Caixa, salão, produção, entregas e retiradas), Cardápio, Estoque/Compras, Financeiro, Clientes/Marketing, Fiscal, Equipamentos, Gestão/Relatórios, Ajuda/Implantação. Configurações avançadas aparecem quando necessárias; atalhos contextuais em vez de menus duplicados. Painel gerencial acionável: venda, produto, cozinha, salão, delivery, equipe, estoque, financeiro, marketing e, futuramente, redes. Medir tempo/erros em mobile, poucos cliques e segurança. Não misturar financeiro da loja com cobrança KÔMA; B2/B4/B6/B8/B13 são donos dos fluxos respectivos.

#### L.3.1 — Conferir e dividir vendas no Caixa (B4, com B5/B7/B10)

**Direção registrada em 16/12/2026.** Backlog para implementação futura, sem alterar a pontuação dos blocos ou indicar recurso homologado. Reaproveitar o motor de pedidos, os recebimentos parciais e por itens e os serviços de impressão já existentes. Mesa, balcão, retirada, entrega e marketplace compartilham identidade e histórico; não criar outra venda para exibir, transferir, conferir, receber ou reimprimir.

1. **Detalhe operacional único.** Abrir em painel lateral no desktop sem perder a fila; no celular, usar uma tela de detalhe compacta, devolvendo posição, filtro e foco ao sair. Mostrar sem cliques extras número, cliente, mesa/modalidade, canal de origem, status, itens/modificadores, observações relevantes, total, valor pago e saldo. Na linha do tempo, mostrar somente eventos reais com horário: chegada, preparo, pronto, saída, retirada/entrega, fechamento ou cancelamento, conforme o fluxo. Não criar uma etapa «Pronto» artificial para mesas. Separar concluídos e cancelados do turno da fila ativa, com acesso a busca e detalhe, sem ocupar o espaço do Kanban.
2. **Ações que seguem o estado.** Próxima ação e reimpressão acessíveis sem menu. Distinguir *imprimir cupom/conta*, *imprimir produção* e *reimprimir via já enviada*; reimpressão não cria pedido nem reinicia produção. Alterar modalidade, ajustar itens, cancelar, estornar ou corrigir status são ações secundárias com permissão, confirmação e trilha apropriadas; preservar histórico com motivo, origem, data e operador quando aplicável. Se uma retirada virar mesa, manter a mesma comanda, cliente/contato, itens, observações e recebimentos; registrar a mudança de modalidade e destino.
3. **Conferir e dividir.** Usar o checkout existente para selecionar itens, dividir por pessoa/valor e registrar recebimentos parciais, inclusive métodos diferentes. Mostrar subtotal, descontos, acréscimos, taxa, total, pagamentos efetivos e saldo; o backend calcula em centavos e define como ratear sem perder centavos ou cobrar duas vezes. Exemplo sintético: R$ 29,99 − R$ 20,09 + R$ 0,99 = R$ 10,89. Separar intenção/método declarado, pagamento pendente, confirmado, estornado e repasse. Venda paga online: **Não cobrar** e **Ver pagamentos**, sem quitação repetida; receber não conclui retirada/entrega, e pagamento aprovado não prova repasse.
4. **Meios e integrações conforme a configuração.** Montar os botões a partir das capacidades efetivas da loja, do caixa/terminal quando aplicável, do tipo de venda e da permissão do operador. **TEF só aparece se estiver contratado/habilitado conforme o plano, configurado e autorizado para aquela operação.** Sem TEF configurado, manter somente os meios aplicáveis já disponíveis; cartão manual não é TEF integrado. Se estiver configurado, mas a conexão ou o terminal estiver indisponível, informar a razão, não habilitar cobrança por TEF nem confirmar pagamento sem retorno; usar alternativa permitida somente por escolha do operador, evitando cobrança em duplicidade. Aplicar o mesmo princípio a SmartPOS, Pix integrado e outros adquirentes. Exibir emissão fiscal ou vínculo de marketplace apenas com fluxo real habilitado e permissões válidas; conciliação/repasse e NFC-e em entregas próprias com homologação. Sem botões que simulam disponibilidade.
5. **Sequência e prova.** Primeiro unificar detalhe, conferência e reimpressão para mesa, retirada e entrega em bancada; depois evoluir divisão e trilha onde faltar cobertura. Só então ativar opções integradas por loja/terminal conforme homologação B5/B7/B10. QA sintético em desktop e celular: mesa dividida e saldo exato após recebimentos parciais; retirada transferida sem perder cliente ou valores; iFood pago online sem cobrança duplicada, preservando confirmação da retirada separada; mesa/entrega desabilitada sem sumir pedido ainda em aberto; TEF não configurado, configurado funcionando e configurado indisponível; reimpressão sem duplicar produção. Validar clique repetido, reconexão e retorno à fila; sem usar loja real ou ID 6 em testes.

### L.4 — Novos blocos candidatos (sem alterar a média histórica)

Os quatro domínios a seguir representam produtos com usuário, entrega, operação e critério de aceite independentes. As capacidades internas já existentes continuam nos respectivos blocos B0–B13. Dependências são vínculos, não dupla pontuação.

#### Candidato sem numeração — Autoatendimento e terminais (Totem e Tablet)
**Estado:** planejado; contrato `future_modules.totem` indisponível/não comprável. QR Code, checkout, catálogo e Caixa são bases reutilizáveis B3/B4; não equivalem a totem homologado. Na Onda 6 (`#1862` / `c58a8b3e4`, `integrado`), `QaFeaturePreviews.tsx` adicionou prévia navegável isolada para Totem/Tablet, Balança/Peso e Rodízio sob a flag `isQaPreviewsEnabled()` (`src/config/qaPreviews.ts`), **desligada em produção** e sem salvar, cobrar ou definir prazo.
- **Totem:** seleção de modalidade, catálogo visual, personalização, combos e upsell, acessibilidade, revisão do pedido, checkout integrado, comprovante/senha e encaminhamento ao KDS/caixa.
- **Tablet de mesa/balcão:** sessão de mesa isolada, pedidos adicionais com controle de duplicação, solicitar garçom/conta, expiração e reset seguro; não exigir login do consumidor para consulta.
- **Gestão de terminais:** pareamento por loja/dispositivo, modo quiosque, configuração remota autorizada, saúde, atualização e recuperação, bloqueio de saída, limpeza de sessão, licenças por terminal. Não criar fila de pedidos própria.
- **Gate de MVP (P2):** terminal físico de teste: pedido com modificadores e indisponibilidade, pagamento autorizado ou envio ao caixa, impressão/KDS, falha e retomada sem duplicar nem expor sessão anterior. Medir tempo por pedido, fila, conversão e custo de hardware/suporte. B3/B4/B5/B12/B6.
- **Comercial:** estudar licença independente por terminal; não incluir automaticamente no Premium por conveniência. O contrato consultado ainda prevê uma licença Premium futura; a nova diretriz é proposta de mudança formal, não alteração retroativa ou licença já vendável. Hardware, instalação, suporte e mensalidade separados.

#### B15 — Redes, franquias e marcas
**Estado:** `multi` planejado e não comprável. #1553 permite criação adicional autenticada; isso não comprova gestão de rede. Na Onda 6 (`#1861` / `f3baa9f6f`, `integrado`), `SuperAdminEvolutionTab.tsx` organizou a visão `Redes & Sugestões` separando o vínculo já operacional (`SuperAdminMultistore`) das capacidades planejadas `B15.1–B15.3`, protegidas por `isEvolutionPreviewEnabled()` (`evolutionContract.ts`, **desligada em produção**, somente leitura).
- **B15.1 Estrutura:** organizações, lojas, marcas, hierarquia e permissões por escopo; catálogo matriz e preços/horários/exceções locais.
- **B15.2 Gestão consolidada:** visão por loja e comparativos, metas e indicadores, relatórios e DRE consolidados com segregação, transferências de estoque rastreáveis, compras centralizadas e distribuição de fichas técnicas.
- **B15.3 Governança:** publicação versionada de catálogo/promoções com revisão local, auditoria, regras de acesso do franqueador, onboarding em lote e exportação. Marca adicional não equivale a acesso livre a outro tenant.
- **Gate de MVP (P2):** rede piloto autorizada com pelo menos duas lojas de laboratório; dono autorizado navega e consolida; gerente de uma não vê outra; alterações da matriz e exceções são auditáveis. Validação financeira de agregação sem dupla contagem e custo marginal. B1/B3/B6/B8/B11.
- **Comercial:** avaliar módulo redes e marca adicional, somente com custo/valor e demanda. B6 conserva contratos SaaS e entitlements.

#### B16 — Plataforma de integrações, API e parceiros
**Estado:** `api` planejado e não comprável. Adapter/outbox B7 e MCP de engenharia são fundações, não uma API comercial pronta.
- **B16.1 API externa:** contrato versionado de catálogo, disponibilidade, pedidos e status, webhooks assinados/replay, tokens de escopo mínimo, quotas, rotação, revogação e trilha.
- **B16.2 Ecossistema:** portal/documentação e credenciais de parceiros, sandbox isolado, exemplos, de-para, métricas e status dos conectores; integração com contabilidade/ERP/logística autorizados.
- **B16.3 Extensibilidade:** eventos/outbox duráveis, retries/dead-letter, compatibilidade/versionamento e idempotência; protocolos de comércio agêntico apenas após demanda. Não abrir CRUD genérico de banco nem duplicar API de cada canal.
- **Gate de MVP (P2/P3):** parceiro consegue integrar pedido de teste usando documentação e sandbox, replay não gera nova venda, erros têm diagnóstico, credencial revogada deixa de operar, isolamento e latência medidos. B1/B7/B11/B13.
- **Limite:** integração oficial iFood permanece B7; API geral tem dono próprio. MCP de operação interna permanece B0/B1/B13 e não deve ser exposto como produto de clientes.

#### B17 — Inteligência operacional e automação (IA para o restaurante)
**Estado:** `ai` planejado e não comprável. CRM, relatórios, financeiro e MCP dão fundações; recomendações inteligentes e automações não estão homologadas por isso. Na Onda 6 (`#1861` / `f3baa9f6f`, `integrado`), `SuperAdminEvolutionTab.tsx` expôs sinais reais de operação (`tenantsAvailable`, sem zero falso) ao lado do contrato planejado `B17.1–B17.3` somente leitura sob `isEvolutionPreviewEnabled()` (**desligada em produção**, zero execução automática).
- **B17.1 Inteligência gerencial:** resumo acionável do dia, anomalias de custo/margem, produtos pouco rentáveis, perdas e rupturas, previsão de demanda e compras por histórico, simulações de preço e escala de produção.
- **B17.2 Assistente:** criação/revisão de cardápio, interpretação de dados e ajuda contextual em português, diagnóstico de inconsistências e sugestões de treinamento; fontes e limitações explícitas. Reconhecer ausência de dados.
- **B17.3 Automação configurável:** gatilho/condição/ação, preview, aprovação quando necessário, idempotência, limites, trilha e cancelamento; lembretes, recomendações de campanhas e atendimento/pedido conversacional pelo web como hipóteses. WhatsApp depende de decisão posterior e canal oficial; sem Meta ou automação não oficial nesta fase.
- **Gate de MVP (P2/P3):** regras simples e explicáveis antes de ML complexo; backtest temporal, métricas de erro e custo, piloto voluntário; recomendações citam dados/período e respeitam autorização. IA não altera preços, cobra, apaga, emite fiscal ou contata consumidores por conta própria sem escopo e confirmação apropriados. B1/B3/B8/B9/B13/B16.
- **Limite:** agentes internos Komandinha/CTO/SUP usam MCP para operar KÔMA; não são a IA comercial do restaurante nem justificam novo bloco interno.

### L.5 — Catálogo comercial e regras de lançamento

Fonte de referência: [`product-contract.json` na `main`](../../product-contract.json), versão `2026-11-business-v4` neste corte. Pocket **R$ 99,90**, Pro **R$ 179,90**, Premium **R$ 299,90**. O programa Founders preserva **R$ 79,90** mensais para até cinco beneficiários e licenças dos adicionais homologados. Desconto anual de **10%** sobre a base elegível e **0% de comissão KÔMA sobre pedidos próprios**. Esses valores descrevem o catálogo, não tarifas do adquirente nem autorização para alterar contratos aceitos. Os adicionais não estão habilitados para compra avulsa.

| Família comercial | Dono | Estado no contrato auditado / direção |
|---|---|---|
| Cozinha e impressão | B4 | Capabilities `kds` e `printing` em Pro/Premium; venda adicional depende de contrato novo |
| Fidelidade e marketing | B9 | `loyalty` disponível no Premium; avulso não comprável. Campanhas do restaurante |
| Financeiro completo | B8 | `finance` com status `pending_homologation`, indisponível como adicional; CP/CR, DRE por competência, fluxo de caixa e produção já têm motor integrado |
| iFood | B7 | `connect_ifood` planejado, indisponível/não comprável |
| Fiscal | B10 | `fiscal` cotação pendente, indisponível/não comprável |
| Totem e Tablet | Candidato Autoatendimento | `totem` planejado; tablet como recorte futuro a validar; licenciamento e hardware separados |
| Garçom na maquininha, TEF/Pinpad | B4/B5 | Propostas de equipamentos/fluxos, não presumir licença, dispositivo ou provedor homologado |
| Marca adicional, Gestão de redes | B15 | `multi` planejado; avaliar diferenciação e cobrança só após MVP |
| API e integrações | B16 | `api` planejado, indisponível/não comprável |
| Inteligência e automação | B17 | `ai` planejado, indisponível/não comprável; empacotar por resultado concreto, evitar adicional genérico |
| WhatsApp | B9/B17 | `whatsapp` planejado, indisponível/não comprável; não iniciar integração Meta nesta fase |

**Regras:** três planos base com capacidade real de operar; adicionais específicos com comprador, benefício, unidade de cobrança, custo de entrega/suporte e margem comprováveis. Não criar dezenas de adicionais artificiais ou cobrar duas vezes a mesma capacidade. Não oferecer Totem como brinde automaticamente na próxima revisão comercial. Módulos futuros podem aparecer como “em breve”, claramente indisponíveis e sem checkout. Campanhas do SaaS em B6 e campanhas do restaurante em B9 são objetos e métricas distintos. Preservar grants Founders e contratos aceitos; somente alterar catálogo, preços e cobrança por PR específico de contrato, regressões de entitlement e validação de ofertas/aceite/provedor.

### L.6 — Sequência recomendada e critérios de expansão

| Frente | Condição de entrada | Resultado esperado |
|---|---|---|
| 0 · Confiabilidade do turno (B1/B4/B8/B12) | Falha CI confirmada e fluxos críticos existentes | Desligamento seguro em QA, impressão física/reconexão, pagamentos/fechamento confiáveis; nenhuma regressão nova |
| 1 · Destravar vendas (B7/B10/B13/B6) | Dependências externas e pilotos autorizados | Primeiro conector iFood homologado; fiscal brasileiro real; entrada/migração reproduzível; oferta transparente |
| 2 · Sustentar crescimento (B2/B11/B12/B0) | Baselines de performance, incidentes e custos | Turno com rede instável demonstrado; carga realista; suporte e custo marginal sustentáveis |
| 3 · Universalizar operação (B3/B4/B5) | Modelos canônicos e equipamento disponível | Peso, buffet, PF, rodízio e vendas mistas sobre o mesmo núcleo; pagamentos e conciliação homologados |
| 4 · Expandir receita (Autoatendimento/B15/B9/B8) | Demanda, contratos, custos e pilotos | Totem/tablet, redes/marcas, marketing e financeiro com valor e preço comprovados |
| 5 · Diferenciar (B16/B17) | Parceiro/cliente real, dados, infraestrutura e segurança | API útil e IA explicável, com economia e resultado mensurados |

Não transformar essa sequência em bloqueio burocrático: B7 e B10 podem seguir em paralelo à correção focal do CI e homologações, respeitando risco e dependências. Acompanhar cada missão com problema do operador, segmento, evidência antes/depois, SHA, teste relevante, status do deploy/homologação, dependências, custo de suporte, unidade de receita, responsável por papel (produto, engenharia, implantação, suporte, comercial) e critério de saída. Priorizar primeiro acesso autônomo, primeiro pedido correto, operação de pico e fechamento verificável. Tratar toda lacuna competitiva como hipótese até confrontar código e uso; não copiar organização de concorrente sem medir adequação. Não utilizar dados reais de clientes em testes, não escrever no tenant 6, não executar carga em produção e não prometer capacidade não homologada. A meta de expansão é aumentar valor e receita recorrente sem comprometer margem, simplicidade ou a estabilidade da operação.

### L.7 — Estado verificado na main em 30/11/2026

Referência: [main `fd8beeda`](https://github.com/Georlan/sistema-gourmet-bistro/commit/fd8beedac07691ce6107b84ed889b63c8ff4c74b). As notas da auditoria histórica não foram alteradas. A coluna de liberação diferencia código integrado, evidência de Sandbox e oferta efetivamente habilitada.

O PR #1584 validou em bancada a recusa de mudança de plano no checkout inicial
nos dois estados do corte, com preservação da contratação publicada antes dele.
[A emissão inicial em nuvem](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/46534369887/job/142256480267) comprovou o trial de sete dias sem cobrança antecipada e a reutilização da referência da fatura ao repetir a emissão. Os ensaios anteriores, inclusive a tentativa de pagar pelo QR que não gerou débito, ficam no [histórico da migração](../engineering/saas-asaas-migration.md#5-evidência-e-critérios-de-homologação-pix). O resultado da conciliação posterior está abaixo.

| Frente | Evidência atual | Condição de liberação |
|---|---|---|
| B5/B6 · Mensalidade KÔMA | `#1570`, `#1574`, `#1576`, `#1584` (`94108215`) e `#1643`–`#1651` integrados; webhook `KOMA Billing V5` (`34aee9f5-5aa4-4ad6-87ae-64000bfbd157`) ativo com 9 `PAYMENT_*` + 4 `SUBSCRIPTION_*`; conta Asaas aprovada (`85ddda8c-7429-46c8-8ebf-1edb33685819`); homologação live da Central + `Meu Plano` (`03.11`) aprovada em `#9`. No Sandbox ([run `47188216101`](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/47188216101)), **fechados `02.05`, `04.12A`, `04.12B` e `04.12C`** (`pay_0_a7cwxmsscd2m0z`, `R$ 79,90` bruto / `R$ 0,99` tarifa / `R$ 78,91` líquido conciliado com extrato, replay idempotente, renovação `pay_0_3tkcsth8keqwvs` e cancelamento). Não retira Mercado Pago/PagBank dos pedidos. | No run `47188216101`, o fluxo de estorno parcial parou em `provider_refund_not_settled` (timeout de 50s no polling Sandbox após `POST /refund` sem janela pendente imediata); seguem pendentes apenas estornos em Sandbox (`05.08`–`05.12`) e fechamento integral (`15.11`). Não emitir cobrança real nem testar no ID 6. |
| B6 · Tarifa da assinatura | O simulador e a política de preços por modalidade estão em validação no #1584. Referência padrão: Pix dinâmico e boleto R$ 1,59; cartão 1x R$ 0,49 + 2,99%, 2–6x R$ 0,49 + 3,49%, 7–12x R$ 0,49 + 3,99%. Promoções entram apenas na previsão e apuração de custos. Simulação de absorção ou repasse não é aprovação de nova tarifa ao cliente. | Validar tarifa efetiva do método e da conta, preço final e snapshot do aceite. Pix Automático, boleto e cartão no Asaas exigem homologação própria. |
| B6 · Catálogo vigente | Business V4 integrado no [#1567](https://github.com/Georlan/sistema-gourmet-bistro/pull/1567); arquivos da raiz e do backend idênticos neste corte. Valores e direitos na Seção L.5. | Preservar preços e direitos dos aceites anteriores. A compra avulsa segue bloqueada. |
| B6/B13 · Implantação | Separar cadastro, conclusão dos passos essenciais, início do trial e primeira obrigação. O ID 6 permanece em revisão comercial e contratual. | Evidência legítima de condição Founder, último dia grátis, ausência de duplicação e autorização específica antes de qualquer ação. |
| B14 · Jurídico | `#1598`, `#1653` (`be7f6014`) e `#1654` (`9af2cb79`) integrados: **Legal 3.8 vigente** (`db431d6aa89a8d9173c066d5b5161105006f29e7`), formalizando Pix por ciclo via Asaas com tarifa absorvida e regra pós-estorno `05.12`; `#1602` encerrado como superado. Snapshots `3.4`–`3.7` preservados intactos; prestador em CPF (`KOMA_LEGAL_PROVIDER_*` no Railway). | Regularização documental do ID 6 e validação contábil contínua da emissão fiscal SaaS antes de habilitar cobrança automática em produção. |
| B8 · Financeiro do restaurante | #1532 e #1539 integraram CP/CR, fluxo, DRE e produção. O módulo `finance` segue pendente de homologação comercial; não confundir com faturamento do SaaS. | Validar fechamento com dados de QA, saldos, estoque e conciliação ponta a ponta. |
| B4/B12/B13 · Impressão | #1603 disponibilizou APK Android 1.4.2 no Caixa; #1606 habilitou o pacote Windows 2026.11.29.8 com runtime incluso. #1608 e #1609 permitem substituir o computador principal de modo explícito, sem tratar toda instalação como troca. | Distinguir pacote publicado, versão instalada, teste de produção e impressão física. Não usar restaurantes reais como bancada. |
| B1 · Privacidade e segurança | #1599 integrado. #1597 integrado em b29984b4 após regressões de homônimos e checks obrigatórios. | Acompanhar o deploy e o tratamento de comandas históricas sem vínculo. |

**Critérios de aceite do Pix aprovados em 30/11/2026 (tarefas existentes, ainda abertas):**

- **04.12:** consultar o QR da fatura Sandbox das 22h59. Só pagar uma vez se o QR voltar e a bancada recuperar, com evidência, o vínculo original entre fatura e assinatura do KÔMA. Reenviar o mesmo evento e provar que fatura, período e lançamentos não mudam; emitir uma única renovação, que pode ficar em aberto. Se qualquer pré-condição falhar, registrar o bloqueio e não emitir outra cobrança.
- **05.08:** na mesma fatura, devolver R$ 5,00 + R$ 74,90 é suficiente para o integral se o Asaas indicar `REFUNDED`, o KÔMA processar o callback integral autenticado e o extrato bater com os lançamentos reversos, sem duplicidade. Não exigir uma segunda devolução de R$ 79,90 em operação única.
- **05.10:** se o Sandbox liquidar imediatamente e não permitir simular recusa, manter a tarefa aberta e registrar a limitação. Isso não bloqueia o piloto por si só. Continuar até comprovar que uma recusa não gera saída de caixa. Aprovação do piloto permanece separada.
- **Acesso após estorno:** o parcial mantém o período contratado; o integral do ciclo vigente encerra o acesso pago daquele ciclo; o integral de uma mensalidade antiga preserva o ciclo atual já pago. Confirmar a fatura e o ciclo antes de alterar o acesso. Esta regra é critério de aceite, não evidência de implementação nem autorização de produção.

- **01/12/2026 (PR #1584 sincronizado com `main` `79804b8e`):** verificada compatibilidade frontend/backend (`13.08`), rollback aditivo sem perda de conciliação (`13.09`), PG17 descartável (`20261201billrefund`), Playwright mobile/desktop (`36/36` billing/checkout + `18/18` PagBank) e diagnóstico live somente leitura do Sandbox ([run `46688745854`](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/46688745854) em `16:14:35Z`), onde `pay_0_2a8bz4dep86i6c` (`OVERDUE`) voltou a retornar QR dinâmico (`HTTP 200`, `Expiração: 2027-11-30 23:59:59`). Faltam encerramento controlado `04.12B`–`05.11` no Sandbox, validação jurídica/contábil 3.8 (`#1602`), configuração de produção/chave Pix e piloto autorizado.

- **01/12/2026 (Wave A integrada `94108215` + Wave B Super Admin Billing Manager `20261201submgr`):** PR `#1584` integrado à `main` (`94108215`), Railway e Cloudflare Pages implantados, Supabase em `20261201billrefund` com RLS/FORCE RLS e 13 variáveis de dark launch aplicadas no Railway (`KOMA_SAAS_BILLING_PROVIDER=asaas`, flags desligadas/allowlists vazias; ID 6 e ID 7 preservados intactos). Na Wave B, adicionado gerenciamento completo de assinaturas no Super Admin (`saas_subscription_admin.py`, rotas `/api/super-admin/billing/restaurants/{id}/*`, `SuperAdminSubscriptionManagerModal.tsx`, migração aditiva `20261201submgr` com `onboarding_completed_at`, `first_charge_eligible_at`, `billing_due_day`, `payment_term_days`, `next_emission_at`, `grace_days`, sincronização fail-closed `PUT /payments/{id}`, cancelamento de fatura não paga via `DELETE /payments/{id}`) e linha do tempo ampliada em `Meu Plano` (`SubscriptionControl.tsx`). Permanecem abertos até ação humana: 1 execução controlada `[run-bill02-debit]` no Sandbox (requer Token SMS para concluir `04.12B`–`05.11` e `15.11`), login/KYC/chave Pix/tarifas na conta Asaas de Produção, segredos de produção no Railway, decisão jurídica/contábil da Legal 3.8 (`#1602`) e piloto autorizado.

- **02/12/2026 (Missão KÔMA CENTRAL — branch integrada `feat/koma-central-qa`, validação em código/SQLite/PG17/Playwright; SEM homologação física):**
  - **Escopo implementado na branch de integração anterior (publicação exige evidência própria):** migration `20261202central1` (`managed_devices`, `remote_device_commands`, `super_admin_incident_states`, `super_admin_operators`, `device_app_releases` com `ENABLE` + `FORCE ROW LEVEL SECURITY`), RBAC granular de 6 papéis (`founder`, `engineering`, `support`, `finance`, `commercial`, `ai_agent`) com `require_impact_confirmation` e `/api/super-admin/operators/*`, motor fechado de comandos remotos (`remote_command_engine.py` com HMAC-SHA256 + `nonce` + TTL + `min_protocol_version`, sem shell arbitrário), ponte retrocompatível em `print_agents.py` (v2 `/heartbeat` + `/v2/commands/{ack,complete}` sem quebrar v1 ou fila FIFO de `PrintJob`) e `smartpos.py` (`/api/smartpos/device/heartbeat`), playbooks fechados + ack/resolve com evidência + reclassificação de agentes não primários >7 dias (`LOW` `deactivate_stale_agents` sem apagar histórico), correção das contradições SaaS Asaas (`super_admin_homologation.py`) e implantação (`super_admin_onboarding.py`), 5 relatórios canônicos com `null` / `"unavailable"` (anti-zero-falso) + CSV anti-injection (`super_admin_reports.py`) + separação financeira em 3 domínios, notificador sanitizado sem PII (`sanitized_ops_notifier.py`), redirecionamento `/super-admin` -> `central.komafood.com.br` (`308` em `public/_worker.js`), reorganização do Super Admin em 8 áreas (`SuperAdminPanel.tsx`, `SuperAdminDevicesTab.tsx`, `SuperAdminReportsTab.tsx`, `SuperAdminOperatorsTab.tsx`, `SuperAdminCommercialHub.tsx`, correções em `SuperAdminIncidentCenterTab.tsx` e `SuperAdminFinance.tsx`), e matriz honesta por plataforma (`docs/engineering/remote-device-management-matrix.md`).
  - **Evidências medidas nesta rodada:**
    - PG17 Docker efêmero (`worker_test` sem superuser/bypassrls): `alembic heads` = 1, `upgrade head -> downgrade -1 -> upgrade head` (`20261202central1`) OK; `test_central_control_rls_postgres.py` (`2/2`), `test_super_admin_incidents_postgres.py` (`1/1`), `test_security_rls_postgres.py` (`1/1`), `test_koma_central_e2e_scenarios.py` (14 cenários / 11 testes sob `FORCE RLS`: `11/11`).
    - SQLite: `test_super_admin*.py` + `test_koma_central_e2e_scenarios.py` + `test_print_agent_remote_bridge.py` + `test_route_ownership.py` + `test_universal_printing_ownership.py` + `test_saas_delinquency_and_superadmin_v5.py` + `print-agent/tests/test_remote_commands.py` (`255 passed, 1 skipped` PG17-only) + `test_print_agents.py` + `test_smartpos*.py` (`167 passed` em processo único).
    - Frontend: `npm run lint` (`tsc --noEmit`), `npm run test:unit` (`1557 passed, 0 failed`), `npm run build`, `npm run audit:perf`, `npm run audit:light` verdes; Playwright `e2e/super-admin*.spec.ts` (`34 passed` em `mobile-390` e `desktop-1366`, temas escuro e claro, `scrollWidth <= clientWidth`, com APIs simuladas).
  - **Limites mantidos e NÃO inflados (homologação física inalterada):** as pontuações de homologação operacional (dimensão C) de `B4`, `B5`, `B6`, `B12` e `B13` **não aumentam** apenas por testes simulados. Permanecem abertos e não validados em campo: (a) compilação Gradle/CI e execução física de `print-android/` e `smartpos-android/` em hardware real (SmartPOS A930/GPOS700/Stone/Cielo seguem com restrições de loja da adquirente, sem instalação/desinstalação silenciosa ou controle de SO pelo KÔMA; Android comum exige confirmação local para instalação de APK); (b) atualização física real em Windows/Linux via `print-agent` e impressão térmica real ponta a ponta após comando remoto; (c) deploy efetivo de `feat/koma-central-qa` após PR/CI na `main` (nada foi escrito no tenant ID 6).

A oferta futura pode estudar adicionais homologáveis, licenças por equipamento, marca e estabelecimento, campanhas KÔMA Black, indicações, descontos com vigência e upgrades/downgrades. Usar o catálogo e os entitlements atuais, congelar o snapshot de preço e condições no aceite e submeter prorrata a aprovação comercial e jurídica. O simulador tem finalidade interna. Dados e notas do baseline original conservam a sua data de referência.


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


## Revisão de estabilidade em 04/12/2026

Corte revisado: [`a4bddfb7`](https://github.com/Georlan/sistema-gourmet-bistro/commit/a4bddfb7fb74681c9e6f85a2787a688b863dc7da). A revisão aplica os pesos e níveis da Seção D às novas evidências. Nenhum critério abaixo cruzou de nível. As médias permanecem **71,61%** no escopo original, **60,89%** no ampliado e **56,52%** na homologação.

| Bloco | Original | Ampliado | Homologação | Critério revisado, evidência e condição restante |
|---|---:|---:|---:|---|
| B1 | 88,75% | 76,25% | 70,00% | Auth/RBAC e auditoria: #1597 corrige a associação de comandas na rotina de privacidade e #1628 entrega RBAC da Central. Continuam as ressalvas de conexões já abertas, equipamentos e marketplaces. |
| B2 | 86,25% | 76,25% | 76,25% | SQL/pool e frontend: #1659 altera o caminho de consulta de elegibilidade de vendas e #1483 já integra o lazy loading. Faltam evidência do gate completo, nova medição RUM e escala em RTT real. |
| B3 | 81,25% | 60,00% | 73,75% | Catálogo e UX: #1558 protege grupos obrigatórios e #1655 ajusta identidade pública e contraste. Faltam validação dos demais perfis e os modelos de venda ampliados. |
| B4 | 83,75% | 53,75% | 58,75% | Caixa e impressão: #1655 trata recuperação operacional, #1586 valida o spooler Windows em bancada e #1603 fixa o APK 1.4.2. Gate abrangente e saída física seguem critérios distintos. |
| B5 | 66,25% | 53,75% | 52,50% | PagBank: #1611, #1617 e #1619 reforçam OAuth, conciliação e aceite. O registro de 01/12 comprova recuperação por consulta autenticada, com webhook, estorno, extrato e SmartPOS físico ainda por fechar. |
| B6 | 82,50% | 77,50% | 70,00% | Contratos/trial/cobrança: catálogo V4 idêntico entre raiz e backend, Legal 3.8 em paridade, Meu Plano/Central (`03.11`), Sandbox (`02.05`, `04.12A–C`, estornos/tarifa `R$ 0,99` `23917076` e webhook token `02.10` no `run 48421645337`), prova produtiva ID 3 (`pay_0_de5dqxrgnikuyk`), `#1804` (`P0-B`/`P0-C`/`01.10`), `#1805` (`02.09`–`02.10`/`03.07`–`03.11`/CI MCP) e fechamento pós-`#1805` (corrida PG17 `FOR UPDATE`, `SECURITY DEFINER`, Jornada B obrigatória + E2Es V5). Seguem pendentes `05.10` (bloqueada por limitação oficial do Sandbox), rotação de chave Sandbox com secret temporário (`02.10`), webhook `#koma-ops-alertas` no Railway (`02.09`/`01.10`), prova live e-mail+Sandbox Jornada B e conclusão da análise PJ no Asaas. |
| B13 | 72,50% | 60,00% | 60,00% | Importação/autonomia: Waves 2–3 já entregaram prévia CSV/TSV e categorias iniciais. Links, diagnóstico e Central evoluíram. Migração de PDF/imagem com complementos e implantação de campo sem o fundador seguem abertas. |

### Evidências da operação de estabilidade

- **B2/B6.** O [#1659](https://github.com/Georlan/sistema-gourmet-bistro/pull/1659) eliminou o SELECT excedente no checkout e restaurou a regressão de expiração do trial. Ambos falham no corte `a4e442f5` e passam em `a4bddfb7`. O teto frio continua em 26 SELECTs.
- **B1/B4/B5/B13.** O [#1660](https://github.com/Georlan/sistema-gourmet-bistro/pull/1660) valida a classificação das tabelas da Central, os sinais de impressão por restaurante e o payload persistido após escape de NUL. A retirada associada à mesa cobre Pix com aceite manual e débito com início de preparo. A fila da Central diferencia agentes e falhas reais recentes do ruído histórico. Evidência dos testes alterados no [Merge verdict](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/47391591023).
- **B4/B6/B8.** O [Backend Full Suite](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/47392381951) expôs colisões de IDs de fixtures em SQLite entre conversão de pedidos e PDV, e entre B8 e testes de assinatura. Os IDs sintéticos foram separados no #1660 após reprodução das duas ordens de execução.
- **B4/B12.** O [#1661](https://github.com/Georlan/sistema-gourmet-bistro/pull/1661) validou os filtros e a preservação de busca no Caixa em 390 e 1366 px, a retomada isolada da sessão PWA e a revogação de permissão do garçom durante sincronização. [Browser Targeted Gate do PR](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/47391593068).
- **B1/B12.** O teste de sessão da operação compara o registro persistido completo. A fixture reproduz o timestamp do [Main Push Safety Gate](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/47395040580) que coincidia com os dígitos do telefone sintético. E-mail, telefone e hash de senha ficam excluídos do registro e os aliases continuam isolados por aba.
- **B1/B6/B8/B13.** A ausência do logo no plano de desligamento do tenant sintético 10 voltou no [Backend Full Suite](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/47396328114). A sequência estoque → desligamento reproduziu a falha: o estoque recriava as tabelas do worker e deixava o ID 10 ocupado sem o logo. O estoque usa agora SQLite exclusivo por teste. A verificação de inventário, as proteções de outros tenants e o teste de não reutilização do ID foram mantidos.
- **B0/B7–B10.** Bancada local com 20 testes aprovados em backup, idempotência do adapter de marketplace, custos desconhecidos no financeiro, elegibilidade no CRM e prontidão fiscal. As dependências de homologação de cada bloco continuam registradas na Seção D.

A [Seção J](#seção-j--consolidação-do-backlog-vínculo-dos-195-itens-a01l08-aos-blocos-b0b13) mantém os 195 vínculos históricos. `L-INT-02` e `L-AND-01` são evidências de importação e diagnóstico integrados. A [matriz B14](../legal/b14-conformidade.md) acompanha privacidade e Legal 3.8 transversalmente. O [candidato B2C C10](b2c-c10-preparation-queue.md) segue sem pontuação, assim como Autoatendimento e B15–B17. O item histórico `C10` da Seção J permanece associado a B12.

A sequência de retomada preserva o credenciamento e a homologação iFood em B7, fechamento e conciliação em B8, emissão autorizada e validação fiscal em B10, benchmark e recuperação integral em B0/B11/B12, homologação física e implantação em B4/B13 e estornos/homologação do piloto no Billing V5. A [Central](../operations/scale-up-tracker.md#kôma-central--retomada-de-02122026) acompanha o funil operacional e as evidências de bancada já registradas.

**Pendência B6/B13 para a Central.** Em fixture de cobrança com vencimento próximo, o resumo retorna `open_total = 99.90`, mas a fila consulta `total_open` e exibe R$ 0,00. Validar saldo em aberto e mensagem de restrição com o mesmo resumo de Billing antes de fechar o item.

## Encerramento operacional de 05/12/2026 — Etapa 1 Garçom e identidade

A reprodução partiu da [main `6654597b`](https://github.com/Georlan/sistema-gourmet-bistro/commit/6654597b390e58cd2524f55c95320cd37142d533), dois commits à frente da referência `1f75d483`. O ensaio usou a interface e a API reais em loopback, banco descartável e dados sintéticos, em Chromium de 390×720 e 1366×768. A integração das mudanças também foi conferida sobre `58358b07`.

| ID histórico | Evidência nesta etapa | Mudança |
| --- | --- | --- |
| A02, C07 | Consumo local novo recebeu identidade de família. Retirada nova vinculada à mesa tinha número próprio e as duas leituras devolviam `null`. Um lançamento legado sem identidade também devolvia `null`. | Histórico e consumo leem a identidade da modalidade. O contexto e o horário identificam o lançamento legado. Sem backfill. [#1685](https://github.com/Georlan/sistema-gourmet-bistro/pull/1685) |
| C05, C06, C08 | Lançamento de 23h30 sumia da consulta do dia seguinte com o mesmo turno aberto. O filtro civil era o primeiro controle. | Turno atual por padrão, com paginação, data e horário operacional. A opção **Por data** mantém consultas anteriores. Sem turno aberto, o histórico mostra os pedidos de hoje. [#1685](https://github.com/Georlan/sistema-gourmet-bistro/pull/1685) |
| C01, C03, C09 | No Garçom, nome e ocupação já existiam nos destinos. Faltavam itens e valor do consumo local. Após transferir ou cancelar, o aviso de sucesso aguardava leitura adicional. | Destinos mostram nome, ocupação, itens ativos e valor dos itens em aberto. O retorno usa a confirmação da mutação, com reconciliação posterior ou em andamento. C03 e C09 ficam comprovados no recorte visual do Garçom. [#1686](https://github.com/Georlan/sistema-gourmet-bistro/pull/1686) |
| C04, C11, C18 | Lançamento já apresentava envio antes do HTTP. Os avisos de andamento e resultado podiam coexistir. Transferir e mesclar compartilhavam a seleção de confirmação. | Um aviso por tentativa de lançamento e nova confirmação ao trocar o tipo de movimento. A confirmação de cancelamento continua obrigatória. C04 segue aberto para medição de latência do servidor em operação. [#1686](https://github.com/Georlan/sistema-gourmet-bistro/pull/1686) |
| C12, C13 | Cada item pronto exigia uma ação separada, mesmo quando os itens pertenciam ao mesmo lançamento. | Ação de serviço em lote no salão, com confirmação transacional, reenvio idempotente, serviço individual e estados de produção e financeiro independentes. C13 recebe evidência do trecho exercitado. [#1684](https://github.com/Georlan/sistema-gourmet-bistro/pull/1684) |
| A05, A12, C16 | A separação de famílias já existia no servidor. Na interface prévia, escolher Retirada em mesa ocupada podia reaproveitar a comanda de consumo local. | Conta própria e reenvio seguro de abertura de retirada. O vínculo à mesa continua permitido. A05 e C16 seguem com os contratos anteriores de transferência e mesclagem. A12 conserva o acompanhamento do legado sem alteração automática. [#1683](https://github.com/Georlan/sistema-gourmet-bistro/pull/1683) |
| C02, C14, C17 | Estados e visibilidade de itens prontos já existiam. A rastreabilidade do movimento consta dos testes de Atendimento. | Cobertura de regressão da operação já integrada. |
| C10, C15, L01 | O histórico e o consumo divergiam no horário de um lançamento legado. O snapshot e a reconciliação existentes continuam sendo usados. | Consumo prioriza o horário persistido do lançamento. O ensaio local correlacionou HTTP, retorno de tela e ações. C10 e L01 ainda exigem evidência de rede e janela real. [#1685](https://github.com/Georlan/sistema-gourmet-bistro/pull/1685) |

O relatório original de Argon de 15/11 foi recuperado na Etapa 2. O cotejo nominal da Etapa 1 complementa as evidências acima.

| Argon de 15/11 | Recorte da Etapa 1 e pendência |
| --- | --- |
| P0-1 | #1683 preserva uma conta própria para Retirada em mesa ocupada e #1685 projeta a identidade conforme a modalidade. O histórico legado usa contexto e horário quando faltam ambos os números. O contrato B1 admite o vínculo Retirada–mesa e conserva as famílias financeiras separadas. O reset de contexto do PDV e a borda de associar mesa ficam para verificação no Caixa/PDV. |
| P1-4 | #1685 fecha o recorte de turno operacional e meia-noite. #1686 contextualiza o destino e confirma transferência/cancelamento após a mutação. Latência de servidor e edição de item exigem medição própria. |
| P1-5 | #1684 atende serviço em lote dos itens prontos de um lançamento. Aceite, preparo e finalização no Caixa/KDS ficam para a Etapa 3. |
| P2-3 | Cancelamento conservou a confirmação obrigatória. A troca do diálogo nativo e a equidade do reconciliador Pix permanecem abertas. |

O fechamento de campo exige um turno atravessando 00h, operação em celular real e medição com rede e base representativas. Os registros de 14/11 servem de referência histórica. As latências locais avaliam a ordem entre mutação, feedback e reconciliação.

## Encerramento operacional de 05/12/2026 — Etapa 2 Checkout e Cardápio Digital

O ensaio de referência usou a [main `c8e9305b`](https://github.com/Georlan/sistema-gourmet-bistro/commit/c8e9305b24d4d6434eea95687850a28fb2b73ca4), Chromium com interface e API reais, banco descartável e restaurante sintético. O roteiro equivalente ao da JE Lanches percorreu montagem de hambúrguer, sugestão configurável na sacola e retirada em dinheiro. A matriz rodou em 360×640, 390×720, 390×844 e 1366×768, em claro e escuro.

| Origem | Resultado |
| --- | --- |
| Argon P1-1, B01–B04 | A sugestão configurável voltou à sacola com os itens em todos os perfis. Rascunho por restaurante, retorno por X, Escape ou Voltar e recuperação após mudança de preço ou opção têm regressões próprias. As proteções anteriores de grupos obrigatórios, contraste, recuperação e fila serial continuam cobertas. |
| Argon P1-2, B05–B06, B17, B24, L02 | Descontos sem código ou saldo deixou de ser passagem obrigatória. A retirada dispensou uma interação mantendo acesso ao cupom. A sacola e a revisão continuam com ações distintas. O ensaio substitui a referência de laboratório, e a correlação dos logs originais da JE Lanches permanece pendente. [#1691](https://github.com/Georlan/sistema-gourmet-bistro/pull/1691) |
| Argon P1-2, B07–B08, B23, B25 | Pix informa pagamento antecipado e o tipo de confirmação. Pagamentos presenciais indicam quando pagar. A revisão mostra o total junto do envio. Pedido recebido, pagamento confirmado e aceite operacional aparecem como fatos distintos. [#1691](https://github.com/Georlan/sistema-gourmet-bistro/pull/1691) |
| Argon P1-2, B09 | Com R$ 33 revisados, uma mudança de preço após o GET gerava pedido de R$ 34. O POST passou a comparar o total em centavos depois de precificar e confirmar o desconto na transação. Divergência retorna 409, com rollback e revisão da sacola. O GET síncrono ainda valida a publicação e disponibilidade, preços unitários e de opções, vínculos de grupos, limites e composição de promoções. Em bancada, itens de R$ 25 e R$ 8 mudaram para R$ 27 e R$ 6. O POST direto aceitou R$ 33 e o navegador impediu o envio ao detectar a mudança nas linhas. [#1690](https://github.com/Georlan/sistema-gourmet-bistro/pull/1690) [#1691](https://github.com/Georlan/sistema-gourmet-bistro/pull/1691) |
| Argon P2-1, B22, K09 | A revisão ganhou foco contido e Escape devolve à sacola. O foco das etapas ficou visível. 390×844 entrou na verificação direcionada, junto do projeto de 390×720. Os ensaios cobrem contraste e movimento reduzido. A validação em aparelho físico continua pendente. [#1691](https://github.com/Georlan/sistema-gourmet-bistro/pull/1691) |
| Argon P2-2, B10–B16, B18–B21 | A vitrine V2 já traz redes compactas, feedback de adição contextual, categorias navegáveis e destaque acionável perto de 450 px nesta configuração. O primeiro card regular começa em 650–651 px no celular. Em 360×640, a lista regular exige rolagem. As imagens continuam sob curadoria por restaurante (B19). A ergonomia da barra e fluidez em Android de entrada exigem teste físico. |
| Argon P0-4, Hydrogen OPT-03 e OPT-04 | A [homologação B2](../engineering/b2-final-homologation.md) já registra as reduções de consultas. O status usa carregamento antecipado e limitação de frequência por intenção no fallback do provedor. O orçamento e a idempotência foram revalidados. O trabalho de latência de rede, locks e capacidade fica para a Etapa 4. |
| Hydrogen OPT-07 | Retorno curto com WebSocket conectado passou de uma consulta adicional para zero dentro dos 10 segundos do catálogo. Expiração, evento de mudança e reconexão continuam atualizando. A retomada do Caixa segue na Etapa 3. [#1692](https://github.com/Georlan/sistema-gourmet-bistro/pull/1692) |

Na sacola já montada, o roteiro passou de 8 para 7 cliques ou toques e manteve dois campos. O percurso inteiro passou de 15 para 14 ações no celular e de 14 para 13 no desktop. A mediana de requisições à API permaneceu em 9, com 15 instruções SQL no catálogo, 37 no POST (3 transações, 2 commits) e 5 na leitura de status de um pedido presencial. O primeiro quadro com feedback apareceu com mediana de 30 ms antes e 32 ms depois. O quadro de confirmação passou de 1.038 ms para 706 ms na amostra local, com variação entre perfis. O ganho comprovado de eficiência é a interação eliminada e o GET evitado ao voltar rapidamente à aba. O Pix simulado reproduziu confirmação financeira com o pedido ainda pendente de aceite e uma falha de provedor com reenvio da mesma comanda.

A Etapa 3 pode avançar com Caixa, PDV e KDS. A homologação de campo do cardápio acompanha o primeiro uso controlado em Android e iOS, com rede móvel, retorno do app do banco, aceite manual e automático e conferência de estoque e Caixa conforme contrato. A Etapa 4 recebe o benchmark PostgreSQL representativo e o restante de P0-4/OPT-03/OPT-04.

## Encerramento operacional de 05/12/2026 — Etapa 3 Caixa, PDV e KDS

A linha de base usou a main `e03de9bd`, com API e interface reais, restaurante sintético, banco descartável e quatro tamanhos de tela. A [matriz e o registro técnico da Etapa 3](../engineering/encerramento-caixa-etapa-3.md) documentam os percursos, os estados persistidos e as condições de medição.

| Origem | Resultado |
| --- | --- |
| Argon P1-5, D05, D06, C14 | O botão Pronto do Salão passou a usar o lote do KDS e a mostrar o resultado após confirmação da API. O último item ativo confirma o próprio lançamento. Lançamentos irmãos, o serviço do garçom e o estado financeiro continuam independentes. No cenário de dois itens, foram de dois para um o número de PUTs e de eventos `tables_updated`. [#1697](https://github.com/Georlan/sistema-gourmet-bistro/pull/1697) |
| Argon P1-3, Hydrogen OPT-07, D02, D16, G01 | O saldo integral já vinha preenchido, sem seleção implícita de itens. O evento de preparo em lote passou a invalidar o Salão, evitando leituras das filas digitais, total do Caixa, pagamentos pendentes e mapa de mesas. A janela medida passou de 9–10 para 4 GETs. O retorno à aba, o fallback quando o WebSocket cai e os dois GETs restantes de pedidos ficam registrados na matriz. |
| Argon P1-5, A11, D07, D18, D21, D22, G12 | O fechamento de pedido pago passou a respeitar a máquina de estados existente. Retirada em preparo e Delivery pronto sem despacho preservam o saldo quitado e recebem HTTP 409 na tentativa de conclusão. Retirada pronta e entrega explicitamente confirmada após despacho continuam concluíveis. [#1699](https://github.com/Georlan/sistema-gourmet-bistro/pull/1699) |
| Argon P2-1, D19, D20 | O recebimento recebe e contém o foco, Escape volta ao controle de origem e o botão de fechar tem alvo de 44 px. Escape, toque fora e o botão respeitam o bloqueio durante o processamento. A paleta operacional acompanha o diálogo. [#1698](https://github.com/Georlan/sistema-gourmet-bistro/pull/1698) |
| Hydrogen OPT-08, D14, C12, C13 | Preparo em lote e serviço em lote exercitam operações já separadas. A leitura expandida do turno e os acessos por item na transferência em lote seguem para medir no PostgreSQL representativo. Comparação de turnos e ergonomia de salão seguem na homologação. |

O smoke sem mutações verificou frontend e API da revisão `c106846f`. A Etapa 4 pode começar pelo perfil de snapshots, turno, transferência e capacidade com PostgreSQL representativo. A homologação de campo continua acumulada para o Galaxy A17 5G em USB, rede real do salão e impressão física. Inclui virada de turno e retomada após perda de rede.

## Encerramento operacional de 05/12/2026 — Etapa 4 Performance e Escalabilidade Residual

A [matriz da Etapa 4](../engineering/encerramento-performance-etapa-4.md) reexecuta o B11 com PostgreSQL 17, role de runtime com RLS, base descartável e os cenários históricos de carga. A referência desta etapa é `7e6c5a2f`.

| Origem | Resultado |
| --- | --- |
| Argon P1-3, Hydrogen OPT-07, C09, D16, L04 | O terminal do Caixa passou de dois GETs de pedidos para um após confirmar o preparo. Eventos de outros terminais, fallback e última leitura válida continuam. O carregamento do Caixa passou no orçamento vigente. [#1701](https://github.com/Georlan/sistema-gourmet-bistro/pull/1701) |
| Argon P1-4, Hydrogen OPT-08, C03, E16 | A transferência parcial em lote retornava 500 no PostgreSQL por tentar bloquear o lado anulável de uma junção. A correção passou em 1–40 itens, com 24 SELECTs, um commit e replay sem novas escritas na amostra. A leitura do turno ainda merece perfil com dados históricos volumosos. [#1702](https://github.com/Georlan/sistema-gourmet-bistro/pull/1702) |
| Argon P0-2/P1-6, Hydrogen OPT-05/10, E01/E03, F13 | O heartbeat deixou de pedir a segunda conexão durante a inspeção de esquema e passou a devolver a conexão antes das notificações. A carga de 100 tenants a 25 ms chegou a 114/180 com pool 4 e a 179–180/180 nas duas execuções com pool 8 na bancada, com latência ainda elevada. O pool produtivo segue sujeito ao orçamento de sessões e overlap de deploy. [#1703](https://github.com/Georlan/sistema-gourmet-bistro/pull/1703) |
| Argon P1-7, E22–E24 | A busca de referências deixou de decodificar caractere a caractere as URLs sem escapes. Foram mantidas as proteções de RLS, galeria e referências legadas entre tenants. Advisors atuais e os quatro pares de índices estão registrados para decisão separada. [#1704](https://github.com/Georlan/sistema-gourmet-bistro/pull/1704) |
| Argon P0-4/P2-3, Hydrogen OPT-02–04, B09, E04–E10 | O PostgreSQL reproduziu a troca de preços por linha com o total constante entre GET e POST. O GET continua e a matriz delimita o contrato de revisão transacional por linha. O teste de conciliação percorreu 12 tenants elegíveis com limite de oito por rodada, sem gateway real. |

A Etapa 5 pode avançar na homologação física e deve medir a operação controlada em rede representativa. A ampliação para 100 restaurantes simultâneos depende de um objetivo de latência acordado, RTT observado e orçamento de conexões com reserva de deploy. Nenhuma mudança na topologia produtiva decorre automaticamente da bancada.

## Encerramento operacional de 05/12/2026 — Etapa 4.1 Consistência do checkout

A [matriz de RT01](../engineering/encerramento-checkout-etapa-4-1.md) registra a reprodução em PostgreSQL 17 com RLS. O checkout antigo aceitou R$ 37 e R$ 38 após uma revisão de R$ 35 e R$ 40, com total de R$ 75 nas duas versões. O contrato v1 compara SKU, opções, composição e valores independentes com os dados usados na gravação. A tentativa divergente recebe 409 antes dos efeitos comerciais. A interface conserva a revisão, pede nova confirmação e reaproveita a chave e a cotação originais para recuperar uma submissão anterior.

RT01 cobre a janela GET/POST para clientes v1 no recorte B09, Argon P0-4/P1-2 e Hydrogen OPT-04. O GET pré-envio e as garantias dos consumidores antigos continuam. O Pix simulado concorrente no PostgreSQL confirmou um pedido, uma cobrança, um pagamento e nenhuma chamada de provedor após 409. A API foi integrada separadamente para permitir a publicação antes da interface. [PR de API #1713](https://github.com/Georlan/sistema-gourmet-bistro/pull/1713)

Continuam RT02 (escala e conexões), RT03 (SQL, autenticação e turno), RT04 (índices e RLS) e RT05 (FinOps). A [preparação da Etapa 5](../engineering/homologacao-fisica-etapa-4-1.md) acrescenta o teste de RT01 ao Galaxy A17, à rede de campo e aos equipamentos, com validação física pendente.


## Homologação física instrumentada de 05/12/2026 — Etapa 5, sessão parcial

O [relatório da sessão](../engineering/homologacao-fisica-etapa-5/RELATORIO-ETAPA-5.md) e a [matriz HF01–HF28](../engineering/homologacao-fisica-etapa-5/MATRIZ-HF01-HF28.md) registram o Galaxy A17 5G (Android 16, Chrome 158) autorizado por USB, com código 4029320e e PostgreSQL 17 local isolado sob RLS. Produção foi consultada somente para versões: frontend 4029320e676e e API 14b8504085b2.

HF28 passou no critério funcional em bancada com Android físico: corrida R$35+40→R$37+38 retorna 409 sem novos efeitos comerciais; revisão explícita, preservação de contato, pedido único no Caixa e retry após descarte da resposta 201 recuperam a mesma comanda, sem duplicação. O POST foi interceptado pelo executor para injeção controlada; não representa perda de rede móvel. O GET pré-envio permanece e as garantias de clientes legados não foram ampliadas por inferência.

No piloto HF18, dois itens ficaram prontos com um PUT, um evento e um GET da projeção, corroborados no banco. KDS/Garçom/outros terminais permanecem pendentes. HF21 reprovou no alvo de fechar de 44×40 CSS px, inferior ao critério de 44×44; foco, Escape e retorno passaram. Há proposta focal no relatório, sem alteração de produto nesta sessão.

Um teste direto de impressão 58 mm na KA-1445 produziu uma única via, visualmente correta segundo confirmação do fundador. Foi usado app QA separado, sem vínculo e com automático pausado; isso não fecha HF08 nem prova fila/ACK/reconexão. O pacote operacional instalado 1.1.0 foi preservado; o manifesto oficial 1.4.2 foi verificado separadamente.

Foram 30/30 navegações com cache aquecido e 29/30 com cache desabilitado no alvo CDP, medianas 892 e 905 ms; a falha coincidiu com interrupção da bancada. [Estatísticas locais](../engineering/homologacao-fisica-etapa-5/RESUMO-METRICAS.csv) expõem n, falhas, IQR e p95 exploratório. USB reverse, seis produtos sintéticos e observação limitada de LCP/CLS não equivalem a rede representativa, INP de campo ou capacidade comercial.

Estado vigente: **HF28 aprovado em bancada funcional, HF21 reprovado e 26 IDs pendentes**. A saída direta em papel possui seu recorte próprio de aprovação. Etapa 5 continua aberta; Etapa 6 não liberada. RT02–RT05 e todas as pontuações anteriores permanecem inalterados. Evidências brutas sanitizadas, capturas e registro acumulativo ficam sob custódia local do fundador; os arquivos históricos não foram substituídos.


### Continuação física: HF21 corrigido e achado de recuperação Bluetooth

A [continuação da sessão](../engineering/homologacao-fisica-etapa-5/RELATORIO-CONTINUACAO-HF21.md) sucede os estados da seção anterior, preservados como histórico. HF21 foi corrigido no [PR #1719](https://github.com/Georlan/sistema-gourmet-bistro/pull/1719): o botão passou de 44×40 para 44×44 CSS px no Galaxy, nos dois temas; foco, Escape, retorno e toque inferior passaram sem baixa financeira. Regressão red/green, TypeScript, 1.577 testes unitários, build, 46 E2E aprovados e checks GitHub corroboram a alteração. Frontend 83219dee foi publicado e o smoke somente GET/OPTIONS passou.

No ambiente isolado, passaram lançamento no Garçom, transferência parcial/total/mesclagem com identidade preservada, 30/30 cancelamentos e serviço em lote/individual. Recebimento por item, parcial/misto, taxa e troco reconciliaram com o ledger local; Pix somente selecionado não baixou saldo. Retirada/Delivery pagos retornaram 409 antes do estágio operacional permitido; Retirada pronta concluiu. A retomada curta da aba não fez GET extra e a falha offline do alvo preservou sacola, sem equivaler a Wi-Fi ou rede móvel representativos.

A primeira via automática, reimpressão marcada e impressão com bloqueio manual por mais de 128 s foram confirmadas no papel pelo fundador, usando app QA separado e KA-1445 de 58 mm. O pacote operacional foi preservado. O artefato oficial, Windows, SmartPOS e 80 mm mantêm condições próprias.

**N01/HF09 permanece reprovado no recorte de recuperação automática prolongada:** um dos dois jobs atingiu três falhas enquanto a impressora estava desligada. Após religar, somente o segundo imprimiu. O reenvio oficial do job original recuperou o primeiro, confirmado uma vez e sem repetir o segundo. A recuperação assistida passou; a automática não. [Issue #1720](https://github.com/Georlan/sistema-gourmet-bistro/issues/1720). Não aumentar retries indiscriminadamente nem presumir que falha de transporte exclui entrega incerta.

Estado acumulado atual: **6 IDs aprovados funcionalmente em bancada física (HF01/HF02/HF03/HF06/HF21/HF28), HF09 reprovado e 21 pendentes**. Aprovação funcional no aparelho não homologa rede, produção ou o APK oficial por inferência. O relatório explicita os recortes já testados de outros IDs. RT02–RT05 e pontuações anteriores permanecem inalterados; Etapa 5 aberta e Etapa 6 não liberada.


### Continuação de06/12/2026 — saída01 para revisão de erros e correções

A [saída01](../engineering/homologacao-fisica-etapa-5/SAIDA-01-ERROS-E-CORRECOES.md) e a [matriz atual](../engineering/homologacao-fisica-etapa-5/MATRIZ-HF01-HF28.md) sucedem o estado histórico acima: **10 IDs aprovados funcionalmente em bancada e18 pendentes**. HF09 teve recuperação automática corrigida no [PR1724](https://github.com/Georlan/sistema-gourmet-bistro/pull/1724), com jobs108/109 originais e duas vias únicas confirmadas. Falha antes da escrita libera o mesmo job com espera15/30/60s; escrita incerta fica retida no diário e no backend, sem repetição ou ACK falso. No Android real, reinício e retry do job incerto não chamaram o transporte. Reimpressão explícita foi confirmada pelo backend em novo job; conferência específica desse papel continua pendente.

O APK1.4.3/code8 foi assinado, publicado e fixado pelo [PR1726](https://github.com/Georlan/sistema-gourmet-bistro/pull/1726). A bancada usou pacote QA separado e preservou o operacional1.1.0; não homologa instalação/atualização oficial ou produção. A saída tardia104 foi observada na primeira reconexão, não se repetiu no controle e segue sem causa determinada.

Jornadas locais concluíram Mesa50, Balcão111, Retirada107 e Delivery112, com cargos próprios, estoque, preparo, serviço, despacho e financeiro independentes. ACK/WS atrasados foram ensaios controlados. Foram90 navegações nas campanhas n30 por Wi-Fi/celular/USB e30 cancelamentos adicionais; as [métricas](../engineering/homologacao-fisica-etapa-5/RESUMO-METRICAS.csv) distinguem DOM, HTTP e resíduo de reconciliação. Catálogo de seis produtos e túnel temporário não provam RTT, LCP/INP ou capacidade produtiva. CPU/parse/React não foram isolados.

Um novo defeito de mensagem foi reproduzido no Galaxy: dinheiro100 para saldo82 anunciava recebimento parcial100 apesar de registrar82 corretamente. O [PR1729](https://github.com/Georlan/sistema-gourmet-bistro/pull/1729) corrigiu somente o rótulo; reteste físico saldo35/dinheiro100/troco65 passou com envio/ledger35. Regressão red/green mobile/desktop, lint, unitários, build e46E2E corroboram a mudança; frontend1ce1a0ac publicado e smokeGET/OPTIONS aprovado.

A orientação vigente prioriza ciclos curtos de erro→correção→teste→saída para revisão externa. Impressões QA foram pausadas após reconfirmar o mesmo Galaxy por USB. Turno completo, PWA instalada, uma mão, conferências restantes e equipamentos ausentes continuam com critérios próprios. **RT02–RT05 preservados; Etapa5 aberta e Etapa6 não liberada.**

### Refinamento operacional de 06/12/2026 — confirmação de cancelamento

A [continuação 02](../engineering/homologacao-fisica-etapa-5/REFINAMENTO-02-CONFIRMACAO.md) substitui a confirmação nativa de cancelamento por decisão visual do KÔMA, com foco contido e desistência sem mutação. O reteste local usou Galaxy USB e KDS desktop com cargos distintos. Leituras repetidas após cancelar foram reproduzidas e continuam como alvo separado; este ajuste não declara ganho de latência nem homologa outros avisos. Nenhum novo ID HF aprovado, RT02–RT05 preservados e Etapa 6 bloqueada.

### Refinamento operacional de 06/12/2026 — reconciliação do cancelamento

A [continuação 03](../engineering/homologacao-fisica-etapa-5/REFINAMENTO-03-RECONCILIACAO.md) correlaciona o comando e seu evento sem timers/polling adicionais. Em duas campanhas físicas n=30, GETs completos passaram de 60 para 30; KDS desktop refletiu todos os cancelamentos e o último item continuou protegido. Eventos alheios/legados e atualizações financeiras permanecem. As 60 leituras de família restantes no reteste são uma pendência distinta. Latência e CPU não recebem alegação causal. Nenhum novo HF aprovado e Etapa 6 permanece bloqueada.

### Refinamento operacional de 06/12/2026 — identidade da mesa

A [continuação 04](../engineering/homologacao-fisica-etapa-5/REFINAMENTO-04-IDENTIDADE.md) mantém a fonte de números persistidos, mas invalida por composição de Comandas/Lançamentos em vez da referência de `orders`. No Galaxy com KDS desktop, outros 30 cancelamentos tiveram 30 GETs de pedidos e zero leituras de família; novo Pedido 113-C na mesa aberta exigiu uma leitura e apareceu nos dois terminais. Não infere números nem elimina a fonte original. CPU/React e demais avisos continuam pendentes; sem novo HF aprovado ou liberação da Etapa 6.

### Refinamento operacional de 06/12/2026 — avisos de ingredientes

A [continuação 05](../engineering/homologacao-fisica-etapa-5/REFINAMENTO-05-AVISOS-ESTOQUE.md) migra nove alertas para a apresentação existente do Caixa, mantém validação/rascunhos e dá nomes acessíveis e alvo44×44 aos fechamentos desse fluxo. No Galaxy, cadastro e ajuste real de2kg concluíram sem popup; erro422 estruturado controlado manteve formulário e quantidade. Outras38 chamadas nativas e destinos de avisos permanecem pendentes. Não homologa teclado Android, uma mão ou produção. A matriz segue10 aprovações funcionais de bancada e18 pendências; Etapa6 bloqueada.

### Saída02 — fechamento dos quatro ciclos de refinamento

A [saída02](../engineering/homologacao-fisica-etapa-5/SAIDA-02-REFINAMENTO-OPERACIONAL.md) reúne os PRs1732/1733/1734/1736, integrados e publicados, suas validações locais e os limites. Os [estados públicos observados](../engineering/homologacao-fisica-etapa-5/PUBLICACAO-CICLOS-REFINAMENTO-02.json) distinguem fonte, frontend, backend e bancada física. O destino de aviso de pedido foi exercitado no Galaxy a partir do Estoque, sem escrita; isso não homologa entrega de push. A [inspeção dos destinos](../engineering/homologacao-fisica-etapa-5/DESTINOS-AVISOS-INSPECAO.md) e a [issue1737](https://github.com/Georlan/sistema-gourmet-bistro/issues/1737) mantêm38 chamadas nativas e CTAs não examinados como pendências.90 cancelamentos adicionais e as métricas anteriores foram preservados.10 HF aprovados de bancada,18 pendentes, RT02–RT05 separados e Etapa6 bloqueada.

### Retomada instrumentada de 06/12 — PDV, Garçom e retorno de rede

A [Saída 04](../engineering/homologacao-fisica-etapa-5/SAIDA-04-RETOMADA-ETAPA-5.md) e a
[matriz de homologação](../engineering/homologacao-fisica-etapa-5/MATRIZ-HF01-HF28.md) registraram na virada daquela rodada
**11 aprovações de bancada e 17 pendências/parciais**. O [PR #1745](https://github.com/Georlan/sistema-gourmet-bistro/pull/1745)
preserva o carrinho após falha de envio, sem roubar a navegação escolhida pelo operador. O cenário com
queda física, retorno do Wi-Fi e pedido único foi confirmado no Galaxy com dados sintéticos. O ensaio
de timeout pós-commit e recebimento da mesma conta foi separado. Transferência em lote no Galaxy via
USB e SQL instrumentado em PG17 são evidências complementares, não medição de rede de campo.
**Etapa 6 segue bloqueada; RT02–RT05, produção, equipamentos ausentes e pontuações não foram reclassificados.**

### Rodada corretiva final de 06/12 — PDV e continuidade

A [Saída 05](../engineering/homologacao-fisica-etapa-5/SAIDA-05-ENCERRAMENTO-CORRETIVO.md) consolida
o perfil de carregamento e A/B no Galaxy, regressão de teclado, retomada de aba/aplicativo, reconexão de
WebSocket e busca do produto fora do primeiro lote. [PR #1748](https://github.com/Georlan/sistema-gourmet-bistro/pull/1748)
foi a correção focal. A rodada de software terminou em 11 HF aprovados em bancada, com 17 pendências/parciais.

### Homologação por lacunas de 06/12

A [Saída 06](../engineering/homologacao-fisica-etapa-5/SAIDA-06-HOMOLOGACAO-POR-LACUNAS.md) documenta **14 HF aprovados em bancada e 14 pendentes/parciais**. HF14 foi fechado com a prova física prévia de HF28 e os recortes restantes na main. A bancada não altera os critérios de campo ou os resíduos RT02–RT05. **Etapa 6 não liberada.**

A [Saída 07](../engineering/homologacao-fisica-etapa-5/SAIDA-07-DEPENDENCIAS-FINAIS.md) confirma WebAPK de QA instalado no Galaxy, sem substituir a instalação operacional. Depois da aprovação do fallback da PWA (HF22), o uso com uma mão no Galaxy (HF15) e a conferência da via térmica de QA (HF20) elevaram a matriz para **17/28 aprovados em bancada**. A virada real, a retomada após bloqueio e as lacunas de equipamentos e telemetria permanecem abertas.

A [Saída 08](../engineering/homologacao-fisica-etapa-5/SAIDA-08-HISTORICO-E-RECURSOS-DISPONIVEIS.md) recupera histórico POS80/G250 e PagBank e consolida instalação do APK oficial em emulador, concorrência dos agentes em PG17 e telemetria local correlacionada. Esses recortes não mudam as **17/28 aprovações de bancada**. App operacional, virada agendada e bloqueio da Etapa 6 preservados.

### Infraestrutura KÔMA MCP V2 (07/12/2026)

Os PRs `#1777`, `#1779`, `#1782`, `#1784` e o fechamento em B0/B1/B13 consolidaram no backend `21` ferramentas MCP READ ONLY zero-PII com envelope padronizado de `veracity`, camada seletiva de conhecimento institucional (`backend/mcp-knowledge-index.json`, Resources e Prompts), auto-observabilidade, coordenação auditada entre agentes e visibilidade na Central 360°. Essa evolução de infraestrutura de diagnóstico não altera as pontuações percentuais da auditoria B0–B13 nem libera o cutover do Worker `koma-mcp-oauth-staging` sem autorização expressa do fundador.

### Reconciliação das Ondas 1, 2 e 3 em 15/12/2026 (sem alteração de pontuações)

Base verificada: `origin/main` (`d3ccbd262`). **Trava anti-inflação aplicada:** todas as pontuações da Seção C, Seção D, Seção I e Revisão de estabilidade em 04/12/2026 permanecem **inalteradas** (`71,61%` original / `60,89%` ampliado / `56,52%` homologação), porque os PRs `#1836`–`#1844` encontram-se no estado **`integrado`** na `main` — ainda sem publicação verificada em produção nem homologação operacional em hardware/rede/SEFAZ reais.

Estados utilizados estritamente nesta reconciliação: `proposto` · `implementado local` · `integrado` · `publicado` · `homologado` · `bloqueado`.

| Frente / Bloco | Estado | Agente | Data | SHA / PR | Evidência | Risco | Bloqueio | Próximo passo |
|---|---|---|---|---|---|---|---|---|
| **B3/B13 · Onda 1** — Catálogo, editor por intenção, `Escape`, `Sem preço` e multi-cardápio | `integrado` | `catalog-builder` (QA `#16`) | 15/12/2026 | `c5241f850` / [#1836](https://github.com/Georlan/sistema-gourmet-bistro/pull/1836) (`feat/onda1-catalog-ux`) | `focus:check -- --e2e` (12/12) + 24/24 E2E (`complementos-management`, `catalog-category-strip`, `catalog-complements-dialog`) em `390px`/`1366px` | `marmitaria-product-onboarding` e `marmitaria-free-garnishes` preexistentes falham na `main` | Não publicado nem validado em loja real | Confirmar deploy Cloudflare Pages e tratar os 2 specs preexistentes |
| **B3 · Onda 2** — Cardápio Digital, sacola, checkout e tracking | `integrado` | `public-menu` (QA `#57`) | 15/12/2026 | `1efc789a6` / [#1837](https://github.com/Georlan/sistema-gourmet-bistro/pull/1837) | `106 passed, 16 skipped` (viewport) + `16 passed` acessibilidade/Marmitaria em `mobile-390`/`desktop-1366` | Regressão sob rede móvel real não exercitada em bancada | Sem homologação em aparelho real | Conferir deploy e validar jornada móvel em campo |
| **B4/B12 · Onda 2** — PDV, Caixa, Salão, KDS e Turno/Fechamento | `integrado` | `pdv-kitchen` (QA `#57`) | 15/12/2026 | `c5e7eee3b` / [#1838](https://github.com/Georlan/sistema-gourmet-bistro/pull/1838) | `85 passed, 13 skipped` + `97 passed, 13 skipped` recovery em `mobile-390`/`desktop-1366` | Condições reais de turno e queda de rede no balcão | Sem validação em operação real publicada | Validar após deploy fora do Tenant ID 6 |
| **B4/B12 · Onda 2** — App do Garçom Onda 3 (`AWAITING_PAYMENT`, `Só prontos`, trava) e Entregador (`Já pago` vs `Receber na entrega`, `409`/`404`) | `integrado` (código) / `bloqueado` (campo) | `waiter-courier` (QA `#57`) | 15/12/2026 | `6827b942d` / [#1839](https://github.com/Georlan/sistema-gourmet-bistro/pull/1839) | `116 passed` + `167 passed, 7 skipped` em `mobile-390`/`desktop-1366` | Queda real de Wi-Fi/4G e uso em aparelho físico não validados | Hardware/Wi-Fi real ainda `bloqueado`/não homologado | Executar homologação física com celular e rede instável |
| **B4/B6/B13 · Onda 2** — Navegação (Fricções 2 e 3), busca por planos, `theme-init.js` e DS/A11y/Legadas | `integrado` | `ds-legacy` (QA `#57`) | 15/12/2026 | `662c564ae` / [#1840](https://github.com/Georlan/sistema-gourmet-bistro/pull/1840) | `audit:light`, `audit:perf` (`Caixa 890179 B`, `Cardapio 848816 B`), `45 passed, 1 skipped` + `110 passed, 2 skipped` | Header superior do `CaixaPanel` ainda mostra `Vendas` ao abrir `Equipe -> Entregadores` via `operacao:entregadores` | Ressalva não bloqueante; validação de uso real pendente | Alinhar título do header e validar fluxos pós-deploy |
| **B2/B11/B1 · Onda 3** — Escala B2/B11 PG17.11 e Migration `20261215b11o3` | `integrado` | `ops-scale-telemetry` (QA `#56`/`#57`) | 15/12/2026 | `ead651979` / [#1841](https://github.com/Georlan/sistema-gourmet-bistro/pull/1841) | `pool=4+0, RTT=25ms`: 100 lojas `p95: 9342 -> 6842 ms`, RPS `6.07 -> 7.91`; 1 loja `p95: 2880 -> 1497 ms`; `pdv_venda_direta 56 -> 37` SQLs; `91 -> 0` RLS sem InitPlan; `4 -> 0` índices duplicados; `182 passed` + `7 passed` | Bancada sintética PG17 não equivale a carga/latência real de produção | Deploy Railway + aplicação da migration `20261215b11o3` no Supabase de produção pendentes | Acompanhar deploy/migration e saúde `/health` passiva |
| **B0/B13 · Onda 3** — IA Ops (`ops-contract.mjs`, `ops-index.mjs`, proteção ID 6) | `integrado` | `ai-ops` (QA `#64`) | 15/12/2026 | `223a1e99a` / [#1842](https://github.com/Georlan/sistema-gourmet-bistro/pull/1842) | `Prévia -> Confirmação -> Aplicação` com re-hash + `deepFreeze`, `19/19` entrypoints, bloqueio ID 6 verificado, `15/15` `production-deploy-gate.test.mjs`, `15 passed` `ops*.test.ts` | Novos scripts criados fora do índice perderem rastreabilidade | `.venv`/Python ausente naquele worktree para checks combinados | Preservar `ops-index.mjs --verify` nos próximos PRs |
| **B0/B1/B2 · Onda 3** — Segurança Defensiva (`estoque.py`/`tables.py`), Analytics zero-PII e `worker_telemetry.py` | `integrado` | `security-telemetry` (QA `#69`) | 15/12/2026 | `d3ccbd262` / [#1843](https://github.com/Georlan/sistema-gourmet-bistro/pull/1843) | RBAC/isolamento, analytics zero-PII + lazy load (`jsRawBytes: 852632 <= 860000`), `worker_telemetry.py` não bloqueante por falhas tratadas, `85 passed` pytest + `20 passed` unit + CI verde | Cobertura perdida local: MCPs Supabase/PostHog/BeeFood indisponíveis nos workers e `test_engineering_mcp.py` sem `mcp` no `.venv` local (testado no CI) | Deploy e leitura live sem PII no PostHog pendentes | Validar publicação e saúde de analytics/workers após deploy |
| **B6/B13 · Onda 3** — 1º Item Inline, Parser BRL rigoroso, QR PNG/WhatsApp e Landing `product-contract.json` | `integrado` | `marketing-activation` (QA `#64`) | 15/12/2026 | `14f142d7d` / [#1844](https://github.com/Georlan/sistema-gourmet-bistro/pull/1844) | Preserva categorias existentes, parser BRL rigoroso, QR PNG+WhatsApp, landing alinhada ao `2026-11-business-v4`, `94/94` E2E + `audit:light` + `audit:perf` | Impacto real de conversão/ativação ainda não medido em produção | Publicação em produção e instrumentação dos eventos propostos | Confirmar deploy Cloudflare Pages e priorizar telemetria de ativação |
| **B6/B9/B13 · Onda 3** — Proposta de métricas de ativação sem PII | `proposto` | `marketing-activation` | 15/12/2026 | — (proposta associada ao [#1844](https://github.com/Georlan/sistema-gourmet-bistro/pull/1844)) | Definição do funil sem PII (`onboarding_viewed` -> `steps.catalog` por método -> `configurationComplete` -> ações QR/WhatsApp -> 1º pedido) | Contaminação de funil se QA/ID 6 não forem filtrados | Aguarda implementação coordenada em `src/analytics/` | Implementar em PR separado com `@security-telemetry` |

### Reconciliação das Ondas 4, 5 e 6 em 15/12/2026 (sem alteração de pontuações)

Base verificada: `origin/main` (`c58a8b3e4`). **Trava anti-inflação mantida:** as pontuações oficiais da Seção C, Seção D e Seção I seguem **integralmente inalteradas (`71,61%` original / `60,89%` ampliado / `56,52%` homologação)**. Os 10 PRs abaixo (`#1853`–`#1862`) entregaram melhorias de UX, hierarquia, isolamento visual, prévias protegidas por flag de QA e testes automatizados em bancada, permanecendo no estado **`integrado`** na `main` — ainda sem comprovação de publicação (`publicado`) e sem homologação operacional/externa em campo (`impressora física`, `iFood produção comercial`, `SEFAZ real` e `pagamento/cartão real`).

- **Prévias restritas a QA (`bloqueado` / desligadas em produção):** `isQaPreviewsEnabled()` (`src/config/qaPreviews.ts`, `Totem & Tablet`, `Balança & Prato por peso`, `Rodízio & Buffet`) e `isEvolutionPreviewEnabled()` (`src/super-admin/evolutionContract.ts`, `Redes & Sugestões` B15/B17).
- **Bloqueios externos/físicos preservados:** saída física no papel (`print-agent`/`print-android`), balança comercial, credenciamento e produção comercial iFood, emissão real SEFAZ NFC-e (`0` providers em `fiscal_providers`), SmartPOS físico/TEF/cartão real e operação em campo sob Wi-Fi/4G real.

| Frente / Bloco | Estado | Agente | Data | SHA / PR | Evidência (testes / prints) | Risco | Bloqueio | Próximo passo |
|---|---|---|---|---|---|---|---|---|
| **B6/B4 · Onda 4** — Chrome de cobrança (portal `z-75`, barra fina mobile, fatura+contrato juntos) | `integrado` | `billing-chrome` (QA `#87`) | 15/12/2026 | `d72087c17` / [#1853](https://github.com/Georlan/sistema-gourmet-bistro/pull/1853) | `focus:check -- --e2e` (`1632/1632` unit, `42`+`4` E2E em `390`/`1366`) + `mobile-360` (`4 passed, 5 skipped`), `audit:light`, `audit:perf`, prints `360`/`390`/`1366` claro/escuro | Sobreposição com teclado virtual nativo em aparelhos reais | Publicação Cloudflare Pages e teste em aparelho real pendentes | Confirmar deploy e validar bloqueio/aceite fora do ID 6 |
| **B4/B13 · Onda 4** — Separação canônica de Entregas (`Vendas → Entregas`, `Equipe → Entregadores`, `Relatórios → Entregas`) | `integrado` | `nav-entregas` (QA `#89`) | 15/12/2026 | `3787355fd` / [#1854](https://github.com/Georlan/sistema-gourmet-bistro/pull/1854) | `focus:check -- --e2e` (`1637/1637` unit, `53/53` E2E em `390`/`1366`), `cashier-nav-ds-onda2` (`12/12` em `360`/`390`/`1366`), `audit:light`, `audit:perf`, prints `360`/`390`/`1366` claro/escuro | Rotas futuras fora de `CASHIER_SIDEBAR_GROUPS` | Publicação e validação com uso real de turno pendentes | Confirmar deploy e validar atribuição/histórico com operação real |
| **B3/B4/B12 · Onda 4** — Hierarquia Sacola, PDV cheio (10+ itens), Garçom e Entregador (fila simultânea) | `integrado` (código) / `bloqueado` (campo) | `flow-polish` (QA `#94`) | 15/12/2026 | `e5fbcaadd` / [#1856](https://github.com/Georlan/sistema-gourmet-bistro/pull/1856) | `focus:check -- --e2e` (`1641` unit, `176 passed, 16 skipped` em `390`/`1366`), `courier-refinement` (`81 passed` em `360`/`390`/`1366`), `audit:light`, `audit:perf`, prints `360`/`390`/`1366` claro/escuro | Teclado virtual real e instabilidade de Wi-Fi/4G em campo | Homologação física em aparelho e rede móvel reais segue `bloqueado` | Executar ensaio em campo controlado após publicação |
| **B3 · Onda 4** — Catálogo por turnos (`Publicado agora` vs `Visualizando`), chip `Sem preço` e editor comparativo | `integrado` | `catalog-turns` (QA `#99`) | 15/12/2026 | `d9164657b` / [#1855](https://github.com/Georlan/sistema-gourmet-bistro/pull/1855) | Fix `flex-wrap` validado pós-devolução (`#91`->`#93`); `focus:check -- --e2e` (`14/14` E2E em `390`/`1366`), `16/16` em `mobile-360`, `audit:light`, `audit:perf`, prints `360`/`390`/`1366` claro/escuro | Os 2 specs preexistentes de Marmitaria seguem fora de escopo | Publicação Cloudflare Pages e correção separada dos 2 specs preexistentes | Confirmar deploy e endereçar os 2 specs de Marmitaria em PR próprio |
| **B4/B7/B16 · Onda 5** — Áreas de entrega por bairro, iFood bancada vs produção e histórico de sincronização | `integrado` (UI) / `bloqueado` (iFood prod) | `b7-marketplaces` (QA `#104`) | 15/12/2026 | `f745f39ce` / [#1857](https://github.com/Georlan/sistema-gourmet-bistro/pull/1857) | `focus:check -- --e2e` (`6/6` E2E em `390`/`1366`), `mobile-360` (`3/3`), `audit:light`, `audit:perf`, prints `360`/`390`/`1366` claro/escuro | Confundir bancada/piloto com produção comercial sem backend/credenciais | Credenciamento oficial e produção comercial iFood seguem `bloqueado` | Recorte da onda; ver [estado vigente do B7](#b7--integrações-oficiais-com-marketplaces-foco-principal-ifood) |
| **B4/B12 · Onda 5** — Equipamentos/Impressão (4 passos) e Agendados/Retirada/Expedição | `integrado` (UI) / `bloqueado` (papel físico) | `b4-equip-expedicao` (QA `#109`) | 15/12/2026 | `9ab9c0990` / [#1859](https://github.com/Georlan/sistema-gourmet-bistro/pull/1859) | `focus:check -- --e2e` (`29 passed, 1 skipped` em `390`/`1366`), `mobile-360` (`2 passed`), `audit:light`, `audit:perf`, prints `360`/`390`/`1366` claro/escuro | Interpretar status de agente/spooler como papel impresso | Saída física em impressora térmica real segue `bloqueado` | Confirmar deploy e realizar prova física controlada em bancada |
| **B3/B8 · Onda 5** — Fichas técnicas, custos/margem teórica vs CMV histórico, Cardápio Diário e Promoções | `integrado` | `b8-fichas-custos` (QA `#113`) | 15/12/2026 | `d70ef94e1` / [#1860](https://github.com/Georlan/sistema-gourmet-bistro/pull/1860) | Fix P2 (`#110`->`#112`: `/b8/supply/custos-produtos` + sub-receitas); `focus:check -- --e2e` (`106 passed, 16 skipped`), `11 passed, 4 skipped` em `360`/`390`/`1366`, `audit:light`, `audit:perf`, prints claro/escuro | Produtos sem ficha ou sub-receita incompleta mostram `"Sem custo cadastrado"` | Publicação e validação contábil com operação real pendentes | Confirmar deploy e validar fechamento de fichas/CMV em QA |
| **B5/B8/B9 · Onda 5** — Gestão Estoque/Compras (`recebido_parcial`), Conciliação por período e CRM/Fidelidade/Cupons | `integrado` | `b8-b9-gestao-crm` (QA `#119`) | 15/12/2026 | `c547fcbf1` / [#1858](https://github.com/Georlan/sistema-gourmet-bistro/pull/1858) | Fixes P2/CI (`#106`/`#111`->`#117`); `focus:check -- --e2e` (`2 passed, 4 skipped` de `KOMA_B8_E2E_API`), suíte roteada `18 passed` em `390`/`1366`, `audit:light`, `audit:perf`, prints `360`/`390`/`1366` claro/escuro | Campanhas WhatsApp desligadas por flag; adquirentes dependem de B5/B7 | Publicação e homologação comercial B8/B9 em campo pendentes | Confirmar deploy e validar inventário/conciliação pós-publicação |
| **B0–B2/B11–B12/B15/B17 · Onda 6** — Central Super Admin (Saúde, Acessos/Auditoria redigidos, WCAG 2.2 e prévias protegidas) | `integrado` (Central) / `bloqueado` (B15/B17 flag) | `central-evolucao` (QA `#128`) | 15/12/2026 | `f3baa9f6f` / [#1861](https://github.com/Georlan/sistema-gourmet-bistro/pull/1861) | Fix P2 (`#124`->`#126`: `tenantsAvailable`/`tenantsStatus` anti-zero falso); `focus:check -- --e2e` (`8 passed`), suíte Super Admin `78 passed` (3 specs legados fora de escopo), `audit:light`, `audit:perf`, prints `360`/`390`/`1366` claro/escuro | `isEvolutionPreviewEnabled` fechada em produção; 3 specs legados com seletores/WS preexistentes | Publicação da Central e contratos B15/B17 pendentes | Confirmar deploy em `central.komafood.com.br` e manter prévias fechadas em produção |
| **B6/B10/B13/B14 · Onda 6** — Conta & assinatura, Fiscal (NFC-e) vs SaaS, Implantação/Ajuda e Prévias QA (`Totem`/`Balança`/`Rodízio`) | `integrado` (UI) / `bloqueado` (SEFAZ/hardware/QA flag) | `b6-b10-conta-fiscal` (QA `#131`) | 15/12/2026 | `c58a8b3e4` / [#1862](https://github.com/Georlan/sistema-gourmet-bistro/pull/1862) | Fix P2 (`#127`->`#130`: aguarda `/api/onboarding/status` antes de `CatalogAssistanceUpload`); `focus:check -- --e2e` (`96 passed` em `390`/`1366`), `audit:light`, `audit:perf`, prints `360`/`390`/`1366` claro/escuro | Confundir prévia QA (`qaPreviews.ts`, desligada em produção) com oferta comercial | Emissão SEFAZ NFC-e real (`0` providers), hardware Totem/Balança e fluxo Rodízio seguem `bloqueado` | Confirmar deploy Cloudflare Pages e manter prévia QA desligada em produção |

---

## Seção M — Inventário mestre de capacidades (16/12/2026, revisão de escopo v3)

Esta seção é a referência prospectiva para a próxima auditoria de B0–B18; não altera a oferta, não ativa flags e não substitui evidências históricas. As pontuações anteriores são exclusivamente históricas. B15–B18 permanecem candidatos até aprovação de escopo e gates; B14 é transversal. Preservar IDs e backlog A01–L08. Fonte externa: inventário BeeFood → KÔMA de 16/12/2026 (painel observado em leitura e site público); telas, menus e anúncios não comprovam execução. KDS externo não abriu, Histórico parcialmente carregado, nenhuma transação ou hardware testado. Referências: https://beefood.app/ e https://beefood.com.br/planos-e-preco. Os registros de PR abaixo são evidências documentais a reconfirmar na auditoria, não nova homologação.

### M.1 — Escopo por bloco e critérios de prova

| ID | Capacidades a inventariar individualmente | Base registrada / prova exigida |
|---|---|---|
| B0 | Infra, CI/CD, observabilidade, backups, restauração integral, FinOps, saúde de dependências, alertas e central de operação | #1842/#1843/#1861; restaurar ambiente isolado e medir custo/recuperação |
| B1 | Auth, RBAC por ação/loja, RLS, revogação, auditoria, isolamento de dispositivos, credenciais, webhooks, idempotência, privacidade e importação autorizada | #1843; testes negativos entre tenants e replay |
| B2 | Hot paths, SQL/pool/índices, carregamento coordenado, cache, realtime, filas, frontend mobile e dispositivos modestos | #1841/#1843; cache frio, rede lenta, falha e primeira ação útil |
| B3 | Catálogo mestre, famílias/variantes, pizza, combos, complementos compartilhados, edição em lote, importação revisada por imagem/iFood, preços programados, multicardápio por turno, exceções/feriados, pausa automática, disponibilidade, links/QR por modalidade, checkout, agendamento, cobertura e mínimo, cinco modelos de venda | #1832/#1834 citados no inventário; #1836/#1837/#1855/#1860 no Guia; mesmo SKU em dois turnos, virada de dia, conflito de preço e rollback |
| B4 | Pedidos/PDV, mesas/comandas, agrupamento/transferência/reabertura, nome preservado, garçom, turno/caixa, sangria/suprimento, quebra, histórico de turnos encerrados e eventos por item, cancelados/concluídos, KDS por estação, preparo parcial, cronômetros, despacho, agendados, retirada, entrega, frota própria, impressão por via/setor, templates, reimpressão, balança/peso/rodízio | #1838/#1854/#1856/#1859; #1878 citado no inventário, verificar merge; fechar mesa sem recarregar, distinguir preparo/entrega/quitação, testar loja sem mesa/entrega e papel físico |
| B5 | Pix próprio declarado vs confirmado, Pix integrado, cartão online/presencial, split/conta parcial/por item, TEF/Pinpad, SmartPOS, estorno, recebíveis, taxas, bruto/líquido/repasse, conciliação, fiado com limite/vencimento/parcial | #1858 e fundações históricas; TEF inventariar contrato, adapter, sessão, autorização, cancelamento, timeout, reconciliação e hardware separadamente; não presumir homologação |
| B6 | Provisionamento, trial, planos/entitlements, contrato/aceite, assinatura Asaas, cobrança/renovação/reativação, bloqueio, Super Admin, adicionais e onboarding técnico | #1844/#1853/#1862; contrato canônico 2026-11-business-v4, preservar Founders e direitos aceitos; pagamento consumidor é B5 |
| B7 | iFood prioritário: credenciamento, catálogo/de-para, eventos, aceite manual, replay, cancelamentos, sincronização, diagnóstico, conciliação; demais marketplaces somente por demanda e acesso oficial | #1857 UI, produção comercial bloqueada no Guia; provar retomada única e isolamento |
| B8 | Estoque/insumos, inventário, unidades/conversões, mínimo, perdas, movimentações, compras/fornecedores, XML revisado, fichas/sub-receitas/rendimento, lotes/validade/FEFO, baixa por venda/adicional, custo datado, CMV teórico vs real, margem por canal, CP/CR, DRE competência, fluxo caixa, exportação e BI de vendas/produção/entregas | #1532/#1539/#1858/#1860; motor existente, não recriar; custo ausente não é zero; provar lote→venda→baixa→CMV→conciliação |
| B9 | Clientes, vínculo confiável, RFV/recorrência, avaliações, cupons, pontos/cashback, reversão de benefícios, funil visita→produto→carrinho→checkout→pedido confirmado, UTM/atribuição, Pixel/CAPI/GA4/GTM conforme consentimento, campanhas oficiais WhatsApp/SMS, segmentação, opt-out e frequência | #1858/#1844; campanhas WA desligadas segundo Guia; medir recompra e conversão sem duplicar eventos |
| B10 | Fiscal restaurante: cadastro tributário, A1/CSC, NFC-e/NF-e, autorização, cancelamento, inutilização, contingência, XML, eventos recebidos, carta de correção quando aplicável, pacote contador, multi-UF | #1862 UI; Guia registra zero providers reais; homologar jurisdição e separar NFS-e SaaS |
| B11 | Escala 1/10/25/50/100 lojas, PG17, RTT 25ms, p95/5xx/timeouts, pool/transação/SQL, custo marginal e gatilhos | #1841; reproduzir benchmark, não extrapolar SQLite |
| B12 | Continuidade, outbox, retry/replay, journal, impressão resiliente, rede móvel, offline real, reconexão e reconciliação | #1838/#1859; falha de rede/dispositivo sem duplicar pedido, pagamento ou impressão; spooler não comprova papel |
| B13 | Implantação autônoma, importação autorizada com prévia/de-para/rollback, presets, primeiro pedido, ajuda contextual, diagnóstico, suporte, treinamento, novidades e sugestões | #1842/#1844/#1862; jornada dono→primeira venda→fechamento sem intervenção desnecessária |
| B14 | Governança, contratos, LGPD, obrigações do KÔMA, NFS-e mensalidades, evidências e controles de ativação | matriz legal existente; verificar versão vigente, não confundir integração e ativação |
| B15 | Redes/franquias/marcas, catálogo matriz, exceções locais, permissões, compras/estoque e DRE consolidados, publicação versionada, onboarding em lote | candidato existente L.4; #1861 prévia protegida; duas lojas sintéticas com isolamento e agregação sem duplicação |
| B16 | API externa versionada, webhooks assinados, escopos/quotas/revogação, sandbox, portal/documentação, parceiros ERP/contabilidade/logística e indicação comercial | candidato existente L.4; adapter/outbox e MCP interno são fundações; parceiro integra pedido sintético e replay não duplica |
| B17 | Inteligência operacional, resumo do turno, anomalias, previsão de demanda, compras e preço, assistente de cardápio, automação com preview/aprovação, trilha e limites | candidato existente L.4; #1861 prévia protegida; backtest e piloto voluntário, sem ações autônomas sensíveis |
| B18 | Autoatendimento e Terminais: totem, tablet, pareamento mesa/comanda, sessão isolada/reset, acessibilidade, pagamento e pedido no mesmo motor, contingência, gestão de dispositivos | numeração proposta para candidato já existente; #1862 prévia QA; venda física completa, falha e recuperação; balança/rodízio continuam B3/B4, TEF B5 |

### M.2 — Logística e navegação

Logística avançada permanece subfrente B4 (despacho, frota, mapa, rastreio, taxa/km, bairros, prova de entrega, roteirização, acerto), com conectores B7/B16 e conciliação B5. Reservar B19 apenas se piloto justificar operação multioperador e dono independente; não é bloco ativo. Vendas → Entregas é operação, Equipe → Entregadores cadastro/permissões, Relatórios → Entregas análise. Histórico único por turno; expedição não é segunda fila. Cardápio → Produtos, Complementos, Cardápios, Horários, Links e QR; Operação → Cozinha, Impressão/dispositivos; Clientes → Base, Fidelidade, Campanhas habilitadas, Avaliações; Gestão → Estoque/compras, Receitas/produção, Financeiro, Fiscal, Equipe; Configurações → Empresa, Integrações, Auditoria, Conta/assinatura. Direção de navegação, não ordem de alteração de código. Ocultar módulos não aplicáveis, manter prévias explicitamente restritas, sem compra falsa. Painel inicial com indicadores acionáveis; BI detalhado usa mesma fonte.

### M.3 — Sequência e limites comerciais

1. Turno e expedição B4/B5/B7; 2. multicardápio B3/B15/B6 sem recadastro; 3. ficha técnica/CMV B8; 4. conversão/recorrência B9; 5. iFood e fiscal B7/B10; 6. pilotos B15–B18 conforme demanda. Programação manhã/almoço/noite não equivale a marca/unidade independente; eventual adicional exige validação de demanda, contrato e homologação. Não copiar preços, integrações ou ofertas BeeFood. Nenhuma alteração no product-contract.json nesta revisão.

### M.4 — Contrato da próxima auditoria (sem pontuação nesta revisão)

Fixar SHA de origin/main, confrontar PRs abertos/merges, scale-up-tracker, Product DNA, AGENTS.md, product-contract.json e código/testes. Decompor cada capacidade em critérios atômicos com IDs estáveis, peso justificado e evidência arquivo:linha/SHA/teste. Separar estrutura técnica, comportamento integrado, publicação e homologação; classificar ausente, não verificado, fundação, parcial, integrado, publicado, homologado ou bloqueado. Não inferir inexistência de ausência de busca; não contar mocks, telas ou flags como operação real. Uma nota atual por capacidade e por bloco será calculada posteriormente com denominador explícito, sem misturar histórico ou duplicar dependências. Para TEF, por exemplo, medir estrutura própria e reutilizável sem confundir com pagamento físico; apresentar lacunas e confiança. Proteger ID 6, usar dados sintéticos e ambientes isolados, sem transações reais. Não corrigir produto durante a auditoria; abrir backlog focal após relatório.

---

## Confiabilidade de pedidos digitais e impressão (01/01/2027)

Em validação de branch sobre 419a15278. Produção consultada em a0255d5a0. Sem migração, mudança de planos ou alteração no iFood B7. O teste de campo e a publicação permanecem pendentes.

| Evidência sintética | Ajuste | Como verificar |
| --- | --- | --- |
| Checkout aceito com HTTP 201, zero jobs e AttributeError no caminho de impressão | O snapshot reduzido do checkout usa o cache de validação de pedidos. O Core de Impressão carrega a configuração completa. O log da falha final registra classe, pedido, loja e tentativa sem imprimir o texto da exceção. | Em PostgreSQL 17 migrado, dinheiro e cartão nas três modalidades deixam um único job original após replay. Cliques concorrentes de recuperação compartilham o job. |
| Falha anterior à fila ausente do diagnóstico | O suporte consulta a auditoria canônica de primeira via dos pedidos ativos com direito a impressão. FIRST_PRINT_NOT_QUEUED exige falha ainda aberta e ausência de job canônico. | Confirmar isolamento A/B e desaparecimento do aviso após recuperação ou fechamento. A ausência isolada de job não autoriza reimpressão. |
| Caixa com socket conectado, aviso perdido e uma leitura 503 | Operação e Início visíveis reutilizam o relógio e a leitura serializada após 60 s sem tentativa. A checagem ocorre a cada 30 s em condições normais. | Playwright cashier-silent-snapshot em 360, 390 e 1366 px com relógio simulado. Antes falhou nas três larguras. Depois o mesmo pedido apareceu uma vez após 503 e 200. |
| Pix PAID com devolução parcial era tratado como integral | A conciliação envia divergência para revisão, preservando a cobrança. Notificações sem assinatura continuam em 401. O diagnóstico classifica o tipo declarado do corpo sem armazená-lo. | Testar valor parcial, moeda, estorno, resumo malformado, reconsulta e recuperação integral. Referências da Order e da Charge podem diferir. |

### Verificação pós-publicação e suporte

1. Engenharia confere SHA servido pelo backend e versão do frontend. Em QA descartável, repetir checkout com cliente fechado, perder um aviso e conferir estado financeiro separado do operacional no DOM. Verificar um recebimento e uma intenção original por destino.
2. Suporte usa somente leitura na loja afetada. Fixar janela e fuso. Cruzar por restaurante e pedido as intenções, pagamentos, auditoria de aceite, jobs originais e ACK. Separar reimpressões. Conferir filtros, aba e versão do dispositivo. HTTP 200 não confirma renderização e ACK não confirma papel.
3. Pagamentos compara 401 por origem e formato com a configuração do provedor. Enquanto faltar assinatura, manter rejeição e acompanhar conciliação. Investigar pendências envelhecidas no provedor autenticado. Não gerar nova cobrança para resolver divergência.
4. Operação confere a cozinha antes de recuperar uma via. Em resultado incerto, interromper a ação automática. Não repetir jobs antigos durante rollout. Se houver regressão, reverter o PR e validar as versões anteriores sem apagar fila, auditoria ou baixas.

Permanecem sem prova a origem dos cabeçalhos ausentes e a tela exibida durante o incidente. A cobertura focal não homologa todos os provedores, dispositivos, impressoras, KDS, marketplaces ou cenários offline. Acompanhamento de infraestrutura, divergências API/DOM e alertas de sequência exigem validação separada.

## Painel de situação B0–B18 (28/12/2026)

Corte de 28/12 às 22h02 BRT: `72544fbc727eb8e5fbd4a3d73ddabac315380b28`, 221 commits desde o painel de 21/12. [Reconciliação documentada](./guia-vivo-reconciliacao-2026-12-28.md): 179 PRs integrados entre 17–28/12 (157 desde 22/12), evidência e limite por bloco, índice completo com links e dois PRs abertos. As notas da Seção N e o JSON de 16/12 permanecem históricos; **não recalculados**.

| Bloco | Estado vigente e próximo marco |
|---|---|
| B0 | Frontend/API no mesmo SHA, convergência verde; #2054 diagnóstico sanitizado. Falta restore integral e conferência FinOps. |
| B1 | RLS, idempotência, concorrência, tema/armazenamento isolados e limites WS reforçados. Falta revogação imediata e prova PagBank em produção. |
| B2 | Carga prioritária, histórico sob demanda e cinco índices redundantes removidos; medir primeira ação e p95 físicos/create_order. |
| B3 | Complementos e publicação separados, checkout e preços efetivos, aparência pública e gestão de Produtos compacta #2077. Programação por turno/dia, peso e rodízio sem prova integral. |
| B4 | Início, Caixa, pedidos, canais independentes, histórico de conversas, filas e primeira via recuperável. Homologação física de 80 mm/Windows e campo pendente. |
| B5 | Pix por pedido, reentrada idempotente, pendências, parcial, bruto/tarifas/líquido só conforme evidência. PagBank/extrato, estornos e SmartPOS físico ainda pendentes. |
| B6 | Contrato comercial vigente e cadastro reusado, sem ativar trial pelo B7. Outras modalidades SaaS e contratação avulsa pendentes; #2064/#2065 abertos. |
| B7 | [Estado canônico](#b7--integrações-oficiais-com-marketplaces-foco-principal-ifood): #2079 publicada, Order/Events sandbox, piloto comercial desligado, credencial e pré-voo/expurgo/alerta/ACK final/papel pendentes. |
| B8 | Panorama, meta, séries financeiras com ausência/negativos reais, estoque protegido; CMV real x teórico, margem por canal e exportações completas pendentes. |
| B9 | Promoções e conversas refinadas; reversão de benefícios e WhatsApp/pixels com consentimento ainda pendentes. |
| B10 | Voucher fiscal QA condicionado à adesão, sem emissão; provedor e NFC-e ainda sem homologação. |
| B11 | Remoção segura de índices e budgets preservados, sem novo benchmark de escala representativo. |
| B12 | Recuperação de pedidos e via/ACK; não há PDV offline integral. Restore, rede/papel e alertas externos exigem prova. |
| B13 | Cadastro persistente, preparo/importação iFood em rascunho, modo de navegação de pendências. Treinamento e primeira venda sem fundador ainda a provar. |
| B14 | Legal 3.8 vigente; 3.9 candidata, Simples/inscrição/NFS-e pendentes de confirmação; sem nova virada jurídica. |
| B15 | Redes/franquias: candidato; fundação de isolamento não equivale a operação consolidada. |
| B16 | API/parceiros: candidato; contratos de marketplace internos não equivalem a plataforma pública. |
| B17 | Inteligência: candidato; painel determinístico não comprova IA ou automação autônoma comercial. |
| B18 | Autoatendimento: candidato; prova física própria de totem/tablet pendente. |

**Próxima ordem:** primeira venda e retenção; B7 apenas em QA até os gates e aval do responsável; B5/B8 conciliação; B0/B1/B2/B11/B12 resiliência; revisar PRs de cadastro; B10/B14 antes de expansão. Nenhuma autorização de piloto, cobrança, despesa ou nova oferta decorre desta reconciliação. Histórico e provas específicas abaixo preservados.

**Entregas posteriores à reconciliação de 28/12 — refinamento AI-first (B0/B1/B3/B6/B12/B13; evidência de laboratório, sem recálculo de nota):**

- Catálogo aditivo por foto/PDF [#2082](https://github.com/Georlan/sistema-gourmet-bistro/pull/2082): prévia, confirmação, persistência e releitura pelo mesmo motor de rascunho, sem publicação/trial. Evidências candidatas: 76 testes pytest backend, teste CLI HTTP simulado; [gate PG17](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52428412274) verde com cinco testes de assistência (incluindo replay simultâneo sob trava), [Merge verdict](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52428412267) verde. Laboratório local ID sintético 9805: imagem → upload/baixar → CLI com JWT de teste → 3 SKUs pausados (2 variantes e 1 preço ilegível), 1 SKU preexistente preservado, adicional verificado, 0 duplicação após repetir a confirmação. Prévia 0,29–0,40 s, aplicação + releitura 0,26–0,29 s (sem incluir interpretação da imagem). Playwright móvel 390 e desktop 1366 leram /produtos/catalogo e /produto-familias reais do laboratório com demais APIs de shell simuladas; exibiram família, duas variantes pausadas, suco vendendo e tapioca sem preço. Importação manual focal também 2/2 em ambos viewports. Não é homologação em produção.
- Operações por intenção: `ops-index find/describe`, prévia autenticada, fingerprint, confirmação, checagem de drift e releitura do onboarding; rotas/configurações com autorização existente e MCP somente leitura. Nesta candidata, 13 testes focais Node aprovados, incluindo API simulada e zero segundo POST no replay do mesmo plano de QA. O convite contratual legado não implementa idempotência global; não reenviar automaticamente após resultado incerto.
- Suporte/incident simulation [#2081](https://github.com/Georlan/sistema-gourmet-bistro/pull/2081): 23 testes Node focais e 3 pytest; cenário sintético, cerca de 1 ms de diagnóstico e 111–158 ms de simulação (não são tempo de resolução de incidente real). Nenhuma ação em produção; PR focal, regressão, gates e rollback permanecem necessários à recuperação real.

**Estado da primeira rodada:** [#2083](https://github.com/Georlan/sistema-gourmet-bistro/pull/2083) registrou as entregas durante a revisão. Integração local das três branches sem conflitos: 1.857/1.857 testes unitários (histórico Git completo; runner Node com loader tsx), lint combinado e builds isolados verdes; o teste complementar de classificação também passou após ajuste de tipagem. Os três PRs foram integrados. Main `a0255d5a09b3f63b59b04382c28a28e67314044b`; [convergência](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52437887073) confirmou frontend/API nesse SHA em 29/12 às 00h05 BRT, readiness 200 e banco healthy; [Safety Gate](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52437887158) e [scan de segredos](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52437887083) verdes. Publicação técnica não equivale à homologação integral ou novo percentual de maturidade. IDs 1/6, lojas reais e iFood permanecem fora destas provas. Próximo gate: primeira utilização autorizada por agente independente, sem dados reais em QA.

**CLI de catálogo — integrada em 29/12 ([#2084](https://github.com/Georlan/sistema-gourmet-bistro/pull/2084)):** bloqueio de origem remota não canônica, arquivo privado obrigatório para prévia, recuperação de recibo pela mesma confirmação, comparação de releitura contra a prévia aprovada (inclusive opções ativas dos complementos) e descoberta separada de edição de produtos existentes, ainda não despachável. Laboratório SQLite descartável ID sintético 9810, API real via HTTP local e operador sintético autenticado e limitado a `catalog:maintenance`: 1→4 produtos, 3 novos pausados, preço ilegível pendente, família e adicional de R$ 3 conferidos, 1 recibo de auditoria após replay, nenhuma duplicação; prévia 0,148 s, aplicação/releitura 0,179 s, replay/releitura 0,136 s (sem interpretar a imagem). 1.857 testes Node e 5 testes de assistência backend aprovados na bancada. Não prova sessão Dot independente; antes de conceder credenciais é necessário separar rascunho de publicação e restringir tenant, conforme [guia de agentes](../operations/agent-operations-guide.md#preparar-rascunho-de-cardápio-por-conversa-ou-pelo-painel). O PR integrou a versão final em `3a9ac2ee8775357c57efc0ebbd25a2e73599c3bb` às 01h54 BRT, inclusive validação local dos claims antes do POST (sem substituir a validação criptográfica do servidor) e ocultação do token assinado em stdout. Os quatro checks obrigatórios passaram no head final `3625c2c8fc48096eecf144b656d370b0c76f6d09`. [Safety Gate](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52452324220), [scan de segredos](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52452324217) e [convergência/strict smoke](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52452324183) verdes; frontend confirmado às 01h55. O PR alterou CLI, testes e docs, não backend; não afirmar novo deploy da API. CLI é executado a partir do código versionado, não instalado automaticamente em agentes externos.


**Cartão de operação por IA — integrado em 29/12 ([#2085](https://github.com/Georlan/sistema-gourmet-bistro/pull/2085)):** documentação [cartão rápido](../operations/ai-quick-card.md) e link no guia de manutenção, merge `b9171ef82eac94c5e3c394d7768d61518fefa51c` às 02h24 BRT. Quatro checks obrigatórios verdes no head `7c9a548cc6511854e141564319e6ae2d9134a2ad`; [Safety Gate](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52456218211), [scan](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52456218279) e [convergência/strict smoke](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52456218187) verdes às 02h25 BRT. O frontend publicou esse SHA conforme CI; a API segue no SHA `a0255d5a09b3f63b59b04382c28a28e67314044b` (readiness pública consultada em 29/12, 200, banco healthy, Legal 3.8). Docs e CLI não implicam novo release de backend, autorização para agente nem homologação comercial.

**Corte complementar de 29/12:** main de referência antes desta revisão documental `b9171ef82eac94c5e3c394d7768d61518fefa51c`, cinco PRs #2081–#2085 integrados após #2080. As notas históricas e o painel de 28/12 não foram recalculados. #2064/#2065 permanecem abertos no corte e fora desta reconciliação; revisar contra a base vigente antes de qualquer integração. Nenhuma escrita em loja real, liberação comercial ou teste iFood nesta revisão.

**Próximo bloco prioritário — B1/B13, com dependências B3/B6:** homologar uma sessão independente, exclusiva para **rascunho aditivo pausado** de catálogo de um tenant sintético autorizado. Hoje o CLI exige sessão Super Admin com `catalog:maintenance`, que também permite manutenção/publicação; o papel `ai_agent` não tem essa permissão por padrão. Reutilizar RBAC, autenticação, concessão explícita por tenant, revogação, confirmação e auditoria existentes; não entregar token founder, não ampliar permissões globais, não criar API paralela. Provas obrigatórias: sem concessão é negado; foto/PDF → descoberta do destino → prévia → confirmação humana → gravação de novos itens pausados → releitura → replay do mesmo recibo sem duplicar; sessão não consegue publicar/ativar itens, acessar outro tenant, alterar billing ou operar após revogação. Verificar opções inativas, destino de impressão da categoria e descrição da família apenas quando o contrato de releitura as expuser (limites atuais declarados). `catalog.existing` continua descoberta/manual; edição confirmada de preços/status/complementos é a próxima entrega **depois** desse gate.

Em seguida, B8 deve atacar CMV teórico vs. real e margem por canal no motor existente, com dados sintéticos e sem duplicar estoque/custo. B7 segue condicionado à credencial, pré-voo e autorização do piloto; manter operação real protegida.

## Painel de situação B0–B18 (21/12/2026)

Leitura de decisão sobre `main` até `b539c03e`, evidências de produção identificadas e lacunas ainda abertas na auditoria. As porcentagens da Seção N são a fotografia de 16/12; este corte não recalcula maturidade, nem converte código, bancada ou PR aberto em operação comercial.

| Bloco | Situação e próximo marco |
|---|---|
| B0 · Infra | Operacional; smoke de produção passou em 21/12. Próximo: ensaio de restauração que inclua banco, Storage e API. |
| B1 · Segurança | RLS, permissões e trilhas em uso. Próximo: provar revogação imediata de conexões abertas e validar a assinatura PagBank em produção. |
| B2 · Performance | Otimizações de pedido e carregamento integradas; #1909 eliminou travas no primeiro uso de catálogo. Próximo: medir p95 e primeira ação em aparelhos modestos. |
| B3 · Cardápio | #1912/#1913 unificaram grupos e ações do dia; produção verificada para #1913. Próximo: turnos/preços programados e prova dos modelos por peso e rodízio. |
| B4 · Caixa e operação | Núcleo de pedidos, turno e filas integrados. Próximo: prova em campo de Garçom/Entregador e saída física nas térmicas. |
| B5 · Pagamentos | Pix e mecanismos de divisão com evidência nos respectivos ambientes. Próximo: estorno/conciliação PagBank e SmartPOS físico; TEF e fiado sem entrega comprovada. |
| B6 · SaaS | Provisionamento, trial e cobrança Asaas via Pix convencional têm evidências. Próximo: homologar as outras modalidades e fechar contratação avulsa; preservar preços e Founders. |
| B7 · iFood | [Estado canônico e próximo marco](#b7--integrações-oficiais-com-marketplaces-foco-principal-ifood). |
| B8 · Financeiro e estoque | Motor de compras, custos, estoque e financeiro integrado. Próximo: fechamento em campo, CMV real versus teórico, margem por canal e exportações. |
| B9 · CRM | Segmentos, funil e cupons têm base integrada. Próximo: reversão de benefício no cancelamento e piloto de recompra com consentimento. |
| B10 · Fiscal do restaurante | Cofre e pré-voo disponíveis; emissão real NFC-e/SEFAZ não comprovada. Próximo: primeiro provedor e homologação fiscal. |
| B11 · Escala | Existe bancada PG17 de 100 lojas. Próximo: repetir com RTT de 25 ms, reduzir a espera em fila e provar que não piora com 1, 10 e 25 lojas. |
| B12 · Continuidade | Filas, recuperação e diário de impressão existem; não equivalem a PDV offline. Próximo: ensaio físico de queda, reconexão e deduplicação. |
| B13 · Implantação | Cadastro guiado e importação em rascunho existem. Próximo: importar complementos com revisão e medir primeira venda sem depender do fundador. |
| B14 · Governança | Legal 3.9 integrada, não ativada; aceite vigente não muda. Próximo: validação fiscal e transição PJ antes de alterar a oferta. |
| B15 · Redes | Candidato; troca de unidades é base, não gestão de franquia. Próximo: provar demanda e catálogo matriz com isolamento. |
| B16 · API e parceiros | Candidato; adaptadores e MCP interno não equivalem a API pública. Próximo: especificar contrato v1 com um parceiro piloto. |
| B17 · Inteligência | Candidato; prévias e regras, sem automação liberada para cliente. Próximo: resumo de turno verificável antes de previsão. |
| B18 · Autoatendimento | Candidato; fundações no motor de pedidos, sem totem operacional comprovado. Próximo: piloto físico com sessão, pagamento e recuperação. |

## Seção N — Auditoria Integral B0–B18 (16/12/2026 — Guia Vivo v3)

- **SHA auditado (`origin/main` e confirmado em produção via `/api/contracts/readiness`):** `e3a23e5018d56087eeb8d7829d0efa46a84602f3`
- **Escopo prospectivo de referência:** [PR #1883](https://github.com/Georlan/sistema-gourmet-bistro/pull/1883) (consolidado na [Seção M](#se%C3%A7%C3%A3o-m--invent%C3%A1rio-mestre-de-capacidades-16122026-revis%C3%A3o-de-escopo-v3); auditoria executada estritamente sobre código e evidências integradas na `origin/main`).
- **Inventário estruturado:** [`docs/architecture/guia-vivo-v3-inventory.json`](./guia-vivo-v3-inventory.json) (19 blocos, 143 capacidades atômicas).
- **Fórmula por capacidade:** `Nota = 20% Fundação + 35% Implementação + 15% Integração nas Jornadas + 15% Testes/Segurança/Recuperação + 15% Homologação Operacional`.
- **Média consolidada:** **75.26%** nos blocos ativos (**B0–B14**) | **62.80%** no universo completo (**B0–B18**, incluindo candidatos não aprovados comercialmente).

### N.1 — Painel Executivo (B0–B18)

| Bloco | Nome | Nota Atual | Estado | Confiança | Maior Avanço | Principal Lacuna | Próximo Marco |
|---|---|---:|---|---|---|---|---|
| **B0** | Infraestrutura, disponibilidade e FinOps | **78.42%** | Operacional / Parcial avançado | Alta | Pipeline CI/CD segmentado por impacto + Production deploy convergence + worker_telemetry zero-PII + Backup freshness monitor. | DR completo (Storage + Evolution) não exercitado; serviços ociosos no Railway (pre-purge-backup-20260916, volume 500MB); telemetria de workers em memória. | Limpeza FinOps aprovada no Railway e ensaio de restore completo (DB + Storage + boot API). |
| **B1** | Integridade e segurança | **83.40%** | Maduro (homologação pontual pendente) | Alta | 91 RLS InitPlan normalizadas + 0 índices duplicados aplicados no Supabase de produção (20261215b11o3) + ops-contract com bloqueio de ID 1/6. | Revogação imediata de WebSocket aberto (aguarda 180s); confirmação formal PagBank webhook ECDSA; 0% integridade de balanças. | Fechar revogação imediata de WS e confirmar assinatura PagBank em produção. |
| **B2** | Performance e eficiência | **79.88%** | Operacional / Parcial avançado | Alta | Fix de QueuePool/event-loop (#1882) + 0 duplicate_index/InitPlan no Supabase + budgets de bundle em CI. | create_order ainda executa ~37-56 SQLs (meta <20); falta telemetria RUM de dispositivos modestos em campo. | Reduzir create_order para <20 SQLs e consolidar RUM em aparelho Android modesto. |
| **B3** | Cardápio digital e modelos comerciais | **79.87%** | Operacional / Parcial avançado | Alta | Importação em rascunho pausado (#1834) publicado em produção + Cardápio V2 com promoções, pizza meio-a-meio, auto-pausa e entrega por bairros. | Modelos por peso/balança (2%) e rodízio/pessoa (2%) inexistem fora de prévia QA; falta troca automática por turno (CardapioTurno) e preços programados. | Implementar CardapioTurno + preços programados e evoluir importador para grupos de complementos. |
| **B4** | Operação gastronômica, Caixa, PDV, Garçom e KDS | **91.50%** | Maduro (homologação pontual pendente) | Alta | Núcleo unificado OrderApplicationService + fechamento cego + histórico do turno (#1878) + fila Entregador/Garçom Onda 2/3. | Saída física em impressora térmica e uso em campo (Wi-Fi/4G real) de Garçom/Entregador não homologados; balança/rodízio inexistentes (1%). | Homologação física de impressão (58/80mm) e rodada de campo controlada em Android/Wi-Fi real. |
| **B5** | Pagamentos e conciliação | **73.26%** | Operacional / Parcial avançado | Alta | MP Pix homologado em produção (99,25%) + Split por item/parcial validado em bancada + PagBank Connect estruturado + fundação SmartPOS PlugPag. | TEF genérico (SiTef/PayGo/Pinpad dedicado) com 0% código específico (apenas 21% por reuso SmartPOS); 0% Fiado; ausência de conciliação de taxas/recebíveis/repasse de adquirentes. | Estorno PagBank + conciliação de taxas/recebíveis e homologação física SmartPOS PlugPag. |
| **B6** | SaaS, planos e onboarding técnico | **89.40%** | Maduro (homologação pontual pendente) | Alta | Motor único de provisionamento + trial D+7 + Asaas V5 com carência (#1881) e idempotência pré-POST (#1880) + prova real em produção (ID 3). | Add-ons avulsos não compráveis pelo cliente; cartão/boleto/Pix Automático no Asaas sem homologação. | Homologar cartão/boleto/Pix Automático Asaas e habilitar motor de contratação avulsa de add-ons. |
| **B7** | Marketplaces | **62.10%** (retrato de 16/12) | Auditoria histórica | Alta | Integração técnica na main | [Estado vigente](#b7--integrações-oficiais-com-marketplaces-foco-principal-ifood) | [Próximo marco vigente](#b7--integrações-oficiais-com-marketplaces-foco-principal-ifood) |
| **B8** | Financeiro, estoque, custos e produção | **84.92%** | Maduro (homologação pontual pendente) | Alta | Motor completo B8 (FEFO, sub-receitas, produção, ItemCustoSnapshot, XML revisado, CP/CR, DRE, Fluxo de Caixa) integrado na UI do Caixa. | Falta confronto CMV teórico vs real, relatório de margem por canal (iFood/Delivery/Mesa) e exportação CSV/OFX nas abas de DRE/Fluxo/CP/CR. | Entregar comparativo CMV teórico vs real + margem por canal + exportação B8 e homologar em campo. |
| **B9** | CRM, fidelização e crescimento | **74.53%** | Operacional / Parcial avançado | Alta | Vínculo hash zero-PII + CRM 5 segmentos + cupons atômicos + funil PostHog completo + governança anti-spam WhatsApp pronta. | Sem estorno de pontos/cashback/cupom no cancelamento (19,25%); campanhas WhatsApp desligadas por flag; sem Pixel/CAPI/GTM com banner de consentimento. | Implementar reversão de benefícios no cancelamento e validar piloto controlado de WhatsApp/UTM. |
| **B10** | Fiscal do restaurante | **45.16%** | Parcial / Bloqueado por dependência externa | Alta | Cofre cifrado A1/CSC + FiscalSequence atômica em PG17 + preflight CE. | Zero adapters em fiscal_providers (0 emissão real SEFAZ), create_preflighted_fiscal_document sem chamadores nas rotas de venda, NCM/CFOP/CSOSN somente leitura na UI. | Integrar primeiro provedor fiscal (FocusNFe/PlugNotas ou SEFAZ direto), editor tributário e emissão NFC-e em homologação. |
| **B11** | Escalabilidade contínua | **75.78%** | Operacional / Parcial avançado | Alta | 180/180 HTTP 2xx no mix 100 lojas RTT=25ms na bancada PG17 (#1841) + matriz objetiva de gatilhos. | Espera p95 de 8,12s em fila e regressão de p50 em 1/10/25 lojas; colocalização Railway/Supabase e pooler dedicados pendentes. | Reduzir SQLs do create_order (B2.5) e revalidar benchmark 100 lojas RTT=25ms sem regressão de p50. |
| **B12** | Continuidade operacional | **56.81%** | Parcial / Bloqueado por dependência externa | Alta | Outbox SKIP LOCKED + journals de impressão WAL/atômicos + recuperação pageshow/online + cache cifrado AES-GCM do Entregador. | 0% operação offline real para criar pedidos/mesas/pagamentos no PDV/Salão; falta simulação formal de queda total em campo. | Concluir prova física de queda/reconexão de impressão e definir arquitetura de fila offline para PDV/Garçom. |
| **B13** | Implantação, suporte e sucesso do cliente | **77.74%** | Operacional / Parcial avançado | Alta | Jornada /comecar + presets + 1º item inline + QuickMenuImportModal com rascunho (#1834) + autodiagnóstico supportCode + deep links ?go=. | Importação de PDF/foto ainda depende de fila manual no Super Admin; importador não importa complementos; falta treinamento in-app. | Suportar complementos/XLSX no importador self-service e medir funil de ativação sem PII. |
| **B14** | Conformidade jurídica e governança | **76.08%** | Operacional / Parcial avançado | Alta | Legal 3.8 publicada com trava dupla PJ + Asaas PJ aprovado em 14/12 + consultas autenticadas de 15/12 registradas (#1850). | Simples Nacional aguardando decisão; continuidade Pix PJ no Asaas e DPAs internacionais pendentes; NFS-e SaaS apenas prévia interna. | Concluir Simples Nacional + validação PJ Asaas para liberar Legal 3.9. |
| **B15** | Redes, franquias e marcas (Candidato) | **16.18%** | Candidato (não aprovado comercialmente) | Alta | Troca segura de unidades para o mesmo dono (multistore.py + public/start multi-unidade) + prévia protegida na Central (#1861). | Catálogo matriz, compras/estoque/DRE consolidados e onboarding em lote inexistentes (3-4%); módulo multi/additional_brand não comercializável. | Validar demanda comercial e especificar contrato de catálogo matriz sem violar RLS por loja. |
| **B16** | API, integrações e parceiros (Candidato) | **20.38%** | Candidato (não aprovado comercialmente) | Alta | Fundação sólida em agent_auth.py (escopos, rotação, SHA-256) e IntegrationOutbox + MCP interno READ ONLY. | Zero endpoints REST versionados para parceiros externos (/api/v1/partner/*), zero webhooks assinados configuráveis por parceiro e zero sandbox/portal. | Separar contrato de API externa v1 do MCP interno quando houver parceiro piloto. |
| **B17** | Inteligência operacional e automação (Candidato) | **3.80%** | Candidato (não aprovado comercialmente) | Alta | Prévia protegida na Central (#1861) e fundações determinísticas (MenuIntelligenceMatrix, b8_reports, ops-contract Preview->Apply). | 0% inteligência ou automação configurável voltada ao restaurante em produção; isEvolutionPreviewEnabled desligado. | Entregar resumo determinístico de turno no painel antes de introduzir modelos preditivos/IA. |
| **B18** | Autoatendimento e terminais (Candidato) | **24.00%** | Candidato (não aprovado comercialmente) | Alta | OrderChannel.KIOSK no motor de pedidos + SmartPOS Android/PlugPag + ManagedDevice/remote_command_engine com RLS. | Nenhuma tela real de Totem ou Tablet de mesa (apenas prévia QA); web_kiosk em ManagedDevice é Caixa/Web; 0% pareamento/reset de sessão e 0% pagamento em totem web. | Homologar SmartPOS físico (B5.7) e construir fluxo piloto de Totem/Tablet sobre o motor V2 existente. |

### N.2 — Inventário Granular por Bloco e Capacidade (Resumo Ponderado)

Cada capacidade abaixo é ponderada dentro do seu bloco (`Σ pesos = 100%`) e classificada nas 5 camadas de disponibilidade no JSON estruturado (`code_exists`, `operator_accessible`, `enabled`, `commercializable`, `validated_in_real_op`).

#### B0 — Infraestrutura, disponibilidade e FinOps (**78.42%**)
*Justificativa de pesos:* Pesos equilibrados com maior peso em Topologia/CI (20%), Backups/DR (20%) e Observabilidade (20%) por impacto direto em disponibilidade; FinOps (15%), Central (15%) e Alertas (10%).

| ID | Capacidade | Peso | F (20%) | I (35%) | J (15%) | T (15%) | H (15%) | Nota | Maturidade | Trabalho Restante |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| `B0.1` | Topologia de Deploy & CI/CD | 20% | 100 | 95 | 90 | 90 | 90 | **93.75%** | Publicada | Manter cobertura de smoke pós-deploy e monitorar tempos de runner. |
| `B0.2` | Observabilidade & Telemetria | 20% | 90 | 85 | 80 | 80 | 65 | **81.50%** | Implementada e integrada | Persistir métricas além do processo em memória e validar coleta RUM PostHog em produção. |
| `B0.3` | Backups & Disaster Recovery (DR) | 20% | 85 | 75 | 70 | 75 | 55 | **73.25%** | Parcialmente implementada | Incluir Supabase Storage no DR e validar restore completo com boot da API. |
| `B0.4` | FinOps & Gestão de Capacidade Ociosa | 15% | 90 | 70 | 65 | 75 | 50 | **71.00%** | Parcialmente implementada | Remover serviços/volumes ociosos no Railway (pre-purge-backup-20260916, volume 500MB) e decidir saída da Evolution. |
| `B0.5` | Central Super Admin (Operações & Incidentes) | 15% | 85 | 75 | 70 | 65 | 40 | **69.50%** | Implementada e integrada | Validar operação contínua da Central 360° publicada em central.komafood.com.br. |
| `B0.6` | Alertas Externos & Smoke Contínuo | 10% | 85 | 80 | 75 | 75 | 60 | **76.50%** | Publicada | Confirmar entrega contínua do canal #koma-ops-alertas. |

#### B1 — Integridade e segurança (**83.40%**)
*Justificativa de pesos:* RLS (25%), Auth/RBAC (20%) e Idempotência (20%) concentram 65% por serem invariantes de isolamento multitenant e financeiro; Dispositivos (10%), Webhooks (10%), Privacidade (10%) e Balanças (5%, ampliado).

| ID | Capacidade | Peso | F (20%) | I (35%) | J (15%) | T (15%) | H (15%) | Nota | Maturidade | Trabalho Restante |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| `B1.1` | Isolamento Multitenant (RLS / FORCE RLS) | 25% | 100 | 95 | 95 | 95 | 85 | **94.50%** | Publicada | Manter zero warnings no Supabase Security Advisors a cada migration. |
| `B1.2` | Autenticação, RBAC & Revogação de Sessão | 20% | 95 | 90 | 85 | 85 | 75 | **87.25%** | Publicada | Forçar desconexão imediata de WebSockets ao revogar sessão (sem esperar 180s). |
| `B1.3` | Isolamento de Dispositivos & Comandos Remotos | 10% | 95 | 90 | 80 | 85 | 55 | **83.50%** | Implementada e integrada | Homologar execução de comandos remotos em dispositivos físicos. |
| `B1.4` | Segurança de Webhooks & Hardware | 10% | 85 | 70 | 65 | 70 | 45 | **68.50%** | Parcialmente implementada | Confirmar comportamento ECDSA PagBank em produção e assinatura de hardware SmartPOS. |
| `B1.5` | Idempotência Transacional & Financeira | 20% | 95 | 95 | 90 | 90 | 85 | **92.00%** | Publicada | Cobrir offline POS futuro quando B12.5 for construído. |
| `B1.6` | Privacidade, Redação Zero-PII & Ops Autorizado | 10% | 95 | 90 | 85 | 85 | 65 | **85.75%** | Implementada e integrada | Validar auditoria contínua de logs zero-PII no PostHog em produção. |
| `B1.7` | Integridade de Balanças / Pesos (Ampliado) | 5% | 15 | 0 | 0 | 0 | 0 | **3.00%** | Não identificada | Definir contrato anti-fraude de pesagem, tara e leitura serial/WebSerial. |

#### B2 — Performance e eficiência (**79.88%**)
*Justificativa de pesos:* Pool/Event-loop (25%), Índices (20%), Caching/Realtime (20%) e Bundle Budgets (15%) sustentam o tráfego atual; create_order <20 SQLs (10%) e RUM/Modestos (10%) representam o delta restante.

| ID | Capacidade | Peso | F (20%) | I (35%) | J (15%) | T (15%) | H (15%) | Nota | Maturidade | Trabalho Restante |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| `B2.1` | Pool, Event-Loop & Hot-Paths SQL | 25% | 95 | 80 | 85 | 90 | 75 | **84.50%** | Publicada | Monitorar métricas de pool sob carga concorrente em produção. |
| `B2.2` | Índices & Limpeza de Duplicados PG17 | 20% | 95 | 90 | 85 | 90 | 70 | **87.25%** | Publicada | Avaliar 74 FKs sem índice (INFO) conforme crescimento. |
| `B2.3` | Caching HTTP (ETag / 304) & Realtime | 20% | 90 | 90 | 85 | 85 | 75 | **86.25%** | Publicada | Validar reconexão em rede móvel instável fora de bancada USB. |
| `B2.4` | Frontend Bundle Budgets & A11y Contrast | 15% | 95 | 95 | 90 | 95 | 80 | **92.00%** | Publicada | Manter budgets verdes com lazy-loading de novos módulos. |
| `B2.5` | Otimização create_order (<20 SQLs) | 10% | 80 | 45 | 50 | 65 | 30 | **53.50%** | Parcialmente implementada | Consolidar leituras de catálogo/modificadores/estoque de 37-56 SQLs para <20 SQLs. |
| `B2.6` | RUM Dispositivos Modestos & Pesagem | 10% | 60 | 50 | 45 | 50 | 35 | **49.00%** | Parcialmente implementada | Coletar INP/LCP reais em celulares Android de entrada fora de USB reverse. |

#### B3 — Cardápio digital e modelos comerciais (**79.87%**)
*Justificativa de pesos:* Capacidades core do catálogo/checkout/unidade (B3.1-B3.6, B3.11, B3.13-B3.16) recebem 74% do peso; recursos avançados e novos modelos comerciais (B3.7-B3.10, B3.12, B3.17-B3.19) somam 26%.

| ID | Capacidade | Peso | F (20%) | I (35%) | J (15%) | T (15%) | H (15%) | Nota | Maturidade | Trabalho Restante |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| `B3.1` | Catálogo mestre, categorias & disponibilidade | 10% | 100 | 100 | 100 | 95 | 90 | **97.75%** | Homologada | Manter. |
| `B3.2` | Famílias / variações (ProdutoFamilia) | 6% | 100 | 95 | 95 | 90 | 75 | **92.25%** | Publicada | Validar adoção em lojas fora do piloto. |
| `B3.3` | Pizza meio_a_meio (regras e limites por tamanho) | 6% | 100 | 100 | 95 | 95 | 75 | **94.75%** | Publicada | Homologação em pizzaria real. |
| `B3.4` | Modificadores compartilhados & herança | 8% | 100 | 100 | 100 | 95 | 85 | **97.00%** | Homologada | Manter. |
| `B3.5` | Combos, Compre&Ganhe e descontos (Promocao) | 6% | 100 | 95 | 95 | 95 | 75 | **93.00%** | Publicada | Validar campanhas em campo. |
| `B3.6` | Edição em lote (edicao-lote) | 5% | 100 | 100 | 95 | 85 | 75 | **93.25%** | Publicada | Manter. |
| `B3.7` | Importação revisável (rascunho pausado) | 5% | 100 | 90 | 90 | 85 | 60 | **86.75%** | Publicada | Suportar grupos de modificadores e XLSX no importador. |
| `B3.8` | Preços programados (por horário/canal) | 3% | 40 | 20 | 20 | 20 | 0 | **21.00%** | Parcialmente implementada | Criar regra de preço programado por turno/dia/canal no Produto. |
| `B3.9` | Multicardápio (manual vs automático por turno) | 5% | 85 | 65 | 70 | 80 | 50 | **69.75%** | Parcialmente implementada | Criar entidade CardapioTurno e troca automática por horário sem conflito na virada do dia. |
| `B3.10` | Horários, exceções e feriados | 3% | 60 | 40 | 50 | 40 | 50 | **47.00%** | Parcialmente implementada | Adicionar calendário de exceções/feriados por data específica. |
| `B3.11` | Auto-pausa operacional & capacidade | 4% | 100 | 95 | 95 | 95 | 75 | **93.00%** | Publicada | Validar disparo em pico real. |
| `B3.12` | Links e QR Code por modalidade/mesa | 3% | 80 | 60 | 70 | 60 | 75 | **67.75%** | Publicada | Adicionar gerador de QR parametrizado por mesa/modalidade. |
| `B3.13` | Checkout V2, agendamento & rastreamento | 8% | 100 | 95 | 95 | 95 | 90 | **95.25%** | Homologada | Permitir pagamento online em pedidos agendados quando aplicável. |
| `B3.14` | Áreas/taxas de entrega (bairros/km) & pedido mínimo | 5% | 100 | 95 | 95 | 90 | 85 | **93.75%** | Homologada | Manter. |
| `B3.15` | Modelo 1: Venda por unidade | 8% | 100 | 100 | 100 | 95 | 100 | **99.25%** | Homologada | Manter. |
| `B3.16` | Modelo 2: Composição (Marmitaria vs PF/Executivo) | 6% | 85 | 75 | 80 | 85 | 60 | **77.00%** | Parcialmente implementada | Corrigir 2 specs preexistentes de Marmitaria e criar fluxo dedicado de PF/Executivo sem lógica fragmentada. |
| `B3.17` | Modelo 3: Venda por peso / balança | 3% | 10 | 0 | 0 | 0 | 0 | **2.00%** | Não identificada | Modelar quantidade decimal/tara/preço por kg no catálogo e no motor de pedidos. |
| `B3.18` | Modelo 4: Venda por pessoa (Rodízio / Buffet) | 3% | 10 | 0 | 0 | 0 | 0 | **2.00%** | Não identificada | Modelar cobrança por pessoa (adulto/meia/criança) e itens inclusos sem custo unitário. |
| `B3.19` | Modelo 5: Venda mista (coexistência no carrinho) | 3% | 20 | 10 | 10 | 0 | 0 | **9.00%** | Fundação existente | Habilitar sale_model por item para coexistir unidade + peso + rodízio na mesma comanda. |

#### B4 — Operação gastronômica, Caixa, PDV, Garçom e KDS (**91.50%**)
*Justificativa de pesos:* Núcleo de pedidos/PDV (14%), Mesas/Identidade (12%), Turno/Fechamento (12%), Expedição (10%) e Impressão (10%+8%) concentram a operação diária; KDS/Garçom/Frota/Transferência/Histórico somam 32%; Balança/Rodízio (2%).

| ID | Capacidade | Peso | F (20%) | I (35%) | J (15%) | T (15%) | H (15%) | Nota | Maturidade | Trabalho Restante |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| `B4.1` | Núcleo de Pedidos & PDV (OrderApplicationService) | 14% | 100 | 100 | 100 | 95 | 95 | **98.50%** | Homologada | Manter e otimizar SQLs (B2.5). |
| `B4.2` | Mesas, Comandas & Identidade Preservada | 12% | 100 | 100 | 100 | 95 | 95 | **98.50%** | Homologada | Manter. |
| `B4.3` | Agrupamento, transferência, divisão & reabertura | 8% | 100 | 100 | 95 | 95 | 85 | **96.25%** | Homologada | Manter. |
| `B4.4` | App do Garçom (salão, permissões, rascunhos, histórico) | 8% | 100 | 95 | 95 | 90 | 55 | **89.25%** | Publicada | Validação de campo em celular/Wi-Fi real. |
| `B4.5` | Turno, Caixa, Sangria, Suprimento & Fechamento Cego | 12% | 100 | 100 | 100 | 95 | 90 | **97.75%** | Homologada | Manter. |
| `B4.6` | Histórico de turnos & pedidos concluídos/cancelados | 6% | 100 | 95 | 95 | 90 | 85 | **93.75%** | Homologada | Expandir filtro histórico para turnos encerrados anteriores. |
| `B4.7` | KDS (preparo parcial, timers, estações/praças) | 6% | 95 | 80 | 90 | 90 | 75 | **85.25%** | Publicada | Adicionar abas por praça/estação e SLA configurável por produto. |
| `B4.8` | Expedição, agendados, retirada & delivery | 10% | 100 | 95 | 95 | 95 | 85 | **94.50%** | Homologada | Corrigir exibição 'Não cobrar' quando valor_pago é parcial com status approved. |
| `B4.9` | Frota própria & App do Entregador (PWA) | 4% | 100 | 95 | 95 | 90 | 55 | **89.25%** | Publicada | Validação em campo sob 4G/Wi-Fi intermitente. |
| `B4.10` | Impressão por setor/via, templates & reimpressão | 10% | 100 | 95 | 95 | 95 | 55 | **90.00%** | Publicada | Prova física em papel para todos os templates/vias. |
| `B4.11` | Agentes de Impressão (print-agent & print-android) | 8% | 95 | 85 | 85 | 90 | 45 | **81.75%** | Bloqueada por dependência externa ou física | Homologação física USB/Bluetooth/Rede 58/80mm e teste de reboot/queda. |
| `B4.12` | Balança / Peso / Rodízio no PDV/Impressão | 2% | 5 | 0 | 0 | 0 | 0 | **1.00%** | Não identificada | Implementar ponte serial/WebSerial de balança e fluxos PDV de peso/rodízio. |

#### B5 — Pagamentos e conciliação (**73.26%**)
*Justificativa de pesos:* Pix integrado MP/PagBank (30%), Split/Conta parcial (15%), Cartão presencial (10%), Pix próprio (10%) e Estornos/Conciliação (15%) formam o núcleo atual; SmartPOS (10%), TEF (5%), Cartão online (3%) e Fiado (2%) medem a expansão.

| ID | Capacidade | Peso | F (20%) | I (35%) | J (15%) | T (15%) | H (15%) | Nota | Maturidade | Trabalho Restante |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| `B5.1` | Pix próprio declarado vs confirmado (direct_pix) | 10% | 100 | 85 | 90 | 90 | 50 | **84.25%** | Publicada | Confirmar operação contínua em lojas além de bancada. |
| `B5.2` | Pix integrado Mercado Pago | 15% | 100 | 100 | 100 | 95 | 100 | **99.25%** | Homologada | Manter. |
| `B5.3` | Pix integrado PagBank Connect | 15% | 100 | 75 | 85 | 85 | 50 | **79.25%** | Implementada e integrada | Habilitar estorno PagBank em refunds.py e concluir validação em produção. |
| `B5.4` | Cartão online (cardápio digital) | 3% | 25 | 0 | 0 | 0 | 0 | **5.00%** | Fundação existente | Estender OnlinePaymentProvider para captura/tokenização de cartão. |
| `B5.5` | Cartão presencial (registro manual Caixa/Garçom/Entregador) | 10% | 100 | 85 | 90 | 85 | 75 | **87.25%** | Publicada | Integrar captura automática via SmartPOS/TEF. |
| `B5.6` | Split / conta parcial / por item | 15% | 100 | 100 | 100 | 95 | 75 | **95.50%** | Publicada | Manter. |
| `B5.7` | SmartPOS (smartpos.py + smartpos-android) | 10% | 90 | 55 | 40 | 85 | 0 | **56.00%** | Bloqueada por dependência externa ou física | Provisionamento/revogação de terminal, estorno integrado e homologação física em maquininha. |
| `B5.8` | TEF (SiTef / PayGo / Pinpad dedicado) | 5% | 45 | 15 | 10 | 35 | 0 | **21.00%** | Fundação existente | Construir protocolo de sessão TEF, comunicação USB/Serial/BT Pinpad, adapters SiTef/PayGo, cancelamento/conciliação NSU e homologação física. |
| `B5.9` | Estornos, taxas, recebíveis, bruto/líquido & conciliação | 15% | 75 | 45 | 60 | 75 | 25 | **54.75%** | Parcialmente implementada | Ingerir taxas reais de adquirentes, valor líquido, repasse bancário e agenda de recebíveis (EDI/extrato). |
| `B5.10` | Fiado (crediário / conta cliente com limite e prazo) | 2% | 0 | 0 | 0 | 0 | 0 | **0.00%** | Não identificada | Modelar limite de crédito, vencimento, baixa parcial e integração com Contas a Receber. |

#### B6 — SaaS, planos e onboarding técnico (**89.40%**)
*Justificativa de pesos:* Provisionamento (15%), Planos/Entitlements (15%), Clickwrap (15%) e Cobrança Asaas (15%) sustentam a operação comercial; Trial (10%), Inadimplência (10%) e Desprovisionamento (10%) garantem governança; Add-ons avulsos (5%) e Perfis/Multiloja (5%).

| ID | Capacidade | Peso | F (20%) | I (35%) | J (15%) | T (15%) | H (15%) | Nota | Maturidade | Trabalho Restante |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| `B6.1` | Provisioning universal (/comecar + API) | 15% | 100 | 95 | 95 | 95 | 90 | **95.25%** | Homologada | Manter. |
| `B6.2` | Trial diferido (D+7 pós-implantação) | 10% | 100 | 90 | 90 | 90 | 85 | **91.25%** | Homologada | Manter. |
| `B6.3` | Planos, catálogo & entitlements (capabilities) | 15% | 100 | 100 | 95 | 95 | 90 | **97.00%** | Homologada | Manter. |
| `B6.4` | Contrato, aceite clickwrap & documentos | 15% | 100 | 95 | 95 | 95 | 90 | **95.25%** | Homologada | Manter. |
| `B6.5` | Cobrança Asaas (V5), renovação & webhooks | 15% | 100 | 90 | 90 | 95 | 65 | **89.00%** | Publicada | Homologar cartão, boleto e Pix Automático no Asaas. |
| `B6.6` | Bloqueio por inadimplência, carência & reativação | 10% | 100 | 90 | 90 | 90 | 75 | **89.75%** | Publicada | Validar jornada completa de suspensão/reativação em produção. |
| `B6.7` | Super Admin & Desprovisionamento | 10% | 100 | 95 | 90 | 95 | 85 | **93.75%** | Homologada | Manter. |
| `B6.8` | Add-ons comerciais avulsos | 5% | 80 | 35 | 30 | 60 | 0 | **41.75%** | Parcialmente implementada | Implementar checkout/ativação e cobrança proporcional de add-ons. |
| `B6.9` | Onboarding técnico (presets, perfis & multiloja) | 5% | 85 | 60 | 65 | 80 | 50 | **67.25%** | Parcialmente implementada | Completar templates operacionais de novos segmentos. |

#### B7 — Marketplaces (**62.10%**, retrato de 16/12)

> Pontuação histórica, mantida para comparabilidade; as linhas abaixo congelam os critérios e lacunas registrados na auditoria de 16/12. Para execução e evidências oficiais posteriores ou reconciliadas, consulte o [estado vigente do B7](#b7--integrações-oficiais-com-marketplaces-foco-principal-ifood).
*Justificativa de pesos:* Foco prioritário no iFood (90% distribuído entre Credenciamento 15%, Catálogo 15%, Ingress 15%, Fluxo Pedidos 15%, Cancelamentos 10%, Sync Outbound 10%, Conciliação 10%); Outros Marketplaces (10%).

| ID | Capacidade | Peso | F (20%) | I (35%) | J (15%) | T (15%) | H (15%) | Nota | Maturidade | Trabalho Restante |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| `B7.1` | iFood: Credenciamento, OAuth & Binding de Loja | 15% | 85 | 55 | 60 | 75 | 0 | **56.50%** | Bloqueada por dependência externa ou física | Obter credenciais oficiais de parceiro iFood e fluxo OAuth multi-loja. |
| `B7.2` | iFood: Catálogo, De-Para & Fila de Pendências | 15% | 90 | 80 | 80 | 85 | 0 | **70.75%** | Implementada e integrada | Adicionar publicação bidirecional de catálogo/disponibilidade na API iFood. |
| `B7.3` | iFood: Ingress de Eventos (Polling/Webhook) & Inbox | 15% | 95 | 70 | 25 | 90 | 0 | **60.75%** | Parcialmente implementada | Ligar worker contínuo de polling/inbox no main.py e montar rota HTTP de webhook iFood. |
| `B7.4` | iFood: Fluxo de Pedidos, Aceite Manual & Replay | 15% | 95 | 85 | 75 | 90 | 0 | **73.50%** | Implementada e integrada | Homologar no ciclo oficial iFood com pedidos controlados. |
| `B7.5` | iFood: Cancelamentos (Motivos Autorizados & Outbox) | 10% | 95 | 90 | 85 | 85 | 0 | **76.00%** | Implementada e integrada | Validar cancelamento em homologação oficial iFood. |
| `B7.6` | iFood: Sync Outbound de Status | 10% | 95 | 90 | 85 | 85 | 0 | **76.00%** | Implementada e integrada | Homologar eventos de despacho/conclusão no ambiente oficial iFood. |
| `B7.7` | iFood: Diagnóstico, Pagamentos & Conciliação | 10% | 75 | 55 | 50 | 70 | 0 | **52.25%** | Parcialmente implementada | Integrar API Financial iFood (repasses, comissões e conciliação). |
| `B7.8` | Outros Marketplaces (99Food, Rappi, Keeta, Aiqfome) | 10% | 55 | 15 | 20 | 35 | 0 | **24.50%** | Fundação existente | Construir adapters HTTP e webhooks conforme demanda comercial. |

#### B8 — Financeiro, estoque, custos e produção (**84.92%**)
*Justificativa de pesos:* Insumos/Estoque (15%), Fichas/FEFO/Produção (15%), Baixa Automática/Custo Datado (15%), CP/CR (15%) e DRE/Fluxo (15%) formam o motor; Inventário/Perdas (8%), XML/Compras (8%), CMV/Margem por canal (5%) e Exportação (4%).

| ID | Capacidade | Peso | F (20%) | I (35%) | J (15%) | T (15%) | H (15%) | Nota | Maturidade | Trabalho Restante |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| `B8.1` | Insumos, Unidades/Conversões & Movimentações | 15% | 95 | 95 | 95 | 90 | 65 | **89.75%** | Publicada | Homologar em campo com operação contínua. |
| `B8.2` | Inventário Físico & Perdas Detalhadas | 8% | 95 | 95 | 90 | 90 | 60 | **88.25%** | Publicada | Validação em campo. |
| `B8.3` | Compras, Fornecedores & XML NF-e Revisado | 8% | 95 | 95 | 90 | 90 | 65 | **89.00%** | Publicada | Testar variedade de XMLs reais de fornecedores. |
| `B8.4` | Fichas Técnicas, Sub-Receitas, Lotes/FEFO & Produção | 15% | 95 | 95 | 90 | 90 | 50 | **86.75%** | Publicada | Homologar ordens de produção e rendimento em cozinha real. |
| `B8.5` | Baixa Automática & Custo Datado (ItemCustoSnapshot) | 15% | 95 | 90 | 95 | 90 | 55 | **86.50%** | Publicada | Validar acurácia de baixa com modificadores em loja real. |
| `B8.6` | CMV Teórico vs Real & Margem por Canal | 5% | 75 | 55 | 60 | 70 | 40 | **59.75%** | Parcialmente implementada | Unificar menu_intelligence.py com ItemCustoSnapshot, adicionar CMV teórico vs real e margem por canal. |
| `B8.7` | Contas a Pagar/Receber, Baixas & Recorrências | 15% | 95 | 95 | 90 | 90 | 50 | **86.75%** | Publicada | Homologação operacional e liberação comercial do módulo avulso. |
| `B8.8` | DRE Gerencial (Competência) & Fluxo de Caixa | 15% | 95 | 90 | 90 | 90 | 45 | **84.25%** | Implementada e integrada | Integrar taxas/recebíveis de adquirentes (B5.9) e homologação contábil. |
| `B8.9` | Exportação Financeira/Estoque & BI | 4% | 80 | 60 | 75 | 70 | 50 | **66.25%** | Parcialmente implementada | Adicionar exportação CSV/OFX dedicada em DRE, Fluxo de Caixa, CP/CR e Inventário. |

#### B9 — CRM, fidelização e crescimento (**74.53%**)
*Justificativa de pesos:* Vínculo/PII (20%), CRM/RFV (15%), Pontos/Cashback/Cupons (20%) e Funil PostHog (15%) formam a base ativa; Campanhas WhatsApp (15%), Reversão de benefícios (10%) e Pixel/CAPI/GTM (5%) medem lacunas de crescimento.

| ID | Capacidade | Peso | F (20%) | I (35%) | J (15%) | T (15%) | H (15%) | Nota | Maturidade | Trabalho Restante |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| `B9.1` | Cadastro, Vínculo Confiável (Hash vs PII) & Histórico | 20% | 95 | 95 | 95 | 95 | 75 | **92.00%** | Publicada | Manter. |
| `B9.2` | CRM, Segmentação RFV/Recorrência & Avaliações | 15% | 90 | 85 | 85 | 85 | 55 | **81.50%** | Implementada e integrada | Validar eficácia de recuperação em operação contínua. |
| `B9.3` | Pontos, Cashback & Cupons (Validação Atômica) | 20% | 95 | 85 | 90 | 90 | 75 | **87.00%** | Publicada | Adicionar expiração automática de pontos/cashback. |
| `B9.4` | Estorno/Reversão de Benefícios em Cancelamento | 10% | 40 | 15 | 15 | 25 | 0 | **19.25%** | Fundação existente | Implementar estorno automático de pontos/cashback e devolução de uso de cupom ao cancelar pedido. |
| `B9.5` | Funil Analítico (Visit → Order) | 15% | 90 | 85 | 90 | 70 | 60 | **80.75%** | Publicada | Validar eventos em produção sem contaminação QA. |
| `B9.6` | UTM/Atribuição, Pixel/CAPI/GA4/GTM com Consentimento | 5% | 50 | 30 | 25 | 30 | 0 | **28.75%** | Fundação existente | Implementar banner de consentimento e disparo condicional Pixel/CAPI/GTM. |
| `B9.7` | Campanhas Oficiais WhatsApp/SMS, Opt-out & Cap | 15% | 95 | 85 | 70 | 95 | 0 | **73.50%** | Implementada e integrada | Migrar para API oficial Meta WhatsApp e validar opt-in em piloto. |

#### B10 — Fiscal do restaurante (**45.16%**)
*Justificativa de pesos:* Cadastro/Preflight (15%), Cofre A1/CSC (15%), Núcleo/Sequência (15%), Provedor SEFAZ (15%), Emissão NFC-e (15%) e Cancelamento/Contingência (10%) formam o mínimo viável; Tributação editável (5%), NF-e/Multi-UF (5%) e CC-e/Pacote Contador (5%).

| ID | Capacidade | Peso | F (20%) | I (35%) | J (15%) | T (15%) | H (15%) | Nota | Maturidade | Trabalho Restante |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| `B10.1` | Cadastro fiscal, preflight & watcher de referências | 15% | 100 | 85 | 75 | 95 | 50 | **82.75%** | Implementada e integrada | Expandir preflight além de BR-CE. |
| `B10.2` | Cofre cifrado A1 / CSC | 15% | 100 | 95 | 85 | 95 | 50 | **87.75%** | Implementada e integrada | Validar uso do certificado A1 em transmissão real. |
| `B10.3` | Tributação editável por produto (NCM/CFOP/CSOSN) | 5% | 85 | 35 | 25 | 75 | 0 | **44.25%** | Parcialmente implementada | Implementar edição de NCM/CFOP/CSOSN/alíquotas e regra para adicionais/combos. |
| `B10.4` | Núcleo de documento & numeração atômica (FiscalSequence) | 15% | 100 | 85 | 15 | 95 | 0 | **66.25%** | Parcialmente implementada | Conectar create_preflighted_fiscal_document às rotas de venda/fechamento. |
| `B10.5` | Contrato de provedor & provedores reais SEFAZ | 15% | 100 | 0 | 0 | 75 | 0 | **31.25%** | Bloqueada por dependência externa ou física | Implementar adapter real de provedor fiscal ou XMLDSig/SOAP SEFAZ. |
| `B10.6` | Emissão NFC-e (modelo 65) & DANFE NFC-e | 15% | 50 | 0 | 0 | 0 | 0 | **10.00%** | Fundação existente | Geração XML/QR Code NFC-e, transmissão e impressão DANFE. |
| `B10.7` | NF-e (modelo 55) & Multi-UF | 5% | 25 | 0 | 0 | 0 | 0 | **5.00%** | Fundação existente | Remover trava de modelo 65/CE e implementar NF-e modelo 55. |
| `B10.8` | Cancelamento, Inutilização & Contingência offline | 10% | 50 | 0 | 0 | 0 | 0 | **10.00%** | Fundação existente | Implementar cancelamento/inutilização e fila de contingência offline. |
| `B10.9` | Eventos recebidos, CC-e, XML & Pacote Contador | 5% | 0 | 0 | 0 | 0 | 0 | **0.00%** | Não identificada | Implementar download de lote XML e carta de correção. |

#### B11 — Escalabilidade contínua (**75.78%**)
*Justificativa de pesos:* Eficiência 1-10 lojas (25%), Benchmarks PG17 (20%) e FinOps/Gatilhos (20%) sustentam o estágio atual; Capacidade 100 lojas RTT=25ms (25%) e Colocalização/Pooler (10%) definem o horizonte de escala.

| ID | Capacidade | Peso | F (20%) | I (35%) | J (15%) | T (15%) | H (15%) | Nota | Maturidade | Trabalho Restante |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| `B11.1` | Eficiência Base (1–10 Lojas Compartilhadas) | 25% | 100 | 95 | 95 | 95 | 85 | **94.50%** | Publicada | Manter. |
| `B11.2` | Benchmarks Reproduzíveis PG17 (1/10/100) | 20% | 100 | 95 | 85 | 95 | 75 | **91.50%** | Implementada e integrada | Automatizar comparação entre releases. |
| `B11.3` | FinOps & Matriz de Gatilhos Objetivos | 20% | 95 | 90 | 80 | 80 | 65 | **84.25%** | Implementada e integrada | Monitorar gatilhos reais com crescimento de clientes. |
| `B11.4` | Capacidade 100 Lojas em RTT=25ms | 25% | 80 | 55 | 50 | 70 | 25 | **57.00%** | Parcialmente implementada | Eliminar espera p95 > 500ms e regressão de p50 antes de certificar 100 lojas. |
| `B11.5` | Colocalização / Transaction Pooler & Storage | 10% | 65 | 20 | 20 | 30 | 0 | **27.50%** | Fundação existente | Migrar PDFs BLOB para Storage e aprovar colocalização/Supavisor quando gatilho disparar. |

#### B12 — Continuidade operacional (**56.81%**)
*Justificativa de pesos:* Outbox server-side (25%), Journals de impressão (20%), Recuperação mobile (15%) e Shell/Cache Entregador (10%) sustentam a resiliência conectada; Offline real de mutações (20%) e Simulação de queda total (10%) refletem o limite atual.

| ID | Capacidade | Peso | F (20%) | I (35%) | J (15%) | T (15%) | H (15%) | Nota | Maturidade | Trabalho Restante |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| `B12.1` | Outbox Transacional Server-Side & Retry/Replay | 25% | 95 | 90 | 85 | 90 | 75 | **88.00%** | Publicada | Manter. |
| `B12.2` | Resiliência de Impressão (Journals Locais) | 20% | 90 | 85 | 80 | 85 | 45 | **79.25%** | Implementada e integrada | Homologar recuperação pós-queda de energia/rede em impressora real. |
| `B12.3` | Recuperação de Rede Mobile (pageshow/online) | 15% | 85 | 80 | 80 | 75 | 40 | **74.25%** | Implementada e integrada | Validar sob queda real de 4G/Wi-Fi. |
| `B12.4` | Shell PWA & Cache Cifrado Read-Only (Entregador) | 10% | 80 | 75 | 70 | 75 | 35 | **69.25%** | Implementada e integrada | Validar em campo no PWA instalado. |
| `B12.5` | Operação Offline Real (Mutações PDV/Salão/Sync) | 20% | 10 | 0 | 0 | 0 | 0 | **2.00%** | Não identificada | Projetar e implementar fila offline idempotente e resolução de conflitos. |
| `B12.6` | Simulação Formal de Queda Total & Campo | 10% | 25 | 0 | 0 | 0 | 0 | **5.00%** | Fundação existente | Executar bateria controlada de queda de internet/energia em campo. |

#### B13 — Implantação, suporte e sucesso do cliente (**77.74%**)
*Justificativa de pesos:* Onboarding autônomo (25%), Importação autorizada (20%), Ajuda/Diagnóstico (20%), Suporte Super Admin/Deep Links (15%) e Presets/1º pedido (15%) formam a operação; Treinamento/Changelog/Sugestões (5%).

| ID | Capacidade | Peso | F (20%) | I (35%) | J (15%) | T (15%) | H (15%) | Nota | Maturidade | Trabalho Restante |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| `B13.1` | Onboarding Autônomo & Provisioning | 25% | 100 | 90 | 90 | 90 | 75 | **89.75%** | Publicada | Medir taxa de conclusão até 1º pedido em produção. |
| `B13.2` | Presets de Segmento & 1º Pedido | 15% | 95 | 80 | 85 | 85 | 60 | **81.50%** | Publicada | Expandir presets (ex.: cafeteria, padaria). |
| `B13.3` | Importação Autorizada (Prévia / De-Para / Rollback) | 20% | 80 | 55 | 65 | 75 | 40 | **62.25%** | Parcialmente implementada | Reduzir transcrição manual de PDF/foto e incluir importação de modificadores + rollback. |
| `B13.4` | Ajuda Contextual & Autodiagnóstico | 20% | 95 | 90 | 85 | 90 | 65 | **86.50%** | Publicada | Validar uso contínuo pelos restaurantes. |
| `B13.5` | Suporte Super Admin & Deep Links (?go=) | 15% | 95 | 85 | 85 | 80 | 55 | **81.75%** | Publicada | Validar deep links em WhatsApp/Android/iOS reais. |
| `B13.6` | Treinamento, Novidades & Sugestões | 5% | 30 | 20 | 25 | 20 | 10 | **21.25%** | Fundação existente | Criar trilhas curtas de treinamento in-app e painel de novidades. |

#### B14 — Conformidade jurídica e governança (**76.08%**)
*Justificativa de pesos:* Pacote Legal v3.8 (25%), Transição PF->PJ/v3.9 (15%), Controles de ativação (20%) e LGPD/ROPA (20%) sustentam a operação; Obrigações próprias KÔMA (15%) e NFS-e SaaS (5%).

| ID | Capacidade | Peso | F (20%) | I (35%) | J (15%) | T (15%) | H (15%) | Nota | Maturidade | Trabalho Restante |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| `B14.1` | Pacote Legal Vigente (v3.8) & Congelamento Histórico | 25% | 100 | 95 | 95 | 95 | 90 | **95.25%** | Homologada | Manter versões congeladas intactas. |
| `B14.2` | Governança Transição PF→PJ & Candidato v3.9 | 15% | 95 | 90 | 80 | 90 | 55 | **84.25%** | Implementada e integrada | Ativar v3.9 somente após fechamento fiscal/Asaas PJ. |
| `B14.3` | Controles de Ativação SaaS (Billing/Trial/Allowlist) | 20% | 95 | 90 | 85 | 90 | 65 | **86.50%** | Publicada | Manter guardrails de allowlist. |
| `B14.4` | LGPD, ROPA, Retenção & Central de Direitos | 20% | 85 | 75 | 70 | 75 | 45 | **71.75%** | Parcialmente implementada | Automatizar exportação de titular e formalizar DPAs internacionais Railway/Supabase. |
| `B14.5` | Obrigações Próprias KÔMA (Simples/CNPJ/Asaas PJ) | 15% | 70 | 45 | 30 | 40 | 25 | **44.00%** | Parcialmente implementada | Aguardar deferimento Simples Nacional e validar Pix PJ no Asaas. |
| `B14.6` | NFS-e SaaS (Faturamento KÔMA) | 5% | 60 | 25 | 20 | 25 | 0 | **27.50%** | Fundação existente | Integrar emissão automática de NFS-e sobre mensalidades SaaS. |

#### B15 — Redes, franquias e marcas (Candidato) (**16.18%**)
*Justificativa de pesos:* Vínculo multiloja atual (20%) reflete multistore.py já existente; Catálogo matriz (30%), Compras/Estoque/DRE consolidados (30%) e Governança/Batch (20%) representam o produto comercial de redes.

| ID | Capacidade | Peso | F (20%) | I (35%) | J (15%) | T (15%) | H (15%) | Nota | Maturidade | Trabalho Restante |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| `B15.1` | Vínculo Multiloja & Troca Segura de Unidade | 20% | 85 | 70 | 60 | 85 | 30 | **67.75%** | Implementada e integrada | Liberar UX de troca de unidade fora do Super Admin quando aprovado. |
| `B15.2` | Catálogo Matriz, Exceções Locais & Publicação Versionada | 30% | 15 | 0 | 0 | 5 | 0 | **3.75%** | Não identificada | Modelar herança de catálogo matriz->unidade com override de preço/disponibilidade. |
| `B15.3` | Compras, Estoque & DRE Consolidados de Rede | 30% | 15 | 0 | 0 | 0 | 0 | **3.00%** | Não identificada | Construir agregação read-only multi-tenant controlada por permissão de rede. |
| `B15.4` | Governança Franqueadora & Onboarding em Lote | 20% | 15 | 0 | 0 | 0 | 0 | **3.00%** | Não identificada | Definir papéis de franqueador e importação em lote de unidades. |

#### B16 — API, integrações e parceiros (Candidato) (**20.38%**)
*Justificativa de pesos:* Auth com escopos/rotação (25%) e Webhooks Outbound/Outbox (25%) aproveitam fundações internas; API REST versionada externa (30%) e Portal/Sandbox/Parceiros (20%).

| ID | Capacidade | Peso | F (20%) | I (35%) | J (15%) | T (15%) | H (15%) | Nota | Maturidade | Trabalho Restante |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| `B16.1` | Auth Escopada, Rotação & Revogação | 25% | 75 | 55 | 25 | 80 | 20 | **53.00%** | Parcialmente implementada | Estender de tokens internos de agente para OAuth/API keys por tenant/parceiro com quotas. |
| `B16.2` | API REST Externa Versionada (Catálogo/Pedidos) | 30% | 25 | 5 | 0 | 10 | 0 | **8.25%** | Fundação existente | Expor endpoints públicos versionados v1 sobre OrderApplicationService e catálogo. |
| `B16.3` | Webhooks Outbound Assinados, Retries & Replay | 25% | 45 | 10 | 10 | 20 | 0 | **17.00%** | Fundação existente | Permitir assinaturas de webhook por parceiro com assinatura HMAC e replay. |
| `B16.4` | Portal Developer, Sandbox & Conectores ERP | 20% | 10 | 0 | 0 | 0 | 0 | **2.00%** | Não identificada | Publicar portal OpenAPI, sandbox isolado e conectores contábeis/ERP. |

#### B17 — Inteligência operacional e automação (Candidato) (**3.80%**)
*Justificativa de pesos:* Produto voltado ao restaurante: Resumo/Anomalias/Previsão (40%), Assistente de Cardápio (30%) e Automação com Preview/Aprovação (30%). Ferramentas MCP internas pertencem a B0/B13.

| ID | Capacidade | Peso | F (20%) | I (35%) | J (15%) | T (15%) | H (15%) | Nota | Maturidade | Trabalho Restante |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| `B17.1` | Resumo do Turno, Anomalias & Previsão de Demanda | 40% | 25 | 0 | 0 | 0 | 0 | **5.00%** | Fundação existente | Implementar resumo automático de turno, detecção de anomalias e backtest de demanda. |
| `B17.2` | Assistente de Cardápio & Precificação (IA) | 30% | 15 | 0 | 0 | 0 | 0 | **3.00%** | Não identificada | Construir assistente com preview e aprovação humana sobre CMV real. |
| `B17.3` | Automação Configurável (Preview/Aprovação/Trilha) | 30% | 15 | 0 | 0 | 0 | 0 | **3.00%** | Não identificada | Criar motor de regras configuráveis com limites e aprovação obrigatória. |

#### B18 — Autoatendimento e terminais (Candidato) (**24.00%**)
*Justificativa de pesos:* Totem (20%), Tablet de mesa (15%), Pagamento+Pedido no mesmo motor (20%) e Gestão de terminais (15%) concentram o produto; Pareamento/Reset (10%), A11y dedicada (10%) e Contingência de terminal (10%).

| ID | Capacidade | Peso | F (20%) | I (35%) | J (15%) | T (15%) | H (15%) | Nota | Maturidade | Trabalho Restante |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| `B18.1` | Totem de Autoatendimento (Fluxo Consumidor) | 20% | 35 | 5 | 0 | 0 | 0 | **8.75%** | Fundação existente | Construir interface de totem (modalidade, upsell, senha) sobre o catálogo V2. |
| `B18.2` | Tablet de Mesa / Comanda | 15% | 25 | 0 | 0 | 0 | 0 | **5.00%** | Fundação existente | Criar modo tablet de mesa com pedido contínuo e chamada de garçom/conta. |
| `B18.3` | Pareamento Mesa/Comanda, Sessão Isolada & Reset | 10% | 10 | 0 | 0 | 0 | 0 | **2.00%** | Não identificada | Implementar token de terminal, timeout de inatividade e limpeza de sessão. |
| `B18.4` | Acessibilidade Dedicada de Totem/Tablet | 10% | 15 | 0 | 0 | 0 | 0 | **3.00%** | Não identificada | Adaptar modo quiosque com alvos táteis ampliados e leitura acessível. |
| `B18.5` | Pagamento + Pedido no Mesmo Motor (Totem/SmartPOS) | 20% | 70 | 45 | 30 | 60 | 0 | **43.25%** | Bloqueada por dependência externa ou física | Homologar SmartPOS físico e integrar pagamento presencial no fluxo Totem. |
| `B18.6` | Contingência de Terminal (Falha/Retomada) | 10% | 50 | 35 | 20 | 50 | 0 | **32.75%** | Parcialmente implementada | Estender recuperação de sessão interrompida para Totem/Tablet web. |
| `B18.7` | Gestão de Terminais (ManagedDevice, Comandos Remotos) | 15% | 85 | 60 | 50 | 75 | 25 | **60.50%** | Parcialmente implementada | Separar web_kiosk (Caixa/Web) de terminais de consumidor e adicionar lock de quiosque. |

### N.3 — Mapa de Reaproveitamento e Dependências Sistêmicas

- **Motor único de pedidos (`OrderApplicationService` + `OrderPricingService`):** já aceita `OrderChannel.KIOSK`, `OrderChannel.IFOOD` e `meio_a_meio`, reduzindo em ~60% o esforço para B18 (Totem/Tablet), B16 (API externa v1) e novos modelos de venda (peso/rodízio).
- **SmartPOS PlugPag (`smartpos_models.py` + `PaymentProvider` + `TerminalCoordinator.kt`):** fornece 85–90% da modelagem de intenção/idempotência/timeout reaproveitável para **B5.8 TEF** (cujo código específico de SiTef/PayGo/Pinpad hoje é `0%`, atingindo `21,00%` apenas pelas fundações reutilizáveis).
- **Outbox & Inbox Duráveis (`IntegrationOutbox`, `SKIP LOCKED`, `PrintJournal`):** aceleram B7 (iFood/outros marketplaces), B16 (webhooks outbound de parceiros) e B12 (resiliência).
- **B8 Histórico (`ItemCustoSnapshot` + FEFO):** já alimenta `b8_reports.py`; unificá-lo em `menu_intelligence.py` desbloqueia CMV teórico vs. real e margem por canal sem novo motor.
- **Gargalos de maior efeito sistêmico:** (1) Destravar o piloto comercial do iFood, conforme o [estado vigente do B7](#b7--integrações-oficiais-com-marketplaces-foco-principal-ifood); (2) Otimizar `create_order` para `<20` SQLs (desbloqueia B2.5 e B11.4 100 lojas `RTT=25ms`); (3) Homologação física `print-agent`/`print-android` + SmartPOS (desbloqueia B4.11, B5.7, B12.2 e B18.5); (4) Primeiro provedor fiscal real (desbloqueia B10 e venda comercial completa).

### N.4 — Divergências Documentação vs. Código (16/12/2026)

1. **B7 (iFood):** divergência histórica entre score v2.0 e código integrado reconciliada no [estado vigente do B7](#b7--integrações-oficiais-com-marketplaces-foco-principal-ifood). Scores históricos não foram recalculados.
2. **B8 (CMV/Margem):** `menu_intelligence.py` ainda usa custo médio atual sem modificadores, e não existe comparativo `CMV teórico vs. real` nem margem por canal em `b8_reports.py`.
3. **B9 (Reversão de benefícios):** `registrar_movimento_fidelidade` aceita apenas `ACUMULO` e `RESGATE`; não há estorno automático de pontos/cashback/cupom ao cancelar pedido.
4. **B18 (`web_kiosk`):** `ManagedDevice.device_type == 'web_kiosk'` representa o **Caixa / Web** do operador na UI, não um totem de autoatendimento.
5. **B12 (Offline):** `courier-sw.js` e `courierSnapshotCache.ts` cobrem apenas shell e leitura cifrada do Entregador; **0%** de fila offline para mutações de PDV/Garçom.

### N.5 — Roadmap Priorizado

- **Ganhos rápidos (1–2 sprints):** (1) Preparar a operação supervisionada do B7 conforme o [estado vigente](#b7--integrações-oficiais-com-marketplaces-foco-principal-ifood) e fechar conciliação de taxa/estorno PagBank (`B5.3`); (2) Unificar `menu_intelligence.py` com `ItemCustoSnapshot` + exportação CSV/OFX no B8 (`B8.6`, `B8.9`); (3) Reversão de pontos/cupom no cancelamento (`B9.4`); (4) Revogação imediata de WebSocket aberto (`B1.2`); (5) Limpeza FinOps Railway (`B0.4`).
- **Trabalhos estruturais:** (1) Reduzir `create_order` para `<20` SQLs (`B2.5` → `B11.4`); (2) `CardapioTurno` + preços programados (`B3.8`, `B3.9`); (3) Conciliação de taxas/recebíveis de adquirentes (`B5.9`); (4) Modelos por peso/rodízio sobre o motor único (`B3.17`, `B3.18`); (5) Arquitetura de fila offline PDV/Garçom (`B12.5`).
- **Bloqueios externos / físicos:** (1) Homologação física de impressão 58/80mm e campo Wi-Fi/4G (`B4.11`, `B12.2`); (2) Credenciais comerciais e autorização da loja piloto iFood (`B7.1`); (3) Provedor fiscal SEFAZ + piloto NFC-e (`B10.5`, `B10.6`); (4) Homologação física SmartPOS PlugPag (`B5.7`); (5) Deferimento Simples Nacional + validação PJ Asaas para Legal 3.9 (`B14.5`, `B14.2`).

### Complementos e disponibilidade diária — QA sintético de 17/12/2026

Base final `89abdb14`, com #1901. Revisar em sequência [atribuição #1902](https://github.com/Georlan/sistema-gourmet-bistro/pull/1902), [duplicidade #1903](https://github.com/Georlan/sistema-gourmet-bistro/pull/1903) e [produto e dia #1904](https://github.com/Georlan/sistema-gourmet-bistro/pull/1904). Sem aprovação de produção. Não altera pontuações.

| Operação | Antes | Depois |
| --- | --- | --- |
| Criar em Cadastros | Novo Grupo → nome e opções → Criar | Mesmo caminho. Se houver sugestão, revisar antes de confirmar. |
| Atribuir um produto em Cadastros da marmitaria | Editar → Limites e produtos vinculados → marcar → atualizar | Atribuir a produtos → marcar → confirmar. Quatro cliques passam a três, sem contar busca ou rolagem. |
| Reutilizar no editor comum | Adicionais → marcar → salvar. Gerenciar fechava o editor. | Mesmos três cliques. Usar grupo existente foca a busca opcional. A prévia mostra inclusões e remoções. |
| Topo até o nome do primeiro grupo, em px | 360 / 390 / 1366 de largura → 478 / 430 / 322 | 312 / 297 / 260, nos dois temas. Mesma loja sintética, grupo Recheios. |

**O que muda por operação.** Grupo reúne opções. O vínculo aplica o grupo ao produto. Desmarcar remove apenas o vínculo direto. Em `catalog_addons.py`, família e categoria transmitem grupos aos produtos, exceto tamanhos de marmita. Uma variação tem ID vendável próprio. O PUT de `modificadores.py` também sincroniza regras, opções e categorias. O PATCH de produtos faz o lote em uma transação, confere loja, permissão e vínculos anteriores e protege limites individuais. Em grupos antigos, preservar a política de validação existente. Novos grupos comuns ativam a validação no pedido.

- Geral e açaí usam limites, escolhas incluídas e extras com preço. Para cobrar extras além de três incluídos, use outro grupo pago. Não há faixa progressiva automática neste recorte.
- Marmitas preservam limites e repetição por tamanho em Produtos. Cuscuz P e G são itens vendáveis com preço próprio. Pizzas mantêm o cálculo de meio a meio por média ou maior valor.
- Cardápio do dia continua no perfil marmitaria. A seleção local é comparada à disponibilidade salva. Revisar e salvar envia somente opções alteradas com o estado anterior. A alteração vale imediatamente nos canais vinculados. Em Produtos, selecionar o turno não publica. Gerenciar confirma o conjunto publicado com controle de concorrência. Para preparar outro dia, use um cardápio fora do ar e evite alterar opções compartilhadas. Falta agendamento de ponta a ponta com data, fuso, execução, cancelamento e recuperação de conflito. Não há rascunho diário persistente por data.

**Evidência.** O comando `npm run focus:check` passou com TypeScript, unitários, build, 52 testes de backend e 18 cenários Playwright. Chromium com APIs simuladas, SQLite isolado com serviço de pedidos real. Em `catalog-assign`, `cuscuz-channels` e `marmitaria-daily-menu`, 18/18 em 360, 390 e 1366 px. Cancelamento devolveu foco, falha manteve a seleção e clique repetido não duplicou a escrita. Em `catalog-onda1-ux` e `catalog-unassigned-product-reuse`, 9/9 nas mesmas larguras com falha e nova tentativa no editor. Regras de teste de um a três recheios incluídos, finalização opcional única. Caixa G com molho R$ 17, digital P com molho R$ 12. Motor POS e WEB_CARDAPIO rejeitou zero e quatro recheios e duas finalizações. P simples R$ 10, G com vinagrete R$ 15. Lojas sintéticas 91 e 92 comprovam isolamento e vínculo de uma só variação. Comparação local de 1.000 grupos × 10 opções em 6,9–16,1 ms em quatro execuções, sem acesso por cartão. Resultados das baterias se sobrepõem.

**Açaí.** Em seis testes de abertura fria com respostas em ordens opostas e uma falha 503, Novo Grupo permaneceu desabilitado até a recuperação. A abertura incluindo nova tentativa levou de 2629 a 6192 ms no Vite local com um executor. A primeira rodada concorrente excedeu 5 s antes das requisições. O resultado não mede latência de produção.

**Antes de integrar.** Revalidar os checks de cada PR contra a base final e obter revisão e aprovação do proprietário. Pendentes aparelho físico e jornada completa de venda de açaí em loja de QA. Não houve teste em loja real.

### Complementos — revisão de densidade e atalhos (17/12/2026)

Base #1905, `9d255e92`. Cardápio do dia agora usa grade uniforme, todos os grupos ou filtro horizontal por grupo, duas colunas em 360/390 px e quatro em 1366 px no QA de 53 opções. A busca e disponibilidade mantêm a ordem estável durante o rascunho. A edição e atribuição do grupo selecionado usam o cadastro completo, nunca somente as opções visíveis. Marcar/pausar em lote afeta apenas as opções visíveis e exige revisão antes de salvar. Adicionais automáticos acompanham a origem; preço e regra continuam editáveis no grupo.

Cadastros usa grade compacta de grupos e filtros por incluído, com acréscimo ou sem vínculo. Nome abre editor; atribuição não exige editar regras. O editor oferece associação de produtos logo após o nome (seleção visível respeita a pesquisa) e entrada compacta de opção/preço. Categorias e regras menos usadas ficam sob demanda. Sem novo motor ou mudança de dados/API; preserva Produtos #1905, IDs, validação de pedidos, opções herdadas, concorrência e histórico. Sem agendamento novo.

QA Chromium: cenário de 53 opções, editor sem rolagem horizontal, busca filtrada sem perder opções ao editar, cancelamento volta foco, regras de Cuscuz P/G no Caixa e digital, duplicidade, falha de salvamento e reenvio. Perfis geral, marmitaria, pizzaria, açaí e churrasco; não acessou loja real. Pendente validação do proprietário em produção e aparelho físico.
