# KÔMA — Central de Conformidade PJ (B14)

Documento de consolidação preparatória da transição **CPF → CNPJ** (`KOMA INOVA SIMPLES (I.S.)`, natureza jurídica `234-8`, CNPJ `70.475.779/0001-87`, abertura `06/12/2026`). **Não ativa vigência de novos termos nem altera contratos históricos ou o ID 6.**

## 1. Status de Cadastros, Fiscal e Financeiro
- **Receita Federal / Simples Nacional:** Processo digital `13031.566402/2026-02` (Protocolo `70474517871462`) transmitido em `08/12/2026` (`Inova Simples - Pedido de Inclusão no Simples Nacional`, efeitos solicitados desde `06/12/2026`). **Status: em análise (NÃO deferido)**.
- **Inscrição Municipal / NFS-e:** sob condução do fundador junto ao município.
- **Asaas:** Protocolo `2173225` resolvido em `08/12/2026` (aceita natureza `234-8`; saldo, histórico, API keys e webhooks preservados; aceita conta bancária PF ou PJ). Conversão PF → PJ solicitada (`Dados Comerciais: Em análise`, `Envio de documentos: Em análise`, `Aprovação geral: Pendente`); cadastro de nova chave Pix empresarial bloqueado em `/pix/unavailable` até aprovação.
- **Conciliação PF × PJ:** receitas anteriores à virada coordenada permanecem conciliadas na apuração PF; receitas PJ iniciam somente após aprovação Asaas, nova chave Pix empresarial, aprovação Legal 3.9 e ativação controlada de `KOMA_LEGAL_PROVIDER_PJ_ENABLED`.

## 2. Propriedade Intelectual, Marcas (INPI) e Ativos
- **INPI (pesquisa `08/12/2026`, RPI `2918`):**
  - `KÔMA`/`KOMA`: sem registro exato em NCL 09 e 42 (software/SaaS). Dossiê do pedido `945165889` (`KOMA`, `M. A. ALIMENTOS LTDA`, `10/09/2026`, NCL 35, RPI `2912` de `27/10/2026`, prazo de oposição até `28/12/2026`): especificação restrita a comércio/padaria/supermercado de alimentos (sem software/tecnologia). Busca fonética `COMA`: pedido `945433417` (`02/10/2026`, NCL 35, em prazo de oposição) e zero ativos em NCL 09/42/43.
  - `KÔMI`/`KOMI`: único registro exato antigo (`815750099`) está `Arquivado`; busca fonética `COMI` possui registros em vigor apenas em NCL 29 e 30 (`916681530`/`916681548`, alimentos), livre de colidência exata em NCL 09, 35, 42 e 43.
  - `KOMANDINHA` / `COMANDINHA`: 0 ocorrências em todas as classes (livre para depósito).
- **Código e artes:** repositórios sob conta `Georlan` (`sistema-gourmet-bistro`, `koma-print-distribution`, `koma-b2c`, `koma-workspace`, `koma-agent-qa-lab`) e ativos em `public/brand/` / `src/brand/komaBrand.ts`. Formalizar cessão/licença para a PJ antes da expansão de equipe.
- **Domínio:** `komafood.com.br` ativo (registro `11/09/2026`, expiração `11/09/2027`); conferir titularidade documental junto ao Registro.br sem interromper DNS.

## 3. Fornecedores e DPAs (sem transferência de propriedade ou custo não autorizado)
- **Cloudflare / Railway / Supabase (`us-west-2`) / GitHub:** inventariados no [ROPA v1](ropa-simplificado-v1.md); preservar contas operacionais e arquivar DPAs e mecanismos de transferência internacional (Resolução CD/ANPD nº 19/2024).
- **iFood (`koma-pdv`):** homologação aprovada em `07/12/2026` (`ORDER` e `EVENTS`), chamado `37574237` resolvido (aba Permissões desbloqueada); chamado `#37518600` aberto para credenciamento/perfil PJ.
- **Google Workspace / Drive:** pasta restrita `KÔMA — Documentos empresariais restritos` operando para guarda de comprovantes fiscais e minutas privadas.

## 4. Pacote Documental Preparatório
- [B14 — Conformidade](b14-conformidade.md)
- [ROPA Simplificado v1](ropa-simplificado-v1.md) e [Retenção e Incidentes](retention-and-incident-response.md)
- [Candidato Legal 3.9 (não vigente)](candidates/v3.9/README.md)
- [Modelo NDA e Cessão de PI da Equipe](contratos-equipe-nda-pi-template.md)
- [Minuta Própria do KÔMI](komi-termos-privacidade-minuta.md)
