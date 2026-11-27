import json
import os
import subprocess
import sys
from datetime import timedelta

import pytest

from max_agent.db.models import TaskRow, utcnow
from max_agent.db.session import reset_engine, session_scope
from max_agent.desktop_bridge import DesktopBridge
from max_agent.kernel.errors import StaleFenceError


@pytest.fixture
def bridge(tmp_path, monkeypatch):
    reset_engine()
    monkeypatch.delenv('MAX_AGENT_DATABASE_URL', raising=False)
    monkeypatch.setenv('MAX_AGENT_DB_PATH', str(tmp_path / 'tasks.db'))
    instance = DesktopBridge()
    instance.test_workspace = str(tmp_path)
    yield instance
    reset_engine()


def create(bridge, rules=None):
    return bridge.call('create', {'goal': '检查代码', 'workspace': bridge.test_workspace, 'sessionId': 'session-1',
                                  'criteria_description': '用户确认代码安全', 'acceptance_criteria': rules or []})


def test_real_claim_finalize_and_aer(bridge):
    task = create(bridge, ['worker_ok'])
    assert task['worker_kind'] == 'desktop_codex_sdk'
    assert task['worker_payload']['criteria_description'] == '用户确认代码安全'
    assert task['worker_payload']['worker_adapter'] == 'desktop_codex_sdk'
    task_id = task['id']
    assert bridge.call('claim', {'task_id': task_id})['status'] == 'running'
    with pytest.raises(ValueError, match='running'):
        bridge.call('review', {'task_id': task_id, 'note': '尚未完成'})
    assert bridge.call('heartbeat', {'task_id': task_id})['status'] == 'running'
    bridge.call('tool', {'task_id': task_id, 'name': 'read_file'})
    assert bridge.call('observation', {'task_id': task_id, 'outcome': 'turn_finished'})['recorded']
    assert bridge.call('get', {'task_id': task_id})['status'] == 'running'
    result = bridge.call('finalize', {'task_id': task_id, 'ok': True, 'summary': '执行完成'})
    assert result['status'] == 'succeeded'
    review = bridge.call('review', {'task_id': task_id, 'note': '已手工检查'})
    assert review['task']['status'] == 'succeeded'
    events = bridge.call('events', {'task_id': task_id})['events']
    assert any(event['event_type'] == 'tool_call' for event in events)
    assert any(event['event_type'] == 'verification' for event in events)
    assert any(event['event_type'] == 'human_review' and event['payload']['note'] == '已手工检查' for event in events)
    trace = bridge.call('trace', {'task_id': task_id})
    assert trace
    assert bridge.call('retry_aer', {}) is not None


def test_preflight_checks_lease_policy_and_commits_denials(bridge):
    task = create(bridge)
    task_id = task['id']
    assert bridge.call('preflight', {'task_id': task_id, 'name': 'rea.inspect_artifact'})['allowed'] is False
    bridge.call('claim', {'task_id': task_id})
    assert bridge.call('preflight', {'task_id': task_id, 'name': 'cloud_team.ask_cloud_agent'}) == {'allowed': True, 'reason': None}
    with session_scope() as session:
        session.get(TaskRow, task_id).approval_decision = 'rejected'
    denied = bridge.call('preflight', {'task_id': task_id, 'name': 'rea.delete_item'})
    assert denied == {'allowed': False, 'reason': 'approval rejected'}
    with session_scope() as session:
        session.get(TaskRow, task_id).lease_expires_at = utcnow() - timedelta(seconds=1)
    assert bridge.call('preflight', {'task_id': task_id, 'name': 'local_browser.browser_open'})['allowed'] is False
    events = bridge.call('events', {'task_id': task_id})['events']
    checks = [event for event in events if event['payload'].get('phase') == 'preflight']
    assert [event['payload']['decision'] for event in checks] == ['deny', 'allow', 'deny', 'deny']
    assert all('args' not in event['payload'] for event in checks)
    exports = bridge.call('trace', {'task_id': task_id})['exports']
    assert all(any(row['event_id'] == event['id'] for row in exports) for event in checks)


