import os
import threading
import time

import numpy as np

import rtsp_reader


class FakeCapture:
    def __init__(self):
        self.frame_index = 0
        self.retrieve_count = 0
        self.first_ten_grabbed = threading.Event()
        self.release_tenth = threading.Event()
        self.thirty_grabbed = threading.Event()
        self.released = False
        self.buffer_size = None

    def isOpened(self):
        return True

    def set(self, property_id, value):
        if property_id == rtsp_reader.cv2.CAP_PROP_BUFFERSIZE:
            self.buffer_size = value
        return True

    def get(self, property_id):
        if property_id == rtsp_reader.cv2.CAP_PROP_FRAME_WIDTH:
            return 2.0
        if property_id == rtsp_reader.cv2.CAP_PROP_FRAME_HEIGHT:
            return 2.0
        if property_id == rtsp_reader.cv2.CAP_PROP_FPS:
            return 30.0
        if property_id == rtsp_reader.cv2.CAP_PROP_POS_MSEC:
            return self.frame_index * 1000 / 30
        return 0.0

    def grab(self):
        self.frame_index += 1
        if self.frame_index == 10:
            self.first_ten_grabbed.set()
            self.release_tenth.wait(timeout=2)
        if self.frame_index >= 30:
            self.thirty_grabbed.set()
        time.sleep(0.001)
        return True

    def retrieve(self):
        self.retrieve_count += 1
        return True, np.full((2, 2, 3), self.frame_index, dtype=np.uint8)

    def release(self):
        self.released = True


class ClosedCapture(FakeCapture):
    def isOpened(self):
        return False


def test_reader_drops_initial_frames_and_decodes_only_on_demand(monkeypatch):
    capture = FakeCapture()
    options_key = "OPENCV_FFMPEG_CAPTURE_OPTIONS"
    expected_options = "rtsp_transport;tcp|fflags;nobuffer|flags;low_delay"
    if options_key in os.environ:
        monkeypatch.setitem(os.environ, options_key, os.environ[options_key])
    else:
        monkeypatch.delenv(options_key, raising=False)
    options_seen = []

    def create_capture(*args):
        options_seen.append(os.environ.get(options_key))
        return capture

    monkeypatch.setattr(rtsp_reader.cv2, "VideoCapture", create_capture)
    reader = rtsp_reader.RTSPFrameReader("rtsp://camera.example/live")
    try:
        assert capture.first_ten_grabbed.wait(timeout=1)
        assert capture.retrieve_count == 0
        assert capture.buffer_size == 1

        result = {}
        consumer = threading.Thread(
            target=lambda: result.setdefault("frame", reader.read(timeout=2)),
        )
        consumer.start()
        capture.release_tenth.set()
        consumer.join(timeout=3)

        assert not consumer.is_alive()
        assert options_seen == [expected_options]
        ok, frame = result["frame"]
        assert ok
        assert int(frame[0, 0, 0]) >= 11
        assert capture.retrieve_count == 1

        assert capture.thirty_grabbed.wait(timeout=1)
        assert capture.retrieve_count == 1
        ok, latest = reader.read(timeout=1)
        assert ok
        assert int(latest[0, 0, 0]) > int(frame[0, 0, 0])
        assert capture.retrieve_count == 2
    finally:
        reader.stop()

    assert capture.released


def test_reader_uses_exponential_backoff_when_capture_cannot_open(monkeypatch):
    captures = []
    backoffs = []
    transports = []
    options_key = "OPENCV_FFMPEG_CAPTURE_OPTIONS"
    if options_key in os.environ:
        monkeypatch.setitem(os.environ, options_key, os.environ[options_key])
    else:
        monkeypatch.delenv(options_key, raising=False)

    def create_capture(*args):
        transports.append(os.environ.get(options_key))
        capture = ClosedCapture()
        captures.append(capture)
        return capture

    def record_backoff(reader, backoff):
        backoffs.append(backoff)
        if len(backoffs) == 2:
            reader._stop_event.set()

    monkeypatch.setattr(rtsp_reader.cv2, "VideoCapture", create_capture)
    monkeypatch.setattr(
        rtsp_reader.RTSPFrameReader,
        "_wait_before_reconnect",
        record_backoff,
    )
    reader = rtsp_reader.RTSPFrameReader("rtsp://camera.example/live")
    reader._thread.join(timeout=1)
    reader.stop()

    assert backoffs == [1.0, 2.0]
    assert len(captures) == 2
    assert transports == [
        "rtsp_transport;tcp|fflags;nobuffer|flags;low_delay",
        "rtsp_transport;udp|fflags;nobuffer|flags;low_delay",
    ]
    assert all(capture.released for capture in captures)


def test_continuous_reader_exposes_new_frames_independently_of_inference(monkeypatch):
    capture = FakeCapture()
    monkeypatch.setattr(rtsp_reader.cv2, "VideoCapture", lambda *args: capture)
    reader = rtsp_reader.RTSPFrameReader("rtsp://camera.example/live", continuous=True)
    try:
        assert capture.first_ten_grabbed.wait(timeout=1)
        assert capture.retrieve_count == 0

        capture.release_tenth.set()
        first = reader.latest_frame(timeout=1)
        assert first is not None
        sequence, frame = first
        assert sequence > 0
        assert int(frame[0, 0, 0]) >= 11

        frame[:] = 0
        next_frame = reader.latest_frame(after_sequence=sequence, timeout=1)
        assert next_frame is not None
        next_sequence, next_image = next_frame
        assert next_sequence > sequence
        assert int(next_image[0, 0, 0]) > 0

        assert capture.retrieve_count > 1
    finally:
        reader.stop()
