import numpy as np
from types import SimpleNamespace

import config
from config import PipelineConfig
from pipeline import VehicleALPRPipeline
from run import parse_args
from tracker import TrackState, VehicleTrackerManager


def test_default_config_does_not_starve_alpr():
    cfg = PipelineConfig(camera_id="CAM-00001")
    assert cfg.alpr_frame_interval == 3
    assert cfg.alpr_max_tracks_per_pass == 2
    assert cfg.vehicle_conf_thresh == 0.25
    assert cfg.partial_plate_policy == "drop"
    assert cfg.min_confident_plate_conf == 0.82
    assert cfg.conf_per_class.get("bike") == 0.18


def test_cli_defaults_align_with_alpr_coverage(monkeypatch):
    monkeypatch.setattr("sys.argv", ["run.py"])
    args = parse_args()
    assert args.alpr_interval == 3
    assert args.vehicle_conf == 0.25
    assert args.partial_plate_policy == "drop"


def test_frames_tracked_counts_distinct_frames_without_double_increment(tmp_path):
    cfg = PipelineConfig(
        camera_id="CAM-TEST",
        base_output_dir=tmp_path,
        snapshots_dir=tmp_path / "snapshots",
        events_json_path=tmp_path / "events.json",
        events_jsonl_path=tmp_path / "events.jsonl",
        outbox_path=tmp_path / "outbox.jsonl",
        min_track_frames=3,
    )
    mgr = VehicleTrackerManager(cfg)
    frame = np.zeros((200, 200, 3), dtype=np.uint8)

    t = mgr.update_track(1, [20, 20, 120, 120], frame, frame_idx=10, raw_det_box=[20, 20, 120, 120], vehicle_type="car", det_conf=0.9)
    assert t.frames_tracked == 1

    mgr.update_track(1, [22, 22, 122, 122], frame, frame_idx=11, raw_det_box=[22, 22, 122, 122], vehicle_type="car", det_conf=0.9)
    assert t.frames_tracked == 2

    mgr.mark_disappeared_tracks(set())
    emitted = mgr.check_and_emit_events(12, force_all=True)
    assert emitted == []
    assert mgr.total_tracks_dropped == 1


def test_unclipped_midframe_snapshot_preferred_over_border_touching_box(tmp_path):
    cfg = PipelineConfig(
        camera_id="CAM-TEST",
        base_output_dir=tmp_path,
        snapshots_dir=tmp_path / "snapshots",
        events_json_path=tmp_path / "events.json",
        events_jsonl_path=tmp_path / "events.jsonl",
        outbox_path=tmp_path / "outbox.jsonl",
    )
    mgr = VehicleTrackerManager(cfg)
    frame = np.zeros((200, 200, 3), dtype=np.uint8)
    # Uniform texture so sharpness is identical across boxes
    frame[20:198, 20:160] = 255
    frame[25:195:4, 25:155:4] = 80

    mgr.update_track(1, [30, 30, 140, 140], frame, frame_idx=1, raw_det_box=[30, 30, 140, 140], vehicle_type="car", det_conf=0.9)
    mgr.commit_frame_snapshots()
    assert mgr.tracks[1].best_snapshot_frame_idx == 1

    # Larger box touching bottom border (y2 == 200) must not beat clean unclipped box
    mgr.update_track(1, [25, 40, 150, 200], frame, frame_idx=2, raw_det_box=[25, 40, 150, 200], vehicle_type="car", det_conf=0.9)
    mgr.commit_frame_snapshots()
    assert mgr.tracks[1].best_snapshot_frame_idx == 1


