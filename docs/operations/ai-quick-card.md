# Cartão Rápido para IAs Externas — KÔMA

> **Uso:** cole este arquivo no início de uma conversa com qualquer IA que você já usa (ChatGPT, Codex, Antigravity) para cadastrar lojas, cadastrar cardápios ou resolver problemas sem depender de IA embutida no KÔMA.
> **Sem segredos:** nunca cole tokens, senhas, JWTs ou chaves no chat.

## Regras fixas (não negociáveis)
- **ID 6 é operação real protegida:** nunca criar pedido sintético, reimpressão, alteração de configuração ou escrita no tenant `6`.
- **Sempre prévia → confirmação → aplicar → reler:** não publique cardápio, não inicie trial, não envie convite e não cobre sem aprovação explícita.
- **Descobrir antes de adivinhar:** rode `node scripts/ops-index.mjs find "<o que você quer fazer>"` para ver o comando autorizado e os parâmetros.
- **Sem SQL manual em produção e sem `replace` cego no catálogo.**

---

## 1. Cadastrar nova loja
1. Prévia (read-only): `node scripts/ops-index.mjs run ops:provision -- --input <briefing.json> --dry-run --json`
2. Após confirmar briefing e destino: mesmo comando com `--apply --idempotency-key <chave-estavel>` (`agent:provision`).
3. Conferir: `GET /api/provisioning/tenants/{id}/readiness` ou MCP `ops_get_restaurant_360`.
4. Homologação/QA e convite comercial ficam separados em `npm run ops:onboarding -- <qa-start|qa-end|contract-invite> <id> --dry-run --plan-file <arquivo>`.

## 2. Cadastrar cardápio por foto ou PDF
A IA externa lê a foto/PDF e gera o JSON; o KÔMA apenas valida, cria **rascunho pausado** e relê o estado real.
Requer `KOMA_API_URL` canônico explícito (ou loopback de QA) e sessão Super Admin existente **já autorizada** com `catalog:maintenance` no ambiente (`KOMA_SUPERADMIN_TOKEN`, nunca no chat). Esse escopo também permite manutenção/publicação e não é isolado por tenant; não compartilhar sessão founder nem conceder uma credencial independente para este fluxo até o próximo gate de segurança. Se faltar autorização, parar na preparação local.
1. Contexto: `node scripts/koma-catalog-draft.mjs discover --restaurant-id <ID>`
2. Prévia privada: `node scripts/koma-catalog-draft.mjs preview --restaurant-id <ID> --source <foto-ou-pdf> --input <extracao.json> --out <preview.json>`
3. Mostrar resumo (restaurante, cardápio, inclusões, vínculos e preços pendentes) e pedir aprovação humana. Manter a fingerprint `confirmacao` e o token técnico assinado no arquivo privado; não colar no chat.
4. Após o sim, aplicar com a fingerprint da mesma prévia (CLI confere claims localmente; servidor valida a assinatura; token assinado não sai no stdout): `node scripts/koma-catalog-draft.mjs apply --restaurant-id <ID> --preview <preview.json> --confirm <confirmacao>`
5. Se a resposta cair, **repita o mesmo comando `apply`** com o mesmo arquivo para recuperar o recibo; não gere nova prévia.

## 3. Diagnosticar problema ou incidente
- Achar arquivos/rotas/testes: `npm run ops:locate -- "<sintoma ou erro>"`
- Saúde geral (pública/pool/WS/backup): `npm run ops:doctor`
- Triagem estruturada: `npm run ops:triage -- ...`
- Correlação nos logs Railway: `npm run ops:trace -- <request_id ou support_code>`
- Smoke não destrutivo de produção: `node scripts/production-smoke.mjs`
- Via MCP (somente leitura): `ops_get_overview`, `ops_get_restaurant_360`, `ops_trace_order`, `ops_get_payment_diagnostics`, `ops_get_operations_floor_diagnostics`.

## 4. Corrigir bug e entregar PR
1. Baseline: `npm run ops:preflight`
2. Worktree isolado de `origin/main` (`/tmp/koma-fix-<escopo>`), correção mínima + teste focal de regressão.
3. Validação rápida pré-PR: `npm run focus:check` (adicione `-- --e2e` se mexer em UI crítica).
4. Push, PR para `main`, aguardar checks obrigatórios verdes, squash merge e `npm run ops:preflight -- --watch-deploy <MERGE_SHA> --smoke`.

---

## O que ainda NÃO é automático (próximos passos de baixo risco)
- **Token simples restrito por restaurante para cardápio:** hoje `koma-catalog-draft.mjs` usa `KOMA_SUPERADMIN_TOKEN`. O próximo passo seguro é separar a permissão exclusiva de rascunho da publicação, com concessão explícita por tenant e revogação, reaproveitando o RBAC e autenticação do endpoint atual. `agent:catalog_draft` é nome candidato, não implementado. Não ampliar `ai_agent` globalmente; validar negativas de acesso cruzado, publicação, billing e uso após revogação.
- **Editar preço/status/complementos de itens existentes:** o CLI hoje só cria rascunhos novos (`criar_pausado`); `catalog.existing` segue manual em `/produtos/edicao-lote` até existir contrato de prévia + confirmação vinculada.

Referências completas: [`agent-operations-guide.md`](./agent-operations-guide.md) | [`ai-maintenance-and-conversational-ops.md`](./ai-maintenance-and-conversational-ops.md)
