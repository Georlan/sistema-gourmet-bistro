# Cobrança SaaS KÔMA — Arquitetura Billing V5 e Descomissionamento Mercado Pago (B5/B6/B14)

Data da última atualização: 29/11/2026. Escopo: cobrança da assinatura da plataforma KÔMA (nunca pagamentos dos consumidores aos restaurantes).

---

## 1. Arquitetura vigente após PRs `#1570`, `#1574`, `#1576` e PR 4

1. **Banco PostgreSQL 17 (`alembic/versions/20261129billing5_asaas_saas_billing_foundation.py`):**
   - `saas_billing_setups` e `saas_subscriptions` suportam `provider IN ('mercado_pago', 'asaas', 'manual_pix')` e `payment_method_type IN ('credit_card', 'pix', 'account_money', 'pix_automatic', 'boleto', 'hosted_invoice')`.
   - `direct_pix_fee_invoices` mantém fatura única por `(restaurante_id, period)`, `external_reference` único parcial (`KOMA-SAAS-INV-<tenant>-<invoice>`), `provider_payment_id` único parcial, além de `provider_fee_amount`, `net_amount` e `hosted_invoice_url`.
   - `koma_internal.saas_billing_webhook_events` garante deduplicação por `(provider, provider_event_id)` com RLS e `FORCE ROW LEVEL SECURITY` estritos para `koma_app`.
2. **Motor Asaas v3 (`saas_asaas.py` + `saas_asaas_billing.py`):**
   - Notificações externas pagas do Asaas desabilitadas por padrão (`KOMA_SAAS_ASAAS_DISABLE_NOTIFICATIONS=true` + `"postalService": False`), evitando cobranças de notificação. A tarifa da cobrança Pix depende das condições da conta.
   - Commit antecipado de `DirectPixFeeInvoice` + `external_reference` antes do POST no Asaas, com lock por tenant (`RLock` + `SELECT ... FOR UPDATE`), `IntegrityError` recovery e reconciliação pós-timeout via `GET /payments?externalReference=...`.
   - Webhook exclusivo `/api/integrations/saas-billing/asaas/webhook` validado com `asaas-access-token` (`hmac.compare_digest`), consulta autoritativa à API Asaas e diferenciação explícita entre `PAYMENT_CONFIRMED`, `PAYMENT_RECEIVED`, `PAYMENT_OVERDUE`, `PAYMENT_REFUNDED` e `CHARGEBACK`.
3. **Catálogo de tarifas e preços (`saas_pricing_catalog.py` + `/api/contracts/payment-options` + `/api/subscription/payment-options`):**
   - Tabela versionada separando tarifas promocionais (válidas até `28/02/2027`) das tarifas padrão (a partir de `01/03/2027`).
   - Fórmula autoritativa de repasse quando aplicável: `preco_final = (valor_liquido_desejado + tarifa_fixa_total) / (1 - tarifa_percentual)` com `Decimal` e `ROUND_HALF_UP`.
   - Pix sempre sem acréscimo (`R$ 0,00`); Founders (`R$ 79,90`) e contratos históricos sempre protegidos contra divergência (`FounderPriceConflictError`).
   - Métodos ainda não homologados (`credit_card`, `boleto`, `pix_automatic`) permanecem bloqueados por flag padrão (`false`) e marcados honestamente como `Em homologação` / `Aguardando KYC`.
4. **Worker automático server-side (`direct_pix_billing_worker.py` + `saas_asaas_billing.py`):**
   - Controlado por `KOMA_SAAS_AUTO_BILLING_ENABLED` (gradual; suporta allowlist `KOMA_SAAS_AUTO_BILLING_TENANT_IDS`).
   - Emite cobranças vencidas automaticamente mesmo sem o cliente abrir Caixa/`Meu Plano`, somente para assinaturas `provider='asaas'` comercialmente elegíveis (`trial_started_at IS NOT NULL`, `due_at <= now` no fuso `America/Fortaleza`, preço resolvido sem divergência, sem cobrança MP conflitante).
   - Nunca varre cegamente a tabela `restaurantes` por `trial_ends_at` vencido.

---

## V5.1 — conciliação independente e simulação de preços

- A manutenção horária consulta até cinco faturas Asaas por tenant da allowlist. Prioriza as que há mais tempo não são consultadas, inclui pagamentos confirmados sem crédito e usa a consulta autoritativa com validação de identidade, valor e vínculo. A emissão automática não recria cobrança após cancelamento ou retorno inconclusivo da cobrança anterior.
- O simulador em Financeiro do Super Admin reutiliza o catálogo de tarifas e o cálculo Decimal. Absorção parcial incide sobre a tarifa estimada do provedor. A divisão em centavos preserva o total. Estimativa após gateway não inclui impostos. Founders preservam o preço mensal e absorção. A promoção do provedor não altera aceites históricos.
- Preço Pix ofertado sem acréscimo. O painel de produção mostra Pix dinâmico a R$ 1,59 padrão e R$ 0,79 até 28/02/2027, por cobrança recebida. O Sandbox registrou R$ 0,99 no ensaio anterior. Pix Automático continua sem tarifa verificada. Tarifa desconhecida gera estimativa de taxa e líquido indisponível, sem estimar contribuição zero. Não habilitar modalidades adicionais pela existência de uma simulação.
- Em produção, manter o Asaas desligado até QR, pagamento real entre contas Sandbox, estorno final e reconciliação sem webhook homologados. Se precisar reverter, desligar a autoemissão, retirar a allowlist e preservar os callbacks/consultas das faturas já emitidas antes de retomar qualquer meio de cobrança.

