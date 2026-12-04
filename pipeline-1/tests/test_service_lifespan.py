import asyncio
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi import HTTPException

from service.app import app, lifespan, start_stream as start_stream_route


def test_service_stream_config_path_can_be_persisted_outside_the_image(tmp_path, monkeypatch):
    streams_file = tmp_path / "streams.json"
    monkeypatch.setenv("SERVICE_STREAMS_FILE", str(streams_file))
    monkeypatch.setattr("service.app.manager", None)
    monkeypatch.setattr("service.app.SERVICE_MAX_STREAMS", 7)

    async def run_lifespan():
        async with lifespan(app):
            pass

    with patch("service.app.StreamManager") as manager_factory:
        asyncio.run(run_lifespan())

    assert manager_factory.call_args.kwargs["streams_file"] == Path(streams_file)
    assert manager_factory.call_args.kwargs["max_active_streams"] == 7


def test_stream_manager_rejects_start_when_active_limit_is_reached(tmp_path):
    from service.manager import StreamConfig, StreamManager

    manager = StreamManager(
        streams_file=tmp_path / "streams.json",
        video_dir=tmp_path,
        rtsp_base="rtsp://localhost:8554",
        service_token="test-token",
        max_active_streams=1,
    )
    manager._streams["waiting"] = StreamConfig(
        id="waiting",
        name="Waiting stream",
        source={"type": "rtsp", "url": "rtsp://camera.example/stream"},
    )

    class ActiveWorker:
        def poll(self):
            return None

    manager._workers["already-running"] = ActiveWorker()

    assert manager.start_stream("waiting") is False
    status = manager.get_status("waiting")
    assert status["state"] == "error"
    assert status["last_error"] == "Maximum active stream limit of 1 reached"

    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(start_stream_route("waiting", manager, None))

    assert exc_info.value.status_code == 409
    assert exc_info.value.detail == "Maximum active stream limit of 1 reached"
