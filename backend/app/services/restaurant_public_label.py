"""Public label for legacy stores whose registered name is the platform name.

No persisted/legal identity is changed. A specific registered name always wins;
the existing public menu slug is the only fallback for legacy platform names.
"""
import re
import unicodedata


def restaurant_display_name(restaurant) -> str:
    label = str(getattr(restaurant, 'nome', '') or '')
    decomposed = unicodedata.normalize('NFKD', label.strip().casefold())
    normalized = ''.join(character for character in decomposed if not unicodedata.combining(character))
    slug = str(getattr(restaurant, 'slug', '') or '').strip()
    if normalized in {'', 'koma'} and re.fullmatch(r'[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*', slug):
        return slug.replace('-', ' ').title()
    return label


def restaurant_public_label(restaurant) -> str:
    label = ' '.join(restaurant_display_name(restaurant).split())
    return re.sub(r'[*_~`\r\n]', '', label).strip()[:80] or 'Restaurante'
