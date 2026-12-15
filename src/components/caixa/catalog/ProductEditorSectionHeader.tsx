import { FileText, GitBranch, Image as ImageIcon, ListPlus, Tag } from 'lucide-react';

const sections = {
  produto: {
    title: 'Dados do produto',
    hint: 'Nome, categoria, preço base e descrição para o cliente.',
    icon: FileText,
  },
  venda: {
    title: 'Preço, turnos e disponibilidade',
    hint: 'Controle preço promocional, em quais cardápios aparece e o destino de preparo.',
    icon: Tag,
  },
  variacoes: {
    title: 'Variações (tamanhos e sabores)',
    hint: 'Versões do mesmo produto com preço próprio por SKU. Diferente de escolhas e adicionais.',
    icon: GitBranch,
  },
  adicionais: {
    title: 'Opções e adicionais',
    hint: 'Vincule escolhas incluídas (R$ 0) ou adicionais pagos (+R$) já cadastrados.',
    icon: ListPlus,
  },
  fotos: {
    title: 'Foto do cardápio',
    hint: 'Confira a imagem do produto antes de salvar.',
    icon: ImageIcon,
  },
} as const;

export function ProductEditorSectionHeader({
  section,
  hintOverride,
}: {
  section: keyof typeof sections;
  hintOverride?: string;
}) {
  const { title, hint, icon: Icon } = sections[section];
  return (
    <div className="koma-product-section">
      <span className="koma-product-section__mark" aria-hidden="true">
        <Icon size={20} strokeWidth={1.75} />
      </span>
      <div className="min-w-0">
        <h4>{title}</h4>
        <p>{hintOverride ?? hint}</p>
      </div>
    </div>
  );
}
