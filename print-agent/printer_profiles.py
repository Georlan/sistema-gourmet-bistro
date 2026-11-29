"""Perfis físicos de papel para impressão térmica.

O backend gera uma comanda canônica; o agente adapta o texto ao equipamento
físico antes de produzir ESC/POS. Perfis conhecidos servem como sugestão
automática e opções persistidas no PrinterEndpoint sempre têm prioridade.
"""

from dataclasses import dataclass, replace
import re
from typing import Any, Mapping


@dataclass(frozen=True)
class PrinterPaperProfile:
    key: str
    paper_width_mm: int
    columns: int
    compact_layout: bool = False
    supports_cut: bool = True
    feed_lines: int = 3
    allow_double_height: bool = True
    charset_policy: str = "native_cp860"
    semantic_layout: str = "standard"


DEFAULT_PROFILE = PrinterPaperProfile(
    key="thermal-80mm",
    paper_width_mm=80,
    columns=48,
    compact_layout=False,
    supports_cut=True,
    feed_lines=3,
    allow_double_height=True,
    charset_policy="native_cp860",
    semantic_layout="standard",
)

COMPACT_PROFILE = PrinterPaperProfile(
    key="thermal-58mm",
    paper_width_mm=58,
    columns=32,
    compact_layout=True,
    supports_cut=False,
    feed_lines=2,
    allow_double_height=False,
    charset_policy="ascii_safe",
    semantic_layout="compact_58",
)

KNOWN_PROFILES: tuple[tuple[re.Pattern[str], PrinterPaperProfile], ...] = (
    (
        re.compile(
            r"(?<![a-z0-9])(?:KA[-\s_]?1445|KA7|"
            r"MTP[-\s_]?(?:II|2)|MPT[-\s_]?(?:II|2)|(?:POS|ZJ|XP)[-\s_]?58|"
            r"RPP02|PT[-\s_]?210|58\s*MM)(?![a-z0-9])",
            re.IGNORECASE,
        ),
        COMPACT_PROFILE,
    ),
    (
        re.compile(
            r"(?<![a-z0-9])(?:G[-\s_]?250|(?:POS|ZJ|XP)[-\s_]?80|80\s*MM)(?![a-z0-9])",
            re.IGNORECASE,
        ),
        DEFAULT_PROFILE,
    ),
)


_LEGACY_COMPACT_ALIAS = re.compile(
    r"(?<![a-z0-9])(?:KAPBOM|KPRINTER|MOBILE\s+PRINTER)(?![a-z0-9])",
    re.IGNORECASE,
)


def suggest_printer_paper_profile(*identities: str) -> PrinterPaperProfile | None:
    """Heurística de modelo, nunca medida ou confirmação da bobina instalada."""
    matches = {
        profile
        for pattern, profile in KNOWN_PROFILES
        if any(pattern.search(str(identity or "")) for identity in identities)
    }
    return next(iter(matches)) if len(matches) == 1 else None

def _positive_int(value: Any) -> int | None:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return None
    return parsed if parsed > 0 else None


def infer_printer_paper_profile(
    name: str,
    *,
    display_name: str = "",
    transport: str = "",
    options: Mapping[str, Any] | None = None,
) -> PrinterPaperProfile:
    """Resolve o perfil físico sem amarrar o transporte a um tamanho de papel."""
    opts = dict(options or {})
    explicit_width = _positive_int(opts.get("paper_width_mm"))
    explicit_columns = _positive_int(opts.get("columns"))
    explicit_key = str(opts.get("paper_profile") or "").strip()

    # Uma largura calibrada já basta para completar colunas/layout. A escolha
    # do operador prevalece sobre nome, URI, tamanho sugerido ou transporte.
    suggested_width = _positive_int(opts.get("detected_paper_width_mm"))
    if explicit_width:
        base = COMPACT_PROFILE if explicit_width <= 60 else DEFAULT_PROFILE
    elif explicit_key == COMPACT_PROFILE.key:
        base = COMPACT_PROFILE
    elif explicit_key == DEFAULT_PROFILE.key:
        base = DEFAULT_PROFILE
    elif "detected_paper_width_mm" in opts:
        # None here means the adapter evaluated evidence and found no reliable
        # hint, e.g. queue name and USB model disagree.
        base = COMPACT_PROFILE if suggested_width == COMPACT_PROFILE.paper_width_mm else DEFAULT_PROFILE
    else:
        base = suggest_printer_paper_profile(name, display_name)
        if base is None:
            # Mantém compatibilidade de renderização com configurações antigas
            # sem transformar uma marca/alias genérico em modelo diagnosticado.
            alias = any(_LEGACY_COMPACT_ALIAS.search(identity or "") for identity in (name, display_name))
            base = COMPACT_PROFILE if alias else DEFAULT_PROFILE

    # O fallback preserva o layout legado para operar quando não há dado.
    # Não deve ser apresentado como uma largura detectada.
    return replace(
        base,
        key=explicit_key or (f"thermal-{explicit_width}mm" if explicit_width else base.key),
        paper_width_mm=explicit_width or base.paper_width_mm,
        columns=explicit_columns or base.columns,
        compact_layout=bool(opts.get("compact_layout", base.compact_layout)),
        supports_cut=bool(opts.get("supports_cut", base.supports_cut)),
        feed_lines=_positive_int(opts.get("feed_lines")) or base.feed_lines,
        allow_double_height=bool(opts.get("allow_double_height", base.allow_double_height)),
        charset_policy=str(opts.get("charset_policy") or base.charset_policy).strip().lower(),
        semantic_layout=str(opts.get("semantic_layout") or base.semantic_layout).strip().lower(),
    )


def enrich_endpoint_options(
    name: str,
    *,
    display_name: str = "",
    transport: str = "",
    options: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Adiciona perfil ausente sem sobrescrever escolhas explícitas do usuário."""
    result = dict(options or {})
    profile = infer_printer_paper_profile(
        name,
        display_name=display_name,
        transport=transport,
        options=result,
    )
    result.setdefault("paper_profile", profile.key)
    result.setdefault("paper_width_mm", profile.paper_width_mm)
    result.setdefault("columns", profile.columns)
    result.setdefault("compact_layout", profile.compact_layout)
    result.setdefault("supports_cut", profile.supports_cut)
    result.setdefault("feed_lines", profile.feed_lines)
    result.setdefault("allow_double_height", profile.allow_double_height)
    result.setdefault("charset_policy", profile.charset_policy)
    result.setdefault("semantic_layout", profile.semantic_layout)
    return result
