# Sistema de design KÔMA

Fonte de referência para novas interfaces e evolução das existentes. O inventário inicial foi levantado em 02/11/2026; **não trate aquele commit como estado atual nem como homologação visual**. Antes de criar ou ajustar telas, confira a implementação vigente na `main`, os tokens de `src/styles/komaFoundation.css` e `src/index.css`, e os contratos específicos de cada módulo. As orientações abaixo são direção de trabalho, não declaração de que todas as telas já as implementam. Padrões de operação aprovados, contratos de domínio e acessibilidade prevalecem sobre migrações puramente visuais. Mudanças em produção devem preservar tenant, pagamentos, estado operacional e continuidade.

**Estados de decisão:** existente = implementado no código apontado; direção = especificação deste documento para trabalhos futuros, ainda não demonstrada em todas as telas; exceção = regra contextual preservada; legado = ainda existe, sem recomendação de expansão. Não atribuir aprovação histórica a decisões novas. Quando mudar uma regra, atualizar esta fonte e os consumidores afetados.

## Identidade e perfis

KÔMA é claro, ágil e caloroso; a marca menta convive com superfícies discretas, tipografia legível e informação concreta. O produto deve permitir trabalhar com rapidez sem esconder o que é necessário para uma decisão. Cada elemento destacado precisa ajudar a identificar, decidir ou agir.

- **Compra:** descoberta, fotografia autorizada, produto, preço, disponibilidade e escolhas; aceitar identidade do restaurante sem perder legibilidade. Imagens não devem encobrir preço nem induzir disponibilidade inexistente.
- **Operação:** estado, identificador e próxima ação; alta densidade quando necessária, alvos confortáveis e retorno imediato. Garçom, Caixa e Entregador têm tarefas e semânticas diferentes.
- **Gestão/análise:** filtros compreensíveis, períodos explícitos, alinhamento e comparação de valores; contexto e ausência de dados devem ser distinguidos de zero.

## Tipografia

**Existente:** `--koma-font-body` = Inter, `ui-sans-serif, system-ui, sans-serif`; `--koma-font-display` = Space Grotesk, `sans-serif` em [`komaFoundation.css`](../../src/styles/komaFoundation.css). Inter serve a texto, controles e dados; Space Grotesk a títulos e identificadores com hierarquia. `src/index.css` carrega ainda Montserrat, Bebas Neue e JetBrains Mono: são dependências e usos existentes, não remover sem inventário; monoespaçada é para códigos técnicos e casos já específicos, não regra universal de preço. Fontes externas precisam de revisão de licença, privacidade e medição antes de hospedar ou substituir.

**Direção para novas telas:** usar a mesma escala entre perfis, escolhendo poucos níveis; valores em CSS px para 16 px de referência, escaláveis com `rem` e preferências da interface. Pesos 400 para leitura, 500–600 para rótulo/ação e 700 para títulos; evitar sintetizar pesos não carregados. Line-height e tracking abaixo são pontos de partida, não justificativa para truncar informação.

| Papel semântico | Família | Tamanho / linha | Peso / tracking | Exemplo |
| --- | --- | --- | --- | --- |
| Título de página | Display | 28/34 desktop; 24/30 mobile | 700 / -0,02em | Pedidos |
| Título de seção | Display | 20/26 | 600 / -0,01em | Salão |
| Título de card | Display ou corpo | 16/22 | 600 / normal | Pedido #24 |
| Corpo e campos | Inter | 16/24 | 400–500 / normal | Endereço e instruções |
| Texto compacto | Inter | 14/20 | 400–600 / normal | Operador, horário, ações |
| Metadado | Inter | 12/16 | 400–600 / normal | Tempo e informação auxiliar |
| Valor/identificador | Inter ou display | 16/22 ou 20/26 | 600–700 / normal | R$ 112,00; mesa 07 |

Números comparáveis usam `font-variant-numeric: tabular-nums`; alinhar valores à direita em tabelas e manter moeda e sinal junto ao valor. Em cards, usar alinhamento consistente com a leitura e nunca confundir total da mesa com fatia do pedido. Mobile não deve reduzir corpo apenas para caber; quebrar linhas, reorganizar ou ocultar somente informação secundária recuperável. Preserve controles de aumento de fonte e teste conteúdo longo. Legado contém tamanhos e pesos fora da escala; migração é incremental e não deve mudar números operacionais.

