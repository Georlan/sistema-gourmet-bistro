# Modelo de atendimento presencial (decisão de produto, 25/12/2026)

O dono de uma dark kitchen pode começar apenas com retirada/entrega e depois abrir um salão sem reprovisionar o restaurante, mudar seu plano ou apagar histórico. Perfil de cozinha (pizzaria, marmitaria etc.) é independente do modelo de atendimento.

## Fonte de verdade

- `ConfiguracaoRestaurante.tipos_pedido_ativos`: modalidades globais. `consumo_local` permite atendimento presencial com ou sem mesas. NULL legado mantém comportamento anterior até o operador escolher explicitamente. O cadastro manual do Super Admin e o express gravam a mesma política inicial; o primeiro acesso mantém a confirmação das modalidades. Não deduzir salão pelo nicho, plano, usuário ou número de mesas.
- `tipos_pedido_online_ativos`: restrição do canal web, intersectada com a configuração global. Na transição de dark kitchen (lista global explícita sem consumo local) para presencial, se o canal web ainda herda a lista global, preserva-se a lista web anterior. Se havia preferência explícita de consumo web em um salão já desativado, ela não é reativada implicitamente. Ativar presencial não liga automaticamente QR/consumo local online. Configurações especializadas, mapa de mesas, taxas, horários, impressão, equipe, assinatura e dados anteriores permanecem intactos.
- `PUT /caixa/configuracoes/atendimento-presencial`: somente admin/gerente autorizados, sem modo suporte; `{enabled, expected_order_types}` sobre lista global bruta ou NULL. Rejeita lista desatualizada (409) ou desativação da última modalidade. Alteração da lista sob lock, log imutável com ator e antes/depois, broadcast de atualização. Não inicia trial nem habilita recursos não contratados. Seleção de modalidades inicial e ajuste Super Admin seguem motor canônico, com mesma proteção para evolução do consumo web.

## Preservação operacional

Desligar presencial impede novos pedidos de mesa pelo PDV, garçom (lançamentos legado e com complementos) e reabertura de comanda local encerrada. Retirada e entrega mantêm regras próprias; login não é revogado. Consulta, pagamento, cancelamento, conclusão e replay idempotente de comandas já abertas não perdem acesso. A UI deve ocultar salão/mesas/ações correspondentes quando não houver trabalho local pendente, preservar visibilidade do trabalho antigo até concluí-lo e não sugerir novos lançamentos. Funcionalidades do App do Garçom continuam sujeitas às permissões e ao plano existentes; ativar o salão não concede entitlement.

## Gate

Loja sintética dark kitchen cadastrada com entrega/retirada: nada de mesas geradas ou trial iniciado por configuração. Ativar presencial mantém web local desligado, configurações anteriores e catálogo. Comanda presencial nova válida apenas quando habilitado; garçom autenticado não abre nova comanda nem lança itens quando desativado, mas consegue consultar/solicitar conta e repetir a mesma operação idempotente. Reabilitar sem recriar restaurante. Em modelo somente presencial, desativar exige ao menos outra modalidade global habilitada. Verificar configuração e locks de PostgreSQL/RLS no CI protegido antes de publicar.
