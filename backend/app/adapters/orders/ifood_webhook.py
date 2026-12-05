"""Autenticidade de entregas do webhook iFood Events."""

import hmac


def verify_ifood_webhook_signature(
    body: bytes, signature: str | None, *, client_secret: str | None
) -> bool:
    """Valida o cabeçalho X-IFood-Signature contra os bytes originais recebidos."""
    if not client_secret or signature is None or len(signature) != 64:
        return False
    try:
        received_digest = bytes.fromhex(signature)
    except ValueError:
        return False
    expected_digest = hmac.digest(client_secret.encode("utf-8"), body, "sha256")
    return hmac.compare_digest(expected_digest, received_digest)