## Cor, contraste e estados

**Contrato obrigatório (decisão 26/12/2026):** [Aparência isolada e validação de tema](THEME_CONTRACT.md). Claro e escuro são experiências completas, e não apenas cores de conteúdo. Preferência é isolada por tenant e aplicativo. A lateral, cabeçalho, rodapé, painéis, diálogos, overlays, gráficos e interações devem resolver tokens no mesmo escopo visual. A aparência pública da loja é independente. Não adotar a implementação atual como precedente quando viola o contrato.

**Inventário atual:** a fundação compartilhada dos valores claros/escuros, ação, foco e perfis é [`komaFoundation.css`](../../src/styles/komaFoundation.css); estados gerais adicionais estão em [`src/index.css`](../../src/index.css). Referência da marca `#05c49d` não é automaticamente a cor de todo botão. Para ação principal use `--koma-action-bg` com `--koma-action-text`, hover e foco correspondentes ao tema; compra usa seus próprios tokens. Ação secundária é neutra e distinguível, sem competir com a principal. Perigo exige rótulo e confirmação proporcional à consequência.

Exemplos calculados para cores sólidas, sem transparência: texto `#071c17` sobre `#05c49d` **7,91:1**; branco sobre `#00745f` **5,73:1**; `#b5c3bf` sobre `#192d24` **7,99:1**. Não extrapolar para hover, gradiente ou camadas translúcidas sem medir a composição real. Meta [WCAG 2.2 AA](https://www.w3.org/TR/WCAG22/): texto normal ≥4,5:1; texto grande ≥3:1; componentes e indicadores de estado necessários ≥3:1 contra cores adjacentes. Foco visível e não encoberto; testar teclado. Alvo mínimo 24×24 CSS px ou exceção aplicável; preferir ≥44×44 em ações touch críticas. Estados devem incluir texto ou símbolo além de cor. Não padronizar o significado de uma cor entre contextos: cores de mesas do Garçom são exceção operacional preservada. Em ambos os temas, evitar amarelo luminoso e texto claro sobre fundo claro; âmbar/ocre de atenção deve ser legível e jamais confundir aviso, seleção ou ação. Medir o par efetivo, inclusive fundo composto, estado de foco, hover e superfície herdada, conforme o contrato de aparência.

## Hierarquia, espaço e profundidade

**Direção:** título e dado que identificam o trabalho primeiro; ação principal junto ao conteúdo que ela afeta. Dado financeiro crítico e erros devem ser explícitos; não repetir contagens já visíveis nem criar badges ou ilustrações sem função. Agrupar por proximidade, não por caixas aninhadas. Tabelas e listas preservam contexto e unidades.

Usar base de 4 px: 4–8 dentro de controles, 12–16 entre elementos relacionados, 16–24 entre cards e 24–32 entre seções, ajustando densidade e espaço disponível. Esses intervalos são direção, não tokens de geometria universal já implementados; em grades existentes preservar o comportamento validado. No Caixa, separar fundo, coluna e card por superfície/borda suave; elevar apenas camadas interativas, popovers e diálogos. Usar raio coerente com o componente, sem atribuir o mesmo raio a tudo. Sombra discreta comunica camada, não decoração. Gradiente de ação de compra é exceção existente; blur, transparência e brilho não devem prejudicar leitura nem aparecer por padrão. Transições curtas devem explicar mudança de estado, respeitar `prefers-reduced-motion` e permitir resposta imediata em dispositivos limitados.

## Componentes e padrões

Consultar [inventário e contratos](COMPONENTES.md) antes de criar. Reutilizar quando função, interação, acessibilidade e dados coincidirem; especializar composição e comportamento quando diferirem. Uma aparência semelhante não autoriza unir estado financeiro, ações ou projeções. Modais precisam de nome, foco inicial e contido quando modal, Escape quando seguro e retorno ao gatilho; avisos devem dizer o que ocorreu e o que fazer. Não inventar sucesso, usar skeleton apenas enquanto carrega e diferenciar falha, vazio e dados antigos.

## Assets

Consultar [catálogo](ASSETS.md) e [proveniência](../../ASSET_PROVENANCE.md). Asset é opção, não obrigação; usar logomarca correta ao fundo, evitar ilustração atrás de informação, marcar decorativos com `alt=""`. Não incorporar fotos de clientes ou marcas de terceiros sem direitos. Status informado como oficial não substitui evidência de cessão. SVG local simples serve a marcas e ícones; para fotografia, escolher formato responsivo e dimensões adequadas, preservando qualidade e procedência. Não duplicar assets de produção na biblioteca.

## Acessibilidade, performance e responsividade

A tela deve funcionar com teclado, nomes acessíveis, foco visível e erros associados a campos. Em layout pequeno, preservar tarefa, informação e áreas seguras; avaliar zoom, texto ampliado, teclado virtual e barras fixas. Não assumir que uma captura comprova acessibilidade.

Compartilhar a leitura no responsável existente por recurso e tenant; invalidar após mudança autoritativa, coalescer eventos e cancelar/listeners ao desmontar. WebSocket/SSE e reconciliação são complementares: preservar recuperação de rede, intervalo e frescor necessários. Reduzir trabalho em abas ocultas quando seguro; não reduzir verificação de pagamento ou entrega sem comprovar contrato. Usar lazy loading de rotas e imagens fora da tela, reservar dimensão, priorizar seletivamente imagem crítica e evitar dependências pesadas sem medir. Não apresentar economia estimada como medida. Mais detalhes em [economia e continuidade](PERFORMANCE.md), [baseline](BASELINE.md) e [comparação visual](VISUAL-2026-11-02.md).

## Anti-ruído e evolução

Evitar cartões dentro de cartões, chamadas genéricas, gradientes, ícones, números e animações apenas decorativos. Um título descreve a tarefa; uma ação diz o que faz; um estado informa o fato e o próximo passo. Testar novos componentes nas condições reais de uso antes de chamá-los globais. Documentar divergência justificada, origem dos assets, versão e evidência; preservar exceções aprovadas e registrar pendências em vez de fingir uniformidade.


## Painéis gerenciais e tela Início (anteriormente Hoje)

Em dashboards operacionais, prefira uma faixa de indicadores dividida por linhas e uma hierarquia clara, em vez de cards flutuantes equivalentes. Use números tabulares, rótulos curtos, variação com base e corte escritos. Quando a interação tiver efeito real, um indicador pode selecionar a métrica de um gráfico; não invente destinos nem ações. Metas sem definição e alertas sem ocorrência não ocupam espaço. Alertas confirmados são linhas compactas, com severidade textual e acesso à tela responsável. Gráficos simples usam posição/comprimento, eixos e unidades explícitos e detalhe por toque/teclado; preservar eixos/séries rotulados quando necessários para métricas diferentes, sem biblioteca desnecessária, gradiente ou animação decorativa; valores negativos não são truncados. Distribuições ficam em listas densas, com valor e percentual somente quando matematicamente interpretável. Utilize tokens existentes, raio de aproximadamente 8 px, padding de 12–16 px e alvo de toque confortável. Preserve o padrão das áreas vizinhas e exceções já validadas; migração incremental, sem reestilizar telas alheias à entrega. Na largura 360 px, priorizar operação e informação imediatamente útil; manter números essenciais na primeira leitura possível sem sacrificar rótulos ou controles, com composição validada pelo fundador. Dados oficiais, permissões, vazio, falha e reconciliação permanecem contratos obrigatórios.

### Notação analítica e decisão (24/12/2026)

Consultar [Ciência aplicada à operação e à gestão](../architecture/analitica-tatica-e-gerencial.md). Início usa comparações de períodos equivalentes e não gera alerta baseado em variação bruta. A composição #2046 adotou filtro único e panorama de vendas; validar definição, corte, privacidade, ausência de base e equivalência com Relatórios, sem reinterpretar receita/recebimento como saldo. Relatórios detalha causas e economia do negócio com notação consistente de realizado, meta e previsão (somente com fonte). Microtransições explicam seleção e mudança; nenhuma decoração cria indicadores, causalidade ou certeza.

### Início como panorama geral — direção do fundador (26/12/2026)

A tela é a entrada do operador e não precisa funcionar como monitor contínuo do dia. O mês é o recorte inicial; Dia, Mês, Todo o período e intervalo personalizado permitem explorar o negócio. Todo o período usa a primeira movimentação financeira elegível do próprio tenant, informada pelo backend, sem datas iniciais inventadas. Loja, caixa e pendências continuam como apoio operacional compacto.

Usar toda a largura útil. Filtros próximos dos resultados, indicadores em uma faixa tipográfica, gráfico com espaço e produtos/ajustes em seções separadas por proximidade e divisórias. Evitar uma coleção de retângulos arredondados, slogans, título promocional repetindo o cabeçalho e faixas com novidades genéricas. Avisos precisam de ocorrência e próxima ação reais. Não preencher espaço com um anúncio sobre a própria interface. Os detalhes financeiros permanecem sob demanda; uma animação curta comunica seleção ou alteração dos dados e respeita movimento reduzido.

O ranking reaproveita o relatório de produtos: unidades consumidas em comandas com pagamento aprovado no intervalo. Não equivale a receita nem representa todo consumo pendente. Uma sugestão de destaque abre a gestão de promoções e não aplica desconto, estima lucro ou modifica produtos automaticamente. Sem permissão de relatório, os ajustes de configuração confirmados continuam disponíveis.

### Shell operacional e navegação — decisões do fundador (24/12/2026, reauditoria 18h35)

Preservar o que foi aprovado em #2033 e corrigir regressões de uso, sem criar outro sistema visual:

- Cardápio e Cardápio online são destinos distintos. Configurações tem as opções reais em uma faixa única, sem agrupadores Geral/Equipe. No PC, clicar no destino ativo expande suas subabas canônicas na lateral, espelhadas na faixa horizontal (rolagem acessível, sem bloquear o rodapé); não há seta dedicada em Configurações. No trilho recolhido e no celular, não existem subabas verticais: tocar em qualquer destino vai direto à tela e sua faixa horizontal.
- Conversas não é destino da lateral: o botão de conversa e seu contador ficam sempre no mesmo lugar do cabeçalho global, inclusive Caixa, catálogo, loja online, Estoque e Relatórios. Não os substitua por “…” nem altere leitura de mensagens para conferir o contador.
- Guias horizontais compartilham a mesma interação: largura intrínseca para rótulo, contador e selo; rolagem local por toque/trackpad; setas e fade discreto nas bordas quando houver overflow, preservando rótulos; ativo e foco totalmente visíveis. Não reduzir texto para caber, criar duas faixas desnecessárias ou rolar a página inteira. A seleção usa a superfície menta/esmeralda estabelecida, com profundidade curta e útil.
- Cabeçalho aberto/neutro é um bloco de comando distinto da navegação: no escuro, preserve o verde profundo de operação; no claro, use superfícies claras próprias do perfil com contraste e hierarquia completos. Corpo e rodapé também seguem o tema; não impor `--kc-chrome-brand` escuro em ambos os modos. Caixa fechado mantém todo o cartão/cabeçalho vinho KÔMA (#2027), inclusive no trilho recolhido; aberto é verde; pausa/atenção usa âmbar/ocre legível com texto/ícone. Pontos de disponibilidade têm descrição acessível. Utilidades (recolher/expandir e busca) compartilham repouso transparente, sem fundo nem contorno decorativos; hover discreto e foco visível. Quando uma subaba vertical está selecionada, o pai usa marcador de contexto e só a subaba recebe preenchimento menta/esmeralda contrastante; sem filhos visíveis, a área principal mantém a seleção sólida.
- A decisão mais recente (#2043–#2046) coloca o controle operacional dos canais no Início, sem botão global redundante no rodapé/cabeçalho. Cardápio online permanece destino independente com seu selo; não reintroduzir o atalho removido por copiar um teste/documento histórico. Estado efetivo vem do contrato de canais/turno, não da cor nem de um cálculo independente na lateral.
- Ação primária usa `--koma-action-bg` e `--koma-action-text` em superfície sólida, com contraste, foco e profundidade funcional; secundárias são discretas; desabilitado não imita primário; ação de fechar caixa/destrutiva nunca usa o primário esmeralda. Duração igual ou superior a 48 horas deve ser expressa em dias (e complemento de horas quando útil). Valores e títulos críticos não podem ser truncados para caber.
- Aceite exige antes/depois real em QA sintético, geometria de guias sem sobreposição, testes em 360/390 e 1366 px, claro/escuro, lateral expandida/recolhida e preservação de funções, permissões, dados e contratos. CI verde não basta para afirmar equivalência visual. Sem operação de teste em ID 6.

## Regras permanentes de tema, isolamento e contraste (WCAG 2.2 AA)

Contrato obrigatório para todo app, tela, componente e revisão visual no ecossistema KÔMA:

1. **Isolamento estrito `tenant + app`:** a preferência de tema nunca pode vazar entre restaurantes, aplicativos ou sessões de suporte. Usar exclusivamente chaves escopadas (`@koma:theme:v2:<app>:<tenantId>`, `@koma:theme:v2:super-admin` e `@koma:menu-theme:v2:<restaurantId>`), nunca ler ou gravar `@koma:theme` global. No logout ou invalidação de sessão, resetar `data-koma-theme="dark"` (neutro) preservando a preferência salva do tenant para o próximo acesso; filtrar todo listener `storage` por `event.key === activeStorageKey`; encapsular toda leitura/escrita em `try/catch` para navegação privada/storage bloqueado.
2. **Cobertura integral claro/escuro:** toda superfície — navegação lateral expandida e recolhida, cabeçalhos, drawers, modais/portais, tabelas, gráficos e formulários — deve responder integralmente a `[data-koma-theme="light"]` e `[data-koma-theme="dark"]`, usando `<KomaLogo variant="auto" />` (exceto sobre cartões de exceção escura explícita, como Caixa fechado) e evitando faixas escuras fixas indevidas no modo claro.
3. **Semântica de cores operacional sem amarelo de baixo contraste:** Caixa fechado mantém cartão inteiro vinho KÔMA (`#4b222b` / `#edf9f3`) em ambos os temas; Caixa/Loja aberta usa verde semântico (`--koma-success-*`); Loja pausada/atenção usa âmbar escuro/ocre sobre fundo suave (`--koma-warning-*`), nunca amarelo pálido sobre branco. Todo estado operacional comunica texto ou símbolo além da cor.
4. **WCAG 2.2 AA com alpha compositing:** texto normal ≥ 4,5:1, texto grande ≥ 3:1 e bordas/indicadores interativos ≥ 3:1 medidos sobre a cor composta real (incluindo overlays translúcidos). No Cardápio Público, o texto de botões primários, badges e rodapé deve garantir contraste automático ≥ 4,5:1 mesmo quando a cor personalizada do restaurante for muito clara ou inadequada.
5. **Tokens canônicos obrigatórios:** usar exclusivamente os tokens `--koma-*`, `--kc-*`, `--km-*` e `bg-koma-overlay`. Proibido introduzir classes dark-first sem par claro/escuro (`text-*-200/300`, `bg-*-900/950`, `bg-black/*` sem `dark:`), hexadecimais avulsos que quebrem contraste ou `backdrop-blur`/neon decorativo.
6. **Movimento curto, `prefers-reduced-motion` e zero flash:** a aplicação do tema escopado ocorre de forma síncrona antes da primeira pintura (sem flash de tema incorreto); transições de tema e microinterações devem ser curtas, funcionais e desligadas/reduzidas automaticamente sob `@media (prefers-reduced-motion: reduce)`.
7. **Gate obrigatório de matriz visual e isolamento:** nenhuma mudança de tema, token ou chrome é considerada concluída apenas com build verde. Exige auditoria estática de contraste nos dois temas, validação em navegador real em `360/390 px` e `1366 px` (claro e escuro) sobre fixtures sintéticas, e regressão automatizada de isolamento entre tenants/apps — nunca usando o tenant ID 6 para testes.
