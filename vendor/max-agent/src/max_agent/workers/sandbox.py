"""Bounded argv execution: no shell, capped output, redacted logs, killable process groups.

This is not a user-id, network, or container sandbox. It only constrains how this
process starts a child.
"""

from __future__ import annotations

import os
import re
import signal
import subprocess
import threading
import time
import sys
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path

MAX_OUTPUT_BYTES = 65_536
HARD_MAX_OUTPUT_BYTES = 262_144
_HARD_READ_BYTES = 1_048_576

_SECRET_PATTERNS = (
    re.compile(r"ghp_[A-Za-z0-9]{8,}"),
    re.compile(r"github_pat_[A-Za-z0-9_]{8,}"),
    re.compile(r"sk-[A-Za-z0-9]{8,}"),
    re.compile(r"xai-[A-Za-z0-9]{8,}"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._\-]{8,}"),
    re.compile(r"(?i)\b(authorization|api[_-]?key|token|secret|password)\b\s*[:=]\s*\S+"),
)

_SENSITIVE_MARKERS = (
    "TOKEN",
    "SECRET",
    "PASSWORD",
    "PASSWD",
    "CREDENTIAL",
    "API_KEY",
    "APIKEY",
    "PRIVATE_KEY",
    "DATABASE",
    "WEBHOOK",
)
_SENSITIVE_PREFIXES = ("AWS_", "GITHUB_", "OPENAI_", "ANTHROPIC_", "XAI_", "GROK_")
ALLOWED_PASSTHROUGH = frozenset(
    {
        "XAI_API_KEY",
        "OPENAI_API_KEY",
        "OPENAI_BASE_URL",
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "ANTHROPIC_BASE_URL",
        "ANTHROPIC_MODEL",
        "ANTHROPIC_DEFAULT_HAIKU_MODEL",
        "ANTHROPIC_DEFAULT_SONNET_MODEL",
        "ANTHROPIC_DEFAULT_OPUS_MODEL",
        "ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME",
        "ANTHROPIC_DEFAULT_SONNET_MODEL_NAME",
        "ANTHROPIC_DEFAULT_OPUS_MODEL_NAME",
        "CLAUDE_CODE_SUBAGENT_MODEL",
    }
)


@dataclass
class BoundedRun:
    exit_code: int | None
    stdout: str
    stderr: str
    timed_out: bool
    cancelled: bool
    truncated: bool
    argv: list[str]


_LIVE_PG_LOCK = threading.Lock()
_LIVE_PROCESS_GROUPS: dict[int, Path | None] = {}
_WINDOWS_JOBS: dict[int, tuple[object, subprocess.Popen]] = {}
_WINDOWS_OWNERS: dict[int, int] = {}
_ATTEMPT_LOCAL = threading.local()


class AttemptControl:
    """Coordinate subprocess creation with the attempt's timeout boundary."""
    def __init__(self, deadline: float) -> None:
        self.lock = threading.Lock()
        self.cancelled = False
        self.deadline = deadline

    def cancel(self) -> None:
        with self.lock:
            self.cancelled = True


def bind_attempt_control(control: AttemptControl) -> None:
    _ATTEMPT_LOCAL.control = control


def unbind_attempt_control() -> None:
    if hasattr(_ATTEMPT_LOCAL, 'control'):
        del _ATTEMPT_LOCAL.control


