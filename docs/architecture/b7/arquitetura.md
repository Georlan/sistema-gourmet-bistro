# B7 · Integração oficial iFood

> Registro histórico da fundação técnica em dezembro de 2026. As lacunas abaixo descrevem a implementação da época, não a situação atual. Consulte o [estado vigente do B7](../GUIA_VIVO_EVOLUCAO_KOMA_B0_B13.md#b7--integrações-oficiais-com-marketplaces-foco-principal-ifood) e as [evidências posteriores](tasklist-operacao-ifood.md).

Base `ed7f512472497c2b2ca9a161487fceca9013437c`. O primeiro recorte é o cliente centralizado e os contratos verificáveis em bancada. O [contrato comercial](../../../product-contract.json) mantém `connect_ifood` indisponível e não comprável. A [matriz de contratos](contratos-ifood.md) registra fontes, permissões, homologação e condicionantes B14. A [pesquisa aplicada](pesquisa-aplicada.md) registra as escolhas de operação e recuperação.

## Autoridade

| Dado ou comando | Autoridade e efeito |
|---|---|
| IDs de merchant, pedido e evento | iFood fornece. O KÔMA valida a associação local autenticada e emite IDs operacionais próprios. |
| Valores, descontos, patrocínio e cobranças ao consumidor | O snapshot comercial de iFood é a autoridade para pedidos importados. O Caixa usa os valores confirmados para esse canal. |
| Aceite, cancelamento e atualização externa | O operador inicia comandos autorizados no KÔMA. Um evento ou consulta ao iFood confirma o efeito externo. |
| Preparo, impressão e estoque | O núcleo KÔMA coordena as etapas locais e publica seus eventos. A projeção iFood mantém estado externo e divergência. |
| Preço e disponibilidade por canal | A regra do canal é configurada no KÔMA com de-para explícito. O iFood confirma a versão publicada ou a divergência. |
| Entrega | A parte indicada em `deliveredBy` conduz sua operação. A integração usa transições de expedição compatíveis com essa modalidade. |
| Pagamento e repasse | Order e Financial informam fatos distintos. O financeiro B8 concilia os pagamentos e repasses efetivos sem duplicar cobrança ou receita. |

## Fronteiras de implementação

1. `IfoodAPI` emite e reutiliza o token centralizado por aplicação no processo. Verifica a identidade da loja e do pedido, consulta Events com filtro explícito e envia ACK em chamada distinta. `ifood_webhook.py` verifica a assinatura sobre bytes originais. `ifood_event_payload.py` distingue eventos de pedido e presença. `ifood_order_payload.py` valida fatos comerciais, itens, pagamentos e agendamento.
2. O vínculo local deve identificar aplicação, ambiente, merchant e tenant. A integração resolve o tenant pelo vínculo vigente e autentica antes de aceitar o evento. Uma loja só deve sinalizar presença com vínculo autorizado e operacional. O receptor responde 202 ou confirma polling após persistência do inbox, inclusive em replay já confirmado. O início da transação ocorre depois do HTTP externo e a confirmação antes do próximo HTTP externo.
3. O consumidor carrega detalhes fora da transação, verifica merchant e ID e valida de-para. A mesma transação deve aplicar pedido, referência externa, efeitos locais e estado do inbox ou deixar o evento recuperável. `MarketplaceProviderAdapter`, `ExternalOrderReference`, `OrderApplicationService` e o outbox existentes são a base. Eventos novos, erros de mapeamento e conflitos de estado precisam de diagnóstico auditado.
4. A criação atual usa catálogo, taxa, mínimo e regras de promoção do canal próprio, trunca quantidade ao persistir itens e reconstitui origem legada `cardapio` na leitura. O adapter atual grava o payload bruto e encerra a transação. Essas fronteiras precisam de um contrato de importação com snapshot monetário, escopo transacional explícito, política de retenção e compatibilidade dos read models antes de acoplar o iFood ao KDS, Caixa e estoque. Testar divergência de preço, referências concorrentes, ausência de endereço para logística iFood e pedidos agendados retidos até a janela.
5. Uma atualização local pode originar comando de outbox. `202` externo mantém o comando em confirmação pendente. Um timeout ambíguo exige observar o fato externo antes de emitir nova mutação. Após autorização ou cancelamento externo, transições tardias não podem desfazer estado terminal. Comandos de impressão usam o Core Universal de Impressão vigente.

## Recepção durável e preparação do consumo

`IfoodEventIngress` recebe um mapa de lojas ativas já resolvido localmente para uma única aplicação. Em polling, filtra por merchant, agrupa por tenant, confirma no banco e abre o ACK depois de encerrar a sessão. Em webhook, verifica assinatura antes de decodificar, permite presença granular somente para lojas ativas e só termina o recebimento de pedido após commit. A migration `20261204b7ifood1` aplica FORCE RLS e concede SELECT e INSERT à role de execução. Repetições mantêm o primeiro envelope por tenant, merchant e evento. O vínculo persistido, o endpoint e o agendamento do polling dependem de autenticação e configuração do ciclo de conexão.

`decide_ifood_status` projeta estados externos confirmados. Um fato terminal conflitante ou um avanço com data anterior exige reconciliação. Solicitações de cancelamento são fatos distintos do cancelamento confirmado. `resolve_ifood_catalog` resolve caminhos explícitos de UUIDs por tenant e loja, preserva valores e recusa vínculos ausentes ou ambíguos. O processamento, as validações locais de catálogo e a transação com o pedido canônico ainda precisam ser conectados a esses contratos.

## Verificação da bancada

Os testes em `backend/tests/test_ifood*.py` usam fixtures sintéticas, relógio injetável e `httpx.MockTransport`. Exercitam protocolo HTTP, renovação e concorrência do token, respostas inválidas, assinatura, identidade, normalização de modificadores e valores comerciais. A simulação de recepção verifica replay depois de um ACK falho e rollback antes do commit. O gate PostgreSQL testa deduplicação concorrente e RLS com role restrita. O [Guia Vivo](../GUIA_VIVO_EVOLUCAO_KOMA_B0_B13.md) mantém a pontuação verificada até os gates operacionais.

O [benchmark de recepção](benchmark-ingress.md) mede throughput e latência até o ACK. Os inserts em lote preservam um commit por tenant e reduzem round trips em cargas com mais de um envelope por loja.
