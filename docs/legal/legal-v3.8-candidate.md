# Legal 3.8 — Minuta integral de revisão (NÃO VIGENTE)

**Estado:** candidata técnica para revisão do fundador, advogado e contador. Não é oferta publicada, parecer jurídico ou aceite. Nenhuma data de vigência foi fixada. Nenhuma alteração na Legal 3.7 ou no fluxo de aceite.

**Baseline:** main 2058d9a1ba5af01538d92c757f05eeec69dfe1f2; oito documentos efetivos exportados de src/legal/legalContentV37.ts; catálogo Business V4. A minuta preserva as seções não substituídas da versão 3.7, incluindo condições históricas e responsabilidades. Os nomes e condições herdados exigem conferência com a situação real antes da publicação.

## Portões de revisão (internos, não fazem parte do contrato)

**Decisão comercial do fundador em 30/11/2026:** autorizada a preparação da revisão e de preços diferenciados para modalidades mais onerosas. Usar Pix por fatura com custo absorvido como referência. Para cartão, avaliar preço que preserve o líquido do plano após a tarifa padrão do gateway. Para boleto, definir absorção ou diferença depois de confirmar o custo padrão da conta e o impacto comercial. Promoção do provedor serve à apuração de custo. A validação profissional, a homologação de cada meio e a vigência formal têm evidências próprias.

- Confirmar identidade, natureza jurídica, endereço, canais e documentos fiscais do prestador real. Não inventar identificação nem publicar CPF/CNPJ pessoal no repositório.
- Confirmar a data de vigência, versões/hashes, prova de aceite, acesso ao comprovante, comunicação material e regras de coexistência de contratos. Não atualizar clientes antigos por simples troca da versão. Identificar o prestador efetivo por comprovante privado e verificar a informação exibida antes do aceite; nome e município no código não comprovam natureza jurídica, registro fiscal ou endereço.
- Compatibilizar com PR #1584 e homologação financeira: não anunciar Pix, boleto, cartão ou Pix Automático se não estiver efetivamente disponível. Confirmar tarifa-padrão contratada, incidência fiscal, condições de reembolso e política de preços com advogado/contador. Promoções do provedor servem à apuração e à previsão interna de custos; não constituem base da tabela ofertada. Preservar o checkout anterior ao cutover e as condições históricas, inclusive Founder de R$ 79,90 e o restaurante ID 6. Nenhuma mudança no faturamento dos consumidores dos restaurantes.
- Confirmar enquadramento da LGPD, papéis por fluxo, bases legais (especialmente dados de saúde), encarregado ou canal de direitos, fornecedores ativos, países, retenção e mecanismos de transferência com evidência contratual. As descrições condicionais não comprovam ativação.
- Validar a efetiva aplicação de restrições no cardápio, opt-out, cookies, direitos do titular, retenção, exportação, incidentes e permissões. PR #1597 ainda não comprova homologação.
- Revisar cláusulas herdadas de limitação de responsabilidade, foro, mudança de fornecedor, cancelamento anual, reajuste, comunicações e identificação jurídica. Não declarar aprovação profissional.
- Confirmar operação de suporte e exportação compatíveis com as promessas. Usar dados sintéticos; preservar ID 6 e contratos existentes.
- Após aprovação, implementar novo snapshot Legal 3.8 separado do 3.7, paridade frontend/backend, versão e hash imutáveis, evidência do aceite e teste da jornada. A minuta não altera src/legal/legalEvidence.ts.

**Aprovação do fundador para preparação em 01/12/2026:** registrar a regra de acesso por ciclo descrita na minuta. Isso não constitui parecer jurídico/contábil, autorização para cobrar em produção ou aceite por contratantes. Confirmar de forma privada o titular, a instituição atual e a compatibilidade da chave de recebimento indicada com o prestador efetivo; não registrar a chave pessoal no repositório nem transferi-la automaticamente.

### Evidência exigida antes de liberar a 3.8

Conferência em 30/11/2026: na main `fd8beedac07691ce6107b84ed889b63c8ff4c74b`, frontend, backend e evidência de aceite ainda apontam para 3.7; fonte congelada `03427cae3ff5ee38c177d90b02fb9b2cbe7e9904`, blob `ef71bf434db62906db0d0430a1afbbd08b634347`. O catálogo Business V4 é a referência de preço-base, não de disponibilidade de cada meio. O PR #1584 é uma frente separada; CI verde não substitui homologação financeira nem valida o preço de oferta.

| Peça | Evidência de saída antes de vigência |
|---|---|
| Termos de Contratação | Identificação do prestador antes do aceite; teste de trial, cancelamento, comprovante e preservação do snapshot antigo. |
| Condições Comerciais | Preço total igual no resumo, aceite, fatura e comprovante; parcelas e vencimentos visíveis; teste de troca de modalidade sem reaproveitar aceite anterior; preservar contratos históricos. |
| Privacidade do KÔMA | Conferir o ROPA por finalidade e validar o canal de direitos, papéis e dados efetivamente coletados, inclusive faturamento. |
| DPA | Exercitar isolamento, direitos atendidos por identidade verificada e sem dados de terceiros, aviso de 24h e exportação no encerramento. |
| Suboperadores | Conferir fornecedor, fluxo, papel, região, retenção e instrumento efetivamente aplicável; DPA público não comprova adesão. |
| Cookies | Verificar no navegador o que é persistido ou enviado antes do consentimento, após aceitar, após recusar e após revogar, por superfície. |
| Termos do Cardápio | Verificar identidade do restaurante e preço total antes do pedido; testar restrição etária no fluxo autorizado e direito de atendimento sem renúncia genérica. |
| Privacidade do Cardápio | Conferir segregação de entrega, CRM, dados de saúde e marketing; testar direitos com dados sintéticos e sem cruzamento entre restaurantes. |

Teste de paridade a preservar: `tests/legalVersionParity.test.ts`. Na futura ativação, comparar versão, commit e blob em frontend/backend; resolver comprovantes Legais 3.7 e 3.8 pelo snapshot aceito; demonstrar que um aceite histórico não ganha texto, preço, data ou hash novos. A minuta não cria a versão ativa, o aceite ou a oferta. A revisão profissional e a data de entrada em vigor permanecem portões separados.

## Fontes oficiais para validação

