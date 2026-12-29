# KÔMA — contexto de trabalho

## Onboarding de restaurantes — caminho rápido obrigatório

- **Antes de qualquer novo cadastro/implantação**, leia `docs/operations/onboarding/fast-track.md`. O padrão é **primeiro acesso + cardápio configurável no celular**, depois autorização de trial e formalização comercial no momento exigível; NÃO confundir esses marcos.
- **Duas entradas de implantação:** o caminho manual rápido começa em `/comecar` e continua pelo painel. Para um briefing recebido por IA, use a prévia e o provisionamento idempotente expresso com `blueprint`. Os dois convergem no mesmo motor. GitHub fornece o contrato, e a API KÔMA aplica as escritas e o isolamento. Consulte o [guia de agentes](docs/operations/agent-operations-guide.md#implantação-por-ia-a-partir-de-um-briefing-completo).
- Reutilize tenants já criados, prefira o menor ID elegível sugerido (não force reutilização histórica sem necessidade), use dados mínimos e um único fluxo progressivo. Não transforme CPF/CNPJ, gateway SaaS, impressão Bluetooth ou integrações opcionais em requisito para a **preparação**, sem razão legal/operacional comprovada.
- **Nunca** forje contrato, consentimento, identidade, Pix, pagamento ou login de terceiro. A possibilidade de postergar dados fiscais/billing **para após o início do trial** é objetivo de produto a validar juridicamente e implementar com segurança, **não** autorização para ignorar controles atuais. Trial real só por liberação canônica explícita; preparação não consome dias.
- Verifique o percurso real no celular e se a política pública de pedidos coincide com o bloqueio backend. Uma entrega deve trazer `Concluído / Bloqueia agora / Pode ficar para depois`; cada bloqueio vira correção focal, PR, CI e merge seguro. Evite novas auditorias gerais e fluxos paralelos de cadastro.

## Cardápio — cadastro simples e limpeza obrigatória

- **Operações por intenção:** comece em `node scripts/ops-index.mjs find "<intenção>"` e `describe <id>` para localizar contratos canônicos de catálogo, configurações, onboarding ou suporte. A descoberta não concede escrita; use as permissões existentes, prévia vinculada à confirmação explícita e releitura após aplicar. MCP permanece read-only.

- Antes de adicionar/migrar produtos, tamanhos, sabores ou complementos, consulte `docs/architecture/cardapio-cadastro-simples-sem-redundancia.md`.
- **Nunca deixe registros redundantes apenas pausados após substituí-los.** Faça limpeza com verificação de referências: exclusão física somente se não houver histórico/dependências; caso contrário, arquive e oculte da gestão ativa preservando pedidos, fiscal e auditoria. Pausa temporária não é exclusão.
- Produto, variação (tamanho/sabor), escolha incluída e adicional pago são conceitos distintos. O dono deve configurar tudo em linguagem simples, sem hardcode de tenant, regex de nomes ou grupos técnicos artificiais. Regras avançadas devem ser opcionais.
- O agrupamento atual do ID1 é transitório; não confundi-lo com famílias nativas editáveis e não alterar a lógica específica da Marmitaria (P/M/G são produtos, limites por tamanho).

## Entrega e evidência

- Trabalhar em branch e PR; nunca fazer push direto em `main`, force-push ou contornar checks/proteção.
- Preservar alterações de outras tarefas. Integrar somente após revisão, checks obrigatórios verdes e autorização de merge.
- Testar mudanças de comportamento; distinguir observado, alvo, bug confirmado, intenção, hipótese e não determinado.
- Não corrigir uma diferença visual como bug sem evidência. Mudanças de produto exigem escopo aprovado.
- **Validação rápida padrão pré-PR:** `npm run focus:check` (detecta arquivos alterados e roda automaticamente apenas o necessário: `lint`/`test:unit`/`build` 1× se tocou frontend e `pytest <testes_afetados> -n 4` se tocou backend; adicione `-- --e2e` para rodar os specs Playwright focais com `--project=mobile-390 --project=desktop-1366 --workers=4`). Usar todos os 9 viewports apenas em mudanças de layout/CSS global. Manter fontes congeladas durante a execução; não reutilizar servidor de outra tarefa.

## Interfaces

Antes de projetar ou alterar interfaces, consulte `docs/design-system/DESIGN_SYSTEM.md` e os documentos especializados referenciados; preserve contratos, exceções de contexto e distinção entre direção e padrão validado.
- **Tema, isolamento e contraste (regras permanentes):** toda tela deve suportar claro e escuro com isolamento estrito `tenant + app` (`@koma:theme:v2:<app>:<tenantId>`, `@koma:theme:v2:super-admin`, `@koma:menu-theme:v2:<restaurantId>`), semântica operacional sem amarelo de baixo contraste, WCAG 2.2 AA medido sobre a composição real, tokens canônicos (`--koma-*`/`--kc-*`/`--km-*`, sem hardcodes dark-first), zero flash com `prefers-reduced-motion`, e gate obrigatório de matriz visual + isolamento. Detalhes canônicos em `docs/design-system/DESIGN_SYSTEM.md#regras-permanentes-de-tema-isolamento-e-contraste-wcag-22-aa`.

- Tema claro/escuro é uma preferência visual isolada por tenant autorizado e aplicativo; abrange shell, lateral, conteúdo, portais e estados. Não reutilizar a preferência de outro contexto nem confundi-la com a aparência pública da loja. Consulte [contrato de aparência e seus testes de aceite](docs/design-system/THEME_CONTRACT.md).
- Antes de alterar interface, registre o componente dono e o fluxo operacional real; teste claro/escuro, sem bypass, com dados sintéticos. Mudanças de tema, tokens ou CSS compartilhado exigem evidência de contraste composto, regressões de isolamento e navegação e a matriz de viewports do contrato. Resultado estático, screenshot isolado ou build verde não bastam.
- Identidade autoral e ativos: usar a assinatura, tokens e família de componentes existentes; criar ativos locais apenas quando melhoram reconhecimento ou compreensão, seguindo [catálogo e política de assets](docs/design-system/ASSETS.md) e `ASSET_PROVENANCE.md`. Não confundir presença no repo com direitos.



### Carregamento de telas — critério de aceite obrigatório

- Em toda tela nova ou alterada, mantenha a estrutura estável desde o primeiro quadro (título, navegação e espaço reservado para o conteúdo). Na primeira abertura sem cache, use um estado de carregamento coordenado para a área principal. Mostre os dados essenciais e seus controles juntos, sem montar cartões, linhas e botões um a um conforme cada resposta chega.
- Busque em paralelo os dados independentes. Só espere pelo que é necessário para usar a área principal com segurança (por exemplo, permissões e estado do turno). Não bloqueie o trabalho por causa de imagens, histórico ou detalhes secundários: eles podem chegar depois, em espaço reservado, sem deslocar o conteúdo nem mudar um controle de lugar. Não use um spinner geral para esconder uma sequência de chamadas que pode ser evitada.
- Em atualizações, preserve conteúdo útil, filtros, foco e rolagem da mesma conta quando seguro, sinalizando dados antigos quando necessário. Não deixe ações habilitadas com estado desatualizado ou ainda não confirmado. Separe carregamento, vazio e falha; falha crítica deve oferecer nova tentativa, sem deixar a tela em carregamento infinito.
- Para aceitar mudanças no carregamento, valide no navegador em celular (390 px) e desktop (1366 px) com cache frio, rede lenta, respostas em ordens diferentes e falha com nova tentativa. Cubra com regressão focal o bloco principal aparecer junto, não haver salto nos controles, pedidos de rede independentes não virarem uma fila e botões críticos não habilitarem cedo. No PR, registre evidência visual e tempo até a primeira ação útil, sem tratar só build verde como prova.


## Abrir somente o contexto da tarefa

| Tarefa | Abrir primeiro | Fonte de verdade / contrato |
|---|---|---|
| Criar Pedido | `backend/app/application/orders/` | `service.py` / `commands.py`; adapters em `backend/app/adapters/orders/` |
| Identidade / read models | `docs/architecture/orders_identity_memory.md` | identidade persistida, `src/domain/orderIdentity.ts` |
| Mesa / estado operacional | `docs/architecture/table_projections_memory.md` | `src/domain/operationalState.ts` |
| Caixa / Kanban | `docs/engineering/cashier-ownership.md` | Owners em `src/components/caixa/`; `src/domain/cashierOrderProjection.ts` |
| Integrações / outbox | `backend/app/adapters/orders/` e busca por `IntegrationOutbox` | adapter do canal e serviço de outbox existente |
| Impressão | `docs/engineering/universal-printing.md` | `backend/app/application/printing/`; bordas só declaram `PrintIntent` |
| Fiscal / NFC-e | `docs/architecture/fiscal-core.md` | `backend/app/fiscal/`, `backend/app/fiscal_models.py`; regra fiscal exige fonte oficial e vigência |
| Intenção de produto / backlog | `docs/architecture/product_intent_protection.md` | `docs/architecture/phase7_backlog.md` |
| Plano Mestre B0–B13 / evolução | `docs/architecture/GUIA_VIVO_EVOLUCAO_KOMA_B0_B13.md` | 14 blocos (B0–B13), 5 modelos de venda, 3 dimensões (original/ampliado/homologação) |
| Cardápio público | `src/cardapio/` | `docs/architecture/cardapio_delivery_presentation.md` e `cardapio_addons_direction.md` |
| Landing / dispositivos | `.cursor/rules/landing-device-mockups.mdc` | `docs/landing-*-mockup.md`; preservar visual 3D, alpha real e tela substituível |
| CI / governança | `.github/workflows/quality-gate.yml` | `docs/engineering/change-governance.md` |
| Rotas / aliases HTTP | `docs/engineering/route-ownership.md` | Um responsável por método/URL; preservar contratos e imports explícitos |
| Suporte rápido / Hotfix | `.agents/skills/koma-fast-support/SKILL.md` e `docs/operations/hotfix-emergency-playbook.md` | Classificação automática (`FAST`/`STANDARD`/`CRITICAL`/`INCIDENT`), `npm run ops:preflight`, worktree de `origin/main`, `focus:check`, 1 push, auto-merge e `production-smoke.mjs` |

## Eficiência sem regressão operacional (obrigatória)

- Pedidos de eficiência, economia, otimização ou refatoração significam preservar o comportamento existente. Continuidade da operação real tem precedência sobre redução de custo, consultas, commits ou linhas de código.
- Antes de alterar, registrar baseline, consumidores reais, contratos, timeouts/TTL, fila e versão instalada. Não pressupor que heartbeat online, HTTP 200, build verde ou menor consumo provam funcionamento.
- Simular isoladamente o fluxo completo e a passagem do tempo além dos TTLs afetados, com estado estável, mudanças de hardware, falha/reconexão, idempotência e isolamento. Não desabilitar proteções nem ajustar testes para esconder regressão.
- Preservar compatibilidade com agentes instalados; uma otimização de servidor não pode exigir atualização ou intervenção no restaurante sem escopo explícito.
- ID 6 é operação real protegida: nenhuma carga, pedido sintético, reimpressão, mudança de configuração ou escrita manual para testar. Usar fixtures locais; produção somente leitura para validação.
- Publicar por PR com checks relevantes verdes no SHA final, plano de reversão e acompanhamento do fluxo afetado após deploy, além do healthcheck. Considerar trabalhos acumulados e risco de duplicação antes de reativar consumidores.
- Se não houver evidência suficiente de preservação, manter a versão funcional e informar a limitação. Não declarar resolvido/publicado/impresso sem distinguir cada evidência; saída física exige confirmação própria.
- Seguir `docs/engineering/change-governance.md`; a regra também se aplica a configurações Railway/Supabase e ações fora do Git.

## Frugalidade de infraestrutura e custos mínimos (Regra de Ouro)

- O KÔMA opera em validação comercial; a meta inicial de hospedagem Railway é o piso Hobby de US$ 5/mês. Meta não é garantia de fatura nem teto que autorize interromper produção. Separar hospedagem, Railway Agent e custos externos.
- Toda decisão técnica e arquitetural DEVE buscar o caminho mais econômico possível. Proibido superdimensionar capacidade antes de validação comercial comprovada.
- Não criar, religar nem manter homologação permanente no Railway. Validar localmente e no CI, com dados isolados; ambientes temporários pagos exigem autorização específica, orçamento e remoção ao terminar. Nunca redirecionar testes destrutivos ou de carga para produção.
- Serviços temporários de teste, smoke ou validação devem ser destruídos imediatamente após o término do teste; nunca deixá-los persistindo na nuvem.
- Não manter bancos de dados ou caches duplicados sem consumidores ativos reais. Em produção, FastAPI consome Supabase diretamente; não alocar réplicas/volumes sem uso.
- Evitar polling agressivo sem backoff: rotas de polling de print agents, caixa e cardápio devem ser econômicas, coalescendo transações e evitando commits no banco sem alteração de estado.
- Hospedagem estática (Cloudflare Pages) deve ser preferida para frontends em vez de containers Node pagos no Railway.
- Compartilhar backend/banco entre tenants com isolamento; não criar serviço, banco, cache ou réplica por restaurante. Escalar por demanda medida, preservando filas duráveis, RLS e idempotência. Ver `docs/engineering/infra-frugal-capacity.md` para os marcos 1/10/100/1000.
- Preferir alertas de gasto; não usar limite rígido de Compute como substituto de otimização, pois ele derruba a operação. Railway Agent deve permanecer com orçamento zero salvo autorização de gasto específica.

## Invariantes essenciais

- AtendimentoMesa = sessão; Comanda = conta financeira; Lancamento = Pedido; Item = item do Pedido.
- ID técnico do Pedido ≠ ID da Comanda; `display_number` persistido ≠ número da Comanda. Não gerar sufixos no frontend.
- Produção, serviço e financeiro são dimensões independentes: PRONTO ≠ AGUARDANDO_PAGAMENTO.
- Preservar fatias Kanban: R$112 em preparo + R$48 prontos = R$160, sem duplicar R$160 nos dois cards.
- Uma Mesa agregada pode conter vários Pedidos; não identificá-la pelo primeiro lançamento.
- Compartilhar apresentação não unifica ações de Caixa/Garçom nem muda regras financeiras.
- Compartilhar impressão não autoriza bordas a montar texto térmico; política, documento e `PrintJob` pertencem ao Core de Impressão.
- Continuidade operacional tem precedência sobre frugalidade: nunca criar réplicas, bancos ou homologações caras sem necessidade justificada por demanda real de clientes.
- Extrair responsabilidade com estado, efeitos e contratos, não fragmentar JSX apenas para reduzir linhas.
- Preservar autenticação, idempotência, cleanup de subscriptions/timers e regras de SmartPOS/pagamento.
- Histórico e decisões extensas ficam nos documentos apontados, não no contexto obrigatório.

## Higiene de código e substituições

- Ao substituir um componente, rota, script ou asset, remova o legado no mesmo PR após verificar referências e histórico; não acumule arquivos órfãos ou previews temporários em `public/`. Caso o legado precise permanecer temporariamente, documentar finalidade, condição de retirada e risco.
- Preserve os guardrails automatizados de higiene, orçamento de bundle e proteção contra chunk skew (`tests/repositoryHygiene.test.ts`, `npm run audit:perf` cobrindo `scripts/audit-cashier-loading.mjs` e `scripts/audit-cardapio-loading.mjs`, `tests/b11-frontend-efficiency.test.ts` e `tests/pagesSkewIntegrity.test.ts`). Novas funcionalidades não podem introduzir polling ocioso, WebSockets duplicados, CSS operacional em `src/index.css` ou dependências pesadas no caminho crítico do Cardápio (`<= 860 kB` JS / `<= 300 kB` CSS) e do Caixa (`<= 950 kB` JS). Benchmark mobile reproduzível: `scripts/performance/cardapio-mobile-benchmark.mjs`.
- Scripts pontuais em `backend/tools/` só permanecem versionados se tiverem uso operacional recorrente ou auditoria/recuperação ativa; nunca remover utilitários ligados ao tenant ID 6 ou segurança sem confirmação explícita.
- **Diretriz permanente de segurança e autonomia:** preservar a autoridade máxima do proprietário, os poderes legítimos do Super Admin, a delegação a colaboradores e o desenvolvimento assistido por IA sem burocracia extra, backdoors, bypass global ou novos serviços/APIs de autenticação. Toda restrição de segurança exige testes negativos e positivos; bloqueio de operação autorizada é regressão funcional (ver `docs/engineering/change-governance.md`).
