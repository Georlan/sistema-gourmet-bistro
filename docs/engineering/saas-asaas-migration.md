# Cobrança SaaS KÔMA — transição para Asaas (B5/B6)

Data da análise: 29/11/2026. Baseline: aa68801f. Escopo: cobrança da empresa KÔMA, não pagamentos do consumidor ao restaurante.

## Estado e primeira correção

- A assinatura canônica é SaaSSubscription; SaaSBillingSetup e SaaSSubscription ainda possuem CHECK de provedor exclusivamente Mercado Pago. Não substituir configuração global de pagamentos de restaurantes.
- O aviso já usa /payments/direct-pix/billing-status. A primeira correção distingue último dia de trial, vencimento no dia e atraso. Datas são calculadas pelo servidor no fuso de faturamento; o aviso não cria cobrança por si só.
- A autoridade efetiva de novas vendas é OrderApplicationService -> new_sales_allowed. A carência da mensalidade passa a cinco dias, em linha com as condições comerciais; taxa legada avulsa conserva três dias. A obrigação cujo prazo de restrição chega primeiro governa o aviso. A função require_active_subscription existe mas não possui uso nas rotas de operação nesta baseline. Não ativar globalmente ou suspender o tenant para experimentar cobrança.
- A cobrança Pix manual existente e sua confirmação auditada são contingência, não integração automática com Asaas. A tela de assinatura atual pode solicitar Pix Mercado Pago ao montar: eliminar criação involuntária durante a migração.
- A resolução de preço do Pix SaaS e da fatura consolidada usa o snapshot contratual. Confirmar precedência de grant Founder ativo e condições aceitas antes de emitir qualquer cobrança Founder. Se houver divergência, não cobrar automaticamente e investigar. Nenhum teste ou escrita no ID 6.

## Próxima entrega: adaptador de cobrança SaaS

1. Usar a mesma assinatura interna, com provedor explícito, referência estável por obrigação/período e unicidade. Atualizar CHECKs e funções SQL por migração compatível, RLS, consultas e reconciliação. Não mexer em RestaurantPaymentAccount, OnlinePaymentIntent, cardápio ou split.
2. Começar com cobrança hospedada Asaas via POST /v3/payments, ou assinatura /v3/subscriptions após garantir autorização e primeiro vencimento. Usar cliente previamente autorizado e cadastrado, com CPF/CNPJ válido. Não transmitir dados de cartão ao KÔMA. Configurar notificações de teste sem envio a terceiros.
3. Persistir a fatura antes de criar pagamento; em timeout, buscar externalReference e estado antes de repetir. Um ciclo não pode ser pago duas vezes por MP e Asaas. Não cancelar mandatos anteriores sem conciliar pagamentos pendentes e obter nova autorização quando necessária.
4. Webhook isolado com asaas-access-token, comparação segura, inbox durável com ID único, validação de payment.id/cliente/valor/referência/tenant e consulta autoritativa quando necessário. PAYMENT_CONFIRMED libera serviço; PAYMENT_RECEIVED registra liquidação sem duplicar receita. Tratar estornos/chargebacks com movimentos auditados e revisão, sem rebaixar o plano ou apagar direitos.
5. UX: aviso D-3, último dia grátis, vencimento, atraso, quitação; CTA do admin para Meu Plano. Confirmar disponibilidade por API e não por clique, comprovante ou retorno de navegador. Durante carência, operação contratada preservada; após carência, política reversível com escopo específico, preservar fechamento, pedidos já recebidos, faturas, suporte e exportação. Não introduzir restrição pré-vencimento no ID 6.
6. Sandbox Asaas separado, dados sintéticos, simular confirmação pelo endpoint de sandbox, duplicidade, atraso, estorno, timeout, troca de provedor, isolamento e preço Founder. Produção só após aprovação do titular, configuração de segredos e gates. Se não homologado, usar contingência auditada após verificar o recebimento real, sem fingir integração.

## Fontes oficiais

- https://docs.asaas.com/reference/criar-nova-cobranca
- https://docs.asaas.com/reference/criar-nova-assinatura
- https://docs.asaas.com/docs/diferenca-entre-pix-automatico-e-assinaturas-1
- https://docs.asaas.com/docs/webhook-para-cobrancas
- https://docs.asaas.com/docs/como-implementar-idempotencia-em-webhooks
- https://docs.asaas.com/docs/sandbox

A criação de conta, credenciais, pagamento real, adaptador, migração de provedor e regras novas de bloqueio não fazem parte desta correção inicial.
