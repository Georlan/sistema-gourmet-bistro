# Saída 07 | Dependências finais

Referência `0334ad32`. Não foram repetidos os 14 HF anteriormente aprovados; o reteste de HF22 elevou o total para **15/28 em bancada**. Os bloqueios de campo e RT02–RT05 continuam separados, e a Etapa 6 não está liberada.

- **HF04/HF23:** agendamento único das 23h45 de Fortaleza preservado. Bancada local acessível, API `df46f348fb18`, PostgreSQL 17 com RLS e papel de runtime sem superusuário/bypass, fixture sintética verificada sem contas abertas nem agentes de impressão ativos. A prova da virada e a conferência humana ainda não ocorreram nesta saída.
- **HF15/HF16/HF22:** PWA QA instalada como WebAPK real no Galaxy, origem local isolada, modo `standalone` confirmado. Corrigiu-se exclusivamente o servidor QA: o manifesto protegido precisava do atributo `crossorigin="use-credentials"`. Sem ele, o CDP chegava a listar o link sem ter recebido o manifesto, e o menu de instalação estava desabilitado. Com o manifesto lido, a instalação e o lançamento em WebAPK passaram. Nenhum Android operacional ou código publicado foi modificado. Na PWA, teclado nativo, busca, categoria e rolagem, retorno a Todos e abertura da sacola pela barra foram observados. No ensaio de segundo plano, reabrir via Intent substituiu o alvo do depurador; isso não prova regressão do produto nem retomada real. Continuam pendentes o retorno após bloqueio de tela, o uso humano com uma mão e a rede móvel na PWA. O reteste abaixo comprova a retomada pelos apps recentes sem bloquear a tela.
- **HF20:** o comprovante sintético continua conciliado em R$280,00, diferença zero. As filas CUPS configuradas não comprovam disponibilidade física; não havia impressora USB identificada e o Bluetooth de bancada estava desligado. Na retomada, a KA-1445 foi identificada pela configuração do pacote isolado e pela evidência anterior de 58 mm. Um único envio Bluetooth direto do comprovante de QA foi aceito pelo socket, sem spooler, retry ou fila operacional. Nesta etapa, o transporte sozinho não confirmava a impressão. A conferência física posterior está abaixo.
- **HF27:** Railway já oferece latência HTTP agregada por rota no proxy. Foi possível ler p95 por janela de `GET /produtos/catalogo`, com amostragem pequena demais para inferir p95 diário, capacidade ou perfil do PDV. Falta correlacionar essas janelas com ocupação/espera do pool da aplicação e RTT API→banco. O readiness atual soma a obtenção da conexão à sonda; o MCP de diagnóstico continua sem acesso. PostHog é amostragem de sinais, não histograma. Nenhuma carga ou configuração de produção foi alterada.
- **Demais equipamentos:** somente o Galaxy foi confirmado. Sem Windows de bancada, iPhone, segundo Android, impressora 80 mm, agente adicional ou SmartPOS confirmado. Sem cobrança ou estorno real.

## Reteste focal HF22 — Galaxy instalado

A PWA saiu para a tela inicial do Android; o WebSocket foi encerrado e temporariamente impedido de conectar. Outro terminal criou um lançamento sintético. Depois de 25,7 s em segundo plano, o retorno pelos apps recentes preservou o mesmo documento. O KDS mostrou o item novo enquanto o WebSocket ainda estava bloqueado, confirmando a recuperação por HTTP. Após liberar o socket, ele reconectou sem recarga; a API registrou uma única linha do pedido. Aprovação funcional de bancada, com PG17/RLS isolado sobre USB. Não confirma retomada após bloqueio de tela, ergonomia humana ou rede móvel (HF15/HF16).

## Confirmação física de HF15 e HF20 — 06/12

O operador confirmou que conseguiu usar a PWA de QA com uma mão. A confirmação complementa os ensaios instrumentados no Galaxy real de barra da sacola, teclado, categorias, retorno ao catálogo e rolagem. O bloqueio da tela e a rede móvel continuam distintos, em HF16.

A foto privada da via de fechamento de QA mostra os valores esperados e declarados legíveis: R$ 180,00 em dinheiro, R$ 80,00 em cartões, R$ 20,00 em Pix e R$ 280,00 de total; diferenças por modalidade e total de R$ 0,00. Os valores coincidem com o comprovante digital conciliado em bancada. A via foi enviada uma vez, sem reimpressão e sem nova operação financeira. Foto mantida fora do repositório.

Com HF15 e HF20, a matriz chega a **17/28 em bancada**. A virada HF04/HF23 segue sem resultado nesta rodada. Instalação oficial da impressora, Windows, 80 mm e agentes simultâneos não foram homologados por esta evidência.

Ações remanescentes estão na [matriz](MATRIZ-HF01-HF28.md). A origem de QA não substitui a instalação produtiva.
