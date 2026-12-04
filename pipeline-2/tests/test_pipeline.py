"""Tests for the color + make/model + damage pipeline."""

import json
import os
import sys

import pytest
import torch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import config
import inference
import main
import model as M

FIELD_ORDER = main.FIELD_ORDER

IMAGES = [
    os.path.join(config.TEST_IMAGES_DIR, f)
    for f in sorted(os.listdir(config.TEST_IMAGES_DIR))
    if f.lower().endswith((".jpg", ".jpeg", ".png"))
] if os.path.isdir(config.TEST_IMAGES_DIR) else []


def _blank(size, device):
    return torch.zeros(1, 3, size, size).to(device)


def test_checkpoints_exist():
    for path in (config.MAKE_MODEL_PATH, config.COLOR_MODEL_PATH, config.DAMAGE_MODEL_PATH):
        assert os.path.isfile(path), path


def test_make_model_has_196_classes():
    net, device = M.get_model()
    assert net(_blank(config.MAKE_IMAGE_SIZE, device)).shape == (1, 196)
    assert len(M.get_label_mappings()) == 196


def test_color_model_has_14_classes():
    net, device = M.get_color_model()
    assert net(_blank(config.COLOR_IMAGE_SIZE, device)).shape == (1, 14)
    assert len(M.COLOR_CLASSES) == 14


def test_invalid_path_returns_nulls():
    assert inference.predict("does_not_exist.jpg") == {
        "make": None, "make_confidence": None, "model": None, "model_confidence": None}
    assert inference.predict_color("does_not_exist.jpg") == {
        "color": None, "color_confidence": None}
    assert inference.predict_damage("does_not_exist.jpg") == {
        "damage": None, "damage_confidence": None}


def test_save_atomic_replaces_and_orders_fields(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "RESULTS_FILE", str(tmp_path / "results.json"))
    entry = {"event_id": "20261130_ABCDEFGH", "camera_id": "CAM-00001",
             "image": "x.jpg", "color": "black", "color_confidence": 0.9,
             "make": "Toyota", "make_confidence": 0.8, "model": "Corolla",
             "model_confidence": 0.7, "damage": None, "damage_confidence": None}
    main.save(entry)
    main.save({**entry, "color": "white"})   # same image -> replace, not duplicate
    main.save({**entry, "event_id": "20261130_BCDEFGHI"})

    with open(config.RESULTS_FILE, encoding="utf-8") as f:
        data = json.load(f)
    assert len(data) == 2
    assert data[0]["color"] == "white"
    assert {record["event_id"] for record in data} == {
        "20261130_ABCDEFGH", "20261130_BCDEFGHI"
    }
    assert all(list(record.keys()) == FIELD_ORDER for record in data)


@pytest.mark.skipif(not IMAGES, reason="no test images available")
def test_pipeline_on_real_image(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "RESULTS_FILE", str(tmp_path / "results.json"))
    main.run(IMAGES[0], camera_id="TEST-CAMERA", event_id="20261130_ABCDEFGH")

    with open(config.RESULTS_FILE, encoding="utf-8") as f:
        data = json.load(f)
    assert list(data.keys()) == [*FIELD_ORDER, "analysis_stage"]
    assert data["camera_id"] == "TEST-CAMERA"
    assert data["event_id"] == "20261130_ABCDEFGH"
    assert data["image"] == os.path.basename(IMAGES[0])
    assert "year" not in json.dumps(data).lower()
