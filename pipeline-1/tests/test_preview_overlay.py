import numpy as np

from pipeline import _annotate_vehicle_preview


def test_preview_draws_current_vehicle_boxes_without_mutating_source_frame():
    frame = np.zeros((80, 120, 3), dtype=np.uint8)
    boxes = ((4, "car", (10.0, 12.0, 70.0, 60.0)),)

    preview = _annotate_vehicle_preview(frame, boxes)

    assert preview is not frame
    assert np.any(preview)
    assert not np.any(frame)


def test_preview_without_active_vehicles_keeps_raw_frame():
    frame = np.zeros((80, 120, 3), dtype=np.uint8)

    assert _annotate_vehicle_preview(frame, ()) is frame
