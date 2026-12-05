# Etapa 4.1 · Revisão transacional do checkout

A referência examinada foi `30762774`. O backend foi integrado sobre `1c18a1bf`, preservando as entregas paralelas. Em PostgreSQL 17 isolado, o GET apresentou R$ 35 e R$ 40. Uma segunda conexão atualizou os preços para R$ 37 e R$ 38 antes do POST. O total continuou em R$ 75 e a API anterior gravou os novos preços com HTTP 201.

## Contrato v1

O GET público anuncia `revisao_checkout_versao: 1`. Cada SKU e promoção elegível recebe uma revisão determinística dos termos usados pelo checkout. A revisão do SKU vincula tenant, identidade do produto, preço efetivo e regras dos grupos aplicáveis, incluindo limites por tamanho e a precificação meio a meio. A promoção vincula composição, quantidades, brinde, vigência e preço. A escolha dos componentes usa as posições das linhas já adotadas pelo checkout.

O POST pode incluir `revisao_checkout`. Cada linha leva SKU, quantidade, revisão do catálogo e as opções em ordem, incluindo grupo, preço em centavos e repetições. A intenção vincula modalidade, composição escolhida, cupom e uso de cashback. Frete, cupom, cashback e total são comparados individualmente. O servidor obtém todos os preços e saldos da base. Um produto avulso sem relação com a seleção não altera a revisão.

O serviço compara itens antes de distribuir preços promocionais, compara os valores com a cotação materializada e confirma novamente depois do consumo condicional de cupom. A gravação consome essa cotação, inclusive se outra conexão editar o catálogo depois da leitura. Uma edição anterior à leitura autoritativa precisa coincidir com a revisão ou a tentativa é rejeitada. A operação continua com as regras existentes de disponibilidade e de movimentação de insumos no aceite. Saldo físico de insumo baixo, isoladamente, não é uma nova regra de bloqueio de catálogo.

## Recuperação

HTTP 409 vem com `checkout_revisao_alterada`, o motivo e, quando disponíveis, os itens e valores atuais. A transação comercial volta atrás antes de pedido, cobrança, baixa de estoque ou impressão. A cota de proteção contra abuso continua contabilizando a tentativa. A interface conserva o contato, a sacola e as escolhas de confirmação, destaca a divergência e aguarda nova revisão explícita. O GET pré-envio continua no primeiro envio. Uma tentativa já submetida conserva o corpo comercial e a chave para recuperar o pedido mesmo após alteração do catálogo.

A chave de uma compra versionada vincula a identidade do cliente autenticado. O servidor identifica a compra já confirmada antes de aplicar as novas condições de catálogo e devolve o pedido original. Clientes anteriores conservam o fingerprint, códigos e regras originais, incluindo a proteção de total quando o enviam. A revisão completa por linha exige o v1. A API vem primeiro na publicação. A reversão, se necessária, começa pela interface.

## Testes e medição

No ensaio com RLS, o POST concorrente antigo retornou 201. O POST v1 retornou 409 detalhando as duas linhas e preservou os efeitos comerciais. Duas submissões com a mesma chave e uma edição após a cotação foram testadas em conexões separadas. A revisão independente em PostgreSQL cobriu Pix simulado concorrente e retomada de timeout ambíguo. O provedor simulado recebeu a mesma chave nas duas chamadas concorrentes e materializou uma cobrança, um pagamento e um intent. Uma tentativa com revisão vencida fez zero chamadas.

O recorte de Retirada com duas linhas reutiliza as leituras existentes, com o mesmo número de commits bem-sucedidos. Compare os contadores do mesmo cenário na planilha da entrega. Os tempos locais servem à bancada e são sensíveis a aquecimento e concorrência do host.

[API #1713](https://github.com/Georlan/sistema-gourmet-bistro/pull/1713) · [Relatório da Etapa 4](encerramento-performance-etapa-4.md) · [Complemento de homologação física](homologacao-fisica-etapa-4-1.md)
