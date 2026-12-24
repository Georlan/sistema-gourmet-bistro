# KÔMA: ciência aplicada à operação e à gestão (24/12/2026)

Direção de produto definida por Georlan a partir do relatório do Muse e da revisão visual. A apresentação é simples para o lojista; as métricas e decisões permanecem auditáveis. O documento não declara homologação, integração ou certificação IBCS/ISO.

## Fontes e aplicação

- [IBCS 2.0](https://www.ibcs.com/ibcs-version-2-0/) e [regras da IBCS](https://www.ibcs.com/standards/page/3/): notação consistente para cenários realizados, planejados, estimados e variâncias; percentual não aplicável quando base não permite interpretação. Aplicação: valores realizados sólidos, metas delimitadas, estimativas distintas. Cores de variância por impacto econômico, nunca semáforo de simples variação.
- [Stephen Few, Bullet Graph Design Specification](https://www.perceptualedge.com/images/Bullet_Graph_Specification.pdf): escala linear, medida principal, referência e faixas. Aplicação: barra de recebido observado, marcador de mediana e faixa histórica central, com texto explicativo. Faixa observada não é meta, previsão nem limite de controle.
- [Cleveland e McGill, 1984](https://doi.org/10.1080/01621459.1984.10478080): gráficos com comparações de posição e comprimento facilitam julgamento quantitativo. Aplicação: barras e eixos compartilhados; sem pizza, gauge, volume, efeitos decorativos ou animação de contagem.
- [Donald Wheeler, Individual Charts Done Right and Wrong](https://spcpress.com/pdf/DJW206.pdf) e [Rational Sampling](https://www.spcpress.com/pdf/DJW283.pdf): limites naturais de individuais = média ±2,66×média das amplitudes móveis, com contexto homogêneo. Aplicação: mesmo dia da semana e corte; 24 observações comparáveis como condição conservadora do KÔMA, não uma lei estatística universal. Não misturar dias fechados, períodos incompletos, alterações de jornada, promoções ou regimes. Não lançar alerta por queda vs ontem.
- [AHLEI, The Power of Menu Engineering](https://ahlei.servsafebrands.com/resources-overview/news-and-insights/the-power-of-menu-engineering-part-one): abordagem de Kasavana/Smith baseada em popularidade e margem de contribuição. No código da main, `backend/app/domain/menu_economics.py` e `MenuIntelligenceMatrix.tsx` já implementam triagem por categoria e cobertura de custos. Evoluir o existente, não reconstruir.

## Hoje: tático, primeira dobra

1. Agora: estado de turno e fila autoritativa; rupturas verificadas com ação. Sem ocorrência, não renderizar alerta. Não usar uma variação econômica ordinária como indicador crítico.
2. Hoje: recebido (pagamentos aprovados menos estornos por evento), contas/pedidos com recebimento e ticket do mesmo recorte. Até 8 ocorrências anteriores do mesmo dia da semana, no mesmo horário local, em duas consultas agregadas. Apenas dias com evidência de recebimentos aprovados entram na referência; um dia sem evidência pode estar fechado/não operante e não é imputado como zero. Mínimo de quatro: caso contrário, “Aprendendo seu ritmo”. Mediana e quartis inclusivos da amostra são estatística descritiva, não uma previsão. Não calcular variação percentual quando mediana ≤0.
3. Mês: calendário local, mês anterior até o mesmo corte (encurta para último dia disponível), meta mensal cadastrada, gráfico de valor/contas/ticket selecionável, sparkline quando existem 14 dias consecutivos. Meta diária não inventada dividindo meta do mês.
4. Origem e pagamento: mesma fonte de liquidez; distribuição por alocações e origem explícita. Quando origem não comprovada, etiquetar não identificada. Se houver parcela negativa ou líquido ≤0, não mostrar percentual enganoso. Abrir o período equivalente em Relatórios.
5. Primeira operação sem evidência de pedido real: etapa de ativação e links para cadastro, horário, recebimento e divulgação (divulgação não confirmada automaticamente).
6. Movimentos discretos: foco, seleção, expansão e feedback, sem efeitos contínuos nem atraso na operação. Respeitar redução de movimento.

## Relatórios: analítico

- B8 · DRE: o motor `b8_reports.py` já tem regime de competência e completude. Primeiro melhorar apresentação e comparação com período anterior comprovado. Só mostrar PL/FC se existirem meta, orçamento ou previsão persistidos no mesmo grão e escopo; não usar a meta mensal de recebimento como meta de DRE. Subtotais e sinal seguem natureza da conta; variação favorável de despesas é redução de custos, não simplesmente positiva. A distinção entre recebido, receita por competência e saldo do caixa é inviolável.
- B8 · Engenharia de cardápio: já há matriz popularidade × margem ponderada por categoria na main. Conferir cobertura de ficha/CMV, preço efetivamente vendido, desperdício e mão de obra incremental quando disponível; custo nulo não é custo zero. Classificação provisória não recomenda remoção automática.
- B8 · ABC-XYZ: contribuição total como prioridade ABC, estabilidade por CV em janelas homogêneas (frequência e parâmetros configuráveis/documentados). Sem base suficiente, não classificar. Prime cost = CMV + mão de obra direta, percentual depende de operação/cobertura, sem faixa universal imposta; margem por canal só após taxas/estornos realmente conhecidos; ciclo de caixa requer estoques, recebíveis e obrigações temporais válidas.
- B8 · XmR: analisar séries comparáveis e congelar limites até mudança de regime confirmada. Em Hoje somente alertar após validação do sinal em dados suficientes, não por quartis da amostra ou por regra de semáforo. Amplitude móvel média zero exige tratamento explícito. Antes de liberar, benchmark PG17, teste de falso alerta sob sazonalidade e homologação com dados autorizados.
- B9 · RFM/coortes: usar owner atual de clientes, intervalo real de recompra e deduplicação; respeito a consentimento, sem envio automático. Não inventar grupos sem frequência histórica.

## Ordem de entrega e evidência

1. Hoje com UX tática e pacing descritivo, indicadores reais, estados e acesso correto.
2. Notação gerencial DRE (sem inventar orçamento/previsão).
3. Matriz existente com distância ao corte, custos completos e recomendação prudente.
4. ABC-XYZ/prime cost/margem por canal/ciclo de caixa; medir cobertura antes de ativar.
5. RFM/coortes; XmR operacional somente após controle de base e orçamento de consultas.

Não confundir viewport de QA com celular físico; nenhuma mudança no ID 6. O join entre receita, pagamentos, estornos e origens não deve duplicar valor; teste multi-tenant, papéis/planos, virada de dia/mês, parcelamento, histórico insuficiente, valores negativos e ausência de dados.
