# Inscrição automatizada de restaurantes

O KÔMA permite preparar a loja antes da contratação. Use o [guia de agentes](./agent-operations-guide.md) para os contratos da API e da CLI, o [roteiro de onboarding](./onboarding/fast-track.md) para a implantação e o [contrato de produto](../../product-contract.json) para os valores vigentes.

## Preparação e acesso

| Caminho | Entrada | Resultado |
|---|---|---|
| Cadastro autônomo | `/comecar` → `POST /api/provisioning/public/start` | Loja em preparação e sessão do administrador. O endpoint aceita a sessão autenticada do administrador com o mesmo e-mail para criar outro estabelecimento. O cadastro público anônimo rejeita e-mail já cadastrado. |
| Cadastro expresso | `POST /api/provisioning/express` ou `scripts/koma-provision.mjs` | Prévia com `agent:read` e execução com `agent:provision`. A criação pode usar acesso imediato ou convite, conforme o payload. |
| Cadastro administrativo | Central KÔMA → provisionamento | Usa o mesmo motor e mantém a auditoria do Super Admin. |

Na preparação, configure perfil, horário, modalidades de atendimento e ao menos um produto ativo publicado. Use `GET /api/onboarding/status` para conferir o progresso. Hora, catálogo e modalidades podem ser preparados no painel. Escolher um plano nessa etapa informa a preparação, sem constituir aceite comercial. A preparação deixa os sete dias intactos.

Use dados de contato sob controle autorizado. Um catálogo inicial aceita itens simples. Para sabores, preços por tamanho, complementos e roteamento de cozinha, siga o fluxo de catálogo do [guia de agentes](./agent-operations-guide.md#5-blueprint-completo-configurar-cardápio-complexo-de-pizzaria-passo-a-passo).

Laboratórios novos devem usar o fluxo autenticado `qa_lab=true` com `defer_trial=true`. A janela privada exige o link QA e permite testar operações com Dinheiro. Trate a janela como temporária e confira a classificação da conta antes de usar dados agregados da Central. Mantenha contrato, cobrança e pagamento online real fora do experimento.

O cadastro manual rápido e a [implantação por IA a partir de um briefing](./agent-operations-guide.md#implantação-por-ia-a-partir-de-um-briefing-completo) são entradas do mesmo provisionamento. O briefing completo pode incluir catálogo, grupos, horários, modalidades, taxa fixa e convite do proprietário na criação.

## Aceite e liberação comercial

1. Na sessão do restaurante já preparado, siga para `/contratar/:plan?vincular=1`. `POST /api/contracts/self-accept` vincula o aceite ao mesmo tenant e preserva a configuração e o catálogo.
2. A liberação depende da configuração essencial e da política do ambiente. Se os quatro requisitos estiverem completos e `KOMA_SAAS_MANUAL_RELEASE_REQUIRED=false`, o aceite autônomo pode iniciar o trial. Verifique `trialStarted`, `autoReleased` e o status de onboarding. Em liberação manual, use a ação canônica do Super Admin após conferir os requisitos. Se o aceite ocorrer com configuração incompleta, acompanhe o motivo e o estado efetivo antes de informar que a loja está liberada.
3. O início canônico registra a data de início e D+7. Recarregar a implantação ou repetir a validação preserva o vencimento registrado. A seleção de Pix no aceite registra a modalidade sem gerar cobrança antecipada.
4. Assinaturas e aceites existentes preservam as condições contratadas, inclusive Founders. O mensal renova mensalmente e o anual a cada doze meses, segundo o aceite.

O checkout sem loja previamente preparada usa seu próprio protocolo. Dados de contato do rascunho ficam criptografados. A retomada usa `X-Signup-Token`, cuja representação persistida é um hash. O comprovante do aceite conserva as condições comerciais. Consulte o estado do protocolo antes de retentar uma ativação.

## Faturamento da plataforma

Consulte `GET /api/contracts/payment-methods-v2` para identificar o provedor e as modalidades habilitadas no ambiente. Esse endpoint comprova as capacidades anunciadas pelo backend. A emissão real, o pagamento, a reconciliação e o estorno têm verificações próprias.

- O corte V5 usa o provedor comercial configurado. Em ambientes com Asaas ativo, use a modalidade anunciada e o fluxo de [Billing V5 / Asaas](../engineering/saas-asaas-migration.md). Nova autorização de cartão pelo endpoint legado `/billing/setup` fica bloqueada sob o corte V5.
- O Pix da assinatura fica exigível após o período grátis e requer pagamento explícito. Pix dos pedidos segue as integrações da própria loja.
- Referências Mercado Pago existentes continuam sujeitas à reconciliação e ao cancelamento pelo provedor original. Consulte a seção de legado do guia de migração antes de alterar a configuração.
- Falha ao preparar ou conciliar a cobrança exige retomada pelo mesmo protocolo, assinatura ou referência de fatura. Consulte a configuração efetiva no ambiente e preserve vínculos históricos antes de nova tentativa.
- Teste provedores, notificações e callbacks em ambiente isolado. Guarde credenciais no gerenciador seguro do ambiente. Consulte a [revisão jurídica](../legal/billing-v5-legal-3.8-review.md) para os requisitos do aceite e as pendências de validação.

## Notificações

A fila persistente é responsável por retentativas e deduplicação por evento. A confirmação de aceite e a liberação/prontidão seguem o fluxo e a política de liberação do ambiente. E-mail usa Resend. Alertas ao proprietário podem usar e-mail ou Telegram. WhatsApp segue a configuração de automação do ambiente e é opcional para a jornada de compra.

## Convites de equipe por e-mail

A criação na tela Equipe exige e-mail e mantém o telefone como contato. Convites antigos sem e-mail podem receber o endereço no próprio card antes do reenvio. O backend preserva compatibilidade com cadastros legados sem e-mail, retornando `convite_agendado=false` nesses casos.

Os convites usam Resend pela fila persistente existente (`signup_notifications`), com payload criptografado, chave idempotente por geração do convite, validade de 24 horas e retentativas limitadas. Cadastro/renovação e enfileiramento são confirmados na mesma transação. Reenviar renova o link e invalida o anterior.

A equipe mostra “na fila”, “enviado ao Resend” ou “falha”; envio aceito pelo provedor não comprova entrega na caixa de entrada. A consulta de metadados no PostgreSQL é restrita ao tenant da transação e não expõe destinatário, conteúdo ou token. Não depende da automação de WhatsApp.
