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
| Emissão pelo worker KÔMA em PG17 isolado | [Verificada em 30/11 às 20:13 BRT](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/46534369887/job/142256480267). Implantação e início do trial usaram a operação canônica; sem cobrança antes do fim do prazo; fatura de R$ 79,90 com o mesmo ID e referência na retentativa; QR e Copia e Cola obtidos da mesma cobrança. |
| Saldo e pagamento pela segunda conta | [Saldo fictício de R$ 83,02 na pagadora](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/46526039389/job/142251433482). A API retornou HTTP 403 na tentativa de pagamento. Com a nova fatura criada pelo worker e callback ainda ativo, [o ensaio pelo painel](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/46534877754/job/142258230613) reconheceu a cobrança e o valor na prévia, mas respondeu “QR Code não encontrado” ao finalizar. Saldo da pagadora permaneceu R$ 83,02. |
| Conciliação no backend KÔMA do mesmo Pix | Comprovada em 30/11 às 21:22 BRT, em Sandbox: fatura emitida pelo worker KÔMA em PG17 isolado, débito da pagadora `DONE` pelo QR dinâmico (token Sandbox), callback real autenticado `PAYMENT_RECEIVED`, fatura paga e assinatura reativada. Extrato conciliado da mesma cobrança: R$ 79,90 brutos, R$ 0,99 de tarifa de teste e R$ 78,91 líquidos. [Emissão e débito](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/46544185244/job/142290590906) e [callback e extrato](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/46544767457/job/142292466314). A coleta do identificador opaco falhou após o callback no ensaio e foi corrigida na branch QA; não foi falha do callback. Replay, renovação, estornos e autorização para produção seguem pendentes. |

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

### Pré-checagem V5.5 (sem emissão)

- Antes de habilitar qualquer integração no laboratório, confirmar que aplicação,
  worker e PostgreSQL são descartáveis, não usam a DSN ou credenciais de
  produção e só contêm fixtures. Não usar a edição de estado de um tenant real
  para avançar o relógio da bancada.
- Disponibilizar a chave **Sandbox** da recebedora e um token de webhook
  distinto por mecanismo seguro. Não colocá-los no histórico do terminal,
  em arquivos versionados ou em mensagens. Manter a aplicação em modo não
  produtivo. Não mudar uma configuração ou webhook existente de produção.
