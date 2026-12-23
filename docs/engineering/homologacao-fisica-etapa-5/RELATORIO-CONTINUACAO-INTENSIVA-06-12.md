# Etapa5 — saída01: erros encontrados e correções

Atualização: 2026-12-06T11:44:14.110063-03:00. HEAD remoto consultado: `1ce1a0ac8931d5c08553578834a47924664e623a`.

## Correções concluídas

1. **HF09 / issue1720 — indisponibilidade Bluetooth prolongada.** Antes, um job sem transporte atingia três falhas e ficava abandonado. PR[1724](https://github.com/Georlan/sistema-gourmet-bistro/pull/1724), merge7aa2d3ad: jobs sem bytes são liberados íntegros, com espera15/30/60s; limite legado preservado. Escrita iniciada persiste ENVIO_INCERTO e bloqueia repetição/ACK falso. Regressão red/green,87 testes backend,23 Kotlin e checks aprovados. Fundador confirmou apenas108/109, uma via completa cada, no reteste controlado. No Android real, falha QA após256bytes reteve job na primeira falha; reinício+retry administrativo não chamaram o transporte novamente. Novo job de reimpressão explícita tem CONFIRMADO_BACKEND no diário; papel desse recorte ainda não confirmado.

2. **HF20 / issue1728 — mensagem errada com troco.** Saldo82/dinheiro100 mostrava troco18, mas botão dizia “Receber parcial · R$100”. Requisição/ledger receberam82 corretamente. PR[1729](https://github.com/Georlan/sistema-gourmet-bistro/pull/1729), merge1ce1a0ac, muda apenas o rótulo para saldo devido. Red em mobile/desktop, lint/unitários/build e46E2E aprovados,12 exclusões condicionais. Reteste Galaxy: saldo35/dinheiro100/troco65, botão “Receber saldo total · R$35”, envio e ledger35, conta fechada. Frontend1ce1a0ac publicado e smokeGET/OPTIONS aprovado; backend vigente0b5690f208f7 inclui trabalho de outro PR, não atribuído a esta correção. Issue1728 fechada.

O APK oficial1.4.3/code8 foi assinado no run47610690867, verificado e publicado; pin no PR[1726](https://github.com/Georlan/sistema-gourmet-bistro/pull/1726). [Download/release](https://github.com/Georlan/koma-print-distribution/releases/tag/print-android-8-7aa2d3ad3c51). O app operacional1.1.0 instalado permaneceu intacto; bancada usou pacote QA separado, sem homologar atualização oficial instalada.

## Ocorrências e limites

- **Saída tardia104, prioridade de investigaçãoP2:** fundador afirmou que saiu junto de105/106. Não aparece no diário novo nem em novo job desse teste; causa não determinada. Reteste limpo108/109 não repetiu104. Preservar a observação; não inventar causa nem chamar duplicação comprovada.
- Falhas de seletores, foco/viewport, expectativa de aceite manual e preview reconstruído com API incorreta foram problemas de instrumentação. Tentativas ficaram preservadas; não são defeitos do produto. Delivery tinha auto_accept=true no controle local.
- Duas questões agrupadas de conferência dos papéis107/110-A/110-B/111/112 e reimpressão parcial/completa continuam sem resposta específica; “várias impressões” não substitui conferência de conteúdo/contagem.
- Depois da interrupção, o USB foi reconfirmado para RXGL10881CE e o processo do pacote QA foi encerrado. Diário preservado. Serviços e túnel temporários já estavam parados; containerPG17 foi observado encerrado. O banco não foi reiniciado e sua integridade após a parada não foi presumida. Evidências capturadas antes da parada continuam disponíveis.

## Jornadas e métricas verificadas

- Mesa50: dois pedidos irmãos, Garçom Galaxy e Cozinha desktop com cargos próprios, preparo e serviço separados, taxa12 sobre120, recebimento132 e fechamento. ACK atrasado350ms e WS atrasado500ms em ensaios separados.
- Retirada107: Cardápio Galaxy, Caixa, KDS, dois movimentos de estoque somando0.5kg, pagamento75 e conclusão, sem nova baixa após pagar.
- Balcão111:12 complementos e observação longa; dois toques geraram um POST; preparo, recebimento56 e conclusão.
- Delivery112: Cardápio Galaxy, autoaceite, KDS, despacho para entregador sintético, pagamento82 com troco18 e conclusão.
- Navegações:30/30 por condição Wi-Fi/celular/USB; medianas do primeiro produto no DOM1769.1/2107.8/843.2ms. Cache HTTP da aba desativado; seis produtos; rádios verificados. Wi-Fi/celular usaram túnel de teste, não infraestrutura produtiva. PilotoLAN falhou e ficou separado das campanhas.
- Cancelamento:30/30 e último item protegido. HTTP mediano55.9ms; cabeçalhoPUT→DOM77.5ms; reconciliaçãoHTTP53.1ms; cabeçalhoGET→DOM23.2ms; DOM→próximo rAF12.7ms. Resíduo inclui parse/normalização/React/agendamento; CPU da interface não foi isolada. Não alegar ganho causal sobre a medição antiga.
- Janela HTTP nativa de aproximadamente121s:5 heartbeats e2 claims. Não mede todo tráfegoWS nem autonomia de bateria. Snapshot de bateria foi feito em cargaUSB; não é teste de consumo.

## Estado e próxima revisão

**10 IDs aprovados em bancada funcional:** HF01/HF02/HF03/HF06/HF09/HF17/HF18/HF19/HF21/HF28. **18 pendentes. Etapa6 não liberada. RT02–RT05 preservados.**

Próximo ciclo deve partir de um erro reproduzível, corrigir em PR focal, retestar no aparelho e emitir uma nova saída curta. Evitar novas impressões em lote; uma impressão somente quando necessária à hipótese. A nova orientação do fundador prioriza encontrar/resolver erros e receber saídas copiáveis para análise em outro chat.

Pontos úteis ao revisor: classificação antes/depois da primeira escrita; persistência do diário em retomadas e rollback; rótulo coerente com valor realmente creditado; dois GETs após cancelamento e separação de CPU/parse/React; confirmação física restante; limites de rede/dataset. Não repetir auditoria geral, não reexecutar testes em restaurantes reais e não inferir homologação de produção.
