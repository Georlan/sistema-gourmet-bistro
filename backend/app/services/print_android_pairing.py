"""Short-lived Android enrollment grants, deliberately not account JWTs."""
import hashlib
import hmac
import re
import secrets
from datetime import datetime, timedelta, timezone

import jwt

from ..config import settings

TTL_SECONDS = 300
AUDIENCE = "koma:print:android-enrollment:v1"
PROOF = re.compile(r"[A-Za-z0-9_-]{43}\Z")
AGENT_ID = re.compile(r"android-bt-[0-9a-f]{32}\Z")


def _key(purpose: bytes) -> bytes:
    return hmac.digest(settings.SECRET_KEY.encode(), b"koma/printing/android/v1/" + purpose, "sha256")


def issue_grant(restaurant_id: int, user_id: str) -> tuple[str, str]:
    agent_id = "android-bt-" + secrets.token_hex(16)
    now = datetime.now(timezone.utc)
    grant = jwt.encode(
        {"aud": AUDIENCE, "sub": user_id, "rid": restaurant_id, "jti": agent_id,
         "iat": now, "exp": now + timedelta(seconds=TTL_SECONDS)},
        _key(b"grant"), algorithm="HS256",
    )
    return grant, agent_id


def decode_grant(code: str, restaurant_id: int) -> tuple[str, str] | None:
    try:
        p = jwt.decode(code, _key(b"grant"), algorithms=["HS256"], audience=AUDIENCE,
                       options={"require": ["aud", "sub", "rid", "jti", "iat", "exp"], "strict_aud": True})
        if type(p["rid"]) is not int or p["rid"] != restaurant_id or not AGENT_ID.fullmatch(p["jti"]):
            return None
        if not p["sub"] or p["exp"] - p["iat"] != TTL_SECONDS:
            return None
        return p["sub"], p["jti"]
    except (jwt.InvalidTokenError, TypeError, ValueError):
        return None


def device_token(code: str, proof: str) -> str:
    # Stable on network retry from the winning device; DB holds only its hash.
    digest = hmac.new(_key(b"credential"), f"{code}.{proof}".encode(), hashlib.sha256).digest()
    import base64
    return "koma_ag_" + base64.urlsafe_b64encode(digest).decode().rstrip("=")