def _start_controlled(argv_list: list[str], cwd: Path, env: Mapping[str, str],
                      control: AttemptControl | None = None) -> subprocess.Popen:
    if os.name == 'nt':
        return _start_windows_job(argv_list, cwd, env, control)
    proc = subprocess.Popen(argv_list, cwd=str(cwd), env=dict(env), stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
    register_process_group(proc.pid, cwd=cwd)
    return proc

if os.name == 'nt':
    import ctypes
    from ctypes import wintypes

    class _BasicLimit(ctypes.Structure):
        _fields_ = [('process_time', ctypes.c_int64), ('job_time', ctypes.c_int64),
                    ('flags', wintypes.DWORD), ('min_working', ctypes.c_size_t),
                    ('max_working', ctypes.c_size_t), ('active_limit', wintypes.DWORD),
                    ('affinity', ctypes.c_size_t), ('priority', wintypes.DWORD),
                    ('scheduling', wintypes.DWORD)]

    class _IoCounters(ctypes.Structure):
        _fields_ = [(name, ctypes.c_uint64) for name in
                    ('read_ops', 'write_ops', 'other_ops', 'read_bytes', 'write_bytes', 'other_bytes')]

    class _ExtendedLimit(ctypes.Structure):
        _fields_ = [('basic', _BasicLimit), ('io', _IoCounters), ('process_memory', ctypes.c_size_t),
                    ('job_memory', ctypes.c_size_t), ('peak_process', ctypes.c_size_t),
                    ('peak_job', ctypes.c_size_t)]

    _kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)
    _kernel32.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
    _kernel32.CreateJobObjectW.restype = wintypes.HANDLE
    _kernel32.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    _kernel32.SetInformationJobObject.restype = wintypes.BOOL
    _kernel32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    _kernel32.AssignProcessToJobObject.restype = wintypes.BOOL
    _kernel32.TerminateJobObject.argtypes = [wintypes.HANDLE, wintypes.UINT]
    _kernel32.TerminateJobObject.restype = wintypes.BOOL
    _kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    _kernel32.CloseHandle.restype = wintypes.BOOL

    def _start_windows_job(argv: list[str], cwd: Path, env: Mapping[str, str],
                           control: AttemptControl | None = None) -> subprocess.Popen:
        # The trusted launcher blocks before spawning the target. This closes
        # the otherwise unavoidable race between Popen and job assignment.
        launcher = ('import subprocess,sys; '
                    'gate=sys.stdin.buffer.read(1); '
                    'sys.exit(subprocess.call(sys.argv[1:],stdin=subprocess.DEVNULL) if gate==b"1" else 125)')
        proc = subprocess.Popen([sys.executable, '-c', launcher, *argv], cwd=str(cwd), env=dict(env),
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                creationflags=subprocess.CREATE_NO_WINDOW)
        job = _kernel32.CreateJobObjectW(None, None)
        try:
            if not job:
                raise ctypes.WinError(ctypes.get_last_error())
            limits = _ExtendedLimit()
            limits.basic.flags = 0x00002000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            if not _kernel32.SetInformationJobObject(job, 9, ctypes.byref(limits), ctypes.sizeof(limits)):
                raise ctypes.WinError(ctypes.get_last_error())
            if not _kernel32.AssignProcessToJobObject(job, int(proc._handle)):
                raise ctypes.WinError(ctypes.get_last_error())
            with _LIVE_PG_LOCK:
                _WINDOWS_JOBS[proc.pid] = (job, proc)
            register_process_group(proc.pid, cwd)
            assert proc.stdin is not None
            if control is not None and (control.cancelled or time.monotonic() >= control.deadline):
                control.cancelled = True
                raise RuntimeError('worker attempt has timed out; subprocess was not started')
            proc.stdin.write(b'1')
            proc.stdin.close()
            return proc
        except BaseException:
            proc.kill()
            proc.wait()
            with _LIVE_PG_LOCK:
                _WINDOWS_JOBS.pop(proc.pid, None)
                _LIVE_PROCESS_GROUPS.pop(proc.pid, None)
                _WINDOWS_OWNERS.pop(proc.pid, None)
            if job:
                _kernel32.CloseHandle(job)
            raise


def register_process_group(pgid: int, cwd: Path | None = None) -> None:
    key = int(pgid)
    resolved = None
    if cwd is not None:
        try:
            resolved = Path(cwd).resolve()
        except OSError:
            resolved = Path(cwd)
    with _LIVE_PG_LOCK:
        previous = _LIVE_PROCESS_GROUPS.get(key)
        _LIVE_PROCESS_GROUPS[key] = resolved or previous
        if os.name == 'nt':
            _WINDOWS_OWNERS[key] = threading.get_ident()


