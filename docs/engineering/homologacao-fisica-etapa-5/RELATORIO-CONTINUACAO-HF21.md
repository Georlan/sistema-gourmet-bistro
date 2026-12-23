# Continuação da Etapa 5 — HF21 e verificações possíveis

Atualização: 2026-12-05T17:32:45-03:00.

**HF21 corrigido, validado no Galaxy e publicado no PR #1719.** Continuação em ambiente exclusivamente sintético/local: 6 IDs aprovados funcionalmente, 1 reprovado e 21 pendentes na matriz acumulada. A Etapa 5 continua aberta; a Etapa 6 não está liberada.

## HF21

[PR #1719](https://github.com/Georlan/sistema-gourmet-bistro/pull/1719), correção `7018589ab13d056ccef39ddea3319a0a17b4b4b6`, merge `83219dee68a8a38ec712604763532585098b3606`. A regra mobile global de 40 px sobrepunha o mínimo Tailwind. Classe própria no CSS do recebimento fixa mínimos 44×44, preservando o bloqueio durante processamento.

No Galaxy A17/Android 16/Chrome 158, 384×725 CSS px: antes 44×40 em ambos os temas; depois 44×44. Foco contido, Escape, devolução ao acionador e toque na região inferior passaram, sem escrita de pagamento. Regressão nova falhou antes no mobile e passou no desktop. Depois: TypeScript, 1.577 testes unitários, build e 46 cenários E2E aprovados; 12 skips condicionais previstos. Checks GitHub verdes no SHA final. Frontend 83219dee servido e smoke de produção GET/OPTIONS aprovado. Nenhuma validação autenticada em restaurante real.

O build local contém a base 4029320e mais o patch 7018589a. Foi compilado antes do commit com metadado de base 4029320e; esse rótulo não é usado como prova de publicação. A publicação foi verificada pelo SHA servido e smoke independentes. Evidências em `retomada-hf21/HF21-CORRECAO-E-VALIDACAO.md` e imagens antes/depois.

## Garçom, identidade e serviço

HF01: lançamento de dois itens 35/40 no Galaxy, com identidade persistida e conta sem recebimento. Piloto n 1: feedback223.5ms e confirmação visual 716.7ms, marcas `performance.now()` observadas na página. São comandos CDP com instrumentação, não toques humanos; sem percentil ou ganho causal.

HF02: transferência parcial de 40, total de 45 e mesclagem com destino contendo 50 passaram na UI. O item transferido permanece na família 103/sequência1, enquanto a conta de destino tem número próprio 104. Os IDs do lançamento e da identidade persistida foram preservados. Os registros mostram a localização atual separada da origem e da família. Os tempos antigos do helper incluem 500ms de espera artificial após a ação e não são apresentados como latência visual pura.

HF03: 30/30 cancelamentos no aparelho. HTTP mediano145.875ms; comando→mudança visual mediano703.900ms, p95 exploratório1450.110ms, IQR248.100ms. Depois: 30 itens cancelados, 1 ativo de R$ 35 em consumo, sem recebimento; último item bloqueado. Não comparar causalmente com as amostras antigas, pois ambiente e método diferem. Percentis lineares no índice(n−1)×p, n 30 exploratório.

HF06: lote de dois itens e serviços individuais foram executados no Galaxy, sem alterar preço ou gerar baixa. Preparo inicial dos fixtures foi feito pela API local, um lançamento por lote. Uma tentativa de misturar dois lançamentos recebeu 409 e não foi usada como falha de produto. O encadeamento completo em KDS e outro aparelho continua em HF18.

## Impressão e novo achado N01

App QA separado `br.com.koma.print.app.qa`, Core derivado de 4029320e/versão de código 1.4.2, KA-1445 de 58 mm. Backend HTTPS em loopback, com CA de laboratório confiada apenas pelo build de debug para `localhost`; a segurança do app operacional e do telefone não foi enfraquecida. O pacote operacional 1.1.0 foi preservado. Isso não homologa atualização nem assinatura do artefato oficial.

Vínculo pela API canônica, primeira via automática e reimpressão identificada passaram. Replay da mesma chave de reimpressão retornou o mesmo job. O fundador confirmou uma via correta em cada caso. Bloqueio manual por 128 s foi confirmado pelo keyguard; o pedido 101 imprimiu sem desbloqueio, também confirmado pelo fundador.

**N01/HF09: recuperação automática reprovada na indisponibilidade prolongada.** Com a impressora desligada, o pedido 102(A) atingiu 3 falhas e ficou `failed`. Ao religar, somente 103(B) saiu automaticamente. O fundador confirmou apenas 103. O fluxo oficial `retry-batch` reenfileirou o job original de 102, sem cópia; o fundador confirmou 102 uma vez e 103 sem repetição. Há recuperação assistida, não recuperação automática integral. [Issue #1720](https://github.com/Georlan/sistema-gourmet-bistro/issues/1720). Não alterar retries indiscriminadamente: entrega incerta e diário precisam permanecer protegidos.

Fila final e diário local corroboram 6 jobs `CONFIRMADO_BACKEND`. Cinco vias dos cenários principais tiveram confirmação física explícita: primeira via, reimpressão, tela bloqueada, A e B. A sexta via de produção foi gerada no fixture Delivery de HF19 e tem somente ACK digital; não recebe aprovação física por inferência.

## Caixa e continuidade

HF20: UI Android e ledger confirmaram 38,50 em dinheiro por item e38,50 de saldo em Pix manual, total 77 incluindo taxa 7. Selecionar Pix sozinho manteve o valor recebido anterior. Em outra conta, informar 100 em dinheiro exibiu troco 23; o ledger reconheceu 77, não 100. Três pagamentos simulados, sem gateway, cobrança ou dinheiro real. Comprovantes financeiros em papel continuam pendentes.

HF19: recebimentos locais prepararam Retirada paga 75 e Delivery pago 42. Requisições instrumentadas no Chrome físico retornaram 409 para fechamento prematuro, preservando saldo e conta aberta. Retirada pronta concluiu 200; Delivery pronto sem despacho permaneceu 409. Despacho e entrega completos continuam pendentes. A montagem e os recebimentos desses fixtures foram via API local; não foram apresentados como percurso UI completo.

HF05/HF16: retorno real de aba em 1755 ms, zero GET extra do catálogo; falha offline somente no alvo CDP preservou sacola e recuperou HTTP 200. Não mudou rádio, Wi-Fi ou dados móveis. Sem envio ou duplicação de pedido nessa campanha. Redes representativas e mutações sob perda real continuam pendentes.

## Segurança, limites e retomada

PostgreSQL 17 descartável sob RLS, runtime sem SUPERUSER/BYPASSRLS, tenants sintéticos 2001/2002. Fixtures e permissões locais foram preparados pelos endpoints oficiais; o cancelamento estava inicialmente bloqueado pela configuração QA e foi habilitado apenas nela. Nenhuma escrita, carga, pagamento, impressão ou alteração de configuração em restaurantes reais ou no ID 6.

Mantidos os IDs HF01–HF28 e RT01–RT05. RT02–RT05 não foram encerrados e nenhuma pontuação do Guia Vivo foi alterada. Permanecem, entre outros, atualização oficial, Windows, SmartPOS, iOS, Pix de gateway, vias financeiras, redes representativas, escala e virada real de turno. Falhas de selectors, origemAPI de fixtures, dependências antigas e processos temporários da ferramenta foram registradas como instrumentação, sem fabricar regressões de produto.

A sessão anterior foi preservada em `historico/sessao-1/`. Matriz e registro acumulativo apontam o estado mais recente. Métricas novas e brutas em `retomada-hf21/`, incorporadas aos CSV acumulados. Evidências de papel confirmadas neste chat estão documentadas em `CONFIRMACOES-FISICAS.md`.
