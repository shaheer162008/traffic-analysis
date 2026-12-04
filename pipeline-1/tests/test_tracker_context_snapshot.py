import json
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import cv2

import tracker
from tracker import AsyncSnapshotSaver, TrackState, VehicleTrackerManager, plate_status_for_track


class FakeSnapshotSaver:
    def __init__(self):
        self.saved = {}
        self.flushed = False

    def submit(self, path, image):
        self.saved[Path(path).name] = image.copy()

    def flush(self):
        self.flushed = True


class RecordingEventBus:
    def __init__(self, snapshot_saver):
        self.snapshot_saver = snapshot_saver
        self.published_after_flush = False

    def publish(self, event):
        self.published_after_flush = self.snapshot_saver.flushed


def test_event_includes_full_frame_context_snapshot_without_debug_mode(monkeypatch, tmp_path):
    frame = np.zeros((24, 32, 3), dtype=np.uint8)
    config = SimpleNamespace(
        camera_id="CAM-00001",
        snapshot_max_width=16,
        snapshots_dir=tmp_path / "snapshots",
        events_jsonl_path=tmp_path / "events.jsonl",
        events_json_path=tmp_path / "events.json",
        include_remarks=False,
        print_events_to_terminal=False,
    )
    manager = VehicleTrackerManager.__new__(VehicleTrackerManager)
    manager.config = config
    manager.snapshot_saver = FakeSnapshotSaver()
    manager._validate_and_finalize_plate = lambda track: False
    manager.finalize_track_plate_reads = lambda track: None
    manager.event_counter = 0
    manager._used_event_ids = set()
    manager.recent_emitted_plates = {}
    manager.emitted_events = []
    manager.emitted_events_meta = []
    manager._event_vehicle_crops = {}
    manager.total_unique_vehicles = 0
    manager.total_with_plate = 0
    manager.total_without_plate = 0
    manager.event_bus = RecordingEventBus(manager.snapshot_saver)
    monkeypatch.setattr(tracker, "generate_event_id", lambda camera_id, now: "20261130_ABCDEFGH")

    track = TrackState(
        track_id=1,
        global_id="CAM-00001:1",
        first_frame_idx=1,
        last_frame_idx=1,
        best_full_frame=frame,
        best_raw_box=[5, 5, 20, 20],
        vehicle_type="car",
    )

    event = manager._emit_event(track, current_timestamp=0.0)

    assert manager.event_bus.published_after_flush
    assert event["plate_status"] == "not_assessable"
    assert event["snapshot_context"] == "context_20261130_ABCDEFGH.jpg"
    saved_context = manager.snapshot_saver.saved[event["snapshot_context"]]
    assert saved_context.shape == (12, 16, 3)
    assert saved_context[2, 2].tolist() == [0, 140, 255]
    stored_event = json.loads(config.events_json_path.read_text(encoding="utf-8"))[0]
    assert stored_event["snapshot_context"] == event["snapshot_context"]


def test_snapshot_saver_encodes_context_as_jpeg(tmp_path):
    path = tmp_path / "context_test.jpg"
    saver = AsyncSnapshotSaver()
    saver.submit(path, np.zeros((24, 32, 3), dtype=np.uint8))
    saver.flush()
    assert path.is_file()
    saver.stop()
    saved = cv2.imread(str(path))
    assert saved is not None
    assert saved.shape == (24, 32, 3)


def test_plate_status_distinguishes_detection_from_absence_and_unassessable():
    track = TrackState(track_id=1, global_id="CAM-00001:1", first_frame_idx=1, last_frame_idx=1)
    assert plate_status_for_track(track, has_plate=True) == "read"

    track.plate_region_seen = True
    assert plate_status_for_track(track, has_plate=False) == "detected_unreadable"

    track.plate_region_seen = False
    track.plate_search_attempts = 1
    track.entered_readable_zone = True
    track.best_snapshot_complete = True
    assert plate_status_for_track(track, has_plate=False) == "no_plate_found"

    track.best_snapshot_complete = False
    assert plate_status_for_track(track, has_plate=False) == "not_assessable"
