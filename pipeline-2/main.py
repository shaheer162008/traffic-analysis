"""
main.py — CLI entry point for the color + make/model + damage pipeline.

Usage:
    python main.py --camera-id CAM-00001 --image test_images/car1.jpg
    python main.py --camera-id CAM-00001 --all    # run all images in test_images/
"""

import argparse
import json
import logging
import os
import re
import sys
import tempfile
from typing import Optional

import config
import inference

log = logging.getLogger("pipeline")

FIELD_ORDER = ["event_id", "camera_id", "image", "color", "color_confidence", "make", "make_confidence",
               "model", "model_confidence", "damage", "damage_confidence"]
EVENT_FIELD_ORDER = [*FIELD_ORDER, "analysis_stage"]

_EMPTY_MAKE = {"make": None, "make_confidence": None,
               "model": None, "model_confidence": None}
_EMPTY_COLOR = {"color": None, "color_confidence": None}
_EMPTY_DAMAGE = {"damage": None, "damage_confidence": None}


def _safe(fn, image_path, default):
    """Run one model; on failure log the error and fall back to nulls."""
    try:
        return fn(image_path)
    except Exception as exc:
        log.error("%s failed for %s: %s", fn.__name__, image_path, exc)
        return default


def analyze_color(image_path: str, strict: bool = False) -> dict:
    if strict:
        return inference.predict_color(image_path)
    return _safe(inference.predict_color, image_path, _EMPTY_COLOR)


def analyze_make_model(image_path: str, strict: bool = False) -> dict:
    if strict:
        return inference.predict(image_path)
    return _safe(inference.predict, image_path, _EMPTY_MAKE)


def analyze_damage(image_path: str, strict: bool = False) -> dict:
    if strict:
        return inference.predict_damage(image_path)
    return _safe(inference.predict_damage, image_path, _EMPTY_DAMAGE)


def analyze_image(
    image_path: str,
    camera_id: str,
    event_id: Optional[str] = None,
    strict: bool = False,
) -> dict:
    """Run the three independent models on one vehicle image."""
    if not os.path.isfile(image_path):
        if strict:
            raise FileNotFoundError(f"Vehicle snapshot not found: {image_path}")
        log.error("Image not found: %s", image_path)

    color = analyze_color(image_path, strict=strict)
    mm = analyze_make_model(image_path, strict=strict)
    damage = analyze_damage(image_path, strict=strict)

    return {
        "event_id": event_id,
        "camera_id": camera_id,
        "image": os.path.basename(image_path),
        "color": color["color"],
        "color_confidence": color["color_confidence"],
        "make": mm["make"],
        "make_confidence": mm["make_confidence"],
        "model": mm["model"],
        "model_confidence": mm["model_confidence"],
        "damage": damage["damage"],
        "damage_confidence": damage["damage_confidence"],
        "analysis_stage": "damage",
    }


def run(image_path: str, camera_id: str, event_id: Optional[str] = None):
    """Run all models on one image and append the combined result."""
    if not event_id and config.RESULTS_FILE == config.DEFAULT_RESULTS_FILE:
        config.RESULTS_FILE = config.results_file_for_camera(camera_id)
    result = analyze_image(image_path, camera_id, event_id)
    print(json.dumps(result, indent=2))
    if event_id:
        result_path = (
            config.RESULTS_FILE
            if config.RESULTS_FILE != config.DEFAULT_RESULTS_FILE
            else config.results_file_for_event(event_id)
        )
        log.info("saved %s", save_event(result, result_path))
    else:
        log.info("saved %s", save(result))


def save(result: dict) -> str:
    """Atomically save results, replacing only the same camera/image pair."""
    os.makedirs(os.path.dirname(config.RESULTS_FILE), exist_ok=True)

    records = []
    if os.path.isfile(config.RESULTS_FILE):
        with open(config.RESULTS_FILE, encoding="utf-8") as f:
            records = json.load(f)

    if result["event_id"]:
        records = [r for r in records if r.get("event_id") != result["event_id"]]
    else:
        records = [
            r for r in records
            if not r.get("event_id")
            and (r.get("camera_id"), r.get("image")) != (result["camera_id"], result["image"])
        ]
    records.append({k: result[k] for k in FIELD_ORDER})

    directory = os.path.dirname(config.RESULTS_FILE)
    fd, tmp = tempfile.mkstemp(dir=directory, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(records, f, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, config.RESULTS_FILE)   # atomic swap
    except BaseException:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise
    return config.RESULTS_FILE


def save_event(result: dict, result_path: Optional[str] = None) -> str:
    """Atomically save one merged event record at output/events/<event_id>.json."""
    event_id = result.get("event_id")
    camera_id = result.get("camera_id")
    config.validate_camera_id(camera_id)
    default_path = config.results_file_for_event(event_id)
    target = result_path or default_path
    os.makedirs(os.path.dirname(target), exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(target), suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump({key: result[key] for key in EVENT_FIELD_ORDER}, f, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, target)
    except BaseException:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise
    return target


def _list_images():
    if not os.path.isdir(config.TEST_IMAGES_DIR):
        return []
    return [
        os.path.join(config.TEST_IMAGES_DIR, f)
        for f in sorted(os.listdir(config.TEST_IMAGES_DIR))
        if f.lower().endswith((".jpg", ".jpeg", ".png"))
    ]


def main():
    logging.basicConfig(level=config.LOG_LEVEL,
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")

    parser = argparse.ArgumentParser()
    parser.add_argument("--camera-id", required=True, help="Camera ID used to group Pipeline 2 results.")
    parser.add_argument("--event-id", help="Pipeline 1 event ID to merge this analysis with.")
    parser.add_argument("--image", help="Path to a single car image.")
    parser.add_argument("--all", action="store_true",
                        help="Process every image in test_images/.")
    args = parser.parse_args()

    if args.event_id and not re.fullmatch(r"[0-9]{8}_[0-9A-Z]{8}", args.event_id):
        parser.error("--event-id must match YYYYMMDD_XXXXXXXX")
    if args.event_id and args.all:
        parser.error("--event-id can only be used with --image")
    try:
        if not args.event_id:
            config.RESULTS_FILE = config.results_file_for_camera(args.camera_id)
        else:
            config.validate_camera_id(args.camera_id)
    except ValueError as exc:
        parser.error(str(exc))

    if args.all:
        images = _list_images()
        if not images:
            log.error("No images found in %s", config.TEST_IMAGES_DIR)
            sys.exit(1)
        for img in images:
            log.info("processing %s", os.path.basename(img))
            run(img, args.camera_id, args.event_id)
    elif args.image:
        run(args.image, args.camera_id, args.event_id)
    else:
        parser.print_help()
        sys.exit(1)


if __name__ == "__main__":
    main()
