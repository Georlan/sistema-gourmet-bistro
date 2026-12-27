"""Opt-in expiry runner, local freshness check and external alert webhook; no iFood HTTP."""

import argparse
from contextlib import redirect_stdout
from datetime import datetime, timezone
import hashlib
import hmac
from io import StringIO
import fcntl
import json
import os
from pathlib import Path
import socket
from tempfile import NamedTemporaryFile
import time
from typing import NamedTuple, Protocol
from urllib import error as urllib_error, parse as urllib_parse, request as urllib_request
from uuid import UUID

EXIT_OK = 0
EXIT_ALERT_OR_ERROR = 1
EXIT_DELIVERY_FAILED = 2

_WEBHOOK_URL_ENV = 'KOMA_IFOOD_ALERT_WEBHOOK_URL'
_WEBHOOK_SECRET_ENV = 'KOMA_IFOOD_ALERT_WEBHOOK_SECRET'
_WEBHOOK_TIMEOUT_ENV = 'KOMA_IFOOD_ALERT_TIMEOUT_SECONDS'
_WEBHOOK_ATTEMPTS_ENV = 'KOMA_IFOOD_ALERT_MAX_ATTEMPTS'
_WEBHOOK_BACKOFF_ENV = 'KOMA_IFOOD_ALERT_RETRY_BACKOFF_SECONDS'
_WEBHOOK_HEARTBEAT_ENV = 'KOMA_IFOOD_ALERT_HEARTBEAT'


class _Scope(Protocol):
    @property
    def restaurant_id(self) -> int: ...

    @property
    def merchant_id(self) -> UUID: ...


class _CommandScope(NamedTuple):
    restaurant_id: int
    merchant_id: UUID


class _WebhookConfig(NamedTuple):
    url: str
    secret: str | None
    timeout_seconds: float
    max_attempts: int
    retry_backoff_seconds: float


