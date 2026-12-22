# Piloto pós-homologação iFood Food

Consulte o [estado vigente do B7](../GUIA_VIVO_EVOLUCAO_KOMA_B0_B13.md#b7--integrações-oficiais-com-marketplaces-foco-principal-ifood) para saber se o piloto está liberado. Este documento descreve o procedimento, não autoriza ativação nem concede acesso a lojas reais.

## Antes de liberar

1. Revogar/substituir qualquer segredo exposto antes de uso. Inserir o novo em um gerenciador de segredos do backend autorizado, não em chat, PR, argumentos do comando, arquivo de catálogo ou log. Não mudar o acesso de lojas que não fazem parte do piloto.
2. No aplicativo centralizado, usar a aba Permissões do iFood, selecionar uma única loja piloto e só solicitar com autorização do responsável. A loja aprova no Portal do Parceiro. Obter novo token depois do aceite. IDs internos 1 e 6 não são aceitos pelo piloto.
3. Confirmar autorização Events/Order no portal e vínculo persistido ativo para o par exato loja iFood/tenant KÔMA. O piloto exige aceite manual. Validar de-para de produto, adicional e customização com dados permitidos antes de receber pedidos. Não casar apenas por nome. Se a loja já tiver um integrador ativo, mantenha o atendimento atual e combine, com o responsável, quem confirma cada pedido e qual é o caminho de volta. Não desligue o integrador existente para testar. Revisar um pedido com taxa de serviço e outro agendado; DINE_IN e pagamentos mistos incompatíveis ficam fora.
4. Conferir revisão/CI e SHA real da implantação antes de ativar. Só executar após autorização. Além do lock local do launcher, o runner exige uma transação PostgreSQL com lock exclusivo por merchant, em conexão dedicada. Todos os consumidores precisam usar o mesmo banco; se perder o lock, o runner para. Não iniciar dois pollers para o mesmo merchant. O worker atual de outbox precisa receber o mesmo escopo autorizado para enviar confirmações.

## Pré-voo técnico (sem ativar)

- Rode `python -m scripts.check_ifood_pilot --restaurant-id <ID> --merchant-id <UUID>` em ambiente autorizado: consulta somente leitura, sem OAuth, presença, polling, ACK ou alteração do vínculo. O JSON identifica bloqueios. Um token válido não comprova escopo de loja.
- Após o responsável aprovar a loja no Portal e o operador conferir merchant, Order e Events, o comando `scripts.verify_ifood_grant` com o par exato pode validar OAuth mantendo o piloto desligado. O modo com `--confirm-portal-order-events <revisão>` grava o vínculo: exige autorização específica e não deve ser chamado como teste. Credenciais comerciais e chaves de configuração ficam no cofre do backend, fora de logs e scripts de exemplo.
- A recuperação usa o detalhe temporário cifrado no banco, isolado por tenant/merchant, com janela de leitura de 8 min e marcador sem payload para evitar uma segunda consulta indevida. Com o runner parado, o comando independente `python -m scripts.purge_ifood_recovery --restaurant-id <ID> --merchant-id <UUID>` limpa apenas a coluna cifrada vencida e preserva o marcador. Não faz OAuth, polling, ACK ou presença e não exige que o vínculo ainda esteja ativo. Use a role PostgreSQL de runtime e o par exato autorizado; o resultado registra somente o total removido. Antes do turno externo, provar a execução periódica fora do runner e o alerta de falha, inclusive após desligar o piloto enquanto houver registros a expirar. O prazo de leitura de 8 min não equivale ao instante da limpeza no banco, nem à eliminação de backups históricos. Não marcar `KOMA_IFOOD_DETAIL_RECOVERY_VERIFIED` sem prova oficial da recuperação. Não reutilizar #3012 para essa prova.

## Prova da rotina de expurgo

Em 21/12/2026 às 22h35 BRT, um timer temporário do sistema disparou o comando de expurgo com importador e presença desligados. Usou PostgreSQL 17 isolado no loopback, RLS forçada, papel de runtime sem superusuário ou BYPASSRLS, e dados exclusivamente sintéticos. A primeira execução limpou uma projeção vencida; a segunda limpou zero. O marcador continuou presente, e as projeções de outro estabelecimento, outro merchant e ainda não vencida mantiveram seu conteúdo. Na terceira execução, uma falha de conexão deliberada retornou código 1 e gerou sinal no journal local. O rastreio mostrou apenas conexões locais, e o timer e suas fixtures foram retirados. A suíte focal de recuperação também passou: 12 casos em PostgreSQL 17.

Para repetir no ambiente alvo, configure a rotina fora do importador, com o par exato e credencial de runtime, e capture dois disparos consecutivos com o importador desligado. Registre última execução bem-sucedida, idade da projeção vencida mais antiga ainda presente e o sinal quando a tarefa falhar **ou deixar de executar**. O cron executado, o alerta recebido e o tempo observado precisam de evidência separada. O ensaio local não prova a cadência, o alerta do ambiente alvo, a remoção de backups ou a recuperação no sandbox oficial do iFood.

## Registro e monitor independente do expurgo

O comando `python -m scripts.ifood_recovery_maintenance run --enable-purge --restaurant-id <ID> --merchant-id <UUID> --state-file <arquivo-local>` executa o mesmo expurgador e registra início e resultado. Sem `--enable-purge`, não executa. O piloto e a presença continuam independentes e não são ativados pelo comando. Uma segunda invocação simultânea preserva o registro do processo original.

Agende esse comando somente no ambiente e no par de loja autorizados, fora do processo importador. Em um agendamento independente, execute `python -m scripts.ifood_recovery_maintenance check --restaurant-id <ID> --merchant-id <UUID> --state-file <mesmo-arquivo> --max-age-seconds 180`. Uma cadência de expurgo de 60 segundos e um monitor a cada 60 segundos com janela de 180 segundos toleram dois intervalos; configure o coletor local para tratar a saída não zero e o JSON como sinal de alerta. O monitor não executa o expurgo nem consulta o banco ou o iFood.

Os resultados distinguem `execution_completed`, `execution_failed`, `execution_missing` e `execution_incomplete` (processo iniciado sem conclusão dentro da janela). `execution_running` indica apenas execução em curso, não sucesso. Um monitor que não executou também não produz um alerta: sua própria cadência precisa ser acompanhada pelo mecanismo operacional do host.

O arquivo é substituído atomicamente e contém só escopo e horários/resultados, sem credenciais ou conteúdo do pedido. Seu diretório precisa existir em armazenamento persistente do host/volume e deve ser exclusivo do par loja/merchant. Não é um heartbeat no banco e não sobrevive à perda do volume. Não instalar timers, crons ou notificações em produção apenas por adicionar estes comandos ao repositório.

## Controles

- Estado padrão: `KOMA_IFOOD_PILOT_ENABLED` ausente, sem polling espontâneo e sem mutações do piloto no iFood.
- Após aprovação específica: `KOMA_IFOOD_PILOT_ENABLED=1`, `KOMA_IFOOD_PILOT_RESTAURANT_ID`, `KOMA_IFOOD_PILOT_MERCHANT_ID`, além das credenciais privadas no backend. `KOMA_IFOOD_PILOT_PRESENCE=1` sinaliza a **única** loja; não ativar presença num diagnóstico. O polling/ACK em si também deixa de ser somente leitura.
- Entrypoint interno: `python -m scripts.run_ifood_pilot --catalog <arquivo-validado> --lock-file <caminho-local-privado> --cycles 1` a partir de `backend/`. De 1 a 60 ciclos, em execução supervisionada, mínimo de 30 segundos entre inícios. Resposta de erro/429 encerra o processo; respeitar Retry-After antes de voltar e não repetir mutações de resultado desconhecido.
- O arquivo de catálogo usa `restaurant_id`, `merchant_id` e `links` no formato `{ "path": ["<UUID produto>", "<UUID adicional opcional>"], "local_id": "<ID autorizado KÔMA>" }`. Nunca incluir chaves nem dados de consumidores.
- Outbox existente faz o claim antes do envio; só reivindica o transporte oficial para referência iFood do par configurado. Eventos locais comuns seguem a rota anterior. Cancelamento explícito fora do piloto falha fechado. Revogar vínculo interrompe novos comandos do provedor; chamadas já em voo exigem conciliação manual.
- Após resposta ambígua a uma mutação, a outbox consulta apenas o pedido da loja autorizada e não repete o POST. Se a API não confirmar o estado esperado, a pendência continua até um evento oficial ou uma consulta conclusiva. Não acione reenvio manual enquanto houver incerteza.
- Confirme ACK após persistência, não confunda ACK com pedido aceito. No sandbox, se houver controle disponível, confirme um pedido novo pelo Gestor de Pedidos: o KÔMA deve reconciliar a mesma comanda sem emitir outra confirmação. Só o evento oficial confirma a transição após HTTP 202. Inspecione tempo de importação, deduplicação, backlog, rejeições, formas de entrega e eventos de conclusão/cancelamento. O total da venda e a taxa do iFood são distintos no Caixa.

## Interromper e reconciliar

Parar o worker, retirar o opt-in e inativar apenas o vínculo autorizado conforme procedimento operacional. Não apagar inbox, outbox ou pedidos. Conciliar requisições em voo e voltar ao fluxo oficial no Portal do Parceiro caso necessário. Só retomar com chave válida, vínculo conferido, fila reconciliada e horário acordado.

Referências: [Autenticação centralizada](https://developer.ifood.com.br/en-US/docs/food/guides/modules/authentication/centralized), [Permissão da loja](https://developer.ifood.com.br/en-US/docs/getting-started/first-steps/request-access) e [contratos do KÔMA](contratos-ifood.md).


### Vínculos pelo painel: bancada e opção explícita do piloto

- Salvar dados da loja no KÔMA registra uma intenção inativa. A confirmação e as capacidades pertencem ao fluxo autorizado no iFood; editar o nome local não transfere nem amplia acesso.
- O runner supervisionado aceita `--catalogo-da-bancada` no lugar do catálogo em arquivo. Esse modo exige vínculo de teste já confirmado e pedidos marcados pelo provedor como teste; não é a configuração do piloto comercial. Quando falta um vínculo, a pendência é persistida sem criar comanda. Ao resolver o item, o pedido pode voltar ao processamento. Nesse ensaio, a retomada após intervenção consulta novamente o detalhe; o replay normal de um evento concluído não consulta nem recria a comanda. A política de recuperação de detalhes antes do piloto externo ainda precisa de validação com o contrato oficial.
- A opção `--catalogo-do-piloto` lê vínculos locais persistidos em vez de um arquivo. Exige a mesma ativação explícita, um único par exato de restaurante/merchant com vínculo ativo de produção autorizado para Events e Order, e aceite manual. Rejeita pedidos marcados como teste; o modo de bancada continua exclusivo a pedidos de teste. Nenhum dos modos concede o módulo Catalog.
- Vincule o item no painel da mesma loja para rearmar o evento pelo fluxo existente. Um vínculo de outra loja não limpa nem rearma a pendência. A opção não converte eventos antigos deixados em revisão pelo modo de arquivo: reconcilie casos preexistentes pelo procedimento operacional antes de retomar. Preserve a validação do contrato de recuperação de detalhe antes de qualquer execução real.
- Não promova a bancada a produção: pagamentos mistos continuam bloqueados no tradutor, enquanto formas desconhecidas ou vínculos inativos entram sinalizados para revisão no Caixa (`payment_needs_review`). A classificação de recebimentos foi conectada e provada ponta a ponta em QA local; falta a prova ao vivo na API oficial para o fluxo completo do piloto. Nem a fila de vínculos nem os testes simulados concedem o módulo Catalog ou autorização para loja real.

[Acompanhe a tasklist até a operação](tasklist-operacao-ifood.md).