- [LGPD (arts. 6, 7, 11, 18, 19, 33, 37, 41, 46 e 48)](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm)
- [ANPD — transferência internacional, Resolução 19/2024](https://www.gov.br/anpd/pt-br/assuntos/assuntos-internacionais/transferencia-internacional-de-dados)
- [ANPD — comunicação de incidente, Resolução 15/2024](https://www.gov.br/anpd/pt-br/canais_atendimento/agente-de-tratamento/comunicado-de-incidente-de-seguranca-cis)
- [ANPD — regulamentação aplicável, inclusive agentes de pequeno porte e encarregado](https://www.gov.br/anpd/pt-br/acesso-a-informacao/institucional/atos-normativos/regulamentacoes_anpd/)
- [Marco Civil da Internet](https://www.planalto.gov.br/ccivil_03/_ato2011-2014/2014/lei/l12965.htm)
- [CDC](https://www.planalto.gov.br/ccivil_03/leis/l8078compilado.htm)
- [Decreto 7.962/2013](https://www.planalto.gov.br/ccivil_03/_ato2011-2014/2013/decreto/d7962.htm)
- [Lei 13.455/2017](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2017/lei/l13455.htm)
- [ECA](https://www.planalto.gov.br/ccivil_03/leis/l8069compilado.htm)
- [LBI](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2015/lei/l13146.htm)

---

## Conteúdo candidato das oito peças

---

## Termos de Contratação e Uso do KÔMA — candidata 3.8

### 1. Identificação das partes e formação do contrato

O KÔMA é uma plataforma de software como serviço operada, nesta versão contratual, por Georlan Gomes e Silva Júnior, estabelecido em Limoeiro do Norte/CE. A identificação fiscal completa, o endereço e os canais oficiais do prestador constam do fluxo de contratação e do Comprovante Individual da Contratação, sem necessidade de exposição de documento fiscal pessoal no código-fonte público.

O contratante é a pessoa física ou jurídica identificada no fluxo de contratação. Quem aceita estes documentos em nome de estabelecimento ou pessoa jurídica declara possuir poderes ou autorização suficientes para contratar e assume a responsabilidade pela veracidade dos dados informados.

Integram o contrato o Comprovante Individual da Contratação, estes Termos, as Condições Comerciais aceitas e o Anexo de Tratamento de Dados Pessoais (DPA). Políticas e avisos de privacidade complementam a transparência sobre os tratamentos de dados.

Antes da contratação onerosa, a identificação efetiva do prestador, o endereço físico e eletrônico, os canais de atendimento e as condições integrais da oferta serão apresentados ao representante. A identificação não será inferida de marca, conta bancária ou cadastro incompleto. A pessoa responsável pela contratação deve poder corrigir erros antes do aceite e obter cópia do instrumento.


### 2. Natureza empresarial e normas obrigatórias

O KÔMA é oferecido principalmente como ferramenta utilizada na atividade profissional ou empresarial do estabelecimento. Essa qualificação não exclui normas de ordem pública que sejam obrigatoriamente aplicáveis ao caso concreto, inclusive normas de defesa do consumidor quando presentes os respectivos requisitos legais.

Em caso de divergência econômica entre textos gerais e o Comprovante Individual da Contratação, prevalecem o plano, o ciclo, o preço fixo, a taxa percentual e as condições individualmente registradas no aceite, sem prejuízo de direitos legais indisponíveis.


### 3. Objeto, módulos e licença de uso

O KÔMA fornece tecnologia para apoiar a operação e a gestão do estabelecimento. Conforme o plano contratado e os recursos efetivamente habilitados, a plataforma pode abranger mesas, comandas, balcão, caixa, cardápio digital, retirada, delivery, produção, KDS, impressão operacional, estoque, fichas técnicas, equipe, clientes, relatórios, entregadores, fidelização e integrações de pagamento.

A existência técnica de um módulo no software não significa que ele esteja incluído em todos os planos ou homologado para uso comercial. Os recursos contratados são os descritos nas Condições Comerciais e na oferta apresentada antes do aceite.

Durante a vigência, o contratante recebe licença limitada, não exclusiva, intransferível e não sublicenciável para uso do KÔMA em sua própria operação. Não há cessão de código-fonte, marca, arquitetura, métodos, documentação interna ou demais ativos intelectuais.


### 4. Conta, equipe e segurança de acesso

- O contratante deve manter cadastro, contatos e responsáveis atualizados.
- O contratante administra os acessos de sua equipe e deve remover usuários que deixem de precisar do sistema.
- Credenciais, tokens e sessões não devem ser compartilhados de forma indevida.
- O KÔMA pode invalidar sessões, exigir nova autenticação ou bloquear acessos diante de risco de fraude, comprometimento de credenciais ou ameaça à segurança.
- A segregação de acessos por restaurante e por função não elimina a responsabilidade do contratante pelos dispositivos e credenciais sob seu controle.

### 5. Responsabilidades do estabelecimento

- Manter corretos produtos, preços, descrições, imagens, ingredientes, disponibilidade, horários, áreas e taxas de entrega.
- Responder pela venda, preparo, qualidade, higiene, segurança sanitária, retirada, entrega e atendimento ao consumidor.
- Cumprir as obrigações fiscais, sanitárias, trabalhistas, consumeristas e regulatórias próprias de sua atividade.
- Classificar e tratar corretamente produtos sujeitos a restrição etária ou outra limitação legal.
- Conservar fora da plataforma os documentos cuja guarda a lei imponha diretamente ao estabelecimento quando necessário.
- Não utilizar o KÔMA para fraude, atividade ilícita, ataque, violação de direitos ou comercialização proibida.

### 6. Cardápio digital e pedidos

O Cardápio Online disponibilizado pelo KÔMA constitui canal tecnológico para apresentação de produtos, recebimento de pedidos e acompanhamento de compras realizadas pelo consumidor junto ao estabelecimento. O restaurante responde pelas informações comerciais publicadas, pela oferta, pelos alimentos e pela relação de consumo relativa aos produtos vendidos, respondendo o KÔMA pelas obrigações decorrentes de sua atividade tecnológica.

O CONTRATANTE poderá definir a ordem de apresentação de categorias, produtos, destaques e recomendações comerciais no Cardápio Online, respeitadas as funcionalidades contratadas, respondendo pela veracidade, exatidão e atualização de preços, descrições, imagens, disponibilidade, composição, alergênicos, horários de atendimento e taxas de entrega.

O WhatsApp não é requisito para o consumidor realizar uma compra quando o checkout próprio do cardápio estiver disponível.

O KÔMA pode aplicar validações técnicas, regras de segurança, limites operacionais, controles de idempotência e mecanismos de prevenção de duplicidade e abuso, disponibilizando estados de pedido como criado, aceito, rejeitado, em preparo, pronto, despachado e concluído.

O envio do pedido registra uma solicitação ao estabelecimento. O fluxo operacional pode exigir confirmação e aceite prévio do restaurante antes do início do preparo.


### 7. Produtos sujeitos a restrição etária

O KÔMA adota política restritiva para produtos sujeitos a restrição etária: o cardápio e o checkout online não são canais destinados à oferta de bebidas alcoólicas ou de outros itens que devam ser classificados como 18+ ou equivalente.

Enquanto o recurso de classificação automática ainda não estiver disponível, o estabelecimento deve manter esses itens fora do cardápio online. Quando a identificação por tag 18+ ou classificação equivalente estiver habilitada, a marcação deverá funcionar como gate de publicação e sincronização, impedindo que o item seja transferido, publicado ou disponibilizado para compra no cardápio online.

O item restrito poderá permanecer no catálogo interno, PDV ou operação presencial quando sua comercialização for legal e o estabelecimento cumprir as verificações e demais obrigações aplicáveis. O restaurante continua responsável por classificar corretamente os produtos e o KÔMA poderá ocultar, bloquear ou rejeitar a publicação online de item identificado como restrito.


### 8. Pagamentos de consumidores e papel do provedor

O KÔMA poderá disponibilizar integrações tecnológicas com prestadores externos de serviços de pagamento, incluindo Mercado Pago e PagBank, conforme as modalidades habilitadas para o estabelecimento.

A contratação, habilitação, análise cadastral, liquidação financeira, tarifas próprias do provedor, limites operacionais, bloqueios, reservas, estornos, contestações e demais obrigações financeiras são regidos pelas condições próprias do respectivo provedor externo, observadas as responsabilidades legais de cada parte.

A disponibilização de integração tecnológica não implica garantia de aprovação cadastral, de disponibilidade contínua do serviço externo ou de liquidação de qualquer operação, respondendo o KÔMA pelas falhas que lhe sejam diretamente imputáveis na camada de software e integrações da plataforma.

Na modalidade Pix Direto do estabelecimento, o CONTRATANTE poderá cadastrar chave Pix vinculada a conta de sua titularidade ou legitimamente utilizada para recebimento de suas vendas. Nessa modalidade, o KÔMA disponibiliza recursos tecnológicos para apresentação dos dados de pagamento e geração de QR Code, sem receber, custodiar, reter ou liquidar recursos financeiros.

Compete ao CONTRATANTE verificar a titularidade, validade e correção da chave Pix cadastrada, conferir o efetivo crédito na instituição bancária recebedora e executar a conciliação manual no caixa, respondendo pelos dados bancários informados. A geração de QR Code ou a apresentação de comprovante pelo consumidor não representam, isoladamente, confirmação bancária de liquidação.

Na modalidade Pix Direto, compete ao estabelecimento recebedor realizar os procedimentos de devolução de valores ao consumidor por meio da instituição financeira responsável pela conta de recebimento, observadas as hipóteses de cancelamento, pagamento indevido, cobrança duplicada e demais direitos previstos na legislação aplicável. O KÔMA não realiza a liquidação nem a devolução financeira de valores que não tenha recebido ou mantido sob sua custódia, permanecendo responsável pelas falhas diretamente atribuíveis às funcionalidades tecnológicas que disponibiliza.


### 9. Taxa KÔMA sobre pagamentos online

Nas contratações regidas pela presente versão contratual, o KÔMA não cobra comissão percentual, taxa de intermediação ou participação sobre o valor dos pedidos realizados pelo Cardápio Online, sendo de 0% (zero por cento) a comissão da plataforma sobre tais pedidos nos planos Pocket, Pro e Premium.

A ausência de comissão KÔMA não afasta a cobrança da assinatura mensal ou anual contratada, nem de serviços ou módulos adicionais que venham a ser expressamente contratados.

Tarifas, encargos, custos de processamento, taxas de adquirência, antecipações, estornos ou contestações cobrados por instituições financeiras, adquirentes ou prestadores externos de pagamento (como Mercado Pago e PagBank) não constituem remuneração do KÔMA e são pagos diretamente pelo estabelecimento ao respectivo provedor.

Contratos anteriormente celebrados permanecem preservados quanto às condições e percentuais registrados nos respectivos snapshots comerciais aceitos no momento da contratação. Nos pagamentos futuros desses estabelecimentos, o KÔMA aplica isenção de comissão sobre pedidos online, não havendo retenção de split remuneratório ou aplicação de application_fee pela plataforma. Nenhuma comissão será restabelecida sem previsão contratual válida, comunicação prévia e aceite formal quando aplicável.


### 10. Contratação do SaaS, meios de pagamento e liberação

A contratação da assinatura do KÔMA é distinta da compra de alimentos no restaurante. Para novas ofertas, poderão ser utilizados Pix convencional por ciclo, cartão, boleto e Pix Automático, exclusivamente quando a modalidade estiver habilitada, juridicamente compatível e homologada para o fluxo concreto. A disponibilidade de uma integração técnica não constitui oferta.

No Pix convencional, o pagamento de cada fatura depende de iniciativa do pagador; não há débito automático. A emissão programada de uma fatura não equivale a autorização para movimentar a conta do cliente. Pix Automático e cartão recorrente exigem autorização válida e específica, com informação sobre valor, periodicidade, vencimento e cancelamento.

Nas ofertas com teste gratuito, nenhum débito automático ou captura da mensalidade ocorrerá antes de encerrado o período gratuito. A liberação do restaurante e o início do teste obedecem às regras de implantação e segurança descritas nestes instrumentos.


### 11. Teste gratuito

O Pocket desta versão é elegível ao teste gratuito do componente fixo, nas mesmas condições dos planos Pro e Premium.

Salvo oferta individual diferente, novas contratações elegíveis de Pocket, Pro e Premium recebem 7 dias completos de teste sem cobrança do componente fixo. O período não começa durante inscrição, aceite, criação de senha ou implantação inicial.

Para Pocket, Pro e Premium, a implantação mínima exige dados básicos do estabelecimento, horários de funcionamento, ao menos um produto ativo publicado no catálogo e modalidades de operação configuradas. Após concluir esses quatro itens, a equipe KÔMA confere a implantação e libera a operação por meio do SuperAdmin; somente nessa liberação começam os 7 dias completos.

Nesta versão, a comissão KÔMA sobre pedidos online é 0% nos três planos, inclusive durante o teste. Tarifas de terceiros permanecem separadas e são pagas pelo estabelecimento diretamente ao provedor conectado. O trial alcança somente o componente fixo.

No Pix da mensalidade, cada QR Code é uma cobrança independente e não cria débito automático para períodos posteriores.

A data e o horário de início e de encerramento do teste serão apresentados ao contratante. O último dia gratuito integral não pode ser convertido em dia de cobrança obrigatória. O cancelamento durante o teste impede a primeira cobrança automática. Eventual antecipação voluntária expressamente disponibilizada não reduzirá o período gratuito restante nem representará autorização recorrente.


### 12. Cobrança, renovação e inadimplência

Valores, ciclo de cobrança e reajustes constam das Condições Comerciais e do Comprovante Individual da Contratação. A modalidade mensal renova mensalmente até o cancelamento; a modalidade anual renova a cada 12 meses enquanto a recorrência permanecer ativa.

O valor mensal equivalente exibido para o plano anual é referência comparativa e não significa parcelamento em 12 cobranças.

Havendo atraso, aplica-se a tolerância descrita nas Condições Comerciais. A suspensão por inadimplência deve ser reversível após regularização e não autoriza exclusão imediata dos dados.

A oferta e o comprovante individual informarão o preço total, o ciclo, o desconto, adicionais contratados, condições específicas da modalidade, valor e quantidade de parcelas quando aplicável, data do primeiro vencimento e renovação. Uma nova tarifa do provedor não modifica automaticamente o valor aceito.

O atraso não autoriza o KÔMA a apagar informações ou impedir acesso aos meios de regularização. A restrição comercial deve ser proporcional, reversível e compatível com as Condições Comerciais, preservados pedidos já recebidos, fechamento de caixa, histórico, exportação e suporte nos termos aplicáveis.


### 13. Documentos operacionais, fiscalidade e contabilidade

O estabelecimento é responsável por apurar e cumprir suas próprias obrigações tributárias e fiscais. Salvo indicação expressa de módulo fiscal específico devidamente homologado e contratado, o KÔMA não realiza a emissão fiscal da venda do restaurante.

Comandas, pedidos, conferências de mesa, impressões de cozinha, fechamentos, históricos SmartPOS, relatórios e demais comprovantes operacionais do KÔMA são documentos não fiscais e não substituem NFC-e, NF-e, NFS-e, CF-e ou outro documento fiscal legalmente exigido.

A importação de XML, número ou informação de nota para estoque não significa emissão, escrituração, validação tributária ou contábil pelo KÔMA. Relatórios, DRE de vendas e controles financeiros têm finalidade gerencial e não constituem consultoria contábil, fiscal ou jurídica.

Quanto à própria assinatura do KÔMA, o prestador emitirá os comprovantes e documentos fiscais ou equivalentes que sejam exigíveis segundo seu enquadramento jurídico e tributário vigente.


### 14. Hardware, impressão e SmartPOS

Impressoras, terminais, SmartPOS e aplicativos auxiliares dependem de hardware compatível, sistema operacional, rede, configuração e disponibilidade do fornecedor. A existência de simulador, bridge de desenvolvimento ou código experimental não significa homologação para uso comercial.

Somente integrações identificadas pelo KÔMA como disponíveis em produção e, quando necessário, incluídas no plano ou contratação específica são parte efetiva do serviço contratado.


### 15. Dados pessoais e LGPD

As partes obrigam-se ao cumprimento da Lei Geral de Proteção de Dados Pessoais (Lei nº 13.709/2018 - LGPD). Para os dados pessoais tratados na operação do restaurante, gestão de pedidos, clientes e histórico de compras, o CONTRATANTE atua como Controlador e o KÔMA como Operador, regidos pelo Acordo de Tratamento de Dados Pessoais (DPA).

O KÔMA poderá fornecer ferramentas de inteligência de vendas e relacionamento com clientes (CRM), englobando segmentação, indicadores de recência, frequência de compras (RFM), ticket médio e histórico transacional.

Quando tais ferramentas forem utilizadas para finalidades comerciais definidas pelo CONTRATANTE, este responde pela identificação da base legal aplicável, pela transparência perante os consumidores titulares, pela legitimidade de campanhas promocionais e pelo atendimento aos direitos dos titulares, cabendo ao KÔMA atuar como operador nos limites das instruções lícitas e do DPA.

A disponibilização de funcionalidades de CRM não autoriza o envio de comunicações publicitárias abusivas (spam), nem autoriza a formação de bases compartilhadas ou transferência de dados entre estabelecimentos distintos.

O KÔMA trata dados da sua própria contratação, cobrança, segurança e atendimento como controlador nas finalidades que determina. As funções de cada parte são definidas por tratamento, e não apenas pela denominação contratual. O uso de IA, telemetria ou fornecedores não autoriza a criação de bases de clientes compartilhadas entre restaurantes.


### 16. Dados sensíveis em observações

Campos de observação podem receber informação de alergia, intolerância ou outra condição de saúde quando o consumidor voluntariamente a informar por ser necessária à preparação segura do pedido.

O estabelecimento deve limitar o uso ao pedido correspondente e não deve inserir ou incentivar a inserção de dados sensíveis sem relação com a finalidade operacional. O KÔMA pode aplicar minimização, acesso restrito e regras de retenção adequadas ao risco.

A informação de saúde não será usada para publicidade, perfilamento comercial ou treinamento de modelos de IA. A finalidade, a necessidade, a hipótese legal aplicável e a retenção desse dado sensível devem ser avaliadas pelo controlador, com acesso limitado ao necessário para o pedido.


### 17. Suboperadores e transferências internacionais

O KÔMA utiliza fornecedores de infraestrutura, banco de dados, armazenamento, entrega de conteúdo, e-mail, mensagens, pagamentos, fontes e monitoramento, conforme documento público de Suboperadores e Transferências.

Alguns tratamentos podem ocorrer fora do Brasil. Quando houver transferência internacional de dados pessoais, serão adotados os mecanismos aplicáveis da LGPD e da regulamentação da ANPD, com transparência sobre finalidade, país ou região, agentes envolvidos e direitos dos titulares.


### 18. Segurança e incidentes

O KÔMA adota medidas técnicas e administrativas razoáveis e proporcionais aos riscos, incluindo segregação de tenants, controle de acesso, proteção de credenciais, criptografia aplicável, idempotência em fluxos críticos e procedimentos de resposta a incidentes.

Nenhum serviço conectado à internet oferece risco zero. O KÔMA pode restringir temporariamente funcionalidades para conter vulnerabilidade, fraude, indisponibilidade crítica ou incidente.

Incidentes envolvendo dados pessoais serão avaliados e comunicados conforme a LGPD, as normas da ANPD, o DPA e o procedimento interno aplicável.


### 19. Conteúdo, propriedade intelectual e confidencialidade

O contratante mantém os direitos que possuir sobre seus dados, marcas, cardápios, fotografias e demais conteúdos. Concede ao KÔMA apenas a licença necessária para hospedar, processar, exibir e transmitir esse conteúdo para executar o serviço.

O contratante declara possuir autorização para os conteúdos que inserir. Cada parte deve proteger informações confidenciais recebidas da outra e utilizá-las apenas para execução do contrato, segurança, suporte, cumprimento legal ou exercício de direitos.


### 20. Disponibilidade, manutenção e suporte

O atendimento humano padrão é oferecido todos os dias, das 09h às 23h, no horário de Brasília, pelos canais oficiais divulgados pelo KÔMA. Atendimento prioritário significa preferência na fila, não garantia absoluta de solução em prazo determinado.

O KÔMA emprega esforços razoáveis para manter o serviço disponível e seguro, mas não oferece percentual mínimo de uptime salvo contratação específica. Internet, energia, navegador, dispositivos e serviços de terceiros podem afetar funcionalidades.

Manutenções planejadas serão comunicadas quando razoavelmente possível. Correções emergenciais de segurança, fraude ou indisponibilidade crítica podem ocorrer sem aviso prévio.


### 21. Suspensão por risco ou uso proibido

O KÔMA pode suspender imediatamente conta ou funcionalidade diante de indícios razoáveis de fraude, ataque, violação grave da lei, comercialização proibida, manipulação de pagamentos ou risco concreto a outros clientes e sistemas.

Sempre que possível, a medida será proporcional ao risco e revista após a apuração. A suspensão não elimina automaticamente obrigações financeiras já constituídas nem autoriza exclusão indiscriminada de dados.


### 22. Cancelamento, encerramento e exportação

O contratante pode cancelar a recorrência pelos meios disponibilizados pelo KÔMA. O cancelamento interrompe renovações futuras e segue as regras econômicas do ciclo contratado nas Condições Comerciais.

Após o encerramento, o restaurante terá janela de até 30 dias para solicitar ou utilizar os meios disponibilizados de exportação dos dados próprios, salvo prazo diferente exigido por lei ou oferta específica.

Depois dessa janela, dados podem ser eliminados ou anonimizados, preservados apenas quando necessários para obrigação legal, segurança, prevenção a fraude, comprovação contratual, cobrança ou exercício regular de direitos. Backups técnicos seguem seus ciclos seguros de sobrescrita.

Quando aplicável o direito legal de arrependimento, o contratante poderá exercê-lo pelos canais de atendimento ou cancelamento, sem prejuízo de suas condições e prazos legais. O teste comercial e o prazo legal são institutos distintos. Cancelamento, revogação de autorização e eventual restituição serão tratados segundo a oferta, a lei e o estado efetivo da cobrança; não serão exigidos encargos sem fundamento.


### 23. Responsabilidade e limites

O restaurante é o fornecedor dos produtos e serviços vendidos a seus consumidores. O KÔMA responde pela tecnologia sob seu controle e não substitui as responsabilidades do estabelecimento por alimentos, tributos, equipe, logística ou atendimento.

Na máxima extensão permitida pela lei, nenhuma parte responde por danos indiretos, lucros cessantes hipotéticos ou perda de oportunidade que não sejam consequência direta e previsível do descumprimento.

Em relação estritamente empresarial e quando juridicamente válida, a responsabilidade patrimonial agregada do KÔMA por danos diretos decorrentes do contrato fica limitada ao total efetivamente pago ao KÔMA nos 12 meses anteriores ao evento. A limitação não se aplica quando a lei proibir a exclusão ou limitação, inclusive em hipóteses de dolo, culpa grave, dano à integridade física, violação intencional de propriedade intelectual ou responsabilidades cogentes de proteção de dados e defesa do consumidor.


### 24. Evolução do serviço e alterações jurídicas

O KÔMA pode evoluir funcionalidades, interfaces e regras técnicas da plataforma. Alterações materiais que impactem direitos ou obrigações serão comunicadas com antecedência razoável por meio da plataforma ou canais de contato cadastrados.

A publicação de nova versão dos Termos não modificará automaticamente as condições econômicas e os direitos contratualmente preservados em instrumentos anteriores celebrados validamente. Alterações materiais dependerão de comunicação e, quando exigido pela legislação ou pelo contrato, de novo aceite.

A preservação de versões históricas não impede atualizações imediatas relativas à segurança, correção de vulnerabilidades, adequação regulatória à LGPD ou cumprimento de determinações de autoridades competentes.


### 25. Aceite eletrônico e evidências

A adesão aos instrumentos contratuais do KÔMA é formalizada mediante manifestação eletrônica válida do representante autorizado do CONTRATANTE, com registro de versão aceita, data, hora, IP, identificação do responsável e evidências técnicas auditáveis.

As versões históricas dos contratos permanecerão arquivadas de forma imutável, sendo vedada sua substituição retroativa. O CONTRATANTE poderá consultar e emitir segunda via do comprovante do snapshot aceito a qualquer tempo pelo painel do sistema.

A alteração material de preço, modalidade, recorrência ou benefício exigirá prova própria da manifestação válida quando cabível. A versão vigente para nova contratação não substitui a versão efetivamente aceita por clientes anteriores.


### 26. Comunicações, cessão e lei aplicável

O e-mail cadastrado pelo administrador é o canal principal para comunicações contratuais relevantes. WhatsApp pode ser usado como canal complementar de suporte e avisos operacionais.

O KÔMA pode transferir a operação contratual para pessoa jurídica que venha a assumir formalmente a plataforma ou em reorganização empresarial, com preservação dos direitos essenciais e atualização da identificação jurídica.

O contrato é regido pelas leis brasileiras. Em relações estritamente empresariais e quando a eleição for juridicamente válida, fica eleito o foro de Limoeiro do Norte/CE, sem afastar competência obrigatória ou direitos cogentes aplicáveis.



---

## Condições Comerciais dos Planos KÔMA — candidata 3.8

### 1. Catálogo e preços

- Pocket: R$ 99,90 por mês + 0% de comissão KÔMA sobre pagamentos online aprovados elegíveis.
- Pro: R$ 179,90 por mês + 0% de comissão KÔMA sobre pagamentos online aprovados elegíveis.
- Premium: R$ 299,90 por mês + 0% de comissão KÔMA sobre pagamentos online aprovados elegíveis.
- A implantação padrão é gratuita. Implantação VIP opcional: R$ 299,00, com cadastro assistido de até 80 produtos com complementos e sessão remota de 45 minutos.
- Adicionais especializados e licenças por equipamento exigem oferta específica, homologação e aceite próprio. Não há adicional avulso disponível para contratação nesta etapa. Nenhum totem é incluído nas novas ofertas.
- Preços indicativos de módulos em preparação não constituem contratação, cobrança ou garantia de prazo. Recursos em homologação não compõem a oferta disponível.
- Tarifas de provedores de pagamento e hardware são cobrados separadamente, quando aplicáveis.
- Contratos anteriores e benefícios Founders (até cinco beneficiários históricos, R$ 79,90 por mês e licenças adicionais homologadas gratuitas) permanecem preservados.

### 2. KÔMA Pocket

- Caixa, mesas, comandas, balcão, App do Garçom e gestão de equipe.
- Cardápio digital, QR Code, retirada e delivery próprio, fila de preparo na tela, histórico de pedidos e clientes.
- Não inclui KDS dedicado, impressão automática, app do entregador, estoque, relatórios avançados ou fidelidade.

### 3. KÔMA Pro

- Inclui os recursos do Pocket, KDS, impressão automática com infraestrutura compatível, aplicativo do entregador, estoque, fichas técnicas, compras, inventário e relatórios avançados.
- Produção por lotes e funcionalidades avançadas de perdas e validade dependem de homologação operacional.
- Não inclui pontos, cashback e cupons. Acessos ao motor B8 já concedidos permanecem preservados.

### 4. KÔMA Premium

- Inclui os recursos do Pro, pontos, cashback, cupons, ferramentas de relacionamento e atendimento prioritário em horário comercial.
- Financeiro completo (contas a pagar e receber, DRE e fluxo de caixa) está em homologação para a oferta Premium; automações externas de recompra ainda não estão liberadas.
- Totem, tablet, equipamentos especializados, fiscal, iFood e outros adicionais não são automaticamente incluídos nas novas ofertas.

### 5. Modalidade anual

Para Pocket, Pro e Premium, a modalidade anual aplica 10% de desconto exclusivamente ao componente fixo. Valores desta versão: Pocket R$ 1.078,92 por ano, equivalente a R$ 89,91 por mês; Pro R$ 1.942,92 por ano, equivalente a R$ 161,91 por mês; Premium R$ 3.238,92 por ano, equivalente a R$ 269,91 por mês.

A comissão KÔMA sobre pedidos online permanece em 0%. O desconto anual da base não se aplica automaticamente a adicionais.

O valor mensal equivalente é apenas referência comparativa. As condições do meio de pagamento e da renovação são apresentadas na contratação.


### 6. Meios de pagamento, preço final e autorização

O contratante poderá escolher, dentre os meios efetivamente disponibilizados, Pix convencional por ciclo, cartão, boleto e Pix Automático. Cada modalidade depende de homologação e oferta específica; modalidades indisponíveis não são contratáveis.

Pix convencional gera fatura por ciclo no momento aplicável, sem autorização de débito automático. A recorrência por cartão ou Pix Automático exige autorização válida e pode ser interrompida conforme o contrato e os procedimentos do provedor. Em nenhum caso a mera seleção de modalidade constitui pagamento confirmado.

O preço final pode variar conforme o instrumento ou prazo de pagamento, respeitados a lei, a oferta e o contrato. Antes do aceite, o resumo apresentará o preço-base, desconto, adicionais, diferença por modalidade, quantidade e valor de parcelas, total, periodicidade e vencimentos. A condição aceita será registrada no comprovante. Tarifas promocionais não autorizam alteração unilateral automática de contrato anterior.

No Pix convencional por ciclo, o KÔMA absorve o custo de processamento e aplica o preço da oferta correspondente ao plano e ao ciclo. Nas modalidades homologadas com custo maior, o preço final pode ser diferente. O checkout exibirá a diferença em relação ao Pix, o total, a quantidade e os valores de cada parcela e os vencimentos antes do aceite. Após o aceite, o preço da modalidade escolhida constará do comprovante. Alterar a modalidade com efeito no preço exige apresentar a nova condição e colher aceite antes de cobrar. As condições Founder e os valores já aceitos permanecem preservados. Durante o teste gratuito, o valor devido pela assinatura é R$ 0.


### 7. Teste gratuito de 7 dias

O Pocket desta versão é elegível ao teste gratuito de 7 dias do componente fixo após a implantação essencial e a liberação explícita pelo SuperAdmin KÔMA.

Salvo oferta individual diferente, Pocket, Pro e Premium são elegíveis a 7 dias grátis no componente fixo após a conclusão dos quatro itens de implantação essencial e a liberação explícita pelo SuperAdmin KÔMA.

Durante o teste, a comissão KÔMA sobre pedidos online é 0% nos três planos. Tarifas de terceiros permanecem separadas e são pagas pelo estabelecimento diretamente ao provedor conectado.

O cancelamento da recorrência antes do fim do trial impede a primeira cobrança fixa quando houver componente fixo recorrente.

O cancelamento solicitado antes do encerramento do teste impede a emissão automática da primeira cobrança e a execução de autorização recorrente futura, conforme o estado do provedor. A preparação anterior à liberação não consome dias de teste.


### 8. Taxa sobre pagamentos online

Para novas contratações desta versão, a comissão KÔMA sobre pedidos online é de 0% (zero por cento) nos planos Pocket, Pro e Premium. A plataforma não cobra participação percentual ou taxa de intermediação sobre os pedidos.

Contratos anteriormente celebrados (versões v2.6 a v3.4) preservam os percentuais registrados nos respectivos snapshots comerciais aceitos. Nos pagamentos futuros desses estabelecimentos, a plataforma aplica isenção de comissão KÔMA, omitindo qualquer retenção de split ou taxa remuneratória (application_fee), sem que isso importe novação automática dos contratos históricos.

Tarifas próprias dos prestadores externos de pagamento, taxas de adquirência, custos de antecipação e encargos bancários continuam sendo regidos pelos contratos entre o estabelecimento e as respectivas instituições.

Nenhuma comissão será restabelecida sem prévia previsão contratual válida, notificação e aceite formal quando exigidos pela legislação.


### 9. Upgrade, downgrade e alterações do catálogo

Mudanças de plano que alterem preço fixo, taxa transacional ou outras condições comerciais exigem fluxo explícito de alteração, com confirmação dos novos termos quando aplicável. A simples edição administrativa do nome do plano não substitui esse processo.

O KÔMA não realiza upgrade automático de plano com base em volume de vendas ou GMV nesta versão.

Contratos existentes preservam os valores, percentuais, versão jurídica e evidências aceitos até que exista migração, nova contratação ou novo aceite válido para substituí-los.

Alteração extraordinária de preço ou redução material de recurso será comunicada com antecedência razoável, permitindo cancelamento antes da vigência quando aplicável.


### 10. Reajuste

O componente fixo pode ser reajustado após 12 meses, tomando o IPCA como referência, salvo condição específica mais favorável.

Mudanças extraordinárias não enquadradas no reajuste periódico serão comunicadas previamente e não alteram retroativamente valores já pagos.


### 11. Inadimplência

Após o vencimento existe tolerância de 5 dias corridos. Persistindo o atraso, o KÔMA pode suspender de forma reversível funcionalidades operacionais até a regularização.

Se a inadimplência ultrapassar 30 dias corridos, o contrato poderá ser encerrado após comunicação ao contato oficial, preservadas a janela de exportação e as retenções legalmente necessárias.

A suspensão por inadimplência não autoriza hard delete imediato dos dados.

A tolerância conta do vencimento aplicável, conforme o comprovante. As restrições após o prazo serão informadas e limitadas ao necessário; pedidos existentes, fechamento do turno, histórico, segunda via, exportação e suporte não serão indiscriminadamente bloqueados. A regularização financeira confirmada pelo meio autorizado restabelecerá os acessos cabíveis.


### 12. Cancelamento mensal e anual

No mensal, o cancelamento impede nova renovação e preserva o acesso até o fim do período já pago, sem restituição proporcional do ciclo iniciado, salvo obrigação legal ou solução devida por falha imputável ao KÔMA.

No anual, em caso de cancelamento antecipado após cobrança, o período já utilizado será recalculado pelo preço mensal normal do plano; frações de mês podem ser calculadas pro rata em base de 30 dias. O saldo positivo remanescente será restituído e o recálculo não criará dívida adicional apenas pelo cancelamento.

Taxas transacionais já geradas por pagamentos online efetivamente processados não integram a restituição do componente fixo.

Em caso de direito legal de arrependimento ou outro direito obrigatório à restituição, prevalece a proteção legal aplicável sobre as regras comerciais de cancelamento acima. O cancelamento impede nova renovação.

Na assinatura KÔMA, solicitação, processamento ou recusa de estorno conservam o período de acesso vigente. O estorno parcial confirmado é registrado pelo valor devolvido e, por si só, conserva o acesso. O estorno integral confirmado do ciclo vigente encerra o acesso pago concedido por aquele ciclo. O estorno de uma mensalidade de ciclo anterior não altera o acesso de um ciclo posterior já pago. Antes de alterar o acesso, o KÔMA confirma a fatura e o ciclo devolvidos, comunica a consequência ao contratante e preserva os canais de consulta, exportação e suporte, sem prejuízo de direitos legais aplicáveis. O estorno não autoriza nova cobrança automática da fatura estornada. Cancelamento do plano e contestação no provedor seguem os procedimentos aplicáveis a cada caso.


### 13. Promoções e oferta individual

Promoção válida deve ser identificada antes do aceite e constar do Comprovante Individual da Contratação quando alterar preço, prazo ou benefício.

Promoções não alteram permanentemente o preço-base do catálogo e não se acumulam salvo previsão expressa.



---

## Política de Privacidade do KÔMA — candidata 3.8

### 1. Escopo e papéis

Esta Política explica o tratamento de dados pessoais realizado pelo KÔMA. A qualificação dos agentes segue a participação efetiva nas finalidades e meios do tratamento, conforme a LGPD e orientações da ANPD.

O KÔMA atua como Controlador dos dados pessoais tratados para finalidades próprias, incluindo administração de contas de contratantes, gestão comercial da assinatura SaaS, faturamento, segurança da infraestrutura, prevenção a fraudes, suporte técnico e cumprimento de obrigações legais.

Nas operações realizadas em nome dos estabelecimentos contratantes — compreendendo a gestão operacional de pedidos, dados de entrega de consumidores e ferramentas de CRM — o KÔMA atua como Operador de dados, processando as informações estritamente de acordo com as instruções lícitas do restaurante Controlador e do DPA.


### 2. Dados de interessados e inscrição

- Nome do restaurante, nome do responsável, e-mail, WhatsApp e dados de contato informados no fluxo de inscrição.
- Plano, ciclo e etapa do onboarding.
- Rascunho de inscrição e identificadores técnicos necessários para retomada segura.
- O token de retomada é mantido no navegador; o backend armazena seu hash e protege dados de contato de acordo com a arquitetura vigente.
- Rascunhos não concluídos podem expirar após 30 dias, observadas retenções necessárias à segurança e defesa de direitos.

### 3. Dados de contratação e cobrança

Na cobrança SaaS, poderão ser tratados dados de identificação do responsável e pagador, contato, referência, valor, vencimento, modalidade, confirmação, liquidação, estorno e conciliação, somente na extensão necessária. A ativação do Asaas como fornecedor financeiro é condicionada à integração validada; dados de consumidores dos restaurantes não serão enviados ao Asaas para pagar a assinatura do KÔMA.

- Nome ou razão social, CPF/CNPJ do contratante e dados do representante.
- Plano, ciclo, preço, taxa percentual, versão e hash dos documentos aceitos.
- Data, hora, IP, User-Agent, sessão e evidências proporcionais do aceite.
- Identificadores de assinatura, autorização recorrente, fatura e status recebidos do provedor de pagamento.
- O KÔMA não precisa receber ou armazenar o número completo do cartão quando o dado é coletado diretamente pelo provedor de pagamento.

### 4. Dados de usuários da equipe

O tratamento de dados da equipe e de entregadores deve respeitar a finalidade operacional, as permissões e a necessidade de cada função. Localização, se coletada por recurso habilitado, deverá ser informada ao titular, limitada ao contexto e período necessários e não utilizada para vigilância incompatível.

- Nome, login, contato quando aplicável, função, cargo e permissões.
- Restaurante ao qual o usuário pertence, sessões, autenticação, registros de segurança e auditoria.
- Dados necessários para recuperar acesso, investigar abuso e aplicar segregação entre estabelecimentos.

### 5. Suporte, comunicações e notificações

Podemos tratar mensagens, anexos e histórico de atendimento nos canais oficiais para responder solicitações, solucionar incidentes e documentar a relação contratual.

E-mail e WhatsApp podem ser utilizados para comunicações operacionais, alertas de segurança e notificações do contrato.

Para acompanhamento em tempo real de pedidos no Cardápio Online, a plataforma pode tratar identificadores técnicos de navegador, registros de assinatura Web Push e dados do pedido quando o usuário autorizar a funcionalidade no dispositivo compatível. Esse tratamento restringe-se à finalidade operacional de acompanhamento.

Avisos de segurança, pedido e execução contratual não equivalem a autorização para propaganda. Comunicações comerciais terão fundamento próprio e mecanismo de oposição ou revogação aplicável, sem interromper mensagens operacionais necessárias.


### 6. Dados técnicos e segurança

- Endereço IP, User-Agent, data e hora, identificadores de sessão e eventos de autenticação.
- Logs de aplicação, erros, métricas técnicas e trilhas de auditoria na medida necessária à segurança, disponibilidade e investigação de incidentes.
- Informações de dispositivo e navegador indispensáveis ao funcionamento e à prevenção a fraude.

### 7. Finalidades e bases legais

Os dados de contratantes e usuários são tratados com base na execução do contrato SaaS, cumprimento de obrigações legais/regulatórias, legítimo interesse para segurança e prevenção a fraudes, e exercício regular de direitos.

No âmbito do CRM e inteligência comercial disponibilizados aos restaurantes, o processamento de indicadores de consumo (frequência, recência e ticket médio) é realizado pelo KÔMA na condição de Operador, cabendo ao estabelecimento definir a base legal perante seus clientes.

O KÔMA não utiliza dados pessoais identificáveis dos consumidores de um restaurante para campanhas publicitárias próprias, não comercializa bancos de dados de clientes e não realiza cruzamento de perfis entre restaurantes concorrentes.

A telemetria, quando utilizada, deve limitar dados de navegação, eventos técnicos e erros à finalidade informada. Ferramentas de IA utilizadas em assistência técnica ou suporte serão avaliadas por fluxo, finalidade e fornecedor, com minimização, restrição de acesso e salvaguardas. Dados identificáveis de restaurantes não serão utilizados para treinar modelos externos sem fundamento, autorização quando exigível e avaliação específica.


### 8. Compartilhamento e fornecedores

Dados podem ser compartilhados com fornecedores estritamente necessários à hospedagem, banco de dados, armazenamento, entrega de conteúdo, pagamentos, e-mail, mensageria, fontes, monitoramento e suporte, respeitados os papéis de cada agente.

A lista pública de Suboperadores e Transferências identifica os principais serviços usados pelo KÔMA e indica quando a ativação é condicional.


### 9. Transferências internacionais

A infraestrutura pode envolver tratamento fora do Brasil. Para cada transferência internacional efetiva, o KÔMA deve identificar o país de destino, destinatário, finalidade, forma, duração, responsabilidades, salvaguardas e mecanismo aplicável nos termos da LGPD e da regulamentação da ANPD.

As informações correspondentes serão divulgadas em português e de forma acessível na política e na lista de fornecedores, sem expor detalhes que comprometam a segurança. Quando a transferência se basear nas cláusulas-padrão da ANPD, o instrumento correspondente deverá ser formalizado conforme o regulamento. O titular poderá solicitar informações e exercer seus direitos, inclusive peticionar à autoridade competente.


### 10. Retenção

Os prazos variam conforme a finalidade. Rascunhos de inscrição podem expirar em 30 dias; evidências contratuais, faturamento, auditoria, segurança e registros necessários à defesa de direitos podem ser conservados por prazo superior enquanto houver fundamento legal.

Após o término da finalidade, dados serão eliminados, anonimizados ou mantidos apenas nas hipóteses autorizadas pela legislação. Backups seguem ciclos técnicos de sobrescrita e recuperação.

A guarda de registros de acesso à aplicação observará a obrigação aplicável e será separada do conteúdo de pedidos, mensagens e outros logs. Após exclusão de dados, a restauração de backup deverá respeitar as exclusões devidas e as retenções justificadas; o descarte seguirá procedimento verificável.


### 11. Direitos dos titulares

Titulares podem exercer os direitos previstos na LGPD, incluindo confirmação de tratamento, acesso, correção, anonimização, bloqueio ou eliminação quando cabível, portabilidade nos termos regulamentares, informação sobre compartilhamento, revogação do consentimento quando aplicável e revisão de decisões automatizadas nos limites legais.

Solicitações podem exigir confirmação de identidade proporcional ao risco. Quando o pedido disser respeito a dados tratados em nome de restaurante, o KÔMA poderá direcioná-lo ao respectivo Controlador e prestar a cooperação prevista no DPA.

O atendimento deve registrar a solicitação, seu escopo, a verificação proporcional de identidade, a resposta e eventual retenção legal justificada. A identificação não será feita exclusivamente por coincidência de nome. Confirmação e acesso observarão as modalidades e prazos do art. 19 da LGPD; demais direitos serão tratados nos prazos aplicáveis. A recusa ou impossibilidade de atendimento deverá ser fundamentada.


### 12. Segurança, incidentes e contato

Adotamos medidas técnicas e administrativas adequadas ao risco, sem prometer segurança absoluta. Incidentes são avaliados conforme a LGPD e as normas da ANPD.

O canal de privacidade vigente é divulgado nos canais oficiais do KÔMA. Enquanto não houver canal dedicado diferente, solicitações podem ser recebidas pelo suporte oficial e encaminhadas ao responsável competente.

O canal de direitos deve permitir contato acessível e encaminhamento ao responsável de privacidade. A identificação e o contato do encarregado serão divulgados quando a sua indicação for exigível; eventual dispensa não elimina o dever de disponibilizar canal ao titular.



---

## Anexo de Tratamento de Dados Pessoais (DPA) — candidata 3.8

### 1. Incorporação e papéis

Este DPA integra os Termos quando o KÔMA trata dados pessoais em nome do restaurante. Para consumidores, pedidos, endereços, clientes e operação processados segundo as decisões do estabelecimento, o restaurante atua como Controlador e o KÔMA como Operador.

Quando o KÔMA define finalidade própria, como segurança, gestão contratual, cobrança da assinatura e comprovação de aceite, atua como Controlador independente somente para esses tratamentos.


### 2. Objeto, duração e instruções

O CONTROLADOR autoriza o OPERADOR a realizar, na medida necessária à prestação dos serviços contratados, operações de coleta, recepção, registro, organização, armazenamento, consulta, utilização, análise, transmissão e eliminação de dados pessoais referentes aos consumidores e usuários vinculados ao estabelecimento.

As operações autorizadas compreendem a gestão de pedidos, cadastro e relacionamento com clientes, geração de indicadores de frequência e valor de consumo (CRM), segmentações comerciais no âmbito do estabelecimento, notificações transacionais de pedidos (incluindo Web Push), integração tecnológica com provedores de pagamento (Mercado Pago, PagBank e Pix direto) e suporte operacional.

O OPERADOR somente tratará dados segundo as instruções lícitas e documentadas do CONTROLADOR, ressalvadas obrigações legais próprias e tratamentos em que atuar legitimamente como controlador independente.


### 3. Categorias de titulares e dados

- Consumidores e clientes: identificação, contato, endereço, pedidos, preferências operacionais, histórico e dados de pagamento limitados aos metadados necessários.
- Equipe do restaurante: identificação, cargo, permissões, autenticação, atividade e auditoria.
- Entregadores: identificação, contato e dados operacionais necessários à entrega quando o recurso for utilizado.
- Dados sensíveis: informação de alergia, intolerância ou saúde inserida voluntariamente em observação quando necessária à preparação segura do pedido.

### 4. Finalidades do processamento

- Receber, registrar, preparar, cobrar, entregar e acompanhar pedidos gastronômicos.
- Exibir cardápio e operar caixa, salão, comandas, cozinha, estoque, entregas e relatórios conforme o plano.
- Processar inteligência de vendas e métricas de relacionamento (CRM) para uso exclusivo do restaurante contratante.
- Autenticar usuários, aplicar níveis de permissão, prevenir duplicidade de pedidos, fraudes e abusos.
- Prestar suporte técnico, corrigir falhas, garantir segurança e permitir exportação e atendimento a direitos de titulares.

### 5. Obrigações do restaurante Controlador

O controlador dará instruções documentadas, específicas e lícitas sobre solicitações de titulares e demais tratamentos, incluindo a identificação segura de quem é afetado e os registros que devem ser preservados por obrigação legal.

- Definir bases legais, transparência e finalidades do tratamento sob seu controle.
- Coletar somente dados necessários e manter corretas as informações apresentadas aos consumidores.
- Não instruir tratamento ilícito ou incompatível com a finalidade do serviço.
- Responder aos titulares e autoridades, com auxílio do KÔMA quando tecnicamente dependente da plataforma.
- Gerenciar acessos de sua equipe e proteger os dispositivos sob seu controle.

### 6. Obrigações do KÔMA Operador

O operador deve limitar o atendimento ao restaurante e à identidade corretamente verificada, evitando alterar dados de homônimos ou de terceiros. Dados sem vínculo confiável serão encaminhados para revisão, não excluídos por aproximação. Solicitações, execução e resultado devem ser auditáveis, sem registrar dados pessoais excessivos.

- Tratar dados pessoais estritamente de acordo com as instruções lícitas do Controlador e para execução do SaaS.
- Não utilizar os dados disponibilizados pelo Controlador para formar bases comerciais compartilhadas entre restaurantes, vender perfis ou realizar publicidade própria sem fundamento jurídico autônomo.
- Adotar medidas de segurança técnicas e administrativas compatíveis com os padrões do mercado e salvaguardar a confidencialidade dos dados.
- Disponibilizar ferramentas tecnológicas que auxiliem o Controlador a atender solicitações de titulares (como correção, exclusão e oposição a comunicações de marketing).
- Excluir ou anonimizar dados processados em nome do estabelecimento após o término do contrato, observadas as retenções exigidas por lei.

### 7. Suboperadores

O restaurante autoriza de forma geral o uso dos suboperadores necessários à prestação do KÔMA, identificados no documento público de Suboperadores e Transferências.

O KÔMA deverá impor aos suboperadores obrigações de proteção compatíveis com a função exercida e continuará responsável por suas obrigações próprias como Operador. Mudança material de fornecedor será comunicada por meio razoável quando exigível.

O inventário de fornecedores distinguirá suboperadores e agentes que determinem finalidades próprias, inclusive provedores financeiros. Mudanças materiais terão comunicação e avaliação prévia na medida exigida pela lei e pelo contrato. O uso de ferramentas de IA e analytics não constitui autorização genérica para transferir dados a qualquer destinatário.


### 8. Transferências internacionais

Quando um suboperador ou infraestrutura implicar transferência internacional de dados pessoais, o KÔMA adotará o mecanismo aplicável da LGPD e da regulamentação da ANPD e fornecerá ao restaurante as informações razoavelmente disponíveis para sua própria prestação de contas.

O Controlador reconhece que a arquitetura em nuvem pode envolver tratamento fora do Brasil e deverá considerar essa característica em sua própria transparência aos titulares.

O mecanismo internacional deve corresponder ao fluxo e aos agentes efetivamente envolvidos. A declaração pública, isoladamente, não substitui instrumento contratual quando este for necessário. A informação ao controlador deve ser suficiente para demonstrar a legalidade da transferência.


### 9. Segurança e controle de acesso

As medidas podem incluir segregação multi-tenant, autenticação, permissões, proteção de segredos, criptografia aplicável, backups, idempotência, monitoramento, trilhas de auditoria e resposta a incidentes, de acordo com o risco e a arquitetura vigente.

Detalhes que aumentem o risco de abuso podem ser mantidos em documentação interna de segurança e fornecidos sob necessidade legítima e dever de confidencialidade.


### 10. Incidentes

O OPERADOR notificará o CONTROLADOR em até 24 (vinte e quatro) horas a partir da ciência qualificada de qualquer incidente de segurança relevante que envolva dados pessoais tratados em nome do estabelecimento.

A notificação inicial conterá as informações preliminares disponíveis sobre a natureza do evento, categorias de dados potencialmente afetadas e medidas imediatas de contenção adotadas, facultada a complementação progressiva das informações à medida que a apuração técnica avançar, sem que a ausência de conclusão integral da investigação justifique o atraso no aviso inicial.

O aviso contratual de até 24 horas é do operador ao controlador e não substitui a comunicação regulatória. Quando o incidente puder acarretar risco ou dano relevante aos titulares, cabe ao controlador comunicar a ANPD e os titulares, em regra em até três dias úteis, observados o marco da ciência pelo controlador, as regras específicas e as flexibilizações legalmente aplicáveis. O operador fornecerá as informações necessárias sem demora.

A ciência qualificada e o horário-limite de aviso serão registrados. O operador cooperará com a avaliação do risco, a comunicação cabível e as medidas de contenção, sem confundir o prazo de 24 horas assumido entre as partes com o prazo regulatório do controlador.


### 11. Direitos de titulares e cooperação

Quando o atendimento depender tecnicamente do KÔMA, a plataforma buscará cooperar em prazo operacional de até 5 dias úteis, sem substituir os prazos legais do Controlador.

O KÔMA pode exigir informações suficientes para localizar o titular e evitar divulgação indevida a pessoa não autorizada.

O prazo operacional de cooperação não prorroga os prazos legais do controlador. Solicitações deverão ser priorizadas conforme o vencimento aplicável e a urgência do risco. O KÔMA cooperará na localização, correção, exportação, bloqueio, eliminação ou anonimização quando cabíveis e registrará as retenções legítimas.


### 12. Auditoria e término

O KÔMA fornecerá informações razoavelmente necessárias para demonstrar cumprimento deste DPA, respeitados segurança, confidencialidade e direitos de terceiros. Auditorias invasivas devem ser previamente coordenadas e proporcionais ao risco.

No término, aplica-se a janela contratual de exportação e, depois dela, eliminação ou anonimização, ressalvadas obrigações legais, segurança, backups e exercício regular de direitos.

A exportação deverá respeitar os limites de acesso do restaurante. Após a janela contratual, a eliminação ou anonimização observará a instrução válida e a matriz de retenção aplicável. Cópias restauradas não deverão reintroduzir dados cuja exclusão permaneça devida.



---

## Fornecedores, Suboperadores e Transferências do KÔMA — candidata 3.8

### 1. Como interpretar esta lista

Nem todo terceiro é suboperador em todos os fluxos. Alguns atuam como operadores do KÔMA; outros podem atuar como controladores independentes ou manter relação direta com o restaurante, especialmente no processamento de pagamentos.

A ativação de determinados serviços depende de configuração de produção. Quando um serviço estiver desabilitado, a mera presença do código de integração não significa tratamento ativo por aquele fornecedor.

A classificação por fornecedor não substitui a análise de cada fluxo. Serviços apenas previstos, instalados ou desabilitados não devem ser descritos como tratamento ativo sem comprovação. Provedores financeiros podem atuar como controladores em finalidades próprias, inclusive obrigações regulatórias.


### 2. Railway

- Finalidade: hospedagem do backend e serviços auxiliares.
- Localização técnica verificada na arquitetura: região sfo, Estados Unidos, sujeita à infraestrutura contratada.
- Dados possíveis: requisições, metadados técnicos, logs e dados processados pela aplicação conforme o serviço.

### 3. Supabase

- Finalidade: PostgreSQL, armazenamento e componentes de infraestrutura utilizados pelo KÔMA.
- Região técnica verificada no projeto principal: AWS us-west-2, Oregon, Estados Unidos.
- Dados possíveis: dados de restaurantes, usuários, pedidos, clientes, configurações e arquivos de cardápio conforme o recurso utilizado.

### 4. Cloudflare

- Finalidade: hospedagem/entrega do frontend e recursos de borda.
- Localização: rede global, podendo haver tratamento em múltiplas jurisdições conforme a arquitetura do provedor.
- Dados possíveis: endereço IP, metadados de rede e conteúdo técnico necessário à entrega da aplicação.

### 5. Mercado Pago

O Mercado Pago permanece aplicável aos pagamentos de consumidores nos restaurantes que o utilizem e à conciliação de obrigações históricas de assinatura quando existente. A migração de novas assinaturas SaaS ao Asaas não elimina os registros anteriores nem modifica os fluxos financeiros de pedidos.

- Finalidade: OAuth do restaurante, pagamentos online, Pix integrado, cartão de crédito e cobrança recorrente do SaaS quando habilitados.
- Papel: instituição de pagamento que pode atuar como controladora independente para processamento financeiro e prevenção a fraude, e como fornecedor integrado de tecnologia.
- Dados possíveis: identificadores de transação, dados de compradores e estabelecimentos, valores e status de pagamento. Dados de cartão são coletados e processados em ambiente seguro do próprio provedor.
- Comissão KÔMA: 0% de retenção pela plataforma KÔMA. Tarifas de processamento financeiro do Mercado Pago são pagas diretamente pelo restaurante.

### 6. PagBank

- Finalidade: PagBank Connect, processamento de pagamentos online, cartão de crédito, Pix e liquidação integrada para restaurantes que optarem pela conexão.
- Papel: instituição de pagamento (PagSeguro Internet Instituição de Pagamento S.A.) que pode atuar como controladora independente para atividades financeiras reguladas e como fornecedor integrado de serviços de pagamento.
- Dados possíveis: identificadores de transação, dados cadastrais de compradores e estabelecimentos, valores e status de pagamento. Dados de cartão de crédito são tokenizados diretamente no ambiente seguro do PagBank.
- Comissão KÔMA: 0% de retenção pela plataforma KÔMA. Tarifas de processamento financeiro aplicadas pelo PagBank são regidas pelo contrato entre o estabelecimento e o PagBank.

### 7. Instituições Bancárias e Pix Direto

Na modalidade Pix Direto, o restaurante cadastra chave Pix vinculada a conta bancária de sua própria titularidade para recebimento direto dos pagamentos de seus clientes.

A instituição financeira recebedora mantém relação bancária direta e exclusiva com o restaurante, não constituindo suboperadora do KÔMA.

O KÔMA não recebe, custodia, transita ou retém recursos financeiros nessa modalidade, limitando-se a apresentar em tela as instruções de pagamento e gerar o QR Code correspondente para leitura pelo aplicativo bancário do consumidor.


### 8. Resend

- Finalidade: envio de e-mails transacionais quando a integração estiver habilitada.
- Dados possíveis: destinatário, assunto, conteúdo da mensagem e metadados de entrega necessários ao envio.
- A ativação depende da configuração operacional de e-mail do KÔMA.

### 9. WhatsApp, Meta e conector de mensageria

- Finalidade: suporte, convites e notificações operacionais quando habilitados.
- O KÔMA pode utilizar conector auto-hospedado para orquestração e a infraestrutura do WhatsApp/Meta para entrega final das mensagens.
- Dados possíveis: número de telefone, conteúdo de mensagem e metadados de entrega.

### 10. Google Fonts

- Finalidade: carregamento de fontes web utilizadas pela interface enquanto permanecer ativo no frontend.
- O navegador pode realizar requisições aos domínios de fontes do Google e transmitir metadados técnicos usuais de rede, como endereço IP e User-Agent.
- A dependência pode ser removida ou substituída por hospedagem local sem necessidade de novo aceite quando não houver redução de direitos.

### 11. Sentry, quando habilitado

- Finalidade: monitoramento de erros e desempenho do backend quando SENTRY_DSN estiver configurado.
- Dados possíveis: stack traces, contexto técnico, identificadores de requisição e, somente se explicitamente habilitado, informações adicionais de contexto. O KÔMA busca minimizar dados pessoais no monitoramento.
- Se o serviço estiver desabilitado no ambiente, não há envio correspondente apenas pela presença do SDK no código.

### 12. Transferência internacional e mecanismos

Railway, Supabase, Cloudflare, Google e outros fornecedores internacionais podem implicar transferência internacional. O KÔMA deve manter mecanismo válido de transferência conforme a LGPD e a Resolução CD/ANPD nº 19/2024 ou norma que a substitua.

Quando o mecanismo utilizado depender de cláusulas contratuais, os instrumentos aplicáveis devem ser compatíveis com as cláusulas-padrão ou outro mecanismo reconhecido pela ANPD. Esta página não substitui a formalização contratual necessária.

A versão publicada deverá indicar, por fluxo efetivo, país de destino, forma, duração, finalidade, destinatários, responsabilidades, salvaguardas, canal de direitos e mecanismo jurídico. As informações e cláusulas-padrão exigíveis serão disponibilizadas conforme o regulamento, respeitados segredos comerciais protegidos.


### 13. Atualizações

A lista pode mudar conforme a evolução da arquitetura. Inclusões que alterem materialmente o tratamento de dados serão refletidas nesta página e comunicadas quando exigido pela legislação ou pelo DPA.


### 14. Asaas, faturamento SaaS (ativação condicionada)

Finalidade: faturamento e conciliação das assinaturas do próprio KÔMA, quando habilitado. Dados possíveis: nome ou razão social do responsável, documento fiscal quando necessário, contato, referência da fatura, valor, modalidade e estados financeiros. O Asaas possui tratamentos próprios conforme o serviço e suas obrigações. Não é o provedor de pagamento dos consumidores por simples adoção no SaaS.


### 15. PostHog e métricas de produto (por configuração efetiva)

Finalidade: entender funcionamento, estabilidade e uso do produto, conforme recursos habilitados. Dados possíveis: eventos técnicos, identificadores limitados, propriedades operacionais e erros. A coleta, persistência, finalidade, região e retenção serão informadas de acordo com a configuração real; a instalação do SDK não comprova coleta efetiva.


### 16. Ferramentas de inteligência artificial (por fluxo efetivo)

Ferramentas externas usadas para assistência de engenharia, atendimento ou automação deverão constar do inventário por finalidade, fornecedor, dados recebidos, papel, região, retenção, treinamento e mecanismo de transferência. Dados reais de clientes não serão incluídos em testes ou compartilhamentos desnecessários. A habilitação de uma conta não constitui autorização para envio irrestrito de dados.



---

## Política de Cookies e Armazenamento Local do KÔMA — candidata 3.8

### 1. Escopo

Esta Política cobre cookies, localStorage, sessionStorage e tecnologias equivalentes utilizadas pelos domínios e aplicações do KÔMA.

Nem todo armazenamento local é cookie e nem todo dado armazenado no navegador é enviado automaticamente ao servidor.


### 2. Tecnologias estritamente necessárias

- Autenticação, sessão e continuidade de acesso seguro dos operadores e clientes.
- Tokens e identificadores para retomada de pedidos em andamento e navegação no cardápio.
- Service workers, identificadores técnicos e armazenamento local para acompanhamento do status do pedido e recebimento de notificações operacionais quando habilitadas pelo usuário.
- Preferências essenciais da aplicação, incluindo tema visual e configurações operacionais.
- Proteções de segurança, chaves de idempotência e prevenção a requisições duplicadas ou abusivas.

### 3. Sessões operacionais

A aplicação pode manter sessões separadas por contexto ou aba para permitir que funções operacionais diferentes coexistam com segurança. O logout, expiração do token e troca de usuário podem remover ou invalidar os respectivos identificadores.

Não é permitido utilizar armazenamento local para contornar permissões, restaurar sessão encerrada indevidamente ou acessar restaurante diferente daquele autorizado.


### 4. Analíticos e marketing

Tecnologias de análise e publicidade são distintas de sessão, segurança e funcionamento essencial. Quando uma finalidade depender de consentimento, sua coleta não será iniciada antes da escolha válida. Recusa ou revogação será tão acessível quanto aceitação, sem impedir funções essenciais.

Quando ativadas métricas de produto, inclusive PostHog, a versão aplicável desta política identificará finalidade, tipo de armazenamento, duração, terceiros e forma de controle conforme comportamento observado. A hipótese legal será avaliada por finalidade; não se presume que toda telemetria seja essencial.


### 5. Terceiros e controle pelo usuário

Serviços externos carregados pelo navegador, como fontes e provedores integrados, podem receber metadados técnicos conforme suas próprias políticas.

O usuário pode apagar dados locais e cookies nas configurações do navegador, mas a remoção de itens estritamente necessários pode encerrar a sessão, apagar preferências ou impedir a retomada de fluxos em andamento.

O controle oferecido pelo produto deve distinguir preferências, métricas e marketing, quando aplicáveis, e permitir revisão das escolhas. Limpar cookies do navegador não substitui o mecanismo de revogação quando este for exigível.


### 6. Web Push e Notificações de Pedidos

Quando o consumidor opta por receber atualizações de pedidos no Cardápio Online, o navegador armazena a inscrição técnica (endpoint e chaves criptográficas) para entrega de mensagens operacionais de status.

A permissão concedida ao navegador para notificações operacionais do pedido destina-se exclusivamente ao acompanhamento do pedido e não constitui consentimento para comunicações publicitárias ou marketing não solicitado.

O usuário pode revogar a permissão a qualquer momento nas configurações do seu navegador ou dispositivo, sem prejuízo do acompanhamento do pedido pela página web correspondente.



---

## Termos de Uso do Cardápio Digital KÔMA — candidata 3.8

### 1. Quem vende o produto

O restaurante identificado no Cardápio Online é o fornecedor dos alimentos, bebidas e demais produtos ofertados ao consumidor, respondendo por sua oferta, preços, preparo, acondicionamento, qualidade, entrega, retirada e garantia dos itens vendidos.

O KÔMA é provedor da tecnologia e plataforma de software utilizada para disponibilização do cardápio digital, recebimento de pedidos e integração tecnológica com meios de pagamento, respondendo pelas obrigações decorrentes de sua atividade tecnológica.

Questões sobre ingredientes, pedidos, atrasos, trocas, cancelamentos e atendimento ao cliente devem ser direcionadas ao restaurante vendedor, sem prejuízo das responsabilidades legais atribuíveis à plataforma por suas próprias atividades de software.

Antes do envio do pedido, deverão ser disponibilizados os elementos de identificação e contato legalmente exigíveis do estabelecimento vendedor, sem atribuir ao restaurante dados do prestador do SaaS.


### 2. Oferta, preços e disponibilidade

Preços, descrições, horários de funcionamento, taxas de entrega, promoções e disponibilidade de produtos são estabelecidos diretamente pelo restaurante.

A ordem de exibição de categorias, produtos, itens em destaque e recomendações comerciais é configurada pelo restaurante com base em seus critérios de gestão e vendas. Destaques visuais não constituem recomendação técnica ou garantia de superioridade conferida pelo KÔMA.

Antes de finalizar o pedido, o consumidor deve conferir detalhadamente itens, quantidades, adicionais, observações, endereço de entrega e valor total.

O resumo antes do envio informará preço dos itens e adicionais, descontos, taxa de entrega, eventual pedido mínimo, demais encargos e valor total. Gorjeta, quando oferecida como voluntária, será facultativa e não poderá ser tratada como condição para finalizar a compra.


### 3. Pedido e confirmação

O envio do pedido registra uma solicitação ao estabelecimento. O fluxo pode exigir aceite do restaurante antes do início do preparo.

O sistema utiliza identificadores e controles de idempotência para reduzir duplicidades, mas o consumidor deve evitar repetir a ação de pagamento ou envio quando houver resultado pendente sem antes verificar o status.


### 4. Pagamentos online e Pix

Os meios de pagamento disponibilizados ao consumidor são determinados pelo estabelecimento comercial.

Pagamentos processados por intermediadores externos (como Mercado Pago ou PagBank) obedecem às condições, análises de segurança e fluxos dos respectivos provedores.

Na modalidade Pix Direto, os recursos são transferidos diretamente pelo consumidor para a conta bancária do restaurante. O consumidor deve conferir o nome do favorecido, instituição e valor exibidos em seu aplicativo bancário antes de autorizar a transferência. O KÔMA não recebe, custodia ou retém esses valores.

No Pix Direto com conciliação manual, a confirmação do pagamento e o início do preparo podem depender de verificação do efetivo crédito na conta do restaurante. A exibição de comprovante ou encerramento da tela bancária não garante confirmação imediata sem a conciliação do estabelecimento.

Na modalidade Pix Direto, compete ao estabelecimento recebedor realizar os procedimentos de devolução de valores ao consumidor por meio da instituição financeira responsável pela conta de recebimento, observadas as hipóteses de cancelamento, pagamento indevido, cobrança duplicada e demais direitos previstos na legislação aplicável. O KÔMA não realiza a liquidação nem a devolução financeira de valores que não tenha recebido ou mantido sob sua custódia, permanecendo responsável pelas falhas diretamente atribuíveis às funcionalidades tecnológicas que disponibiliza.


### 5. Cancelamentos, reembolsos e chargebacks

O KÔMA não retém comissão ou split financeiro sobre os pedidos online.

O canal de atendimento receberá e registrará solicitações de cancelamento, arrependimento, reembolso e solução de controvérsias. As circunstâncias do pedido, inclusive o estágio de execução e a natureza dos produtos, podem ser consideradas na análise, sem excluir direitos legais em bloco nem estabelecer renúncia antecipada ao direito de arrependimento quando aplicável.

Quando houver cancelamento com reembolso em pagamento intermediado por adquirente ou gateway externo, a devolução será processada de acordo com os prazos e regras do provedor financeiro utilizado na transação.

Na modalidade Pix Direto, eventuais estornos ou devoluções financeiras são operacionalizados diretamente pelo estabelecimento recebedor através de sua conta bancária.

O canal de cancelamento e atendimento do restaurante deverá ser acessível ao consumidor. Os estados de pedido, preparo, entrega e pagamento são distintos; eventual cancelamento e devolução de valor devem ser acompanhados separadamente. Não será aplicada exclusão geral de direitos obrigatórios em razão do tipo de alimento ou do uso da plataforma.


### 6. Entrega e retirada

Prazo exibido é estimativa operacional, salvo garantia expressa do restaurante. Trânsito, clima, demanda, endereço incorreto e outros fatores podem afetar a entrega.

O consumidor deve fornecer endereço e contato corretos. O restaurante é responsável pela execução da entrega quando ela fizer parte da oferta.


### 7. Alergias, intolerâncias e saúde

Em caso de alergia, intolerância ou restrição alimentar, o consumidor deve confirmar diretamente com o restaurante ingredientes, risco de contaminação cruzada e possibilidade de adaptação antes do consumo.

O campo de observação pode ser usado para informar dado de saúde estritamente necessário à preparação segura. Não inclua informação sensível sem relação com o pedido.

O estabelecimento deve prestar informações claras e verificáveis sobre ingredientes e alergênicos conhecidos, observadas as normas aplicáveis ao produto. A plataforma não presume ausência de alergênicos a partir de dados incompletos nem substitui o dever de informação do vendedor.


### 8. Produtos 18+

O cardápio online KÔMA não é destinado à oferta de bebidas alcoólicas ou de outros produtos classificados como 18+ ou sujeitos a restrição etária equivalente.

Enquanto a classificação automática ainda não estiver disponível, o restaurante deve manter esses produtos fora do cardápio online. Quando a tag 18+ ou mecanismo equivalente estiver habilitado, itens assim classificados deverão ser excluídos da publicação e da sincronização com o cardápio online, permanecendo apenas nos canais internos ou presenciais em que a venda seja legal.

Se um item sujeito a restrição aparecer online por erro de cadastro ou classificação, o restaurante e o KÔMA poderão ocultá-lo, bloquear sua compra ou rejeitar sua publicação. Essa limitação não impede o estabelecimento de comercializar presencialmente o produto quando permitido por lei e observadas as verificações exigidas.

A política do KÔMA de não disponibilizar produtos 18+ online também alcança variantes, adicionais, combos e sincronizações. Trata-se de política da plataforma; a venda presencial deve observar as proibições legais, inclusive a de fornecer bebidas alcoólicas a menores.


### 9. Uso adequado

- Não realizar pedidos fraudulentos, ataques, testes abusivos ou tentativa de acessar dados de terceiros.
- Não explorar falhas de preço, autenticação ou pagamento de forma intencional.
- Não inserir conteúdo ilícito, ofensivo ou dados pessoais desnecessários nos campos livres.

### 10. Suporte e lei aplicável

Para questões do pedido, o consumidor deve utilizar os canais do restaurante quando disponíveis. Problemas estritamente técnicos do cardápio podem ser encaminhados pelos canais indicados na aplicação.

Aplicam-se as leis brasileiras e os direitos obrigatórios do consumidor. Estes Termos não restringem direitos que não possam ser afastados contratualmente.


### 11. Acompanhamento e Notificações Web Push

O consumidor pode acompanhar o andamento de seu pedido em tempo real por meio da página web de acompanhamento disponibilizada após o envio.

Em navegadores compatíveis, o consumidor pode autorizar notificações Web Push para receber alertas sobre mudanças de status (como pedido confirmado, em preparo, saiu para entrega ou pronto para retirada).

A autorização para notificações operacionais é voluntária, gerenciada no navegador e pode ser revogada pelo usuário a qualquer momento nas configurações do dispositivo, sem prejuízo da consulta direta na página do pedido.


### 12. Fidelidade e benefícios comerciais

Pontos, cashback e cupons, quando efetivamente disponíveis, obedecem às condições informadas pelo restaurante antes da adesão ou compra, incluindo elegibilidade, validade, forma de resgate e limitações. Alterações e expiração observarão a oferta e direitos aplicáveis; o saldo promocional não se confunde com valores de uma carteira financeira.



---

## Política de Privacidade do Cardápio Digital KÔMA — candidata 3.8

### 1. Controlador e Operador

Para os dados pessoais coletados no Cardápio Online para recepção, atendimento e execução do pedido, o restaurante identificado na página atua como Controlador dos dados. É o restaurante quem define as condições de venda e o relacionamento com o cliente.

O KÔMA atua como Operador de dados pessoais, fornecendo a infraestrutura tecnológica segura e processando as informações estritamente para a viabilização do pedido e cumprimento das instruções do restaurante.

O KÔMA poderá atuar como Controlador independente apenas em tratamentos estritamente necessários para a segurança da sua infraestrutura, prevenção a fraudes técnicas e cumprimento de obrigações legais.


### 2. Dados tratados no pedido

- Identificação e contato: nome, telefone e dados de comunicação fornecidos para atendimento.
- Entrega: endereço completo, referências de localização e instruções para entrega no delivery.
- Itens e consumo: produtos selecionados, quantidades, complementos, valores, observações e histórico do pedido.
- Pagamento: modalidade escolhida, identificadores de transação e status de confirmação, sem que o KÔMA armazene números de cartão de crédito.
- Notificações técnicas: identificador de inscrição do navegador (endpoint e chaves criptográficas) para entrega de avisos de status do pedido quando ativado pelo usuário.
- Dados técnicos de segurança: endereço IP, data, hora, tipo de navegador e identificadores essenciais para prevenção de fraudes e duplicidades.

### 3. Alergias e dados sensíveis

Se o consumidor informar alergia, intolerância ou outra condição de saúde em observação, essa informação é dado pessoal sensível e deve ser limitada ao necessário para preparação segura.

O dado será disponibilizado às pessoas do restaurante que precisem conhecê-lo para executar o pedido e poderá ser mantido apenas pelo período necessário ou autorizado pela legislação. Evite inserir diagnóstico ou informação sensível sem relação com a compra.

Informações sensíveis inseridas em observações pertencem ao contexto operacional do pedido e não devem ser transformadas automaticamente em atributo comercial do cliente, segmento de CRM, fidelidade ou marketing.

O uso desses dados sensíveis exige hipótese legal específica aplicável e minimização. A informação não deve compor segmentos comerciais, treinamento de IA ou publicidade. A identificação do pedido será limitada a quem necessite executá-lo.


### 4. Finalidades e CRM do Restaurante

Os dados do consumidor são utilizados para viabilizar as etapas de compra, atendimento e inteligência de vendas do restaurante.

O restaurante vendedor poderá utilizar o histórico de compras para compreender padrões de consumo, frequência de pedidos, produtos preferidos e ticket médio por meio de ferramentas de inteligência comercial e CRM disponibilizadas na plataforma.

O processamento de métricas de CRM é realizado pelo KÔMA exclusivamente em benefício do respectivo restaurante Controlador. O KÔMA não comercializa, não compartilha dados de consumidores entre restaurantes diferentes e não utiliza esses dados para publicidade própria.

O consumidor pode solicitar a interrupção do envio de comunicações promocionais diretamente ao restaurante controlador.

O tratamento para CRM e fidelidade será limitado à finalidade informada pelo restaurante e à base legal aplicável. Autorização de avisos de pedido não autoriza marketing. O consumidor poderá exercer oposição ou revogação quando aplicável, sem perder acesso ao acompanhamento operacional.

- Registrar, confirmar, preparar, cobrar, entregar e acompanhar o pedido.
- Prevenir duplicidade de pedidos, fraude e abuso na plataforma.
- Prestar atendimento ao cliente e resolver cancelamentos, contestações ou reembolsos.
- Cumprir obrigação legal, fiscal ou regulatória e permitir exercício regular de direitos.
- Gerar histórico e indicadores de relacionamento para o restaurante controlador.

### 5. Pagamentos

Em pagamentos online integrados, os dados necessários à transação são transmitidos ao provedor externo escolhido pelo estabelecimento (Mercado Pago ou PagBank), que processa a operação em ambiente seguro.

Na modalidade Pix Direto, o pagamento é transferido diretamente para a instituição bancária do restaurante. O KÔMA processa unicamente os registros operacionais para conciliação do pedido no caixa, sem receber ou custodiar recursos.


### 6. Entregas

Quando houver delivery, nome, telefone, endereço e informações necessárias podem ser disponibilizados ao restaurante e ao entregador encarregado, apenas na extensão necessária à entrega e ao suporte.

O restaurante deve orientar sua equipe e entregadores a não reutilizar esses dados para finalidade incompatível.

Entregadores devem receber apenas os dados necessários à entrega atribuída, pelo período operacional pertinente. Quando houver geolocalização efetivamente utilizada, a finalidade, acesso e retenção deverão ser informados.


### 7. Compartilhamento e infraestrutura

Dados podem ser processados pela infraestrutura do KÔMA e por fornecedores indispensáveis de hospedagem, banco de dados, armazenamento, pagamentos e entrega de conteúdo. A relação pública de Suboperadores e Transferências descreve os principais serviços.

A infraestrutura pode envolver tratamento internacional de dados, sujeito aos mecanismos e salvaguardas previstos na LGPD e na regulamentação da ANPD.

A modalidade de pagamento de alimentos não implica uso dos dados do consumidor para cobrança da assinatura SaaS. A lista de fornecedores e informações de transferência internacional identificará os fluxos efetivos e as responsabilidades de cada agente.


### 8. Retenção

O prazo depende das finalidades do restaurante, obrigações legais, segurança, prevenção a fraude e exercício de direitos. O KÔMA não deve reter em nome do restaurante por tempo indefinido sem finalidade.

Após o encerramento contratual do restaurante, aplica-se a política de exportação, eliminação, anonimização e retenções legalmente necessárias prevista no DPA.


### 9. Direitos do titular

O consumidor pode exercer os direitos previstos na LGPD (confirmação de tratamento, acesso, correção, eliminação de dados e oposição a comunicações) diretamente perante o restaurante Controlador.

O KÔMA prestará o suporte e a cooperação técnica necessários ao restaurante para atendimento tempestivo aos direitos dos titulares, conforme estabelecido no DPA.

O pedido do titular será encaminhado ao controlador correto e terá tratamento limitado ao restaurante e aos registros da identidade verificada. A plataforma não deve selecionar comandas apenas pelo nome. O atendimento documentará a resposta, as medidas adotadas e eventuais limitações ou retenções legítimas.


### 10. Segurança e contato

O KÔMA aplica medidas de segurança proporcionais ao risco, mas nenhum serviço conectado à internet é absolutamente imune a incidentes.

Para questões sobre o uso comercial dos dados do pedido, o consumidor deve procurar o restaurante. Para questões estritamente relacionadas à plataforma ou para identificar o canal correto, pode utilizar os contatos oficiais indicados pelo KÔMA.



---

## Rastreabilidade editorial (interna)

Seções com revisão proposta, além das herdadas: 46.

- termos: 1, 10, 11, 12, 15, 16, 22, 25.
- planos: 6, 7, 11, 12.
- privacidade: 3, 4, 5, 7, 9, 10, 11, 12.
- dpa: 5, 6, 7, 8, 10, 11, 12.
- suboperadores: 1, 5, 12, 14, 15, 16.
- cookies: 4, 5.
- cardapio-termos: 1, 2, 5, 7, 8, 12.
- cardapio-privacidade: 3, 4, 6, 7, 9.
