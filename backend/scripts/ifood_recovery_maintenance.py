"""Opt-in expiry runner and independent local freshness check; no iFood HTTP."""

import argparse
from contextlib import redirect_stdout
from datetime import datetime, timezone
from io import StringIO
import fcntl
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import NamedTuple, Protocol
from uuid import UUID


class _Scope(Protocol):
    @property
    def restaurant_id(self) -> int: ...

    @property
    def merchant_id(self) -> UUID: ...


class _CommandScope(NamedTuple):
    restaurant_id: int
    merchant_id: UUID


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _load(path: Path, cfg: _Scope) -> dict | None:
    try:
        data = json.loads(path.read_text())
    except FileNotFoundError:
        return None
    if (not isinstance(data, dict) or data.get('version') != 1
            or data.get('scope') != [cfg.restaurant_id, str(cfg.merchant_id)]):
        raise ValueError('invalid_maintenance_scope')
    return data


def _save(path: Path, data: dict) -> None:
    # Replace atomically: a killed process must not leave a partial success file.
    temporary = None
    try:
        with NamedTemporaryFile(mode='w', dir=path.parent, prefix='.ifood-recovery-', delete=False) as file:
            temporary = Path(file.name)
            json.dump(data, file)
            file.flush()
            os.fsync(file.fileno())
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def run_once(path: Path, cfg: _Scope, *, purge=None) -> dict:
    # A duplicate timer/manual invocation cannot overwrite a job still running.
    with path.with_suffix(path.suffix + '.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return {'status': 'execution_already_running'}
        return _run_locked(path, cfg, purge=purge)


def _run_locked(path: Path, cfg: _Scope, *, purge=None) -> dict:
    # Invalid or another store's state must never be overwritten by this job.
    _load(path, cfg)
    started = _now().isoformat()
    state = {'version': 1, 'scope': [cfg.restaurant_id, str(cfg.merchant_id)],
             'status': 'running', 'started_at': started, 'finished_at': None}
    _save(path, state)
    output = StringIO()
    try:
        if purge is None:
            from scripts.purge_ifood_recovery import main as purge
        with redirect_stdout(output):
            code = purge(['--restaurant-id', str(cfg.restaurant_id), '--merchant-id', str(cfg.merchant_id)])
        result = json.loads(output.getvalue().strip().splitlines()[-1]) if code == 0 else {}
        count = result.get('expired_projections')
        if code != 0 or type(count) is not int or count < 0:
            raise ValueError('purge_not_confirmed')
    except Exception:
        state.update(status='failed', finished_at=_now().isoformat())
        _save(path, state)
        return {'status': 'execution_failed'}
    state.update(status='completed', finished_at=_now().isoformat(), expired_projections=count)
    _save(path, state)
    return {'status': 'execution_completed', 'expired_projections': count}


def check_freshness(path: Path, cfg: _Scope, *, max_age_seconds: int) -> dict:
    if type(max_age_seconds) is not int or not 1 <= max_age_seconds <= 3600:
        raise ValueError('invalid_freshness_window')
    state = _load(path, cfg)
    if state is None:
        return {'status': 'execution_missing'}
    status = state.get('status')
    field = 'started_at' if status == 'running' else 'finished_at'
    stamp = datetime.fromisoformat(state[field])
    if stamp.tzinfo is None:
        raise ValueError('naive_maintenance_timestamp')
    age = (_now() - stamp).total_seconds()
    if age < 0:
        raise ValueError('future_maintenance_timestamp')
    if age > max_age_seconds:
        return {'status': 'execution_incomplete' if status == 'running' else 'execution_missing'}
    if status == 'failed':
        return {'status': 'execution_failed'}
    if status == 'running':
        return {'status': 'execution_running'}
    if status != 'completed':
        raise ValueError('invalid_maintenance_status')
    return {'status': 'execution_completed'}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('run', 'check'))
    parser.add_argument('--restaurant-id', required=True, type=int)
    parser.add_argument('--merchant-id', required=True, type=UUID)
    parser.add_argument('--state-file', required=True, type=Path)
    parser.add_argument('--max-age-seconds', type=int, default=180)
    parser.add_argument('--enable-purge', action='store_true')
    args = parser.parse_args(argv)
    try:
        # A verificação é um CLI só de arquivo: não importa a aplicação ou
        # seu ambiente. O expurgador ainda valida o par no contrato canônico.
        if args.restaurant_id <= 0 or args.restaurant_id in {1, 6} or not args.merchant_id.int:
            raise ValueError('invalid_maintenance_scope')
        cfg = _CommandScope(args.restaurant_id, args.merchant_id)
        if args.action == 'run':
            if not args.enable_purge:
                raise ValueError('purge_opt_in_required')
            result = run_once(args.state_file, cfg)
        else:
            result = check_freshness(args.state_file, cfg, max_age_seconds=args.max_age_seconds)
    except (ValueError, TypeError, KeyError, OSError):
        result = {'status': 'maintenance_configuration_invalid'}
    print(json.dumps(result))
    return 0 if result['status'] in {'execution_completed', 'execution_running', 'execution_already_running'} else 1


if __name__ == '__main__':
    raise SystemExit(main())
