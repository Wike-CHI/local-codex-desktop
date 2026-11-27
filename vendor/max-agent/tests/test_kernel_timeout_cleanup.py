"""Kernel timeout must kill start_new_session children and keep worker outputs.

No real coding CLI is started here. The fixture is a local Python sleeper.
"""

from __future__ import annotations

import os
import sys
import time
import threading
import pytest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from max_agent.kernel.execution import execute_claim
from max_agent.kernel.lease import AttemptClaim
from max_agent.models.enums import FailureClass
from max_agent.models.schemas import WorkerResult
from max_agent.workers.base import WorkerContext
from max_agent.workers.cli_adapter import _cli_timeout
from max_agent.workers.sandbox import run_bounded
from max_agent.workers.worktree import create_isolated_worktree


def _claim(**kwargs) -> AttemptClaim:
    now = datetime.now(timezone.utc)
    values = dict(
        task_id="task-timeout-cleanup",
        attempt_id="attempt-timeout-cleanup",
        attempt_no=1,
        fencing_token=1,
        lease_owner="test-worker",
        lease_expires_at=now + timedelta(minutes=5),
        goal="hold a session-child until kernel timeout",
        acceptance_criteria=(),
        payload={},
        timeout_seconds=1,
        worker_kind="cli",
        has_side_effects=False,
    )
    values.update(kwargs)
    return AttemptClaim(**values)


def _session_factory():
    raise AssertionError("session factory should not be used by this fixture worker")


class _SessionChildWorker:
    def __init__(self, tmp_path: Path) -> None:
        self.tmp_path = tmp_path
        self.pid_file = tmp_path / "child.pid"

    def run(self, ctx: WorkerContext) -> WorkerResult:
        script = r"""
import os, signal, sys, time
signal.signal(signal.SIGTERM, signal.SIG_IGN)
open(sys.argv[1], "w", encoding="utf-8").write(str(os.getpid()))
time.sleep(30)
"""
        ran = run_bounded(
            [sys.executable, "-c", script, str(self.pid_file)],
            cwd=self.tmp_path,
            env={"PATH": os.environ.get("PATH", "/usr/bin"), "LANG": "C.UTF-8"},
            timeout_seconds=30,
        )
        return WorkerResult(
            ok=not ran.timed_out,
            summary="sleeper finished",
            outputs={
                "stdout": ran.stdout,
                "stderr": ran.stderr,
                "timed_out": ran.timed_out,
                "cancelled": ran.cancelled,
                "exit_code": ran.exit_code,
                "marker": "sleeper-result",
            },
        )


def _child_alive(pid_file: Path) -> bool:
    if not pid_file.exists():
        return False
    raw = pid_file.read_text(encoding="utf-8").strip()
    if not raw.isdigit():
        return False
    pid = int(raw)
    if os.name == 'nt':
        import ctypes
        from ctypes import wintypes
        kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        kernel.WaitForSingleObject.restype = wintypes.DWORD
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        handle = kernel.OpenProcess(0x00100000, False, pid)
        if not handle:
            return False
        try:
            return kernel.WaitForSingleObject(handle, 0) == 0x102
        finally:
            kernel.CloseHandle(handle)
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def test_execute_claim_timeout_kills_session_child_and_keeps_outputs(tmp_path: Path) -> None:
    worker = _SessionChildWorker(tmp_path)
    claim = _claim(timeout_seconds=1)
    started = time.monotonic()
    result, failure = execute_claim(
        claim,
        session_factory=_session_factory,
        worker_resolver=lambda _kind: worker,
    )
    elapsed = time.monotonic() - started
    assert elapsed < 8, elapsed
    assert failure == FailureClass.TIMEOUT
    assert result.ok is False
    assert result.outputs, "timeout must persist worker outputs, not an empty dict"
    assert result.outputs.get("timed_out") is True or result.outputs.get("kernel_timeout") is True
    assert result.outputs.get("marker") == "sleeper-result" or "adapter_failure" in result.outputs
    # Give a moment in case kill is asynchronous, then the sleeper must be gone.
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline and _child_alive(worker.pid_file):
        time.sleep(0.05)
    assert not _child_alive(worker.pid_file), "orphaned start_new_session child must be killed"