## V5.2 — tarifa de referência comercial

O checkout e o simulador usam tarifas padrão. A promoção vigente pode reduzir custo e aumentar líquido estimado, com o total e as parcelas preservados. As regras continuam versionadas em código. Alteração de catálogo por Super Admin e snapshot de novas ofertas diferenciadas ainda dependem de implementação e validação, com preservação dos aceites existentes.

## 2. Descomissionamento do Mercado Pago para Assinaturas SaaS

### Removido / desativado para novas assinaturas
- `POST /api/contracts/{protocol}/billing/setup` (`saas_billing.py`): retorna **HTTP `410 Gone`** bloqueando criação de novos `preapproval`s de cartão, `account_money` ou `pix_automatic` no Mercado Pago.
- `GET /api/contracts/payment-methods-v2` e `GET /api/contracts/payment-methods`: não retornam mais `publicKey` do Mercado Pago; retornam exclusivamente capacidades/métodos Asaas.
- `POST /api/contracts/{protocol}/billing/pix/select` e fluxos `contracts.py` (`invite/accept`, `self-accept`): novos registros gravam `resolve_new_saas_subscription_provider()` (`asaas` ou `manual_pix`, nunca `mercado_pago`).
- `PlanContractPageV2.tsx` e `LegalPage.tsx`: removidos `tokenizeCard()` (chamada direta ao SDK MP), campos crus de cartão/CVV, parâmetro `?retorno=mercado-pago` e chamadas a `/billing/setup`.

### Mantido temporariamente como legado estrito (e condição de retirada)
| Componente mantido | Finalidade exclusiva | Condição objetiva de retirada |
|---|---|---|
| `backend/app/routes/saas_billing.py` (`mercado_pago_saas_webhook`) | Conciliar `subscription_authorized_payment` e eventos de status/cancelamento de assinaturas já existentes com `provider='mercado_pago'` (especialmente **ID 7**, contrato `v3.3` anual `R$ 129,00/mês`). Nunca ativa novas assinaturas. | Retirar após o ID 7 (e eventuais registros MP históricos) ser migrado/liquidado e passar 1 ciclo anual completo sem recorrências `mercado_pago` ativas no banco. |
| `backend/app/routes/saas_pix.py` (`webhook_router` MP Pix legado) + `saas_invoice_reconciliation.py` + `saas_mercadopago*.py` | Reconciliação e cancelamento/leitura idempotente de cobranças históricas já emitidas em MP (`provider_payment_id` antigo) e proteção contra dupla cobrança MP x Asaas (`_check_no_active_mp_conflict`). | Retirar quando `SELECT count(*) FROM saas_subscriptions WHERE provider='mercado_pago' AND status IN ('active','trialing','past_due')` e faturas abertas MP forem `0`. |
| `backend/app/services/online_payments/mercado_pago.py` e rotas `/payments/mercado-pago/*` + envs `MERCADO_PAGO_*` | **Pagamentos dos consumidores finais aos restaurantes.** Fora do escopo de assinatura KÔMA. | **Não remover.** |

---

## 3. Regularização controlada sem Super Admin e cenários do ID 6

Script parametrizado (dry-run por padrão; nunca hardcoda tenant no motor):

```bash
# Cenário A — Último dia grátis integral em 30/11/2026 (cobrança exigível a partir de 01/12/2026)
python backend/scripts/regularize_commercial_tenant.py \
  --restaurant-id 6 --cohort founders_5 --monthly-price 79.90 --free-addons \
  --provider asaas --payment-method pix --billing-cycle monthly \
  --due-date 2026-11-30


```

Adicionar `--apply --actor "founder:<id>" --reason "<justificativa>"` somente após aprovação explícita do fundador (e após validar contrato/aceite aplicável). Para emissão controlada pós-regularização: `python backend/scripts/emit_saas_billing_cycle.py --restaurant-id 6 [--apply ...]`.

---

## 4. Continuidade do checkout e rollback

O PR #1584 remove a criação de novas cobranças SaaS pelo Mercado Pago. Na branch de
validação, habilitar Asaas com chave, token ou ambiente inválidos desabilita o Pix
para novas contratações e retorna 503 se a etapa de seleção for chamada diretamente.
O desligamento explícito do Asaas mantém o modo manual da branch. A verificação de
configuração é local e não comprova disponibilidade da API, QR, KYC ou webhook.

Ao selecionar Pix, um protocolo com configuração pendente ou pronta não pode
ser transferido para outro provedor ou método. Se já existir referência de
pagamento ou de assinatura no provedor, a seleção retorna conflito mesmo
quando a configuração local foi marcada como falha. A referência original
fica disponível para conciliação antes de qualquer nova tentativa. IDs de clientes
do provedor anterior também impedem a troca de provedor.