def test_single_read_with_weak_character_does_not_lock_early(tmp_path):
    cfg = PipelineConfig(
        camera_id="CAM-TEST",
        base_output_dir=tmp_path,
        snapshots_dir=tmp_path / "snapshots",
        events_json_path=tmp_path / "events.json",
        events_jsonl_path=tmp_path / "events.jsonl",
        outbox_path=tmp_path / "outbox.jsonl",
        min_plate_reads_for_event=2,
    )
    mgr = VehicleTrackerManager(cfg)
    frame = np.zeros((200, 200, 3), dtype=np.uint8)
    plate_crop = np.full((30, 100, 3), 200, dtype=np.uint8)
    plate_crop[:, ::2] = 60
    mgr.update_track(1, [20, 20, 150, 150], frame, frame_idx=1, raw_det_box=[20, 20, 150, 150], vehicle_type="car", det_conf=0.9)

    # Mean conf 0.90, but first char has 0.58 (below 0.82 lock floor) -> must NOT lock on single read
    mgr.update_track_plate(
        track_id=1,
        raw_text="3L3CBJ1384",
        ocr_conf=0.90,
        det_conf=0.90,
        plate_crop=plate_crop,
        frame=frame,
        per_char_confs=[0.58, 0.95, 0.95, 0.95, 0.95, 0.95, 0.95, 0.95, 0.95, 0.95],
        plate_w=100,
        plate_h=30,
        frame_idx=1,
        plate_bbox_frame=[40, 120, 140, 145],
    )
    assert mgr.tracks[1].plate_confident_reached is False

    # Subsequent high-confidence read should still be accepted and fix the character
    mgr.update_track_plate(
        track_id=1,
        raw_text="DL3CBJ1384",
        ocr_conf=0.99,
        det_conf=0.95,
        plate_crop=plate_crop,
        frame=frame,
        per_char_confs=[0.99] * 10,
        plate_w=100,
        plate_h=30,
        frame_idx=3,
        plate_bbox_frame=[40, 120, 140, 145],
    )
    assert mgr.tracks[1].best_plate_text == "DL3CBJ1384"
    assert mgr.tracks[1].plate_confident_reached is True


def test_alpr_pass_prioritizes_unscanned_tracks_over_repeated_large_track():
    p = VehicleALPRPipeline.__new__(VehicleALPRPipeline)
    p.config = PipelineConfig(
        camera_id="CAM-TEST",
        alpr_max_tracks_per_pass=1,
        alpr_on_crops=False,
        enable_smart_gating=False,
    )
    called_for = []
    t_big = TrackState(track_id=1, global_id="CAM-TEST:1", first_frame_idx=1, last_frame_idx=5, best_vehicle_area=50000.0, plate_search_attempts=3)
    t_small = TrackState(track_id=2, global_id="CAM-TEST:2", first_frame_idx=3, last_frame_idx=5, best_vehicle_area=12000.0, plate_search_attempts=0)

    p.tracker_manager = SimpleNamespace(
        tracks={1: t_big, 2: t_small},
        record_plate_search=lambda tid: called_for.append(tid),
        match_and_update_plates=lambda *a, **kw: None,
    )
    p.alpr = SimpleNamespace(predict=lambda frame: [])
    p._extract_ocr_confidences = lambda *a: ("", 0.0, [])

    p._run_alpr_for_tracks(np.zeros((100, 100, 3), dtype=np.uint8), {1, 2}, frame_idx=5)
    assert called_for == [2]


def test_merge_tracks_keeps_full_plate_over_truncated_suffix(tmp_path):
    cfg = PipelineConfig(
        camera_id="CAM-TEST",
        base_output_dir=tmp_path,
        snapshots_dir=tmp_path / "snapshots",
        events_json_path=tmp_path / "events.json",
        events_jsonl_path=tmp_path / "events.jsonl",
        outbox_path=tmp_path / "outbox.jsonl",
    )
    mgr = VehicleTrackerManager(cfg)
    t_full = TrackState(
        track_id=1, global_id="CAM-TEST:1", first_frame_idx=1, last_frame_idx=20,
        best_plate_text="DL7CD5017", best_plate_conf=0.98, plate_confident_reached=True,
    )
    t_trunc = TrackState(
        track_id=2, global_id="CAM-TEST:2", first_frame_idx=22, last_frame_idx=30,
        best_plate_text="DL7CD501", best_plate_conf=0.99, plate_confident_reached=True,
    )
    mgr.merge_tracks(survivor=t_trunc, absorbed=t_full)
    assert t_trunc.best_plate_text == "DL7CD5017"