def test_cli_timeout_reserves_headroom_when_matching_kernel_budget() -> None:
    class _Ctx:
        timeout_seconds = 900

    chosen = _cli_timeout(_Ctx(), {})
    assert 60 <= chosen <= 870
    capped = _cli_timeout(_Ctx(), {"subprocess_timeout_seconds": 0.4})
    assert capped == 0.4


def test_worktree_neutralizes_absolute_host_symlinks(tmp_path: Path) -> None:
    seed = tmp_path / "seed"
    seed.mkdir()
    (seed / "README.md").write_text("ok\n", encoding="utf-8")
    models = seed / "server" / "models" / "models" / "iic"
    models.mkdir(parents=True)
    target = Path("/www/wwwroot/wwwroot/missing-model-cache/speech_fsmn_vad")
    link = models / "speech_fsmn_vad_zh-cn-16k-common-pytorch"
    link.symlink_to(target)
    work = create_isolated_worktree(
        task_id="neutralize-link",
        workspace_root=tmp_path / "ws",
        seed_source=seed,
    )
    copied = work / "server/models/models/iic/speech_fsmn_vad_zh-cn-16k-common-pytorch"
    assert copied.exists()
    assert not copied.is_symlink()
    text = copied.read_text(encoding="utf-8")
    assert "target=" in text and str(target) in text
    assert "max-agent neutralized" in text
    # The host path must not be created or traversed by the copy.
    assert not target.exists()


def test_worktree_skips_nohup_out(tmp_path: Path) -> None:
    seed = tmp_path / "seed"
    seed.mkdir()
    (seed / "README.md").write_text("ok\n", encoding="utf-8")
    (seed / "nohup.out").write_text("log-noise\n", encoding="utf-8")
    work = create_isolated_worktree(
        task_id="skip-nohup",
        workspace_root=tmp_path / "ws",
        seed_source=seed,
    )
    assert (work / "README.md").exists()
    assert not (work / "nohup.out").exists()


class _SetsidGrandchildWorker:
    def __init__(self, tmp_path: Path) -> None:
        self.tmp_path = tmp_path
        self.parent_pid_file = tmp_path / "parent.pid"
        self.child_pid_file = tmp_path / "grandchild.pid"

    def run(self, ctx: WorkerContext) -> WorkerResult:
        script = r"""
import os, signal, sys, time
signal.signal(signal.SIGTERM, signal.SIG_IGN)
parent_pid_file, child_pid_file = sys.argv[1], sys.argv[2]
pid = os.fork()
if pid == 0:
    os.setsid()
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    open(child_pid_file, "w", encoding="utf-8").write(str(os.getpid()))
    time.sleep(30)
    os._exit(0)
open(parent_pid_file, "w", encoding="utf-8").write(str(os.getpid()))
time.sleep(30)
"""
        ran = run_bounded(
            [sys.executable, "-c", script, str(self.parent_pid_file), str(self.child_pid_file)],
            cwd=self.tmp_path,
            env={"PATH": os.environ.get("PATH", "/usr/bin"), "LANG": "C.UTF-8"},
            timeout_seconds=30,
        )
        return WorkerResult(
            ok=not ran.timed_out,
            summary="setsid sleeper finished",
            outputs={"timed_out": ran.timed_out, "marker": "setsid-result"},
        )


