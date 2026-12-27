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
