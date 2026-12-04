import json
from types import SimpleNamespace

import pytest

from config import PipelineConfig
from pipeline import VehicleALPRPipeline
from run import parse_args
from service.manager import StreamManager


def test_pipeline_config_rejects_non_general_plate_format():
    with pytest.raises(ValueError, match="Only GENERAL"):
        PipelineConfig(plate_format="PAKISTAN")


def test_cli_rejects_non_general_plate_format(monkeypatch):
    monkeypatch.setattr("sys.argv", ["run.py", "--plate-format", "UK"])
    with pytest.raises(SystemExit):
        parse_args()


def test_legacy_service_streams_are_persisted_as_general(tmp_path):
    streams_file = tmp_path / "streams.json"
    streams_file.write_text(
        json.dumps(
            [
                {
                    "id": "test-camera",
                    "name": "Test Camera",
                    "source": {"type": "file", "file": "test.mp4"},
                    "plate_format": "PAKISTAN",
                }
            ]
        ),
        encoding="utf-8",
    )
    manager = StreamManager.__new__(StreamManager)
    manager.streams_file = streams_file
    manager._streams = {}
    manager._status = {}

    manager._load_streams()

    saved = json.loads(streams_file.read_text(encoding="utf-8"))
    assert saved[0]["plate_format"] == "GENERAL"


@pytest.mark.parametrize(
    ("class_name", "expected"),
    [
        ("HighRoof", "van"),
        ("High Roof Van", "van"),
        ("High-Roof", "van"),
        ("Hi-Roof", "van"),
        ("truck", "truck"),
        ("lorry", "truck"),
        ("bus", "bus"),
        ("coach", "bus"),
        ("three wheeler", "rickshaw"),
        ("chingchi", "rickshaw"),
        ("rickshaw", "rickshaw"),
        ("Tuk-Tuk", "rickshaw"),
        ("pickup", "pickup"),
    ],
)
def test_custom_model_vehicle_labels(class_name, expected):
    pipeline = VehicleALPRPipeline.__new__(VehicleALPRPipeline)
    pipeline.allowed_vehicle_types = {"car", "rickshaw", "htv", "van", "pickup", "bike", "bus", "truck"}
    pipeline.ignore_classes = set()
    pipeline.conf_per_class = {}
    pipeline.is_coco_model = False
    pipeline.vehicle_class_names = {0: class_name}
    assert pipeline._resolve_vehicle_type(0, 0.9) == expected


@pytest.mark.parametrize(
    ("class_id", "expected"),
    [(2, "car"), (3, "bike"), (5, "bus"), (7, "truck")],
)
def test_coco_vehicle_labels_keep_bus_and_truck_distinct(class_id, expected):
    pipeline = VehicleALPRPipeline.__new__(VehicleALPRPipeline)
    pipeline.config = SimpleNamespace(ignore_classes=[], conf_per_class={})
    pipeline.vehicle_class_names = {index: f"class_{index}" for index in range(80)}
    pipeline._build_vehicle_type_map()

    assert pipeline._resolve_vehicle_type(class_id, 0.9) == expected
