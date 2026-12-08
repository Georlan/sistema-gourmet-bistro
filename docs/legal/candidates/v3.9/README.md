# Legal 3.9.0-rc.1 | roteiro técnico de revisão

**Candidato interno, não vinculante. Não publicar, não ativar e não importar no runtime.** Esta pasta contém somente manifesto e controles sem dados de cadastro ou texto jurídico privado. Os trechos propostos para os oito documentos e o preenchimento dos dados oficiais são revisados em cópia restrita, não neste repositório público.

Base jurídica congelada: Legal 3.8, `src/legal/legalContentV38.ts`, commit `be7f6014f4cdcf41516bc76a1cb774bfb71c9665`, blob `db431d6aa89a8d9173c066d5b5161105006f29e7`. O manifesto identifica a versão pretendida (3.9), mas não é um `LegalDocument`, não tem vigência e não é carregado pela fachada nem integra o código de aceite. Esta revisão protege B14 e não muda o prestador, emissor, conta de cobrança ou oferta atual.

## Como revisar

1. Trabalhar em cópia restrita. Revisar os oito documentos por slug e pelos pontos indicados no manifesto. Conferir a identificação PF também em trechos narrativos da base; não fazer substituição global. Não trocar os dados do restaurante nos documentos do cardápio nem aplicar este pacote ao KÔMI.
2. Para cada documento, aprovar o texto completo responsável pela nova contratação, não apenas o trecho substitutivo. Confirmar dados empresariais, canal, representação, papéis por finalidade, prestadores e controles documentados. Campos pendentes são bloqueadores, não padrões de produção.
3. **Revisão profissional.** Guardar parecer jurídico e contábil com revisão do documento, origem, responsável e evidências: relação entre prestador e recebedor, tratamento fiscal, instrumentos/transparência e impactos em contratos anteriores.
4. **Publicação.** Depois de aprovação expressa, produzir novo snapshot imutável em PR próprio, conferir checksums e paridade frontend/backend e preservar todos os snapshots anteriores. Uma publicação aprovada por si só não autoriza corte para novos aceites PJ.
5. **Ativação.** Outra decisão, com janela, data/hora, QA ponta a ponta e recebedor verificado. O preparo PF/PJ é separado (#1766). Não inferir identidade histórica de flags/configuração atual, não reassinar retroativamente e não mexer nos hashes de documentos anteriores. Uma reversão interrompe novas aceitações PJ, sem afetar comprovantes históricos, faturas, estornos ou vínculos da conta de origem.

## Evidências de homologação a cobrar no futuro

- Oferta em trânsito expira ou é reenquadrada antes de aceite se muda a identidade; nunca aceitar com condições de outro prestador.
- Contratação, visualização, comprovante, segunda via, renovação e cobrança usam o prestador do documento conforme a competência. O legado PF mantém preços, prova, versão e hash anteriores.
- Pagamentos do SaaS e pagamentos dos clientes do restaurante continuam separados. Não acoplar a publicação a credenciais, Pix ou emissão fiscal.
- ROPA, DPA, canais e transferências revisados sem mudar consentimento ou finalidades na prática sem aprovação. Referências de revisão: [LGPD](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709compilado.htm), [Código Civil](https://www.planalto.gov.br/ccivil_03/leis/2002/l10406compilada.htm) e [regulamento de transferência da ANPD](https://www.gov.br/anpd/pt-br/acesso-a-informacao/institucional/atos-normativos/regulamentacoes_anpd/resolucao-cd-anpd-no-19-de-23-de-agosto-de-2024).

Teste focal sem rede a partir da raiz do clone, com histórico que inclua o commit congelado: `node --experimental-vm-modules --test docs/legal/candidates/v3.9/review.test.mjs`. O teste confere o snapshot e suas âncoras, o bloqueio do candidato e a ausência de referência na configuração jurídica. Não substitui aprovação profissional, homologação de checkout ou CI de integração.

## Fechamento preparatório — 08/12/2026 (não vigente)

- **Identidade empresarial verificada em fonte restrita:** `KOMA INOVA SIMPLES (I.S.)`, natureza jurídica `234-8` (Empresa Simples de Inovação), ativa desde `06/12/2026` (protocolo `CES2623483223`, CNAE principal `63.19-4/00`, Limoeiro do Norte/CE), representada por Georlan Gomes e Silva Júnior.
- **Proposta de canal institucional de suporte e privacidade/LGPD:** utilizar o e-mail institucional já cadastrado na Receita Federal e ativo no ambiente, em conjunto com o telefone comercial existente, sem inventar novos contatos e mantendo o fluxo de aprovação antes da publicação.
- **Inventário de operadores e transferência internacional:** alinhado ao [ROPA v1](../../ropa-simplificado-v1.md) (Asaas para assinatura SaaS separado de Mercado Pago/PagBank dos restaurantes; Railway, Supabase `us-west-2`, Cloudflare, Resend, PostHog e Evolution conforme fluxos ativos; mecanismo de transferência internacional sob Resolução CD/ANPD nº 19/2024).
- **Pré-requisitos antes de publicar/ativar 3.9:** aprovação jurídica e contábil dos oito documentos, conversão PJ do Asaas aprovada com nova chave Pix empresarial, testes sintéticos ponta a ponta (preservando aceites anteriores e o ID 6) e novo PR próprio para publicação imutável.
