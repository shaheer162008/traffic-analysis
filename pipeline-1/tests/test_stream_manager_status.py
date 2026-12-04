import threading
import time
from datetime import datetime

from service.manager import StreamManager, StreamStatus


class ExitedWorker:
    def poll(self):
        return 1


def test_status_monitor_marks_exited_worker_as_error():
    manager = StreamManager.__new__(StreamManager)
    manager._lock = threading.RLock()
    manager._workers = {"jama": ExitedWorker()}
    manager._publishers = {}
    manager._status = {"jama": StreamStatus(state="running", worker_pid=123)}

    manager._update_status_loop("jama")

    status = manager._status["jama"]
    assert status.state == "error"
    assert status.last_error == "Worker exited with code 1"
    assert status.worker_pid is None
    assert "jama" not in manager._workers


def test_relayed_frame_marks_managed_stream_running():
    manager = StreamManager.__new__(StreamManager)
    manager._lock = threading.RLock()
    manager._workers = {"jama": object()}
    manager._status = {"jama": StreamStatus(state="starting")}

    manager.record_external_frame("jama")

    status = manager._status["jama"]
    assert status.state == "running"
    assert status.frames == 1
    assert status.last_frame_monotonic is not None
    assert status.reconnect_attempts == 0


def test_stale_frames_trigger_automatic_reconnect(monkeypatch):
    manager = StreamManager.__new__(StreamManager)
    manager._lock = threading.RLock()
    worker = ExitedWorker()
    worker.poll = lambda: None
    manager._workers = {"test": worker}
    manager._publishers = {}
    manager._status = {
        "test": StreamStatus(
            state="running",
            started_at=datetime.now().isoformat(),
            last_frame_monotonic=time.monotonic() - 11,
        )
    }
    restarted = []

    def restart_stream(stream_id):
        restarted.append(stream_id)
        manager._status[stream_id].state = "starting"
        return True

    manager.restart_stream = restart_stream
    monkeypatch.setattr("service.manager.time.sleep", lambda _seconds: None)

    manager._update_status_loop("test")

    status = manager._status["test"]
    assert restarted == ["test"]
    assert status.state == "starting"
    assert status.last_error == "Reconnecting to stream (attempt 1/5); video stopped arriving"


def test_stream_recovery_during_backoff_cancels_restart(monkeypatch):
    manager = StreamManager.__new__(StreamManager)
    manager._lock = threading.RLock()
    worker = ExitedWorker()
    poll_codes = iter([None, 1])
    worker.poll = lambda: next(poll_codes)
    manager._workers = {"test": worker}
    manager._publishers = {}
    manager._status = {
        "test": StreamStatus(
            state="running",
            started_at=datetime.now().isoformat(),
            last_frame_monotonic=time.monotonic() - 11,
        )
    }
    restarted = []
    manager.restart_stream = lambda stream_id: restarted.append(stream_id)

    def recover_during_backoff(_seconds):
        manager.record_external_frame("test")

    monkeypatch.setattr("service.manager.time.sleep", recover_during_backoff)

    manager._update_status_loop("test")

    status = manager._status["test"]
    assert restarted == []
    assert status.frames == 1
    assert status.state == "error"
    assert status.last_error == "Worker exited with code 1"
