const sections = {
  produto: { title: 'Dados do produto', hint: 'Nome, categoria e preço bastam para um item simples.', icon: 'M5 4h11l3 3v13H5z M15 4v4h4 M8 11h8 M8 15h5' },
  venda: { title: 'Como o produto é vendido', hint: 'Ajuste a disponibilidade e as promoções.', icon: 'M4 12l8-8h7v7l-8 8z M15.5 8.5h.01 M15 18h5 M17.5 15.5v5' },
  variacoes: { title: 'Sabores e tamanhos', hint: 'Use quando cada versão tem o próprio preço.', icon: 'M12 8v4 M5 16v-4h14v4 M9 4h6v4H9z M2.5 16h5v4h-5z M16.5 16h5v4h-5z' },
  adicionais: { title: 'Escolhas e adicionais', hint: 'Vincule opções incluídas ou cobradas à parte.', icon: 'M4 19h16 M6 16a6 6 0 0 1 12 0z M12 7v2 M17 4h4 M19 2v4' },
  fotos: { title: 'Foto do cardápio', hint: 'Confira a imagem antes de salvar.', icon: 'M4 7h4l1.5-2h5l1.5 2h4v13H4z M15.5 13a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0' },
} as const;

export function ProductEditorSectionHeader({ section, hintOverride }: { section: keyof typeof sections; hintOverride?: string }) {
  const { title, hint, icon } = sections[section];
  return (
    <div className="koma-product-section">
      <span className="koma-product-section__mark" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
          <path d={icon} />
        </svg>
      </span>
      <div className="min-w-0">
        <h4>{title}</h4>
        <p>{hintOverride ?? hint}</p>
      </div>
    </div>
  );
}
