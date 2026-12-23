# Sessão confiável do KÔMA MCP — diagnóstico e contrato de implantação

Data da inspeção: 05/12/2026. Horários de evidência abaixo em UTC.

## Conclusão e limite causal

A causa do `UNAUTHORIZED` observado no Dot antes da reconexão **não está comprovada**.
Não há evento histórico correlacionando aquela chamada, a renovação e o estado do
vínculo. Um 401 de discovery também é esperado e não prova queda de sessão.

Dois fatos foram comprovados independentemente do incidente:

1. O emissor realmente usado pelo backend de produção tem acesso de 600 s e
   vínculo de renovação **fixo** de 3.600 s. Renovar acesso não estende esse vínculo.
   Portanto, mesmo um cliente que renova corretamente perde a autorização ao fim
   de uma hora nessa política. Isso explica uma classe de reconexões, não permite
   atribuir a queda específica do Dot sem a cronologia correspondente.
2. A rotação da biblioteca 1.4.0 sobre KV pode devolver descendentes incompatíveis
   para chamadas simultâneas legítimas. A reprodução local fez quatro renovações
   do mesmo refresh token: quatro respostas diferentes e **3/4 descendentes
   recusados** na tentativa seguinte. A reprodução usa o rotador original da
   biblioteca; não prova que o Dot sofreu essa corrida.

## Versões publicadas e discovery

| Superfície | Evidência em 05/12/2026 |
| --- | --- |
| `origin/main` inicial | `7e6c5a2fffee3807b695c6ca0fe97fe07211225a` |
| Backend servido | `c106846f4634d9cce9ee521db175dfb5cf21dfcc`, confirmado pelo Railway e ferramenta de saúde |
| Deployment backend | `beb84d6d-adea-44eb-897b-809c7a5ad670`, SUCCESS; o deployment posterior de main foi SKIPPED |
| Emissor ativo | Worker chamado `koma-mcp-oauth-staging`, apontado pelo protected-resource metadata do backend de produção |
| Versão Worker | `b5876077-b9c5-43fc-8cb9-0dd68185710c`, 100%, publicado em 28/11/2026 17:49:27 |
| Código do Worker | Source map obtido pela API autenticada da Cloudflare: `worker.mjs`, `github.mjs`, `introspect.mjs` iguais à main inicial; runtime da biblioteca igual ao pacote stock 1.4.0 |
| SHA-256 do fonte `worker.mjs` publicado | `277775a792aadb910c26dc13e93cf04946053f94e003918830c7791bbcb3af3e` |
| Política publicada | `accessTokenTTL: 600`, `refreshTokenTTL: 3600`, sem `refreshTokenIdleTTL` |
| Armazenamento ativo | KV; sem Durable Object no emissor atual |
| Cliente registrado | CIMD anuncia refresh e `private_key_jwt`; identificadores, redirects específicos e chaves omitidos deste relatório |

O nome “staging” não isola esse Worker de produção. **Não foi republicado,
reconfigurado ou revogado nesta investigação.** Nenhum token de usuário foi
extraído ou usado fora do conector. As leituras administrativas do KV foram
restritas a metadados de validade e continuidade do vínculo, sem divulgar chaves,
identidade do operador, conteúdos criptográficos ou tokens.

## Rastreio do protocolo

```mermaid
sequenceDiagram
  participant C as ChatGPT (Work ou Dot)
  participant B as Backend MCP
  participant I as Emissor OAuth
  participant S as Estado persistente
  C->>B: descoberta/chamada sem credencial
  B-->>C: 401 + protected-resource metadata
  C->>I: discovery + authorize (cliente, recurso, escopo, S256)
  I->>S: consentimento e estado upstream vinculados ao navegador
  I-->>C: consentimento + identificação GitHub do operador autorizado
  C->>I: code + verifier + autenticação do cliente
  I->>S: vínculo e par acesso/refresh
  I-->>C: access_token + refresh_token
  C->>B: chamada MCP autenticada
  B->>I: POST introspect autenticado como serviço
  I->>S: validação do token para o recurso
  I-->>B: ativo, expiração e vínculos
  B-->>C: leitura limitada ou 401/403/503
  C->>I: refresh_token + autenticação do mesmo cliente
  I->>S: rotação persistente, sem novo consentimento
  I-->>C: novo par
```

