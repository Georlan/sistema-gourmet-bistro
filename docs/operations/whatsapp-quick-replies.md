# KÔMA — Respostas Rápidas de Suporte (WhatsApp Business)

Links contextuais oficiais para orientar restaurantes em 1 clique, sem depender do Super Admin.
Prefira `https://app.komafood.com.br/ir/<destino>`. O destino fica no caminho até o login terminar, mesmo quando o app que abre o link descarta os parâmetros da URL. Links antigos `/?go=<destino>` continuam aceitos:
- Se o link abrir na própria aba autenticada ou no PWA operacional que consegue retomar uma sessão válida, abre direto a tela correta. Instalar o PWA não garante que o WhatsApp encaminhe o clique para ele.
- Se não estiver autenticado, pede o login da conta do restaurante e direciona ao destino após entrar.
- O link nunca concede permissão nem troca de restaurante: o backend e o front aplicam cargo, plano e etapa de implantação da sessão autenticada.

---

## 1. Entrega (taxa fixa, bairros, raio ou entrega grátis)
> Para configurar entrega, taxa por bairro, frete grátis ou área de atendimento, acesse direto por este link e entre com sua conta do KÔMA:
> https://app.komafood.com.br/ir/online_entrega

## 2. Horários e regras do Cardápio Online (pausa, agendamento, pedido mínimo)
> Para ajustar horários de funcionamento, pedido mínimo ou pausa de pedidos online, abra direto por aqui:
> https://app.komafood.com.br/ir/online_pedidos

## 3. Pagamentos do Cardápio Online (Pix online, dinheiro, cartão na entrega)
> Para habilitar ou conferir as formas de pagamento exibidas para seus clientes no cardápio digital, acesse:
> https://app.komafood.com.br/ir/online_pagamentos

## 4. Integrações (Mercado Pago, PagBank e WhatsApp)
> Para conectar ou verificar sua conta do Mercado Pago, PagBank ou avisos no WhatsApp, entre direto em Integrações por este link:
> https://app.komafood.com.br/ir/config_integracoes

## 5. Produtos, preços e disponibilidade do cardápio
> Para cadastrar, editar preços ou pausar/ativar um item do cardápio, acesse direto a tela de Produtos:
> https://app.komafood.com.br/ir/cardapio_produtos

## 6. Complementos e opcionais (tamanhos, adicionais, bordas, marmitas)
> Para editar adicionais pagos ou escolhas de produtos, abra direto Complementos por este link:
> https://app.komafood.com.br/ir/cardapio_complementos

## 7. Promoções e vitrine
> Para criar ou ajustar promoções e itens em destaque no cardápio, acesse:
> https://app.komafood.com.br/ir/cardapio_promocoes

## 8. Impressora e KÔMA Print (Windows / Android)
> Para baixar o agente de impressão, parear a impressora ou checar o status da fila, entre direto em Impressão:
> https://app.komafood.com.br/ir/config_impressao

## 9. Abrir ou conferir o turno do Caixa (loja aparece fechada no cardápio)
> No KÔMA, o cardápio online só aceita pedidos quando há um turno de caixa aberto. Para abrir ou conferir o turno atual, acesse:
> https://app.komafood.com.br/ir/caixa_turno_atual

## 10. Link público e QR Code do Cardápio Digital
> Para copiar o link do seu cardápio ou baixar o QR Code para mesas e divulgação, acesse:
> https://app.komafood.com.br/ir/online_divulgacao

## 11. Mesas do salão e atendimento
> Para cadastrar ou ajustar suas mesas do salão, entre direto por este link:
> https://app.komafood.com.br/ir/config_mesas

## 12. Pedidos e fila de atendimento
> Para acompanhar pedidos recebidos (entrega, retirada e salão) no computador ou celular, acesse:
> https://app.komafood.com.br/ir/vendas_pedidos

## 13. Perfil e aparência do Cardápio Digital
> Para editar as informações e a aparência da loja no cardápio digital, acesse:
> https://app.komafood.com.br/ir/online_perfil

## Como orientar após o login
- A sessão só é reaproveitada quando está disponível no contexto em que o link abriu. Uma nova aba, o navegador interno do WhatsApp e o PWA instalado podem ter sessões separadas. Se aparecer o login, entre na sua conta e selecione o restaurante autorizado quando o sistema pedir. O link não seleciona outra unidade.
- Se o cliente já estiver com o Caixa aberto e autenticado no navegador, pode copiar o link e colar na barra de endereço **daquela mesma aba**. Abrir outra aba no mesmo navegador não reaproveita o login na versão atual.
- A URL não concede acesso e não tenta transferir a sessão de um navegador para outro.
- Se a conta, o plano ou a etapa de implantação não der acesso ao destino, o sistema mantém a navegação padrão autorizada. Não desative controles de acesso para abrir um link.
- [Incidente de perda de destino e critérios de validação](support-deep-link-incident-2026-12-01.md).
