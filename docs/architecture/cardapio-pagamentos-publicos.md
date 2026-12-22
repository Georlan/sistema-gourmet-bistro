# Pagamentos do cardápio público

Escopo de código em `/c/<loja>` sobre a base `2ff2d742e`. A tabela descreve o comportamento dos adaptadores KÔMA com dados de QA. A homologação das contas e a impressão em papel exigem provas próprias.

| Meio | Quem emite e que dados adicionais exige | Validade e confirmação | Cancelamento e recuperação |
|---|---|---|---|
| Pix PagBank | A API Order do PagBank recebe nome, e-mail e CPF/CNPJ válido do comprador. O cardápio desenha o QR a partir do código retornado. | O adaptador solicita 30 minutos por padrão. Usa a expiração devolvida quando presente. O backend verifica o pagamento com o provedor e confere referência, valor e loja. | O adaptador consulta o pedido ao solicitar cancelamento e só considera o resultado confirmado. Devolução pelo KÔMA indisponível neste adaptador. |
| Pix Mercado Pago | O provedor retorna Pix Copia e Cola e pode retornar imagem ou link. O pedido exige e-mail, sem documento adicional. | Mesma configuração de validade. Webhook e conciliação consultam o provedor. Somente a aprovação validada gera baixa. | O adaptador pede cancelamento e consulta o resultado em caso de divergência. Uma aprovação pode chegar antes do cancelamento. |
| Pix Direto | O KÔMA monta o BR Code estático com chave da loja, valor e identificador. Dispensa e-mail e documento para esse Pix. | Sem vencimento bancário controlado pelo sistema. “Já paguei” avisa a loja. O operador habilitado confere o extrato e confirma o recebimento. | O operador confere o extrato antes de cancelar. Um código copiado continua utilizável fora do KÔMA. A loja deve verificar recebimentos tardios. |
| Dinheiro, crédito ou débito presencial | Nenhum QR. Troco só em dinheiro. Cartões são cobrados presencialmente. | Pagamento no atendimento. A escolha na sacola não quita o pedido. | O caixa aplica a operação correspondente. Um pedido agendado só aceita essas opções quando habilitadas. |

## Tentativa interrompida

A lista publicada pelo restaurante governa o canal. A conexão Pix requer um único recebedor compatível. A configuração do balcão não habilita meios no cardápio. A duração solicitada para o Pix automático é configurável entre 30 e 1.440 minutos. Vencimento local não decide o resultado bancário.

A chave da tentativa e o conteúdo do pedido identificam a compra na loja. O envio original grava pedido e intenção antes de chamar o provedor. Repetir o mesmo envio recupera o pedido existente, sem trocar o recebedor nem pedir outro QR. Se a resposta se perdeu, o consumidor acompanha **Pedidos**. Se continuar sem código ou sem confirmação, deve falar com a loja antes de pagar. O operador consulta as pendências e confere o provedor. Sem identificador externo, uma interrupção entre a gravação e a emissão pode exigir conferência manual. Uma recusa definitiva antes da emissão tem tratamento próprio.

A aprovação de pedido ainda aberto no turno correspondente registra o pagamento e libera a operação uma vez. O Pix Direto permite liberação operacional explícita sem baixa. Nessa situação, a confirmação posterior preserva a publicação existente. Falha na primeira impressão fica registrada para recuperação, sem cobrar novamente. Uma aprovação após encerramento é encaminhada para revisão de recebimento tardio.

## Fontes e testes

- [Seleção na sacola](../../src/cardapio/paymentMethods.ts) e [validação na API](../../backend/app/adapters/orders/web_adapter.py).
- [Serviço de pagamento](../../backend/app/services/online_payments/service.py), [PagBank](../../backend/app/services/online_payments/pagbank/provider.py), [Mercado Pago](../../backend/app/services/online_payments/mercado_pago.py) e [Pix Direto](./direct-pix-online-payments.md).
- [Repetição após falha](../../backend/tests/test_online_payment_pending_review.py), [aprovação e impressão](../../backend/tests/test_online_payment_gate.py) e [recebimento tardio](../../backend/tests/test_online_payment_late_receipts.py).