def unregister_process_group(pgid: int) -> None:
    with _LIVE_PG_LOCK:
        _LIVE_PROCESS_GROUPS.pop(int(pgid), None)
        _WINDOWS_OWNERS.pop(int(pgid), None)
        job = _WINDOWS_JOBS.pop(int(pgid), None)
    if job is not None and os.name == 'nt':
        _kernel32.CloseHandle(job[0])


def live_process_groups() -> frozenset[int]:
    with _LIVE_PG_LOCK:
        return frozenset(_LIVE_PROCESS_GROUPS)


def windows_process_groups_for_thread(thread_id: int | None) -> frozenset[int]:
    with _LIVE_PG_LOCK:
        return frozenset(pid for pid, owner in _WINDOWS_OWNERS.items() if owner == thread_id)


def live_process_roots(owned: set[int] | None = None) -> list[Path]:
    with _LIVE_PG_LOCK:
        items = _LIVE_PROCESS_GROUPS.items()
        if owned is not None:
            items = ((pgid, cwd) for pgid, cwd in items if pgid in owned)
        return [cwd for _pgid, cwd in items if cwd is not None]


def process_group_alive(pgid: int) -> bool:
    if os.name == 'nt':
        with _LIVE_PG_LOCK:
            entry = _WINDOWS_JOBS.get(int(pgid))
        return entry is not None and entry[1].poll() is None
    try:
        os.kill(pgid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def kill_process_group(pgid: int, *, term_wait: float = 1.0, kill_wait: float = 2.0) -> bool:
    """SIGTERM then SIGKILL a process group. True when the leader is gone."""
    if os.name == 'nt':
        with _LIVE_PG_LOCK:
            entry = _WINDOWS_JOBS.get(int(pgid))
            if entry is None:
                return False  # Never kill an unregistered or reused PID.
            job, proc = entry
            if not _kernel32.TerminateJobObject(job, 1) and proc.poll() is None:
                return False
        try:
            proc.wait(timeout=max(kill_wait, 0.05))
        except subprocess.TimeoutExpired:
            return False
        unregister_process_group(pgid)
        return True
    try:
        os.killpg(pgid, signal.SIGTERM)
    except (ProcessLookupError, PermissionError):
        if not process_group_alive(pgid):
            unregister_process_group(pgid)
            return True
    deadline = time.monotonic() + max(term_wait, 0.05)
    while time.monotonic() < deadline:
        if not process_group_alive(pgid):
            unregister_process_group(pgid)
            return True
        time.sleep(0.05)
    try:
        os.killpg(pgid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass
    deadline = time.monotonic() + max(kill_wait, 0.05)
    while time.monotonic() < deadline:
        if not process_group_alive(pgid):
            unregister_process_group(pgid)
            return True
        time.sleep(0.05)
    gone = not process_group_alive(pgid)
    if gone:
        unregister_process_group(pgid)
    return gone


def _ppid_map() -> dict[int, int]:
    mapping: dict[int, int] = {}
    proc = Path("/proc")
    if not proc.exists():
        return mapping
    for entry in proc.iterdir():
        if not entry.name.isdigit():
            continue
        try:
            raw = (entry / "stat").read_text()
            close = raw.rfind(")")
            ppid = int(raw[close + 2 :].split()[0])
            mapping[int(entry.name)] = ppid
        except (OSError, IndexError, ValueError):
            continue
    return mapping


def descendant_pids(roots: set[int]) -> set[int]:
    children: dict[int, list[int]] = {}
    for pid, ppid in _ppid_map().items():
        children.setdefault(ppid, []).append(pid)
    found: set[int] = set()
    stack = list(roots)
    while stack:
        current = stack.pop()
        for child in children.get(current, ()):
            if child not in found:
                found.add(child)
                stack.append(child)
    return found


def pids_with_cwd_under(roots: Sequence[Path], *, exclude: set[int]) -> set[int]:
    resolved: list[Path] = []
    for root in roots:
        try:
            resolved.append(Path(root).resolve())
        except OSError:
            continue
    if not resolved:
        return set()
    found: set[int] = set()
    proc = Path("/proc")
    if not proc.exists():
        return found
    for entry in proc.iterdir():
        if not entry.name.isdigit():
            continue
        pid = int(entry.name)
        if pid in exclude:
            continue
        try:
            cwd = Path(os.readlink(entry / "cwd")).resolve()
        except OSError:
            continue
        for root in resolved:
            try:
                cwd.relative_to(root)
            except ValueError:
                continue
            found.add(pid)
            break
    return found


def kill_pid(pid: int) -> None:
    try:
        os.killpg(pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError, OSError):
        pass
    try:
        os.kill(pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError, OSError):
        pass


def kill_live_process_groups(owned: set[int] | None = None) -> list[int]:
    """Kill registered groups plus descendants and processes whose cwd is under a tracked root."""
    targets = set(owned) if owned is not None else set(live_process_groups())
    if os.name == 'nt':
        return [pid for pid in targets if not kill_process_group(pid)]
    self_pid = os.getpid()
    extra = descendant_pids(targets)
    extra |= pids_with_cwd_under(live_process_roots(targets), exclude={self_pid})
    leftover: list[int] = []
    for pgid in targets:
        if not kill_process_group(pgid):
            leftover.append(pgid)
    still: list[int] = []
    for pid in extra:
        if pid == self_pid or pid in targets:
            continue
        if process_group_alive(pid):
            kill_pid(pid)
        if process_group_alive(pid):
            still.append(pid)
    return leftover + still


def path_is_allowed(path: Path, roots: Sequence[Path]) -> bool:
    """True when the resolved path is the root or a path inside it."""
    resolved = path.resolve()
    for root in roots:
        try:
            resolved.relative_to(root.resolve())
        except ValueError:
            continue
        return True
    return False


def sensitive_key(name: str) -> bool:
    upper = name.upper()
    if any(marker in upper for marker in _SENSITIVE_MARKERS):
        return True
    return any(upper.startswith(prefix) for prefix in _SENSITIVE_PREFIXES)


def secret_values(environ: Mapping[str, str]) -> list[str]:
    values: list[str] = []
    for key, value in environ.items():
        if sensitive_key(key) and len(value) >= 8:
            values.append(value)
    return values


def redact(text: str, secrets: Sequence[str] | None = None) -> str:
    cleaned = text
    for secret in secrets or ():
        if secret and len(secret) >= 8:
            cleaned = cleaned.replace(secret, "[REDACTED]")
    for pattern in _SECRET_PATTERNS:
        cleaned = pattern.sub("[REDACTED]", cleaned)
    return cleaned


def child_env(
    *,
    home: Path,
    tmp: Path,
    extra_path_dirs: Sequence[str] = (),
    passthrough: Mapping[str, str] | None = None,
) -> dict[str, str]:
    """Allowlisted environment. Host credentials stay in the parent process."""
    parts = [str(path) for path in extra_path_dirs if path]
    for system in ("/usr/local/bin", "/usr/bin", "/bin"):
        if system not in parts:
            parts.append(system)
    if os.name == 'nt':
        # Windows tools (including git) are not under POSIX system directories.
        parts.extend(part for part in os.environ.get('PATH', '').split(os.pathsep) if part and part not in parts)
    env = {
        "PATH": os.pathsep.join(parts),
        "HOME": str(home),
        "TMPDIR": str(tmp),
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONNOUSERSITE": "1",
        "PYTHONSAFEPATH": "1",
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_TERMINAL_PROMPT": "0",
        "GIT_AUTHOR_NAME": "max-agent",
        "GIT_AUTHOR_EMAIL": "max-agent@localhost",
        "GIT_COMMITTER_NAME": "max-agent",
        "GIT_COMMITTER_EMAIL": "max-agent@localhost",
    }
    if os.name == 'nt':
        for key in ('SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT'):
            if os.environ.get(key):
                env[key] = os.environ[key]
        env.update({'USERPROFILE': str(home), 'TEMP': str(tmp), 'TMP': str(tmp)})
    for key, value in (passthrough or {}).items():
        if key in ALLOWED_PASSTHROUGH and value:
            env[key] = value
    return env


def clamp_output_bytes(value: int) -> int:
    return max(32, min(int(value), HARD_MAX_OUTPUT_BYTES))


def run_bounded(
    argv: Sequence[str],
    *,
    cwd: Path,
    env: Mapping[str, str],
    timeout_seconds: float,
    cancel_file: Path | None = None,
    max_output_bytes: int = MAX_OUTPUT_BYTES,
    secrets: Sequence[str] = (),
) -> BoundedRun:
    """Run `argv` with `shell=False`. A string command is rejected."""
    if isinstance(argv, str) or not isinstance(argv, (list, tuple)) or not argv:
        raise TypeError("argv must be a non-empty list of strings")
    if any(not isinstance(arg, str) for arg in argv):
        raise TypeError("argv must be a non-empty list of strings")
    argv_list = list(argv)
    limit = clamp_output_bytes(max_output_bytes)
    control = getattr(_ATTEMPT_LOCAL, 'control', None)
    if control is None:
        proc = _start_controlled(argv_list, cwd, env)
    else:
        with control.lock:
            if control.cancelled or time.monotonic() >= control.deadline:
                control.cancelled = True
                raise RuntimeError('worker attempt has timed out; subprocess was not started')
            proc = _start_controlled(argv_list, cwd, env, control)
    stdout_parts: list[bytes] = []
    stderr_parts: list[bytes] = []
    stdout_count = [0]
    stderr_count = [0]
    threads = [
        threading.Thread(target=_drain, args=(proc.stdout, stdout_parts, stdout_count), daemon=True),
        threading.Thread(target=_drain, args=(proc.stderr, stderr_parts, stderr_count), daemon=True),
    ]
    for thread in threads:
        thread.start()

    deadline = time.monotonic() + max(timeout_seconds, 0.05)
    timed_out = False
    cancelled = False
    while proc.poll() is None:
        if cancel_file is not None and cancel_file.exists():
            cancelled = True
            _terminate(proc)
            break
        if time.monotonic() >= deadline:
            timed_out = True
            _terminate(proc)
            break
        time.sleep(0.05)
    try:
        if proc.poll() is None:
            _terminate(proc)
    finally:
        if proc.poll() is not None:
            unregister_process_group(proc.pid)
    for thread in threads:
        thread.join(timeout=2)

    raw_out = b"".join(stdout_parts)
    raw_err = b"".join(stderr_parts)
    stdout, out_trunc = _present(raw_out, limit, secrets)
    stderr, err_trunc = _present(raw_err, limit, secrets)
    exit_code = None if timed_out or cancelled else proc.returncode
    return BoundedRun(
        exit_code=exit_code,
        stdout=stdout,
        stderr=stderr,
        timed_out=timed_out,
        cancelled=cancelled,
        truncated=out_trunc or err_trunc or stdout_count[0] >= _HARD_READ_BYTES or stderr_count[0] >= _HARD_READ_BYTES,
        argv=argv_list,
    )


def _present(raw: bytes, limit: int, secrets: Sequence[str]) -> tuple[str, bool]:
    captured = raw[:_HARD_READ_BYTES]
    text = redact(captured.decode("utf-8", errors="replace"), secrets)
    truncated = len(raw) > limit or len(captured) < len(raw)
    if len(text.encode("utf-8")) > limit:
        text = text.encode("utf-8")[:limit].decode("utf-8", errors="ignore") + "\n[truncated]"
        truncated = True
    elif truncated:
        text += "\n[truncated]"
    return text, truncated


def _drain(pipe, parts: list[bytes], counter: list[int]) -> None:
    try:
        while True:
            chunk = pipe.read(8192)
            if not chunk:
                break
            if counter[0] < _HARD_READ_BYTES:
                room = _HARD_READ_BYTES - counter[0]
                parts.append(chunk[:room])
                counter[0] += len(chunk[:room])
    finally:
        pipe.close()


def _terminate(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        unregister_process_group(proc.pid)
        return
    kill_process_group(proc.pid)
    try:
        proc.wait(timeout=0.2)
    except subprocess.TimeoutExpired:
        return

