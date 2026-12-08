# KÔMA — Central de Conformidade PJ (B14)

Documento de consolidação preparatória da transição **CPF → CNPJ** (`KOMA INOVA SIMPLES (I.S.)`, natureza jurídica `234-8`, CNPJ `70.475.779/0001-87`, abertura `06/12/2026`). **Não ativa vigência de novos termos nem altera contratos históricos ou o ID 6.**

## 1. Status de Cadastros, Fiscal e Financeiro
- **Receita Federal / Simples Nacional:** Processo digital `13031.566402/2026-02` (Protocolo `70474517871462`) transmitido em `08/12/2026` (`Inova Simples - Pedido de Inclusão no Simples Nacional`, efeitos solicitados desde `06/12/2026`). **Status: em análise (NÃO deferido)**.
- **Inscrição Municipal / NFS-e:** sob condução do fundador junto ao município.
- **Asaas:** Protocolo `2173225` resolvido em `08/12/2026` (aceita natureza `234-8`; saldo, histórico, API keys e webhooks preservados; aceita conta bancária PF ou PJ). Conversão PF → PJ solicitada (`Dados Comerciais: Em análise`, `Envio de documentos: Em análise`, `Aprovação geral: Pendente`); cadastro de nova chave Pix empresarial bloqueado em `/pix/unavailable` até aprovação.
- **Conciliação PF × PJ:** receitas anteriores à virada coordenada permanecem conciliadas na apuração PF; receitas PJ iniciam somente após aprovação Asaas, nova chave Pix empresarial, aprovação Legal 3.9 e ativação controlada de `KOMA_LEGAL_PROVIDER_PJ_ENABLED`.

## 2. Propriedade Intelectual, Marca KÔMA (INPI) e Ativos
- **Marca `KÔMA` (INPI `busca.inpi.gov.br`, `08/12/2026`, RPI `2918`):**
  - **Software / SaaS (`NCL 09` e `NCL 42`):** sem registro exato `KOMA` / `KÔMA` ativo ou pendente.
  - **Dossiê `945165889` (`KOMA`, `M. A. ALIMENTOS LTDA`, `NCL(13) 35`):** depósito em `10/09/2026`, publicado na RPI `2912` (`27/10/2026`), prazo de oposição (60 dias, art. 158 da LPI) até **`28/12/2026`**. Especificação restrita a comércio/padaria/supermercado de alimentos (sem software/tecnologia). Busca fonética `COMA`: pedido `945433417` (`02/10/2026`, `NCL 35`, alimentos).
  - **Direito de precedência (`art. 129, § 1º da LPI`):** exige comprovação de **uso anterior de boa-fé por pelo menos 6 (seis) meses** antes da data de depósito do terceiro (`10/09/2026` exigiria uso comprovado desde `10/03/2026`). O commit inicial `a9896c38` (`07/07/2026`) tem cerca de 2 meses de anterioridade em relação a `10/09/2026` e, portanto, **não preenche o requisito de 6 meses para precedência contra `945165889`** — embora `945165889` atue apenas em comércio alimentício (`NCL 35`) sem colidência na classe de software (`NCL 09`/`42`). As evidências (`07/07/2026`, domínio `11/09/2026`, Inova Simples `06/12/2026`) seguem preservadas para autoria e uso contínuo.
  - **Benefícios aplicáveis e despesa futura (R$ 0,00 nesta etapa):** empresas do **Inova Simples (`234-8`)** têm direito a **tramitação prioritária** no INPI e **desconto oficial de até 50%** nas taxas da tabela de retribuições (ex.: pedido com especificação pré-aprovada de R$ 880,00 por **R$ 440,00**; especificação livre de R$ 1.720,00 por **R$ 860,00**), além de eventual subsídio de consultoria via **Sebrae-CE / Sebraetec** (50%–70%). Nenhum protocolo ou pagamento executado agora.
- **PGDAS-D enquanto não optante:** pela regra do Manual do PGDAS-D, pessoa jurídica não optante com processo administrativo formalizado de inclusão (`13031.566402/2026-02`) pode, em tese, acessar apuração vinculada ao processo administrativo; porém a transmissão tem caráter declaratório (confissão de dívida) e **o pedido de inclusão não tem efeito suspensivo automático** se indeferido. Não transmitir PGDAS-D nem gerar débito antes de confirmação ou autorização explícita.
- **Código e artes:** repositórios KÔMA PDV (`sistema-gourmet-bistro`, `koma-print-distribution`) e ativos em `public/brand/` / `src/brand/komaBrand.ts`. Formalizar cessão/licença para a PJ com assinatura eletrônica gratuita **Gov.br (Prata/Ouro)** (Lei nº 14.063/2020 e MP nº 2.200-2/2001, art. 10, § 2º).
- **Domínio:** `komafood.com.br` ativo (registro `11/09/2026`, expiração `11/09/2027`); conferir titularidade documental junto ao Registro.br sem interromper DNS.

## 3. Assistência Gratuita, Fornecedores e DPAs (Custo R$ 0,00)
- **Atendimento fiscal e contábil gratuito:**
  - **PAV Receita Federal em Limoeiro do Norte/CE** (Espaço Empreendedor / SEMAE, Av. Coronel Antônio Joaquim, nº 1485, Centro, seg–sex 07h–13h, `(88) 2142-2532`, `semae@limoeirodonorte.ce.gov.br`): orientações gratuitas de CNPJ, certidões e processos.
  - **NAF (Núcleo de Apoio Contábil e Fiscal)**: atendimento gratuito por instituições de ensino parceiras da Receita Federal (ex.: atendimento virtual agendado no Ceará).
  - **Sebrae-CE / Sebraetec**: orientação empresarial gratuita e programas subsidiados para marca e inovação.
- **Cloudflare / Railway / Supabase (`us-west-2`) / GitHub:** inventariados no [ROPA v1](ropa-simplificado-v1.md) e no painel **Super Admin → Plataforma → LGPD & Privacidade**; preservar contas operacionais sem transferir propriedade nem assumir custos extras.
- **iFood (`koma-pdv`):** homologação aprovada em `07/12/2026` (`ORDER` e `EVENTS`), chamado `37574237` resolvido (aba Permissões desbloqueada); chamado `#37518600` aberto para credenciamento/perfil PJ.
- **Google Workspace / Drive:** pasta restrita `KÔMA — Documentos empresariais restritos` operando para guarda de comprovantes fiscais e minutas privadas.

## 4. Pacote Documental Preparatório
- [B14 — Conformidade](b14-conformidade.md)
- [ROPA Simplificado v1](ropa-simplificado-v1.md) e [Retenção e Incidentes](retention-and-incident-response.md)
- [Candidato Legal 3.9 (não vigente)](candidates/v3.9/README.md)
- [Modelo NDA e Cessão de PI da Equipe](contratos-equipe-nda-pi-template.md)
- [Minuta Própria do KÔMI](komi-termos-privacidade-minuta.md)