def test_preview_overlay_accepts_four_tuple_with_plate():
    from pipeline import _annotate_vehicle_preview

    frame = np.zeros((100, 160, 3), dtype=np.uint8)
    preview = _annotate_vehicle_preview(frame, ((7, "car", (15.0, 25.0, 120.0, 90.0), "DL7CD5017"),))
    assert preview is not frame
    assert np.any(preview)
    assert not np.any(frame)


def test_wsl_loopback_source_rewrites_to_gateway_preserving_auth(monkeypatch):
    import rtsp_reader

    monkeypatch.setattr(rtsp_reader, "_is_wsl", lambda: True)
    monkeypatch.setattr(rtsp_reader, "_wsl_default_gateway", lambda: "172.22.80.1")
    monkeypatch.setattr(
        rtsp_reader,
        "_tcp_reachable",
        lambda host, port, timeout: host == "172.22.80.1" and port == 8554,
    )

    assert rtsp_reader._resolve_wsl_loopback_source("rtsp://127.0.0.1:8554/cctv") == "rtsp://172.22.80.1:8554/cctv"
    assert (
        rtsp_reader._resolve_wsl_loopback_source("rtsp://admin:secret@localhost:8554/stream?tcp")
        == "rtsp://admin:secret@172.22.80.1:8554/stream?tcp"
    )
    assert rtsp_reader._resolve_wsl_loopback_source("rtsp://192.168.1.10:8554/cctv") == "rtsp://192.168.1.10:8554/cctv"


def test_plate_ownership_rejects_foreground_vehicle_and_roof_plates():
    car_back = TrackState(track_id=1, global_id="CAM:1", first_frame_idx=1, last_frame_idx=5, vehicle_type="car", raw_box=[100.0, 100.0, 400.0, 350.0])
    bike_front = TrackState(track_id=2, global_id="CAM:2", first_frame_idx=1, last_frame_idx=5, vehicle_type="bike", raw_box=[210.0, 220.0, 310.0, 370.0])
    active = [car_back, bike_front]

    # Plate inside overlapping foreground bike belongs to bike, NOT background car
    bike_plate = (235.0, 310.0, 285.0, 330.0)
    assert VehicleALPRPipeline._plate_belongs_to_track(bike_front, bike_plate, active) is True
    assert VehicleALPRPipeline._plate_belongs_to_track(car_back, bike_plate, active) is False

    # Plate in top 15% roof strip of a car is rejected
    roof_plate = (200.0, 105.0, 260.0, 125.0)
    assert VehicleALPRPipeline._plate_belongs_to_track(car_back, roof_plate, active) is False

    # Plate cleanly in lower bumper of car (outside bike) belongs to car
    car_plate = (130.0, 290.0, 195.0, 312.0)
    assert VehicleALPRPipeline._plate_belongs_to_track(car_back, car_plate, active) is True


def test_strict_no_guess_rejects_blurry_and_low_conf_plates(tmp_path):
    cfg = PipelineConfig(
        camera_id="CAM-TEST",
        base_output_dir=tmp_path,
        snapshots_dir=tmp_path / "snapshots",
        events_json_path=tmp_path / "events.json",
        events_jsonl_path=tmp_path / "events.jsonl",
        outbox_path=tmp_path / "outbox.jsonl",
    )
    mgr = VehicleTrackerManager(cfg)
    frame = np.zeros((200, 200, 3), dtype=np.uint8)
    mgr.update_track(1, [20, 20, 160, 160], frame, frame_idx=1, raw_det_box=[20, 20, 160, 160], vehicle_type="car", det_conf=0.9)

    # Uniform blurry crop -> sharpness 0 < 45 -> must be rejected even on first read
    blurry_crop = np.full((30, 90, 3), 128, dtype=np.uint8)
    mgr.update_track_plate(1, "ABC123", 0.95, 0.9, blurry_crop, frame, [0.95] * 6, 90, 30, 1, [40, 120, 130, 150])
    assert mgr.tracks[1].best_plate_text is None

    # Sharp crop but low-confidence OCR guess (0.65 < 0.72) -> rejected
    sharp_crop = np.full((30, 90, 3), 200, dtype=np.uint8)
    sharp_crop[:, ::2] = 40
    mgr.update_track_plate(1, "XYZ999", 0.65, 0.9, sharp_crop, frame, [0.65] * 6, 90, 30, 2, [40, 120, 130, 150])
    assert mgr.tracks[1].best_plate_text is None


