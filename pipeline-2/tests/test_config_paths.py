"""Tests for Pipeline 2 output path configuration."""

import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import config


def test_camera_results_use_shared_unassigned_file(monkeypatch):
    monkeypatch.delenv("RESULTS_FILE", raising=False)

    expected = config.DEFAULT_RESULTS_FILE
    assert config.results_file_for_camera("PAKISTAN-TEST-01") == expected


def test_event_results_use_flat_event_json_path():
    expected = os.path.join(config.OUTPUT_ROOT, "events", "20261130_ABCDEFGH.json")
    assert config.results_file_for_event("20261130_ABCDEFGH") == expected


def test_camera_results_share_file_but_keep_camera_validation(monkeypatch):
    monkeypatch.delenv("RESULTS_FILE", raising=False)

    first = config.results_file_for_camera("CAM-00001")
    second = config.results_file_for_camera("CAM-00002")

    assert first == second == config.DEFAULT_RESULTS_FILE


def test_results_file_preserves_explicit_environment_override(tmp_path, monkeypatch):
    override = str(tmp_path / "custom-results.json")
    monkeypatch.setenv("RESULTS_FILE", override)

    assert config.results_file_for_camera("PAKISTAN-TEST-01") == override


@pytest.mark.parametrize("camera_id", ["..", ".", "../outside", "bad/id"])
def test_results_file_rejects_unsafe_camera_ids(camera_id):
    with pytest.raises(ValueError, match="camera_id"):
        config.results_file_for_camera(camera_id)


@pytest.mark.parametrize("event_id", ["..", "../outside", "20261130_bad"])
def test_event_results_reject_unsafe_event_ids(event_id):
    with pytest.raises(ValueError, match="event_id"):
        config.results_file_for_event(event_id)
