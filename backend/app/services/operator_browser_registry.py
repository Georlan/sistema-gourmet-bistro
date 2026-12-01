"""Database control-plane for opaque browser trust, not operational access tokens."""
from contextlib import contextmanager

from sqlalchemy import text


@contextmanager
def locked_grants(engine, browser_hash):
    # Full digest remains the lookup key. The shorter lock identifier is for
    # transaction coordination only and cannot grant access to another browser.
    with engine.begin() as conn:
        loaded = {}
        if browser_hash is not None:
            lock_id = int.from_bytes(browser_hash[:8], byteorder="big", signed=True)
            conn.execute(text("SELECT pg_advisory_xact_lock(:id)"), {"id": lock_id})
            for row in conn.execute(
                text("SELECT handle,user_id,tenant_id,generation,expires_at FROM koma_internal.operator_browser_grants WHERE browser_hash=:k"),
                {"k": browser_hash},
            ):
                loaded[row[0]] = tuple(row[1:])

        updated = loaded.copy()
        target = [browser_hash]
        yield updated, target, conn
        # A normal resume is read-only unless it removes stale grants.
        if updated == loaded and target[0] == browser_hash:
            return
        if browser_hash is not None:
            conn.execute(text("DELETE FROM koma_internal.operator_browser_grants WHERE browser_hash=:k"), {"k": browser_hash})
        if updated and target[0] is not None:
            conn.execute(text("""
                INSERT INTO koma_internal.operator_browser_grants (browser_hash,handle,user_id,tenant_id,generation,expires_at)
                VALUES (:k,:h,:u,:t,:v,:e)
            """), [
                {"k": target[0], "h": handle, "u": grant[0], "t": grant[1], "v": grant[2], "e": grant[3]}
                for handle, grant in updated.items()
            ])