@pytest.mark.skipif(os.name == 'nt', reason='fork/setsid are POSIX-only; Windows job tree has a separate test')
def test_execute_claim_timeout_kills_setsid_grandchild(tmp_path: Path) -> None:
    """A grandchild that starts a new session must still be reaped on kernel timeout."""
    worker = _SetsidGrandchildWorker(tmp_path)
    claim = _claim(task_id="task-setsid-cleanup", attempt_id="attempt-setsid", timeout_seconds=1)
    result, failure = execute_claim(
        claim,
        session_factory=_session_factory,
        worker_resolver=lambda _kind: worker,
    )
    assert failure == FailureClass.TIMEOUT
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline and (
        _child_alive(worker.parent_pid_file) or _child_alive(worker.child_pid_file)
    ):
        time.sleep(0.05)
    assert not _child_alive(worker.parent_pid_file), "session parent must be killed"
    assert not _child_alive(worker.child_pid_file), "setsid grandchild must be killed"
    assert result.outputs.get("kernel_timeout") is True or result.outputs.get("timed_out") is True


@pytest.mark.skipif(os.name != 'nt', reason='Windows Job Object behavior')
def test_windows_job_kills_worker_and_grandchild(tmp_path: Path) -> None:
    parent_file, child_file = tmp_path / 'parent.pid', tmp_path / 'child.pid'
    script = r'''
import os, subprocess, sys, time
child = "import os,sys,time;open(sys.argv[1],'w').write(str(os.getpid()));time.sleep(30)"
subprocess.Popen([sys.executable, '-c', child, sys.argv[2]], creationflags=subprocess.CREATE_NEW_PROCESS_GROUP)
open(sys.argv[1], 'w').write(str(os.getpid()))
time.sleep(30)
'''
    class Worker:
        def run(self, ctx):
            result = run_bounded([sys.executable, '-c', script, str(parent_file), str(child_file)],
                                 cwd=tmp_path, env=dict(os.environ), timeout_seconds=30)
            return WorkerResult(ok=not result.timed_out, summary='done', outputs={'marker': 'worker'})
    result, failure = execute_claim(_claim(), session_factory=_session_factory,
                                    worker_resolver=lambda _kind: Worker())
    assert failure == FailureClass.TIMEOUT
    assert parent_file.exists() and child_file.exists(), 'both test processes must have started'
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline and (_child_alive(parent_file) or _child_alive(child_file)):
        time.sleep(.05)
    assert not _child_alive(parent_file)
    assert not _child_alive(child_file)
    assert result.outputs.get('kernel_timeout') is True


@pytest.mark.skipif(os.name != 'nt', reason='Windows Job Object behavior')
def test_windows_failed_job_assignment_never_starts_target(tmp_path: Path, monkeypatch) -> None:
    from max_agent.workers import sandbox
    marker = tmp_path / 'target-ran'
    monkeypatch.setattr(sandbox._kernel32, 'AssignProcessToJobObject', lambda *_: 0)
    with pytest.raises(OSError):
        run_bounded([sys.executable, '-c', 'import pathlib,sys;pathlib.Path(sys.argv[1]).touch()', str(marker)],
                    cwd=tmp_path, env=dict(os.environ), timeout_seconds=5)
    assert not marker.exists()


@pytest.mark.skipif(os.name != 'nt', reason='Windows concurrent job ownership')
def test_windows_timeout_does_not_kill_another_task(tmp_path: Path) -> None:
    one, two = tmp_path / 'one', tmp_path / 'two'
    one.mkdir()
    two.mkdir()
    worker1, worker2 = _SessionChildWorker(one), _SessionChildWorker(two)
    results = {}
    def run(name, worker, seconds):
        results[name] = execute_claim(_claim(task_id=name, timeout_seconds=seconds),
                                      session_factory=_session_factory, worker_resolver=lambda _: worker)
    first = threading.Thread(target=run, args=('first', worker1, 2))
    second = threading.Thread(target=run, args=('second', worker2, 5))
    first.start()
    deadline = time.monotonic() + 1.5
    while time.monotonic() < deadline and not worker1.pid_file.exists():
        time.sleep(.02)
    assert worker1.pid_file.exists()
    second.start()
    deadline = time.monotonic() + 1.5
    while time.monotonic() < deadline and not worker2.pid_file.exists():
        time.sleep(.02)
    assert worker2.pid_file.exists()
    first.join(5)
    assert not first.is_alive()
    assert results['first'][1] == FailureClass.TIMEOUT
    assert _child_alive(worker2.pid_file), 'another task must not be terminated'
    second.join(8)
    assert not second.is_alive()
    assert results['second'][1] == FailureClass.TIMEOUT