class _NoRedirectHandler(urllib_request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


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
    previous = _load(path, cfg) or {}
    last_completed = _last_completion(previous)
    started = _now().isoformat()
    state = {'version': 1, 'scope': [cfg.restaurant_id, str(cfg.merchant_id)],
             'status': 'running', 'started_at': started, 'finished_at': None,
             'last_completed_at': last_completed}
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
    finished = _now().isoformat()
    state.update(status='completed', finished_at=finished, last_completed_at=finished,
                 expired_projections=count)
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


def _last_completion(state: dict) -> str | None:
    # Accept v1 files written before last_completed_at existed.
    if state.get('status') == 'completed':
        count = state.get('expired_projections')
        if type(count) is not int or count < 0:
            raise ValueError('invalid_completion')
        return state['finished_at']
    return state.get('last_completed_at')


def _heartbeat(path: Path, cfg: _Scope) -> None:
    previous = _load(path, cfg)
    if previous is not None and previous.get('status') != 'monitor':
        raise ValueError('invalid_heartbeat_file')
    _save(path, {'version': 1, 'scope': [cfg.restaurant_id, str(cfg.merchant_id)],
                 'status': 'monitor', 'checked_at': _now().isoformat()})


def watchdog(path: Path, heartbeat: Path, cfg: _Scope, *, max_age_seconds: int) -> dict:
    # Read-only. A fresh check or an in-progress run cannot extend the completion deadline.
    if not 1 <= max_age_seconds <= 3600:
        raise ValueError('invalid_freshness_window')
    state = _load(path, cfg) or {}
    monitor = _load(heartbeat, cfg) or {}
    if monitor and monitor.get('status') != 'monitor':
        raise ValueError('invalid_heartbeat_file')
    now = _now()

    def overdue(stamp):
        if stamp is None:
            return True
        age = (now - datetime.fromisoformat(stamp)).total_seconds()
        if age < 0:
            raise ValueError('future_maintenance_timestamp')
        return age >= max_age_seconds

    alerts = []
    if state.get('status') == 'failed':
        alerts.append('execution_failed')
    elif state.get('status') not in ('running', 'completed') or overdue(_last_completion(state)):
        alerts.append('completion_missing')
    if overdue(monitor.get('checked_at')):
        alerts.append('monitor_missing')
    return {'status': 'watchdog_alert' if alerts else 'watchdog_current', 'alerts': alerts}


def sign_alert_payload(body: bytes, *, secret: str, timestamp: int) -> str:
    if not secret or not isinstance(body, (bytes, bytearray)) or type(timestamp) is not int or timestamp <= 0:
        raise ValueError('invalid_alert_signature_input')
    digest = hmac.new(
        secret.encode('utf-8'),
        f'{timestamp}.'.encode('utf-8') + bytes(body),
        hashlib.sha256,
    ).hexdigest()
    return f'sha256={digest}'


def verify_alert_signature(body: bytes, *, secret: str, timestamp: str | int, signature: str) -> bool:
    try:
        ts = int(timestamp)
        if ts <= 0 or not isinstance(signature, str):
            return False
        expected = sign_alert_payload(body, secret=secret, timestamp=ts)
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(expected, signature)


def _load_webhook_config(env: dict[str, str] | os._Environ[str] | None = None) -> _WebhookConfig | None:
    source = os.environ if env is None else env
    raw_url = (source.get(_WEBHOOK_URL_ENV) or '').strip()
    if not raw_url:
        return None
    parsed = urllib_parse.urlsplit(raw_url)
    if parsed.scheme not in {'http', 'https'} or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError('invalid_webhook_url')
    secret = (source.get(_WEBHOOK_SECRET_ENV) or '').strip() or None
    try:
        timeout = float(source.get(_WEBHOOK_TIMEOUT_ENV, '5.0'))
        max_attempts = int(source.get(_WEBHOOK_ATTEMPTS_ENV, '3'))
        backoff = float(source.get(_WEBHOOK_BACKOFF_ENV, '0.5'))
    except ValueError:
        raise ValueError('invalid_webhook_configuration') from None
    if not (0.5 <= timeout <= 30.0) or not (1 <= max_attempts <= 5) or not (0.0 <= backoff <= 5.0):
        raise ValueError('invalid_webhook_configuration')
    return _WebhookConfig(
        url=raw_url,
        secret=secret,
        timeout_seconds=timeout,
        max_attempts=max_attempts,
        retry_backoff_seconds=backoff,
    )


def build_alert_payload(
    cfg: _Scope,
    result: dict,
    *,
    max_age_seconds: int,
    event: str,
    checked_at: datetime | None = None,
    collector_id: str | None = None,
) -> dict:
    if event not in {'ifood_recovery_watchdog_alert', 'ifood_recovery_watchdog_heartbeat'}:
        raise ValueError('invalid_alert_event')
    raw_collector = (collector_id or socket.gethostname() or 'koma-watchdog').strip()
    safe_collector = ''.join(ch for ch in raw_collector if ch.isalnum() or ch in '._-')[:64] or 'koma-watchdog'
    return {
        'version': 1,
        'event': event,
        'status': str(result['status']),
        'alerts': [str(item) for item in result.get('alerts', ())],
        'scope': {'restaurant_id': int(cfg.restaurant_id), 'merchant_id': str(cfg.merchant_id)},
        'max_age_seconds': int(max_age_seconds),
        'checked_at': (checked_at or _now()).isoformat(),
        'collector_id': safe_collector,
    }


def deliver_alert_webhook(
    webhook: _WebhookConfig,
    payload: dict,
    *,
    sleep=time.sleep,
) -> dict:
    body = json.dumps(payload, separators=(',', ':'), sort_keys=True).encode('utf-8')
    opener = urllib_request.build_opener(_NoRedirectHandler())
    last_status: int | None = None
    last_error = 'delivery_failed'

    for attempt in range(1, webhook.max_attempts + 1):
        headers = {
            'Content-Type': 'application/json',
            'User-Agent': 'koma-ifood-recovery-watchdog/1',
            'X-Koma-Alert-Event': str(payload['event']),
        }
        if webhook.secret is not None:
            timestamp = int(_now().timestamp())
            headers['X-Koma-Alert-Timestamp'] = str(timestamp)
            headers['X-Koma-Alert-Signature'] = sign_alert_payload(
                body, secret=webhook.secret, timestamp=timestamp,
            )
        req = urllib_request.Request(webhook.url, data=body, headers=headers, method='POST')
        try:
            with opener.open(req, timeout=webhook.timeout_seconds) as response:
                status = int(response.getcode())
            if 200 <= status < 300:
                return {
                    'delivered': True,
                    'attempts': attempt,
                    'status_code': status,
                    'signed': webhook.secret is not None,
                    'event': str(payload['event']),
                }
            last_status = status
            last_error = f'http_{status}'
            retryable = status == 429 or status >= 500
        except urllib_error.HTTPError as exc:
            last_status = int(exc.code)
            last_error = f'http_{last_status}'
            retryable = last_status == 429 or last_status >= 500
        except (TimeoutError, socket.timeout):
            last_status = None
            last_error = 'timeout'
            retryable = True
        except urllib_error.URLError as exc:
            last_status = None
            last_error = 'timeout' if isinstance(exc.reason, (TimeoutError, socket.timeout)) else 'connection_error'
            retryable = True
        except OSError:
            last_status = None
            last_error = 'connection_error'
            retryable = True

        if not retryable or attempt >= webhook.max_attempts:
            return {
                'delivered': False,
                'attempts': attempt,
                'status_code': last_status,
                'error': last_error,
                'signed': webhook.secret is not None,
                'event': str(payload['event']),
            }
        delay = webhook.retry_backoff_seconds * (2 ** (attempt - 1))
        if delay > 0:
            sleep(delay)

    return {
        'delivered': False,
        'attempts': webhook.max_attempts,
        'status_code': last_status,
        'error': last_error,
        'signed': webhook.secret is not None,
        'event': str(payload['event']),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('run', 'check', 'watchdog'))
    parser.add_argument('--restaurant-id', required=True, type=int)
    parser.add_argument('--merchant-id', required=True, type=UUID)
    parser.add_argument('--state-file', required=True, type=Path)
    parser.add_argument('--max-age-seconds', type=int, default=180)
    parser.add_argument('--heartbeat-file', type=Path)
    parser.add_argument('--enable-purge', action='store_true')
    parser.add_argument('--send-heartbeat', action='store_true')
    args = parser.parse_args(argv)
    try:
        # A verificação é um CLI só de arquivo: não importa a aplicação ou
        # seu ambiente. O expurgador ainda valida o par no contrato canônico.
        if args.restaurant_id <= 0 or args.restaurant_id in {1, 6} or not args.merchant_id.int:
            raise ValueError('invalid_maintenance_scope')
        if args.send_heartbeat and args.action != 'watchdog':
            raise ValueError('invalid_heartbeat_option')
        cfg = _CommandScope(args.restaurant_id, args.merchant_id)
        if args.heartbeat_file is not None:
            if args.action == 'run' or args.heartbeat_file.resolve() in {
                args.state_file.resolve(), args.state_file.with_suffix(args.state_file.suffix + '.lock').resolve()
            }:
                raise ValueError('invalid_heartbeat_path')
        if args.action == 'watchdog':
            if args.heartbeat_file is None:
                raise ValueError('missing_heartbeat_path')
            webhook = _load_webhook_config()
            result = watchdog(args.state_file, args.heartbeat_file, cfg, max_age_seconds=args.max_age_seconds)
            if webhook is not None:
                send_heartbeat = args.send_heartbeat or os.environ.get(_WEBHOOK_HEARTBEAT_ENV) == '1'
                if result['status'] == 'watchdog_alert':
                    payload = build_alert_payload(
                        cfg, result, max_age_seconds=args.max_age_seconds,
                        event='ifood_recovery_watchdog_alert',
                    )
                    result['alert_delivery'] = deliver_alert_webhook(webhook, payload)
                elif send_heartbeat:
                    payload = build_alert_payload(
                        cfg, result, max_age_seconds=args.max_age_seconds,
                        event='ifood_recovery_watchdog_heartbeat',
                    )
                    result['alert_delivery'] = deliver_alert_webhook(webhook, payload)
        elif args.action == 'run':
            if not args.enable_purge:
                raise ValueError('purge_opt_in_required')
            result = run_once(args.state_file, cfg)
        else:
            result = check_freshness(args.state_file, cfg, max_age_seconds=args.max_age_seconds)
            if args.heartbeat_file is not None:
                _heartbeat(args.heartbeat_file, cfg)
    except (ValueError, TypeError, KeyError, OSError):
        result = {'status': 'maintenance_configuration_invalid'}
    print(json.dumps(result))
    delivery = result.get('alert_delivery')
    if isinstance(delivery, dict) and delivery.get('delivered') is False:
        return EXIT_DELIVERY_FAILED
    if result['status'] in {'execution_completed', 'execution_running', 'execution_already_running', 'watchdog_current'}:
        return EXIT_OK
    return EXIT_ALERT_OR_ERROR


if __name__ == '__main__':
    raise SystemExit(main())
