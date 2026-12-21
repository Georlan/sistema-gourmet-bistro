# Piloto pós-homologação iFood Food

Consulte o [estado vigente do B7](../GUIA_VIVO_EVOLUCAO_KOMA_B0_B13.md#b7--integrações-oficiais-com-marketplaces-foco-principal-ifood) para saber se o piloto está liberado. Este documento descreve o procedimento, não autoriza ativação nem concede acesso a lojas reais.

## Antes de liberar

1. Revogar/substituir qualquer segredo exposto antes de uso. Inserir o novo em um gerenciador de segredos do backend autorizado, não em chat, PR, argumentos do comando, arquivo de catálogo ou log. Não mudar o acesso de lojas que não fazem parte do piloto.
2. No aplicativo centralizado, usar a aba Permissões do iFood, selecionar uma única loja piloto e só solicitar com autorização do responsável. A loja aprova no Portal do Parceiro. Obter novo token depois do aceite. IDs internos 1 e 6 não são aceitos pelo piloto.
3. Confirmar autorização Events/Order no portal e vínculo persistido ativo para o par exato loja iFood/tenant KÔMA. O piloto exige aceite manual. Validar de-para de produto, adicional e customização com dados permitidos antes de receber pedidos. Não casar apenas por nome. Revisar um pedido com taxa de serviço e outro agendado; DINE_IN e pagamentos mistos incompatíveis ficam fora.
4. Conferir revisão/CI e SHA real da implantação antes de ativar. Ajustar worker singleton só após autorização; o lock do launcher é **local** e não coordena réplicas ou hosts. Não iniciar dois pollers para o mesmo merchant. O worker atual de outbox precisa receber o mesmo escopo autorizado para enviar confirmações.

## Controles

- Estado padrão: `KOMA_IFOOD_PILOT_ENABLED` ausente, sem polling espontâneo e sem mutações do piloto no iFood.
- Após aprovação específica: `KOMA_IFOOD_PILOT_ENABLED=1`, `KOMA_IFOOD_PILOT_RESTAURANT_ID`, `KOMA_IFOOD_PILOT_MERCHANT_ID`, além das credenciais privadas no backend. `KOMA_IFOOD_PILOT_PRESENCE=1` sinaliza a **única** loja; não ativar presença num diagnóstico. O polling/ACK em si também deixa de ser somente leitura.
- Entrypoint interno: `python -m scripts.run_ifood_pilot --catalog <arquivo-validado> --lock-file <caminho-local-privado> --cycles 1` a partir de `backend/`. De 1 a 60 ciclos, em execução supervisionada, mínimo de 30 segundos entre inícios. Resposta de erro/429 encerra o processo; respeitar Retry-After antes de voltar e não repetir mutações de resultado desconhecido.
- O arquivo de catálogo usa `restaurant_id`, `merchant_id` e `links` no formato `{ "path": ["<UUID produto>", "<UUID adicional opcional>"], "local_id": "<ID autorizado KÔMA>" }`. Nunca incluir chaves nem dados de consumidores.
- Outbox existente faz o claim antes do envio; só reivindica o transporte oficial para referência iFood do par configurado. Eventos locais comuns seguem a rota anterior. Cancelamento explícito fora do piloto falha fechado. Revogar vínculo interrompe novos comandos do provedor; chamadas já em voo exigem conciliação manual.
- Após resposta ambígua a uma mutação, a outbox consulta apenas o pedido da loja autorizada e não repete o POST. Se a API não confirmar o estado esperado, a pendência continua até um evento oficial ou uma consulta conclusiva. Não acione reenvio manual enquanto houver incerteza.
- Confirme ACK após persistência, não confunda ACK com pedido aceito. Inspecione tempo de importação, deduplicação, backlog, rejeições, formas de entrega e eventos de conclusão/cancelamento. O total da venda e a taxa do iFood são distintos no Caixa.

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
