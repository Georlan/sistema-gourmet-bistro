"""Cache leve em memória de CEP e geocodificação reversa aproximada para o cardápio público.

Objetivos:
- Evitar dependência de base paga e-DNE: cidades pequenas repetem os mesmos CEPs e o cache
  passa a responder instantaneamente após a primeira consulta.
- Evitar bloqueio de adblockers/Brave contra provedores externos no navegador e nunca
  vazar o IP do cliente para serviços de terceiros.
- Nunca persistir coordenadas precisas: latitude/longitude são arredondadas para 3 casas (~110 m).
"""

from __future__ import annotations

from collections import OrderedDict
import re
import threading
import time
from typing import Any
from urllib.parse import urlencode
import httpx

_CEP_TTL_SECONDS = 7 * 24 * 60 * 60  # 7 dias
_CEP_NEGATIVE_TTL_SECONDS = 10 * 60  # 10 min para evitar martelar provedor em CEP inválido
_GEO_TTL_SECONDS = 24 * 60 * 60      # 24 horas
_GEO_NEGATIVE_TTL_SECONDS = 5 * 60   # 5 min para evitar martelar Nominatim em falha/oceano
_MAX_CACHE_ENTRIES = 4096
_MAX_RATE_ENTRIES = 8192
_HTTP_TIMEOUT = 3.5

_UF_RE = re.compile(r"^[A-Z]{2}$")
_CEP_RE = re.compile(r"^\d{8}$")

_lock = threading.Lock()
_cep_cache: OrderedDict[str, tuple[float, dict[str, Any]]] = OrderedDict()
_geo_cache: OrderedDict[str, tuple[float, dict[str, Any]]] = OrderedDict()
_rate_buckets: OrderedDict[str, list[float]] = OrderedDict()


def check_public_geo_rate_limit(
    scope: str,
    client_ip: str,
    limit: int = 30,
    window_seconds: float = 60.0,
) -> tuple[bool, int]:
    """Rate limit leve em janela deslizante por IP/escopo. Retorna (permitido, retry_after_s)."""
    key = f"{scope}:{client_ip or 'unknown'}"
    now = time.monotonic()
    cutoff = now - window_seconds
    with _lock:
        timestamps = [ts for ts in _rate_buckets.get(key, ()) if ts > cutoff]
        if len(timestamps) >= limit:
            retry_after = max(1, int(round(window_seconds - (now - timestamps[0]))))
            _rate_buckets[key] = timestamps
            _rate_buckets.move_to_end(key)
            return False, retry_after
        timestamps.append(now)
        _rate_buckets[key] = timestamps
        _rate_buckets.move_to_end(key)
        while len(_rate_buckets) > _MAX_RATE_ENTRIES:
            _rate_buckets.popitem(last=False)
        return True, 0


def _cache_get(store: OrderedDict[str, tuple[float, dict[str, Any]]], key: str) -> dict[str, Any] | None:
    now = time.monotonic()
    with _lock:
        entry = store.get(key)
        if not entry:
            return None
        expires_at, value = entry
        if now >= expires_at:
            store.pop(key, None)
            return None
        store.move_to_end(key)
        return dict(value)


def _cache_set(store: OrderedDict[str, tuple[float, dict[str, Any]]], key: str, value: dict[str, Any], ttl: float) -> None:
    expires_at = time.monotonic() + ttl
    with _lock:
        store[key] = (expires_at, dict(value))
        store.move_to_end(key)
        while len(store) > _MAX_CACHE_ENTRIES:
            store.popitem(last=False)


def _compact(value: object, limit: int = 120) -> str:
    return re.sub(r"\s+", " ", str(value or "").strip())[:limit]


def normalize_cep(raw: str) -> str:
    digits = re.sub(r"\D", "", str(raw or ""))
    return digits if _CEP_RE.match(digits) else ""


def lookup_postal_code_cached(raw_cep: str) -> dict[str, Any] | None:
    """Consulta CEP no cache local; em cache miss, tenta ViaCEP e depois BrasilAPI."""
    cep = normalize_cep(raw_cep)
    if not cep:
        return None

    cached = _cache_get(_cep_cache, cep)
    if cached is not None:
        if cached.get("_miss"):
            return None
        return {**cached, "cached": True}

    result = _fetch_viacep(cep) or _fetch_brasilapi(cep)
    if result:
        _cache_set(_cep_cache, cep, result, _CEP_TTL_SECONDS)
        return {**result, "cached": False}
    _cache_set(_cep_cache, cep, {"_miss": True}, _CEP_NEGATIVE_TTL_SECONDS)
    return None


def _fetch_viacep(cep: str) -> dict[str, Any] | None:
    try:
        resp = httpx.get(
            f"https://viacep.com.br/ws/{cep}/json/",
            headers={"Accept": "application/json", "User-Agent": "KomaMenu/1.0"},
            timeout=_HTTP_TIMEOUT,
            follow_redirects=False,
        )
        if resp.status_code != 200:
            return None
        data = resp.json()
        if not isinstance(data, dict) or data.get("erro") is True:
            return None
        city = _compact(data.get("localidade"), 100)
        uf = _compact(data.get("uf"), 2).upper()
        if not city or not _UF_RE.match(uf):
            return None
        return {
            "cep": cep,
            "logradouro": _compact(data.get("logradouro"), 160),
            "bairro": _compact(data.get("bairro"), 100),
            "cidade": city,
            "uf": uf,
            "source": "viacep",
        }
    except Exception:
        return None


