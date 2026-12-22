# KÔMA — contrato de produto: cadastro simples, sem redundância

> Decisão do proprietário em 07/11/2026, após homologação do restaurante ID 1 (JE Lanches). Este documento é a regra de trabalho para o cardápio, inclusive em futuras implementações feitas por IA.

## Princípio

O administrador de restaurante deve conseguir montar e manter o cardápio **sem conhecer tabelas, SKUs, modificadores ou regras de banco**. Um cadastro tem uma única fonte de verdade. Não criar grupos, produtos paralelos ou campos de escolha para contornar problemas da interface. O cliente deve tomar poucas decisões, com nomes legíveis e preços corretos.

## Vocabulário canônico (sem confundir conceitos)

1. **Produto** é o que o estabelecimento vende (por exemplo, Batata Frita Tradicional, Pastel Médio, Pastelão). Identifica preparo e apresentação.
2. **Variação do produto** é uma versão vendável da mesma oferta (tamanho 200/300/400 g, sabor, embalagem), com seu preço e, quando necessário, identidade operacional de SKU. A gestão deverá mostrá-las *dentro de um único cadastro de produto*, mesmo quando o backend persistir SKUs separados para estoque, relatórios ou pedidos.
3. **Complemento ou escolha incluída** altera ou compõe o produto sem cobrar valor extra: ponto da carne (mal passado, ao ponto, bem passado), molho incluso, proteína ou acompanhamento já previsto no preço. Não confundir "opcional/obrigatório" com "pago/grátis": são eixos independentes.
4. **Adicional pago** é uma escolha que acrescenta valor ao produto, como bacon extra ou ovo extra; o preço e a quantidade devem ser explícitos no pedido e conferidos no Order Core. Não criar um segundo produto só para representar um adicional.
5. **Pausa** = indisponibilidade temporária reversível. **Remoção/Exclusão** = sair do cadastro ativo e da gestão operacional; não pode significar simplesmente "pausar".

## Regra de deduplicação obrigatória

Quando uma implantação/refatoração substituir um cadastro redundante, **o registro antigo deve ser removido como parte da mesma entrega**, e não deixado apenas pausado para sempre. O fluxo é:

- Auditar as referências antes de modificar: pedidos, itens, pagamentos, fiscais, estoque, campanhas, modificadores, imagens e outros vínculos.
- Se não houver uso histórico nem dependências: excluir o registro obsoleto e os grupos/opções exclusivamente ligados a ele, em transação segura, com snapshot de auditoria e contagem pós-operação; não apagar arquivos de imagens reutilizados por produtos válidos.
- Se houver pedidos, uso fiscal, conciliação ou qualquer vínculo histórico: **não executar hard-delete**. Arquivar o registro de forma irreversível para os canais e ocultá-lo da listagem normal do dono, mantendo acesso histórico/auditável. Distinguir claramente *arquivado* de *pausado*; não reativar registros obsoletos por engano.
- Não apagar nem modificar produtos ativos que tenham propósito próprio. Bloquear a migração caso os fatos do banco divirjam do plano; nenhuma alteração entre tenants.
- Não supor que dois produtos com nomes semelhantes são redundantes; comparar identidade, preço, composição e uso antes de mesclar.

**Aplicação registrada no ID 1:** 7 produtos legados (1 batata e 6 pastéis), 3 grupos antigos de tamanho e 7 opções foram removidos de fato em 08/11/2026 após verificar 0 usos históricos, mantendo 36 produtos ativos e auditoria `SUPERADMIN_JE_LEGACY_CATALOG_HARD_DELETE`.

## UX para quem cadastra

Padrão de edição sugerido (mobile-first):

1. Nome, categoria, descrição e foto do produto.
2. "**Esse produto tem tamanhos ou sabores?**" — botão Adicionar variação. Linhas com *nome da variação, preço, disponibilidade*; um único card de produto na gestão e na vitrine. Opções sem variação dispensam essa etapa. Para manter consistência, não usar um grupo comum de Complementos como mecanismo oculto de tamanho.
3. "**O cliente pode personalizar?**" — duas possibilidades claras: escolhas incluídas (R$ 0) e adicionais cobrados (R$ > 0). Exemplos reais, não terminologia técnica.
4. "**Precisa escolher?**" — presets: opcional (até uma escolha), obrigatório (uma escolha); limites min/max e múltiplas escolhas ficam em Avançado. Regras aplicam-se apenas aos produtos aos quais o grupo está vinculado.
5. Teste de preview do cliente antes de publicar: abrir card, variante, total, adicionar à sacola. Uma família nunca é enviada ao checkout como SKU fictício.

## Arquitetura e limites de implementação

- **Feito no ID1:** o cardápio público já agrupa batatas por tamanho e pastéis por tipo/sabor, mas a regra foi identificada por nomes e restaurante ID 1. Isso é **ponte transitória**, não a implementação final multitenant.
- **Pendente — prioridade arquitetural:** família/variações explícitas e configuráveis no backend e na gestão; vínculos estáveis por IDs, não regex de nome, IDs fixos do JE Lanches nem grupos de Complementos disfarçados. O agrupamento público, destaques, recomendações, Caixa, impressão, estoque, relatórios e checkout precisam ler a mesma configuração canônica.
- Separar *finalidade* (produto, variação, personalização inclusa, adicional cobrado) de *obrigatoriedade* (mínimo e máximo) e *precificação* (preço base e acréscimo), sem inferir finalidade somente de nome.
- Na Marmitaria, tamanhos P/M/G permanecem **produtos**, com regras de composição por produto/tamanho e grupos compartilhados de Proteínas/Guarnições/Saladas, como já homologado. Para cuscuz, tapioca e outros itens avulsos, use **Novo produto → Outro produto**: escolha uma categoria comum e confira o turno; o novo produto começa pausado. Para reutilizar um item, use **Adicionar produto existente** em vez de recadastrar. Não extrapolar um modelo de variantes para quebrar essa regra ou os modos Hambúrguer/Pizza.
- Qualquer alteração no motor: PR focal, testes de preço e seleção, compatibilidade do Order Core, isolamento tenant, publicação verificada; nunca apagar referências históricas nem inventar preço.

