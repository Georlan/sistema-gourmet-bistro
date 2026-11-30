# Revisão Jurídica e Regulatória — Billing V5 (Base Legal 3.7 -> Minuta Legal 3.8)

> **Estado:** Minuta técnica e matriz de revisão para validação jurídica/contábil antes da publicação formal da `LEGAL_VERSION = '3.8'`. A fachada `src/legal/legalContentV37.ts` (`29/11/2026`) permanece **congelada e inalterada** para preservar os aceites e provas já registrados.

---

## 1. Enquadramento normativo preliminar (revisão profissional pendente)

| Norma | Aplicabilidade ao Billing V5 KÔMA | Impacto direto no texto e no produto |
|---|---|---|
| **Lei nº 13.455/2017** (Diferenciação de preços por instrumento de pagamento) | Autoriza diferenciação de preço em razão do instrumento ou prazo de pagamento (ex.: Pix à vista sem acréscimo ao cliente com tarifa absorvida vs. cartão parcelado ou boleto com repasse), desde que o consumidor/contratante seja **informado ostensivamente e previamente** no momento da contratação. | O checkout (`/contratar/:plano`) e a API autoritativa (`GET /api/contracts/payment-options`) exibem valor-base, desconto anual, parcelas, acréscimo/diferença vs. Pix e custo efetivo antes do aceite. |
| **Código de Defesa do Consumidor — Lei nº 8.078/1990 (Arts. 6º III, 30, 31, 46, 49, 51)** | Mesmo em contratação B2B de pequenos restaurantes, vulnerabilidade técnica/informacional pode atrair aplicação mitigada ou analógica do CDC quanto a transparência de preço, cláusulas de renovação/cancelamento, e direito de arrependimento (7 dias corridos) quando contratado à distância. | Manter preço total claro, linguagem sem jargão interno, 7 dias grátis após preparação (não consumidos durante cadastro), botão/fluxo explícito de cancelamento antes da cobrança e ausência de cobrança oculta ou captura antecipada. |
| **Decreto nº 7.962/2013** (Comércio eletrônico) | Exige identificação clara do fornecedor (nome completo/razão social, CPF/CNPJ, endereço físico e eletrônico), resumo completo antes da conclusão, envio imediato de comprovante/contrato e canal fácil de cancelamento. | `PlanContractPageV2.tsx` e `legal_config.py` já exibem identidade completa do prestador, resumo antes do clique e segunda via criptografada; cancelamento em `Meu Plano` independe de atendimento humano. |
| **LGPD — Lei nº 13.709/2018 (Arts. 7º, 9º, 18, 37, 39)** | Inclusão do **Asaas** como fornecedor financeiro, com papel de tratamento a confirmar por finalidade e contrato para nome/razão social, CPF/CNPJ, e-mail, telefone e registro de cobrança/pagamento. | Atualizar Anexo de Suboperadores (`suboperadores`) e Política de Privacidade na v3.8 diferenciando explicitamente: **Asaas (cobrança da assinatura KÔMA)** vs. **PagBank / Mercado Pago (pagamentos dos clientes do restaurante)**. |

---

> A tarifa efetiva e permanente, o enquadramento fiscal, os papéis LGPD e a incidência concreta do CDC ainda precisam de confirmação. Não publicar estas premissas como parecer aprovado. Cartão, boleto e Pix Automático permanecem em homologação.

## 2. Matriz cláusula a cláusula (Legal 3.7 -> Requisitos da Legal 3.8)

