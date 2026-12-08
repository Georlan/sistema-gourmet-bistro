# iFood Food — da homologação ao piloto

## Comprovado
- [x] O Portal iFood aprovou Events e Order do KÔMA PDV. Isso não concede Catalog, Financeiro, Logística nem acesso a lojas reais.
- [x] #1790 entregou o mapa multicanal e impediu atribuição de entregador local a entrega do parceiro.
- [x] #1789 integrou a base homologada na main (`0c6f46d7`): ingestão durável antes do ACK, reconciliação de mutações incertas, pedidos agendados, cancelamento e taxa pré-paga separada.
- [x] No #1794, a bancada isolada validou intenção de conexão inativa, mapeamentos e fila de produtos/complementos: sem vínculo não cria comanda; depois do vínculo cria uma; replay não duplica. Provedor simulado, não homologação externa.
- [x] Em 08/12/2026, o Portal iFood confirmou a geração de um pedido FOOD na loja de teste `4374668`: `a0264e29-d24f-41b9-ad4e-b86cf8e2e498`. A busca por esse pedido nos logs dos dois apps do portal não retornou eventos na janela consultada. Geração não prova ingestão, ACK ou entrada no Caixa.

- [x] Controle histórico no sandbox oficial: [PR #1749](https://github.com/Georlan/sistema-gourmet-bistro/pull/1749) registrou ACK após persistência, uma comanda preservada após reinício, aceite no Caixa e despacho até DISPATCHED. Esse ensaio antecede #1794; não valida a versão nova.
- [x] #1793 e #1794 integrados juntos na main (`04eaaf0b`); [convergência da publicação aprovada](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/47983057726). O piloto segue desativado por padrão.

## Antes de operar
- [ ] Confirmar a credencial do **app de teste** por meio seguro e parear o consumidor supervisionado ao UUID da loja de teste, não ao código numérico mostrado no portal. Rodar um único consumidor em bancada. Verificar se o pedido gerado ainda está disponível; se expirou, gerar outro só com a bancada pronta e começar com um item já mapeado. Guardar evidências de evento → persistência → ACK → uma comanda no Caixa → aceite manual → preparo → pronto → finalização; testar cancelamento em cenário separado.
- [ ] Provar recebimentos no Caixa: pago no iFood não é cobrança local nem repasse recebido; dinheiro na entrega segue em aberto; mistos e formas sem classificação válida ficam em revisão. Validar taxa, totais e ausência de duplicação. A tela de configuração não prova aplicação completa desse contrato.
- [ ] Validar de-para de produtos/adicionais e recuperação da fila com o provedor oficial, sem depender de recaptura indefinida de pedidos antigos. Não prometer sincronização de catálogo sem acesso ao módulo.
- [ ] Confirmar o credenciamento profissional no perfil e na resposta dos chamados existentes, sem duplicar solicitação. Aviso automático de encerramento não comprova migração nem reemissão de credencial. Antes de produção, substituir a credencial exposta e registrar a nova no gestor de segredos.
- [ ] Com aval do Georlan e da loja piloto, pedir permissão no portal; obter aprovação do responsável, novo token e confirmar vínculo para o par exato. Não ativar loja operacional, pedido ou cobrança real antes do aval.
- [ ] Antes de ativar: confirmar SHA em execução, aceite manual, um único poller, alertas de atraso e fila, plano de parada/reconciliação e retorno ao Portal do Parceiro. Assinar a conferência do primeiro turno antes de ampliar.

[Runbook do piloto](piloto-ifood-food.md) · [Contratos](contratos-ifood.md).
