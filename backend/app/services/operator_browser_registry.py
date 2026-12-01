"""Control-plane registry for a single remembered identity per browser."""
from contextlib import contextmanager
from dataclasses import dataclass

from sqlalchemy import text


@dataclass
class BrowserGrant:
    browser_hash: bytes | None
    # user, restaurant, canonical auth generation, absolute expiry
    identity: tuple[str, int, int, float] | None


@contextmanager
def locked_grant(engine, browser_hash: bytes | None):
    with engine.begin() as conn:
        identity = None
        if browser_hash is not None:
            lock_id = int.from_bytes(browser_hash[:8], byteorder="big", signed=True)
            conn.execute(text("SELECT pg_advisory_xact_lock(:id)"), {"id": lock_id})
            row = conn.execute(text("""
                SELECT user_id,tenant_id,generation,expires_at
                FROM koma_internal.operator_browser_grants WHERE browser_hash=:k
            """), {"k": browser_hash}).first()
            identity = tuple(row) if row else None
        grant = BrowserGrant(browser_hash, identity)
        yield grant, conn
        if grant.identity == identity and grant.browser_hash == browser_hash:
            return
        if browser_hash is not None:
            conn.execute(text("DELETE FROM koma_internal.operator_browser_grants WHERE browser_hash=:k"), {"k": browser_hash})
        if grant.identity is not None and grant.browser_hash is not None:
            user, tenant, version, expiry = grant.identity
            conn.execute(text("""
                INSERT INTO koma_internal.operator_browser_grants (browser_hash,user_id,tenant_id,generation,expires_at)
                VALUES (:k,:u,:t,:v,:e)
            """), {"k": grant.browser_hash, "u": user, "t": tenant, "v": version, "e": expiry})