def test_spatial_dedup_suppresses_split_no_plate_track(tmp_path):
    cfg = PipelineConfig(
        camera_id="CAM-TEST",
        base_output_dir=tmp_path,
        snapshots_dir=tmp_path / "snapshots",
        events_json_path=tmp_path / "events.json",
        events_jsonl_path=tmp_path / "events.jsonl",
        outbox_path=tmp_path / "outbox.jsonl",
        min_track_frames=2,
        max_disappeared_frames=2,
    )
    mgr = VehicleTrackerManager(cfg)
    frame = np.full((300, 300, 3), 150, dtype=np.uint8)

    for f in (1, 2):
        mgr.update_track(1, [50, 50, 180, 180], frame, frame_idx=f, raw_det_box=[50, 50, 180, 180], vehicle_type="car", det_conf=0.9)
    mgr.tracks[1].disappeared_count = 3
    first = mgr.check_and_emit_events(5)
    assert len(first) == 1

    # Immediate split track at nearly identical box without plate must be suppressed
    for f in (6, 7):
        mgr.update_track(2, [54, 52, 184, 182], frame, frame_idx=f, raw_det_box=[54, 52, 184, 182], vehicle_type="car", det_conf=0.9)
    mgr.tracks[2].disappeared_count = 3
    second = mgr.check_and_emit_events(10)
    assert second == []


def test_border_clipped_half_vehicle_without_plate_is_dropped(tmp_path):
    cfg = PipelineConfig(
        camera_id="CAM-TEST",
        base_output_dir=tmp_path,
        snapshots_dir=tmp_path / "snapshots",
        events_json_path=tmp_path / "events.json",
        events_jsonl_path=tmp_path / "events.jsonl",
        outbox_path=tmp_path / "outbox.jsonl",
        min_track_frames=2,
        max_disappeared_frames=2,
    )
    mgr = VehicleTrackerManager(cfg)
    frame = np.full((300, 300, 3), 150, dtype=np.uint8)

    # Box clipped at bottom border (y2 == 300) across its entire life, no plate
    for f in (1, 2, 3):
        mgr.update_track(1, [40, 210, 180, 300], frame, frame_idx=f, raw_det_box=[40, 210, 180, 300], vehicle_type="car", det_conf=0.9)
    assert mgr.tracks[1].has_complete_frame is False
    mgr.tracks[1].disappeared_count = 3
    emitted = mgr.check_and_emit_events(6)
    assert emitted == []


def test_overlapping_duplicate_track_merges_into_primary_track(tmp_path):
    cfg = PipelineConfig(
        camera_id="CAM-TEST",
        base_output_dir=tmp_path,
        snapshots_dir=tmp_path / "snapshots",
        events_json_path=tmp_path / "events.json",
        events_jsonl_path=tmp_path / "events.jsonl",
        outbox_path=tmp_path / "outbox.jsonl",
        min_track_frames=2,
        max_disappeared_frames=2,
    )
    mgr = VehicleTrackerManager(cfg)
    frame = np.full((300, 300, 3), 150, dtype=np.uint8)

    for f in (1, 2, 3):
        mgr.update_track(1, [50, 50, 180, 180], frame, frame_idx=f, raw_det_box=[50, 50, 180, 180], vehicle_type="car", det_conf=0.9)
    for f in (2, 3, 4):
        mgr.update_track(2, [55, 55, 182, 182], frame, frame_idx=f, raw_det_box=[55, 55, 182, 182], vehicle_type="car", det_conf=0.85)

    # Track 1 disappears first while Track 2 is still active at the exact same location
    mgr.tracks[1].disappeared_count = 3
    emitted = mgr.check_and_emit_events(5)
    assert emitted == []
    assert mgr.tracks[1].stitched_into == 2




