# Disponibilidade do cardápio online

Decisão de produto de 30/09/2026: horários cadastrados são informativos e
continuam disponíveis para consulta. O catálogo permanece consultável com
caixa fechado. Novos pedidos imediatos exigem turno de caixa aberto no
restaurante; horário ausente, fechado ou override Forçado Aberto não substituem
essa exigência. Pausa operacional, fechamento manual e restrições de modalidade
continuam aplicáveis.

Exceção controlada para pedidos agendados (`is_scheduled=True`): com o caixa
fechado, o servidor aceita novos agendamentos somente quando a capability
`scheduled_orders` está ativa e o horário escolhido está dentro de
`horarios_funcionamento`. Preparação provisória, fechamento manual (`Forçado Fechado`),
pausa operacional efetiva no horário agendado (incluindo pausa indefinida) e
restrições de modalidade continuam bloqueando. Pagamento online permanece
bloqueado para agendamentos nesta versão, e a impressão só é disparada quando
houver turno de caixa aberto. O cardápio público expõe `aceitando_agendamentos`
separado de `aceitando_pedidos`.

O servidor valida o turno persistido antes de aceitar novos pedidos. Abrir ou
fechar caixa publica `store_status_changed` sem dados financeiros, limitado ao
tenant; o cardápio busca novamente a disponibilidade. Reconexão e retorno à aba
também atualizam o estado. Ausência de disponibilidade confirmada pelo servidor
não libera pedidos no cliente. Replays idempotentes preservam o contrato existente.
