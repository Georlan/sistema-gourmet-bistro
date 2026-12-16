# Vendas: recebimento não confirma a entrega
     
- **Retirada:** pronto → receber saldo (se houver) → confirmar retirada quando o cliente leva o pedido.
- **Entrega própria:** pronto → despachar → receber saldo (se houver) → marcar entregue quando a entrega for confirmada.
- A baixa mantém o estado operacional. Os atalhos de Pedidos, Retiradas e Entregas usam a mesma decisão de ação. O botão seguinte depende do saldo confirmado pelo servidor; o checkout só pede atualização da lista, sem inventar valor ou enviar uma segunda mutação.
- Venda rápida do balcão, acerto de saldo de uma entrega já finalizada, regras de pagamento, KDS e fluxo de mesa não mudam.

## Próxima decisão: mesas e KDS

No KÔMA, a liquidação completa libera a comanda da mesa no Caixa e no SmartPOS sem pré-requisito de marcar o preparo como pronto. O KDS continua usando o estado de preparo por item e por lançamento. Antes de esconder o atalho de preparo do Caixa ou alterar o comportamento da mesa, testar pagamento antecipado com itens ainda em preparo: a quitação financeira não deve ocultar trabalho pendente sem uma decisão de produto. Exercitar KDS com tablet/maquininha em bancada, com e sem pagamento parcial, e testar duas rodadas da mesma mesa.