PKCE S256 continua obrigatório. Cliente, redirect, emissor, recurso, escopo e
operador permanecem vinculados. O backend conserva a introspecção por requisição:
sem cache positivo de autorização ou modo fail-open.

## O que muda na implementação isolada

- `OAuthState`, um Durable Object por autoridade, serializa a operação completa
  do emissor. O adaptador SQLite oferece o subconjunto KV usado pela biblioteca
  pinada, com TTL lógico em todas as leituras, paginação e limpeza por alarm.
  Não depende da visibilidade eventual ou do limite de gravação por chave do KV.
- A fila tem limite de 32 operações. Corpos POST têm limite de 16 KiB. Falhas
  temporárias retornam 503 com `Retry-After`; não viram autorização negativa.
- Um recibo de renovação de 15 s, criptografado com AES-GCM, devolve o mesmo par
  para retries concorrentes/atrasados, inclusive após eviction e republicação.
  A próxima rotação do mesmo vínculo invalida os recibos anteriores; a validade
  do acesso é verificada pelo provider antes de reutilizar um recibo, respeitando
  revogação sem confiar em estado cacheado. Sua chave
  considera cliente, refresh, recurso e escopo. Não guarda JWT de cliente.
- **O recibo só é consultado após autenticação padrão do cliente e proteção de
  replay do JWT.** Assim, assertions `private_key_jwt` novas, com `jti` diferentes,
  convergem sem transformar o recibo em um bypass de autenticação.
- A biblioteca não oferece esse ponto de extensão público. `patch-provider.mjs`
  acrescenta apenas o hook após autenticação, mantendo o rotador e verificadores
  originais. `npm ci` aplica o patch automaticamente; versão, assinatura e export
  sentinela impedem upgrade silencioso. A mudança deve ser proposta upstream;
  remover o patch quando existir hook equivalente oficialmente suportado.
- A política opcional combina inatividade finita e prazo absoluto imutável,
  armazenado no consentimento. Defaults preservam 3.600/3.600 s; fixtures usam
  3.600/7.200 s para provar renovação além do prazo inicial sem token eterno.
  Novos valores **não foram aplicados** ao vínculo atual. Não há promessa de
  conexão permanente. A biblioteca exige pelo menos 60 s restantes para renovar.
- Cliente/operador retirado da configuração deixa de ser aceito. Renovar sob
  autoridade removida revoga o vínculo. Introspecção também verifica a autoridade
  configurada, mesmo antes de uma tentativa de refresh.
- Mais de um ChatGPT pode ser configurado explicitamente com `MCP_CLIENTS_JSON`
  e `KOMA_MCP_CLIENT_IDS`. Cada grant continua preso ao cliente que o obteve.
  Os valores legados de cliente único seguem funcionando. Nenhum cliente ou
  operador adicional foi habilitado nesta rodada.

## Decisões de erro e instrumentação

| Evidência | Resposta / ação |
| --- | --- |
| Ausência ou inatividade de acesso; expiração comprovada | 401; cliente tenta a renovação padrão quando tem refresh válido |
| `invalid_grant` por vínculo vencido/revogado ou autoridade retirada | intervenção/novo consentimento legítimo |
| Escopo insuficiente | 403 `insufficient_scope`; não repetir login sem mudança autorizada de permissão |
| Timeout, falha HTTP/transporte ou resposta malformada do emissor | 503 + Retry-After, sem `WWW-Authenticate`; preservar credenciais e tentar depois |
| Consulta válida sem registro na cobertura | `no_data`; não concluir ausência fora do escopo/RLS |
| Leitura não realizada, parcial ou indisponível | `not_verified`, cobertura e próxima verificação explícitas |

