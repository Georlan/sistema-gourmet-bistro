"""Fail closed before any OAuth request or database setup in the official TEST bench.

This script is intentionally standard-library-only so it can run before dependencies
are installed. IDs are public application identifiers, not authentication secrets.
"""
import os
import sys


_TEST_ID = "8bc6826f-3cef-4738-a04c-7dfa57214f07"
_COMMERCIAL_REFERENCE_ID = "cf78fb43-f763-4af8-8076-6766953784f0"
_AUTHORIZED_TEST_MERCHANT = "27ce3e14-4ad9-410c-a258-23a939a17f37"


def require_authorized_merchant(merchant):
    if str(merchant) != _AUTHORIZED_TEST_MERCHANT:
        raise ValueError("Merchant fora do escopo Food TEST autorizado.")


def validate_setup(env):
    require_authorized_merchant(env.get("MERCHANT_ID"))
    require_authorized_merchant(env.get("KOMA_IFOOD_PILOT_MERCHANT_ID"))
    if env.get("KOMA_IFOOD_CLIENT_ID") != _TEST_ID:
        raise ValueError("KOMA_IFOOD_CLIENT_ID deve ser o ID do aplicativo Teste C.")
    if env.get("KOMA_IFOOD_APPROVED_CLIENT_ID") != _COMMERCIAL_REFERENCE_ID:
        raise ValueError(
            "KOMA_IFOOD_APPROVED_CLIENT_ID deve ser o ID público do aplicativo comercial "
            "de referência, distinto do Teste C; nunca a chave comercial."
        )
    if not env.get("KOMA_IFOOD_CLIENT_SECRET", "").strip():
        raise ValueError("KOMA_IFOOD_CLIENT_SECRET precisa ser o secret do aplicativo Teste C.")


def main():
    try:
        validate_setup(os.environ)
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    print("Identidades dos aplicativos conferidas; o secret TEST será validado pelo OAuth.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
