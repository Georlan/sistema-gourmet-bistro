# Manutenção Assistida por IA, Pontos de Entrada e Contrato Conversacional Seguro — KÔMA

> **Objetivo:** documentar o inventário real das ferramentas, skills, MCPs e CLIs do repositório e formalizar o contrato executável **Prévia → Confirmação → Aplicação** para operações assistidas por IA com zero custo adicional, zero API paralela e proteção integral de produção e do **Tenant ID 6**.
> **Escopo:** referência canônica complementar ao [`agent-operations-guide.md`](./agent-operations-guide.md) e ao [`ai-investigation-protocol.md`](./support/ai-investigation-protocol.md). Para colar direto em uma conversa com sua IA externa, use o resumo de 1 página em [`ai-quick-card.md`](./ai-quick-card.md).

---

## 1. Inventário Real de Conectores, Skills, MCPs e CLIs

### 1.1 Skills e roteadores no repositório
- **Roteador único do repositório:** `AGENTS.md` (referenciado por `.agents/AGENTS.md`).
- **Skill local versionada:** `.agents/skills/koma-fast-support/SKILL.md` (protocolo `FAST` / `STANDARD` / `CRITICAL` / `INCIDENT`, uso de `ops:locate`, `ops:preflight`, `focus:check` e `production-smoke.mjs`).

### 1.2 Servidor MCP oficial do KÔMA (`backend/app/mcp_*.py`)
- **O que suporta:** **21 ferramentas estritamente `read_only=True`** (`CORE_TOOL_SPECS` em `backend/app/mcp_catalog.py`), executadas em transação `SET LOCAL TRANSACTION READ ONLY`, com RBAC por perfil (`founder`, `engineering`, `support`, `onboarding`, `commercial`, `marketing`, `automation` em `backend/app/mcp_profiles.py`), envelopes `veracity` (`backend/app/mcp_veracity.py`), OAuth 2.1 + PKCE S256 (`integrations/mcp-oauth` + escopo `mcp:ops:read`) e zero PII.
- **O que NÃO suporta:** **nenhuma escrita ou mutação**. Mesmo `ops_preview_restaurant_provisioning` apenas simula parser e disponibilidade de subdomínio em modo leitura. Toda aplicação real continua exclusiva dos endpoints HTTP autenticados e auditáveis da API ou de PRs no GitHub.

### 1.3 CLIs e conectores no ambiente de execução
| Ferramenta / Conector | Estado verificado | Escopo real suportado | Restrição operacional |
|---|---|---|---|
| `gh` CLI | Instalado e autenticado | Leitura/criação/status/checks de PRs (`base main`) | Nunca fazer push direto ou bypass de ruleset |
| `railway` CLI | Instalado e autenticado | Logs (`ops:trace`, `ops:triage`, `ops:backup`, `ops:doctor --deep`) e status | Somente leitura para diagnóstico |
| `node` / `npm` (`v24.18.0`) | Instalado com `tsx` e TypeScript | `focus:check`, `test:unit`, `lint`, `build`, scripts `ops:*` e `smoke:prod` | Worktrees compartilhados podem exigir symlink de `node_modules` |
| `rg` / `git` | Instalados | `ops:locate`, trabalho em branch/worktree isolada | Preservar `/home/testuser/Koma_LOCAL` intacto |
| `docker` | Instalado | Suítes PG17 em CI/local quando necessário | Não deixar containers ativos após o teste |
| `codex` / `gemini` CLIs | Instalados | Executor `ops:investigate --mode codex-readonly` (sandbox read-only) | Nunca aplicar escrita autônoma em produção |
| `python3` | Instalado (`/usr/bin/python3`) | Compilação sintática (`compileall`) | `pytest` e `.venv` podem estar ausentes em worktrees compartilhados sem setup Python |
| `wrangler` / `supabase` CLIs | Ausentes no PATH padrão | — | Deploy Cloudflare e migrations seguem CI / GitHub Actions |

---

## 2. Pontos de Entrada, Scripts de Smoke e Rastreabilidade

Para evitar duplicação de URLs, divergência de comparação de SHA e scripts dispersos sem descoberta, a base compartilhada vive em [`scripts/lib/ops-contract.mjs`](../../scripts/lib/ops-contract.mjs) e o catálogo + despachante unificado vive em [`scripts/ops-index.mjs`](../../scripts/ops-index.mjs) (`node scripts/ops-index.mjs` / `--json` / `find <intenção>` / `describe <id>` / `run <id>`), preservando `package.json` inalterado para manter o PR desacoplado de auditoria de dependências.

### 2.1 Mapa unificado de comandos (`npm run ...` e `node scripts/ops-index.mjs run ...`)

