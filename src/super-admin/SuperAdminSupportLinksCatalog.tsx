import React, { useMemo, useState } from "react";
import { Check, Copy, ExternalLink, Link2, MessageCircle, Search } from "lucide-react";
import {
  listAllowedDeepLinkEntries,
  type SupportDeepLinkEntry,
} from "../components/caixa/navigation/cashierDeepLink";

function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

interface SuperAdminSupportLinksCatalogProps {
  compact?: boolean;
}

export function SuperAdminSupportLinksCatalog({ compact = false }: SuperAdminSupportLinksCatalogProps) {
  const [query, setQuery] = useState("");
  const [groupFilter, setGroupFilter] = useState("ALL");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const allLinks = useMemo<SupportDeepLinkEntry[]>(() => listAllowedDeepLinkEntries(), []);
  const groups = useMemo(
    () => Array.from(new Set(allLinks.map(item => item.groupLabel))),
    [allLinks],
  );

  const filteredLinks = useMemo(() => {
    const clean = normalizeText(query);
    return allLinks.filter(entry => {
      if (groupFilter !== "ALL" && entry.groupLabel !== groupFilter) return false;
      if (!clean) return true;
      return normalizeText(`${entry.label} ${entry.groupLabel} ${entry.id} ${entry.path}`).includes(clean);
    });
  }, [allLinks, groupFilter, query]);

  const copyText = async (value: string, key: string) => {
    try {
      await navigator.clipboard?.writeText(value);
      setCopiedId(key);
      window.setTimeout(() => setCopiedId(current => (current === key ? null : current)), 2200);
    } catch {
      // Clipboard blocked in restricted context
    }
  };

  return (
    <div className="space-y-4 rounded-2xl border border-koma-border bg-koma-card p-5" data-testid="support-links-catalog">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-display flex items-center gap-2 text-base font-bold text-koma-foreground">
            <Link2 className="h-4 w-4" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
            Links diretos de suporte ({allLinks.length})
          </h3>
          <p className="mt-1 text-xs text-koma-muted">
            Catálogo canônico <code className="font-mono">/ir/&lt;destino&gt;</code> para orientar o restaurante diretamente pelo WhatsApp.
          </p>
        </div>
        <span className="sa-tabular rounded-full border border-koma-border bg-koma-raised px-2.5 py-1 text-[11px] font-bold text-koma-secondary">
          {filteredLinks.length} exibido(s)
        </span>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-koma-subtle" aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Buscar entre os 62 links (ex.: entrega, impressão, pix, turno)..."
            aria-label="Buscar links de suporte"
            className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input pl-9 pr-3 text-xs text-koma-foreground placeholder:text-koma-subtle"
          />
        </div>
        <select
          aria-label="Filtrar grupo de links"
          value={groupFilter}
          onChange={e => setGroupFilter(e.target.value)}
          className="sa-focus-ring rounded-xl border border-koma-border bg-koma-input px-3 text-xs text-koma-foreground"
        >
          <option value="ALL">Todos os grupos ({groups.length})</option>
          {groups.map(g => (
            <option key={g} value={g}>{g}</option>
          ))}
        </select>
      </div>

      <div className={`space-y-2 ${compact ? "max-h-96 overflow-y-auto pr-1" : "max-h-[34rem] overflow-y-auto pr-1"}`}>
        {filteredLinks.length === 0 ? (
          <p className="rounded-xl border border-koma-border bg-koma-page p-6 text-center text-xs text-koma-muted">
            Nenhum link encontrado para este filtro.
          </p>
        ) : (
          filteredLinks.map(entry => (
            <div
              key={entry.id}
              className="flex flex-col justify-between gap-2.5 rounded-xl border border-koma-border bg-koma-page p-3 sm:flex-row sm:items-center"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full border border-koma-border bg-koma-card px-2 py-0.5 text-[10px] font-bold text-koma-muted">
                    {entry.groupLabel}
                  </span>
                  <strong className="text-xs text-koma-foreground">{entry.label}</strong>
                </div>
                <p className="truncate font-mono text-[11px]" style={{ color: "var(--koma-accent-text)" }}>
                  {entry.fullUrl}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => void copyText(entry.fullUrl, `url-${entry.id}`)}
                  className="sa-btn-secondary min-h-10 px-2.5 py-1.5 text-xs"
                >
                  {copiedId === `url-${entry.id}` ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                  {copiedId === `url-${entry.id}` ? "Copiado" : "Copiar"}
                </button>
                <a
                  href={`https://wa.me/?text=${encodeURIComponent(entry.whatsappText)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="sa-btn-primary min-h-10 px-2.5 py-1.5 text-xs"
                >
                  <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  WhatsApp
                </a>
                <a
                  href={entry.fullUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Abrir ${entry.label}`}
                  className="sa-btn-secondary min-h-10 min-w-10 px-2.5 py-1.5 text-xs"
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

export default SuperAdminSupportLinksCatalog;
