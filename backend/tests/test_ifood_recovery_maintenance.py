"""Independent scheduler health is local and must never authenticate to iFood."""
from datetime import datetime, timedelta, timezone
import json
from uuid import uuid4

import pytest

from app.services.ifood_pilot import IfoodPilotConfig
from scripts import ifood_recovery_maintenance as maintenance
from test_ifood_order_recovery import recovery


@pytest.fixture
def scope():
    return IfoodPilotConfig(99091, uuid4())


def test_check_never_runs_purge_and_detects_absent_execution(tmp_path, scope, monkeypatch, capsys):
    args = ['check', '--restaurant-id', str(scope.restaurant_id), '--merchant-id', str(scope.merchant_id),
            '--state-file', str(tmp_path / 'state.json')]
    monkeypatch.setattr(maintenance, 'run_once', lambda *a, **kw: pytest.fail('watchdog must not run purge'))
    assert maintenance.main(args) == 1
    assert json.loads(capsys.readouterr().out) == {'status': 'execution_missing'}


def test_scheduled_success_failure_and_missed_next_run(tmp_path, scope, monkeypatch):
    path = tmp_path / 'state.json'
    started = datetime(2026, 12, 22, 12, tzinfo=timezone.utc)
    monkeypatch.setattr(maintenance, '_now', lambda: started)
    calls = []
    def purge(args):
        calls.append(args)
        print(json.dumps({'expired_projections': 2}))
        return 0
    assert maintenance.run_once(path, scope, purge=purge) == {'status': 'execution_completed', 'expired_projections': 2}
    assert maintenance.check_freshness(path, scope, max_age_seconds=180) == {'status': 'execution_completed'}
    assert calls == [['--restaurant-id', str(scope.restaurant_id), '--merchant-id', str(scope.merchant_id)]]
    assert maintenance.run_once(path, scope, purge=lambda _: 1) == {'status': 'execution_failed'}
    assert maintenance.check_freshness(path, scope, max_age_seconds=180) == {'status': 'execution_failed'}
    monkeypatch.setattr(maintenance, '_now', lambda: started + timedelta(seconds=181))
    assert maintenance.check_freshness(path, scope, max_age_seconds=180) == {'status': 'execution_missing'}
    assert len(calls) == 1


def test_crashed_execution_does_not_look_successful(tmp_path, scope, monkeypatch):
    path = tmp_path / 'state.json'
    now = datetime(2026, 12, 22, 12, tzinfo=timezone.utc)
    monkeypatch.setattr(maintenance, '_now', lambda: now)
    def killed(_):
        raise SystemExit(137)
    with pytest.raises(SystemExit):
        maintenance.run_once(path, scope, purge=killed)
    assert maintenance.check_freshness(path, scope, max_age_seconds=180) == {'status': 'execution_running'}
    monkeypatch.setattr(maintenance, '_now', lambda: now + timedelta(seconds=181))
    assert maintenance.check_freshness(path, scope, max_age_seconds=180) == {'status': 'execution_incomplete'}


def test_other_scope_never_mutates_or_purges(tmp_path, scope):
    path = tmp_path / 'state.json'
    wrong = IfoodPilotConfig(scope.restaurant_id + 1, uuid4())
    maintenance.run_once(path, scope, purge=lambda _: (print('{"expired_projections":0}') or 0))
    before = path.read_bytes()
    with pytest.raises(ValueError):
        maintenance.run_once(path, wrong, purge=lambda _: pytest.fail('wrong store must not execute'))
    assert path.read_bytes() == before


@pytest.mark.parametrize('result', ['not json', '{"expired_projections":true}', '{"expired_projections":-1}'])
def test_unconfirmed_or_malformed_result_is_not_success(tmp_path, scope, result):
    def broken(_):
        print(result)
        return 0
    assert maintenance.run_once(tmp_path / 'state.json', scope, purge=broken) == {'status': 'execution_failed'}


def test_default_run_requires_explicit_opt_in_before_work(tmp_path, scope, monkeypatch, capsys):
    monkeypatch.setattr(maintenance, 'run_once', lambda *a, **kw: pytest.fail('disabled by default'))
    assert maintenance.main(['run', '--restaurant-id', str(scope.restaurant_id),
        '--merchant-id', str(scope.merchant_id), '--state-file', str(tmp_path / 'state.json')]) == 1
    assert json.loads(capsys.readouterr().out) == {'status': 'maintenance_configuration_invalid'}
    assert not (tmp_path / 'state.json').exists()