O backend registra `mcp_introspection`, motivo em categorias fixas, duração e ID
aleatório de requisição. Esse ID é enviado ao emissor. O Worker registra somente
endpoint permitido, fluxo (code/refresh/revogação), status, duração, backend de
armazenamento e o ID sanitizado. O hook OAuth registra categoria/motivo internos,
sem descrição arbitrária, claims, PII, código, token, URL completa ou cabeçalhos.
A configuração nova exige redaction de query string na Cloudflare, desliga
invocation logs e traces automáticos e conserva apenas os logs sanitizados.
O callback OAuth padrão transporta código na query; esse código não deve ir
para logs de plataforma ou exports de diagnóstico.

Para a próxima ocorrência, correlacionar essas três linhas: chamada de recurso,
introspecção e token endpoint. Medir `refresh sucesso/tentativas`, consentimentos
concluídos por vínculo e p50/p95/p99 de introspecção. Token ausente do armazenamento
pode significar TTL removido, revogação ou inconsistência: **não escolher uma
causa só por `active:false`**. Expiração/revogação requerem evento de ciclo de vida
ou cronologia de validade correspondente. Os logs históricos não têm isso.

## Ferramentas e jornadas de leitura

| Ferramenta existente preservada | Cobertura e uso |
| --- | --- |
| `ops_get_product_contract` | Declarações versionadas do produto; não comprova implantação |
| `ops_get_system_health` | Pool, WebSocket e outbox em memória; zero consultas DB |
| `ops_get_checkout_outcomes` | Agregado de desfechos, janelas 15/60/1440 min |
| `ops_get_print_flow_summary` | Fila/agentes agregados; não prova papel |
| `ops_list_restaurants` | Inventário limitado, máximo 100; usar somente quando precisar descobrir o alvo |
| `ops_get_restaurant_readiness` | Prontidão de um restaurante, contexto tenant e READ ONLY |
| `ops_preview_restaurant_provisioning` | Prévia sem escrita; sem iniciar implantação ou trial |
| `ops_verify_tenant_deprovision` | Auditoria de resíduos; sem excluir registros |
| `ops_get_catalog_modifier_anomalies` | Agregado parcial; não usar ausência de achados como prova universal |

`ops_read_journey` é a entrada recomendada independente de instruções particulares
à Komandinha. Consolida a composição das leituras sem remover nomes usados por
clientes existentes:

- `health`: estado/horário/SHA, evidências em memória, cobertura e próxima leitura.
- `triage`: exige `tenant_id`, reutiliza a prontidão já protegida, omite nome/slug
  e orienta a próxima configuração/verificação.
- `qa`: exige `tenant_id`, confere o catálogo/configuração persistidos, identifica
  o SHA do processo e mantém execução ponta a ponta/cliente/dispositivo como
  não verificada. Não faz implantação e não executa pedido.

Envelope: `state`, `observed_at`, `commit`, `evidence`, `coverage`,
`next_verification`. Leituras triage/QA compartilham a mesma cache de prontidão de
20 s; a fila verifica novamente a cache antes de abrir sessão. Sem novas tabelas,
escopo, permissões ou consultas globais. Um 403 de transporte significa falta de
permissão, não “sem dados”. Os nove contratos legados permanecem por compatibilidade;
não há evidência de consumidor suficiente para removê-los nesta rodada.

## Evidência de testes e custo

- Worker: modos KV legado, Durable/public PKCE e Durable/`private_key_jwt`.
  Dois vencimentos de 600 s por relógio virtual, um consentimento na jornada de
  continuidade, rotação, quatro chamadas simultâneas, retry perdido, eviction,
  republicação, suspensão de 30 min, renovação depois dos 3.600 s iniciais,
  prazo absoluto, revogação, retirada de operador e indisponibilidade.
