# Realinhamento explícito de competência — candidato, não operacional

## Problema reproduzido (dados sintéticos)
Trial termina 01/12 00h Fortaleza (último dia grátis 30/11), âncora 30.
Uma fatura 2026-12 vence 01/12 e é quitada 16/12. O algoritmo atual soma um
mês ao vencimento e fixa o dia 30, criando cobertura 01/12–30/01. Não é a
carência ou a data de crédito que moveu o calendário. O próximo vencimento
pretendido de 30/12 colide com a chave única (tenant, competência 2026-12).
O seletor atual ignora uma fatura 2027-01 com vencimento 30/12 e a reutiliza
erradamente em 30/01; alterar uma data ou inserir uma fatura não resolve.

## Decisões comerciais (alternativas mutuamente exclusivas)
- Honrar cobertura já exibida até 30/01. Sem nova cobrança em 30/12.
- Acordar realinhamento explícito: preservar fatura/recebimento 2026-12
  integralmente e reconhecer cobertura corrigida 01/12–30/12, próxima
  recorrência de 30/12–30/01 na competência de serviço 2027-01, valor
  contratual R$79,90 se autorizado. A próxima 30/01–28/02 fica 2027-02.
  Carência padrão de 5 dias: vencimento 30/12 00h, limite 04/01 00h; regra
  atual restringe quando now > limite. Se a implantação atrasar, não
  aplicar bloqueio retroativo automaticamente; decidir tolerância de
  transição separada e comunicar somente com autorização.
- Não reescrever invoice.period, due_at, receipt, externalReference ou
  payload asaas_paid_cycle da fatura histórica.

## Mecanismo proposto
Adicionar registro de realinhamento tenant-scoped, imutável e auditado:
referência ao invoice histórico, janela original, janela corrigida, primeira
data da nova recorrência, competência, offset +1, âncora, valor e revisão.
O preview puro em saas_cycle_realign.py aceita apenas caso mensal estrito,
verifica inventário/colisão e produz fingerprint. Não altera banco.

O futuro apply requer confirmação explícita, lock restaurante/assinatura/
faturas/ajustes e recomputação da revisão; operação de data/competência
distinta da emissão. Registrar ajuste e atualizar cobertura/agenda
atomicamente. Isolar seleção da competência por tenant e ciclo em um
resolvedor canônico, preservando caminho legado para todos os demais.

Integração obrigatória antes de aplicar:
- ensure_subscription_invoice, worker Asaas e sua lógica de retry;
- preparo manual Asaas e caminhos de Pix/competência consolidada (bloquear
  modalidades não suportadas até homologadas);
- status/entitlement e telas SuperAdmin/Meu Plano, mostrando competência de
  serviço, vencimento e atraso separadamente;
- reversões/estornos: mapear o invoice histórico à janela efetiva corrigida,
  sem alterar o payload original; demais recebimentos preservam seu ciclo;
- notificações e dedup, projeção financeira e extrato, migração aditiva
  revisada, caso de rollback após nova cobrança (não apagar registro pago).

## Gates de aceite
1. Preview imutável, reexecução idempotente, revisão muda com qualquer drift.
2. Sem segunda cobrança dezembro por acidente; colisão rejeitada antes do
   apply. Nenhuma emissão por apply; emissão separadamente autorizada.
3. Sequência 30/12 -> 30/01 -> 28/02 -> 30/03; competências Jan/Fev/Mar/Abr,
   sem alterar contratos normais de dia 28/29/30/31 nem período anual.
4. Receber, reconciliar, duplicar webhook, reemitir timeout, estornar e reler
   com transporte falso; prova PG concorrente/escopo RLS, nenhum duplicado.
5. Fatura antiga conserva ID, data, valor, competência, recebedor/referência,
   auditoria e payload de pagamento; cobertura efetiva separada.
6. Carência de transição e notificações explícitas; demonstrar em fixture
   sintético o dia exato de bloqueio e não bloquear operação real durante
   desenvolvimento.
7. Provar projeto da integração com relatórios e conciliação contábil;
   não interpretar mudança de competência operacional como alteração
   automática da receita reconhecida/recebimento.

Estado: somente guard de edição insegura, preview/modelo puro e testes
sintéticos. Nenhum schema/rota/worker novo, nenhum efeito em produção.

## Fatia persistente de aprovação (candidata)
`saas_cycle_realignments` armazena uma aprovação de proposta por
tenant/fatura histórica, imutável (RLS/GRANT SELECT + INSERT, status fixo
`approved_pending_integration`). O serviço interno
`saas_cycle_realign_persistence` abre sessão tenant-scoped, carrega fatura
paga Asaas, verifica janela `asaas_paid_cycle` e estado atual, registra
fingerprint, trava restaurante/assinatura/faturas no confirmar, e comita
aprovação + auditoria juntos. Repetição idêntica retorna o mesmo ID.
A aprovação não é uma ativação e não tem consumidor no worker.

