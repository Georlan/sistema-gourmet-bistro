# B14 — Conformidade jurídica, regulatória e governança

O fundador responde pela decisão de oferta. Engenharia demonstra o comportamento por canal e restaurante. Advocacia qualifica obrigações, papéis e cláusulas. Contabilidade valida prestador, documento fiscal e incidência sobre o preço efetivamente contratado. Os controles abaixo integram o Guia Vivo sem alterar os percentuais históricos B0–B13.

## Formalização do prestador SaaS — 07/12/2026

Baseline conferido: PDV `1232976`, contrato Business V4, Legal 3.8 publicada (#1653/#1654); KÔMI `364287f3`, produto consumidor distinto, sem alteração contratual nesta rodada. Este PR acompanha a transição, não muda prestador, configuração, contratos ou cobrança. Não registrar aqui documentos empresariais, contatos pessoais, comprovantes privados ou identificadores de conta.

| Frente | Estado verificável | Evidência necessária para avançar |
|---|---|---|
| Cadastro empresarial | Comprovante da Receita e Certificado Inova Simples conferidos em fonte restrita: cadastro ativo desde 06/12/2026, natureza 234-8 (Empresa Simples de Inovação), CNAE principal 63.19-4/00 e nenhum CNAE secundário informado. A abertura não comprova opção tributária nem habilitação fiscal. | Preservar os dois comprovantes em pasta restrita; validar poderes de representação e situação tributária em separado. [Receita](https://www.gov.br/pt-br/servicos/consultar-cadastro-nacional-de-pessoas-juridicas) · [Manual Inova Simples](https://www.gov.br/empresas-e-negocios/pt-br/inova-simples/preciso-de-informacoes/manual-acesso-inova-simples/manual-inova-simples-inscricao-alteracao-e-baixa.pdf) |
| Prestador PF/PJ | A main ainda opera com PF e Legal 3.8. O [PR #1766](https://github.com/Georlan/sistema-gourmet-bistro/pull/1766) prepara suporte a CNPJ e congela o prestador no comprovante sem regravar histórico; ainda não integrado nem ativado. No head inicial, 93 testes Python e 24 TypeScript passaram; revalidar no head final com PostgreSQL, E2E e CI. | Preservar PF por padrão; aceitar PJ somente sob configuração explícita, com vigência, identidade da oferta e prova imutável do aceite. Testar novas contratações, segunda via, exportação, Meu Plano, renovação, regularização e Super Admin. Não recalcular hashes nem reatribuir aceites históricos; falhar se um aceite tentar usar uma oferta que mudou. |
| Legal 3.9 | Minuta/revisão profissional, não vigente. | Verificar oito textos: termos, condições comerciais, privacidade, DPA, suboperadores/transferências, cookies, termos do cardápio e privacidade do cardápio. Separar contratos novos dos anteriores; advocacia define comunicação, aceite ou instrumento de transferência conforme o contrato e o caso. Não fabricar aceite, mudar preço, plano ou ID protegido. |
| Fiscal e inscrição municipal | Município com o fundador; não repetir SMS, protocolo ou contato. Credenciamento fiscal e opção tributária ainda não comprovados. | Primeiro consultar situação do Simples e protocolo/orientação no Portal Inova Simples, sem protocolar; a [FAQ do MAT da Receita](https://www.gov.br/receitafederal/pt-br/centrais-de-conteudo/publicacoes/perguntas-e-respostas/cnpj/faq-modulo-administracao-tributaria.pdf) distingue esse cadastro do fluxo MAT geral. Contador valida CNAEs, regime, MEI anterior, ISS/IBS/CBS, código do serviço e habilitação para emissão e cancelamento de NFS-e das assinaturas. A [CONCLA](https://cnae.ibge.gov.br/?subclasse=6319400&tipo=cnae&versao=&view=subclasse) contempla acesso a programas pela internet; validar outras atividades reais separadamente. |
| Asaas | Conversão de conta existente documentada, elegibilidade da conta do KÔMA não confirmada. Nenhuma mudança de titularidade. | Confirmar titularidade, status, subcontas, chaves, webhooks, saldo, faturas/estornos, aprovações e tarifas sem alterar dados. [Conversão PF→PJ](https://central.ajuda.asaas.com/hc/pt-br/articles/54533383546907-Como-alterar-a-conta-de-Pessoa-F%C3%ADsica-para-Pessoa-Jur%C3%ADdica-no-Asaas) preserva cobranças, mas [apaga chaves Pix PF](https://central.ajuda.asaas.com/hc/pt-br/articles/58403003325339-O-que-acontece-com-a-chave-Pix-ao-migrar-de-pessoa-f%C3%ADsica-para-jur%C3%ADdica) e não é reversível a PF pelo fluxo padrão. Se uma nova conta for necessária, preparar coexistência por conta/provedor, reconciliação e estornos históricos; não trocar credencial global em produção. Pix Automático fora do corte inicial. |
| iFood | O CNAE 63.19-4/00 é elegível e a migração da conta existente é possível segundo a checagem do credenciamento. Cadastro profissional continua em análise; aceitação da natureza jurídica e mudança de perfil não confirmadas. A prova técnica (#1749/#1755) não substitui credenciamento. | Aguardar resposta no chamado existente, sem duplicar. CNAE elegível não equivale à aprovação cadastral da empresa, mudança de perfil, homologação do app ou liberação comercial. Preservar a integração oficial desativada. [Portal iFood Developer](https://developer.ifood.com.br/pt-BR) |

**Simples Nacional, prioridade:** a Consulta Optantes não retornou situação. Isso não confirma adesão nem ausência dela. O item 2.8 da FAQ do MAT exclui o Inova Simples do fluxo geral de inscrição; a abertura de 06/12 cai na exceção das janelas gerais de 2027, mas isso não fixa prazo operacional pós-abertura para a natureza 234-8. Verificar a inscrição concluída no [Portal Inova Simples](https://maestro.redesim.gov.br/login) e o [acompanhamento oficial](https://www8.receita.fazenda.gov.br/SimplesNacional/Servicos/Grupo.aspx?grp=4&id=80). Confirmar protocolo/efeitos e rito com contador se ausentes; não assumir 30/60 dias, janeiro ou perda de prazo; não protocolar sem autorização.

**e-CAC, triagem documental:** no e-Processo, foi localizada a categoria `SIMPLES NACIONAL E MEI` → `Solicitar inclusão/exclusão ou enquadramento/desenquadramento`. O encaminhamento está apenas em rascunho. Nada foi transmitido ou protocolado; a presença do serviço não confirma que ele seja o rito aplicável ao Inova Simples nem comprova opção, deferimento ou regime vigente. Confirmar o rito antes de transmitir.

**Asaas, corte e continuidade:** app permanece na conta configurada. Depois de confirmar titularidade, administrador, subcontas, saldo e pendências, separar Pix estático de QR dinâmico. Na janela aprovada, pausar apenas novas emissões se necessário, preservar cobranças, webhooks e liquidações em trânsito. Após deferimento, validar nova chave empresarial e conciliar o mesmo identificador de cobrança antes de eventual reemissão; não trocar credencial global nem duplicar cobrança. Conversão cadastral sem rollback para PF; a contingência é operacional. [Requisitos do Asaas](https://central.ajuda.asaas.com/hc/pt-br/articles/32092013910939-Quais-s%C3%A3o-os-requisitos-para-alterar-a-conta-de-Pessoa-F%C3%ADsica-para-Pessoa-jur%C3%ADdica).

**Sequência segura:** prova cadastral e fiscal em paralelo → código PF/PJ com testes e rollback sem reescrever histórico → revisão profissional dos documentos → aprovação de data efetiva, contratos e prestador → credenciamento e faturamento empresarial em janela separada. Nunca reutilizar recebimentos de consumidores dos restaurantes para conciliar a receita SaaS.

**NFS-e SaaS (preparo sem emissão):** não reutilizar emissão ou credenciais fiscais dos restaurantes. Definir prestador por vigência, competência, tomador, preço bruto e tarifa separados, código de serviço aprovado, referência idempotente da nota e consulta após timeout. Testar cancelamento/substituição e reconciliação em produção restrita ou Sandbox. Não habilitar por padrão nem equiparar estorno de pagamento a cancelamento da nota. [Documentação técnica da NFS-e](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita).

**Seguimento B14 no registro existente:** mapear titulares, DPAs e acessos por fornecedor (prévia, sem transferir contas); atualizar ROPA, retenção e incidentes somente conforme o papel e os fluxos efetivos; sincronizar rodapé, checkout, comprovantes e canais com a vigência; separar titularidade de marca/código/licenças e contratos da equipe antes da expansão. KÔMI, INPI, mudanças de fornecedor e ativações produtivas ficam com seus gates próprios. Relatar separadamente o que foi implementado, testado, integrado, publicado e homologado.

## Decisão sobre a primeira cobrança

A seção 6 de Planos 3.7 excluía Pix avulso para novas assinaturas. A Legal 3.8 ativa formaliza a modalidade de Pix convencional por ciclo do Billing V5. O snapshot vigente e a proveniência frontend/backend estão em #1653 e #1654. A liberação do piloto ainda exige as evidências do Tracker, com os aceites históricos preservados. Uma autorização de Pix Automático deve identificar o pagador, a recorrência e sua revogação.

Um restaurante histórico precisa de evidência própria de preço, início e última data gratuita. Para a condição informada de último dia grátis em 30/11/2026, a primeira cobrança é elegível **a partir de 01/12/2026 às 00h de Fortaleza**, após os demais requisitos da oferta. A ausência de vínculo eletrônico exige localizar a prova histórica ou formalizar legitimamente a condição. O registro de benefício comercial e o aceite pelo representante são atos distintos.

## Matriz de risco e evidência de saída

| Blocos | Risco e estado apurado | Dono | Evidência para encerrar |
|---|---|---|---|
| B0, B11, B12 | Dependência de infraestrutura e transferências. Supabase reportou região EUA. Instrumentos aplicáveis e expurgo de backups pendentes de comprovação. | Engenharia + privacidade | Relação serviço, fluxo, região, prazo, contrato assinado e mecanismo aplicável. Restaurar backup isolado e demonstrar reexecução das exclusões devidas. |
| B1, B13 | O #1597 substituiu a associação de comandas por nome pelo vínculo de cliente no restaurante. Os testes cobrem homônimos, telefone, comanda sem vínculo e isolamento entre restaurantes. | Engenharia + operação | Acompanhar o tratamento de comandas históricas sem vínculo e registrar solicitação, identidade verificada, resposta, retenção justificada e encerramento. |
| B2, B13 | Acessibilidade do contrato, checkout e exportação. Cobertura humana pendente. | Produto + QA | Percorrer com teclado, leitor de tela, zoom e contraste, incluindo erros e Pix copia e cola. Guardar versão, navegador, tecnologia assistiva e resultado. |
| B3, B4, B7 | A política do cardápio exclui produtos sujeitos a restrição etária do online. Cobertura por canal ainda pendente. | Produto + engenharia + restaurante | Classificar o produto na origem. Exercitar catálogo, criação de pedido pelo servidor, variações, adicionais, combos, importação e sincronização. Demonstrar venda presencial elegível e histórico preservado. Registrar identidade do vendedor, composição, informação de alergênicos de origem verificável, mínimo, taxas e gorjeta facultativa. |
| B5, B6 | Fatura duplicada, cobrança no trial, carteira errada e acesso após pagamento. Base #1570/#1574/#1576 integrada. V5 em #1584. | Engenharia + financeiro | Um ciclo, uma referência, um lançamento bruto e um avanço de assinatura. Guardar eventos de confirmação e liquidação, taxa/líquido do extrato, reenvio, timeout, cancelamento e estorno no Sandbox. Reconciliar obrigações MP preexistentes antes da troca. |
| B6, B8 | Preços por modalidade e receita. Tarifas e impacto tributário da conta por comprovar. | Financeiro + contador | Anexar tabela de tarifas com vigência, simulação e extrato. Confrontar bruto, taxa, líquido, valor fiscal, parcelas e vencimentos com snapshot aceito. Adicionais homologados grátis para Founders e 0% sobre pedidos próprios. |
| B8, B10 | A assinatura é receita da KÔMA. O pedido é operação do restaurante. Documentos fiscais e habilitação por município/UF dependem do caso. | Contador + engenharia fiscal | Identificar prestador, regime, município, ISS e transição IBS/CBS. Documentar emissão, cancelamento e conciliação da NFS-e do SaaS. Para cada UF e equipamento B10, exigir homologação própria. |
| B9 | Fidelidade, validade de benefício e mensagens comerciais. Base e consentimento dependem da finalidade. | Produto + privacidade | Reproduzir extrato de concessão, resgate, validade, revogação e opt-out de marketing sem suprimir mensagem operacional indispensável. |
| B4, B5, B7 | Custódia, SmartPOS/TEF, balanças, jornada e WhatsApp. Riscos a avaliar por integração. | Fundador + jurídico + engenharia | Mapear destino dos valores, contrato do provedor, atestado aplicável a cartão, equipamento e fluxo presencial. Avaliar autorização do canal WhatsApp, alternativa de atendimento e requisitos metrológicos/trabalhistas antes da oferta. |
| B1, B3, B13 | Marca, dependências, imagens e Komandinha. Titularidade e liberdade de uso pendentes de prova. | Fundador + jurídico | Registro de origem, licença e permissão por ativo. Conferir titular, classes e situação no INPI, com comprovante e data. Documentar licenças transitivas do pacote distribuído. |

## Registro histórico da minuta que antecedeu a Legal 3.8 publicada

A tabela preserva as propostas iniciais comparadas aos oito documentos de `src/legal/legalContentV37.ts`. Consulte `src/legal/legalContentV38.ts` para o texto vigente e a atualização de 03/12 abaixo para a evidência de publicação. O pacote 3.7 e a prova individual de quem já contratou continuam preservados.

| Documento 3.7 | Cláusula proposta ou decisão editorial para a próxima versão |
|---|---|
| Termos de Uso | Antes do aceite, o contratante poderá consultar [nome e CPF/CNPJ do prestador efetivo], endereço e canal eletrônico. O período grátis começa após implantação essencial e liberação aplicável. O cancelamento durante o teste impede a primeira cobrança automática. Quando houver relação de consumo, o canal de cancelamento também receberá o exercício do direito legal de arrependimento. Validar incidência e termo inicial com advogado. |
| Planos | O Pix convencional depende de iniciativa do pagador em cada ciclo. A contratação informará preço-base, adicionais elegíveis, desconto, taxa absorvida ou repassada, número e valor de cada parcela, total, vencimentos e renovação. O desconto anual de 10% incide sobre o plano-base elegível. O Founder histórico mantém R$ 79,90 por mês e licenças adicionais homologadas gratuitas. Durante os cinco dias corridos de tolerância, preservar operação. Após eles, explicitar comandos restritos e acesso a pedidos existentes, fechamento, exportação e suporte. Cada recorrência exige autorização própria e disponibilidade comprovada. |
| Privacidade KÔMA | Para cobrar a assinatura, o prestador trata dados do representante e do pagador, referência da fatura e eventos financeiros. Informar canal de direitos, prestadores efetivamente utilizados, finalidade, retenção e destino. Descrever separadamente equipe e entregadores, inclusive localização quando coletada. |
| DPA | O restaurante poderá instruir pedidos de direitos sobre seus clientes. O operador confirmará escopo e identidade, documentará as fontes atendidas e as retenções devidas. Preservar o aviso contratual ao controlador em até 24h da ciência qualificada e a janela de exportação de até 30 dias aplicável ao encerramento. Ensaiar ambos. |
| Suboperadores | Registrar Asaas para cobrança do SaaS e qualificar suas finalidades próprias. Registrar PostHog, IA e demais fornecedores por fluxo efetivo, papel, região e mecanismo de transferência. Vincular cada declaração a instrumento aplicável e identificável. Manter MP/PagBank nos fluxos correspondentes dos restaurantes. |
| Cookies | Relacionar tecnologia, finalidade, duração e controles conforme o navegador realmente carregar. Revisar persistência em cookie e armazenamento local do PostHog, inicialização por superfície e efeitos de recusa e revogação. |
| Termos do Cardápio | O estabelecimento se identificará antes do pedido e informará preço total, adicionais, entrega, mínimo, alergênicos conhecidos, condições de cancelamento/reembolso e eventual gorjeta facultativa. A política KÔMA exclui do online itens classificados como 18+, inclusive dentro de combos. Descrever canal alternativo e atendimento do pedido já aceito. |
| Privacidade do Cardápio | Identificar controlador, operador, terceiros e finalidades do pedido, entrega, pagamento e fidelidade. Explicar recuperação de histórico e direitos. Informações sobre saúde em observações exigem acesso mínimo e orientação própria. Tratar adesão comercial separadamente de atualizações do pedido. |

## Critério de liberação por funcionalidade

1. No PR, identificar público, canal, efeito financeiro ou pessoal, versão do catálogo e documentos afetados. Registrar fonte oficial e condicionantes de aplicação.
2. Anexar o teste apropriado ao risco, com tenant sintético, versão testada, caso permitido, negativa, retentativa e reversão. Para cobrança, incluir eventos externos e extrato do Sandbox. Para acessibilidade, registrar a tarefa concluída com tecnologia assistiva.
3. Registrar a decisão de quem pode tomá-la, a data, o escopo e a referência documental em local restrito. Manter segredos, CPF, comprovantes identificáveis e URLs de fatura fora do Git.
4. No tracker, registrar separadamente código integrado, versão entregue por serviço, homologação operacional e aprovação da oferta. Se uma evidência essencial faltar, manter a modalidade indisponível e abrir a próxima tarefa com responsável e critério de saída.

## Referências oficiais

- Formação da oferta, identificação, cancelamento e arrependimento quando aplicáveis. [Decreto 7.962/2013](https://www.planalto.gov.br/ccivil_03/_ato2011-2014/2013/decreto/d7962.htm) e [CDC](https://www.planalto.gov.br/ccivil_03/leis/l8078compilado.htm).
- Diferenciação por prazo ou instrumento e divulgação de descontos. A tarifa contratada, o efeito tributário e o preço anterior exigem prova própria. [Lei 13.455/2017](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2017/lei/l13455.htm).
- Tratamento de dados, direitos, registros e transferências. [LGPD](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm), [Marco Civil, art. 15](https://www.planalto.gov.br/ccivil_03/_ato2011-2014/2014/lei/l12965.htm) e [ANPD sobre transferências](https://www.gov.br/anpd/pt-br/assuntos/assuntos-internacionais/transferencia-internacional-de-dados).
- O prazo geral do controlador para incidente com risco ou dano relevante é de três dias úteis. Verificar regras específicas e eventual enquadramento de pequeno porte. Registrar separadamente o aviso contratual operador–controlador. [ANPD sobre incidentes](https://www.gov.br/anpd/pt-br/canais_atendimento/agente-de-tratamento/comunicado-de-incidente-de-seguranca-cis).
- Venda de álcool a menores, acessibilidade digital, fiscal e marca. [ECA, art. 243](https://www.planalto.gov.br/ccivil_03/leis/l8069compilado.htm), [LBI, art. 63](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2015/lei/l13146.htm), [Portal Nacional da NFS-e](https://www.gov.br/nfse/pt-br) e [INPI](https://www.gov.br/inpi/pt-br/servicos/marcas/guia-basico).
- O Asaas permite testar estornos no Sandbox. Para chargeback, o suporte de integrações solicita o ID da cobrança de teste. [Matriz do Sandbox Asaas](https://docs.asaas.com/docs/o-que-pode-ser-testado).

## Evidência Billing V5.4 em 30/11/2026

No Asaas Sandbox, uma fatura de R$ 5,00 emitida no painel foi paga via
QR Pix dinâmico entre duas contas de teste. O estorno integral sintético de
R$ 79,90 foi concluído no painel. A conciliação no KÔMA da mesma fatura
emitida pelo seu backend ainda depende de homologação. A Legal 3.7 permanece
vigente e a minuta 3.8 do PR #1602 requer revisão antes de publicação.

Tarifa padrão do provedor serve para formar preços. Promoções servem à
previsão e à apuração de custo. Repasse, informação prévia no checkout,
efeitos do cancelamento e tratamento de acesso após estorno exigem validação
jurídica. A classificação contábil do bruto, tarifa, líquido e estorno em
períodos distintos exige validação contábil.


### Proposta para acesso após estorno — pendente de aprovação

Não usar estorno como cancelamento automático de plano ou retirada de dias
pagos. Estorno parcial não altera o acesso por si só. No integral ou em
chargeback concluído, encaminhar para decisão auditada conforme o aceite e
a situação da assinatura; preservar consulta, exportação e suporte, não
reabrir a fatura estornada por callback atrasado e não emitir nova cobrança
automaticamente. Produto, jurídico e financeiro devem aprovar a política,
a comunicação e o efeito por cenário antes da aplicação. Esta proposta não
altera a Legal 3.7 nem dá vigência à minuta 3.8.

Separar estorno solicitado, em processamento, negado e concluído. Falha ou
pendência conserva o acesso vigente e não gera reversão financeira. No parcial
concluído, registrar o incremento estornado e o crédito original. No integral
concluído, registrar motivo, referência, valor, datas e decisão de acesso antes
de mudar a assinatura. Preservar consulta e exportação durante eventual revisão.
Submeter o prazo de comunicação, a base contratual e o tratamento contábil de
cada caso à aprovação antes do piloto.


### Evidência de bancada Billing V5.5 — 30/11/2026

A decisão do fundador autoriza preparar preço final superior em modalidades mais onerosas. Não autoriza publicação nem vigência de nova oferta. Pix mantém o preço-base com custo absorvido na preparação. Cartão não entra no piloto. A simulação de cartão mensal a 2,99% + R$ 0,49, antes do impacto fiscal, resulta em R$ 103,48 (Pocket), R$ 185,95 (Pro) e R$ 309,65 (Premium); confirmar tarifa permanente e tratamento fiscal antes de publicar. Não usar a tarifa de teste do Sandbox como comprovação de tarifa padrão.

[O worker emitiu uma fatura sintética Pix de R$ 79,90 com QR dinâmico](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/46534369887/job/142256480267), mas [o pagamento não completou no Sandbox](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/46534877754/job/142258230613). A Legal 3.7 continua vigente; a minuta 3.8 segue sem homologação de oferta, decisão final de acesso pós-estorno ou revisão contábil/jurídica formal. Não usar a evidência técnica isolada para abrir contratação Pix.

### Atualização de conformidade Billing V5.5 — 01/12/2026 (branch sincronizada com `79804b8e`)

- A direção comercial do fundador para a regra de acesso após estorno (`05.12`: parcial preserva o período; integral do ciclo vigente encerra a cobertura paga daquele ciclo; integral de ciclo anterior preserva ciclo posterior já pago; pendência/recusa preserva acesso; estorno não autoriza nova cobrança automática) está implementada no código do PR `#1584` (`20261201billrefund`, revalidada em PostgreSQL 17 descartável) e redigida na minuta Legal 3.8 (`#1602`).
- A **Legal 3.7 permanece congelada e vigente** (`tests/legalVersionParity.test.ts` e `tests/legalPublicFlow.test.ts` aprovados após sincronização com `main`).
- **Legal 3.8 ativada em `03/12/2026` (`#1653` `be7f6014` + `#1654` `9af2cb79`):** snapshot `src/legal/legalContentV38.ts` (`db431d6aa89a8d9173c066d5b5161105006f29e7`) formaliza Pix por ciclo com tarifa absorvida e regra pós-estorno `05.12`, mantendo `3.4`–`3.7` congelados (`tests/legalVersionParity.test.ts` e `tests/legalPublicFlow.test.ts` `27 passed`; `#1602` encerrado como superado). Prestador confirmado em CPF (`KOMA_LEGAL_PROVIDER_*` no Railway) e chave Pix `georlanjunior@gmail.com` compatível. Permanecem como controles contínuos: regularização documental do ID 6 e acompanhamento contábil/fiscal antes de ativar `KOMA_SAAS_AUTO_BILLING_ENABLED` / allowlist do piloto.
- **Wave A (`94108215`) e Wave B (`20261201submgr`) — 01/12/2026:** PR `#1584` integrado em dark launch no Railway com todas as flags/allowlists desligadas (Legal 3.7 segue vigente e checkout legado preservado). A Wave B adiciona controles administrativos auditados em `America/Fortaleza` (`saas_subscription_admin.py` + `SuperAdminSubscriptionManagerModal.tsx`) exigindo motivo obrigatório, pré-visualização prévia, validação contratual e proteção integral de dias grátis sem fabricar aceites ou pagamentos.

## Atualização de transição CPF → CNPJ — 08/12/2026

- **Engenharia (`#1725` e `#1766`):** `#1725` integrado em `main`; `#1766` sincronizado com `main` preservando o prestador PF por padrão (`KOMA_LEGAL_PROVIDER_PJ_ENABLED=false` e `PJ_APPROVED_LEGAL_BUNDLE=None`) até publicação jurídica e ativação coordenada.
- **iFood (`koma-pdv`):** homologação aprovada em `07/12/2026` às `16h58` (Fortaleza) para os módulos `ORDER` e `EVENTS`. Chamado `37574237` resolvido: aba **Permissões** desbloqueada para solicitar autorização de loja (`Pedir autorização` habilitado); suporte registrou que não realiza revogação/reemissão de `clientSecret` exceto em situações excepcionais. A base técnica homologada (`#1749`/`#1755`) já foi integrada na `main` via `#1789` (`0c6f46d7`), mantendo o piloto desativado por padrão até autorização da loja e conferência de credencial.
- **Asaas:** conta PF auditada (`Nível 3`, sem subcontas, sem cobranças pendentes/vencidas, sem estornos/chargebacks e sem assinaturas ativas; webhook `KOMA Billing V5` ativo; chave Pix PF dependente de substituição após conversão). Tela de conversão PF → PJ preparada e aguardando preenchimento final de enquadramento e autorização explícita do fundador, para então cadastrar a nova chave Pix empresarial e validar cobrança sintética e webhooks.
- **Fiscal (Inova Simples × Simples Nacional):** o Inova Simples (`234-8`, protocolo concluído em `06/12/2026`) não constitui regime tributário. A **Resolução CGSN nº 183/2025** revogou os incisos I a IV do § 5º do art. 6º da Resolução CGSN nº 140/2018 (antiga regra de 30/60 dias), passando a prever opção simultânea à inscrição no CNPJ via Redesim/MAT (com prazo de 30 dias da inscrição para regularização cadastral). Como o Inova Simples (`234-8`) ainda não está integrado ao MAT da Redesim para inscrições (item 2.8 da FAQ do MAT), a consulta comum do e-CAC retorna indevidamente "fora do período". **Lucro Presumido não é automaticamente o regime adotado pela empresa** (exige opção formal nos termos da Lei nº 9.430/1996); nenhum regime é presumido antes da definição/deferimento oficial. Minuta de requerimento de análise/inclusão no Simples Nacional (fundamentada em LC 123/2006 arts. 16 e 65-A, CGSN 140/2018, CGSN 183/2025, Cosit 181/2024 e CGSN 186/2026 c/c 194/2026) pronta em fonte restrita, aguardando assinatura e protocolo no e-CAC pelo fundador; inscrição municipal segue com o fundador.
- **Legal 3.9 (`#1769`) e ROPA/DPA (`#1770`):** dados cadastrais da PJ conferidos em fonte restrita para fechamento da minuta 3.9; pacote permanece não vigente até definição do canal institucional de privacidade, parecer profissional, conversão Asaas e janela de ativação coordenada, preservando integralmente todos os aceites anteriores e o ID 6.