- JWT inválido e replay do mesmo `jti` são recusados mesmo havendo recibo válido.
  Assertions novas para refresh igual convergem. PKCE/recurso/redirect/escopo
  inválidos não produzem autorização.
- Backend ASGI MCP + emissor HTTP local: acesso sintético de 60 s, duas esperas
  reais de 61 s, 401 de expiração seguido de refresh e 200 sem consentimento
  repetido. Revogação -> 401; vínculo vencido -> invalid_grant; emissor indisponível
  -> 503 sem desafio de autenticação; recuperação -> 200 com a mesma autorização.
- PostgreSQL 17 migrado local: fronteiras READ ONLY, timeout, role sem bypass RLS,
  tenant 101/102 e catálogo isolados. Container destruído após o ensaio.
- A latência de introspecção no runtime local fica na ordem de milissegundos;
  o teste publica n=20, p50/p95 por modo, além das durações de refresh. Esses
  números **não são SLA nem custo de rede de produção**. Não há medição isolada
  confiável da introspecção de produção nos logs antigos. Mantida a decisão de
  validar cada chamada até haver métricas de tráfego real da nova instrumentação.
- O conector Work foi chamado em 16:41:12, 16:47:56 e 16:58:34, todos com saúde
  normal e backend c106846f. O único vínculo observado permaneceu o mesmo, criado
  em 16:32:43 e com prazo 17:32:49. O acesso observado às 16:55 foi emitido em
  16:47:54 e venceu em 16:57:54; depois da terceira chamada o acesso foi emitido
  em 16:58:32, com vencimento 17:08:32. Sem pedido de reconexão nesta execução.
  Uma quarta chamada em 17:08:47 respondeu autenticada depois do vencimento
  de 17:08:32. O acesso novo foi emitido em 17:08:45, válido até 17:18:45;
  o mesmo vínculo e deadline permaneceram. O backend já servia b75f4ab547b8,
  publicado por outra mudança na main. Assim, houve continuidade após dois
  vencimentos de 600 s **observados previamente** (16:57:54 e 17:08:32), sem
  consentimento novo, inclusive através de uma publicação/reinício do backend.
  A quarta saúde foi `degraded`: p95 de espera do pool em 539,49 ms, zero
  timeouts, WebSocket/outbox normais. Isso é evidência operacional parcial,
  separada da autenticação bem-sucedida. As duas últimas chamadas completas
  levaram aproximadamente 4,48 s e 4,56 s pelo conector, incluindo eventual
  refresh e overhead do cliente; não são latência isolada da introspecção.
  Esses ensaios não validam o novo bundle em produção nem o Dot.
- Dot/Komandinha: o usuário informa que está ativo. Em duas inspeções, este Work
  recebeu Brave, MCP Apps e IAB, **sem superfície Dot**, e não há ferramenta para
  executar a Komandinha. Falta evidência do cliente Dot. Não está comprovada
  limitação de refresh do Dot; ausência de acesso de teste não é falta de suporte.

## Reprodução

```sh
cd integrations/mcp-oauth/staging
npm ci
npm test
cd ../../..
ENVIRONMENT=test DATABASE_URL=sqlite:///./synthetic-mcp.db PYTHONPATH=backend \
  python -m pytest backend/tests/test_engineering_mcp.py backend/tests/test_mcp_oauth_lifecycle.py -q
KOMA_MCP_REALTIME_QA=1 ENVIRONMENT=test DATABASE_URL=sqlite:///./synthetic-mcp.db PYTHONPATH=backend \
  python -m pytest backend/tests/test_mcp_oauth_lifecycle.py -q -s
```

O modo de relógio acelerado e upstream GitHub fictício só existe no bundle de
fixture. Não há parâmetro HTTP de relógio ou bypass de GitHub no Worker entregue.
O gate instala e testa o emissor; a suíte completa de backend também instala as
dependências de fixture. Não usar `npm ci --ignore-scripts`: o build deve falhar
sem a extensão autenticada verificada.