def test_file_rule_is_scoped_to_task_workspace(bridge, tmp_path):
    (tmp_path / 'result.txt').write_text('fixture', encoding='utf-8')
    task = create(bridge, ['file_exists:result.txt'])
    assert task['acceptance_criteria'] == [f'file_exists:{tmp_path / "result.txt"}']
    bridge.call('claim', {'task_id': task['id']})
    assert bridge.call('finalize', {'task_id': task['id'], 'ok': True, 'summary': 'done'})['status'] == 'succeeded'
    missing = bridge.call('create', {'goal': 'missing', 'workspace': str(tmp_path), 'sessionId': 'missing',
                                     'acceptance_criteria': ['file_exists:not-present.txt']})
    bridge.call('claim', {'task_id': missing['id']})
    assert bridge.call('finalize', {'task_id': missing['id'], 'ok': True, 'summary': 'done'})['status'] != 'succeeded'
    with pytest.raises(ValueError, match='within the task workspace'):
        bridge.call('create', {'goal': 'escape', 'workspace': str(tmp_path), 'sessionId': 'escape',
                               'acceptance_criteria': ['file_exists:../outside.txt']})


def test_file_rule_rejects_symlink_replaced_after_creation(bridge, tmp_path):
    workspace = tmp_path / 'workspace'
    workspace.mkdir()
    outside = tmp_path / 'outside.txt'
    outside.write_text('external', encoding='utf-8')
    task = bridge.call('create', {'goal': 'audit', 'workspace': str(workspace), 'sessionId': 'symlink',
                                  'acceptance_criteria': ['file_exists:result.txt']})
    try:
        (workspace / 'result.txt').symlink_to(outside)
    except OSError:
        pytest.skip('host does not allow creation of symbolic links')
    bridge.call('claim', {'task_id': task['id']})
    result = bridge.call('finalize', {'task_id': task['id'], 'ok': True, 'summary': 'done'})
    assert result['status'] != 'succeeded'


def test_natural_language_is_not_a_rule_and_failed_worker_is_not_success(bridge):
    with pytest.raises(ValueError, match='explicit verifier'):
        create(bridge, ['代码安全'])
    task_id = create(bridge)['id']
    bridge.call('claim', {'task_id': task_id})
    result = bridge.call('finalize', {'task_id': task_id, 'ok': False, 'summary': '', 'error': 'failed'})
    assert result['status'] == 'failed'


def test_cancel_revokes_claim_and_late_finalize_is_rejected(bridge):
    task_id = create(bridge)['id']
    bridge.call('claim', {'task_id': task_id})
    assert bridge.call('cancel', {'task_id': task_id})['status'] == 'cancelled'
    with pytest.raises(ValueError, match='no active claim'):
        bridge.call('finalize', {'task_id': task_id, 'ok': True, 'summary': 'late'})


def test_generic_worker_does_not_claim_desktop_tasks(bridge):
    from max_agent.kernel.scheduler import Scheduler
    task = create(bridge)
    scheduler = Scheduler(session_factory=bridge.scheduler.session_factory)
    assert scheduler.run_queue(max_tasks=1) == []
    with pytest.raises(ValueError, match='desktop worker'):
        scheduler.run_one(task['id'])
    unchanged = bridge.call('get', {'task_id': task['id']})
    assert unchanged['status'] == 'ready'
    assert unchanged['attempts'] == 0


def test_desktop_dependency_waits_for_real_verification(bridge):
    first = bridge.call('create', {'goal': 'first', 'workspace': bridge.test_workspace, 'sessionId': 'first'})
    second = bridge.call('create', {'goal': 'second', 'workspace': bridge.test_workspace, 'sessionId': 'second',
                                     'dependencies': [first['id']], 'priority': 50})
    assert second['status'] == 'blocked'
    assert second['dependencies'] == [first['id']]
    with pytest.raises(ValueError, match='not claimed'):
        bridge.call('claim', {'task_id': second['id']})
    bridge.call('claim', {'task_id': first['id']})
    bridge.call('finalize', {'task_id': first['id'], 'ok': True, 'summary': 'done'})
    assert bridge.call('get', {'task_id': second['id']})['status'] == 'ready'
    assert bridge.call('claim', {'task_id': second['id']})['status'] == 'running'
    with pytest.raises(ValueError, match='unknown dependency'):
        bridge.call('create', {'goal': 'bad', 'workspace': bridge.test_workspace, 'sessionId': 'bad',
                               'dependencies': ['not-a-task']})


