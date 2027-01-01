"""Strict, create-only Food Catalog v2 sandbox contract for a simple item with a photo."""
from base64 import b64decode
from binascii import Error
from io import BytesIO
import re
from uuid import UUID

from PIL import Image, UnidentifiedImageError

from .ifood_catalog_publish import Scope, _price

MAX_BYTES = 5_000_000
MAX_PIXELS = 16_000_000
_MIME = {"image/png": "PNG", "image/jpeg": "JPEG"}


def build_image_upload(scope: Scope, data: str) -> dict:
    scope.validate()
    if not isinstance(data, str) or len(data) > 4 * ((MAX_BYTES + 2) // 3) + 32:
        raise ValueError("Selecione uma imagem PNG ou JPEG de até 5 MB.")
    prefix, sep, content = data.partition(",")
    mime = prefix.removeprefix("data:").removesuffix(";base64")
    if not sep or prefix != f"data:{mime};base64" or mime not in _MIME:
        raise ValueError("Selecione uma imagem PNG ou JPEG de até 5 MB.")
    try:
        blob = b64decode(content, validate=True)
        if not blob or len(blob) > MAX_BYTES:
            raise ValueError
        with Image.open(BytesIO(blob), formats=tuple(_MIME.values())) as image:
            if (image.format != _MIME[mime] or image.width * image.height > MAX_PIXELS
                    or getattr(image, "n_frames", 1) != 1):
                raise ValueError
            image.verify()
        # JPEG verify() validates headers, not all compressed image data.
        # Decode bounded content as well; reject truncated/invalid pixels.
        with Image.open(BytesIO(blob), formats=tuple(_MIME.values())) as image:
            image.load()
    except (ValueError, Error, OSError, Image.DecompressionBombError, UnidentifiedImageError):
        raise ValueError("A foto é inválida, excede 5 MB ou tem dimensões fora do limite.") from None
    return {
        "method": "POST",
        "path": f"/catalog/v2.0/merchants/{scope.merchant_id}/image/upload",
        "json": {"image": data},
    }


def validate_upload_path(scope: Scope, response: object) -> str:
    scope.validate()
    path = response.get("imagePath") if isinstance(response, dict) else None
    # Reject URLs, path traversal, unknown merchant and all unsafe syntax.
    if not isinstance(path, str) or len(path) > 500 or not re.fullmatch(
        rf"{scope.merchant_id}/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:png|jpeg|jpg)", path, flags=re.I
    ) or ".." in path:
        raise ValueError("O iFood não retornou um caminho de imagem válido para a unidade.")
    return path


def build_simple_item(scope: Scope, category_id: UUID, item_id: UUID, product_id: UUID,
                      name: str, description: str, price: object, external_code: str, image_path: str) -> dict:
    scope.validate()
    if scope.contexts != ("DEFAULT",):
        raise PermissionError("Este fluxo de criação é limitado ao catálogo padrão de teste.")
    if (not isinstance(category_id, UUID) or not isinstance(item_id, UUID) or item_id.version != 4
            or not isinstance(product_id, UUID) or product_id.version != 4 or item_id == product_id):
        raise ValueError("Identificadores de item inválidos.")
    # Food Catalog homologation limits: reject, never truncate user text.
    if not isinstance(name,str) or not name.strip() or len(name.strip()) > 100:
        raise ValueError("O título do produto deve ter de 1 a 100 caracteres.")
    if not isinstance(description,str) or len(description) > 500:
        raise ValueError("A descrição do produto deve ter até 500 caracteres.")
    if not isinstance(external_code,str) or not 0 < len(external_code) <= 128:
        raise ValueError("Confira o código do produto.")
    image_path = validate_upload_path(scope, {"imagePath": image_path})
    return {
        "method": "PUT",
        "path": f"/catalog/v2.0/merchants/{scope.merchant_id}/items",
        "json": {
            "item": {
                "id": str(item_id), "type": "DEFAULT", "categoryId": str(category_id),
                "status": "AVAILABLE",
                "price": {"value": float(_price(price))}, "externalCode": external_code,
            },
            "products": [{
                "id": str(product_id), "name": name.strip(), "description": description,
                "externalCode": f"koma-c1-{product_id}", "imagePath": image_path,
            }],
            "optionGroups": [], "options": [],
        },
    }
