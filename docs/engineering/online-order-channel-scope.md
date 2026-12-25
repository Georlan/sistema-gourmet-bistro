# Modalidades online e PDV (25/12/2026)

A reauditoria da tela Início detectou que o PUT `/api/online-orders/order-types` da #2042 alterava `ConfiguracaoRestaurante.tipos_pedido_ativos`, usado também no PDV. Em uma loja sintética, retirada web e balcão aceitaram antes da alteração (201); ambos passaram a negar após desligar Retirada (409). Não foi executado em produção.

## Contrato

- `tipos_pedido_ativos`: política global existente; permanece a fonte do PDV e de suas modalidades.
- `tipos_pedido_online_ativos`: restrição exclusiva do cardápio web. NULL herda a política global; lista explícita é intersectada com a política global, nunca amplia as modalidades permitidas. A migração só adiciona coluna nullable: nenhum backfill nem reset. Alterações globais já feitas pela versão anterior não são recuperadas automaticamente.
- PUT online exige `expected_types`, comparação com o conjunto atual sob bloqueio de linha, e rejeita atualização desatualizada (409). Clientes antigos sem a precondição recebem 422, evitando sobrescrita silenciosa; recarregar o painel. Auditoria registra antes/depois e autor. A interface espera confirmação do servidor e desabilita a ação durante a requisição.
- Read model por modalidade web usa a mesma política server-side para aceitação imediata, além da configuração global/online. Pausa afeta todas as modalidades do cardápio, inclusive consumo no local online. Não significa fechar a venda presencial/PDV. Caixa fechado, bloqueio de preparação/fechamento e delivery desativado são motivos distintos. Agendamento continua a seguir o contrato separado já existente.
- Public menu expõe apenas modalidades efetivamente configuradas para web e usa a política de aceitação atual; nenhuma razão interna/identidade de operador é inserida no contrato público. Aviso de pausa anterior permanece como histórico (apresentação pode normalizar texto legado).

## Gate antes de publicar

Provar PostgreSQL local/CI com migração e RLS, sem dados de restaurantes reais. Confirmar dois operadores; pedido web negado e balcão aceito quando retirada web desligada; checkout e status coerentes durante pausa/caixa fechado e delivery desativado. Testar versões mistas: frontend novo deve recusar controle sem status/contrato confirmado; frontend antigo não pode alterar política global. Merge protegido, aprovação visual em QA e smoke da main após deploy. Não restaurar listas globais por dedução: qualquer ajuste de loja anteriormente afetada depende de auditoria e autorização individual.

Este recorte não implementa pausa individual programada, integração remota com marketplaces, nem condiciona o desfazer de uma pausa global à versão. Esses itens continuam separados.

**Rollback após uso:** versões anteriores a `20261225webmodes1` ignoram a preferência web e o downgrade apaga a coluna. Depois de qualquer ajuste real, não faça downgrade nem copie preferências web para a política global. Priorize correção adiante ou rollback compatível que preserve coluna e política; o teste isolado de ida/volta não prova reversão sem perda após uso.