A escolha comercial pode ser registrada sem aviso já enviado: a prévia
marca `notice_required=true`. Isso NÃO autoriza ativar ou contar prazo.
O futuro ato de ativação deve ter evidência de aviso corretivo auditável
(data/verificação da entrega), recomputar deadline como máximo de
vencimento + 5 dias e aviso + 5 dias, e registrar uma ativação separada
imutável, sob nova revisão e lock. Uma referência de aviso só pode ser
fornecida por chamador administrativo confiável; este serviço não envia
mensagens nem comprova entrega por conta própria. Para os próximos ciclos
permanece carência de 5 dias a partir de cada vencimento, sem deslocar a
âncora nem o período operacional.

## Fatia de integração do seletor (ainda inativa)
O resolvedor `subscription_competence` mantém o mês UTC atual de todos os
tenants sem ativação. A aprovação pendente não muda a competência. Uma segunda
tabela append-only representa ativação, mas o runtime possui somente SELECT;
não existe rota/serviço de escrita para ela nesta fatia. O seletor só usa o
offset quando o registro vinculado, tenant, revisão, datas e prazo de aviso
são coerentes. A partir da data efetiva, todos os vencimentos devem seguir a
âncora aprovada (incluindo mês curto).

Consumidores: seleção de fatura SaaS, worker Asaas e backoff, prévia/validação
admin de competência, preparo manual, validação de liquidação Asaas antes
de avançar cobertura. Estorno do invoice original usa a janela corrigida,
mantendo o payload histórico (exceções de acesso protegido não são removidas).
Consolidação Direct Pix legada e mudanças de modalidade não suportadas
ficam bloqueadas nesse calendário. O Financeiro continua reconhecendo
recebimento por paid_at e abertas/canceladas por period; não houve mudança
em reconhecimento de caixa. A UI deve explicar competência de serviço vs.
mês do vencimento/recebimento antes de homologar.

**Portas de segurança ainda deliberadas:** checkout Asaas, worker não-dry-run
e conciliação manual recusam faturar uma ativação até existir autorização
operacional explícita. Nenhum registro de ativação é criado por aprovação.
As duas migrações são aditivas; em rollback, não remover histórico aprovado
ou ativado. Downgrade recusa tabelas com registros. Reverter código com uma
ativação já existente seria inseguro porque o seletor antigo ignora o offset;
exige plano de compatibilidade e preservação de invoice/receipt antes de
eventual rollback. Ainda não há ativação real.

## Ativação e liberação operacional — nova fatia interna
Esta etapa sucede a limitação anterior de tabela somente SELECT. Ainda não
há rotas públicas, admin ou UI conectadas. O serviço interno agora separa:
1. Aprovação comercial imutável de uma proposta (sem efeitos).
2. Prévia do aviso + confirmação explícita de leitura por administrador do
   tenant, com digest do texto e horário. A interface futura deve autenticar
   esse usuário; não se cria evidência só porque renderizou a tela.
3. Prévia de ativação e confirmação de revisão por operador autorizado.
   Trava restaurante/assinatura/faturas, revalida o histórico, exige aviso
   confirmado e prazo não expirado, comita ativação, cobertura corrigida,
   carência e auditoria. Nenhuma fatura é criada nessa etapa.
4. Prévia de liberação e autorização manual-only separada, também auditada.
   É vinculada à primeira competência, vencimento e valor. Só depois o
   checkout Asaas explícito pode emitir; worker automático continua
   bloqueado. Após a primeira fatura ser liquidada, os ciclos posteriores
   permitem Pix solicitado pelo usuário, com calendário e carência normais.

Testes sintéticos usam FakeAsaasBackend; resolver de preço simulado com
contrato de fixture, não representa homologação comercial. O fluxo prova uma
única nova fatura com competência 2027-01 e due 30/12, conciliação repetida,
avanço 30/01 e restauração de carência padrão, estorno da fatura nova sem
alterar o recibo histórico. O aviso foi confirmado apenas por usuário de teste.
Antes de produção: integrar RBAC e rotas autenticadas, UI de aviso/ACK,
revisões separadas de admin, prova de canal real (sem emitir antes de
autorizar), revisar todos os efeitos externos, CI/migrações e operação
gradual. Os registros append-only impedem downgrade destrutivo.

## Contrato HTTP candidato (nenhuma chamada de produção)
Admin prefix `/api/super-admin/billing/restaurants/{id}/cycle-realignment`:
`POST /preview` com invoice_id e first_due_date, `POST /approve` com os
mesmos + revision, confirm_explicit=true, reason; GET /{approval_id}/notice-preview,
POST /{approval_id}/publish (envelope de confirmação); GET /{approval_id}/activation-preview,
POST /{approval_id}/activate; GET /release-preview e POST /release; GET /status.
Leituras exigem billing:read, alterações billing:manage. Não há emissão de
provider nesses endpoints.