def test_auto_queue_only_selects_explicit_ready_desktop_tasks(bridge):
    first = bridge.call('create', {'goal': 'first', 'workspace': bridge.test_workspace, 'sessionId': 'first'})
    blocked = bridge.call('create', {'goal': 'blocked', 'workspace': bridge.test_workspace, 'sessionId': 'blocked',
                                     'dependencies': [first['id']], 'auto_run': True})
    queue = bridge.call('auto_queue', {})
    assert queue['pending'] is True and queue['next'] is None
    bridge.call('claim', {'task_id': first['id']})
    bridge.call('finalize', {'task_id': first['id'], 'ok': True, 'summary': 'done'})
    queue = bridge.call('auto_queue', {})
    assert queue['next']['id'] == blocked['id']
    assert bridge.call('auto_queue', {'exclude_ids': [blocked['id']]}) == {'pending': True, 'next': None}
    bridge.call('claim', {'task_id': blocked['id']})
    bridge.call('finalize', {'task_id': blocked['id'], 'ok': True, 'summary': 'done'})
    assert bridge.call('auto_queue', {}) == {'pending': False, 'next': None}


def test_concurrent_claims_and_migration_metadata(bridge):
    tasks = [bridge.call('create', {'goal': f'task {i}', 'workspace': bridge.test_workspace, 'sessionId': f's{i}',
                                    'legacy_task_id': f'old-{i}', 'legacy_status': 'verified'}) for i in range(4)]
    assert tasks[0]['worker_payload']['legacy_task_id'] == 'old-0'
    assert tasks[0]['worker_payload']['legacy_status'] == 'verified'
    assert tasks[0]['status'] == 'ready'
    assert tasks[0]['idempotency_key'] is None
    for task in tasks[:3]:
        assert bridge.call('claim', {'task_id': task['id']})['status'] == 'running'
    with pytest.raises(Exception):
        bridge.call('claim', {'task_id': tasks[3]['id']})
    with pytest.raises(ValueError, match='idempotency'):
        bridge.call('create', {'goal': 'x', 'workspace': bridge.test_workspace, 'sessionId': 's', 'idempotency_key': 'key'})


def test_timeout_is_kernel_classified_and_not_premature(bridge):
    task = bridge.call('create', {'goal': '超时测试', 'workspace': bridge.test_workspace, 'sessionId': 's', 'timeout_seconds': 1})
    task_id = task['id']
    bridge.call('claim', {'task_id': task_id})
    with pytest.raises(ValueError, match='not elapsed'):
        bridge.call('timeout', {'task_id': task_id})
    bridge.started[task_id] -= 2
    result = bridge.call('timeout', {'task_id': task_id})
    assert result['failure_class'] == 'timeout'
    assert result['status'] != 'succeeded'
    with pytest.raises(ValueError, match='no active claim'):
        bridge.call('finalize', {'task_id': task_id, 'ok': True, 'summary': 'late'})


def test_expired_side_effect_lease_does_not_auto_retry(bridge):
    task_id = create(bridge)['id']
    bridge.call('claim', {'task_id': task_id})
    with session_scope() as session:
        session.get(TaskRow, task_id).lease_expires_at = utcnow() - timedelta(seconds=1)
    result = bridge.call('recover', {})
    assert len(result) == 1
    assert result[0]['status'] == 'blocked'
    assert task_id not in bridge.claims


@pytest.mark.parametrize('method,parameters,error_type', [
    ('observation', {'outcome': 'turn_finished'}, ValueError),
    ('tool', {'name': 'read_file'}, StaleFenceError),
    ('finalize', {'ok': True, 'summary': 'late'}, StaleFenceError),
    ('timeout', {}, StaleFenceError),
])
def test_expired_lease_rejects_mutations_without_recording_success(bridge, method, parameters, error_type):
    task = bridge.call('create', {'goal': '租约过期', 'workspace': bridge.test_workspace, 'sessionId': 's',
                                  'timeout_seconds': 1 if method == 'timeout' else 300})
    task_id = task['id']
    bridge.call('claim', {'task_id': task_id})
    with session_scope() as session:
        session.get(TaskRow, task_id).lease_expires_at = utcnow() - timedelta(seconds=1)
    if method == 'timeout':
        bridge.started[task_id] -= 2
    before = bridge.call('events', {'task_id': task_id})['events']
    with pytest.raises(error_type):
        bridge.call(method, {'task_id': task_id, **parameters})
    after = bridge.call('events', {'task_id': task_id})['events']
    assert after[:-1] == before
    assert after[-1]['event_type'] == 'fencing_rejected'
    assert after[-1]['payload']['operation'] == method
    assert any(item['event_id'] == after[-1]['id'] for item in bridge.call('trace', {'task_id': task_id})['exports'])
    assert bridge.call('get', {'task_id': task_id})['status'] == 'running'
    assert bridge.call('recover', {})[0]['status'] == 'blocked'