def _fetch_brasilapi(cep: str) -> dict[str, Any] | None:
    try:
        resp = httpx.get(
            f"https://brasilapi.com.br/api/cep/v1/{cep}",
            headers={"Accept": "application/json", "User-Agent": "KomaMenu/1.0"},
            timeout=_HTTP_TIMEOUT,
            follow_redirects=False,
        )
        if resp.status_code != 200:
            return None
        data = resp.json()
        if not isinstance(data, dict):
            return None
        city = _compact(data.get("city"), 100)
        uf = _compact(data.get("state"), 2).upper()
        if not city or not _UF_RE.match(uf):
            return None
        return {
            "cep": cep,
            "logradouro": _compact(data.get("street"), 160),
            "bairro": _compact(data.get("neighborhood"), 100),
            "cidade": city,
            "uf": uf,
            "source": "brasilapi",
        }
    except Exception:
        return None


def reverse_geocode_cached(lat: float, lon: float) -> dict[str, Any] | None:
    """Geocodificação reversa com coordenada arredondada (~110 m), cache por grid e fallback."""
    if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0) or (lat == 0.0 and lon == 0.0):
        return None

    lat_r = f"{lat:.3f}"
    lon_r = f"{lon:.3f}"
    grid_key = f"{lat_r},{lon_r}"

    cached = _cache_get(_geo_cache, grid_key)
    if cached is not None:
        if cached.get("_miss"):
            return None
        return {**cached, "cached": True}

    result = _fetch_nominatim(lat_r, lon_r) or _fetch_bigdatacloud(lat_r, lon_r)
    if result:
        _cache_set(_geo_cache, grid_key, result, _GEO_TTL_SECONDS)
        return {**result, "cached": False}
    _cache_set(_geo_cache, grid_key, {"_miss": True}, _GEO_NEGATIVE_TTL_SECONDS)
    return None


def _fetch_nominatim(lat_r: str, lon_r: str) -> dict[str, Any] | None:
    try:
        qs = urlencode({
            "format": "jsonv2",
            "lat": lat_r,
            "lon": lon_r,
            "addressdetails": "1",
            "accept-language": "pt-BR",
        })
        resp = httpx.get(
            f"https://nominatim.openstreetmap.org/reverse?{qs}",
            headers={"Accept": "application/json", "User-Agent": "KomaFood/1.0 (suporte@komafood.com.br)"},
            timeout=_HTTP_TIMEOUT,
            follow_redirects=False,
        )
        if resp.status_code != 200:
            return None
        data = resp.json()
        addr = data.get("address") if isinstance(data, dict) else None
        if not isinstance(addr, dict) or str(addr.get("country_code") or "").lower() != "br":
            return None
        city = _compact(
            addr.get("city") or addr.get("town") or addr.get("municipality") or addr.get("village"),
            100,
        )
        iso_sub = str(addr.get("ISO3166-2-lvl4") or "").upper()
        uf_match = re.match(r"^BR-([A-Z]{2})$", iso_sub)
        uf = uf_match.group(1) if uf_match else ""
        if not city or not uf:
            return None
        bairro = _compact(
            addr.get("suburb") or addr.get("neighbourhood") or addr.get("quarter") or addr.get("city_district"),
            100,
        )
        if bairro.casefold() == city.casefold():
            bairro = ""
        logradouro = _compact(addr.get("road") or addr.get("pedestrian") or addr.get("residential"), 160)
        return {
            "logradouro": logradouro,
            "bairro": bairro,
            "cidade": city,
            "uf": uf,
            "source": "nominatim",
        }
    except Exception:
        return None


def _fetch_bigdatacloud(lat_r: str, lon_r: str) -> dict[str, Any] | None:
    try:
        qs = urlencode({"latitude": lat_r, "longitude": lon_r, "localityLanguage": "pt"})
        resp = httpx.get(
            f"https://api.bigdatacloud.net/data/reverse-geocode-client?{qs}",
            headers={"Accept": "application/json", "User-Agent": "KomaMenu/1.0"},
            timeout=_HTTP_TIMEOUT,
            follow_redirects=False,
        )
        if resp.status_code != 200:
            return None
        data = resp.json()
        if not isinstance(data, dict) or data.get("countryCode") != "BR":
            return None
        if re.search(r"ip", str(data.get("lookupSource") or ""), re.IGNORECASE):
            return None
        city = _compact(data.get("city"), 100)
        uf_match = re.match(r"^BR-([A-Z]{2})$", str(data.get("principalSubdivisionCode") or ""))
        uf = uf_match.group(1) if uf_match else ""
        if not city or not uf:
            return None
        locality = _compact(data.get("locality"), 100)
        bairro = locality if locality.casefold() != city.casefold() else ""
        return {
            "logradouro": "",
            "bairro": bairro,
            "cidade": city,
            "uf": uf,
            "source": "bigdatacloud",
        }
    except Exception:
        return None