## Definição de concluído

Um dono deve cadastrar "Batata Frita" uma vez, adicionar 200g/300g/400g e seus preços na mesma tela, configurar separadamente molhos gratuitos ou extras pagos, ver **um** card na gestão e na vitrine, concluir um pedido válido com preço e SKU corretos, e não encontrar produtos/grupos antigos esquecidos. Isso ainda exige a etapa de famílias editáveis; esconder SKUs por CSS não conclui o trabalho.

### Troca de cardápio publicado

A publicação manual e a troca do conjunto ativo só prosseguem quando a nova seleção tem produto avulso ativo com preço válido ou oferta vigente com componentes à venda. Caso contrário, a seleção vigente é preservada, sem notificação de mudança. Antes de substituir, o Caixa informa quais cardápios saem, a contagem de itens avulsos à venda e o aviso sobre preços pendentes. O cadastro de rascunho e a pausa de produtos continuam disponíveis.

Editar um cardápio não altera os publicados. Em **Gerenciar**, a nova seleção só é aplicada na confirmação. Tanto a seleção de vários cardápios quanto **Publicar só este** usam `PUT /produtos/menus/ativos` com `{"ids": [...], "expected_active_ids": [...]}`. A expectativa inclui o principal em primeiro lugar, exatamente como lido no catálogo. No mesmo bloqueio por restaurante, o servidor rejeita uma seleção antiga com `409` sem gravar e não republica um conjunto inalterado nem troca seu principal. O formato legado de lista e o endpoint legado de publicação individual permanecem; a interface nova não recua para eles se a API ainda não aceitar a publicação conferida. Nome igual não identifica produto: itens distintos preservam SKU e preço, e apenas o mesmo SKU compartilhado é deduplicado.

### Reutilizar produtos entre cardápios

Em Produtos, selecione um cardápio e use **Adicionar produto existente**. A inclusão não publica nem ativa cardápios ou produtos, e não altera preço, foto, complementos ou histórico. No editor de produto avulso, **Disponível em** permite rever todos os vínculos. Quando dois cardápios ativos oferecem o mesmo produto, o cliente vê apenas um item. Produtos com variações permanecem no cardápio da família nesta etapa; o cadastro dedicado de tamanhos de marmita não muda.

Ao buscar na lista de Produtos, um cadastro já existente sem nenhum cardápio também aparece como **Sem cardápio**, mesmo quando só há um turno. Use **Incluir em [turno]** para criar apenas o vínculo, sem duplicar nem reativar itens pausados. O cadastro dedicado de tamanhos de marmita ou de famílias não oferece essa ação.

O vínculo principal legado é preservado e os demais são associações do mesmo restaurante. A vitrine, o Caixa, o Garçom e a validação de pedido consideram qualquer vínculo ativo, sem duplicar o SKU. O editor de vínculos bloqueia a retirada do último produto vendável do conjunto publicado; a mensagem orienta a incluir outro item com preço primeiro. A migração é aditiva e não reclassifica dados existentes. Em reversão, preserve a tabela de vínculos para não perder as inclusões; não faça downgrade destrutivo depois de uso em loja. Horários automáticos, vitrines separadas e cobrança não fazem parte desta etapa.

### Retomar criação de um grupo de complementos

Em **Complementos → Novo Grupo**, a interface evita dois envios no mesmo gesto. Se o servidor não confirmar, **Conferir cadastro** repete o envio original, sem mudar o conteúdo nem cadastrar outro grupo. É preciso confirmar o resultado para abrir outro cadastro. A tentativa fica na aba (incluindo recarga quando o armazenamento de sessão está disponível), separada por restaurante e operador. Não é transferida entre navegadores ou dispositivos.

O `POST /cardapio/modificadores/grupos` permanece disponível para consumidores antigos. No `POST /cardapio/modificadores/grupos/criacao-confirmada`, com `X-Idempotency-Key` obrigatório (UUID por intenção), após autenticação e permissão de catálogo o backend grava o grupo e o recibo no mesmo commit, sob a trava de catálogo do restaurante. O mesmo UUID e conteúdo devolvem a resposta original, inclusive se o grupo foi depois editado ou arquivado; isso não recria nem republica o grupo. Se o conteúdo mudar, o servidor recusa a chave com `409`; cadastros intencionalmente parecidos usam UUIDs diferentes. O recibo guarda a assinatura do conteúdo e a resposta, não o payload original nem credenciais. Não expira automaticamente durante a vida do restaurante: remover recibos enquanto clientes podem repetir chaves reabre a possibilidade de duplicação.

Publique preferencialmente a migração e a API antes da interface nova. Se a interface chegar antes ou a API for revertida, a rota nova será recusada com 404/405 e a intenção fica pendente, sem recorrer à rota legada. Preserve os recibos na reversão de aplicação; não faça downgrade da tabela após uso.