## Migração e rollback propostos — não executados

1. Aprovar o código/CI e a política finita para novos vínculos. Não misturar isso
   com ampliar acesso: manter operador, scope e clientes atuais. O exemplo Durable contém uma proposta revisável de
   inatividade de 7 dias e máximo de 30 dias; sem configuração os defaults
   continuam 1 hora. Nenhum desses valores foi aplicado na nuvem.
2. Criar somente homologação isolada com recurso sintético, usando
   `staging/wrangler.durable.example.jsonc`. Não aplicar a configuração ao Worker
   atual conectado ao backend de produção. Manter namespace e nome `issuer-v1`
   constantes entre releases. Configurar secrets fora do Git e conferir a versão
   do bundle/namespace pelo provedor. Validar Dot e Work separadamente por dois
   vencimentos reais no alvo de homologação.
3. Para preservar vínculos existentes na eventual migração, manter o mesmo issuer,
   resource, client IDs, operador e prazos. Fazer transferência administrativa
   controlada dos registros KV ainda válidos para o DO, com TTL restante original,
   sem divulgar tokens. Pausar mutações durante o corte e verificar contagens e
   deadlines, evitando snapshot que reanime algo revogado. **Essa ferramenta de
   migração ainda não foi implementada e é condição para corte sem reconectar.**
   Não fazer fallback KV/DO de leitura ou gravação: revogação não pode ter duas
   fontes de verdade. Aumentar política só para consentimentos novos.
4. Após validação dos clientes e autorização específica de produção, publicar
   somente por PR/revisão/checks. Conferir SHA, versão Worker e namespace ativo;
   acompanhar refresh/consentimentos/falhas por mais de duas janelas de acesso.
5. Rollback de código depois do corte deve continuar usando o mesmo DO e os
   registros atuais. Guardar um bundle de rollback compatível com DO. Voltar ao
   Worker/KV antigo depois de novas rotações ressuscita estado obsoleto e **não é
   rollback seguro**. Se precisar voltar ao armazenamento anterior, fazer a
   transferência reversa controlada dos registros atuais, preservando revogações.
   Sem prova de consistência, suspender o MCP com 503 e restaurar o armazenamento;
   não orientar reconexão em massa para esconder o incidente.

Ainda pendente para fechar a missão end-to-end: homologação Cloudflare isolada,
execução no Dot, exportação/importação segura para migração sem perda de vínculos,
medição de introspecção em tráfego real e revisão no SHA final. Esta entrega não
promete conexão permanente nem autoriza alteração em produção.

## Referências oficiais consultadas

