"""One bounded, supervised poller per merchant across all hosts of the same DB."""

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from uuid import UUID

from sqlalchemy import Engine, text
from sqlalchemy.exc import SQLAlchemyError

from .ifood_pilot import IfoodPilotBlocked


@contextmanager
def exclusive_ifood_poller(engine: Engine, merchant_id: UUID) -> Iterator[Callable[[], None]]:
    # A session lock could leak to another client through a transaction pooler.
    # Use one independent read-only transaction for the entire supervised run,
    # including sleeps. No tenant rows or snapshots are held between statements.
    if engine.dialect.name != "postgresql":
        raise IfoodPilotBlocked("pilot_postgres_required")
    with engine.connect() as conn, conn.begin() as tx:
        conn.execute(text("SET TRANSACTION ISOLATION LEVEL READ COMMITTED, READ ONLY"))
        conn.execute(text("SET LOCAL idle_in_transaction_session_timeout = '75s'"))
        conn.execute(text("SET LOCAL transaction_timeout = '35min'"))
        # Intentionally stricter than app + merchant. Credential changes, restarts
        # and tenant reassignment must never allow another poller for this store.
        locked, pid, started = conn.execute(text("""
            SELECT pg_try_advisory_xact_lock(hashtextextended(:scope, 0)),
                   pg_backend_pid(), transaction_timestamp()
        """), {"scope": f"koma:ifood:poll:{merchant_id}"}).one()
        if not locked:
            raise IfoodPilotBlocked("pilot_already_running")

        def check_lock() -> None:
            # Never reconnect and silently reacquire a lost lock. A transaction
            # lock cannot be released while the acquiring transaction is alive.
            if conn.get_transaction() is not tx or not tx.is_active or conn.invalidated:
                raise IfoodPilotBlocked("pilot_lock_lost")
            try:
                still_owner = conn.scalar(text("""
                    SELECT pg_backend_pid() = :pid AND transaction_timestamp() = :started
                       AND clock_timestamp() < transaction_timestamp() + interval '35 min'
                """), {"pid": pid, "started": started})
            except SQLAlchemyError:
                raise IfoodPilotBlocked("pilot_lock_lost") from None
            if not still_owner:
                raise IfoodPilotBlocked("pilot_lock_lost")

        check_lock()
        yield check_lock
