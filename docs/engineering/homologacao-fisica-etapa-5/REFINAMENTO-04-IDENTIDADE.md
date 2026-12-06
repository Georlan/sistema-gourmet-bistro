# Refinamento 04 — identidade dos pedidos sem leituras por status

06/12/2026. Continuação da correlação de cancelamento do PR #1733.

## Causa e correção

O adaptador de mesa buscava `/atendimentos/mesas/{id}` sempre que a referência do array `orders` mudava. Atualizar o pedido ou receber uma nova representação da mesa alocava outro array, mesmo preservando as mesmas Comandas e Lançamentos. O endpoint é a fonte dos números persistidos; os números não dependem do status ou pagamento.

O efeito passa a depender da composição de IDs de Comanda/Lançamento, ID da mesa e credencial da sessão. Mantém a fonte original, cancelamento de respostas antigas e fallback legado. Novo lançamento na mesma conta, mudança de conta/mesa, transferência ou sessão continuam invalidando a leitura. Não há novo cache, TTL, timer, polling ou numeração inferida no cliente.

## Evidência

- Red: uma atualização de status aumentou leituras de família de 2 para 4 no browser.
- Green focal: status pronto/entregue/preparando não relê família; um lançamento novo na mesma conta relê e apresenta o número persistido 24-C, mobile e desktop.
- Galaxy USB + KDS desktop local, cargos distintos: mais 30 cancelamentos confirmados; 30 GETs de pedidos e **zero GET de família durante os cancelamentos**. Um item ativo final continuou protegido e o KDS refletiu os 30. Comparação anterior imediata: 30 cancelamentos tinham 30 GETs de pedidos e 60 GETs de família.
- Com a mesa aberta, novo lançamento C gerou **uma** leitura de família e apareceu como **113-C** no Galaxy e no KDS. Não precisou recarregar ou reabrir a mesa.

Raw: `outputs/refinamento-02/samples-identity.json`, `identidade-novo-pedido.json`, capturas e gates correspondentes. A primeira extensão do script concluiu os 30 cancelamentos, mas interrompeu ao exigir `display_number` no POST. Esse campo é opcional; o POST respondeu nulo e a fonte persistida consultada pelo produto tinha 113-B. Não foi classificado como defeito. A repetição focal criou lançamento C distinto, consultou a identidade persistida e confirmou ambos os terminais, sem repetir cancelamentos.

A instrumentação adicional acompanha consumo/JSON também nas respostas clonadas. Essa duração inclui leitura do corpo e JSON; não equivale a CPU pura. DOM/próximo frame continuam separados, mas commit/CPU React ainda não foram isolados. Latência permanece exploratória, sem comparação causal sob gates concorrentes.

Não há novo ID HF aprovado, homologação de rede ou produção. Nenhuma impressão física, cobrança ou escrita em restaurante real. RT02–RT05 preservados e Etapa 6 bloqueada.
