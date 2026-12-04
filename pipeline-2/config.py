"""
config.py — central configuration (paths are absolute and env-overridable).
"""

import os
import re

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
OUTPUT_ROOT = os.path.abspath(os.path.join(BASE_DIR, "..", "output"))
MODELS_DIR = os.path.abspath(os.getenv("MODELS_DIR", os.path.join(BASE_DIR, "..", "models")))
CAMERA_ID_PATTERN = re.compile(r"[A-Za-z0-9._-]{1,64}\Z")
EVENT_ID_PATTERN = re.compile(r"[0-9]{8}_[0-9A-Z]{8}\Z")


def _path(env_name, default):
    return os.getenv(env_name, os.path.join(BASE_DIR, default))


def _model_path(env_name, filename):
    return os.getenv(env_name, os.path.join(MODELS_DIR, filename))


MAKE_MODEL_PATH = _model_path("MAKE_MODEL_PATH", "efficientnet_b3_stanford300_augv2_best.pt")
COLOR_MODEL_PATH = _model_path("COLOR_MODEL_PATH", "best_model.pth")
DAMAGE_MODEL_PATH = _model_path("DAMAGE_MODEL_PATH", "car_damage.pt")

MAKE_IMAGE_SIZE = 300    # TwinCar EfficientNet-B3
COLOR_IMAGE_SIZE = 380   # EfficientNet-B4

DAMAGE_CONF = float(os.getenv("DAMAGE_CONF", "0.25"))  # YOLO detection threshold

TEST_IMAGES_DIR = _path("TEST_IMAGES_DIR", "test_images")


def validate_camera_id(camera_id):
    if not isinstance(camera_id, str) or not CAMERA_ID_PATTERN.fullmatch(camera_id) or camera_id in {".", ".."}:
        raise ValueError("camera_id must contain only letters, numbers, '.', '_' or '-'")
    return camera_id


def results_file_for_camera(camera_id):
    validate_camera_id(camera_id)
    override = os.getenv("RESULTS_FILE")
    if override:
        return override
    return DEFAULT_RESULTS_FILE


def results_file_for_event(event_id):
    if not isinstance(event_id, str) or not EVENT_ID_PATTERN.fullmatch(event_id):
        raise ValueError("event_id must match YYYYMMDD_XXXXXXXX")
    return os.path.join(OUTPUT_ROOT, "events", f"{event_id}.json")


DEFAULT_RESULTS_FILE = os.getenv(
    "RESULTS_FILE",
    os.path.join(OUTPUT_ROOT, "_unassigned", "pipeline_2", "results.json"),
)
RESULTS_FILE = DEFAULT_RESULTS_FILE

LOG_LEVEL = os.getenv("LOG_LEVEL", "INFO")
