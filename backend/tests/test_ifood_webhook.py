import pytest

from app.adapters.orders.ifood_webhook import verify_ifood_webhook_signature


SYNTHETIC_CLIENT_SECRET = "ifood-synthetic-secret"
COMPACT_BODY = b'{"code":"PLC","fullCode":"PLACED","id":"event-synthetic-01"}'
FORMATTED_BODY = b'{ "id": "event-synthetic-01", "code": "PLC", "fullCode": "PLACED" }'
COMPACT_SIGNATURE = "8344fa0c923a6cb55e49e1ae8648b07886a5b895b592933d1720b1ffbd3c764f"
FORMATTED_SIGNATURE = "0e0cc67df2f4cf3ad14e17a0b4230e1f6dd053652a5d712beb68e5b75a131ef7"
UTF8_SIGNATURE = "96db3e93cf69809db68127d1b976177c5fb329e5cef56bf43ebaac4505dd90c3"


@pytest.mark.parametrize(
    ("body", "signature"),
    [
        (COMPACT_BODY, COMPACT_SIGNATURE),
        (FORMATTED_BODY, FORMATTED_SIGNATURE),
        (COMPACT_BODY, COMPACT_SIGNATURE.upper()),
        ('{"note":"ação"}'.encode("utf-8"), UTF8_SIGNATURE),
    ],
)
def test_ifood_accepts_signature_for_exact_bytes(body, signature):
    assert verify_ifood_webhook_signature(
        body, signature, client_secret=SYNTHETIC_CLIENT_SECRET
    )


@pytest.mark.parametrize(
    ("body", "signature", "client_secret"),
    [
        (FORMATTED_BODY, COMPACT_SIGNATURE, SYNTHETIC_CLIENT_SECRET),
        (COMPACT_BODY + b"\n", COMPACT_SIGNATURE, SYNTHETIC_CLIENT_SECRET),
        (COMPACT_BODY, "a" * 64, SYNTHETIC_CLIENT_SECRET),
        (COMPACT_BODY, "z" * 64, SYNTHETIC_CLIENT_SECRET),
        (COMPACT_BODY, "é" * 64, SYNTHETIC_CLIENT_SECRET),
        (COMPACT_BODY, COMPACT_SIGNATURE[:-1] + " ", SYNTHETIC_CLIENT_SECRET),
        (COMPACT_BODY, "sha256=" + COMPACT_SIGNATURE, SYNTHETIC_CLIENT_SECRET),
        (COMPACT_BODY, None, SYNTHETIC_CLIENT_SECRET),
        (COMPACT_BODY, COMPACT_SIGNATURE, "incorrect-test-secret"),
        (COMPACT_BODY, COMPACT_SIGNATURE, ""),
        (COMPACT_BODY, COMPACT_SIGNATURE, None),
    ],
)
def test_ifood_rejects_invalid_signature(body, signature, client_secret):
    assert not verify_ifood_webhook_signature(body, signature, client_secret=client_secret)