@pytest.mark.skipif(os.name != 'nt', reason='Windows delayed-start timeout guard')
def test_windows_timeout_blocks_subprocess_started_later(tmp_path: Path) -> None:
    marker = tmp_path / 'late-marker'
    class DelayedWorker:
        def run(self, ctx):
            time.sleep(1.5)
            run_bounded([sys.executable, '-c', 'import pathlib,sys;pathlib.Path(sys.argv[1]).touch()', str(marker)],
                        cwd=tmp_path, env=dict(os.environ), timeout_seconds=3)
            return WorkerResult(ok=True, summary='should never run')
    result, failure = execute_claim(_claim(timeout_seconds=1), session_factory=_session_factory,
                                    worker_resolver=lambda _: DelayedWorker())
    assert failure == FailureClass.TIMEOUT
    assert result.ok is False
    assert not marker.exists()


@pytest.mark.skipif(os.name != 'nt', reason='Windows gate/timeout race')
def test_windows_timeout_during_job_setup_does_not_release_target(tmp_path: Path, monkeypatch) -> None:
    from max_agent.workers import sandbox
    marker = tmp_path / 'race-marker'
    original = sandbox._kernel32.AssignProcessToJobObject
    def delayed_assignment(*args):
        result = original(*args)
        time.sleep(1.5)
        return result
    monkeypatch.setattr(sandbox._kernel32, 'AssignProcessToJobObject', delayed_assignment)
    class RacingWorker:
        def run(self, ctx):
            run_bounded([sys.executable, '-c', 'import pathlib,sys;pathlib.Path(sys.argv[1]).touch()', str(marker)],
                        cwd=tmp_path, env=dict(os.environ), timeout_seconds=3)
            return WorkerResult(ok=True, summary='should never run')
    result, failure = execute_claim(_claim(timeout_seconds=1), session_factory=_session_factory,
                                    worker_resolver=lambda _: RacingWorker())
    assert failure == FailureClass.TIMEOUT
    assert result.ok is False
    assert not marker.exists()


@pytest.mark.skipif(os.name != 'nt', reason='Windows unbound worker child-thread limitation')
@pytest.mark.xfail(strict=True, reason='Worker-created threads do not inherit the attempt context; process isolation is required')
def test_windows_worker_child_thread_cannot_start_after_timeout(tmp_path: Path) -> None:
    marker = tmp_path / 'child-thread-marker'
    class ThreadedWorker:
        def run(self, ctx):
            def child():
                time.sleep(1.5)
                run_bounded([sys.executable, '-c', 'import pathlib,sys;pathlib.Path(sys.argv[1]).touch()', str(marker)],
                            cwd=tmp_path, env=dict(os.environ), timeout_seconds=3)
            thread = threading.Thread(target=child)
            thread.start()
            thread.join()
            return WorkerResult(ok=True, summary='finished')
    _, failure = execute_claim(_claim(timeout_seconds=1), session_factory=_session_factory,
                               worker_resolver=lambda _: ThreadedWorker())
    assert failure == FailureClass.TIMEOUT
    assert not marker.exists(), 'an unbound child thread started a process after the attempt timed out'


def test_claude_argv_can_disallow_subagent_tools() -> None:
    from max_agent.workers.cli_adapter import build_exec_argv

    argv = build_exec_argv(
        "claude",
        binary="claude",
        workspace=Path("/tmp"),
        prompt="write a short plan",
        prompt_file=Path("/tmp/prompt.txt"),
        tools=["Read", "Write", "Glob", "Grep", "Edit"],
        disallowed_tools=["Agent", "Task"],
    )
    assert "--disallowedTools" in argv
    assert "Agent,Task" in argv
    assert "--tools" in argv
    assert "Read,Write,Glob,Grep,Edit" in argv
    assert "-p" in argv
    assert "--dangerously-skip-permissions" not in argv

