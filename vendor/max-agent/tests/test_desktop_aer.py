import json

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from max_agent.db.base import Base
from max_agent.db.models import AERExportRow
from max_agent.kernel.journal import Journal
from max_agent.kernel.service import TaskService
from max_agent.models.aer import normalize_usage
from max_agent.models.schemas import TaskCreate


def database(tmp_path):
    engine = create_engine(f"sqlite:///{(tmp_path / 'test.db').as_posix()}")
    Base.metadata.create_all(engine)
    return engine


def test_exports_after_commit_and_never_after_rollback(tmp_path, monkeypatch):
    engine = database(tmp_path)
    directory = tmp_path / "aer"
    monkeypatch.setenv("MAX_AGENT_AER_DIR", str(directory))
    with Session(engine) as session:
        TaskService(session).create(TaskCreate(goal="rollback"))
        assert not list(directory.glob("*.json"))
        session.rollback()
        assert not list(directory.glob("*.json"))
        TaskService(session).create(TaskCreate(goal="commit"))
        assert not list(directory.glob("*.json"))
        session.commit()
    with Session(engine) as session:
        rows = session.query(AERExportRow).all()
        assert rows and all(row.status == "exported" for row in rows)
        records = [json.loads(p.read_text(encoding="utf-8")) for p in directory.glob("*.json")]
        assert len(records) == len(rows)
        assert all(record["payload"].get("goal") != "rollback" for record in records)


def test_missing_sink_stays_pending_and_can_be_retried(tmp_path, monkeypatch):
    engine = database(tmp_path)
    monkeypatch.delenv("MAX_AGENT_AER_DIR", raising=False)
    with Session(engine) as session:
        TaskService(session).create(TaskCreate(goal="offline"))
        session.commit()
    with Session(engine) as session:
        rows = session.query(AERExportRow).all()
        assert rows and all(row.status == "pending" and row.attempts == 0 for row in rows)
        assert Journal(session).retry_exports().delivered == 0
        session.commit()
    directory = tmp_path / "aer"
    monkeypatch.setenv("MAX_AGENT_AER_DIR", str(directory))
    with Session(engine) as session:
        result = Journal(session).retry_exports()
        session.commit()
        assert result.delivered == len(rows)
    assert len(list(directory.glob("*.json"))) == len(rows)


def test_retry_does_not_export_uncommitted_events(tmp_path, monkeypatch):
    engine = database(tmp_path)
    directory = tmp_path / "aer"
    monkeypatch.setenv("MAX_AGENT_AER_DIR", str(directory))
    with Session(engine) as session:
        TaskService(session).create(TaskCreate(goal="uncommitted"))
        assert Journal(session).retry_exports().delivered == 0
        assert not list(directory.glob("*.json"))
        session.rollback()


def test_token_only_measurement_does_not_invent_money():
    reading = normalize_usage({"marker": "measured", "input_tokens": 12, "output_tokens": 5})
    assert reading.marker == "unknown" and reading.amount is None
    assert reading.token_marker == "measured"
    assert (reading.input_tokens, reading.output_tokens) == (12, 5)
    again = normalize_usage(reading.model_dump())
    assert again.token_marker == "measured" and again.input_tokens == 12
    unknown = normalize_usage({"input_tokens": 12})
    assert unknown.token_marker == "unknown" and unknown.input_tokens is None


def test_failed_export_is_durable_and_retryable(tmp_path):
    from max_agent.kernel.aer import FileAERAdapter

    class Broken:
        def export_record(self, record):
            raise OSError("sink unavailable")

    engine = database(tmp_path)
    with Session(engine) as session:
        service = TaskService(session)
        service.journal = Journal(session, aer=Broken())
        service.create(TaskCreate(goal="retry failure"))
        session.commit()
    with Session(engine) as session:
        rows = session.query(AERExportRow).all()
        failed = [row for row in rows if row.status == "failed"]
        assert failed and all(row.last_error == "sink unavailable" for row in failed)
        retried = Journal(session, aer=FileAERAdapter(tmp_path / "recovered")).retry_exports()
        assert retried.delivered >= len(failed)
        session.commit()
    with Session(engine) as session:
        assert all(row.status == "exported" and row.last_error is None for row in session.query(AERExportRow))


def test_nested_commit_followed_by_outer_rollback_has_no_export(tmp_path, monkeypatch):
    engine = database(tmp_path)
    directory = tmp_path / "aer"
    monkeypatch.setenv("MAX_AGENT_AER_DIR", str(directory))
    with Session(engine) as session:
        with session.begin_nested():
            TaskService(session).create(TaskCreate(goal="nested"))
        assert not list(directory.glob("*.json"))
        session.rollback()
    assert not list(directory.glob("*.json"))


def test_real_session_scope_commits_before_dispatch(tmp_path, monkeypatch):
    from max_agent.db.session import init_db, reset_engine, session_scope

    directory = tmp_path / "aer"
    monkeypatch.setenv("MAX_AGENT_DB_PATH", str(tmp_path / "kernel.db"))
    monkeypatch.delenv("MAX_AGENT_DATABASE_URL", raising=False)
    monkeypatch.setenv("MAX_AGENT_AER_DIR", str(directory))
    reset_engine()
    try:
        init_db()
        with session_scope() as session:
            TaskService(session).create(TaskCreate(goal="real session"))
            assert not list(directory.glob("*.json"))
        with session_scope() as session:
            rows = session.query(AERExportRow).all()
            assert rows and all(row.status == "exported" for row in rows)
        assert len(list(directory.glob("*.json"))) == len(rows)
    finally:
        reset_engine()
