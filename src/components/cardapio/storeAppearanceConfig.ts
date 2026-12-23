import { readStoreTheme, type StoreTheme } from "../../cardapio/theme/storeTheme";
export const BRAND_COLOR_PRESETS = [
  { label: 'Verde KÔMA', hex: '#00b894' },
  { label: 'Menta', hex: '#34d399' },
  { label: 'Verde-sálvia', hex: '#6b9080' },
  { label: 'Verde-escuro', hex: '#15803d' },
  { label: 'Rosa-bebê', hex: '#f4a7c1' },
  { label: 'Rosa antigo', hex: '#c47c8e' },
  { label: 'Rosa vibrante', hex: '#ec4899' },
  { label: 'Lavanda', hex: '#c4b5fd' },
  { label: 'Lilás', hex: '#a855f7' },
  { label: 'Roxo', hex: '#7c3aed' },
  { label: 'Azul-claro', hex: '#38bdf8' },
  { label: 'Azul', hex: '#2563eb' },
  { label: 'Azul-petróleo', hex: '#0f766e' },
  { label: 'Coral', hex: '#fb7185' },
  { label: 'Terracota', hex: '#c26d4a' },
  { label: 'Laranja', hex: '#ea580c' },
  { label: 'Vermelho', hex: '#e11d48' },
  { label: 'Amarelo suave', hex: '#eab308' },
  { label: 'Grafite neutro', hex: '#475569' },
] as const;

export function normalizeConfigBrandColor(value: unknown, fallback = '#00b894'): string {
  const raw = String(value || '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(raw)) {
    return `#${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}`.toLowerCase();
  }
  if (/^[0-9a-f]{6}$/i.test(raw)) {
    return `#${raw.toLowerCase()}`;
  }
  return fallback;
}

export type CardapioDigitalSettingsSection = 'perfil' | 'pedidos' | 'marca';

export type HourRow = {
  id: string;
  days: string;
  hours: string;
};

export type SocialConfig = Record<string, unknown> & {
  whatsapp?: string;
  instagram?: string;
};

type BairroTaxaRow = {
  id: string;
  bairro: string;
  taxa: number;
};

export type RestaurantConfigSnapshot = {
  id?: number;
  nome: string;
  subtitulo: string;
  sobre_nos: string;
  endereco: string;
  google_maps_url: string;
  status_override: string;
  logo_url: string;
  banner_url: string;
  socials: SocialConfig;
  horarios_funcionamento: HourRow[];
  formas_pagamento_aceitas?: string[];
  pedido_minimo?: number;
  pedido_minimo_retirada?: boolean;
  frete_gratis_valor?: number;
  tipo_taxa_entrega?: 'fixa' | 'bairro';
  tabela_taxas_bairros?: BairroTaxaRow[];
  cor_primaria?: string;
  cor_fundo?: string;
  tema_cardapio?: StoreTheme;
};

export type StoreAppearanceConfig = {
  id?: number;
  nome: string;
  subtitulo: string;
  sobre_nos: string;
  endereco: string;
  google_maps_url: string;
  status_override: string;
  logo_url: string;
  banner_url: string;
  cor_primaria: string;
  cor_fundo: string;
  tema_cardapio: StoreTheme;
  socials: SocialConfig;
  horarios_funcionamento: HourRow[];
};

const KOMA_MENU_PRIMARY = '#00b894';

const keyToDays: Record<string, string> = {
  segunda_a_sexta: 'Segunda a Sexta',
  segunda_a_quinta: 'Segunda a Quinta',
  sexta_e_sabado: 'Sexta e Sábado',
  segunda: 'Segunda-feira',
  terca: 'Terça-feira',
  quarta: 'Quarta-feira',
  quinta: 'Quinta-feira',
  sexta: 'Sexta-feira',
  sabado: 'Sábado',
  domingo: 'Domingo',
  domingo_e_feriados: 'Domingos e Feriados',
};

function parseStructuredValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function normalizeSocials(value: unknown): SocialConfig {
  const parsed = parseStructuredValue(value);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return { ...(parsed as Record<string, unknown>) };
  }
  if (Array.isArray(parsed)) {
    const result: SocialConfig = {};
    parsed.forEach((entry) => {
      if (!entry || typeof entry !== 'object') return;
      const item = entry as Record<string, unknown>;
      const platform = String(item.platform || '').trim().toLowerCase();
      const url = String(item.url || '').trim();
      if (!platform || !url) return;
      result[platform] = url;
    });
    return result;
  }
  return {};
}

