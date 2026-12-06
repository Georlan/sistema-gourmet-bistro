# KÔMA | Retomada da homologação física do PDV

**Estado: 11 HF aprovados no respectivo recorte de bancada, 17 pendentes/parciais. Etapa 6 não liberada.** A execução retomada fechou o cenário de queda do PDV e concluiu as verificações independentes que não exigiam equipamento ou dados móveis. Base congelada `df46f348` (Galaxy A17/Android 16/Chrome 158 e PostgreSQL 17 local com RLS). A [convergência de produção](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/47712049799) passou no mesmo SHA. Nenhuma escrita em produção/ID 6, transação real, reimpressão ou troca de APK.

| Recorte | O que foi verificado | Limite |
|---|---|---|
| HF05 / PR #1745 | Queda física de rádio anterior, zero pedido no erro, carrinho recuperado, Wi-Fi restaurado e a mesma intenção criou uma só conta (76). KDS e recebimento sintético de R$ 58,00, troco R$ 42,00. | Não valida rede móvel atual, perda do gateway nem latência de produção. |
| HF05 / falha pós-commit | O teste anterior injetou timeout depois do commit. Reenvio recuperou a mesma conta 77, com única baixa de estoque. Nesta retomada, um recebimento de teste de R$ 17,50 fechou a mesma conta, sem nova baixa de estoque. | Perda de resposta foi injetada; o recebimento complementar foi no Caixa desktop após preparar no KDS. Não reclassificar como queda de rádio. |
| HF02 / HF24 | Galaxy: 7 itens transferidos em uma chamada, 1 ficou na origem, valores e IDs preservados. Mesclagem física posterior preservou os 8 IDs sem recebimento. API isolada: lote distinto de 8, 24 SELECTs e 1 commit; replay 13 SELECTs, sem escrita nem commit. | Galaxy via USB: não comprova lote por Wi-Fi/LAN/celular. A contagem SQL é de outra tentativa, não do toque no Galaxy. |
| HF04 / HF23 | Turno sintético: diferença sem justificativa negada, 0 commits; fechamento conciliado com 12 SELECTs e 1 commit, duplicata negada; novo turno sem herdar vendas e tenant vizinho inalterado. | API e relógio de bancada. Não substitui jornada do operador cruzando 00h nem conciliação física. |
| HF26 | Galaxy, PDV com 320 produtos, CDP até primeiro produto visível: cache HTTP desabilitado, mediana 3,83 s (2,50–4,32; n=3); habilitado após aquecimento, mediana 2,28 s (2,23–5,39; n=3). Aproximadamente 9,5 mil nós DOM. Sem a aba auxiliar do piloto. | Amostra exploratória, sem atribuir ganho ao produto, sem p95 de campo ou diagnóstico causal de CPU/React. |
| HF14 / regressão focal | 38 E2E Chromium (mobile/desktop) passaram: novo obrigatório e preço alterado, rejeições de checkout, sacola preservada, revisão/replay, conflito de transferência e recebimento explícito. | Automatizado separado do Galaxy/RLS; não prova todas as variantes em aparelho. |

## Pendências que ainda determinam o fechamento
- Rede móvel estava indisponível, conforme confirmado pelo fundador. Ainda faltam retomada/PWA, condições representativas de rede e WS, e virada de turno real.
- Windows, Print oficial/58–80 mm, SmartPOS, iOS e confirmação de pagamento/estorno do provedor exigem seus equipamentos e condições próprios. Sem esses cenários não se declara homologação total.
- HF24 continua parcial para rede representativa. HF26 pede campanha maior e perfil causal antes de mexer no PDV. RT02–RT05 não foram adiantados.

Evidência selecionada em `aceitacao-final/`: `balcao-rede-integrado.json`, `timeout-apos-commit-77-recebimento.json`, `mesa-galaxy-lote7.json`, `mesa-galaxy-merge.json`, `transferencia-lote8-pg17.json`, `turnos-reconciliacao-sintetica.json`, `pdv320-galaxy-reteste-focal.json` e `regressao-focal-df46-retomada.log`. Nenhum arquivo de acesso, chave, cookie ou dump está no pacote.
