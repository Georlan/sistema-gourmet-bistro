# Reconciliação do Guia Vivo B0–B18 — 28/12/2026 (Fortaleza)

## Referência e método

- Corte: 28/12/2026, 22h02 BRT (29/12, 01h02 UTC). Fonte canônica de código: [`72544fbc727eb8e5fbd4a3d73ddabac315380b28`](https://github.com/Georlan/sistema-gourmet-bistro/commit/72544fbc727eb8e5fbd4a3d73ddabac315380b28) na main.
- Comparação com o painel de 21/12 (`b539c03e2b981b9a46ee3c3b1e710c69c8449bc9`): [221 commits à frente, zero atrás](https://github.com/Georlan/sistema-gourmet-bistro/compare/b539c03e...72544fbc), não equivalentes a 221 funcionalidades. A listagem de arquivos da API é limitada a 300; não inferimos o total de arquivos.
- Inventário de PRs com destino main e merge confirmado pela pesquisa GitHub por dia UTC de 17 a 28/12: 179 únicos, 22 de 17–21/12 e 157 de 22–28/12. Índice completo ao final; não contar PRs fechados sem merge. Foram cruzados títulos, descrições das frentes críticas, documentação canônica, contrato comercial, registro de recursos do painel, matriz física, tasklist B7 e logs de CI/deploy. Não é reexecução de todas as suítes nem auditoria atômica das 143 capacidades.
- O retrato numérico de 16/12 (75,26% B0–B14 e 62,80% B0–B18) permanece histórico, com inventário JSON intacto. Nova pontuação requer evidência por capacidade em Fundação/Implementação/Jornadas/Testes/Homologação, pesos e revisão independente. O número de PRs, rotas, telas ou testes verdes não muda a nota automaticamente.
- KÔMA PDV é o escopo. KÔMI continua produto distinto, não declarado lançado por este documento. Ideias de cardápio em vídeos, gêmeo digital/IA e expansão comercial não constituem módulos aprovados.

## Publicação realmente comprovada

A #2079 foi integrada em 28/12 às 17h54min47s BRT. A [convergência de produção](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52383643617) confirmou **frontend e API no SHA `72544fbc727e`**, às 17h56min11s BRT, liveness 200, readiness 200 (database healthy), Legal 3.8 e smoke GET/OPTIONS sem falhas. [Main Push Safety Gate](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52383643431) verde, com Alembic head único, smoke backend, TypeScript/build e unitários frontend. [Secret history scan](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52383643547) verde. Não foi realizado novo deploy nesta revisão.

Na candidata final #2079 (`a02e84a3`), [Merge verdict](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52330670363), [Browser Targeted Gate](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52330670417), [PostgreSQL Critical Boundaries](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52330670519) e [Secret history scan](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/52330670294) verdes; Windows Print Spooler QA foi pulado. A prova do SHA produtivo vem dos logs oficiais acima, não de nova consulta autenticada Railway (conector solicitou reautenticação). Não prova primeira venda, entrega física, disponibilidade contínua ou ativação comercial.

## Painel atualizado — 19 blocos

| Bloco | Avanço integrado / evidência identificada | Limite e próximo marco |
|---|---|---|
| B0 Infra / FinOps | #2054 classifica falhas SQLSTATE e conexão sem SQL, DSN ou parâmetros; #2079 produção atestada por convergência e saúde do banco. | Restore integral banco + Storage + API e custo corrente não revalidados; não limpar recursos nem alterar plano sem decisão. |
| B1 Integridade / segurança | #1941 RLS e recuperação iFood; #1994 limita frames WS e trata desconexão; #2048 tema isolado por tenant/app; #2050/#2051/#2052 corrigem concorrência, invariantes, storage e retornos assíncronos entre lojas. PG17 com roles restritas e gates; #1952 rejeita área/endereço incompatível. | Revisão de sessão e revogação WS imediata e prova assinatura PagBank em produção permanecem lacunas. Não interpretar testes de fronteira como certificação geral. |
| B2 Performance | #1965 posterga painéis e prioriza catálogo/foto; #2058 carrega histórico sob demanda; #2055 remove apenas cinco índices PK redundantes, com guardas e reversão. #2077 manteve budget; #2064 otimização de reserva segue aberta. | Medir tempos até primeira ação e p95 em aparelho modesto; reduzir SQLs de create_order e revalidar escala; não contar #2064 como integrada. |
| B3 Cardápio / modelos | #1901–#1914 (somente PRs efetivamente integrados do índice) consolidam complementos, vínculo, grupos e Marmitaria; #1917–#1966 consolidam aparência/recebimento/horários, frete e checkout. #1968–#1999 refinam catálogo público, filtros, sacola, promoções e preço efetivo autoritativo; #2053 acabamento móvel. #2076/#2077 restauram grade densa, descrição sob demanda, ações diretas e alternância de cardápios. | Publicação de turno separada da seleção; dia com data/fuso e agendamento editorial de cardápio não comprovados; peso/rodízio pendentes. Testar jornadas físicas iOS/Android e variantes sem lojas reais; não confundir agendar pedido (#2040/#2044) com programar catálogo. |
| B4 Caixa / PDV / KDS / Garçom | #1922/#1926 recuperam a via inicial sem repetir aceite; #1928/#1933 refinam KDS; #1990/#1991/#1995 melhoram Kanban. #2003–#2057 reconstruíram Início, comando de turno, filas e navegação, conversas somente leitura até confirmação, canais independentes e salão/dark kitchen. #2051/#2059 reforçam idempotência, status terminais, capacidade e saldo parcial. | Homologação de campo e impressão 80 mm continuam; matriz HF não foi refeita. Não classificar um painel de chegada, PrintJob ou ACK de transporte como papel impresso. |
| B5 Pagamentos | #1929, #1951, #1960, #1994: intenção Pix original preservada, aprovação concorrente, QR fecha após aprovação, expiração persistida e pendências tardias. #2059 distingue pagamento parcial de quitação; #2067/#2069/#2071 Recebimentos Pix por pedido, conciliação e detalhe visual, bruto não é liquidação; tarifa/líquido só com evidência de PSP e identidade. | PagBank sem extrato homologado, Pix Direto sem estimativa de tarifa, TEF/fiado e SmartPOS físico continuam sem prova integral. Estorno real e conciliação independentes; nenhuma cobrança ou baixa alterada nesta rodada. |
| B6 SaaS / onboarding | #1940/#2068 preparação por iFood reusa fila/motor sem criar contrato/trial; #2044 preserva operação física vs web e regras de canal. Contrato comercial atual mantém Pocket R$99,90, Pro R$179,90, Premium R$299,90; Founders 5 R$79,90, desconto anual 10%, sem comissão dos pedidos online. | #2064/#2065 abertos; primeiro uso e contratação avulsa, boleto/cartão/Pix Automático dependem de evidência. Valores não são faturamento ou oferta nova. |
| B7 Marketplaces | #1940/#1941, #2061/#2063, #2068/#2070/#2072–#2075/#2078/#2079 integrados; Order/Events sandbox oficial, recuperação #8756, #1989 e ACK durável simulado PG17; catálogo bidirecional e Merchant com releitura, Financial mensal local. | **Piloto desligado e oferta indisponível.** Credencial comercial em custódia, unidade exata, autorização específica, alertas/expurgo no alvo, ACK final no mesmo banco e impressão física. Merchant/Catalog aguardam escopo/homologação; Financial divergente externo. Ver B7 canônico e tasklist. |
| B8 Financeiro / estoque / produção | #2015/#2016/#2018/#2019/#2031/#2046/#2049/#2057 refinam relatório de metas, períodos, escala assinada e ausência de dados; #2050 protege baixa consolidada; #2069 melhora evidência de tarifas. | CMV real x teórico, margem por canal e CSV/OFX completos não demonstrados. Gráfico ou DRE bruto por origem não prova conciliação ou margem. |
| B9 CRM / crescimento | #1964 move bloqueios de clientes; #1891/#1988/#1993/#1999 refinam cupons e promoções; #2014/#2020 corrige histórico de conversas e reconexão; #2057 sugestão abre promoções sem aplicar desconto. | Reversão automática de benefícios, WhatsApp automático, atribuição de campanha, pixels e recuperação de inativo não homologados; consentimento e piloto antes de disparos. |
| B10 Fiscal do restaurante | #2079 cobre voucher em teste antes/depois de 01/03/2027 conforme adesão; mantém opção fiscal desligada. | Sem prova nova de emissão NFC-e SEFAZ, provedor ou XML completo. Validar enquadramento e autorização, sem emitir em loja real. |
| B11 Escalabilidade | #2055 melhoria de escrita com índices redundantes provados; #2058 orçamento e carregamento; #2054 diagnóstico sanitizado. | Sem novo benchmark representativo 1/10/25/100 lojas RTT=25 ms neste corte. Não converter redução local de índices em ganho de capacidade medido em produção. |
| B12 Continuidade | #1922/#1926 preservam pedido/primeira via, #1941/#2061 recuperação e replay; #1994/#2020 reconexão, #2051 idempotência, #2073/#2079 expurgo/ciclo ACK/alertas com QA. | Restore e continuidade de rede/papel em campo e alertas externos no alvo continuam pendentes. Cache/retomada de pedido não é PDV totalmente offline. |
| B13 Implantação / suporte | #1936 recibo de tentativa de cadastro, #1940 e #2068 solicitação reaproveitada; #1917–#1966 organização da configuração, #2000/#2001 Mapa de construção; #2075 importador iFood em rascunho e de-para. | Treinamento ainda pendente no registro, #2065 prova de retomada segue aberta. Medir tempo real até primeiro pedido concluído sem fundador. |
| B14 Jurídico / governança | Legal **3.8 vigente no smoke**; 3.9 candidata não ativada. #2079 não muda regra fiscal comercial; [matriz B14](../legal/b14-conformidade.md) segue fonte da transição. | Sem novo deferimento Simples ou prova de inscrição/NFS-e; preservar PF/PJ e aceitações históricas. Aprovação Asaas e transferência comprovada não equivalem a regularidade fiscal. |
| B15 Redes / franquias (candidato) | Sem nova capacidade comercial comprovada. #2048/#2052 fortalecem isolamento multi-loja sem significar franquia. | Validar demanda e catálogo matriz, consolidação e isolamento antes de ofertar. |
| B16 API / parceiros (candidato) | #1941/#2075/#2079 fortalecem inbox/outbox/adaptação de marketplace, não publicam plataforma genérica. | Contrato parceiro v1, autenticação, webhooks externos e portal ainda exigem piloto próprio. |
| B17 Inteligência / automação (candidato) | Início tem leitura determinística de dados e gráficos; indicação de promoções não aplica decisão autônoma. Registro mantém WhatsApp automático pendente. | Não confundir resumo de indicadores com IA operacional, previsão ou ação autônoma. Validar problema e prova antes de expansão. |
| B18 Autoatendimento / terminais (candidato) | Sem totem/tablet comercial comprovado; regras de canal e núcleo de pedidos são fundações reaproveitáveis. | Piloto físico, sessão, pagamento e recuperação próprios; não rotular Caixa web como totem. |

## Evidências que mudam a tomada de decisão

- **Catálogo do operador (#2077):** PR integrado após aprovação do fundador; 1.843 unitários e 39 Playwright aprovados no ensaio final (3 capturas opcionais puladas), quatro variantes multi-cardápio aprovadas em prova adicional. Miniatura 56 px; seis colunas em 1920, 24 produtos em quatro linhas na fixture de 1080; toque crítico 44 px no celular. Ações editar/destacar/duplicar, descrição e desfazer preservados. Isso é QA sintético da candidata, não medição de todas as lojas.
- **Cardápio público:** preço efetivo de desconto_item ativo prevalece sobre promoção manual válida, com volta automática quando expira/pausa (#1999). Escolha explícita de pagamento, região/área validadas e checkout com intenção preservada (#1944/#1951/#1952). Agendamento usa fuso operacional e limites de servidor (#1963/#2040), não autoriza Pix agendado nem substitui calendário de oferta. O layout final resulta da sequência de PRs; não reintroduzir padrões visuais que foram substituídos.
- **Início e Caixa:** #2014 separa contagem agregada/lista parcial, abrir não marca como lida; #2020 histórico arquivado sob demanda e reconciliação sinalizada após falha; #2034 correções de nove pontos e 149 Playwright aprovados + 5 de matriz, com skips previstos; #2044 concorrência 200/409 em PG17 e canais online/presencial independentes; #2049 evita falso zero, meta fora do mês completo e escala cortada; #2057 panorama com dados identificados, período, gráfico e detalhe. Não repetir o protótipo antigo de "Hoje" nem usar número de mocks como métrica de clientes.
- **Mapa real da interface:** `src/config/panelFeatureStatus.ts` declara 29 entradas de primeiro nível: 3 ativas (Início, Recebimentos Pix, Integrações), 26 pendentes incluindo agrupador Candidatos. É registro parcial do roadmap da navegação, não medida de maturidade de todos os módulos. Sete subabas P2 #2001 não ganham botão ativado em razão da existência do placeholder.
- **Pix (#2067/#2069):** 23 casos PG17 de concorrência/recebimento tardio e RLS e 66 focais de Pix relatados na #2067; CSV com permissão e auditoria, preservação do pagamento original, pendência não significa saque. #2069 mostra bruto, tarifas e líquido informados pelo MP se recebedor e valores conferem; ausência de evidência não vira tarifa zero. Não confundir recebimento do restaurante com Billing SaaS.
- **Escala e segurança:** #2055 remove cinco índices não únicos sobre PK equivalente, não remove os 113 índices apenas aparentemente ociosos nem cria 76 FKs em massa. #2054 não registra SQL, DSN ou mensagem sensível; #2052 armazenamento e retornos assíncronos escopados. #2048 modo claro/escuro e contraste WCAG AA seguem contrato, não são declaração de conformidade universal.
- **B7:** #2079 teve 382 SQLite, 21 PG17 RLS e mais cinco casos focais de ciclo PG17 relatados no PR; gates oficiais verdes. Em PG17 com transporte simulado, CONCLUDED persistiu antes do ACK; 503 sem recibo, reentrega 202, seis envelopes e seis recibos, um GET, uma comanda finalizada, nenhum pagamento local. Migração aditiva `20261228b7ack1`, sem preencher recibos antigos. Sandbox oficial #8756 recuperou em 62 s com um GET/uma comanda. #1989 confirmou aceite, KDS, PrintJob e expedição; chegou CONCLUDED depois de remover base, sem ACK final. Não somar contagens de testes sobrepostas nem chamar caso simulado de confirmação oficial.
- **Portais/e-mail:** sessão do Parceiro confirmou acesso à unidade candidata às 20h20 BRT; Developer mostrava permissão ativa e Webhook desativado antes de recarregar, mas pediu autenticação após atualização. Cloudflare impediu relogar na nuvem; fundador decidiu retomar depois. Cinco caixas autorizadas conferidas por ticket/termos específicos: aprovação de Order/Events em 21/12 localizada, não localizada resposta oficial ao ticket 38571169 de Merchant/Catalog. Ausência da mensagem localizada não é negativa de autorização. Não repetir solicitação ou desligar BeeFood.
- **Físico:** a [matriz HF01–HF28](../engineering/homologacao-fisica-etapa-5/MATRIZ-HF01-HF28.md) mantém 17 aprovados funcionalmente em bancada, 0 reprovações vigentes e 11 pendentes/parciais, inclusive Android 80 mm e Windows físico. Essa contagem é da matriz, não nova recontagem em aparelho.
- **B14:** e-mail de transferência Asaas confirmou transação concluída em 15/12, não prova NFS-e nem toda a situação fiscal. Busca pontual nas caixas empresariais não localizou decisão nova do Simples; e-CAC/Emissor e INPI não foram autenticados nesta rodada. Não registrar dados identificáveis de clientes, credenciais ou documentos financeiros no Guia.

## Prioridade de retomada (sem ativar nada)

1. **Primeiro pedido confiável e retenção:** garantir fluxo Caixa + impressão física + aceite explícito; medir primeira venda e tempo de implantação em QA antes de usar loja real.
2. **B7 (responsável técnico + fundador):** logar Developer quando estiver no Acer, reconciliar permissão existente e custódia do segredo comercial, executar pré-voo somente leitura, validar alertas e expurgo no alvo; reproduzir CONCLUDED/ACK final no mesmo sandbox preservado e confirmar papel. Só depois pedir autorização específica de turno e responsável da unidade, mantendo BeeFood disponível. Merchant/Catalog/Financial separados.
3. **B5/B8:** homologação de tarifas, estorno e extrato PagBank/MP de forma permitida; fechamento e CMV/margem. Nenhum teste financeiro em conta real por iniciativa do agente.
4. **B0/B1/B2/B11/B12:** prova restore integral, p95 e orçamento de consultas, revogação WS e escala com RTT; somente testes sintéticos isolados.
5. **B6/B13:** revisar [#2064](https://github.com/Georlan/sistema-gourmet-bistro/pull/2064) (reserva, ensaio local 62→18 instruções, 46→12 SELECTs, mediana 93→18 ms) e [#2065](https://github.com/Georlan/sistema-gourmet-bistro/pull/2065) (teste retomada pela sessão ativa, 60/60 na suíte ampliada relatada). Os únicos 2 PRs abertos para main encontrados no corte não estão integrados. Revisão, checks e autorização separados.
6. **B10/B14 e expansão:** antes de ofertar, resolver dependências fiscais/documentais e provar demanda, só então B15–B18. Preservar cancelamento da tarifa automática do Pix, orçamento zero e não transformar ideia/reprovação de pitch em implementação.

## Índice verificável de PRs integrados (17–28/12, UTC)

Cada linha é um PR distinto com merge retornado pelo GitHub. Os títulos são registros de escopo, não somas de funcionalidade, nota ou prova operacional. PRs substituídos por ajustes posteriores permanecem no histórico. As datas são UTC para reproduzir a consulta `is:merged base:main merged:AAAA-MM-DD`.

### 2026-12-17 (18)

- [#1892](https://github.com/Georlan/sistema-gourmet-bistro/pull/1892) — fix(frontend): consolida UX-01 a UX-08 do KÔMA PDV
- [#1893](https://github.com/Georlan/sistema-gourmet-bistro/pull/1893) — ux(cardapio): compacta a barra de produtos
- [#1894](https://github.com/Georlan/sistema-gourmet-bistro/pull/1894) — ux(cardapio): melhora a faixa de categorias de Produtos
- [#1895](https://github.com/Georlan/sistema-gourmet-bistro/pull/1895) — ux(cardapio): abre Filtros e Mais ações sem deslocar a lista
- [#1896](https://github.com/Georlan/sistema-gourmet-bistro/pull/1896) — ux(cardápio): compacta o topo e separa edição de publicação
- [#1897](https://github.com/Georlan/sistema-gourmet-bistro/pull/1897) — feat(cardápio): gerencia publicação em conjunto com proteção contra conflito
- [#1898](https://github.com/Georlan/sistema-gourmet-bistro/pull/1898) — ux(cardápio): compacta cartões com edição e atalhos separados
- [#1899](https://github.com/Georlan/sistema-gourmet-bistro/pull/1899) — ux(cardápio): separa edição e publicação no cabeçalho de Produtos
- [#1900](https://github.com/Georlan/sistema-gourmet-bistro/pull/1900) — fix(cardápio): distingue ativação de produto e publicação de turno
- [#1901](https://github.com/Georlan/sistema-gourmet-bistro/pull/1901) — fix(cardápio): acha e inclui produtos já cadastrados pela busca
- [#1902](https://github.com/Georlan/sistema-gourmet-bistro/pull/1902) — Complementos 1/3 · Atribuir a produtos e variações
- [#1903](https://github.com/Georlan/sistema-gourmet-bistro/pull/1903) — Complementos 2/3 · Revisar grupos parecidos antes de salvar
- [#1904](https://github.com/Georlan/sistema-gourmet-bistro/pull/1904) — Complementos 3/3 · Reutilizar no produto e distinguir o que está no ar
- [#1905](https://github.com/Georlan/sistema-gourmet-bistro/pull/1905) — ux(cardápio): padroniza cartões em grade, lista e famílias
- [#1906](https://github.com/Georlan/sistema-gourmet-bistro/pull/1906) — UX: complementos em grade com edição e atribuição direta
- [#1907](https://github.com/Georlan/sistema-gourmet-bistro/pull/1907) — Padroniza as abas do editor de produtos também na Marmitaria
- [#1908](https://github.com/Georlan/sistema-gourmet-bistro/pull/1908) — feat(cardápio): permite cadastrar outros produtos na Marmitaria
- [#1909](https://github.com/Georlan/sistema-gourmet-bistro/pull/1909) — fix(catálogo): remove travas de primeiro uso de produtos e complementos

### 2026-12-19 (1)

- [#1912](https://github.com/Georlan/sistema-gourmet-bistro/pull/1912) — fix(cardápio): agrupa complementos do dia e encurta o acesso à edição

### 2026-12-21 (3)

- [#1913](https://github.com/Georlan/sistema-gourmet-bistro/pull/1913) — Unifica e agiliza a gestão de complementos do cardápio
- [#1914](https://github.com/Georlan/sistema-gourmet-bistro/pull/1914) — docs(b7): fonte única para o estado do iFood no Guia Vivo
- [#1916](https://github.com/Georlan/sistema-gourmet-bistro/pull/1916) — docs: situação B0–B18 e autorização iFood da loja piloto

### 2026-12-22 (42)

- [#1917](https://github.com/Georlan/sistema-gourmet-bistro/pull/1917) — Melhora cores e prévia de Loja e aparência sem alterar logo e capa
- [#1918](https://github.com/Georlan/sistema-gourmet-bistro/pull/1918) — Aplica limites ao editar regras de grupos de complementos
- [#1920](https://github.com/Georlan/sistema-gourmet-bistro/pull/1920) — Ajusta seleção de cores, prévia e divulgação do cardápio
- [#1919](https://github.com/Georlan/sistema-gourmet-bistro/pull/1919) — Preserva a identidade da tentativa de pedido do cardápio
- [#1921](https://github.com/Georlan/sistema-gourmet-bistro/pull/1921) — Mostra nomes das famílias de cores e alinha WhatsApp
- [#1923](https://github.com/Georlan/sistema-gourmet-bistro/pull/1923) — Atualiza contratos de teste de checkout e fila de impressão
- [#1924](https://github.com/Georlan/sistema-gourmet-bistro/pull/1924) — Melhora busca e marcações em Complementos
- [#1922](https://github.com/Georlan/sistema-gourmet-bistro/pull/1922) — Mostra e recupera a primeira via no aceite do pedido
- [#1925](https://github.com/Georlan/sistema-gourmet-bistro/pull/1925) — Preserva a configuração de complementos em edição concorrente
- [#1926](https://github.com/Georlan/sistema-gourmet-bistro/pull/1926) — Preserva o pedido agendado quando a primeira via falha
- [#1927](https://github.com/Georlan/sistema-gourmet-bistro/pull/1927) — Valida novas cores HEX no servidor e preserva o cadastro existente
- [#1928](https://github.com/Georlan/sistema-gourmet-bistro/pull/1928) — Alinha o badge da Cozinha aos pedidos em preparo
- [#1929](https://github.com/Georlan/sistema-gourmet-bistro/pull/1929) — Registra recebimentos Pix tardios para revisão financeira
- [#1930](https://github.com/Georlan/sistema-gourmet-bistro/pull/1930) — Publica perfil, logo e capa do cardápio em conjunto
- [#1931](https://github.com/Georlan/sistema-gourmet-bistro/pull/1931) — Evita envio simultâneo no editor de complementos
- [#1932](https://github.com/Georlan/sistema-gourmet-bistro/pull/1932) — Distingue saldo a conferir de quitação na via do pedido
- [#1933](https://github.com/Georlan/sistema-gourmet-bistro/pull/1933) — Refina a fila da Cozinha e o estado de novo pedido bloqueado
- [#1934](https://github.com/Georlan/sistema-gourmet-bistro/pull/1934) — Amplia a regressão HTTP de saldo e identificação da via
- [#1935](https://github.com/Georlan/sistema-gourmet-bistro/pull/1935) — Mantém título e abas do Cardápio online legíveis no celular
- [#1936](https://github.com/Georlan/sistema-gourmet-bistro/pull/1936) — Permite retomar cadastro de grupo de complementos com segurança
- [#1939](https://github.com/Georlan/sistema-gourmet-bistro/pull/1939) — Estabiliza o relógio da fila no teste do monitor de impressão
- [#1938](https://github.com/Georlan/sistema-gourmet-bistro/pull/1938) — Protege a consulta de detalhes iFood quando o vínculo está inativo
- [#1940](https://github.com/Georlan/sistema-gourmet-bistro/pull/1940) — Corrige cadastro e Integrações com verificação manual e vínculo iFood inativo
- [#1891](https://github.com/Georlan/sistema-gourmet-bistro/pull/1891) — fix(cardapio): ocultar cupom quando a loja não tem cupom utilizável
- [#1941](https://github.com/Georlan/sistema-gourmet-bistro/pull/1941) — feat(b7): recuperação confiável de pedidos iFood, expurgo offline e RLS PG17 (#1915)
- [#1942](https://github.com/Georlan/sistema-gourmet-bistro/pull/1942) — feat(cardapio-online): prévia fiel do cardápio real e uploaders compactos em Loja e aparência
- [#1944](https://github.com/Georlan/sistema-gourmet-bistro/pull/1944) — fix(cardapio-checkout): exigir escolha explícita de pagamento e destacar apenas etapa atual no stepper
- [#1943](https://github.com/Georlan/sistema-gourmet-bistro/pull/1943) — feat(cardapio-online): configuração em 4 seções, contatos WhatsApp/Instagram e círculo cromático
- [#1945](https://github.com/Georlan/sistema-gourmet-bistro/pull/1945) — fix(cardapio-online): remover faixa redundante de cabeçalho em Loja e aparência
- [#1947](https://github.com/Georlan/sistema-gourmet-bistro/pull/1947) — refactor(caixa): escopar aviso de cobrança a Vendas e manter Fechar caixa só no Caixa
- [#1948](https://github.com/Georlan/sistema-gourmet-bistro/pull/1948) — refactor(cardapio-online): consolidar Link/QR em Divulgação, limpar Promoções de Loja e clarificar Slogan/Descrição e salvamento conjunto
- [#1946](https://github.com/Georlan/sistema-gourmet-bistro/pull/1946) — refactor(pagamentos): renomear subaba para Recebimento e unificar formas de pagamento por canal
- [#1949](https://github.com/Georlan/sistema-gourmet-bistro/pull/1949) — refactor(entrega): consolidar entrega e retirada sem repetição (B2)
- [#1951](https://github.com/Georlan/sistema-gourmet-bistro/pull/1951) — fix(cardápio): recuperar o Pix original após interrupção sem reemitir ou perder aprovação
- [#1950](https://github.com/Georlan/sistema-gourmet-bistro/pull/1950) — refactor(disponibilidade): estado único de disponibilidade e edição exclusiva em Horários e pedidos
- [#1964](https://github.com/Georlan/sistema-gourmet-bistro/pull/1964) — refactor(relacionamento): mover bloqueios de clientes para Relacionamento e rotular horários do cardápio online
- [#1960](https://github.com/Georlan/sistema-gourmet-bistro/pull/1960) — fix(cardápio): fechar o QR do Pix após aprovação no retorno do banco
- [#1959](https://github.com/Georlan/sistema-gourmet-bistro/pull/1959) — fix(cardápio): aplicar permissões do canal a Pix e meios legados
- [#1952](https://github.com/Georlan/sistema-gourmet-bistro/pull/1952) — fix(entrega): validar área e cidade antes de aplicar a taxa do cardápio
- [#1953](https://github.com/Georlan/sistema-gourmet-bistro/pull/1953) — fix(cardápio): preservar identificação e revisar contato antes de pagar
- [#1966](https://github.com/Georlan/sistema-gourmet-bistro/pull/1966) — polish(caixa): remover banners redundantes no Cardápio online, restaurar toggle Aceite e manter atalho de cobrança
- [#1958](https://github.com/Georlan/sistema-gourmet-bistro/pull/1958) — feat(aparência): tema por loja com prévia do cardápio e contraste AA

### 2026-12-23 (40)

- [#1961](https://github.com/Georlan/sistema-gourmet-bistro/pull/1961) — fix(cardápio): contato antes da entrega, rascunho por loja e revisão editável
- [#1962](https://github.com/Georlan/sistema-gourmet-bistro/pull/1962) — fix(cardápio): confirmar área, proteger CEP e sugerir região por GPS
- [#1963](https://github.com/Georlan/sistema-gourmet-bistro/pull/1963) — fix(cardápio): agendar no fuso operacional e aplicar limites do servidor
- [#1965](https://github.com/Georlan/sistema-gourmet-bistro/pull/1965) — perf(cardápio): priorizar catálogo e foto principal e adiar painéis secundários
- [#1967](https://github.com/Georlan/sistema-gourmet-bistro/pull/1967) — polish(caixa): faixa limpa de filas, toggle Aceite sem caixa e Novo pedido bloqueado com line-through
- [#1968](https://github.com/Georlan/sistema-gourmet-bistro/pull/1968) — feat(cardápio): lembrar contato e endereço localmente por loja com ação Trocar dados
- [#1969](https://github.com/Georlan/sistema-gourmet-bistro/pull/1969) — fix(cardápio): limpar endereço de convidado nas outras abas ao trocar dados
- [#1971](https://github.com/Georlan/sistema-gourmet-bistro/pull/1971) — fix(vitrine): estabilizar cards e navegação quando os populares chegam
- [#1970](https://github.com/Georlan/sistema-gourmet-bistro/pull/1970) — fix(cardápio): mostrar títulos completos, liberar toques na vitrine e explicar o Pix uma vez
- [#1972](https://github.com/Georlan/sistema-gourmet-bistro/pull/1972) — fix(cardápio): animar abertura e retorno do modal de produto
- [#1973](https://github.com/Georlan/sistema-gourmet-bistro/pull/1973) — fix(vitrine): remover destaque repetido no cardápio de um produto
- [#1975](https://github.com/Georlan/sistema-gourmet-bistro/pull/1975) — test(cardápio): estabilizar medição dos botões de contato em telas pequenas
- [#1974](https://github.com/Georlan/sistema-gourmet-bistro/pull/1974) — feat(cardápio): auto-avanço no modal, subtotal sem frete antes de Receber e desfazer remoção
- [#1976](https://github.com/Georlan/sistema-gourmet-bistro/pull/1976) — feat(cardápio): bairro primeiro, CEP recolhido com cache, GPS integrado e código de entrega por entitlement
- [#1977](https://github.com/Georlan/sistema-gourmet-bistro/pull/1977) — feat(cardápio): grade única da sacola, pílula minimalista animada e chips direcionais
- [#1978](https://github.com/Georlan/sistema-gourmet-bistro/pull/1978) — feat(cardápio): hero/ondulação com área segura, taxa rotulada, retirada sem vão e direção espacial no checkout
- [#1979](https://github.com/Georlan/sistema-gourmet-bistro/pull/1979) — fix(cardápio): manter um único acesso a taxas e horários por largura
- [#1980](https://github.com/Georlan/sistema-gourmet-bistro/pull/1980) — fix(montagem): estabilizar a variante e cancelar avanço após desmarcar
- [#1981](https://github.com/Georlan/sistema-gourmet-bistro/pull/1981) — fix(sacola): manter desfazer no cabeçalho sem bloquear o checkout
- [#1982](https://github.com/Georlan/sistema-gourmet-bistro/pull/1982) — fix(endereço): atualizar sugestão de CEP sem desfazer edições manuais
- [#1985](https://github.com/Georlan/sistema-gourmet-bistro/pull/1985) — fix(cardápio): trava do scrollspy na chegada e respiro final dinâmico
- [#1983](https://github.com/Georlan/sistema-gourmet-bistro/pull/1983) — fix(cardápio): rate limit, cache negativo em CEP/localização e teto em modificadores
- [#1984](https://github.com/Georlan/sistema-gourmet-bistro/pull/1984) — fix(cardápio): troca card CTA da plataforma por assinatura discreta no rodapé
- [#1986](https://github.com/Georlan/sistema-gourmet-bistro/pull/1986) — fix(endereço): oculta Cidade/UF em loja de cidade única e deriva por area_id
- [#1987](https://github.com/Georlan/sistema-gourmet-bistro/pull/1987) — feat(cardápio): card CTA no rodapé direto para o WhatsApp com mensagem pronta
- [#1989](https://github.com/Georlan/sistema-gourmet-bistro/pull/1989) — fix(cardápio): CTA KÔMA fechável e pendência clara na montagem de promoção
- [#1988](https://github.com/Georlan/sistema-gourmet-bistro/pull/1988) — feat(cardápio): promoções compactas Cartaz de Feira e busca filtrando ofertas
- [#1990](https://github.com/Georlan/sistema-gourmet-bistro/pull/1990) — feat(pdv): cards operacionais do Kanban mais legíveis e filas adaptáveis
- [#1991](https://github.com/Georlan/sistema-gourmet-bistro/pull/1991) — fix(pdv): telefone visível e menos rótulos no Kanban
- [#1995](https://github.com/Georlan/sistema-gourmet-bistro/pull/1995) — fix(pdv): restaura endereço completo no card de entrega
- [#1994](https://github.com/Georlan/sistema-gourmet-bistro/pull/1994) — fix(backend): persist expired direct Pix on tracking, cap WS frames, and harden waiter disconnect
- [#1992](https://github.com/Georlan/sistema-gourmet-bistro/pull/1992) — fix(cardapio): melhorar feedback de recompra, acessibilidade e resiliencia do acompanhamento
- [#1993](https://github.com/Georlan/sistema-gourmet-bistro/pull/1993) — feat(cardapio): estado de loja fechada e promoções estruturadas com campos reais
- [#1997](https://github.com/Georlan/sistema-gourmet-bistro/pull/1997) — fix(cardapio): alinhar cores emerald remanescentes ao tema da loja (--km-*)
- [#1996](https://github.com/Georlan/sistema-gourmet-bistro/pull/1996) — fix(cardapio): hide bottom dock while cart drawer is open
- [#1998](https://github.com/Georlan/sistema-gourmet-bistro/pull/1998) — fix(cardapio): remover verde residual no chat e definir hierarquia visual neutra
- [#1999](https://github.com/Georlan/sistema-gourmet-bistro/pull/1999) — feat(cardapio): unificar preço de desconto_item entre backend, cardápio e admin
- [#2000](https://github.com/Georlan/sistema-gourmet-bistro/pull/2000) — feat(caixa): mapa navegável de abas pendentes (P1/P2/P3)
- [#2001](https://github.com/Georlan/sistema-gourmet-bistro/pull/2001) — feat(caixa): 7 subabas pendentes (onda 2) sem novos itens de menu principal
- [#2002](https://github.com/Georlan/sistema-gourmet-bistro/pull/2002) — polish(painel): linguagem simples e rótulos curtos nas subabas pendentes

### 2026-12-24 (33)

- [#2003](https://github.com/Georlan/sistema-gourmet-bistro/pull/2003) — feat(painel): Hoje e operação Agora (1/4)
- [#2004](https://github.com/Georlan/sistema-gourmet-bistro/pull/2004) — feat(painel): recebimentos reais de Hoje (2/4)
- [#2005](https://github.com/Georlan/sistema-gourmet-bistro/pull/2005) — feat(painel): mês, meta e gráfico acionável (3/4)
- [#2006](https://github.com/Georlan/sistema-gourmet-bistro/pull/2006) — feat(painel): ritmo científico, origens, alertas e ativação (4/4)
- [#2007](https://github.com/Georlan/sistema-gourmet-bistro/pull/2007) — fix(hoje): integridade dos dados e pendências (P1/6)
- [#2008](https://github.com/Georlan/sistema-gourmet-bistro/pull/2008) — feat(hoje): ritmo da meta e semântica de desvios (P2/6)
- [#2009](https://github.com/Georlan/sistema-gourmet-bistro/pull/2009) — Hoje V2 P3: hierarquia e densidade
- [#2010](https://github.com/Georlan/sistema-gourmet-bistro/pull/2010) — Hoje V2 P4: interação e acessibilidade
- [#2011](https://github.com/Georlan/sistema-gourmet-bistro/pull/2011) — Hoje V2 P5: XmR com critérios de histórico
- [#2012](https://github.com/Georlan/sistema-gourmet-bistro/pull/2012) — Hoje V2 P6: curva intradiária e evidências
- [#2013](https://github.com/Georlan/sistema-gourmet-bistro/pull/2013) — Hoje P1 · Reservar o painel e abrir o turno antes da fila
- [#2014](https://github.com/Georlan/sistema-gourmet-bistro/pull/2014) — Hoje P1 · Consultar conversas sem marcar leitura e separar pedidos encerrados
- [#2015](https://github.com/Georlan/sistema-gourmet-bistro/pull/2015) — Hoje P2 · Uma base de meta e variância para Hoje e Relatórios
- [#2016](https://github.com/Georlan/sistema-gourmet-bistro/pull/2016) — Hoje P3 · Distribuição em ordem líquida com escala comum
- [#2017](https://github.com/Georlan/sistema-gourmet-bistro/pull/2017) — Hoje P4 · Separar prévia, foco e seleção nas barras diárias
- [#2018](https://github.com/Georlan/sistema-gourmet-bistro/pull/2018) — Hoje P5 · Distingue atividade, ausência de dados e limites naturais por série
- [#2019](https://github.com/Georlan/sistema-gourmet-bistro/pull/2019) — Hoje P6 · Compara o acumulado por hora e sinaliza leituras desatualizadas
- [#2020](https://github.com/Georlan/sistema-gourmet-bistro/pull/2020) — Hoje · Recupera conversas arquivadas e preserva pendências na reconexão
- [#2021](https://github.com/Georlan/sistema-gourmet-bistro/pull/2021) — Hoje · Leitura de relance sem barra fantasma
- [#2022](https://github.com/Georlan/sistema-gourmet-bistro/pull/2022) — Caixa e Hoje · prioridades, ritmo visível, menu recolhido e busca por teclado
- [#2023](https://github.com/Georlan/sistema-gourmet-bistro/pull/2023) — Hoje: compactar Origem e pagamento no desktop
- [#2024](https://github.com/Georlan/sistema-gourmet-bistro/pull/2024) — Hoje e menu · paleta KÔMA, hierarquia e alinhamento operacional
- [#2025](https://github.com/Georlan/sistema-gourmet-bistro/pull/2025) — Caixa · cabeçalho lateral, turno semântico e toggle dedicado
- [#2026](https://github.com/Georlan/sistema-gourmet-bistro/pull/2026) — Caixa · cartão inteiro vermelho no turno fechado
- [#2027](https://github.com/Georlan/sistema-gourmet-bistro/pull/2027) — Caixa · cabeçalho lateral inteiro em vinho KÔMA no turno fechado
- [#2028](https://github.com/Georlan/sistema-gourmet-bistro/pull/2028) — Caixa · trilho operacional, status e navegação compartilhada
- [#2029](https://github.com/Georlan/sistema-gourmet-bistro/pull/2029) — Caixa · frente A: consistência visual dos espaços de trabalho
- [#2031](https://github.com/Georlan/sistema-gourmet-bistro/pull/2031) — Relatórios · frente F: gaveta de vendas acessível e sem falso zero
- [#2032](https://github.com/Georlan/sistema-gourmet-bistro/pull/2032) — Caixa · frente E: comando de quatro estados e vereditos Hoje/Mês
- [#2030](https://github.com/Georlan/sistema-gourmet-bistro/pull/2030) — Caixa · frentes B/D: oito áreas e trilho com pílula ancorada
- [#2033](https://github.com/Georlan/sistema-gourmet-bistro/pull/2033) — Caixa: restaurar navegação e hierarquia visual aprovadas
- [#2034](https://github.com/Georlan/sistema-gourmet-bistro/pull/2034) — Caixa: corrige nove pontos da reauditoria operacional
- [#2035](https://github.com/Georlan/sistema-gourmet-bistro/pull/2035) — Caixa: espaçamento e contraste de Configurações no menu

### 2026-12-25 (9)

- [#2036](https://github.com/Georlan/sistema-gourmet-bistro/pull/2036) — Caixa · subabas contextuais e hierarquia operacional da lateral (QA)
- [#2037](https://github.com/Georlan/sistema-gourmet-bistro/pull/2037) — fix(caixa): unify sidebar utility, status and selection hierarchy
- [#2038](https://github.com/Georlan/sistema-gourmet-bistro/pull/2038) — feat(caixa): refazer tela Hoje compacta com grade desktop, grafico limpo e animacoes funcionais
- [#2039](https://github.com/Georlan/sistema-gourmet-bistro/pull/2039) — feat(caixa): add global channels central shortcut in header
- [#2041](https://github.com/Georlan/sistema-gourmet-bistro/pull/2041) — feat(hoje): preencher desktop com canais reais, hoje em numeros, meta e atalhos
- [#2040](https://github.com/Georlan/sistema-gourmet-bistro/pull/2040) — feat(orders): allow scheduled orders when cash is closed with schedule guard
- [#2042](https://github.com/Georlan/sistema-gourmet-bistro/pull/2042) — feat(hoje): canais reais (Entrega/Retirada/Local), snooze 24h, badge recolhido e fix topbar 360px
- [#2043](https://github.com/Georlan/sistema-gourmet-bistro/pull/2043) — feat(inicio): unificar tela Inicio, fim da piscada de toggle, estado efetivo, router Back e marketing/novidades
- [#2044](https://github.com/Georlan/sistema-gourmet-bistro/pull/2044) — Início operacional, canais independentes e modelo presencial

### 2026-12-26 (21)

- [#2045](https://github.com/Georlan/sistema-gourmet-bistro/pull/2045) — feat(inicio): panorama de entrada, pendências com idade, toggle sem piscada e novidades no espaço nobre
- [#2046](https://github.com/Georlan/sistema-gourmet-bistro/pull/2046) — feat(inicio): Início com gráficos, período único, comparação justa, acumulado, origens e privacidade
- [#2047](https://github.com/Georlan/sistema-gourmet-bistro/pull/2047) — Qualidade KÔMA: integridade do Início, contraste, higiene e contratos
- [#2048](https://github.com/Georlan/sistema-gourmet-bistro/pull/2048) — feat(theme): modo claro integral, contraste WCAG 2.2 AA e isolamento estrito tenant + app
- [#2049](https://github.com/Georlan/sistema-gourmet-bistro/pull/2049) — fix(financeiro): corrigir meta mensal, ticket nulo sem pedidos e escala assinada
- [#2051](https://github.com/Georlan/sistema-gourmet-bistro/pull/2051) — fix(orders): enforce idempotency, terminal status, reopen and dark-kitchen invariants
- [#2052](https://github.com/Georlan/sistema-gourmet-bistro/pull/2052) — fix(isolation): isolamento de storage por tenant e guards assíncronos
- [#2050](https://github.com/Georlan/sistema-gourmet-bistro/pull/2050) — fix(channels,checkout,estoque): concorrência otimista em canais/pausa, disponibilidade no checkout e baixa consolidada de estoque
- [#2053](https://github.com/Georlan/sistema-gourmet-bistro/pull/2053) — fix(cardapio): hierarquia da montagem, contraste e navegação móvel
- [#2058](https://github.com/Georlan/sistema-gourmet-bistro/pull/2058) — fix(caixa): carregar movimentações sob demanda no histórico e manter orçamento de bundle
- [#2054](https://github.com/Georlan/sistema-gourmet-bistro/pull/2054) — fix(observability): classify database failures without leaking SQL
- [#2056](https://github.com/Georlan/sistema-gourmet-bistro/pull/2056) — chore(estrutura): remover código morto da landing e gráficos aposentados do Início
- [#2059](https://github.com/Georlan/sistema-gourmet-bistro/pull/2059) — fix(orders,payments): alinhar aliases de capacidade/pausa e pagamento parcial no Caixa, Financeiro e Entregador
- [#2057](https://github.com/Georlan/sistema-gourmet-bistro/pull/2057) — feat(inicio): panorama geral com filtros e gráficos interativos
- [#2055](https://github.com/Georlan/sistema-gourmet-bistro/pull/2055) — perf(db): remove proven redundant order primary-key indexes
- [#2060](https://github.com/Georlan/sistema-gourmet-bistro/pull/2060) — test(theme): alinha testes estáticos de contrato backend ao escopo de tema v2
- [#2061](https://github.com/Georlan/sistema-gourmet-bistro/pull/2061) — fix(iFood): evitar nova consulta de detalhe quando o replay coincide com o commit
- [#2063](https://github.com/Georlan/sistema-gourmet-bistro/pull/2063) — fix(iFood): reconhecer o vínculo verificado no pré-voo OAuth sem ligar o piloto
- [#2062](https://github.com/Georlan/sistema-gourmet-bistro/pull/2062) — fix(caixa): esclarecer pré-pago, troco e revisão de recebimentos iFood
- [#2066](https://github.com/Georlan/sistema-gourmet-bistro/pull/2066) — docs(B7): registrar recuperação oficial e corrigir o roteiro do piloto por loja
- [#2067](https://github.com/Georlan/sistema-gourmet-bistro/pull/2067) — Caixa · Recebimentos Pix por pedido e pendências no Início

### 2026-12-27 (10)

- [#2069](https://github.com/Georlan/sistema-gourmet-bistro/pull/2069) — Pix por pedido, conferência integrada e tarifas comprovadas
- [#2068](https://github.com/Georlan/sistema-gourmet-bistro/pull/2068) — feat(ifood): preparação assistida de unidade já cadastrada
- [#2070](https://github.com/Georlan/sistema-gourmet-bistro/pull/2070) — feat(B7): integrar catálogo de teste, operação iFood e recebimentos por canal
- [#2071](https://github.com/Georlan/sistema-gourmet-bistro/pull/2071) — feat(pix): aprimorar hierarquia visual, contraste e primeira dobra em Recebimentos Pix
- [#2072](https://github.com/Georlan/sistema-gourmet-bistro/pull/2072) — feat(B7): retomar catálogo, Merchant, conciliação e expedição multicanal
- [#2073](https://github.com/Georlan/sistema-gourmet-bistro/pull/2073) — feat(B7): ciclo completo Order/Events QA, alerta externo de expurgo e runbook piloto
- [#2074](https://github.com/Georlan/sistema-gourmet-bistro/pull/2074) — feat(B7): checklist oficial Merchant v1.0, diagnóstico 201 sem releitura e UI completa
- [#2076](https://github.com/Georlan/sistema-gourmet-bistro/pull/2076) — feat(cardapio): reconstruir Produtos — grade, cabeçalho compacto e desfazer
- [#2077](https://github.com/Georlan/sistema-gourmet-bistro/pull/2077) — fix(cardapio): compactar Produtos e recuperar ações e descrição
- [#2078](https://github.com/Georlan/sistema-gourmet-bistro/pull/2078) — fix(ifood): preparar primeiro pedido e explicitar confirmação externa

### 2026-12-28 (2)

- [#2075](https://github.com/Georlan/sistema-gourmet-bistro/pull/2075) — feat(B7): implantação expressa completa e saída bidirecional Catalog v2
- [#2079](https://github.com/Georlan/sistema-gourmet-bistro/pull/2079) — fix(B7): persistir ACK e evitar reenvio de alterações incertas no iFood