- [Autorização MCP](https://modelcontextprotocol.io/specification/latest/basic/authorization):
  descoberta, vinculação ao recurso, PKCE, refresh e distinção 401/403.
- [Autenticação ChatGPT](https://developers.openai.com/plugins/build/auth):
  autenticação padrão, cliente persistente, rotação e homologação.
- [Durable Object SQLite](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/):
  persistência transacional e consistente por objeto.
- [Alarmes](https://developers.cloudflare.com/durable-objects/api/alarms/):
  limpeza com TTL lógico independente da execução do alarme.

## Resultado local no código entregue

- `focus:check`: **30 passed**, compilação backend e suíte focal em quatro workers,
  repetido depois de atualizar a branch sobre main `b75f4ab5`.
- Worker: **5 passed, 0 failed, 0 skipped**, após `npm ci` limpo, incluindo
  private_key_jwt e rejeição de recibo depois de revogação.
- ASGI + HTTP em relógio real: **1 passed em 123,46 s**; duas renovações 2/2,
  zero consentimentos repetidos; refreshes locais 9,14 ms e 14,07 ms.
- PostgreSQL 17 migrado: **2 passed, 0 skipped**; container removido.
- Introspecção local n=20 por modo Durable: público p50 2,79 / p95 3,85 ms;
  private_key_jwt p50 3,30 / p95 6,14 ms. Amostras de fixture, sem custo de rede real.
- Ruff focal, `git diff --check`, `npm audit` (zero vulnerabilidades) e build
  Wrangler `--dry-run` passaram. Não houve publicação por esse comando.

Os checks remotos e o SHA final são consultáveis no PR. Aprovação/CI não substituem
as pendências de homologação hospedada, Dot e migração preservando vínculos.

## Checkpoint de continuidade: seleção explícita da autoridade

Em 05/12/2026, a leitura de deployments na Cloudflare voltou a mostrar a versão
`b5876077-b9c5-43fc-8cb9-0dd68185710c` em 100%; o backend saudável chamado
pelo próprio Dot já reportava `328ba13e481e`. Essas versões pertencem a
superfícies diferentes. Não inferir a troca do emissor pelo SHA do backend.
O Dot conseguiu usar a saúde em memória e o agregado READ ONLY sem reconectar
nessa leitura; a ferramenta `ops_read_journey`, presente no código, não
estava anunciada no catálogo de ferramentas desse Dot. Isso não equivale a
rejeição da sessão. A consulta per-tenant das outras duas jornadas não foi
executada em produção.

Nesta revisão, configurar um binding DO por engano não muda o armazenamento.
Modo ausente mantém a configuração instalada se houver somente KV. A
homologação isolada declara `isolated-durable` e tem somente DO; modo
desconhecido, modo incompatível ou dois bindings não são aceitos. Um erro de
transporte retorna 503 temporário, com `Retry-After` e sem desafio OAuth, e
não aciona outro armazenamento. Isso protege a seleção de autoridade; não é
implementação de transferência de vínculos, prova de isolamento de um deploy
ou confirmação de refresh no celular.

**Condição de corte:** além de homologar o novo bundle isoladamente, demonstrar
que todas as mutações e revogações do KV foram drenadas e reconciliadas, que
o snapshot é consistente e que prazos absolutos e revogações sobreviveram.
O KV tem visibilidade eventual; esperar um intervalo fixo ou ver duas listagens
idênticas não prova consistência. Não executar exportação de dados ativos,
alteração de bindings ou troca de rota enquanto isso não estiver demonstrado.
Também não confundir serialização no DO com transação única de todo o provider:
validar interrupção entre gravações antes de qualquer corte. Rollback depois
do corte precisa usar o mesmo estado atual do DO; nunca restaurar KV obsoleto.

Fonte da limitação: [consistência no Cloudflare KV](https://developers.cloudflare.com/kv/concepts/how-kv-works/).

## Checkpoint KÔMA MCP V2 (07/12/2026)

- **Multi-operador / multi-cliente:** emissor DO (`worker.mjs`, `operators.mjs`, `authority.mjs`) suporta múltiplos operadores com perfil RBAC (`founder`, `engineering`, `support`, `onboarding`, `commercial`, `marketing`, `automation`) e lista configurável de clientes autorizados (`KOMA_MCP_CLIENT_IDS`), mantendo inatividade de `7 dias` e validade absoluta de `30 dias` (sem tokens eternos).
- **Migração controlada KV -> DO SQLite:** `integrations/mcp-oauth/staging/migration.mjs` (validado por `migration.test.mjs`) exporta vínculos e revogações válidas para o Durable Object SQLite e suporta rollback preservando revogações sem invalidar operadores já consentidos.
- **Cliente local:** `scripts/lib/mcp-oauth-client.mjs` executa renovação preemptiva com singleflight, backoffs em `429`/`503` e zero loops falsos de keep-alive.
- **Isolamento de produção:** o Worker ativo `koma-mcp-oauth-staging` (`b5876077`) não foi alterado nem republicado nesta entrega; o cutover aguarda autorização explícita do fundador após conferência dos checks.