| Tema contratual | Estado na Legal 3.7 (`29/11/2026`) | Ajuste recomendado na Legal 3.8 |
|---|---|---|
| **Identificação jurídica do prestador** | Usa `LEGAL_PROVIDER_NAME`, `KOMA_LEGAL_PROVIDER_TAX_ID`, `KOMA_LEGAL_PROVIDER_ADDRESS` e `KOMA_LEGAL_PROVIDER_LOCATION` via `legal_config.py`. | Manter exatamente como está na infraestrutura; registrar eventual migração futura de CPF para CNPJ em versionamento próprio (nunca alterar `legalContentV37.ts`). |
| **Preços diferenciados por modalidade** | Menciona valores fixos base (Pocket `R$ 99,90`, Pro `R$ 179,90`, Premium `R$ 299,90`, Founders `R$ 79,90`), sem detalhar fórmula de repasse de cartão/boleto nem tabela por modalidade. | Incluir cláusula explícita sob a Lei nº 13.455/2017 informando que **Pix pelo preço informado, com eventual tarifa do provedor absorvida pelo KÔMA quando essa for a condição ofertada** e que cartão parcelado/boleto exibem no resumo final a condição específica escolhida no aceite, calculada pelo backend. |
| **Parcelamento anual** | Informa anual com 10% de desconto no componente fixo (`R$ 1.078,92`, `R$ 1.942,92`, `R$ 3.238,92`), pagável conforme meio disponível. | Especificar separadamente **Anual à vista no Pix (sem acréscimo)** vs. **Anual parcelado no cartão (quando homologado)**, indicando número de parcelas, valor da parcela e valor total final congelado no recibo do aceite. |
| **Recorrência e não captura antecipada** | Refere cartão e Pix Automático genéricos ainda atrelados ao histórico do provedor anterior. | Substituir referências SaaS legadas para Asaas: explicar **Pix periódico (novo QR por ciclo, sem débito automático)**, **Pix Automático (somente mediante autorização expressa oficial no Asaas/Open Finance)** e **Cartão recorrente (somente após homologação de tokenização sem captura antecipada durante o período gratuito)**. |
| **Trial comercial e preparação** | Vincula início dos 7 dias à "liberação pelo SuperAdmin KÔMA". | Simplificar para linguagem transparente: preparação inicial gratuita sem consumo de dias do teste; os 7 dias grátis correm após a conclusão dos itens essenciais e a liberação operacional. A primeira fatura só poderá ser emitida após o fim do sétimo dia grátis, se houver uma condição comercial válida e vinculada, e se o contrato estiver vigente. O início do trial não cria uma autorização de débito. |
| **Direito de arrependimento e cancelamento** | Permite cancelamento sem multa antes do próximo ciclo. | Explicitar que o cancelamento solicitado durante os 7 dias grátis ou antes do vencimento impede emissão de novas cobranças futuras; pagamentos já liquidados observam regra legal de arrependimento (7 dias da contratação onerosa quando aplicável) ou encerramento ao término do período pago. |
| **Reajuste e proteção de contratos antigos** | Preserva contratos anteriores (ex.: Pocket `R$ 0`, Founders `R$ 79,90`, ID 7 `v3.3` anual `R$ 129,00`). | Manter garantia pétrea de irretroatividade e especificar índice/periodicidade anual mínima de 12 meses para reajuste de novos contratos, além de registrar que benefícios de tarifas promocionais de gateway são temporários. |
| **Inadimplência, carência e continuidade** | Prazo de regularização sem detalhar escopo preservado/restringido. | Formalizar a **tolerância contratual de 5 dias corridos** após o vencimento antes de restrição comercial de novas vendas/campanhas, mantendo acesso a fechamento de caixa, pedidos já recebidos, exportação, histórico, segunda via e tela `Meu Plano`. |
| **Estorno e chargeback** | Tratamento genérico de cancelamento/contestação. | Definir efeito financeiro e operacional: estorno integral reverte quitação da fatura; contestação/chargeback suspende confirmação financeira automática e abre revisão auditada com preservação de provas. |
| **Provedor SaaS vs. Pagamentos ao Restaurante** | Cita Mercado Pago e PagBank sem mencionar Asaas como suboperador de cobrança SaaS. | Incluir **Asaas** exclusivamente na lista de suboperadores para faturamento das assinaturas da plataforma KÔMA, preservando PagBank/Mercado Pago para os pagamentos dos consumidores aos restaurantes. |
| **Acesso a contratos e comprovantes** | Segunda via criptografada em `Meu Plano` (`ContractDocumentsPanel.tsx`). | Garantir acesso contínuo mesmo durante inadimplência/tolerância a protocolo, hash dos documentos, snapshots congelados e links/comprovantes das faturas pagas. |

---

## 3. Registro no B14 — Conformidade Jurídica, Regulatória e Governança

Pendências que exigem validação expressa de advogado/contador antes da publicação formal da Legal 3.8 ou ativação comercial de repasse de tarifas:

| ID B14 | Item regulatório / fiscal | Responsável sugerido | Decisão necessária antes de ativar |
|---|---|---|---|
| **B14-01** | Incidência tributária (ISS / Simples Nacional / NFSe) sobre eventual repasse de tarifa de cartão/boleto (`preco_final = (liquido + fixa) / (1 - pct)`): verificar se a base de cálculo fiscal incide sobre o valor bruto faturado ao cliente (tornando a fórmula insuficiente para garantir o líquido pós-imposto). | Contador | Confirmar alíquota efetiva de tributo sobre faturamento bruto vs. margem antes de habilitar repasse em cartão/boleto. |
| **B14-02** | Formalização jurídica da Legal 3.8 (remoção textual final de referências MP SaaS, inclusão do Asaas no DPA/Suboperadores e cláusulas de Lei 13.455/2017 e Pix Automático). | Advogado + Fundador | Aprovar minuta antes de gerar nova `LEGAL_VERSION = '3.8'` e respectivo `LEGAL_SOURCE_COMMIT`/`BLOB_SHA`. |
| **B14-03** | Enquadramento jurídico de pessoa física prestadora (`KOMA_LEGAL_PROVIDER_TAX_ID` CPF) vs. transição societária para CNPJ e impacto na NFSe/recebimento no Asaas. | Contador / Advogado | Validar limite de receita/emissão fiscal e eventual alteração de titularidade no Asaas antes de escalar base paga. |
| **B14-04** | Regra final de transição de tenants históricos sem aceite V4/V5 (`ID 1`, `ID 6`, `ID 7`, `ID 8`, `ID 9`), preservando 30/11/2026 integralmente como dia gratuito no cenário informado para o ID 6. A primeira cobrança seria elegível a partir de 01/12/2026 às 00h de Fortaleza, condicionada à prova contratual, às validações e à autorização específica do fundador. | Fundador | Autorizar por escrito o cenário escolhido antes de aplicar `regularize_commercial_tenant.py` e ativar emissão real. |

### Política comercial para validação

Usar referência padrão na formação da oferta e registrar separadamente tarifa efetiva. Promoção do provedor altera a estimativa de custo, mantendo valor e parcelas aceitos. A coexistência entre Pix por ciclo, cartão recorrente e Pix Automático depende de homologação e de aceite da modalidade aplicável.
