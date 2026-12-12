const menuTabMarks: Record<string, { shortLabel: string; path: string }> = {
  cardapio_produtos: { shortLabel: 'Produtos', path: 'M4.5 8 7 4.5h10L19.5 8v10a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18z M4.5 8h15 M9 12h6 M9 15.5h4.5' },
  cardapio_complementos: { shortLabel: 'Complementos', path: 'M11 9H6A1.5 1.5 0 0 0 4.5 10.5v7A1.5 1.5 0 0 0 6 19h7.5a1.5 1.5 0 0 0 1.5-1.5V13 M16.5 4.5v7 M13 8h7 M8 14.5h3.5' },
  cardapio_promocoes: { shortLabel: 'Promoções', path: 'M4.5 12.5 12 5h6a1.5 1.5 0 0 1 1.5 1.5v6L12 20l-7.5-7.5z M15.75 8.75h.01 M9.5 14.5l4-4' },
  cardapio_preparo: { shortLabel: 'Preparo', path: 'M7.5 8V4.5h9V8 M7.5 16H5.5A1.5 1.5 0 0 1 4 14.5V9.5A1.5 1.5 0 0 1 5.5 8h13A1.5 1.5 0 0 1 20 9.5v5a1.5 1.5 0 0 1-1.5 1.5h-2 M7.5 13.5h9v6l-2-.9-2.5.9-2.5-.9-2 .9z M16.5 10.75h.01' },
};

export function MenuTabMark({ id, label }: { id: string; label: string }) {
  const mark = menuTabMarks[id];
  if (!mark) return <span>{label}</span>;
  return (
    <>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <path d={mark.path} />
      </svg>
      <span className="koma-menu-tab-short">{mark.shortLabel}</span>
      <span className="koma-menu-tab-full">{label}</span>
    </>
  );
}
