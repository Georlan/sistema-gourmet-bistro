import type { LucideIcon } from 'lucide-react';

/* Original KÔMA navigation marks. Shared geometry, no image downloads. */
const marks: Record<string, string> = {
  conversas: 'M3 5h18v12H9l-6 4V5ZM7 9h10m-10 4h7',
  ajuda: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM9 9a3 3 0 0 1 6 0c0 2-3 2-3 4m0 3h.01',
  aparencia: 'M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1-3.7 1 1 0 0 1 .5-1.8H17a4 4 0 0 0 4-4A9 9 0 0 0 12 3ZM7 10h.01M10 6h.01m5 0h.01m3 4h.01',
  inicio: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1v-9.5Z',
  operacao: 'M5 7h14l1 13H4L5 7ZM8 7V5a4 4 0 0 1 8 0v2M8 13h8M9 16h6',
  financeiro: 'M4 8h16v12H4V8ZM7 8V3h10v5M8 12h8M8 16h3m5 0h1M10 5h4',
  cardapio: 'M5 4h11l3 3v13H5V4ZM15 4v4h4M8 11h8M8 15h5M8 18h3',
  cardapio_digital: 'M7 3h10v18H7V3ZM7 6h10M10 18h4M10 10h4m-4 3h3',
  estoque: 'm3 7 9-4 9 4v13H3V7Zm0 0h18M9 7v5l3-2 3 2V7M7 16h4',
  clientes: 'M3 20v-2a5 5 0 0 1 10 0v2M8 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM16 4a3 3 0 0 1 0 6m0 3a5 5 0 0 1 5 5v2M4 20h8',
  relatorios: 'M4 3v17h17M8 16v-5h3v5M14 16V6h3v10M20 4v2',
  permissoes_cargos: 'M4 20v-3a6 6 0 0 1 12 0v3M10 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7 3 2 2 3-4M6 20h8',
  impressao_salao: 'M4 6h16M4 12h16M4 18h16M8 3v6m8 0v6m-8 0v6',
  assinatura_pix: 'M4 5h16v14H4V5ZM4 10h16M8 15h4m5 0h1',
};

// A translucent second plane follows the same outline in both themes.
const planes: Record<keyof typeof marks, string> = {
  conversas: 'M3 5h18v5H3Z',
  ajuda: 'M12 3a9 9 0 0 1 9 9h-3a6 6 0 0 0-6-6Z',
  aparencia: 'M12 3a9 9 0 0 1 9 9h-3a6 6 0 0 0-6-6Z',
  inicio: 'M3 10.5 12 3l9 7.5V15l-9-7.5L3 15Z',
  operacao: 'M5 7h14l.3 4H4.7Z',
  financeiro: 'M4 8h16v5H4Z',
  cardapio: 'M5 4h10v4h4v1H5Z',
  cardapio_digital: 'M7 6h10v10H7Z',
  estoque: 'M3 7l9-4 9 4h-6v5l-3-2-3 2V7Z',
  clientes: 'M3 20v-2a5 5 0 0 1 10 0v2Z',
  relatorios: 'M8 16v-5h3v5ZM14 16V6h3v10Z',
  permissoes_cargos: 'M4 20v-3a6 6 0 0 1 12 0v3Z',
  impressao_salao: 'M5 4h6v4H5ZM13 10h6v4h-6ZM5 16h6v4H5Z',
  assinatura_pix: 'M4 5h16v5H4Z',
};

export function CashierNavigationGlyph({ kind, fallback: Fallback }: { kind: string; fallback: LucideIcon }) {
  const path = marks[kind];
  if (!path) return <Fallback size={20} strokeWidth={1.8} aria-hidden="true" />;
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={planes[kind]} fill="currentColor" fillOpacity=".3" stroke="none" />
    <path d={path} />
  </svg>;
}