function normalizeHours(value: unknown): HourRow[] {
  const parsed = parseStructuredValue(value);
  if (Array.isArray(parsed)) {
    return parsed
      .filter((entry) => entry && typeof entry === 'object')
      .map((entry, index) => {
        const item = entry as Record<string, unknown>;
        return {
          id: `existing-${index}`,
          days: String(item.days || '').trim(),
          hours: String(item.hours || '').trim(),
        };
      })
      .filter((row) => row.days || row.hours);
  }
  if (parsed && typeof parsed === 'object') {
    return Object.entries(parsed as Record<string, unknown>)
      .map(([key, value], index) => ({
        id: `existing-${index}`,
        days: keyToDays[key] || key,
        hours: String(value || '').trim(),
      }))
      .filter((row) => row.days || row.hours);
  }
  return [];
}

export function readAppearanceAsset(data: Record<string, unknown>, kind: 'logo' | 'banner'): string | null {
  // GET resolves legacy paths into *_url; the admin mutation response keeps both fields.
  const reference = data[`${kind}_url`] || data[`cardapio_${kind}_path`];
  return typeof reference === 'string' && reference ? reference : null;
}

export function appearanceOriginal(data: Record<string, unknown>) {
  return {
    ...Object.fromEntries(
      ['nome', 'subtitulo', 'sobre_nos', 'endereco', 'google_maps_url', 'socials', 'cor_primaria', 'cor_fundo', 'tema_cardapio']
        .map(field => [field, data[field] ?? null]),
    ),
    logo_url: readAppearanceAsset(data, 'logo'),
    banner_url: readAppearanceAsset(data, 'banner'),
  };
}

export function normalizeConfig(data: Record<string, any>): StoreAppearanceConfig {
  return {
    id: Number.isFinite(Number(data?.id)) ? Number(data.id) : undefined,
    nome: String(data?.nome || ''),
    subtitulo: String(data?.subtitulo || ''),
    sobre_nos: String(data?.sobre_nos || ''),
    endereco: String(data?.endereco || ''),
    google_maps_url: String(data?.google_maps_url || ''),
    status_override: String(data?.status_override || 'Automático'),
    logo_url: readAppearanceAsset(data, 'logo') || '',
    banner_url: readAppearanceAsset(data, 'banner') || '',
    cor_fundo: normalizeConfigBrandColor(data?.cor_fundo, '#090a0f'),
    tema_cardapio: readStoreTheme(data?.tema_cardapio),
    cor_primaria: normalizeConfigBrandColor(data?.cor_primaria, KOMA_MENU_PRIMARY),
    socials: normalizeSocials(data?.socials),
    horarios_funcionamento: normalizeHours(data?.horarios_funcionamento),
  };
}

export const emptyConfig: StoreAppearanceConfig = {
  nome: '',
  subtitulo: '',
  sobre_nos: '',
  endereco: '',
  google_maps_url: '',
  status_override: 'Automático',
  logo_url: '',
  banner_url: '',
  cor_fundo: '#090a0f',
  tema_cardapio: readStoreTheme(),
  cor_primaria: KOMA_MENU_PRIMARY,
  socials: {},
  horarios_funcionamento: [],
};

/**
 * Isola o payload enviado no PUT /api/cardapio-digital/config por seção ativa,
 * evitando que salvar Perfil ou Marca sobrescreva silenciosamente horários,
 * entrega ou formas de pagamento editados em outras abas.
 */
export function buildSectionPersistedPayload(
  config: RestaurantConfigSnapshot,
  section: CardapioDigitalSettingsSection,
): Record<string, unknown> {
  if (section === 'perfil') {
    const payload: Record<string, unknown> = {
      nome: config.nome.trim(),
      subtitulo: config.subtitulo.trim(),
      sobre_nos: config.sobre_nos.trim(),
      endereco: config.endereco.trim(),
      google_maps_url: config.google_maps_url.trim(),
      socials: config.socials,
    };
    if (typeof config.cor_primaria === 'string' && config.cor_primaria.trim()) {
      payload.cor_primaria = normalizeConfigBrandColor(config.cor_primaria, KOMA_MENU_PRIMARY);
    }
    if (config.cor_fundo) payload.cor_fundo = normalizeConfigBrandColor(config.cor_fundo, '#090a0f');
    if (config.tema_cardapio) payload.tema_cardapio = readStoreTheme(config.tema_cardapio);
    return payload;
  }

  if (section === 'marca') {
    const payload: Record<string, unknown> = {
      logo_url: config.logo_url.trim(),
      banner_url: config.banner_url.trim(),
    };
    if (typeof config.cor_primaria === 'string' && config.cor_primaria.trim()) {
      payload.cor_primaria = normalizeConfigBrandColor(config.cor_primaria, KOMA_MENU_PRIMARY);
    }
    if (config.cor_fundo) payload.cor_fundo = normalizeConfigBrandColor(config.cor_fundo, '#090a0f');
    if (config.tema_cardapio) payload.tema_cardapio = readStoreTheme(config.tema_cardapio);
    return payload;
  }

  return {
    status_override: config.status_override,
    horarios_funcionamento: config.horarios_funcionamento
      .map(({ days, hours }) => ({ days: days.trim(), hours: hours.trim() }))
      .filter((row) => row.days && row.hours),
  };
}
