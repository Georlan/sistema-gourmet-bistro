export function buildPanoramaMock(dataInicio: string, dataFim: string) {
  const isToday = dataInicio === '2026-12-26' && dataFim === '2026-12-26';
  const diario = isToday
    ? [{ data: '2026-12-26', bruto: 460, estornos: 20, liquido: 440, pedidos: 10, parcial: true }]
    : Array.from({ length: 26 }, (_, i) => {
        const day = String(i + 1).padStart(2, '0');
        const liquido = i === 4 ? 0 : 120 + (i % 5) * 45;
        return {
          data: `2026-12-${day}`,
          bruto: liquido + 10,
          estornos: i === 2 ? 15 : 0,
          liquido,
          pedidos: liquido === 0 ? 0 : 4 + (i % 4),
          parcial: i === 25,
        };
      });
  const diarioAnterior = isToday
    ? [{ data: '2026-12-25', liquido: 400, pedidos: 9 }]
    : Array.from({ length: 26 }, (_, i) => ({
        data: `2026-11-${String(i + 1).padStart(2, '0')}`,
        liquido: 130 + (i % 4) * 35,
        pedidos: 4 + (i % 3),
      }));
  const horario = Array.from({ length: 24 }, (_, h) => ({
    hora: `${String(h).padStart(2, '0')}h`,
    bruto: h >= 11 && h <= 21 ? 80 + (h % 4) * 40 : 0,
    estornos: 0,
    liquido: h >= 11 && h <= 21 ? 80 + (h % 4) * 40 : 0,
    pedidos: h >= 11 && h <= 21 ? 2 + (h % 3) : 0,
  }));

  const totalAtual = isToday ? 440 : 3913;
  const totalAnterior = isToday ? 400 : 3450;
  const pedidosAtual = isToday ? 10 : 88;
  const pedidosAnterior = isToday ? 9 : 80;

  return {
    periodo: {
      inicio_historico: '2026-06-08',
      inicio: dataInicio,
      fim: dataFim,
      hora_inicio: '00:00',
      hora_fim: '23:59',
      inclui_hoje: dataFim === '2026-12-26',
      parcial_ate: dataFim === '2026-12-26' ? '14:30' : null,
      corte_local: '2026-12-26T14:30:00-03:00',
      fuso: 'America/Fortaleza',
    },
    comparacao: {
      inicio: isToday ? '2026-12-25' : '2026-11-01',
      fim: isToday ? '2026-12-25' : '2026-11-26',
      rotulo: isToday ? '25/12/2026' : '01/11 — 26/11',
      tem_base: true,
    },
    kpis: {
      valor_total: {
        atual: totalAtual,
        anterior: totalAnterior,
        variacao_pct: isToday ? 10.0 : 13.4,
        pedidos_atual: pedidosAtual,
        pedidos_anterior: pedidosAnterior,
      },
      ticket_medio: {
        atual: isToday ? 44.0 : 44.47,
        anterior: isToday ? 44.44 : 43.13,
        variacao_pct: isToday ? -1.0 : 3.1,
        pedidos_atual: pedidosAtual,
        pedidos_anterior: pedidosAnterior,
      },
    },
    series: { diario, diario_anterior: diarioAnterior, horario },
    meta: isToday ? null : { valor: 10000, realizada: totalAtual, percentual: 39.1 },
    composicao: [
      { id: 'vendas_brutas', label: 'Vendas brutas', kind: 'income', atual: totalAtual + 180, anterior: totalAnterior + 240, variacao_pct: 10.9 },
      { id: 'taxas_entrega', label: 'Taxas de entrega', kind: 'income', atual: 260, anterior: 210, variacao_pct: 23.8 },
      { id: 'descontos', label: 'Descontos', kind: 'cost', atual: 120, anterior: 180, variacao_pct: -33.3 },
      { id: 'estornos', label: 'Estornos', kind: 'cost', atual: 60, anterior: 0, variacao_pct: null },
      { id: 'receita_liquida', label: 'Receita líquida', kind: 'income', atual: totalAtual, anterior: totalAnterior, variacao_pct: isToday ? 10.0 : 13.4 },
    ],
    origens: [
      { id: 'delivery', label: 'Delivery', atual: 2450, anterior: 2100, pedidos: 54, variacao_pct: 16.7, sparkline: [120, 140, 160, 190, 210, 240] },
      { id: 'balcao', label: 'Balcão / PDV', atual: 980, anterior: 1050, pedidos: 24, variacao_pct: -6.7, sparkline: [200, 190, 160, 140, 120, 110] },
      { id: 'retirada', label: 'Retirada', atual: 483, anterior: 0, pedidos: 10, variacao_pct: null, sparkline: [40, 50, 55, 60, 65, 70] },
    ],
  };
}

