# KÔMA MCP — autorização e leituras operacionais

O backend expõe ferramentas de leitura em `/mcp`, no ponto de entrada ASGI já
existente. O padrão continua desabilitado; sem configuração, `/mcp` e
`/.well-known/oauth-protected-resource/mcp` retornam 404.

**Antes de mudar o emissor, leia [diagnóstico, testes, migração e rollback](SESSION_RELIABILITY.md).**
O Worker com nome “staging” é usado pelo backend de produção. Nome não prova
isolamento. Não usar esse recurso real como alvo de teste ou reconfigurá-lo para
homologar esta mudança.

| Configuração do backend | Contrato |
| --- | --- |
| `KOMA_MCP_ENABLED` | `true` no início do processo; padrão `false` |
| `KOMA_MCP_RESOURCE` | URL HTTPS canônica terminada em `/mcp`, igual a `RESOURCE` no emissor |
| `KOMA_MCP_ISSUER` | Identificador HTTPS exato; introspecção só em `/introspect` sob esse emissor |
| `KOMA_MCP_CLIENT_ID` | Cliente legado/primário autorizado |
| `KOMA_MCP_CLIENT_IDS` | Opcional: array JSON de clientes explicitamente autorizados; ausente preserva cliente único |
| `KOMA_MCP_OPERATOR_SUB` | Identificador estável do operador autorizado |
| `KOMA_MCP_INTROSPECTION_SECRET` | Segredo exclusivo de serviço compartilhado com o emissor |

O backend verifica **cada chamada** e preserva isolamento, auditoria e READ ONLY.
Acesso ausente/inativo/vencido ou vínculo divergente recebe 401. Escopo insuficiente
recebe 403. Falha temporária do emissor recebe 503 e Retry-After, sem desafio de
login. Novo consentimento só é necessário quando a autorização deixou de valer.

A entrada recomendada é `ops_read_journey` (`health`, `triage`, `qa`); as nove
ferramentas legadas permanecem compatíveis. Estado, horário/SHA, evidência,
cobertura e próxima verificação são explícitos. Saúde local, configuração de
catálogo, QA ponta a ponta e operação física são provas diferentes.

## Emissor de homologação isolada

O OAuth padrão usa consentimento com operador autenticado, PKCE S256, recurso
exato e cliente explicitamente permitido. Nenhuma segunda autenticação é criada.
O pacote `@cloudflare/workers-oauth-provider` fica pinado em 1.4.0 com uma extensão
mínima e testada, aplicada pelo `npm ci`, para recibos de refresh consultados
**depois** da autenticação do cliente/JWT. O teste cobre também `private_key_jwt`.

`staging/wrangler.durable.example.jsonc` cria autoridade com DO/SQLite, fila
serializada e persistência entre reinícios/releases. `wrangler.example.jsonc`
representa o caminho KV legado, preservado para compatibilidade e baseline.
Não alternar silenciosamente entre os dois armazenamentos. O exemplo Durable
traz a proposta de 7 dias de inatividade / 30 dias absolutos para novos vínculos
de homologação, ainda sem aplicação na nuvem.

| Variável do emissor | Contrato |
| --- | --- |
| `ISSUER`, `RESOURCE` | Emissor e recurso HTTPS exatos da homologação |
| `MCP_CLIENT_ID`, `MCP_REDIRECT_URI` | Registro legado de um cliente |
| `MCP_CLIENTS_JSON` | Opcional: objeto JSON `{client_id: [redirect_uri, ...]}`, até 16 clientes e 8 redirects por cliente |
| `GITHUB_OPERATOR_ID` | Operador permitido pelo ID imutável do GitHub |
| `GITHUB_CLIENT_ID` | OAuth App dedicado ao callback do emissor |
| `GITHUB_CLIENT_SECRET`, `INTROSPECTION_SECRET` | Secrets fora do Git |
| `GRANT_IDLE_TTL_SECONDS` | Inatividade finita para novos vínculos; padrão 3.600 s |
| `GRANT_MAX_TTL_SECONDS` | Prazo absoluto finito para novos vínculos; padrão 3.600 s, máximo 30 dias; nunca menor que idle |
| `OAUTH_AUTHORITY` | `legacy-kv` (padrão compatível, apenas `OAUTH_KV`) ou `isolated-durable` (apenas `OAUTH_STATE`, em homologação) |
| `OAUTH_STATE` | Namespace DO estável; não incluir release/SHA no nome do objeto |

A mera presença de `OAUTH_STATE` não ativa o DO. Configuração ambígua ou falha de transporte volta como 503 temporário, sem desafio de login ou fallback entre autoridades. O modo explicitamente isolado não autoriza usá-lo no emissor ativo.

Sem configuração de política, os prazos continuam acesso 600 s / vínculo 3.600 s.
Aumentar TTL não corrige a corrida de rotação nem prova suporte do cliente. Os
vínculos antigos preservam o prazo original. Secrets, cookies, códigos e tokens
nunca devem ir para Git, URLs próprias de diagnóstico ou logs.

Rode `npm ci && npm test` em `staging/`. O relatório vinculado contém o teste
ASGI/HTTP com duas expirações reais e as condições pendentes de Dot e migração.