def test_parallel_invocation_keeps_original_ledger_and_does_not_purge_twice(tmp_path, scope):
    import fcntl
    path = tmp_path / 'state.json'
    with path.with_suffix('.json.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        assert maintenance.run_once(path, scope, purge=lambda _: pytest.fail('duplicate purge')) == {
            'status': 'execution_already_running'}
        assert not path.exists()


def test_wrapper_runs_existing_purge_without_pilot_or_provider(recovery, tmp_path, monkeypatch):
    from datetime import datetime, timedelta
    from app.models import IfoodOrderRecovery
    from app.database import SessionLocal
    cfg, oid, api, fetch = recovery
    fetch()
    class Future(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime.now(tz) + timedelta(minutes=9)
    monkeypatch.setattr('app.services.ifood_order_recovery.datetime', Future)
    monkeypatch.delenv('KOMA_IFOOD_PILOT_ENABLED', raising=False)
    monkeypatch.delenv('KOMA_IFOOD_CLIENT_ID', raising=False)
    monkeypatch.delenv('KOMA_IFOOD_CLIENT_SECRET', raising=False)
    path = tmp_path / 'state.json'
    assert maintenance.run_once(path, cfg) == {'status': 'execution_completed', 'expired_projections': 1}
    assert maintenance.run_once(path, cfg) == {'status': 'execution_completed', 'expired_projections': 0}
    assert maintenance.check_freshness(path, cfg, max_age_seconds=180) == {'status': 'execution_completed'}
    with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
        assert db.get(IfoodOrderRecovery, (cfg.restaurant_id, str(cfg.merchant_id), str(oid))).ciphertext is None
    assert api.calls == 1  # fixture setup only; maintenance never asks iFood for another detail.


def test_check_stands_alone_without_app_secrets(scope, tmp_path):
    from pathlib import Path
    import subprocess
    import sys

    backend = Path(__file__).resolve().parents[1]
    result = subprocess.run(
        [sys.executable, '-m', 'scripts.ifood_recovery_maintenance', 'check',
         '--restaurant-id', str(scope.restaurant_id), '--merchant-id', str(scope.merchant_id),
         '--state-file', str(tmp_path / 'unstarted.json')],
        cwd=tmp_path, env={'PYTHONPATH': str(backend)}, capture_output=True, text=True, timeout=10,
    )
    assert result.returncode == 1
    assert json.loads(result.stdout) == {'status': 'execution_missing'}
    assert not result.stderr


def test_watchdog_uses_completion_not_exit_code_or_read_time(tmp_path, scope, monkeypatch, capsys):
    import fcntl
    path = tmp_path / 'state'
    heartbeat = tmp_path / 'monitor'
    start = datetime(2026, 12, 27, tzinfo=timezone.utc)
    clock = start
    monkeypatch.setattr(maintenance, '_now', lambda: clock)

    def cli(action, expected=0):
        args = [action, '--state-file', str(path), '--restaurant-id', str(scope.restaurant_id),
                '--merchant-id', str(scope.merchant_id), '--max-age-seconds', '120']
        args += ['--enable-purge'] if action == 'run' else ['--heartbeat-file', str(heartbeat)]
        assert maintenance.main(args) == expected
        return json.loads(capsys.readouterr().out)

    def purge(_):
        print('{"expired_projections": 0}')
        return 0

    assert cli('watchdog', 1)['alerts'] == ['completion_missing', 'monitor_missing']
    maintenance.run_once(path, scope, purge=purge)
    assert cli('check')['status'] == 'execution_completed'
    assert cli('watchdog')['alerts'] == []
    clock += timedelta(seconds=119)
    before = path.read_bytes()
    with path.with_suffix('.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        assert cli('run')['status'] == 'execution_already_running'
    assert cli('check')['status'] == 'execution_completed'
    assert before == path.read_bytes()

    def interrupted(_):
        raise SystemExit(137)

    with pytest.raises(SystemExit):
        maintenance.run_once(path, scope, purge=interrupted)
    clock += timedelta(seconds=1)
    assert cli('check')['status'] == 'execution_running'
    assert cli('watchdog', 1)['alerts'] == ['completion_missing']
    clock += timedelta(seconds=120)
    maintenance.run_once(path, scope, purge=purge)
    assert cli('watchdog', 1)['alerts'] == ['monitor_missing']
    assert cli('watchdog', 1)['alerts'] == ['monitor_missing']
    assert cli('check')['status'] == 'execution_completed'
    assert cli('watchdog')['alerts'] == []
    maintenance.run_once(path, scope, purge=lambda _: 1)
    assert cli('check', 1)['status'] == 'execution_failed'
    assert cli('watchdog', 1)['alerts'] == ['execution_failed']


def test_monitor_cannot_replace_ledger_lock_or_foreign_heartbeat(tmp_path, scope):
    path = tmp_path / 'state'
    foreign = tmp_path / 'other'
    maintenance._heartbeat(foreign, IfoodPilotConfig(scope.restaurant_id + 1, uuid4()))
    before = foreign.read_bytes()
    for dest in [path, path.with_suffix('.lock'), foreign]:
        assert maintenance.main(['check', '--restaurant-id', str(scope.restaurant_id),
            '--merchant-id', str(scope.merchant_id), '--state-file', str(path),
            '--heartbeat-file', str(dest)]) == 1
    assert not path.exists() and not path.with_suffix('.lock').exists()
    assert foreign.read_bytes() == before


def _spawn_independent_http_receiver(tmp_path, *, fail_first: int = 0, always_status: int = 200, delay_seconds: float = 0.0):
    """Start an isolated HTTP receiver in a separate OS process (no mocks)."""
    import subprocess
    import sys

    received_log = tmp_path / 'received.jsonl'
    port_file = tmp_path / 'port.txt'
    server_script = tmp_path / 'receiver_server.py'
    server_script.write_text(
        """
import json, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

log_path = Path(sys.argv[1])
port_path = Path(sys.argv[2])
fail_first = int(sys.argv[3])
always_status = int(sys.argv[4])
delay_seconds = float(sys.argv[5])
counter = {'n': 0}

class Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return

    def do_POST(self):
        length = int(self.headers.get('Content-Length', '0'))
        body = self.rfile.read(length)
        if delay_seconds > 0:
            time.sleep(delay_seconds)
        counter['n'] += 1
        entry = {
            'path': self.path,
            'headers': {k.lower(): v for k, v in self.headers.items()},
            'raw_body': body.decode('utf-8'),
        }
        with log_path.open('a', encoding='utf-8') as fh:
            fh.write(json.dumps(entry) + '\\n')
        status = 503 if counter['n'] <= fail_first else always_status
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(b'{"ok":true}')

server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
port_path.write_text(str(server.server_address[1]), encoding='utf-8')
server.serve_forever()
""".strip(),
        encoding='utf-8',
    )
    proc = subprocess.Popen(
        [sys.executable, str(server_script), str(received_log), str(port_file),
         str(fail_first), str(always_status), str(delay_seconds)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    import time
    deadline = time.monotonic() + 5.0
    while not port_file.exists() and time.monotonic() < deadline:
        time.sleep(0.02)
    assert port_file.exists(), 'independent HTTP receiver did not start in time'
    port = int(port_file.read_text(encoding='utf-8').strip())
    return proc, f'http://127.0.0.1:{port}/alerts', received_log


def test_external_webhook_delivers_purge_stop_monitor_stop_and_heartbeat_with_hmac(tmp_path, scope):
    from pathlib import Path
    import subprocess
    import sys

    backend = Path(__file__).resolve().parents[1]
    state = tmp_path / 'state.json'
    heartbeat = tmp_path / 'monitor.json'
    secret = 'synthetic-webhook-hmac-secret-99'
    proc, url, received_log = _spawn_independent_http_receiver(tmp_path)
    try:
        base_env = {
            'PYTHONPATH': str(backend),
            'KOMA_IFOOD_ALERT_WEBHOOK_URL': url,
            'KOMA_IFOOD_ALERT_WEBHOOK_SECRET': secret,
            'KOMA_IFOOD_ALERT_TIMEOUT_SECONDS': '2.0',
            'KOMA_IFOOD_ALERT_MAX_ATTEMPTS': '2',
            'KOMA_IFOOD_ALERT_RETRY_BACKOFF_SECONDS': '0.05',
        }

        def run_cli(extra_args, *, extra_env=None):
            env = {**base_env, **(extra_env or {})}
            return subprocess.run(
                [sys.executable, '-m', 'scripts.ifood_recovery_maintenance', 'watchdog',
                 '--restaurant-id', str(scope.restaurant_id), '--merchant-id', str(scope.merchant_id),
                 '--state-file', str(state), '--heartbeat-file', str(heartbeat),
                 '--max-age-seconds', '120', *extra_args],
                cwd=tmp_path, env=env, capture_output=True, text=True, timeout=10,
            )

        now = datetime.now(timezone.utc)
        fresh = now.isoformat()
        stale = (now - timedelta(seconds=180)).isoformat()

        # 1) Parada do expurgo (completion_missing), monitor ativo
        state.write_text(json.dumps({
            'version': 1, 'scope': [scope.restaurant_id, str(scope.merchant_id)],
            'status': 'completed', 'started_at': stale, 'finished_at': stale,
            'last_completed_at': stale, 'expired_projections': 0,
        }))
        heartbeat.write_text(json.dumps({
            'version': 1, 'scope': [scope.restaurant_id, str(scope.merchant_id)],
            'status': 'monitor', 'checked_at': fresh,
        }))
        res_purge_stop = run_cli([])
        assert res_purge_stop.returncode == maintenance.EXIT_ALERT_OR_ERROR
        assert not res_purge_stop.stderr
        assert secret not in res_purge_stop.stdout and url not in res_purge_stop.stdout
        out_purge = json.loads(res_purge_stop.stdout)
        assert out_purge['status'] == 'watchdog_alert'
        assert out_purge['alerts'] == ['completion_missing']
        assert out_purge['alert_delivery'] == {
            'delivered': True, 'attempts': 1, 'status_code': 200,
            'signed': True, 'event': 'ifood_recovery_watchdog_alert',
        }

        # 2) Parada do monitor (monitor_missing), expurgo recente
        state.write_text(json.dumps({
            'version': 1, 'scope': [scope.restaurant_id, str(scope.merchant_id)],
            'status': 'completed', 'started_at': fresh, 'finished_at': fresh,
            'last_completed_at': fresh, 'expired_projections': 1,
        }))
        heartbeat.write_text(json.dumps({
            'version': 1, 'scope': [scope.restaurant_id, str(scope.merchant_id)],
            'status': 'monitor', 'checked_at': stale,
        }))
        res_monitor_stop = run_cli([])
        assert res_monitor_stop.returncode == maintenance.EXIT_ALERT_OR_ERROR
        out_mon = json.loads(res_monitor_stop.stdout)
        assert out_mon['alerts'] == ['monitor_missing']
        assert out_mon['alert_delivery']['delivered'] is True

        # 3) Tudo saudável + heartbeat de auto-supervisão do coletor
        heartbeat.write_text(json.dumps({
            'version': 1, 'scope': [scope.restaurant_id, str(scope.merchant_id)],
            'status': 'monitor', 'checked_at': fresh,
        }))
        res_hb = run_cli(['--send-heartbeat'])
        assert res_hb.returncode == maintenance.EXIT_OK
        out_hb = json.loads(res_hb.stdout)
        assert out_hb['status'] == 'watchdog_current'
        assert out_hb['alerts'] == []
        assert out_hb['alert_delivery'] == {
            'delivered': True, 'attempts': 1, 'status_code': 200,
            'signed': True, 'event': 'ifood_recovery_watchdog_heartbeat',
        }

        # Verificar entregas reais gravadas pelo processo receptor independente
        deliveries = [json.loads(line) for line in received_log.read_text(encoding='utf-8').splitlines()]
        assert len(deliveries) == 3
        allowed_keys = {'version', 'event', 'status', 'alerts', 'scope', 'max_age_seconds', 'checked_at', 'collector_id'}
        for item in deliveries:
            raw_bytes = item['raw_body'].encode('utf-8')
            sig = item['headers']['x-koma-alert-signature']
            ts = item['headers']['x-koma-alert-timestamp']
            assert maintenance.verify_alert_signature(raw_bytes, secret=secret, timestamp=ts, signature=sig)
            assert not maintenance.verify_alert_signature(raw_bytes + b' ', secret=secret, timestamp=ts, signature=sig)
            assert secret not in item['raw_body'] and url not in item['raw_body']
            payload = json.loads(item['raw_body'])
            assert set(payload.keys()) == allowed_keys
            assert payload['scope'] == {'restaurant_id': scope.restaurant_id, 'merchant_id': str(scope.merchant_id)}

        assert deliveries[0]['headers']['x-koma-alert-event'] == 'ifood_recovery_watchdog_alert'
        assert json.loads(deliveries[0]['raw_body'])['alerts'] == ['completion_missing']
        assert json.loads(deliveries[1]['raw_body'])['alerts'] == ['monitor_missing']
        assert deliveries[2]['headers']['x-koma-alert-event'] == 'ifood_recovery_watchdog_heartbeat'
        assert json.loads(deliveries[2]['raw_body'])['alerts'] == []
    finally:
        proc.terminate()
        proc.wait(timeout=5)


def test_external_webhook_retries_transient_503_and_fails_safely_when_unavailable(tmp_path, scope, monkeypatch, capsys):
    import socket

    state = tmp_path / 'state.json'
    heartbeat = tmp_path / 'monitor.json'
    proc, url, _ = _spawn_independent_http_receiver(tmp_path, fail_first=1, always_status=200)
    try:
        monkeypatch.setenv('KOMA_IFOOD_ALERT_WEBHOOK_URL', url)
        monkeypatch.delenv('KOMA_IFOOD_ALERT_WEBHOOK_SECRET', raising=False)
        monkeypatch.setenv('KOMA_IFOOD_ALERT_MAX_ATTEMPTS', '3')
        monkeypatch.setenv('KOMA_IFOOD_ALERT_RETRY_BACKOFF_SECONDS', '0.02')
        code = maintenance.main([
            'watchdog', '--restaurant-id', str(scope.restaurant_id), '--merchant-id', str(scope.merchant_id),
            '--state-file', str(state), '--heartbeat-file', str(heartbeat), '--max-age-seconds', '120',
        ])
        assert code == maintenance.EXIT_ALERT_OR_ERROR
        out = json.loads(capsys.readouterr().out)
        assert out['alert_delivery'] == {
            'delivered': True, 'attempts': 2, 'status_code': 200,
            'signed': False, 'event': 'ifood_recovery_watchdog_alert',
        }
    finally:
        proc.terminate()
        proc.wait(timeout=5)

    # Destino indisponível (porta fechada): falha segura com código de saída 2 e sem vazar URL/segredo
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(('127.0.0.1', 0))
        closed_port = sock.getsockname()[1]
    closed_url = f'http://127.0.0.1:{closed_port}/unreachable'
    secret = 'secret-must-never-leak'
    monkeypatch.setenv('KOMA_IFOOD_ALERT_WEBHOOK_URL', closed_url)
    monkeypatch.setenv('KOMA_IFOOD_ALERT_WEBHOOK_SECRET', secret)
    monkeypatch.setenv('KOMA_IFOOD_ALERT_MAX_ATTEMPTS', '2')
    monkeypatch.setenv('KOMA_IFOOD_ALERT_RETRY_BACKOFF_SECONDS', '0.01')
    code = maintenance.main([
        'watchdog', '--restaurant-id', str(scope.restaurant_id), '--merchant-id', str(scope.merchant_id),
        '--state-file', str(state), '--heartbeat-file', str(heartbeat), '--max-age-seconds', '120',
    ])
    raw_out = capsys.readouterr().out
    assert code == maintenance.EXIT_DELIVERY_FAILED
    assert closed_url not in raw_out and secret not in raw_out
    out = json.loads(raw_out)
    assert out['status'] == 'watchdog_alert'
    assert out['alert_delivery'] == {
        'delivered': False, 'attempts': 2, 'status_code': None,
        'error': 'connection_error', 'signed': True, 'event': 'ifood_recovery_watchdog_alert',
    }


@pytest.mark.parametrize('bad_url', ['file:///etc/passwd', 'ftp://example.com/hook', 'https://user:pass@example.com/hook', 'not-a-url'])
def test_external_webhook_rejects_invalid_url_configuration(tmp_path, scope, monkeypatch, capsys, bad_url):
    monkeypatch.setenv('KOMA_IFOOD_ALERT_WEBHOOK_URL', bad_url)
    code = maintenance.main([
        'watchdog', '--restaurant-id', str(scope.restaurant_id), '--merchant-id', str(scope.merchant_id),
        '--state-file', str(tmp_path / 'state.json'), '--heartbeat-file', str(tmp_path / 'monitor.json'),
    ])
    assert code == maintenance.EXIT_ALERT_OR_ERROR
    assert json.loads(capsys.readouterr().out) == {'status': 'maintenance_configuration_invalid'}
