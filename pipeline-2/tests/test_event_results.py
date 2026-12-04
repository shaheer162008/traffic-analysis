"""Tests for event-ID-based JSON result merging."""

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import config
import main


def test_results_replace_by_event_id_not_image_filename(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "RESULTS_FILE", str(tmp_path / "results.json"))
    first = {
        "event_id": "20261130_ABCDEFGH",
        "camera_id": "CAM-00001",
        "image": "vehicle.png",
        "color": "black",
        "color_confidence": 0.9,
        "make": "Toyota",
        "make_confidence": 0.8,
        "model": "Corolla",
        "model_confidence": 0.7,
        "damage": None,
        "damage_confidence": None,
    }

    main.save(first)
    main.save({**first, "color": "white"})
    main.save({**first, "event_id": "20261130_BCDEFGHI"})

    with open(config.RESULTS_FILE, encoding="utf-8") as result_file:
        records = json.load(result_file)

    assert len(records) == 2
    assert records[0]["color"] == "white"
    assert {record["event_id"] for record in records} == {
        "20261130_ABCDEFGH",
        "20261130_BCDEFGHI",
    }
    assert all(record["camera_id"] == "CAM-00001" for record in records)


def test_save_event_writes_one_flat_merged_record(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "OUTPUT_ROOT", str(tmp_path / "output"))
    event = {
        "event_id": "20261130_ABCDEFGH",
        "camera_id": "CAM-00001",
        "image": "vehicle_20261130_ABCDEFGH.png",
        "color": "white",
        "color_confidence": 0.9,
        "make": None,
        "make_confidence": None,
        "model": None,
        "model_confidence": None,
        "damage": None,
        "damage_confidence": None,
        "analysis_stage": "color",
    }

    saved_path = main.save_event(event)

    assert saved_path == str(tmp_path / "output" / "events" / "20261130_ABCDEFGH.json")
    saved = json.loads(open(saved_path, encoding="utf-8").read())
    assert saved["event_id"] == event["event_id"]
    assert saved["camera_id"] == event["camera_id"]
    assert saved["analysis_stage"] == "color"
    assert saved["color"] == "white"
