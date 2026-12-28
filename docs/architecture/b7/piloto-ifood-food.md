# Piloto pós-homologação iFood Food

Consulte o [estado vigente do B7](../GUIA_VIVO_EVOLUCAO_KOMA_B0_B13.md#b7--integrações-oficiais-com-marketplaces-foco-principal-ifood) para saber se o piloto está liberado. Este documento descreve o procedimento, não autoriza ativação nem concede acesso a lojas reais.

## Primeiro turno autorizado

1. **Responsável da unidade** confirma a janela, um único operador para o aceite manual e quem acompanha BeeFood e Portal do Parceiro. Manter ambos disponíveis. Se o pedido já foi aceito em outro canal, interromper e conferir o identificador antes de agir.
2. **Integração** confere UUID da unidade, aplicativo de produção, Order e Events e pareamento ativo no tenant correto. Checar custódia do segredo e executar o pré-voo abaixo. Aprovação por e-mail sozinha não libera operação.
3. **Infraestrutura** comprova no ambiente alvo dois ciclos de expurgo e monitor com importador parado, recebimento externo independente e falha detectada de cada rotina em QA. Registrar horários e destinatário sem dados pessoais. Qualquer pendência bloqueia a abertura.
4. **Responsável e técnico** registram a autorização específica de ativação após os requisitos abaixo. No primeiro pedido, conferir origem, horário, adicionais e pagamento. Online aprovado não gera nova cobrança. Divergência ou mistura incompatível exige revisão antes de receber.
5. **Caixa e cozinha** conferem uma comanda, um aceite, produção no KDS e papel físico quando aplicável. Marcar pronto e seguir a modalidade. Conferir conclusão remota, evento persistido, ACK e recebimento único antes de ampliar.
6. **Em caso de dúvida**, suspender novos comandos do piloto, consultar o pedido no Portal e retomar o fluxo combinado no BeeFood sem reenviar comandos incertos. Preservar a fila e reconciliar por ID antes de retomar.

## Antes de liberar

1. Revogar/substituir qualquer segredo exposto antes de uso. Inserir o novo em um gerenciador de segredos do backend autorizado, não em chat, PR, argumentos do comando, arquivo de catálogo ou log. Não mudar o acesso de lojas que não fazem parte do piloto.
2. No aplicativo centralizado, usar a aba Permissões do iFood, selecionar uma única loja piloto e só solicitar com autorização do responsável. Se a mesma unidade e os mesmos módulos já aparecem aprovados no Portal do Parceiro, conferir a evidência e registrar a aprovação existente sem repetir o pedido. Quem já tem KÔMA usa Configurações → Integrações na própria loja. Quem ainda não tem KÔMA pode iniciar em `/comecar` com ou sem iFood. Obter novo token depois do aceite. IDs internos 1 e 6 não são aceitos pelo piloto.
3. Confirmar autorização Events/Order no portal e vínculo persistido ativo para o par exato loja iFood/tenant KÔMA. O piloto exige aceite manual. Validar de-para de produto, adicional e customização com dados permitidos antes de receber pedidos. Não casar apenas por nome. Se a loja já tiver um integrador ativo, mantenha o atendimento atual e combine, com o responsável, quem confirma cada pedido e qual é o caminho de volta. Não desligue o integrador existente para testar. Revisar um pedido com taxa de serviço e outro agendado; DINE_IN e pagamentos mistos incompatíveis ficam fora.
4. Conferir revisão/CI e SHA real da implantação antes de ativar. Só executar após autorização. Além do lock local do launcher, o runner exige uma transação PostgreSQL com lock exclusivo por merchant, em conexão dedicada. Todos os consumidores precisam usar o mesmo banco; se perder o lock, o runner para. Não iniciar dois pollers para o mesmo merchant. O worker atual de outbox precisa receber o mesmo escopo autorizado para enviar confirmações.

## Pré-voo técnico (sem ativar)

- Rode `python -m scripts.check_ifood_pilot --restaurant-id <ID> --merchant-id <UUID>` em ambiente autorizado: consulta somente leitura, sem OAuth, presença, polling, ACK ou alteração do vínculo. O JSON identifica bloqueios. Um token válido não comprova escopo de loja.
- Após o responsável aprovar a loja no Portal e o operador conferir merchant, Order e Events, o comando `scripts.verify_ifood_grant` com o par exato pode validar OAuth mantendo o piloto desligado. O modo com `--confirm-portal-order-events <revisão>` grava o vínculo: exige autorização específica e não deve ser chamado como teste. Credenciais comerciais e chaves de configuração ficam no cofre do backend, fora de logs e scripts de exemplo.
- A recuperação usa o detalhe temporário cifrado no banco, isolado por tenant/merchant, com janela de leitura de 8 min e marcador sem payload para evitar uma segunda consulta indevida. Com o runner parado, o comando independente `python -m scripts.purge_ifood_recovery --restaurant-id <ID> --merchant-id <UUID>` limpa apenas a coluna cifrada vencida e preserva o marcador. Não faz OAuth, polling, ACK ou presença e não exige que o vínculo ainda esteja ativo. Use a role PostgreSQL de runtime e o par exato autorizado; o resultado registra somente o total removido. Antes do turno externo, provar a execução periódica fora do runner e o alerta de falha, inclusive após desligar o piloto enquanto houver registros a expirar. O prazo de leitura de 8 min não equivale ao instante da limpeza no banco, nem à eliminação de backups históricos. A prova #8756 utilizou `a3edffe1f` (#2061). Antes de autorizar `KOMA_IFOOD_DETAIL_RECOVERY_VERIFIED`, conferir se o código implantado inclui a correção ensaiada e registrar a evidência. A flag sozinha não valida o expurgo.

## Prova da rotina de expurgo

Em 21/12/2026 às 22h35 BRT, um timer temporário do sistema disparou o comando de expurgo com importador e presença desligados. Usou PostgreSQL 17 isolado no loopback, RLS forçada, papel de runtime sem superusuário ou BYPASSRLS, e dados exclusivamente sintéticos. A primeira execução limpou uma projeção vencida; a segunda limpou zero. O marcador continuou presente, e as projeções de outro estabelecimento, outro merchant e ainda não vencida mantiveram seu conteúdo. Na terceira execução, uma falha de conexão deliberada retornou código 1 e gerou sinal no journal local. O rastreio mostrou apenas conexões locais, e o timer e suas fixtures foram retirados. A suíte focal de recuperação também passou: 12 casos em PostgreSQL 17.

Para repetir no ambiente alvo, configure a rotina fora do importador, com o par exato e credencial de runtime, e capture dois disparos consecutivos com o importador desligado. Registre última execução bem-sucedida, idade da projeção vencida mais antiga ainda presente e o sinal quando a tarefa falhar **ou deixar de executar**. O cron executado, o alerta recebido e o tempo observado precisam de evidência separada. O ensaio local não prova a cadência, o alerta do ambiente alvo, a remoção de backups ou a recuperação no sandbox oficial do iFood.

## Registro e monitor independente do expurgo

Em 22/12/2026 às 00h48 BRT, dois timers temporários independentes validaram o wrapper em PostgreSQL 17 isolado, com importador e presença desligados. A purga limpou uma projeção vencida, depois zero; o monitor, iniciado sem credenciais da aplicação, observou conclusão, falha com saída 1 após indisponibilidade local do banco e ausência com saída 1 ao parar o timer de purga. A projeção ainda válida e os registros dos outros escopos ficaram intactos; não houve conexão externa. Ambos os timers e as fixtures foram retirados. Os 23 testes focais passaram em PostgreSQL 17 com papel de runtime restrito, incluindo prova de RLS da tabela de recuperação, e no SQLite isolado.

O comando `python -m scripts.ifood_recovery_maintenance run --enable-purge --restaurant-id <ID> --merchant-id <UUID> --state-file <arquivo-local>` executa o mesmo expurgador e registra início e resultado. Sem `--enable-purge`, não executa. O piloto e a presença continuam independentes e não são ativados pelo comando. Uma segunda invocação simultânea preserva o registro do processo original.

Agende esse comando somente no ambiente e no par de loja autorizados, fora do processo importador. Em um agendamento independente, execute `python -m scripts.ifood_recovery_maintenance check --restaurant-id <ID> --merchant-id <UUID> --state-file <mesmo-arquivo> --max-age-seconds 180`. Para um agendador com precisão suficiente, a referência é expurgo a cada 60 segundos e monitor a cada 60 segundos com janela de 180 segundos. Configure o coletor para tratar a saída não zero e o JSON como sinal de alerta. O monitor não executa o expurgo, não importa a aplicação, não precisa de credenciais ou segredos e não consulta o banco ou o iFood.

No ambiente alvo, o [cron nativo do Railway](https://docs.railway.com/cron-jobs) aceita intervalos de pelo menos cinco minutos e não garante precisão ao minuto. Um cron ali não substitui o agendamento de 60 segundos nem dá garantia de atraso máximo. Para esse objetivo, validar primeiro um agendador independente do importador, com as duas tarefas no mesmo host e volume persistente ou com um meio compartilhado de estado que também seja validado. O arquivo local não é um mecanismo de sincronização entre serviços Railway distintos. Não contratar nem instalar serviço adicional com base neste ensaio.

Na homologação do alvo, medir a cadência real e o atraso do expurgo depois dos oito minutos de janela de recuperação, sem coletar payloads: guardar o horário da última conclusão, a maior idade desde o vencimento entre projeções ainda não limpas (só agregado do par autorizado), e o horário em que a falha e a falta de disparo chegaram ao destino do alerta. Exigir pelo menos dois disparos consecutivos e testar separadamente a indisponibilidade do processo de purga e do próprio monitor. Se o agendador ou a entrega do alerta não puderem ser comprovados, manter o piloto desligado.

Os resultados distinguem `execution_completed`, `execution_failed`, `execution_missing` e `execution_incomplete` (processo iniciado sem conclusão dentro da janela). `execution_running` indica apenas execução em curso, não sucesso. Um monitor que não executou também não produz um alerta: sua própria cadência precisa ser acompanhada pelo mecanismo operacional do host.

O arquivo é substituído atomicamente e contém só escopo e horários/resultados, sem credenciais ou conteúdo do pedido. Seu diretório precisa existir em armazenamento persistente do host/volume e deve ser exclusivo do par loja/merchant. Não é um heartbeat no banco e não sobrevive à perda do volume. Não instalar timers, crons ou notificações em produção apenas por adicionar estes comandos ao repositório.

## Controles

- Estado padrão: `KOMA_IFOOD_PILOT_ENABLED` ausente, sem polling espontâneo e sem mutações do piloto no iFood.
- Após aprovação específica: `KOMA_IFOOD_PILOT_ENABLED=1`, `KOMA_IFOOD_PILOT_RESTAURANT_ID`, `KOMA_IFOOD_PILOT_MERCHANT_ID`, além das credenciais privadas no backend. `KOMA_IFOOD_PILOT_PRESENCE=1` sinaliza a **única** loja; não ativar presença num diagnóstico. O polling/ACK em si também deixa de ser somente leitura.
- Entrypoint interno: `python -m scripts.run_ifood_pilot --catalogo-do-piloto --lock-file <caminho-local-privado> --cycles 1` a partir de `backend/`. De 1 a 60 ciclos, em execução supervisionada, mínimo de 30 segundos entre inícios. Resposta de erro/429 encerra o processo; respeitar Retry-After antes de voltar e não repetir mutações de resultado desconhecido.
- Somente em sandbox, a alternativa `--catalog <arquivo-validado>` usa `restaurant_id`, `merchant_id` e `links` no formato `{ "path": ["<UUID produto>", "<UUID adicional opcional>"], "local_id": "<ID autorizado KÔMA>" }`. Nunca incluir chaves nem dados de consumidores.
- Outbox existente faz o claim antes do envio; só reivindica o transporte oficial para referência iFood do par configurado. Eventos locais comuns seguem a rota anterior. Cancelamento explícito fora do piloto falha fechado. Revogar vínculo interrompe novos comandos do provedor; chamadas já em voo exigem conciliação manual.
- Após resposta ambígua a uma mutação, a outbox consulta apenas o pedido da loja autorizada e não repete o POST. Se a API não confirmar o estado esperado, a pendência continua até um evento oficial ou uma consulta conclusiva. Não acione reenvio manual enquanto houver incerteza.
- Confirme ACK após persistência, não confunda ACK com pedido aceito. No sandbox, se houver controle disponível, confirme um pedido novo pelo Gestor de Pedidos: o KÔMA deve reconciliar a mesma comanda sem emitir outra confirmação. Só o evento oficial confirma a transição após HTTP 202. Inspecione tempo de importação, deduplicação, backlog, rejeições, formas de entrega e eventos de conclusão/cancelamento. O total da venda e a taxa do iFood são distintos no Caixa.

## Interromper e reconciliar

Parar o poller e os envios da outbox do par, retirar o opt-in e a presença. Confirmar a unidade e, se o vínculo estiver ativo, usar Configurações → Integrações → iFood → Desconectar loja. A desconexão invalida as recuperações desse par. Registrar pendências antes e confirmar que não há consumidor ativo. Se também for preciso revogar a solicitação, tratar separadamente no Super Admin com autorização específica. Não desligar o integrador anterior. Não apagar inbox, outbox ou pedidos. Conciliar requisições em voo e voltar ao fluxo oficial no Portal do Parceiro caso necessário. Só retomar com chave válida, vínculo conferido, fila reconciliada e horário acordado.

Referências: [Autenticação centralizada](https://developer.ifood.com.br/en-US/docs/food/guides/modules/authentication/centralized), [Permissão da loja](https://developer.ifood.com.br/en-US/docs/getting-started/first-steps/request-access) e [contratos do KÔMA](contratos-ifood.md).


### Vínculos pelo painel: bancada e opção explícita do piloto

- Salvar dados da loja no KÔMA registra uma intenção inativa. A confirmação e as capacidades pertencem ao fluxo autorizado no iFood; editar o nome local não transfere nem amplia acesso.
- O runner supervisionado aceita `--catalogo-da-bancada` no lugar do catálogo em arquivo. Esse modo exige vínculo de teste já confirmado e pedidos marcados pelo provedor como teste; não é a configuração do piloto comercial. Quando falta um vínculo, a pendência é persistida sem criar comanda. Ao resolver o item, o pedido pode voltar ao processamento. Na mesma autorização e dentro da janela, retomar pela projeção cifrada. Sem detalhe válido após uma tentativa, encaminhar para revisão e preservar o marcador. Não forçar um segundo GET. O replay concluído não recria a comanda.
- A opção `--catalogo-do-piloto` lê vínculos locais persistidos em vez de um arquivo. Exige a mesma ativação explícita, um único par exato de restaurante/merchant com vínculo ativo de produção autorizado para Events e Order, e aceite manual. Rejeita pedidos marcados como teste; o modo de bancada continua exclusivo a pedidos de teste. Nenhum dos modos concede o módulo Catalog.
- Vincule o item no painel da mesma loja para rearmar o evento pelo fluxo existente. Um vínculo de outra loja não limpa nem rearma a pendência. A opção não converte eventos antigos deixados em revisão pelo modo de arquivo: reconcilie casos preexistentes pelo procedimento operacional antes de retomar. Preserve a validação do contrato de recuperação de detalhe antes de qualquer execução real.
- Não promova a bancada a produção: pagamentos mistos continuam bloqueados no tradutor, enquanto formas desconhecidas ou vínculos inativos entram sinalizados para revisão no Caixa (`payment_needs_review`). A classificação de recebimentos foi conectada e provada ponta a ponta em QA local; falta a prova ao vivo na API oficial para o fluxo completo do piloto. Nem a fila de vínculos nem os testes simulados concedem o módulo Catalog ou autorização para loja real.

[Acompanhe a tasklist até a operação](tasklist-operacao-ifood.md).

## QA de módulos Food

Ensaio de 27/12/2026. Em homologação, mantenha presença e importador desligados. Use exclusivamente o app de teste e a loja Restaurante, nunca Mercado. Confira um único vínculo ativo de teste, manual, com Order, Events, Merchant e o módulo específico autorizados. A rotina de onboarding comercial não concede esses escopos adicionais. O backend confere o aplicativo, o ambiente e o par configurado antes de consultar o iFood, antes de cada chamada externa e ao retornar. Nunca habilite o piloto para exibir botões.

1. Confira a disponibilidade em Canais. O status do iFood é independente do cardápio próprio. Para editar a semana, compare com a última leitura, preserve os dias não editados e confira por GET. A escrita de horários e pausas só tem prova HTTP simulada. Não há comando de alteração publicado.
2. Em Integrações, procure iFood e abra Produtos. A fila local exige a unidade ativa, Events e Order. Prévia remota adicional exige Catalog. Na bancada, o GET de `/catalog/v2.0/merchants/{merchantId}/catalogs/{catalogId}/categories?includeItems=true` devolveu três categorias e seis itens. Revisar o ID do item contra pedido de teste, sem substituir por productId. Selecione apenas novos elegíveis. Aplicar repete a leitura e recusa revisão vencida com 409. Confirme rascunhos pausados, sem impressão, sem valor inventado, e releia. Confira manualmente imagens, promoções, turnos, modificadores e combinações. A prévia de preço/status por contexto não envia PATCH.
3. Em Sincronização, consulte avaliações e indicadores de ontem em separado. A sugestão de resposta não é enviada. A amostra Analytics em homologação não representa vendas da loja. Compare a DRE com vendas do mesmo período por competência. Não trate taxas de entrega como comissão ou pré-pago como dinheiro do caixa.
4. Financial v3 exige chamado próprio. Na simulação com `x-request-homologation: true`, Sales e Financial Events divergiram no período, Settlements na unidade. Repetir com resposta que corresponda ao escopo antes de conciliar. Não alterar o escopo para aceitar a amostra. O serviço de cotação Shipping não contrata entrega. O teste distante retornou 400 e o destino próximo ao restaurante sintético retornou 200.
5. Mantenha o integrador atual. A leitura do Portal do Parceiro não prova o vínculo local. Para interromper a bancada, encerre os processos, descarte apenas o banco sintético, remova a configuração efêmera e confira que não há trabalhador de pedidos ativo. Para reverter o código publicado futuramente, reverta a PR pela via protegida. Não reverta eventos já confirmados ou exclua produtos com histórico.

### Dois sinais independentes e alerta em destino operacional externo

No laboratório, execute `python -m scripts.ifood_recovery_maintenance` com `--restaurant-id`, `--merchant-id` e `--state-file` do mesmo par em todos os comandos. Agende `run --enable-purge` a cada 60 s, `check --heartbeat-file <monitor> --max-age-seconds 120` a cada 60 s e `watchdog --heartbeat-file <monitor> --max-age-seconds 120` a cada 10 s em processos independentes. Os caminhos do estado, da trava e do monitor devem ser distintos. Não renove a conclusão ao reler o arquivo. Só conte `execution_completed` com novo instante de conclusão. Os estados `execution_running` e `execution_already_running` podem retornar zero.

Para entrega a um destino operacional externo independente (sem segredos em argumentos de CLI ou logs), configure no ambiente do `watchdog`:
- `KOMA_IFOOD_ALERT_WEBHOOK_URL`: endpoint `http://` ou `https://` do receptor operacional independente (sem credenciais embutidas na URL).
- `KOMA_IFOOD_ALERT_WEBHOOK_SECRET` (opcional, recomendado): segredo compartilhado para assinatura `HMAC-SHA256` nos headers `X-Koma-Alert-Timestamp` e `X-Koma-Alert-Signature` (`sha256=<hex>` sobre `<timestamp>.<body>`).
- `KOMA_IFOOD_ALERT_TIMEOUT_SECONDS` (padrão `5.0`, faixa `0.5`–`30.0`), `KOMA_IFOOD_ALERT_MAX_ATTEMPTS` (padrão `3`, faixa `1`–`5`) e `KOMA_IFOOD_ALERT_RETRY_BACKOFF_SECONDS` (padrão `0.5`, faixa `0.0`–`5.0`).
- `--send-heartbeat` ou `KOMA_IFOOD_ALERT_HEARTBEAT=1`: envia `event="ifood_recovery_watchdog_heartbeat"` quando `status="watchdog_current"` para que o destino externo detecte também a parada do próprio coletor.

O payload enviado é estritamente sanitizado (`version`, `event`, `status`, `alerts`, `scope`, `max_age_seconds`, `checked_at`, `collector_id`), sem PII, sem payload de pedido e sem credenciais. Os códigos de saída do CLI são: `0` (saudável e entrega OK), `1` (alerta operacional ou configuração inválida com entrega OK/sem webhook) e `2` (falha na entrega ao destino externo após retries).

Interrompa uma rotina por vez. Na prova em PG17 com importador desligado, dois ciclos de 60 s removeram uma fixture e depois zero. O receptor UDP local recebeu `completion_missing` em 119,375 s e `monitor_missing` em 124,017 s; em teste automatizado com receptor HTTP independente em processo separado, o webhook comprovou entrega assinada de `completion_missing`, `monitor_missing`, heartbeat do coletor, retry `503 -> 200` e falha segura com saída `2` quando o destino está indisponível. No ambiente alvo confirme ambos em até 180 s e monitore o próprio coletor pelo heartbeat externo. Não anexar volume à API nem usar um cron de cinco minutos como substituto.

## Checklist de ativação controlada e coordenação com BeeFood

> **Estado:** piloto preparado e **desligado**. Não executar pedido real, presença ou aceite comercial sem autorização explícita do responsável.

### Pré-requisitos obrigatórios (todos verdes antes de ligar)
1. **Credenciais no cofre:** `KOMA_IFOOD_CLIENT_ID` e `KOMA_IFOOD_CLIENT_SECRET` comerciais exclusivamente no gerenciador de segredos do backend (nunca segredo de teste).
2. **SHA e checks:** commit publicado em produção verificado e CI verde; `KOMA_IFOOD_DETAIL_RECOVERY_VERIFIED=1` somente após evidência registrada da rotina de expurgo + alerta externo no ambiente alvo.
3. **Vínculo e catálogo:** exatamente 1 `MarketplaceMerchantBinding` ativo de `production`, `auto_accept=False`, módulos `events=True` e `order=True`, tenant elegível (nunca IDs `1` ou `6`), e de-para de produtos/adicionais conferido sem pendências bloqueantes.
4. **Pré-voo somente leitura:** `python -m scripts.check_ifood_pilot --restaurant-id <ID> --merchant-id <UUID>` retorna zero bloqueios.
5. **Consumidor único:** confirmar que não existe outro poller ativo para o mesmo `merchant_id` e que a `IntegrationOutbox` opera no mesmo escopo autorizado.

### Coordenação com BeeFood / integrador atual
1. **Não desligar o integrador atual (BeeFood) para testar.** Manter a operação existente ativa durante toda a janela assistida.
2. **Regra única de aceite:** combinar previamente com o responsável da loja quem confirma cada pedido (aceite manual no KÔMA vs BeeFood/Gestor de Pedidos). Em caso de confirmação externa no Gestor/BeeFood, o KÔMA reconcilia a comanda pelo evento oficial sem duplicar confirmação.
3. **Critério de parada imediata:** qualquer duplicidade de comanda, falha de impressão após aceite, divergência de pagamento/troco, erro 401/403/429 recorrente ou falha no alerta externo de expurgo aciona o rollback imediatamente.

### Ativação assistida (turno controlado)
1. Subir primeiro o expurgo + monitor + watchdog com `KOMA_IFOOD_ALERT_WEBHOOK_URL` e confirmar recebimento do heartbeat no destino externo.
2. Ativar somente o par autorizado (`KOMA_IFOOD_PILOT_ENABLED=1`, `KOMA_IFOOD_PILOT_RESTAURANT_ID`, `KOMA_IFOOD_PILOT_MERCHANT_ID`, `KOMA_IFOOD_PILOT_ENVIRONMENT=production`) sem presença até validar o primeiro ciclo de leitura; habilitar `KOMA_IFOOD_PILOT_PRESENCE=1` somente na janela acordada.
3. Executar `python -m scripts.run_ifood_pilot --catalogo-do-piloto --lock-file <caminho-local-privado> --cycles <N>` (mínimo 30 s entre ciclos) acompanhando Caixa/Kanban, KDS, impressão (`PrintJob` apenas após aceite) e revisão de pagamentos (`payment_needs_review`).

## Procedimento de rollback testável

Executar na ordem exata sempre que houver critério de parada ou encerramento do turno assistido:

1. **Parar ingestão e presença:** encerrar o processo `run_ifood_pilot`, remover `KOMA_IFOOD_PILOT_PRESENCE` e remover `KOMA_IFOOD_PILOT_ENABLED` do ambiente.
2. **Confirmar ausência de consumidores:** verificar que nenhum processo `run_ifood_pilot` segura o lock local ou advisory lock PostgreSQL do `merchant_id`, e que o worker da `IntegrationOutbox` não possui comandos pendentes em voo para o par.
3. **Desconectar vínculo da loja piloto:** em `Configurações → Integrações → iFood → Desconectar loja` (inativa apenas o `MarketplaceMerchantBinding` da loja piloto e invalida recuperações cifradas pendentes desse par). **Nunca** apagar `ifood_inbox_events`, `integration_outbox`, `external_order_references` ou `comandas`.
4. **Conciliar pedidos em voo:** conferir no Portal do Parceiro / Gestor de Pedidos e no BeeFood qualquer pedido já recebido ou com comando em `needs_reconciliation`, concluindo o atendimento pelo fluxo anterior da loja.
5. **Manter expurgo até zerar janela:** manter `ifood_recovery_maintenance run --enable-purge` rodando por pelo menos mais um ciclo após 8 minutos para confirmar `expired_projections=0` antes de desativar os agendamentos do piloto.
6. **Validação pós-rollback:** rodar `python -m scripts.check_ifood_pilot --restaurant-id <ID> --merchant-id <UUID>` e confirmar `pilot_not_enabled` / vínculo inativo, sem impacto nos demais tenants.
