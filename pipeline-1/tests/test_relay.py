import base64

import cv2
import numpy as np

from service.relay import RelaySink


def test_full_resolution_relay_keeps_frame_dimensions():
    relay = RelaySink(
        relay_url="ws://localhost:8000/ingest?token=secret",
        stream_id="CAM-00001",
        preview_fps=20,
        preview_width=0,
    )
    frame = np.zeros((1080, 1920, 3), dtype=np.uint8)

    relay.publish_frame(frame)

    encoded = relay._frame_queue.get_nowait()
    decoded = cv2.imdecode(np.frombuffer(encoded, dtype=np.uint8), cv2.IMREAD_COLOR)
    assert decoded.shape[:2] == (1080, 1920)


def test_relay_event_contains_vehicle_crop_and_redacts_connection_url():
    relay = RelaySink(
        relay_url="ws://user:password@localhost:8000/ingest?token=secret",
        stream_id="CAM-00001",
    )
    crop = np.zeros((120, 240, 3), dtype=np.uint8)

    relay.publish_event({"event_id": "event-1"}, vehicle_crop=crop)

    event = relay._event_queue.get_nowait()
    crop_bytes = base64.b64decode(event["vehicle_crop_jpeg_base64"])
    decoded_crop = cv2.imdecode(np.frombuffer(crop_bytes, dtype=np.uint8), cv2.IMREAD_COLOR)
    assert event["stream_id"] == "CAM-00001"
    assert decoded_crop.shape[:2] == (120, 240)
    assert relay.safe_relay_url == "ws://localhost:8000/ingest"