Comece por `node scripts/ops-index.mjs find "cadastrar foto do cardápio"` (ou `"configurar atendimento presencial"`, `"erro crítico"`). A resposta JSON lista caminhos explícitos, permissões, parâmetros, prévia, aplicação, releitura e limites de repetição. `describe <id>` retorna o contrato selecionado; `find` nunca autoriza nem executa a operação. O MCP continua read-only e somente os endpoints autenticados podem escrever. `--verify` verifica a coerência local do inventário, não conexão, licença ou autorização de um usuário.
| ID / Comando canônico | Script | Modo | Uso principal e contrato de CI |
|---|---|---|---|
| `node scripts/ops-index.mjs` (`ops:help`) | `scripts/ops-index.mjs` | `read-only` | Lista todos os pontos de entrada, nível de segurança e pré-requisitos (`--json`, `--verify`, `run <id>`). |
| `npm run ops:locate -- "<relato>"` | `scripts/ops-locate.mjs` | `read-only` | Localiza arquivos frontend/backend, rotas FastAPI e testes em ~60–90 ms. |
| `npm run ops:preflight` | `scripts/support-preflight.mjs` | `preview-and-apply` | Coleta baseline, cria/limpa worktree `/tmp/koma-fix-<escopo>`, abre PR (`--ship`) e vigia deploy (`--watch-deploy`). |
| `npm run focus:check` | `scripts/focus-check.mjs` | `read-only` | Seleciona e roda somente `lint`/`test:unit`/`build`/`pytest`/`--e2e` pertinentes ao diff (`quality-gate.yml`). |
| `node scripts/production-smoke.mjs` (`run smoke:prod`) | `scripts/production-smoke.mjs` | `read-only` | Smoke não destrutivo (`GET`/`OPTIONS`) de `/health/*`, readiness jurídica, assets hashed, 404 real e CORS (`--json` emite trace). Preserva `production-smoke.yml` e `production-deploy-gate.yml`. |
| `npm run ops:doctor` | `scripts/ops-doctor.mjs` | `read-only` | Diagnóstico consolidado de frontend, `/health/ready`, `db_pool`, WebSocket, smoke e backup (`--deep` inclui logs Railway). |
| `npm run ops:triage` | `scripts/ops-triage.mjs` | `read-only` | Triagem estruturada `schema 1.0` com encapsulamento `{ untrusted: true }` e comparação de SHA por prefixo (`shaMatches`). |
| `npm run ops:trace -- <codigo>` | `scripts/ops-trace.mjs` | `read-only` | Consulta logs estruturados Railway por `support_code` ou `request_id`. |
| `npm run ops:investigate` | `scripts/ops-agent-run.mjs` | Leitura por padrão | Executa investigação sobre pacote de triagem (`dry-run`, `simulated` ou `codex-readonly`); a opção explícita `--publish-result` grava resultado de investigação e não é recuperação autônoma. |
| `npm run ops:memory:promote` | `scripts/ops-memory-promote.mjs` | `preview-and-apply` | Promove padrão resolvido sem PII/segredos para `docs/operations/incident-memory/index.json` (`--dry-run` primeiro). |
| `node scripts/ops-index.mjs run ops:backup` | `scripts/check-backup-freshness.mjs` | `read-only` | Confere frescor/integridade do backup Postgres S3 (`backup-freshness-monitor.yml`). |
| `node scripts/ops-index.mjs run ops:mcp:soak` | `scripts/mcp-continuity-soak.mjs` | `read-only` | Verifica metadata OAuth/MCP e desafio `401` sem injetar keep-alive artificial. |
| `npm run ops:onboarding` | `scripts/ops-onboarding.mjs` | `preview-and-apply` | Prévia local por padrão; `--dry-run --plan-file PATH` lê estado autenticado e grava plano privado; `--apply --plan-file PATH --fingerprint SHA --confirm CONFIRMAR` aplica após autorização e relê o estado. QA bloqueado nos IDs 1/6. |
| `node scripts/ops-index.mjs run ops:provision` | `scripts/koma-provision.mjs` | `preview-and-apply` | Provisionamento expresso idempotente (`--dry-run` → `--apply`). |
| `node scripts/ops-index.mjs run ops:deprovision` | `scripts/koma-deprovision.mjs` | `preview-and-apply` | Desligamento ou `qa_purge` auditado (`--dry-run` → `--execute` com `--fingerprint` → `--verify`). |
| `npm run capacity:smoke` | `scripts/capacity-smoke.mjs` | `isolated-qa-only` | Carga GET somente em homologação (`assertNonProductionTarget` bloqueia produção). |
| `npm run capacity:five-tenants` | `scripts/capacity-five-tenants.mjs` | `isolated-qa-only` | Gate multi-tenant isolado exclusivamente em homologação. |