def test_find_legacy_is_exact_unbounded_and_rejects_duplicate(bridge, monkeypatch):
    from max_agent.kernel.service import TaskService
    monkeypatch.setattr(TaskService, 'list_tasks', lambda *args, **kwargs: pytest.fail('list must not be used'))
    assert bridge.call('find_legacy', {'legacy_task_id': 'legacy-1001'}) is None
    params = {'goal': 'old', 'workspace': bridge.test_workspace, 'sessionId': 's', 'legacy_task_id': 'legacy-1001'}
    task = bridge.call('create', params)
    assert bridge.call('find_legacy', {'legacy_task_id': 'legacy-1001'})['id'] == task['id']
    assert bridge.call('find_legacy', {'legacy_task_id': 'legacy-100'}) is None
    bridge.call('create', {**params, 'sessionId': 's2'})
    with pytest.raises(ValueError, match='duplicate'):
        bridge.call('find_legacy', {'legacy_task_id': 'legacy-1001'})


def test_find_session_does_not_depend_on_truncated_listing(bridge, monkeypatch):
    from max_agent.kernel.service import TaskService
    monkeypatch.setattr(TaskService, 'list_tasks', lambda *args, **kwargs: pytest.fail('list must not be used'))
    task = create(bridge)
    assert bridge.call('find_session', {'session_id': 'session-1'})['id'] == task['id']
    assert bridge.call('find_session', {'session_id': 'unknown'}) is None
    create(bridge)
    with pytest.raises(ValueError, match='duplicate'):
        bridge.call('find_session', {'session_id': 'session-1'})


def test_jsonl_round_trip(tmp_path):
    env = dict(os.environ, MAX_AGENT_DB_PATH=str(tmp_path / 'rpc.db'))
    env.pop('MAX_AGENT_DATABASE_URL', None)
    request = {'id': 7, 'method': 'list', 'params': {}}
    proc = subprocess.run([sys.executable, '-m', 'max_agent.desktop_bridge'], input=json.dumps(request)+'\n',
                          text=True, capture_output=True, env=env, check=True)
    assert json.loads(proc.stdout) == {'id': 7, 'ok': True, 'result': []}


def test_harness_evidence_is_journaled_without_changing_state(bridge):
    task = create(bridge)
    payload = {'task_id': task['id'], 'artifact_id': 'd092e812-d5a8-4b32-9cd8-ded8874c481a', 'sha256': 'a' * 64, 'scenario': 'silent', 'event_count': 3}
    recorded = bridge.call('harness_evidence', payload)
    assert recorded['event_id']
    assert bridge.call('get', {'task_id': task['id']})['status'] == task['status']
    events = bridge.call('events', {'task_id': task['id']})['events']
    entry = next(event for event in events if event['id'] == recorded['event_id'])
    assert entry['payload']['sha256'] == 'a' * 64
    assert entry['payload']['simulated'] is True
    assert any(row['event_id'] == recorded['event_id'] for row in bridge.call('trace', {'task_id': task['id']})['exports'])
    with pytest.raises(ValueError, match='invalid harness evidence'):
        bridge.call('harness_evidence', {**payload, 'artifact_id': '../../evil'})

def test_analysis_evidence_records_report_without_verifying_task(bridge):
    task = create(bridge)
    payload = {'task_id': task['id'], 'artifact_id': 'd092e812-d5a8-4b32-9cd8-ded8874c481a',
               'sha256': 'a' * 64, 'behavior_sha256': 'b' * 64,
               'statuses': {'l1': 'success', 'l15': 'success', 'l2': 'error', 'l3': 'skipped'}}
    recorded = bridge.call('analysis_evidence', payload)
    assert bridge.call('get', {'task_id': task['id']})['status'] == task['status']
    entry = next(event for event in bridge.call('events', {'task_id': task['id']})['events']
                 if event['id'] == recorded['event_id'])
    assert entry['payload']['behavior_sha256'] == 'b' * 64
    assert entry['payload']['statuses']['l2'] == 'error'
    assert any(row['event_id'] == recorded['event_id'] for row in bridge.call('trace', {'task_id': task['id']})['exports'])
    incomplete = {**payload, 'statuses': {**payload['statuses'], 'l2': 'incomplete'}}
    assert bridge.call('analysis_evidence', incomplete)['event_id']
    with pytest.raises(ValueError, match='invalid analysis evidence'):
        bridge.call('analysis_evidence', {**payload, 'statuses': {'l1': 'success'}})