O checkout publicado permanece na revisão atual enquanto o substituto é validado.
Não publicar a substituição até demonstrar continuidade, homologar QR/pagamento
entre contas Sandbox, validar a minuta jurídica e aprovar a ativação comercial.
Na preparação do release, preservar uma versão capaz de conciliar todos os
provedores que já emitiram cobranças.

### Pagamentos e telas

| Fluxo | Entradas e responsabilidades |
| --- | --- |
| Contratação da assinatura | Planos e aceite em `PlanContractPageV2`; escolha Pix em `/api/contracts/{protocol}/billing/pix/select`; emissão separada e posterior ao trial. |
| Fatura da assinatura | `AssinaturaPixTab` → Meu Plano → `SubscriptionControl`; aviso no Caixa aponta para Meu Plano; o worker pode emitir a fatura elegível sem depender da tela. |
| Operação financeira | Super Admin → Cobranças → painel Asaas; conciliação e trilha de eventos pelo provedor que emitiu a fatura. |
| Pix dos pedidos | Rotas `/payments`, contas de pagamento do restaurante, pedidos do cardápio e webhooks do consumidor. Fora da migração SaaS. |

### Reversão após ativação

1. Interromper novas contratações ou emissões da modalidade afetada e desativar
   a emissão automática com `KOMA_SAAS_AUTO_BILLING_ENABLED=false`. Faturas já
   emitidas continuam vinculadas ao provedor de origem.
2. Manter os webhooks e a consulta de cobranças emitidas. Preservar eventos,
   faturas, referências externas e trilha de auditoria. Conciliar cobranças
   pendentes antes de cancelar, migrar ou reemitir qualquer ciclo.
3. Reverter os serviços para uma revisão compatível com as cobranças existentes.
   Se a versão anterior não tratar Asaas, conservar o reconciliador Asaas em
   serviço até concluir os pagamentos abertos. Revalidar aceite, Meu Plano,
   financeiro e Pix do cardápio antes de reabrir a oferta.

## 5. Evidência e critérios de homologação Pix

| Verificação | Estado em 30/11/2026 |
| --- | --- |
| Disponibilidade da chave Pix da recebedora | Chave aleatória cadastrada e disponível no painel Sandbox. |
| QR dinâmico de fatura | Fatura sintética de R$ 5,00 emitida pelo painel Sandbox com notificações desligadas. A fatura mostrou QR Pix e código Copia e Cola. |
| Estorno no provedor | Estorno sintético anterior de R$ 79,90 autorizado no Sandbox. A linha passou por Em progresso e chegou a Concluído no painel. |
| Pagamento por QR dinâmico entre contas | Homologado no Asaas Sandbox. A pagadora partiu de R$ 14,01 de saldo fictício e pagou R$ 5,00 pelo Copia e Cola. O painel confirmou sucesso e saldo de R$ 9,01. A fatura da recebedora passou para Recebida, com R$ 5,00 pagos. |
| Conciliação no backend KÔMA do mesmo Pix | Pendente. A fatura deste ensaio foi criada no painel do Asaas. O teste comprova débito e recebimento no provedor. Para fechar o fluxo KÔMA, emitir pelo backend isolado e verificar o webhook, o estado local e o registro bruto, tarifa e líquido da mesma fatura. |

Para o ensaio entre contas, usar contas Sandbox distintas e comprovar o saldo
fictício da pagadora antes do pagamento. A documentação do Asaas usa QR
estático como referência do fluxo entre contas. Registrar em separado o
teste do QR dinâmico da fatura e o teste do QR estático, caso necessário para
diagnóstico. A aprovação do QR estático não comprova a liquidação da fatura
SaaS pelo QR dinâmico.

Para concluir a homologação de fatura, comparar valor e referência da mesma
cobrança nos dois lados, comprovar débito na pagadora e crédito na recebedora,
observar a transição autoritativa de status e verificar o webhook no backend
isolado. Registrar o resultado com identificadores de teste e horários, sem
incluir chave de API, token de webhook, documentos pessoais ou código Pix no
repositório. Produção e contas bancárias reais ficam fora do ensaio.

- https://docs.asaas.com/docs/testar-pagamento-de-qrcodes-pix
- https://docs.asaas.com/docs/como-adicionar-dinheiro-para-testes

## 6. Fontes oficiais consultadas

- https://docs.asaas.com/reference/criar-nova-cobranca
- https://docs.asaas.com/reference/criar-nova-assinatura
- https://docs.asaas.com/docs/oferta-autom%C3%A1tica-de-pix-autom%C3%A1tico-em-assinaturas-via-api
- https://docs.asaas.com/docs/diferenca-entre-pix-automatico-e-assinaturas-1
- https://docs.asaas.com/docs/webhook-para-cobrancas
- https://docs.asaas.com/docs/como-implementar-idempotencia-em-webhooks
- https://docs.asaas.com/docs/sandbox
- https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2017/lei/l13455.htm
- https://www.planalto.gov.br/ccivil_03/_ato2011-2014/2013/decreto/d7962.htm
