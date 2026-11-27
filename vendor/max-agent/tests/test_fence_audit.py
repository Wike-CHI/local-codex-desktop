from datetime import timedelta

import pytest

from max_agent.db.models import TaskRow, utcnow
from max_agent.db.session import get_session_factory, init_db, reset_engine, session_scope
from max_agent.kernel.errors import StaleFenceError
from max_agent.kernel.execution import _journal_tool
from max_agent.kernel.scheduler import Scheduler
from max_agent.kernel.service import TaskService
from max_agent.models.schemas import TaskCreate, WorkerResult


@pytest.fixture
def environment(tmp_path, monkeypatch):
    reset_engine()
    monkeypatch.delenv('MAX_AGENT_DATABASE_URL', raising=False)
    monkeypatch.setenv('MAX_AGENT_DB_PATH', str(tmp_path / 'kernel.db'))
    init_db()
    with session_scope() as session:
        task = TaskService(session).create(TaskCreate(goal='fence audit', acceptance_criteria=['worker_ok']))
    yield task.id, Scheduler(session_factory=get_session_factory())
    reset_engine()


def expire(task_id):
    with session_scope() as session:
        session.get(TaskRow, task_id).lease_expires_at = utcnow() - timedelta(seconds=1)


def assert_audited(task_id, operation):
    with session_scope() as session:
        service = TaskService(session)
        events = service.list_events(task_id)
        rejected = [e for e in events if e.event_type.value == 'fencing_rejected']
        assert len(rejected) == 1
        assert rejected[0].payload['operation'] == operation
        assert any(e.event_id == rejected[0].id for e in service.trace(task_id).exports)
        assert service.get(task_id).status.value == 'running'


def test_scheduler_finalization_rejection_is_audited_after_rollback(environment):
    task_id, scheduler = environment
    claim = scheduler.acquire_lease(task_id)
    expire(task_id)
    with pytest.raises(StaleFenceError):
        scheduler.finalize_lease(claim, WorkerResult(ok=True, summary='late'))
    assert_audited(task_id, 'finalize')


def test_tool_rejection_is_audited_after_rollback(environment):
    task_id, scheduler = environment
    claim = scheduler.acquire_lease(task_id)
    expire(task_id)
    with pytest.raises(StaleFenceError):
        _journal_tool(get_session_factory(), claim, 'read_file', {})
    assert_audited(task_id, 'tool')


def test_run_one_finalization_rejection_is_audited(environment):
    task_id, scheduler = environment
    class Worker:
        def run(self, _ctx):
            expire(task_id)
            return WorkerResult(ok=True, summary='late')
    scheduler.worker_resolver = lambda _kind: Worker()
    with pytest.raises(StaleFenceError):
        scheduler.run_one(task_id)
    assert_audited(task_id, 'finalize')
