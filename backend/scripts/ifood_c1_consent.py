"""A supervised external, single-attempt consent ledger. No token issuer here."""
import json
import os
import stat
from datetime import datetime, timezone, timedelta
from pathlib import Path
from uuid import UUID

CONSENT_DIR = Path.home() / ".config/koma/ifood-c1-consent"


def _private(st, kind):
    return kind(st.st_mode) and st.st_uid == os.getuid() and not st.st_mode & 0o077


def consume_consent(run_id, *, revision, operator_id, scope, generation, database):
    """Consume before any mutation. The durable marker is never removed by runner."""
    try:
        if str(UUID(run_id, version=4)) != run_id:
            raise ValueError
    except (ValueError, TypeError, AttributeError):
        raise PermissionError("Autorização de tentativa inválida.") from None
    flags = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY
    try:
        directory = os.open(CONSENT_DIR, flags)
    except OSError:
        raise PermissionError("Autorização externa de tentativa ausente.") from None
    try:
        if not _private(os.fstat(directory), stat.S_ISDIR):
            raise PermissionError("Cofre de autorização não privado.")
        with os.fdopen(os.open(run_id + ".json", os.O_NOFOLLOW | os.O_RDONLY, dir_fd=directory), "r") as f:
            if not _private(os.fstat(f.fileno()), stat.S_ISREG) or os.fstat(f.fileno()).st_size > 4096:
                raise PermissionError("Autorização externa não privada.")
            token = json.load(f)
        expected = {"run_id":run_id, "revision":revision, "operator_id":operator_id,
                    "merchant_id":scope.merchant_id,"restaurant_id":scope.restaurant_id,
                    "binding_id":scope.binding_id,"binding_revision":scope.binding_revision,
                    "generation":generation,"database":database}
        if not isinstance(token,dict) or set(token)!=set(expected)|{"expires_at"} or any(token[k]!=v for k,v in expected.items()):
            raise PermissionError("Autorização externa não corresponde à tentativa.")
        expiry=datetime.fromisoformat(token["expires_at"])
        now=datetime.now(timezone.utc)
        if expiry.tzinfo is None or not now < expiry <= now+timedelta(hours=1):
            raise PermissionError("Autorização externa vencida ou fora da janela.")
        # Atomic single winner, fixed private location, survives DB replacement/crash.
        marker=run_id+".consumed"
        fd=os.open(marker,os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_WRONLY,0o600,dir_fd=directory)
        with os.fdopen(fd,"w") as f:
            json.dump(expected|{"consumed_at":now.isoformat()},f)
            f.flush()
            os.fsync(f.fileno())
        os.fsync(directory)
    except (OSError,ValueError,KeyError,TypeError):
        raise PermissionError("Autorização externa ausente, inválida ou já consumida.") from None
    finally:
        os.close(directory)
