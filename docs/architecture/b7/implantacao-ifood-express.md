# Implantação expressa de restaurantes que já vendem no iFood

Escopo fundador (26/12/2026): manter o cadastro tradicional de quem não
tem iFood e economizar o preenchimento de quem já vende no marketplace.
A implantação é preparação; não é contratação, liberação do trial nem
ativação do recebimento de pedidos.

## Uma jornada, duas entradas

- **Começando do zero:** /comecar mantém o assistente e o motor de
  provisionamento progressivo atuais.
- **Já vendo no iFood:** identificar a unidade; se já houver tenant KÔMA,
  reutilizá-lo (não criar conta/restaurante/contrato de novo). Se não houver,
  usar o pré-cadastro existente, aprovação e verificação de unidade.
- Super Admin pode registrar a preparação de um tenant existente com
  responsabilidade e autorização registrada pelo operador. CNPJ + merchantId
  conferidos, permissões e isolamento existentes, sem alterar contatos,
  acesso, dados comerciais, binding ou pedidos. O mesmo request segue a
  fila canônica; não confundir declaração do operador com aprovação do iFood.

## Importação e sincronização: matriz de autorização

| Etapa | Reutilizar | Limite atual |
|---|---|---|
| Dados da loja | perfil e horários do onboarding rápido; `get_merchant` no adapter oficial | Sem Merchant homologado não consultar nem preencher dados remotos; cadastrar dados confirmados pelo responsável. |
| Cardápio assistido | `QuickMenuImportModal`, parser texto/CSV, APIs de importação em lote/rascunho; fonte autorizada pelo lojista | Não cria vínculos iFood por nome ou URL; categorias, imagens e regras de adicionais não comprovadas ficam para revisão. |
| Cardápio oficial | `/api/integracoes/canais/ifood/catalogo/importar/previa` e `/aplicar` (serviço existente) | Não é leitor remoto; exige Catalog autorizado, resolve produtos normalizados e sinaliza conflitos. Não marcar como homologado. |
| Vínculos | fila de pendências e de-para manual existente | O pedido é fonte de identidade dos caminhos: item UUID, opção e customização. Não presumir que Product ID ou ExternalCode é Item ID. |
| Operação | Order + Events, inbox/outbox, Caixa/Kanban | Piloto desligado; precisa vínculo, mapeamento e preflight no destino. |

## Próxima fatia de Merchant/Catalog

1. Merchant: confirmar loja vinculada (não cadastrar nova conta iFood);
   apresentar prévia de dados disponíveis, modalidades, horários e status,
   apontar divergências com o KÔMA. Importar apenas campos confirmados.
2. Catalog v2: listar catálogos/contextos e categorias com itens; obter
   estrutura completa quando necessário. Conservar separadamente item, product,
   categoria, opções/grupos e contextos. Fonte oficial:
   https://developer.ifood.com.br/en-US/docs/food/guides/modules/catalog/endpoints
3. Prévia por unidade e contexto, reaproveitar importador existente; não
   substituir preço local por preço iFood silenciosamente. Sem inventar
   preço/descrição, disponibilidade ou foto; detectar conflitos e deixar
   famílias, pizza e combos sem conversão inequívoca pendentes.
4. Critérios: cenário com item em dois contextos, preços/status distintos,
   sem duplicar produto; reimportação idempotente, alterações locais preservadas,
   escopo errado/revogação não pode ler/escrever; simular falha de autenticação,
   429 e retomada em QA. Exigir homologação oficial com interface funcional
   também criando/alterando catálogo, não apenas consultas GET.
5. Publicar só após os checks, validação visual e homologação dos escopos;
   importação em rascunho não abre cardápio nem recebe pedido.

## Operação e próximos módulos

Merchant + Catalog são prioridade para implantação; Order/Events para fluxo
de pedidos. Financial tem homologação separada; Shipping para contratar
entrega iFood, inclusive canal próprio quando elegível; Logistics para fluxo
da frota própria; Review e Analytics para reputação e indicadores agregados.
Não usar APIs de varejo (Item/Promotion/Picking) como se fossem Food.

Referência: https://developer.ifood.com.br/en-US/docs/getting-started/homologation/categories

No primeiro turno não desligar integrador anterior; seguir
[piloto e reversão](piloto-ifood-food.md). Não criar serviço adicional por loja.