Tenant: GET `/api/subscription/cycle-realignment/notice` retorna publicação
visível ou null e não registra entrega. POST `/notice/{publication_id}/displayed`
com revision, displayed=true deve ser chamado pela interface autenticada
somente após apresentação realmente visível do banner; resposta id/seen_at/
evidence_type. É relato de apresentação, não prova de leitura. POST
`/notice/{publication_id}/acknowledged` opcional registra ciência separada e
não redefine prazo. Tenant vem da sessão, user admin ativo, sem QA/suporte.
A primeira apresentação idempotente fixa o início da carência de transição.
Não há envio de mensagem externa nem aviso real nesta validação.

### Guardas adicionais de calendário e rollback
O editor genérico preserva a carência registrada na ativação, inclusive em
edições inocentes; alterações incompatíveis de âncora, datas, emissão, trial,
modalidade, carência, plano, estado e restrição são recusadas. Suspensão e
cancelamento explícitos permanecem pelo lifecycle; reativação/atraso não
reiniciam arbitrariamente a carência nem emitem Pix. Recorrência nativa,
mudança de plano e substituição da assinatura exigem revisão específica
enquanto houver calendário realinhado. A proposta e a liberação vinculam
termos comerciais atuais (valor, plano, protocolo, origem/grant) à revisão;
o checkout revalida contrato, âncora e prazo antes da emissão.

A política de proteção de revogação de acesso por estorno para o ID 6 já
existente permanece inalterada. A prova sintética de estorno não autoriza
revogar vendas de cliente real.

Nas cinco migrations, downgrade com histórico é proibido. PostgreSQL
`SET LOCAL row_security=off` faz uma role sujeita a FORCE RLS falhar em vez de
interpretar uma contagem filtrada como ausência de dados. Teste usa owner
NOSUPERUSER/NOBYPASSRLS, demonstra count=0 sob RLS e confirma que a operação
destrutiva é bloqueada. Não remover schema/histórico após registros reais.


## Gate B6: checklist de integração e operação

- [x] Candidato backend: propostas/approval imutáveis, revisão e RBAC, seletor
  de competência por serviço, preservação da quitação anterior, migrations
  append-only com RLS, publisher e ativação/release independentes.
- [x] QA local com relógio fixo, PostgreSQL 17 e role runtime sem BYPASSRLS:
  replays, concorrência, escopo entre tenants, checkout fake, conciliação e
  estorno (sem alterar histórico). Downgrade com registros falha fechado.
- [x] Dry-run do worker usa a mesma barreira da execução automática:
  `action=skipped`, `reason=realigned_cycle_emission_not_authorized`,
  `manualRequired=true`, `period` da competência de serviço. Preview de
  realinhamento/liberação admin permanece independente. A liberação manual
  não autoriza o worker automático; apenas o fluxo explicitamente liberado.
- [ ] Integrar UI em branch de revisão e provar jornada autenticada completa
  (banner efetivamente visível; sem evento em documento oculto/overlay),
  superadmin separado da sessão tenant, leitura após reload sem duplicação.
- [ ] Revisar CI e migration chain na main atual; deploy e homologação
  são gates diferentes. Não aplicar migrations ou avisos a cliente real
  durante QA; não habilitar emissão automática para testar.
- [ ] Se o responsável autorizar operação real, prévia somente leitura,
  conferir termos/valor/vencimento, histórico quitado, nenhum conflito e
  revisão atual. Aprovação/publicação separadas, aguardar apresentação
  efetiva registrada (não inventar ciência), ativar com revisão explícita,
  verificar período corrigido, prazo de transição, quitação preservada e
  ausência de cobrança nova. Se houver drift/conflito, parar.
- [ ] Release manual posterior e autorização de cobrança específicos; verificar
  que uma eventual nova fatura corresponde ao ciclo novo (nunca duplicar a
  competência histórica). Conciliar em leitura e monitorar proteção de acesso.
  Nenhum teste com tenant real ou provider oficial. Rollback somente por
  correção forward e procedimento auditado após histórico persistido.


### Referência comercial e chave técnica
A proposta explícita para o calendário inicial aprovado separa o vencimento
comercial anterior (30/11/2026, quitação reconhecida em 16/12) do vencimento
original armazenado no provedor (01/12/2026, chave 2026-12). A mensalidade
comercial de dezembro venceu em 30/12 e usa chave técnica 2027-01 para evitar
colisão. Não reescrever recibo, `period`, `externalReference` nem payload
histórico. A interface usa `commercialPeriod/commercialDueAt` somente após
ativação; a futura descrição Asaas usa mês comercial e vencimento original.
A chave técnica continua disponível para reconciliação, e aprovação/aviso
exibem a referência comercial proposta antes de qualquer modificação.
