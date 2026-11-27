"""Private stdio bridge between the desktop host and the MAX kernel.

The desktop host executes its SDK worker. Only this process holds lease claims;
tool events are observations, not a substitute for pre-execution policy checks.
"""
from __future__ import annotations

import json
import sys
import time
import uuid
from pathlib import Path
from typing import Any

from max_agent.db.session import get_session_factory, init_db, session_scope
from max_agent.db.models import TaskRow, utcnow
from max_agent.kernel.execution import _journal_tool, audit_stale_fence, finalize_in_session
from max_agent.kernel.errors import StaleFenceError
from max_agent.kernel.journal import Journal
from max_agent.kernel.lease import lease_expired, select_task_for_finalize
from max_agent.kernel.queue import effective_priority
from max_agent.kernel.timeutil import as_utc
from max_agent.kernel.scheduler import Scheduler
from max_agent.kernel.service import TaskService
from max_agent.models.enums import EventType, FailureClass, WorkerKind
from max_agent.models.schemas import BudgetConstraints, ScheduleRequest, TaskCreate, WorkerResult
from max_agent.policy.boundary import irreversible_refusal, tool_is_irreversible


class DesktopBridge:
    def __init__(self) -> None:
        init_db()
        self.scheduler = Scheduler(session_factory=get_session_factory(), worker_id=f"desktop-{uuid.uuid4()}", lease_ttl_seconds=120, max_concurrency=3)
        self.claims: dict[str, Any] = {}
        self.started: dict[str, float] = {}

    def call(self, method: str, params: dict[str, Any]) -> Any:
        task_id = params.get('task_id') if isinstance(params, dict) else None
        claim = self.claims.get(task_id) if isinstance(task_id, str) else None
        try:
            return self._call(method, params)
        except StaleFenceError as exc:
            if claim is not None:
                audit_stale_fence(get_session_factory(), claim, method, exc)
            raise

    def _call(self, method: str, params: dict[str, Any]) -> Any:
        if not isinstance(params, dict):
            raise ValueError('params must be an object')
        task_id = params.get('task_id')
        if method == 'create':
            goal = params.get('goal')
            workspace = params.get('workspace')
            session_id = params.get('sessionId')
            description = params.get('criteria_description', '')
            rules = params.get('acceptance_criteria', [])
            dependencies = params.get('dependencies', [])
            priority = params.get('priority', 100)
            auto_run = params.get('auto_run', False)
            legacy_id = params.get('legacy_task_id')
            legacy_status = params.get('legacy_status')
            timeout_seconds = params.get('timeout_seconds', 300)
            if not isinstance(timeout_seconds, int) or isinstance(timeout_seconds, bool) or not 1 <= timeout_seconds <= 86400:
                raise ValueError('invalid timeout_seconds')
            if 'idempotency_key' in params:
                raise ValueError('desktop tasks cannot use side-effect idempotency keys')
            if legacy_id is not None and (not isinstance(legacy_id, str) or not legacy_id.strip() or len(legacy_id) > 128):
                raise ValueError('invalid legacy_task_id')
            if legacy_status is not None and (not isinstance(legacy_status, str) or not legacy_status.strip() or len(legacy_status) > 64):
                raise ValueError('invalid legacy_status')
            if not isinstance(goal, str) or not goal.strip() or not isinstance(workspace, str) or not workspace or not isinstance(session_id, str) or not session_id:
                raise ValueError('goal, workspace and sessionId are required')
            if not isinstance(description, str) or len(description) > 8000:
                raise ValueError('invalid criteria_description')
            if not isinstance(rules, list) or len(rules) > 30 or any(not isinstance(r, str) or not r.strip() or len(r) > 2000 for r in rules):
                raise ValueError('invalid acceptance_criteria')
            if not isinstance(dependencies, list) or len(dependencies) > 30 or any(not isinstance(item, str) or not item.strip() or len(item) > 128 for item in dependencies) or len(set(dependencies)) != len(dependencies):
                raise ValueError('invalid dependencies')
            if not isinstance(priority, int) or isinstance(priority, bool) or not 0 <= priority <= 1000:
                raise ValueError('invalid priority')
            if not isinstance(auto_run, bool):
                raise ValueError('invalid auto_run')
            if any(not (r == 'worker_ok' or r.startswith(('file_exists:', 'output_key:', 'output_equals:', 'regex:'))) for r in rules):
                raise ValueError('acceptance_criteria must contain explicit verifier rules')
            root = Path(workspace).resolve(strict=True)
            if not root.is_dir():
                raise ValueError('workspace must be a directory')
            resolved_rules = []
            for rule in rules:
                if rule.startswith('file_exists:'):
                    file_name = rule[len('file_exists:'):].strip()
                    if not file_name:
                        raise ValueError('file_exists requires a path')
                    candidate = Path(file_name)
                    target = (candidate if candidate.is_absolute() else root / candidate).resolve()
                    if not target.is_relative_to(root):
                        raise ValueError('file_exists must remain within the task workspace')
                    rule = f'file_exists:{target}'
                resolved_rules.append(rule)
            rules = resolved_rules
            payload = {'workspace': workspace, 'sessionId': session_id,
                       'criteria_description': description, 'worker_adapter': 'desktop_codex_sdk',
                       'auto_run': auto_run}
            if legacy_id is not None:
                payload['legacy_task_id'] = legacy_id
            if legacy_status is not None:
                payload['legacy_status'] = legacy_status
            data = TaskCreate(goal=goal, acceptance_criteria=rules, dependencies=dependencies, priority=priority, worker_kind=WorkerKind.DESKTOP_CODEX_SDK,
                              worker_payload=payload, budget=BudgetConstraints(max_attempts=3, timeout_seconds=timeout_seconds),
                              has_side_effects=True)
            with session_scope() as session:
                for dependency in dependencies:
                    if session.get(TaskRow, dependency) is None:
                        raise ValueError(f'unknown dependency: {dependency}')
                return TaskService(session).create(data).model_dump(mode='json')
        if method == 'list':
            with session_scope() as session:
                return [item.model_dump(mode='json') for item in TaskService(session).list_tasks(limit=1000)]
        if method == 'auto_queue':
            excluded = params.get('exclude_ids', [])
            if not isinstance(excluded, list) or len(excluded) > 1000 or any(not isinstance(item, str) or len(item) > 128 for item in excluded):
                raise ValueError('invalid excluded task IDs')
            with session_scope() as session:
                rows = (session.query(TaskRow)
                        .filter(TaskRow.worker_kind == WorkerKind.DESKTOP_CODEX_SDK.value,
                                TaskRow.worker_payload['auto_run'].as_boolean().is_(True),
                                TaskRow.status.in_(['ready', 'blocked', 'leased', 'running', 'verifying']))
                        .all())
                ready = [row for row in rows if row.status == 'ready' and row.id not in excluded]
                now = utcnow()
                ready.sort(key=lambda row: (effective_priority(row.priority, row.created_at, now, self.scheduler.policy), row.id))
                return {'pending': bool(rows), 'next': TaskService(session).get(ready[0].id).model_dump(mode='json') if ready else None}
        if method == 'find_legacy':
            legacy_id = params.get('legacy_task_id')
            if not isinstance(legacy_id, str) or not legacy_id.strip() or len(legacy_id) > 128:
                raise ValueError('invalid legacy_task_id')
            with session_scope() as session:
                rows = (session.query(TaskRow)
                        .filter(TaskRow.worker_payload['legacy_task_id'].as_string() == legacy_id)
                        .limit(2).all())
                if len(rows) > 1:
                    raise ValueError('duplicate legacy_task_id in MAX database')
                return TaskService(session).get(rows[0].id).model_dump(mode='json') if rows else None
        if method == 'find_session':
            session_id = params.get('session_id')
            if not isinstance(session_id, str) or not session_id.strip() or len(session_id) > 128:
                raise ValueError('invalid session_id')
            with session_scope() as session:
                rows = (session.query(TaskRow)
                        .filter(TaskRow.worker_payload['sessionId'].as_string() == session_id)
                        .limit(2).all())
                if len(rows) > 1:
                    raise ValueError('duplicate sessionId in MAX database')
                return TaskService(session).get(rows[0].id).model_dump(mode='json') if rows else None
        if method == 'retry_aer':
            with session_scope() as session:
                return TaskService(session).retry_aer_exports().model_dump(mode='json')
        if method == 'recover':
            recovered = self.scheduler.recover_expired()
            for item in recovered:
                self.claims.pop(item.id, None)
                self.started.pop(item.id, None)
            return [item.model_dump(mode='json') for item in recovered]
        if not isinstance(task_id, str) or not task_id:
            raise ValueError('task_id is required')
        if method in ('get', 'events', 'trace'):
            with session_scope() as session:
                service = TaskService(session)
                if method == 'get':
                    return service.get(task_id).model_dump(mode='json')
                if method == 'events':
                    return {'events': [e.model_dump(mode='json') for e in service.list_events(task_id, limit=200)]}
                return service.trace(task_id).model_dump(mode='json')
        if method == 'preflight':
            name = params.get('name')
            if not isinstance(name, str) or not name.strip() or len(name) > 256 or any(ord(c) < 32 for c in name):
                raise ValueError('invalid tool name')
            claim = self.claims.get(task_id)
            reason = None
            with session_scope() as session:
                statement = select_task_for_finalize(session.get_bind().dialect.name, task_id)
                row = session.execute(statement).scalar_one_or_none()
                if row is None:
                    return {'allowed': False, 'reason': 'task not found'}
                now = utcnow()
                if claim is None:
                    reason = 'no active claim for this task'
                elif (row.fencing_token != claim.fencing_token or row.leased_by != claim.lease_owner
                      or row.status != 'running' or lease_expired(row, now)):
                    reason = 'lease is no longer valid'
                elif task_id not in self.started or time.monotonic() - self.started[task_id] >= claim.timeout_seconds:
                    reason = 'task timeout elapsed'
                elif row.cancel_requested_at is not None:
                    reason = 'task cancelled'
                elif tool_is_irreversible(name):
                    reason = irreversible_refusal(status=row.status, approval_decision=row.approval_decision,
                                                   cancel_requested_at=row.cancel_requested_at)
                    if not reason and row.approval_expires_at is not None and as_utc(row.approval_expires_at) <= as_utc(now):
                        reason = 'approval expired'
                Journal(session).append(task_id, EventType.TOOL_CALL,
                                        'MAX preflight denied' if reason else 'MAX preflight allowed',
                                        {'phase': 'preflight', 'decision': 'deny' if reason else 'allow',
                                         'tool': name, 'reason': reason})
            return {'allowed': reason is None, 'reason': reason}
        if method == 'harness_evidence':
            artifact_id, digest, scenario, count = (params.get('artifact_id'), params.get('sha256'), params.get('scenario'), params.get('event_count'))
            try:
                valid_id = str(uuid.UUID(artifact_id)) == artifact_id
            except (TypeError, ValueError, AttributeError):
                valid_id = False
            if not valid_id or not isinstance(digest, str) or len(digest) != 64 or any(c not in '0123456789abcdef' for c in digest) or scenario not in ('silent', 'success', 'delayed') or type(count) is not int or not 0 <= count <= 100000:
                raise ValueError('invalid harness evidence')
            with session_scope() as session:
                TaskService(session).get(task_id)
                event = Journal(session).append(task_id, EventType.WORKER_OUTPUT, 'Simulated browser behavior evidence', {'kind': 'browser_harness', 'artifact_id': artifact_id, 'sha256': digest, 'scenario': scenario, 'event_count': count, 'simulated': True})
                return {'event_id': event.id}
        if method == 'analysis_evidence':
            artifact_id, digest, behavior_digest = (params.get('artifact_id'), params.get('sha256'), params.get('behavior_sha256'))
            try:
                valid_id = str(uuid.UUID(artifact_id)) == artifact_id
            except (TypeError, ValueError, AttributeError):
                valid_id = False
            def valid_digest(value):
                return isinstance(value, str) and len(value) == 64 and all(c in '0123456789abcdef' for c in value)
            statuses = params.get('statuses')
            if (not valid_id or not valid_digest(digest) or not valid_digest(behavior_digest)
                    or not isinstance(statuses, dict) or set(statuses) != {'l1', 'l15', 'l2', 'l3'}
                    or any(value not in ('success', 'error', 'skipped', 'incomplete') for value in statuses.values())):
                raise ValueError('invalid analysis evidence')
            with session_scope() as session:
                TaskService(session).get(task_id)
                event = Journal(session).append(task_id, EventType.WORKER_OUTPUT, 'Evidence analysis report',
                                                {'kind': 'evidence_analysis', 'artifact_id': artifact_id,
                                                 'sha256': digest, 'behavior_sha256': behavior_digest,
                                                 'statuses': statuses})
                return {'event_id': event.id}
        if method == 'review':
            note = params.get('note', '')
            if not isinstance(note, str) or len(note) > 2000:
                raise ValueError('invalid review note')
            with session_scope() as session:
                service = TaskService(session)
                task = service.get(task_id)
                if task.status.value in ('leased', 'running', 'verifying'):
                    raise ValueError('cannot review a running task')
                event = Journal(session).append(task_id, EventType.HUMAN_REVIEW,
                                                'user recorded a manual review',
                                                {'note': note, 'source': 'desktop_user'})
                return {'task': task.model_dump(mode='json'), 'event_id': event.id}
        if method == 'claim':
            if task_id in self.claims:
                raise ValueError('task already claimed by this bridge')
            confirm = params.get('confirm_side_effects', False)
            if not isinstance(confirm, bool):
                raise ValueError('confirm_side_effects must be a boolean')
            claim = self.scheduler.acquire_lease(task_id, ScheduleRequest(confirm_side_effects=confirm))
            self.claims[task_id] = claim
            self.started[task_id] = time.monotonic()
            with session_scope() as session:
                return TaskService(session).get(task_id).model_dump(mode='json')
        if method == 'cancel':
            with session_scope() as session:
                result = TaskService(session).cancel(task_id).model_dump(mode='json')
            self.claims.pop(task_id, None)
            self.started.pop(task_id, None)
            return result
        if method == 'reopen':
            with session_scope() as session:
                return TaskService(session).reopen(task_id).model_dump(mode='json')
        claim = self.claims.get(task_id)
        if claim is None:
            raise ValueError('no active claim for this task')
        if method in ('heartbeat', 'tool', 'observation', 'finalize') and time.monotonic() - self.started[task_id] >= claim.timeout_seconds:
            raise ValueError('task timeout elapsed; invoke timeout')
        if method == 'heartbeat':
            if not self.scheduler.renew_lease(claim):
                self.claims.pop(task_id, None)
                self.started.pop(task_id, None)
                raise StaleFenceError('lease is no longer valid')
            with session_scope() as session:
                return TaskService(session).get(task_id).model_dump(mode='json')
        if method == 'tool':
            name = params.get('name')
            if not isinstance(name, str) or not name.strip() or len(name) > 256:
                raise ValueError('invalid tool name')
            if not self.scheduler.renew_lease(claim):
                self.claims.pop(task_id, None)
                self.started.pop(task_id, None)
                raise StaleFenceError('lease is no longer valid')
            _journal_tool(get_session_factory(), claim, name, {})
            return {'recorded': True}
        if method == 'observation':
            outcome = params.get('outcome')
            if outcome not in ('turn_finished', 'turn_failed'):
                raise ValueError('invalid turn observation')
            with session_scope() as session:
                row = session.get(TaskRow, task_id)
                if (row is None or row.fencing_token != claim.fencing_token or row.leased_by != claim.lease_owner
                        or row.status != 'running' or lease_expired(row, utcnow())):
                    raise StaleFenceError('lease is no longer valid')
                event = Journal(session).append(task_id, EventType.WORKER_OUTPUT, outcome,
                                                {'attempt': claim.attempt_no, 'fencing_token': claim.fencing_token,
                                                 'observation': outcome})
                return {'recorded': True, 'event_id': event.id}
        if method == 'finalize':
            ok = params.get('ok')
            summary = params.get('summary', '')
            error = params.get('error')
            if not isinstance(ok, bool) or not isinstance(summary, str) or len(summary) > 100000 or error is not None and not isinstance(error, str):
                raise ValueError('invalid worker result')
            result = WorkerResult(ok=ok, summary=summary, error=error,
                                  recoverable=False, outputs={'worker_adapter': 'desktop_codex_sdk'}, usage=None)
            finished = self.scheduler.finalize_lease(claim, result).model_dump(mode='json')
            self.claims.pop(task_id, None)
            self.started.pop(task_id, None)
            return finished
        if method == 'timeout':
            if time.monotonic() - self.started[task_id] < claim.timeout_seconds:
                raise ValueError('task timeout has not elapsed')
            result = WorkerResult(ok=False, summary='desktop worker timed out', error=f'timeout after {claim.timeout_seconds}s',
                                  recoverable=False, outputs={'worker_adapter': 'desktop_codex_sdk', 'timed_out': True}, usage=None)
            with session_scope() as session:
                finished = finalize_in_session(session, claim, result, FailureClass.TIMEOUT, now=utcnow(),
                                               backoff_base_seconds=self.scheduler.backoff_base_seconds,
                                               backoff_cap_seconds=self.scheduler.backoff_cap_seconds).model_dump(mode='json')
            self.claims.pop(task_id, None)
            self.started.pop(task_id, None)
            return finished
        raise ValueError(f'unknown method: {method}')


def main() -> None:
    bridge = DesktopBridge()
    for line in sys.stdin:
        request_id = None
        try:
            request = json.loads(line)
            if not isinstance(request, dict) or 'id' not in request or not isinstance(request.get('method'), str):
                raise ValueError('invalid request')
            request_id = request['id']
            result = bridge.call(request['method'], request.get('params', {}))
            response = {'id': request_id, 'ok': True, 'result': result}
        except Exception as exc:
            response = {'id': request_id, 'ok': False, 'error': str(exc)}
        sys.stdout.write(json.dumps(response, ensure_ascii=False) + '\n')
        sys.stdout.flush()


if __name__ == '__main__':
    main()
