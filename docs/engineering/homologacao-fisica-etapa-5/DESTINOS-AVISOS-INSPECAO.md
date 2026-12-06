# Destinos de avisos — inspeção de código em06/12/2026

Fontes consultadas nesta rodada, sem equivaler a teste de todas as notificações físicas:

- `StaffPushNotifications`: `koma-open=orders` é consumido para abrir pedidos. Estado de permissão negada apresenta orientação para configurações do navegador; não há navegação programática a uma tela genérica nesse componente.
- `CashierOperatorDrawer`: avisos de som e conexão têm apresentação própria e retorno local; ajuda abre suporte. Não foi localizado um destino genérico nesses três handlers.
- `SupportCodeNotice`: “pedir ajuda” usa o widget de suporte com código; copiar só escreve o código na área de transferência quando acionado. Nenhuma dessas ações foi disparada na conta operacional.
- Android Print: tocar a notificação permanente abre `MainActivity`. Atalhos explícitos de Bluetooth e bateria usam telas do Android. O app QA não foi reativado para explorar esses destinos, pois o laboratório acumulou trabalhos sintéticos e a prioridade foi evitar novas impressões. Aplicativo operacional preservado.

Não se conclui ausência de outros destinos genéricos. O inventário completo de CTAs/destinos permanece pendente e deve registrar aviso, origem, destino e reteste antes/depois. A lista de38 chamadas nativas é uma frente distinta, com evidência própria. Não tratar telas de permissão do sistema como chamadas substituídas pela migração de `alert`/`confirm`.

## Destino exercitado no Galaxy

Foi aberta a URL QA local com `view=caixa&koma-open=orders`, partindo da sessão na área Estoque. O componente consumiu o parâmetro, abriu Vendas/Pedidos e não enviou escrita. Evidência em `notificacao-destino-pedidos.json` e captura correspondente. Esse ensaio valida o destino do handler, não a entrega do push pelo Android, permissões ou recebimento com app fechado.
