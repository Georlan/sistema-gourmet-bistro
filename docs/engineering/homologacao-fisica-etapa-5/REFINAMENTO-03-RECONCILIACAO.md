# Refinamento 03 — reconciliação do cancelamento

06/12/2026. Base funcional: confirmação do KÔMA do PR #1732 (`0abe8bb3f3f318c08719c884ea50f2c408b3c808`).

## Causa e correção

O comando já aguardava o servidor e buscava a projeção completa. O evento `tables_updated` da mesma transação disparava outra busca, inclusive se chegasse antes do ACK. A API passa a aceitar um `client_request_id` opcional, limitado a 128 caracteres, e o ecoa no evento posterior ao commit com o ID da Comanda. Esse identificador é correlação; não substitui a idempotência ou autorização existentes.

O comando registra sua origem antes de enviar. O consumidor deixa a reconciliação dos pedidos desse evento específico com o comando. Eventos de outros operadores e eventos antigos continuam atualizando os pedidos. Mesas, resumo e pagamentos conservam seus caminhos de atualização. A memória de origens é limitada a 128 entradas, sem novo timer ou polling; descartar uma entrada antiga apenas permite uma leitura extra. Não sobrescreve uma atualização de pedidos já pendente de outra ação. Erro ou resultado HTTP incerto conserva a reconciliação de segurança.

Nenhuma guarda de pagamento, último item, tenant, permissão, estoque, auditoria ou idempotência foi removida. Clientes antigos podem enviar corpo vazio; servidor antigo pode ignorar o corpo novo e manter seu evento genérico, com leitura redundante segura.

## Evidência física

PostgreSQL 17 local isolado, tenant sintético 2001. Mesmo Galaxy A17 5G USB e operadores persistidos Garçom/Cozinha distintos. Duas mesas equivalentes com 31 itens cada; 30 cancelamentos por condição deixam um item ativo. Build anterior e corrigido usam confirmação própria. Nenhum consumidor físico da fila ativado.

- Antes: 30/30 comandos confirmados, 60 GETs completos, 88 leituras de família.
- Depois: 30/30 comandos confirmados, 30 GETs completos, 60 leituras de família.
- KDS desktop refletiu cada um dos 60 cancelamentos; último item permaneceu protegido; zero janela nativa e zero impressão física.

São contagens medidas. Latências coletadas são exploratórias: parte da execução coincidiu com gates locais e catálogos são sintéticos. Não atribuir ao protocolo qualquer ganho causal de latência global. Instrumentação preserva envio, headers, DOM e próximo frame; consumo/JSON de respostas clonadas e CPU/commit React ainda não estão isolados. O timeout inicial de navegação ocorreu antes de qualquer ação, foi separado como falha de instrumentação e corrigido selecionando a aba QA em primeiro plano.

## Validação e pendências

Red: dois cenários de browser duplicaram a reconciliação e o teste de API não encontrou a correlação esperada. Green: 57 testes de autorização, gate completo com 92 testes backend e 104 E2E mobile/desktop, lint, unitários e build. Cobertura inclui evento próprio antes/depois do ACK, evento alheio, evento legado e evento concorrente que não pode ser apagado pela coalescência.

As leituras de família ainda se repetem e são o próximo alvo. Não se declara paridade de produção, aprovação de novo HF, RTT, LCP/INP, CPU React ou turno completo. RT02–RT05 preservados; Etapa 6 bloqueada.
