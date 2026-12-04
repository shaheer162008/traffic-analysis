from sinks.postgres_sink import PostgresSink


class FakeCursor:
    def __init__(self, rowcount):
        self.rowcount = rowcount

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        return False

    def execute(self, query, params):
        self.query = query
        self.params = params


class FakeConnection:
    def __init__(self, cursor):
        self.cursor_instance = cursor

    def cursor(self):
        return self.cursor_instance


def test_duplicate_event_is_treated_as_already_saved(monkeypatch):
    sink = PostgresSink("postgresql://example.invalid/db")
    cursor = FakeCursor(rowcount=0)
    sink._conn = FakeConnection(cursor)
    monkeypatch.setattr(sink, "_ensure_connection", lambda: True)

    event = {
        "event_id": "20261130_ABCDEFGH",
        "camera_id": "CAM-00001",
        "date": "2026-11-30",
        "time": "02:00:00",
        "snapshot_context": "context_20261130_ABCDEFGH.jpg",
        "context_key": "CAM-00001/2026-11-30/20261130_ABCDEFGH/context.jpg",
    }

    assert sink._execute_insert(event) is True
    assert "ON CONFLICT DO NOTHING" in cursor.query
    assert "snapshot_context" in cursor.query
    assert cursor.params[6] == event["snapshot_context"]
    assert cursor.params[15] == "not_assessable"
    assert cursor.params[-1] == event["context_key"]