Para abrir QA autorizado via `ops:onboarding`, repita os mesmos argumentos no apply, com o plano autenticado de validade curta e a fingerprint retornada. A prévia offline não é aplicável. A janela não inicia trial. O convite contratual é operação comercial independente, com liberação automática desativada por padrão. O CLI consome a tentativa local uma vez, inclusive em timeout; as rotas de QA/convite existentes não oferecem um protocolo de idempotência global para convite. Portanto não reenviar automaticamente nem coordenar duas sessões para a mesma loja, e não usar nova prévia para contornar resultado incerto. A UI administrativa manual permanece disponível para tratar a situação. Para provisionar, preserve o briefing e a chave de idempotência canônica; confirmação/fingerprint do agente não substituem o contrato do servidor.

### 2.2 Padrão de rastreabilidade (`ops-trace` `1.0`)
- Toda verificação automatizada pode emitir o envelope `createOpsTrace` (`schema_version: "1.0"`, `trace_id`, `command`, `mode`, `target_env`, `actor`, `tenant_id`, `started_at`, `finished_at`, `duration_ms`, `ok`, `steps[]`, `artifacts`).
- Todo texto gravado no envelope passa por `redactSensitiveText` (remoção de e-mails, tokens `Bearer`, chaves `ghp_`/`gho_`/`sk_live`/`pk_live`, URLs `postgres://`, CPF e CNPJ).
- Resumo compacto em linha única para logs de terminal:
  `[ops-trace] id=<trace_id> cmd=<command> mode=<read|preview|apply> env=<env> ok=<true|false> duration_ms=<ms>`

---

## 3. Contrato Canônico: Prévia → Confirmação → Aplicação

Qualquer futura operação conversacional ou assistida por IA no KÔMA (ajuste de catálogo, configuração de loja, janela QA, convite contratual, provisionamento ou desligamento) **deve** obedecer às 3 etapas abaixo usando as rotas canônicas já existentes — sem criar API paralela de escrita via IA nem chave administrativa universal:

### Etapa 1 — Prévia (`preview`, somente leitura)
- **Entrada:** intenção estruturada do operador/lojista + identificação explícita do alvo (`target_env`, `tenant_id`, `actor`).
- **Execução (`createPreviewPlan`):**
  1. Resolver identidade atual via leitura (MCP read-only ou `GET`/endpoint `--dry-run`).
  2. Aplicar travas obrigatórias antes de propor confirmação:
     - **Tenants IDs 1 e 6:** bloqueados para mutações sintéticas, QA ou testes (`blocked_reasons` não vazio).
     - **Risco `high` ou `critical`:** exige `idempotency_key` estável antes de avançar.
     - **Dados ambíguos ou pendentes** (ex.: preço não confirmado no cardápio): mantidos explicitamente fora da aplicação automática ou sinalizados em `blocked_reasons`.
  3. Gerar resumo humano legível (`summary`), lista explícita de alterações (`changes`), `risk_level`, validade temporal (`expires_at`) e `fingerprint` SHA-256 canônico sobre ação, parâmetros, alvo, risco, bloqueios e validade. O plano CLI `1.1` inclui também hash do payload anterior à redação para não confundir entradas distintas mascaradas; não é token de autorização do servidor.
- **Saída obrigatória:** `stage: "preview"`, `ready_to_confirm: true | false`, `fingerprint`, `blocked_reasons`.

### Etapa 2 — Confirmação (`confirm`, vinculada ao `fingerprint`)
- **Execução (`confirmPreviewPlan`):**
  1. Recusar se `stage !== "preview"` ou se `blocked_reasons.length > 0`.
  2. Recusar validade inválida ou prévia expirada (`now >= expires_at`) — exige nova prévia atualizada.
  3. Recusar se `expectedFingerprint !== plan.fingerprint` (**proteção contra drift**: qualquer mudança de preço, item, loja ou parâmetro invalida a confirmação anterior).
  4. Exigir confirmação explícita (`confirmationPhrase`) do operador humano/autenticado antes de habilitar aplicação.
- **Saída obrigatória:** `stage: "confirmed"`, `confirmed_by`, `confirmed_at`.

### Etapa 3 — Aplicação (`apply`, idempotente e verificável)
- **Execução (`executeConfirmedPlan`):**
  1. Recusar qualquer tentativa de execução sem `stage === "confirmed"`, com bloqueios ou após expiração.
  2. Executar exclusivamente contra o endpoint canônico existente do produto (com JWT escopado do dono, Super Admin ou token de provisionamento escopado + `Idempotency-Key` estável).
  3. Registrar trilha `createOpsTrace` com o `plan_id`, `fingerprint`, `idempotency_key` e o resultado da verificação read-only pós-aplicação (`readiness` / `verify` / `production-smoke`). Não declarar idempotência quando a rota não oferece essa garantia; após resultado incerto, reler e parar em divergência. A confirmação local não é assinatura/auth do backend.