- Usar o caminho canônico do callback em um destino HTTPS temporário e dedicado.
  Rodar `python backend/scripts/verify_asaas_sandbox.py --preflight --webhook-url "$KOMA_SANDBOX_WEBHOOK_URL"`.
  O modo consulta a configuração no [Sandbox Asaas](https://docs.asaas.com/reference/listar-webhooks)
  por GET; não cria cliente, cobrança ou webhook. Resultado positivo **não**
  prova a correspondência do token, entrega, isolamento do banco ou saldo
  da pagadora. Verificar esses itens separadamente; não registrar dados
  de autenticação, payload Pix ou URLs com parâmetros.
- Com os pré-requisitos confirmados, use a jornada do worker real com
  restaurante sintético e limite a uma fatura por ciclo. O modo padrão desse
  script emite direto no provedor e confirma por simulador; não substitui
  o worker KÔMA ou o pagamento pela segunda conta. Confira a referência da
  mesma fatura no evento autenticado, estado de acesso, extrato e ciclo. Valide
  repetição do evento e renovação sem reemitir o ciclo anterior por engano.
- Para a janela de teste, o suporte Asaas recomendou 09h–21h de Brasília
  em 30/11/2026. Ao encerrar, remover apenas o webhook temporário desta
  bancada e revogar a credencial temporária dedicada, se criada, sem
  desativar integrações existentes.

## 6. Controles do piloto e reversão

### Isolamento da exigência de assinatura

`KOMA_SAAS_BILLING_ENFORCEMENT_ENABLED` vem desligada. Se for ligada, um
tenant sem assinatura canônica só pode ser bloqueado por essa ausência se
estiver explicitamente em `KOMA_SAAS_BILLING_ENFORCEMENT_TENANT_IDS`.
Lista vazia preserva o acesso de tenants sem assinatura durante a migração.
Suspensões administrativas, períodos pagos e estados de assinaturas canônicas
continuam avaliados pelas regras aplicáveis. O gate de novos aceites permanece
separado da avaliação de acesso de tenants existentes.

O ID 6 é excluído da seleção inicial. Uma regularização deve localizar ou
registrar o aceite verdadeiro, confirmar condição Founder, preservar a data de
elegibilidade e apresentar dry-run ao fundador. Qualquer gravação ou emissão
depende de autorização específica. Nenhuma exceção por ID foi adicionada ao código.

### Checkout antes do corte e rollback do worker

- `KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED=false` preserva o checkout publicado.
  Receber novas credenciais não ativa o corte nem o worker. Com o corte
  explícito e Asaas incompleto, o novo fluxo recusa a emissão; não troca
  silenciosamente para Mercado Pago ou Pix manual. O Pix manual depende de
  escolha explícita e não assume faturas de outro provedor.
- Com o corte desligado, a rota recorrente publicada aceita contratação
  inicial válida e devolve HTTP 409 para protocolo de mudança de plano, antes
  da consulta de capacidade ao Mercado Pago. Com o corte ligado, a rota antiga
  devolve HTTP 410. A seleção Pix da contratação devolve HTTP 409 para o
  protocolo de mudança de plano nos dois estados. A regressão verifica ausência
  de consulta ao provedor, novo setup, assinatura e fatura.
- Antes de desligar emissão num rollback, registrar os tenants autorizados
  com faturas Asaas em `KOMA_SAAS_ASAAS_RECONCILIATION_TENANT_IDS` (sem ID 6).
  Desligar `KOMA_SAAS_AUTO_BILLING_ENABLED` e limpar a allowlist de emissão.
  Manter habilitados o adaptador, as credenciais e o callback apenas para
  conciliar as obrigações existentes; monitorar status das faturas e inbox.
  Não reemitir, revogar credenciais nem remover o callback até reconciliar
  as obrigações e verificar o plano de compatibilidade do checkout.
- Deixar cutover, emissão automática e enforcement desligados na implantação
  inicial. O cadastro de variáveis, o primeiro piloto e qualquer cobrança real
  exigem aprovação separada. Não usar downgrade destrutivo de tarifas com
  snapshots existentes; reverter o código preservando o histórico.

### Diagnóstico Live Sandbox, Variáveis de Produção e Compatibilidade (01/12/2026)

- **Sincronização com `main` (`79804b8e`):** merge sem conflitos preservando integralmente PagBank, Pix dos consumidores, aceite/preparo e fechamento no Caixa/PDV, links contextuais de suporte, impressão, B14 (`#1598`), LGPD (`#1597`) e gate de segurança (`#1599`).
- **Banco e rollback (`13.09`):** `alembic heads` linear único em `20261201billrefund` após `20261130asaas_tariffs`; downgrade destrutivo bloqueado quando há revogação gravada. Em PostgreSQL 17 descartável: `46/46` (`test_direct_pix.py`), `4/4` (`test_saas_tariff_revisions.py` sob `koma_app` + RLS), `13/13` (`test_saas_asaas_billing_v5.py` estornos/rollback), `4/4` (`test_saas_billing_worker_rollback.py`), `7/7` (`test_security_rls_postgres.py` + `test_security_regression_gate.py`) e dry-run do cenário Founder ID 6 (`due_at=2026-12-01T03:00:00Z`, zero escrita sem `--apply`).
- **Compatibilidade (`13.08`) e UX:** backend sincronizado `63/63` (mudança de plano bloqueada com HTTP 409 antes do corte e 410 após o corte; seleção Pix bloqueada nos dois estados sem consultar provedor nem gravar setup/fatura); frontend `main` (`79804b8e`) `18/18` (`planSubscriptionFlow` + `legalVersionParity`); frontend candidato `tsc --noEmit`, `npm run test:unit`, `npm run build` e Playwright `36/36` (`saas-billing-v5`, `checkout-money-clicks`, `pocket-pricing`) + `18/18` (`pagbank-connect`) em `mobile-390` e `desktop-1366`.
- **Diagnóstico live somente leitura no Sandbox (`04.12A`, run `46688745854` em `2026-12-01T16:14:35Z`):** fatura sintética `pay_0_2a8bz4dep86i6c` (`KOMA-SAAS-INV-189446481-5f28036f-c60c-4599-b379-1ccd5d9eccbf`) com `status=OVERDUE` (`dueDate=2026-11-30`), `deleted=False`, `has pixTransaction=False`, chave EVP recebedora ativa, saldo pagador fictício `>= 79,90`, zero webhooks QA residuais (`0`) e `GET /payments/pay_0_2a8bz4dep86i6c/pixQrCode` respondeu **HTTP 200** (`presente=True`, `Expiração: 2027-11-30 23:59:59`). O banco descartável do ensaio das 22h59 já havia sido desmontado; portanto, não reconstruir vínculo artificialmente e conduzir o fechamento controlado de `04.12B`–`05.11` com checkpoint mínimo de QA.
- **Inventário completo de variáveis para o serviço Railway (nenhum valor secreto versionado; manter novas ativações desligadas no deploy inicial):**
  - Provedor e ambiente: `KOMA_SAAS_BILLING_PROVIDER=asaas`, `KOMA_SAAS_ASAAS_ENV=production`, `KOMA_SAAS_ASAAS_ENABLED=false` (ligar somente com credenciais e webhook verificados), `KOMA_SAAS_ASAAS_DISABLE_NOTIFICATIONS=true`.
  - Segredos (inserir diretamente no painel Railway, nunca em chat/Git): `KOMA_SAAS_ASAAS_API_KEY`, `KOMA_SAAS_ASAAS_WEBHOOK_TOKEN` (token distinto da API key, endpoint `/api/integrations/saas-billing/asaas/webhook`).
  - Controles graduais e modalidades: `KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED=false`, `KOMA_SAAS_AUTO_BILLING_ENABLED=false`, `KOMA_SAAS_AUTO_BILLING_TENANT_IDS=""`, `KOMA_SAAS_BILLING_ENFORCEMENT_ENABLED=false`, `KOMA_SAAS_BILLING_ENFORCEMENT_TENANT_IDS=""`, `KOMA_SAAS_ASAAS_RECONCILIATION_TENANT_IDS=""`, `KOMA_SAAS_ASAAS_BOLETO_ENABLED=false`, `KOMA_SAAS_ASAAS_CARD_ENABLED=false`, `KOMA_SAAS_ASAAS_PIX_AUTOMATIC_ENABLED=false`.

- **13.08:** Chromium com o frontend da main `68654e7` e o backend do
  candidato `ded02fad`, e também frontend candidato com backend da main,
  concluiu o fluxo nas APIs reais do KÔMA, com gateways simulados e banco
  descartável. Antes do corte, Pix e cartão legados permaneceram funcionais;
  após o corte em bancada, Pix selecionou Asaas sem emitir cobrança. Asaas
  incompleto respondeu HTTP 503 sem fallback; um setup Asaas existente
  rejeitou troca de provedor no retorno ao legado (HTTP 409).
- **13.09:** em SQLite e PostgreSQL 17 descartáveis, o worker conciliou a
  mesma fatura sintética aberta depois de desligar corte e autoemissão, com
  apenas a conciliação do provedor original habilitada. A segunda execução
  não duplicou emissão nem avanço do ciclo. O gateway foi simulado. Isso
  comprova rollback por flags no candidato, não troca de binário ou rollback
  produtivo. Se for preciso voltar o binário, manter um reconciliador
  compatível até quitar as obrigações em trânsito; o binário anterior não
  contém o sweep periódico de conciliação Asaas utilizado neste teste.

### Sequência de release

1. Concluir o teste integrado Sandbox e a prova de compatibilidade entre
   versões de cliente e servidor. Faturamento e checkout publicado permanecem
   na revisão vigente enquanto o caminho anterior não estiver protegido.
2. Após revisão e autorização, integrar e publicar código com as chaves de
   ativação desligadas. Verificar checkout vigente, pedidos on-line e webhooks
   históricos. Prosseguir só após confirmar continuidade nos dois serviços.
3. Criar credenciais produtivas pelo painel autorizado do Asaas e armazenar em
   variáveis protegidas do serviço. Usar token de webhook distinto, manter
   as notificações conforme a política aprovada e validar a entrega no endpoint
   produtivo antes de habilitar cobrança. Registrar apenas nomes e presença.
   A chave Pix pretendida requer conferência de titularidade e de vínculo.
4. Primeiro piloto com Pix convencional e conta autorizada, em lista explícita.
   Revisar condição e aceite, data elegível, ausência de cobrança prévia,
   cliente, referência e versão tarifária. Medir status de fatura e callback
   antes de aumentar o grupo. Primeira cobrança real depende de autorização
   operacional separada.
5. Em incidentes, interromper novas emissões e retirar o piloto da allowlist.
   Manter callbacks, consultas e conciliação para cobranças já emitidas.
   Nenhuma reemissão pode preceder a verificação autoritativa do ciclo anterior.
   A sequência detalhada de rollback está na seção 4.

### Recuperação de estorno

Em Financeiro do Super Admin, a reconciliação de uma fatura Asaas liquidada
consulta novamente o provedor e valida pagamento, cliente, referência e valor.
Um estorno integral confirmado muda a fatura para estornada uma única vez.
Callback atrasado e evento de recebimento fora de ordem preservam a transição.
O registro de auditoria conserva o estado anterior. Estornos parciais são
auditados pelo incremento do total de itens `DONE` retornados na consulta
do Asaas, tanto no callback quanto na conciliação manual. Valores pendentes
ou cancelados ficam fora do total confirmado.

O critério 05.12 aprovado mantém acesso no parcial e revoga somente o
intervalo pago que foi integralmente estornado. A identidade da fatura e a
cobertura que ela efetivamente criou são verificadas antes da revogação.
Estorno de ciclo antigo não revoga renovação mais nova já paga; pré-pagamento
não antecipa a virada, nem recompõe dias estornados do ciclo anterior.
A regra limita novas vendas e as ações já subordinadas à política de cobrança;
pedidos existentes, fechamento, histórico, exportação, Meu Plano e suporte
ficam disponíveis. O callback/consulta conserva estorno, reversão e
evidência do ciclo mesmo com enforcement desligado. A restrição operacional
por estorno só vale com `KOMA_SAAS_BILLING_ENFORCEMENT_ENABLED=true` **e**
o restaurante explicitamente listado em
`KOMA_SAAS_BILLING_ENFORCEMENT_TENANT_IDS`; o ID 6 é excluído. Não força
nova cobrança nem altera grants. Aprovação comercial não é homologação
externa nem publicação de uma nova oferta/versão jurídica.

Aplicar primeiro a migração aditiva `20261201billrefund` (precedida de
`20261130asaas_tariffs`) e só depois iniciar o backend novo: o ORM passou
a ler os dois campos de cobertura revogada. O backend anterior tolera
o esquema aditivo. Em rollback do binário, manter o esquema e a
conciliação financeira; o binário anterior não aplica a revogação nova.
O downgrade que perde uma revogação gravada é bloqueado.
No V5.5, o lançamento reverso financeiro usa apenas o incremento confirmado
contra recebimento já creditado, no período em que a confirmação é registrada;
não reescreve o crédito nem a tarifa originais. Tentativa em andamento ou
negada, e pagamento que não chegou ao crédito, não geram débito fictício.
A homologação externa dos estornos integral e parcial, falha e chargeback
permanece pendente.

## 7. Fontes oficiais consultadas

- Para uma fatura Pix liquidada, a API oficial permite estorno integral ou
  sucessivos estornos parciais até o total recebido. Nos testes de estorno
  pendente, o Sandbox oferece confirmação e falha pela API. Usar esses
  endpoints somente para o desfecho do estorno após pagamento pelo QR dinâmico.
  Exercitar primeiro a falha, depois um parcial confirmado e o saldo restante,
  com registro de callback, repetição e recuperação por consulta.
- [Estornar cobrança pelo Asaas](https://docs.asaas.com/reference/estornar-cobranca)
- [Confirmar o estorno no Sandbox](https://docs.asaas.com/reference/confirmar-estorno)

- https://docs.asaas.com/reference/criar-nova-cobranca
- https://docs.asaas.com/reference/criar-nova-assinatura
- https://docs.asaas.com/docs/oferta-autom%C3%A1tica-de-pix-autom%C3%A1tico-em-assinaturas-via-api
- https://docs.asaas.com/docs/diferenca-entre-pix-automatico-e-assinaturas-1
- https://docs.asaas.com/docs/webhook-para-cobrancas
- https://docs.asaas.com/docs/como-implementar-idempotencia-em-webhooks
- https://docs.asaas.com/docs/sandbox
- https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2017/lei/l13455.htm
- https://www.planalto.gov.br/ccivil_03/_ato2011-2014/2013/decreto/d7962.htm

- https://docs.asaas.com/reference/confirmar-estorno
- https://docs.asaas.com/reference/falhar-estorno

- [Estornos no Asaas](https://docs.asaas.com/docs/estornos)

### Atualização Wave A (`94108215`) e Wave B (`20261201submgr`) — 01/12/2026

- **Wave A (implantada em dark launch):** PR `#1584` mergeado na `main` (`94108215`), Alembic em `20261201billrefund` no Supabase, e 13 variáveis não secretas de dark launch configuradas no Railway (`KOMA_SAAS_BILLING_PROVIDER=asaas`, `KOMA_SAAS_ASAAS_ENV=production`, `KOMA_SAAS_ASAAS_ENABLED=false`, allowlists vazias).
- **Wave B (Gerenciador Completo de Assinaturas Super Admin):** migration aditiva `20261201submgr` (`onboarding_completed_at`, `first_charge_eligible_at`, `billing_due_day`, `payment_term_days`, `next_emission_at`, `grace_days`), cliente Asaas com `PUT /payments/{id}`, serviço `saas_subscription_admin.py`, 6 rotas `/api/super-admin/billing/restaurants/{id}/*`, modal `SuperAdminSubscriptionManagerModal.tsx` e timeline aprimorada em `SubscriptionControl.tsx` (`Meu Plano`).
- **Avanço `03/12/2026` (`03.11`, `02.05`, `04.12A`–`04.12C` fechados):** homologação live da Central (`central.komafood.com.br`) e `Meu Plano` (`03.11`) concluída no tenant de teste `#9` sem erros 5xx; no Sandbox ([run `47188216101`](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/47188216101)), após aprovação do Token SMS, o fluxo validou pagamento `pay_0_a7cwxmsscd2m0z` (`R$ 79,90` bruto / `R$ 0,99` tarifa / `R$ 78,91` líquido), conciliação com extrato, replay idempotente (`04.12B`) e renovação `pay_0_3tkcsth8keqwvs` + cancelamento (`04.12C`), parando em `provider_refund_not_settled` no estorno parcial. **Pendências humanas:** (1) ajuste/reexecução do estorno Sandbox (`05.08`–`05.12`, `15.11`) caso se exija prova em nuvem antes do piloto; (2) aprovação da Legal 3.8 (`#1602`), regularização do ID 6 e habilitação controlada do piloto nas flags do Railway (`KOMA_SAAS_AUTO_BILLING_ENABLED` / allowlists). Webhook `KOMA Billing V5` (`34aee9f5-5aa4-4ad6-87ae-64000bfbd157`) e conta Asaas produção `APPROVED` já configurados.

### Fechamento técnico e matriz de evidências (base `origin/main` `25a8f13524b184874aaf973d0e535a64f7160aca`, 06/12/2026)

- **Código integrado em `main` até `25a8f135`:** `#1648` (`2e4e86cc`), `#1659` (`a4bddfb7`), `#1663` (`4ee62995`), `#1727` (`0b5690f2` — `PAYMENT_DELETED`, `previous_payment_ids`/`payment_attempt`, `sync-asaas` com `tenant_id`).
- **Endurecimento desta rodada (branch `feat/asaas-billing-homologation-closure`):**
  1. **Remoção (`deleted=true`) e restauração (`PAYMENT_RESTORED`)**: `_is_payment_deleted` trata `deleted=true` mesmo quando `status` segue `PENDING`/`OVERDUE`; `PAYMENT_RESTORED` no ID ativo reabre `open` sem quitar/liberar acesso; `PAYMENT_RESTORED` ou liquidação em ID antigo (`previous_payment_ids`) registra `asaas_conflict`, audita `SAAS_ASAAS_PAYMENT_CONFLICT`, marca webhook como `disputed` e bloqueia novas emissões (HTTP `409`) para a competência; remoção após quitação (`deleted_after_settled`) nunca desfaz pagamento.
  2. **Estados para operador e `payerSynced`**: `contracts.py` passa a retornar `payerSynced` real conforme `provider_customer_id` sincronizado; `derive_invoice_operator_state` expõe em `Meu Plano` (`SubscriptionControl.tsx`) e Super Admin (`SuperAdminSubscriptionManagerModal.tsx`) os estados `pendente`, `pago`, `estorno em andamento` (`PAYMENT_REFUND_IN_PROGRESS`), `divergência` (`asaas_conflict`, `priceConflict`, `PAYMENT_REFUND_DENIED`) e `operatorNextStep`.
  3. **CI e `ensure_customer`**: `_FakeAsaasService.ensure_customer` atualizado em `test_super_admin_asaas_payer_sync.py` para `tenant_id` + `NormalizedProviderCustomer`, e incluído no smoke de `quality-gate.yml` (execução manual verde não substitui os dois agendamentos de `MUSE-CI-01`).
- **Separação de evidências:**
  - *Teste simulado determinístico:* `test_asaas_homologation_closure.py`, `test_super_admin_asaas_payer_sync.py`, `test_saas_asaas_billing_v5.py`, `test_contract_invite_link.py` em SQLite isolado com transporte/fake Asaas controlado.
  - *Homologação Sandbox:* `02.05`, `04.12A–C` comprovados em `47188216101`; estornos `23917076` (`R$ -5,00` + `R$ -74,90`) e replay isolado (`05.08`, `05.09`, `05.11`, `05.12`) concluídos em `06/12/2026`; seguem abertos prova live Sandbox de falha de estorno (`05.10`), consulta pós-remoção (`deleted=true` vs `status=DELETED`) e etapa separada de **Pix Automático** (indisponível/não ofertado na conta atual até aprovação cadastral PJ e habilitação aplicável).
  - *Liberação comercial:* Forno 27 (ID 3) teve a fatura única `pay_0_de5dqxrgnikuyk` (`R$ 99,90`) liquidada em `06/12/2026` (`R$ 0,79` tarifa, `R$ 99,11` líquido); ID 6 (`Quentinha Caseira`) segue protegido e intocado (`Founders R$ 79,90`, dia `30`, `manual_pix`, `first_charge_eligible_at=2026-12-01`, `next_emission_at=2026-12-01`, `delinquency_block_enabled=false`, 0 faturas). Checklist de reversão: desligar `KOMA_SAAS_AUTO_BILLING_ENABLED=false` e esvaziar allowlists para interromper novas emissões sem desativar `/api/integrations/saas-billing/asaas/webhook` nem a conciliação de cobranças já emitidas. Cartão, boleto e Pix Automático permanecem bloqueados por flag e não herdam homologação do Pix convencional.

### Atualização P0 — Delegação Granular MCP e Correção `offer-status` (06/12/2026, base `df46f348`)

- **Permissões granulares para `ai_agent` (`/api/mcp/billing`):** `billing:trial:extend` (`<= 30d`), `billing:operation:release` (`<= 7d`), `billing:due_date:adjust` e `billing:regularize:preview` em `super_admin_rbac.py` e `super_admin_billing_v5.py`, mantendo `/api/super-admin/*` bloqueado para `ai_agent` (`403`) e exigindo `billing:manage` + `confirm_impact=True` para `emit_invoice`. Auditoria grava `mcp_admin:{sa_role}:{username}` e `reason` obrigatório.
- **Correção de produção (`offer-status` HTTP 500):** `_build_contract_offer_status` e `dispatch_due_contract_reminders` passaram a usar `koma_internal.signup_delivery_status()` e `koma_internal.list_contract_acceptances_for_admin()` no PostgreSQL (pois `koma_app` não tem `SELECT` direto em `public.signup_notifications` nem em `public.contract_acceptances`, corrigindo também lojas já aceitas como o ID 3).
- **Diagnóstico de trial automático e endurecimento MCP (`feat/final-billing-homologation`):** `super_admin_homologation.py` passa a aprovar `KOMA_SAAS_MANUAL_RELEASE_REQUIRED=false` em `ENVIRONMENT=production` (fluxo canônico de trial automático de 7 dias pós-aceite/implantação essencial); `/api/mcp/billing` ganha `admin_get_billing_status` (somente leitura), separa prévia (`apply=False`) de mutações (`billing:asaas:sync`, `billing:invoice:reconcile` com `SuperAdminAuditLog`) e aplica teto acumulado em janela móvel de 30 dias (`<= 7d` liberação operacional e `<= 30d` extensão de trial para `ai_agent`).
- **Pendências humanas e próximos passos:** (1) pagamento Pix real autorizado da fatura `pay_0_de5dqxrgnikuyk` (`R$ 99,90`, Forno 27, atualmente com liberação simulada até `11/12/2026`) e validação pós-webhook; (2) envio/aceite autorizado do contrato do ID 6; (3) conferência autenticada em produção de `/offer-status/3`, `/offer-status/6` e Diagnóstico SaaS na Central KÔMA; (4) prova live de falha de estorno Sandbox (`05.10`) se exigida, além dos itens secundários `BUG-D2`/`D3` e `BUG-B5`/`B6` e validação contábil B14 antes de ligar auto-billing.

### Consolidação Swarm P0 (06/12/2026, base `origin/main` `08deba3c`, `#1750`–`#1758`)

- **Checkpoints Sandbox recuperados (painel Asaas Sandbox):** fatura `23917076` (`pay_0_a7cwxmsscd2m0z`, `R$ 79,90`) integralmente estornada via parcial `R$ -5,00` (`#12182626`) + restante `R$ -74,90` (`#12224159`) -> saldo `/finance` `R$ 475,49`; fatura `23918140` (`pay_0_2zz5cr4kq1ksj0`, `R$ 79,90`) preservada `Recebida`.
- **Correções de backend aplicadas (`fix/billing-swarm-p0-backend`):**
  1. `super_admin_billing_v5.py`: parâmetros `snake_case` (`extend_free_days`, `billing_due_day`, `next_due_date`) no MCP para eliminar no-op silencioso (`BUG-F1`).
  2. `direct_pix_billing.py`: `billing_summary` e `new_sales_allowed` respeitam `SaaSSubscription.grace_until` ativo em `past_due` sem quitar dívida e retomam bloqueio ao expirar (`BUG-F2`).
  3. `saas_asaas_billing.py`: eventos atrasados `PAYMENT_REFUND_IN_PROGRESS`/`PAYMENT_REFUND_DENIED` após `invoice.status == "refunded"` são ignorados (`ignored/event_after_refund`, `BUG-C1`).
  4. `direct_pix.py`: `contract_acceptance_pending` alinhado com `GET /api/subscription` após `owner-handoff` (`BUG-D1`).

### Prova Produtiva Real (ID 15.21) e Fechamento Tempo Real (06–07/12/2026, base `origin/main` `edf2af68`)

- **PRs integrados em `origin/main` até `edf2af68`:**
  - `#1762` (`7915f81b`): correções P0 backend do swarm (`BUG-F1` snake_case MCP, `BUG-F2` `grace_until`, `BUG-C1` out-of-order pós-`refunded`, `BUG-D1` banner pós-`owner-handoff`) e documentação.
  - `#1763` (`a6bef0cb`): resiliência UI do contrato pendente, guards de race/sync e segurança administrativa.
  - `#1764` (`edf2af68`): broadcast WebSocket `billing_updated` após webhooks Asaas e mutações administrativas.
- **Prova produtiva real concluída — ID `15.21` (Forno 27 / ID 3):**
  - Fatura única `pay_0_de5dqxrgnikuyk` (`competência 2026-11`): bruto `R$ 99,90`, tarifa `R$ 0,79`, líquido `R$ 99,11`.
  - Webhook `PAYMENT_RECEIVED` recebido e processado em produção em `06/12/2026 23h48min47s BRT` em `615ms`.
  - Estado final conciliado: fatura `paid`/`RECEIVED`, assinatura `active`, próximo vencimento `28/12/2026`, `0` duplicidade.
- **Sincronização automática em tempo real e fronteiras P0 (`08/12/2026`, pós-`462ff48b`):**
  - **P0-B (Fronteira de emissão):** `_try_emit_due_charge_after_contract_acceptance` (`contracts.py`), `process_auto_billing_for_tenant`, `emit_due_subscription_charges`, `_ensure_asaas_invoice_charge_locked` e `emit_saas_billing_cycle.py` passam a compartilhar a allowlist e o gate fail-closed (`KOMA_SAAS_AUTO_BILLING_ENABLED=true` + `KOMA_SAAS_AUTO_BILLING_TENANT_IDS`), com cobertura sintética provando proteção do ID 6 em todos os caminhos.
  - **P0-C (Tempo real):** Central 360 (`SuperAdminRestaurant360.tsx` + `SuperAdminPanel.tsx`) sincroniza `restaurant-360-billing-summary` via WS (`<= 2s`) e fallback ativo (`8s`, `<= 10s`); `KomaBillingNotice.tsx` reduz polling de 15min para `8s` somente enquanto houver pendência/restrição; `e2e/billing-realtime-sync.spec.ts` com asserts estritos (`6/6` em `mobile-390` e `desktop-1366`).
  - **P0-D (CI Backend Full Suite `MUSE-CI-01`):** `backend/mcp-knowledge-index.json` ressincronizado e corrigido `test_mcp_operational_intelligence.py::test_operational_intelligence_rpc_veracity_and_rbac` (`_setup_rich_db` usava timestamp fixo fora da janela de 24h do RPC `ops_get_payment_diagnostics`, com nova regressão `test_payment_diagnostics_source_divergence_window_cutoff`).
- **Fechamento Blocos 02 e 03 (`09/12/2026`, sobre `origin/main` `dd9fee61`):**
  - **02.09 (Webhooks, falhas e monitoramento):** confrontados e testados ponta a ponta os **13 eventos Asaas** (`test_asaas_webhook_and_failure_matrix.py`, `47 passed, 2 skipped` na bateria Asaas); corrigido `HTTP 429` em `process_auto_billing_for_tenant` (retry/backoff), preservados `401`/`403` em consultas `externalReference`, desbloqueado reprocessamento de assinatura após `failed` com `with_for_update()`, adicionado cooldown/dedup em `sanitized_ops_notifier.py` e alerta `SAAS_BILLING_WORKER_UNAVAILABLE` em `direct_pix_billing_worker.py`. Destinos externos (`KOMA_OPS_SLACK_WEBHOOK_URL`, `KOMA_OPS_AGENT_CENTRAL_WEBHOOK_URL`) seguem `configured=False` nesta estação e dependem do cofre Railway.
  - **02.10 (Credenciais e rotação):** publicado runbook reproduzível em 6 passos + rollback em [asaas-credential-rotation-runbook.md](../operations/asaas-credential-rotation-runbook.md); rotação ao vivo em Sandbox depende de credenciais Sandbox no ambiente, mantendo a chave produtiva atual intocada.
  - **03.07–03.10 (Trial, calendário e cancelamentos):** unificados `BILLING_TIMEZONE` e fechamento mensal para `America/Fortaleza`, bloqueada cobrança em `close_month`/`maintain_tenant` quando `canceled`/`suspended`/`onboarding`, atualizado `billing_due_day` em mudanças administrativas de `next_due_date`, adicionados `cancel_pending_subscription_reminders` e lock concorrente no cancelamento (`test_trial_calendar_cancellation_qa.py`, `56 passed, 1 skipped` na bateria de trial/calendário/cancelamento).
  - **03.11 + Seção 10 (Jornadas A/B e UI):** `e2e/journey-03-11-section10.spec.ts` validou Jornada A (`landing#planos` → aceite → 7 dias grátis → cobrança/Pix → conciliação) e Jornada B (Super Admin 360° → implantação QA → oferta → sync Asaas + fallback 503) em `mobile-360`, `mobile-390` e `desktop-1366`; `CaixaPanel` inicial em `881.080 B` (`<= 950 kB`) e `e2e/billing-realtime-sync.spec.ts` `6/6` (`WS <= 1047ms`, fallback `<= 6906ms`).
- **Auditoria da conta Asaas de produção (`08/12/2026`, `Plano Inicial` com conversão PF→PJ em análise):**
  - **01.07 (Permissões e tarifas):** Pix Dinâmico na hora (`R$ 1,59` padrão / `R$ 0,79` até `28/02/2027`); Boleto 1d (`R$ 1,59` / `R$ 0,79` até `28/02/2027`); Débito online 1d (`1,89% + R$ 0,35`); Crédito à vista 32d (`2,99%` / `1,99% + R$ 0,49` até `28/02/2027`); Crédito parcelado 2–6x (`2,49% + R$ 0,49`), 7–12x (`2,99% + R$ 0,49`), 13–21x (`3,29% + R$ 0,49` até `28/02/2027`). *Pix Automático* não aparece disponível na conta. *Pix envio/chaves*, *Transferências*, *Antecipações*, *Open Finance* e *Plano Plus* estão temporariamente bloqueados aguardando conclusão da análise cadastral PJ (`KOMA INOVA SIMPLES (I.S.)`, até 2 dias úteis).
  - **01.08 (Financeiro e notificações):** Juros, multas e descontos padrão estão zerados; notificações ao pagador desabilitadas no cliente SaaS (`KOMA-TENANT-3`).
  - **01.10 (Segurança e monitoramento):** 2FA SMS ativo, Token App `A17 de Georlan` ativo, 1 chave API produção (`KOMA_SAAS_ASAAS_API_KEY`), webhook `KOMA Billing V5` ativo (13 eventos, 0 penalizados). Alertas zero-PII integrados em `sanitized_ops_notifier.py` para webhook inválido/rejeitado/disputado/falho, credencial inválida, divergência de preço, reconciliação e negação MCP.
- **Proteções e pendências preservadas (177 IDs):** **ID 6 (`Quentinha Caseira`) permanece protegido e intocado** (`Founders R$ 79,90`, dia `30`, `manual_pix`, `first_charge_eligible_at=2026-12-01`, `next_emission_at=2026-12-01`, `delinquency_block_enabled=false`; pendente de envio/aceite autorizado); seguem pendentes prova live Sandbox de falha de estorno (`05.10`), conclusão da análise cadastral PJ no Asaas e validação fiscal/contábil B14 antes de habilitar cobrança automática irrestrita.
- **Homologação externa Sandbox + correções P0 pós-`#1805` (`09/12/2026`, `7cecc508`):**
  - **Conciliação de estornos e tarifa não devolvida (`run 48421645337`, `sandbox-ops-audit-report-48421645337`):** recuperados os extratos `/financialTransactions` sem repetir estornos: na Fatura `23917076` (`pay_0_a7cwxmsscd2m0z`), bruto `R$ 79,90` (`ftn_000012182624`), líquido `R$ 78,91`, **tarifa Pix não devolvida de `R$ 0,99`** (`ftn_000012182625`), estornos `DONE` de `R$ 5,00` (`ftn_000012182626`, `e2e D19540550202612070001eWTjScyWJgR`) e `R$ 74,90` (`ftn_000012224159`, `e2e D19540550202612070009kKuL4EdWJgT`, efetivado `2026-12-06 21:09:58`), saldo `/finance` `R$ 475,49`. Fatura `23918140` (`pay_0_2zz5cr4kq1ksj0`) preservada como `RECEIVED` (`R$ 79,90` bruto / `ftn_000012183161`, tarifa `R$ 0,99` / `ftn_000012183162`, líquido `R$ 78,91`); renovação `pay_0_3tkcsth8keqwvs` permanece `PENDING`, `deleted=true`. Fecha a conciliação `05.08`, `05.09`, `05.11`, `05.12` e `15.11` com registro explícito da tarifa não estornável de `R$ 0,99`.
  - **Troca de token de webhook (`02.10`) ao vivo no Sandbox:** validada na cobrança sintética `pay_0_6ufzp4jlejh9xj` (`R$ 19,90`) com túnel `cloudflared` + PG17 real (`TOKEN_A` vs `TOKEN_B` → HTTP `401` com fatura `open`; `PUT /webhooks/{id}` → retentativa HTTP `200`, `reconciled=true`; reconciliação 2x idempotente `paid`/`approved`). Segue pendente apenas a rotação da chave Sandbox no painel com secret temporário antes da revogação da antiga.
  - **Bloqueio oficial `05.10` no Sandbox:** com Ação Crítica/Token SMS ativo na conta Sandbox, o estorno parcial na `pay_0_6ufzp4jlejh9xj` entra em `AWAITING_CRITICAL_ACTION_AUTHORIZATION` e `POST /v3/sandbox/payment/{id}/refund/fail` responde HTTP `400` (`"Não existe estorno pendente para esta cobrança."`). Após aprovado, o Pix Sandbox liquida sincronamente para `DONE` sem janela `PENDING`. O item `05.10` permanece **bloqueado por limitação do Sandbox** (sem desabilitar mecanismos de segurança), mantendo cobertura determinística local em `test_asaas_webhook_and_failure_matrix.py`.
  - **Corrida P0 cancelamento × emissão e `SECURITY DEFINER`:** corrigida ausência de `.populate_existing()` após `.with_for_update()` em `ensure_asaas_invoice_charge` (`saas_asaas_billing.py`), comprovada nas duas ordens com processos independentes em PG17; `koma_internal.cancel_pending_subscription_reminders` blindada via migration `20261209cancelrem2_harden_cancel_reminders.py` (`search_path = pg_catalog, pg_temp`, `p_tenant_id <= 0`, `REVOKE ALL` de `PUBLIC`/`anon`/`authenticated`, `GRANT EXECUTE` restrito a `koma_app`).
  - **Jornada B (`03.11`) e E2Es V5:** corrigido `allow_test: true` em `SuperAdminContractInviteCard.tsx`/`SuperAdminRestaurant360.tsx`, adicionado `Entregar ao proprietário` em `SuperAdminOnboardingQaCard.tsx`, passos obrigatórios em `e2e/journey-03-11-section10.spec.ts`, atualizados `e2e/plan-subscription-flow.spec.ts` e `e2e/signup-catalog-import.spec.ts` para V5 (`12 passed`) e criado `backend/scripts/verify_journey_0311_sandbox.py` (validado contra FastAPI + PG17 reais; envio de e-mail real + Sandbox pendente de `RESEND_API_KEY` + chave Sandbox no mesmo executor).

### Jornada B (03.11): prova externa que ainda falta

O verificador local em `backend/scripts/verify_journey_0311_sandbox.py` registra o handoff, a revogação do acesso provisório e a ativação a partir do token do banco. Isso comprova apenas o backend. `--mode preflight` relata configuração, não conectividade nem autorização. `--mode full` não executa a jornada externa nem retorna sucesso, para impedir falso positivo.

Executar o recorte externo apenas em PostgreSQL descartável sem cópia produtiva, com uma loja fictícia exclusiva do ensaio, caixa de teste autorizada, remetente Resend autorizado e credencial Asaas Sandbox no mesmo executor. Confirmar Sandbox pela URL efetiva; não reutilizar credenciais de envio de produção. Sem esses recursos, manter 03.11 parcial.

1. Na interface do KÔMA de QA, executar **Entregar ao proprietário**. Conferir revogação do acesso provisório e confirmar, na caixa autorizada, que chegou o convite da mesma loja. Enfileirado ou aceito pelo provedor não basta.
2. Abrir o link recebido e ativar o proprietário em QA. Confirmar acesso à loja correta. Não copiar token do banco nem guardar URL do convite na evidência.
3. Pelo fluxo de Billing do KÔMA em QA, sincronizar o pagador **somente como cliente**, sem criar nem substituir a recorrência. Conferir, somente em leitura, que o ID de cliente Sandbox persistido no KÔMA corresponde ao mesmo cliente e à referência da mesma loja no Sandbox. Chamar a API do Asaas diretamente não prova esse vínculo.
4. Registrar SHA, horário, resultado separado de cada etapa e ausência de cobrança/recorrência. Excluir credenciais, links de convite, tokens e dados pessoais do relatório. Não repetir estornos, rotação nem testes históricos; não alterar PF/PJ, produção ou o ID 6.

Na mesma jornada, registrar também preparo e envio da oferta, apresentação e aceite do contrato de teste pelo proprietário autorizado, início do trial somente após os requisitos, cancelamento dos lembretes após o aceite e coerência entre Caixa, Meu Plano e Central. A ativação local não aprova esses itens externos. Não aceitar em nome de um proprietário real.

O modo local `backend-qa` exige `ENVIRONMENT=test` e PostgreSQL exclusivo `koma_jornada_b_test` em loopback, recém-migrado, sem lojas além de eventual seed e sem notificações existentes. Não configure Resend, chave Asaas, integração Asaas ou cobrança automática no processo local. O runner não inicia workers nem executa migrações. O modo histórico `external-invite-qa` fica bloqueado para não repetir o envio comprovado abaixo.

**Evidência externa em 09/12/2026 (Fortaleza):** o [preflight de QA](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/48452138254) confirmou leitura HTTP 200 no Asaas Sandbox, sem criar cliente. A [execução do convite](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/48453392778) usou PostgreSQL 17 descartável e a fila real do KÔMA com Resend: um convite recebido na caixa autorizada, revogação do login provisório e ativação HTTP 200 pelo link recebido na página temporária, seguida de acesso HTTP 200 ao Caixa de QA. Banco descartado ao fim. Essas provas não validam aceite comercial na interface, início do trial nessa jornada nem vínculo persistido do cliente Sandbox. 03.11 segue parcial. Nenhuma cobrança, recorrência ou alteração de produção.


**Regressão local (12/12/2026):** o teste de transição do QA operacional faz o aceite e o trial pelo FastAPI, usa o mesmo cadastro sintético para sincronizar duas vezes e permite somente a rota de clientes na API simulada. Confere um identificador persistido, nenhuma fatura e nenhuma recorrência. O teste usa SQLite e provedor simulado: não comprova envio, entrada no Sandbox oficial ou operação de produção.

**Próxima evidência sem reenvio:** prove no KÔMA de QA, em uma única loja sintética, o recorte **ativação local → oferta e quatro documentos da Legal 3.8 → trial no momento autorizado → vínculo do cliente**. No endpoint autenticado `POST /api/super-admin/billing/restaurants/{restaurant_id}/subscription/sync-asaas`, use `create_recurring_subscription=false` e `replace_existing_subscription=false`; repita e confirme o mesmo cliente persistido e a mesma referência para essa loja, sem fatura local nem cobrança ou assinatura recorrente no provedor. Uma simulação de provedor é validação local; a prova oficial requer credencial Asaas Sandbox no mesmo executor e confirmação do vínculo no Sandbox. A prova histórica de e-mail não pode ser juntada como se fosse do mesmo cadastro: aquele banco foi descartado. Sem uma prova integrada desde o convite (em rodada futura expressamente autorizada) ou uma mudança formal do critério de aceite, mantenha a Jornada B como parcial.

### Aceite, Pix e desbloqueio no Caixa

- O aceite é identificado pelo registro vinculando o restaurante ao contrato, e não pela ausência de uma oferta. No Caixa, o status de aceite é independente do estado financeiro. Enquanto houver trial válido, não antecipe a cobrança.
- Se a cobrança já é devida, a responsável consulta/paga pelo botão da assinatura. A abertura do Pix, o aceite e os estados pendente/aberto/vencido **não liberam** novas vendas. O backend concilia a fatura canônica pelo Asaas antes de avançar o período e atualizar a política. A suspensão administrativa continua independente.
- A emissão explícita pela cliente não exige habilitar a emissão em lote. Não ampliar a allowlist do worker para resolver uma loja.
- Fatura histórica Pix manual sem nenhum QR/link **não deve ser apagada, baixada como paga ou substituída por cobrança solta no Asaas**. Depois de verificar extrato e recebimentos externos, o operador com permissão de gestão pode usar **Faturas → Preparar para Asaas** na referência não pagável. Informe o motivo da conferência. A preparação preserva fatura, competência, valor, situação em aberto e referência antiga no histórico, sem efetuar cobrança ou mudar o acesso. Referência pagável, recebimento, conflito, mês diferente, recorrência ou dados desconhecidos exigem conciliação separada.
- Para validar no navegador: conferir contrato aceito, Pix ou link associado à mesma fatura, bloqueio enquanto pendente e, somente quando houver pagamento real vinculado, verificar baixa e retorno de novas vendas. Não simule recebimento em produção.

### Maturidade oficial de métodos Asaas e recuperação de eventos (B1/B2 — 16/12/2026)

- **Maturidade oficial (`docs.asaas.com`):**
  - **Pix imediato (`PIX`):** suportado e homologado em Sandbox/produção (`/v3/payments` e `/v3/subscriptions`). Em assinatura, gera QR Code a cada ciclo.
  - **Boleto (`BOLETO`):** suportado pela API Asaas (`/v3/payments` e `/v3/subscriptions`, com QR Code Pix embutido). Controlado no KÔMA por `KOMA_SAAS_ASAAS_BOLETO_ENABLED` (padrão `false` em produção até homologação).
  - **Cartão de crédito (`CREDIT_CARD`):** suportado pela API Asaas via fatura hospedada (`invoiceUrl`) ou tokenização. Controlado no KÔMA por `KOMA_SAAS_ASAAS_CREDIT_CARD_ENABLED` (padrão `false` em produção até homologação).
  - **Cartão de débito (`DEBIT_CARD`):** não suportado diretamente via payload da API Asaas (`/v3/payments` ou `/v3/subscriptions`); disponível apenas na fatura hospedada quando habilitado na conta. Permanece bloqueado como método direto.
  - **Pix Automático (`pix_automatic`):** exige Jornada 3 (`/v3/pix/automatic/authorizations`, permissão `PIX_AUTOMATIC:WRITE`, conta PJ ativa >= 6 meses, CNAE compatível). Permanece `blocked_kyc` (HTTP 403 na conta KÔMA).
- **Bruto, tarifa, líquido e repasse:** `estimate_charge_financials` (`saas_pricing_catalog.py`) e `_charge_response_payload` (`saas_asaas_billing.py`) diferenciam `baseAmount`, `feePassThroughAmount`, `grossAmount`, `providerFeeAmount`/`estimatedProviderFeeAmount` e `netAmount`/`estimatedNetAmount`, preservando absorção integral para Pix e Founders.
- **Recuperação ativa de eventos perdidos:** `recover_missed_asaas_events` (`saas_asaas_billing.py`, integrado a `reconcile_tenant_invoices`) recupera faturas órfãs sem `provider_payment_id`, pagamentos de `provider_subscription_id` sem webhook local e `SaaSBillingWebhookEvent` presos em `failed`/`received` antigo; `/api/super-admin/billing/webhooks/{event_id}/reprocess` também passa a aceitar eventos `SUBSCRIPTION_*` e `received` presos.
