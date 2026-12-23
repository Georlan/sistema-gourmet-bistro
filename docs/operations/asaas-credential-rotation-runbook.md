# Runbook 02.10 — Rotação de Credenciais Asaas (API Key e Webhook Token)

> **Escopo:** ciclo de vida, segurança, mascaramento e rotação reproduzível das credenciais Asaas do KÔMA (`KOMA_SAAS_ASAAS_API_KEY` e `KOMA_SAAS_ASAAS_WEBHOOK_TOKEN`), sem downtime de cobrança nem exposição de segredos.

## 1. Controles de Segurança Verificados no Código

- **Separação estrita de segredos (`backend/app/services/saas_asaas.py`):** `_ensure_ready()` bloqueia `api_key == webhook_token`, proíbe chave `$aact_hmlg_` ou `KOMA_SAAS_ASAAS_ENV=sandbox` quando `ENVIRONMENT=production`, e proíbe `$aact_prod_` quando `KOMA_SAAS_ASAAS_ENV=sandbox`.
- **Validação de webhook em tempo constante (`verify_webhook_token`):** compara o header `asaas-access-token` com `KOMA_SAAS_ASAAS_WEBHOOK_TOKEN` via `hmac.compare_digest`, rejeitando com HTTP `401` sem logar o token recebido.
- **Mascaramento e zero-PII (`backend/app/services/sanitized_ops_notifier.py`):** `mask_operational_text()` e `mask_operational_payload()` redigem `$aact_*`, `whsec_*`, `Bearer *`, tokens genéricos, CPF/CNPJ, e-mail, telefone e query params sensíveis antes de qualquer envio para Slack ou Central de Agentes.
- **Auditoria:** falhas de credencial disparam `SAAS_WEBHOOK_INVALID_CREDENTIALS` (401 no webhook) e `SAAS_PROVIDER_INVALID_CREDENTIALS` (401/403 na API Asaas) com cooldown anti-spam.

## 2. Procedimento Reproduzível de Rotação em 6 Passos

> **Regra obrigatória:** homologar sempre primeiro em **Sandbox**; nunca tocar em chaves produtivas sem janela aprovada e registro prévio. Nunca colar segredos em chats, commits, logs ou PRs.

1. **Pré-checagem e inventário de pendências (somente leitura):**
   - Confirmar que não há manutenção em curso e verificar faturas `open` ou `CONFIRMED` recentes para saber quais cobranças podem precisar de conciliação após a troca.
   - Garantir que os webhooks operacionais (`KOMA_OPS_SLACK_WEBHOOK_URL` / `KOMA_OPS_AGENT_CENTRAL_WEBHOOK_URL`) estão ativos para alertar imediatamente qualquer `401`/`403`.
2. **Gerar novas credenciais no painel Asaas (sem revogar as antigas ainda):**
   - No painel Asaas (Sandbox primeiro; Produção apenas na janela autorizada), gerar a nova API Key (`$aact_...`) e definir um novo token secreto de webhook (`whsec_...` ou string aleatória de >= 32 bytes), **distinto** da API Key.
   - Guardar temporariamente apenas no cofre/painel de segredos do operador.
3. **Atualizar variáveis no Railway (serviço backend e worker):**
   - Atualizar `KOMA_SAAS_ASAAS_API_KEY` e/ou `KOMA_SAAS_ASAAS_WEBHOOK_TOKEN` no painel do Railway (mesmo valor em todos os serviços que executam API e worker financeiro).
   - Se estiver rotacionando o **Webhook Token**, atualizar o campo de token de autenticação do webhook no painel Asaas imediatamente em sincronia com o deploy do Railway.
4. **Aguardar rollout saudável e validar healthcheck + status:**
   - Confirmar que o deploy do Railway subiu saudável (`/health` 200) e que o resumo administrativo (`/api/superadmin/finance/asaas/status` ou `SaasAsaasService.status_summary()`) reporta `apiKeyConfigured: true` e `webhookTokenConfigured: true` sem expor valores.
5. **Testar ponta a ponta de forma não destrutiva:**
   - **Webhook:** confirmar que requisições sem token ou com o token antigo retornam `401` e que um evento com o novo `asaas-access-token` passa da barreira de autenticação.
   - **API Key:** consultar uma cobrança existente (leitura `GET /payments/{id}`) ou rodar `reconcile_asaas_invoice_status` em tenant de QA/Sandbox sem criar cobrança real; confirmar ausência de `SAAS_PROVIDER_INVALID_CREDENTIALS` nos logs/alertas.
6. **Revogar a credencial antiga e registrar auditoria:**
   - Somente após confirmar os testes do Passo 5 verdes, revogar a API Key anterior no painel Asaas.
   - Registrar a data/hora, ambiente (`sandbox` ou `production`), responsável e resultado da verificação na trilha operacional (sem incluir o valor das chaves).

## 3. Procedimento de Rollback

Se após o Passo 3 ou 4 surgirem alertas `SAAS_PROVIDER_INVALID_CREDENTIALS` / `SAAS_WEBHOOK_INVALID_CREDENTIALS` ou `502` na conciliação:

1. **Restaurar imediatamente no Railway** a `KOMA_SAAS_ASAAS_API_KEY` e/ou `KOMA_SAAS_ASAAS_WEBHOOK_TOKEN` anteriores (que **ainda não foram revogadas** no Passo 6).
2. Se o token de webhook no painel Asaas já tiver sido alterado, restaurar o token anterior no painel Asaas.
3. Aguardar o redeploy do Railway e validar leitura (`GET /payments/{id}`) + `401` apenas para tokens inválidos.
4. Executar `reconcile_tenant_invoices` / reconciliação periódica para recuperar quaisquer webhooks rejeitados durante a janela de erro (eventos `failed` no `SaaSBillingWebhookEvent` são reprocessados automaticamente no redelivery).
