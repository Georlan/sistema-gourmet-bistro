# Preparação iFood por ID (candidata local, não operacional)

## Fronteira

O onboarding comercial registra autorização manual Order/Events e vínculo inativo. A rota de liberação operacional rejeita qualquer solicitação. Importação comercial não homologada permanece bloqueada. O de-para operacional exige binding ativo e, pela interface, itens da fila de pedidos recebidos; o preflight comercial exige vínculo de catálogo anterior ao primeiro polling. Não resolver esse impasse ativando unidade real, usando credencial TEST em produção, inventando IDs ou lendo uma API não homologada.

## Fatia entregue: preview sem efeitos

- Recebe ID do restaurante (escopo da sessão), merchant UUID, ID da solicitação verificada, ID do vínculo, manifesto de caminhos UUID (1–3 níveis) e IDs locais exatos, fonte declarada e referência de evidência. A origem deve ser material autorizado pelo responsável; a função não valida autenticidade externa. Não receber credenciais.
- Confere solicitação verificada e único vínculo inativo, autorizado, comercial, de aceite manual, Order/Events e merchant exatamente iguais, recusando IDs protegidos.
- Reutiliza projeção canônica do de-para: produtos ativos, opções ativas/não arquivadas, grupo efetivo, conflitos/duplicatas, sem overwrite; exige pais no manifesto. Projeção não prova completude do catálogo externo.
- Devolve revisão determinística da solicitação/vínculo e preview, hash da referência, resultados e motivos; promotion=blocked, commercial_ready=false, applied=false. Nenhum vínculo, evento, receipt, credencial ou autorização gravados; nenhum HTTP externo.
- Endpoint de prévia autenticado POST /api/integracoes/canais/ifood/onboarding/preparacao/previa usa permissão existente configuracoes:administrar e tenant da sessão. Schema fechado aceita só merchant/onboarding/binding UUID exatos, source owner_authorized_manifest, ticket de 5–18 dígitos ou SHA256 de 64 hex como referência, lista path UUID/ID local. Sem corpo arbitrário, credencial, PII ou texto livre de evidência. Erros de validação não ecoam inputs; no-store. Sem promoção, UI de ativação ou escrita. Guard operacional inalterado.

## Etapas futuras, sujeitas a aprovação e provas independentes

1. Prévia administrativa/tenant com permissão específica, identificação da unidade e indicação explícita de origem do manifesto. Não fazer leitura de Catalog de produção antes de homologação/permissão; manifesto deve vir de fonte autorizada com UUIDs oficiais (sem inferir por nome/externalCode).
2. Confirmação do operador/superadmin sobre preview ID e revisão, releitura dos dados locais e evidências. Persistir rascunho de preparação separado dos vínculos operacionais, com histórico auditável de ator, escopo, origem, revisão e resultado. Nunca converter automaticamente prévia em vínculo operacional.
3. Promoção supervisionada somente após autorização operacional explícita, credenciais de produção por canal seguro, revisão da unidade, permissão iFood oficial, validação do catálogo/links e política de recovery. Provar deny cross-tenant/RLS, resposta antiga inaplicável, revogação, concorrência e atomicidade. Pinagem do merchant, teste oficial, caixa/Kanban, impressão e monitoramento continuam distintos. Preservar integrador atual, piloto desligado em qualquer falha.
4. Estado do operador: autorização manual → preparação de catálogo → pendências → readiness local → prova oficial → operação liberada. Nenhuma etapa anterior significa recebimento confirmado.

## Aceite da fatia

Testes: 23 SQLite de preparação + regressão de vínculo; duas provas FastAPI em PostgreSQL 17 migrado e role runtime sem SUPERUSER/BYPASSRLS com FORCE RLS, ambas verdes, zero skips. Preparação válida, bloqueio de promoção e ausência de mutação, manutenção do guard operacional, identidade divergente e outro tenant, IDs protegidos, binding ativado/revogado, grupo alterado, pai ausente, produto alheio, schema sem credencial e origem explicitamente não verificada. Antes de integração: revisão independente, checks no SHA final; rebase sobre main 57fd9bb9 após #2098/#2099/#2100. Gate focal PG em banco efêmero separado recusa skips. Nenhuma execução contra loja real.

## Sincronização: consulta separada de preparação comercial

A aba Sincronização consulta GET /api/integracoes/canais/ifood/operacao e apresenta autorização, ambiente do vínculo, pendências totais, idade da mais antiga e últimas evidências persistidas. Não executa polling, reprocessamento, promoção, presença, autoaceite ou chamadas automáticas de Merchant/Catalog. Histórico sem ambiente por evento não prova TEST/comercial, a comanda persistida não prova a tela Kanban e autorização não é heartbeat. A navegação de volta à prévia aparece apenas quando a autorização comercial tem vínculo inativo e escopo exato; não envia manifesto nem altera estado. Na troca de sessão, falha/reload do vínculo, a leitura anterior não é exibida como atual.

Prova local combinada (01/01/2027, árvore `28c59a684257`): 71 testes backend (SQLite + PG17 migrado/RLS, zero skips) e duas provas HTTP da preparação com role PG17 restrita (zero skips; 11 desse arquivo não selecionados); TypeScript sem erros; três novos unitários frontend verdes. Playwright nos fluxos reais simulados, 390/1366: 49/50 na rodada ampla, um timeout de carregamento da página anterior à aba Canais (tela branca), sem causa atribuída ao painel; repetição focal 4/4 verde incluindo esse cenário e integração da prévia/sincronização nos dois viewports. Provados GET sem chamadas automáticas de provedor, erro 403 sanitizado, CTA apenas navega, troca/reload sem fila antiga, rolagem de registros abaixo do dock sem corte, e controles de autorização da prévia preservados. Nenhuma tolerância de teste afrouxada. O timeout não reproduzido continua registrado; o CI do SHA final ainda é obrigatório.

Revisão independente da #2101 encontrou join incorreto da referência de marketplace: o ID canônico é o do lançamento, não o da comanda. O teste RED com IDs distintos devolvia 15h (referência direta legada) em vez de 19h (comanda canônica); corrigido ref→lançamento→comanda, tenant explícito em ambas as junções, compatibilidade direta legada apenas sem lançamento, refs órfãs e cruzadas não entram. Seis testes SQLite de observabilidade verdes após correção; caso PG17 atualizado integra gate remoto do novo HEAD.
