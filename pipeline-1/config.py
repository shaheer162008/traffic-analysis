"""Fixed pipeline configuration plus DATABASE_URL-only environment loading."""

import os
import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Union

from dotenv import load_dotenv


BASE_DIR = Path(__file__).resolve().parent
OUTPUT_ROOT = BASE_DIR.parent / "output"
MODELS_DIR = Path(os.environ.get("MODELS_DIR", str(BASE_DIR.parent / "models"))).resolve()
load_dotenv(BASE_DIR / ".env", override=False)


def resolve_model_path(model_ref: Union[str, Path]) -> str:
    """Resolve model weights against the unified top-level models/ directory."""
    candidate = Path(model_ref)
    if candidate.is_absolute() and candidate.exists():
        return str(candidate)
    for probe in (MODELS_DIR / candidate.name, MODELS_DIR / candidate, BASE_DIR / candidate):
        if probe.exists():
            return str(probe)
    return str(MODELS_DIR / candidate.name)


def validate_camera_id(camera_id: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,64}", camera_id) or camera_id in {".", ".."}:
        raise ValueError("camera_id must contain only letters, numbers, '.', '_' or '-'")
    return camera_id


@dataclass
class PipelineConfig:
    # Camera & System Identification
    camera_id: str = "CAM-00001"
    camera_name: str = "Camera 1"
    camera_location: str = ""
    rtsp_url: str = ""
    node_id: str = "A"

    # Vehicle detector and ByteTrack tracker
    vehicle_model_name: str = "yolo11n.pt"
    vehicle_conf_thresh: float = 0.25
    vehicle_imgsz: int = 640
    vehicle_inference_interval: int = 2
    vehicle_half_precision: bool = True
    vehicle_classes: List[int] = field(default_factory=lambda: [2, 3, 5, 7])  # car, motorcycle, bus, truck

    # Vehicle Type Classification
    vehicle_weights: str = "yolo11n.pt"  # custom model with class names
    ignore_classes: List[str] = field(default_factory=lambda: ["other"])  # class names to drop
    conf_per_class: Dict[str, float] = field(default_factory=lambda: {"bike": 0.18})  # lower conf for narrow bikes

    # File input options
    loop_file: bool = False
    simulate_realtime: bool = False

    tracker_config: str = "custom_bytetrack.yaml"

    max_spatial_jump_px: float = 140.0
    box_containment_thresh: float = 0.70

    # Readable Zone & Distance Filtering
    enable_smart_gating: bool = True
    min_vehicle_width: int = 24
    min_vehicle_height: int = 28
    min_readable_vehicle_area: float = 1600.0
    roi_top_cutoff_ratio: float = 0.0
    roi_polygon: Optional[List[List[int]]] = None

    # FastALPR License Plate Detection & OCR
    alpr_detector_model: str = "yolo-v9-t-384-license-plate-end2end"
    alpr_detector_conf_thresh: float = 0.45
    alpr_ocr_model: str = "cct-xs-v2-global-model"
    alpr_frame_interval: int = 3
    alpr_on_crops: bool = True
    alpr_crop_min_width: int = 608
    # Cap on vehicle crops read per ALPR pass (round-robin prioritizes least-attempted tracks)
    alpr_max_tracks_per_pass: int = 2

    # Plate Formatting & Consensus (strict: never guess blurry/uncertain plates)
    plate_format: str = "GENERAL"
    min_plate_length: int = 4
    min_plate_sharpness: float = 45.0
    min_plate_width_px: int = 45
    min_plate_char_conf: float = 0.70
    min_plate_reads_for_event: int = 2
    plate_regex_pattern: Optional[str] = None
    enforce_regex: bool = False
    partial_plate_policy: str = "drop"  # "drop" prevents low-confidence/partial guesses
    min_known_chars: int = 3
    collect_plate_data: bool = True

    # Single Detection, Stitching & Emission
    min_track_frames: int = 4
    max_disappeared_frames: int = 18
    min_confident_plate_conf: float = 0.82
    duplicate_plate_window_sec: float = 60.0
    fuzzy_plate_max_distance: int = 2
    stitch_max_gap_frames: int = 25
    box_smoothing_factor: float = 0.0
    hud_box_smoothing_factor: float = 0.65
    include_remarks: bool = False
    print_events_to_terminal: bool = False
    debug_reads: bool = False
    debug_outputs: bool = False
    draw_plate_boxes: bool = True

    # Event sinks (Postgres, S3-compatible storage, WebSocket)
    database_url: Optional[str] = field(default_factory=lambda: os.environ.get("DATABASE_URL"))
    ws_port: Optional[int] = 8765
    enable_ws: bool = True
    s3_endpoint_url: Optional[str] = field(default_factory=lambda: os.environ.get("AWS_ENDPOINT_URL_S3"))
    s3_access_key_id: Optional[str] = field(default_factory=lambda: os.environ.get("AWS_ACCESS_KEY_ID"))
    s3_secret_access_key: Optional[str] = field(default_factory=lambda: os.environ.get("AWS_SECRET_ACCESS_KEY"))
    s3_region: str = field(default_factory=lambda: os.environ.get("AWS_REGION", "us-east-2"))
    s3_bucket: str = field(default_factory=lambda: os.environ.get("S3_BUCKET", "alpr-snapshots"))
    enable_s3: bool = True
    run_id: str = ""
    replay_outbox: bool = False
    no_local_snapshots: bool = False

    # Preview & Video Output
    show_preview: bool = False
    preview_interval: int = 4
    preview_max_width: int = 640
    preview_max_height: int = 360
    preview_jpeg_quality: int = 55
    snapshot_max_width: int = 1280
    sync_realtime: bool = False
    save_video: bool = False
    keep_output: bool = False
    convert_h264: bool = True

    # Paths
    base_output_dir: Path = Path("output")
    snapshots_dir: Path = Path("output/snapshots")
    events_json_path: Path = Path("output/events.json")
    events_jsonl_path: Path = Path("output/events.jsonl")
    plate_reads_jsonl_path: Path = Path("output/plate_reads.jsonl")
    plate_crops_dir: Path = Path("output/plate_crops")
    outbox_path: Path = Path("output/outbox.jsonl")
    drive_output_dir: Path = Path("/content/drive/MyDrive/ALPR_Output")

    def __post_init__(self) -> None:
        validate_camera_id(self.camera_id)
        base_output_dir = Path(self.base_output_dir)
        if base_output_dir == Path("output"):
            base_output_dir = OUTPUT_ROOT
        elif not base_output_dir.is_absolute():
            base_output_dir = BASE_DIR / base_output_dir
        self.base_output_dir = base_output_dir

        default_paths = {
            "snapshots_dir": (Path("output/snapshots"), base_output_dir / "snapshots"),
            "events_json_path": (
                Path("output/events.json"),
                base_output_dir / f"events_{self.camera_id}.json",
            ),
            "events_jsonl_path": (
                Path("output/events.jsonl"),
                base_output_dir / f"events_{self.camera_id}.jsonl",
            ),
            "plate_reads_jsonl_path": (
                Path("output/plate_reads.jsonl"),
                base_output_dir / f"plate_reads_{self.camera_id}.jsonl",
            ),
            "plate_crops_dir": (Path("output/plate_crops"), base_output_dir / "plate_crops"),
            "outbox_path": (
                Path("output/outbox.jsonl"),
                base_output_dir / f"outbox_{self.camera_id}.jsonl",
            ),
        }
        for name, (legacy_default, shared_default) in default_paths.items():
            value = getattr(self, name)
            path = Path(value)
            if path == legacy_default:
                path = shared_default
            elif not path.is_absolute():
                path = BASE_DIR / path
            setattr(self, name, path)

        self.snapshots_dir.mkdir(parents=True, exist_ok=True)
        self.base_output_dir.mkdir(parents=True, exist_ok=True)
        if self.debug_outputs and self.collect_plate_data:
            self.plate_crops_dir.mkdir(parents=True, exist_ok=True)

        if self.plate_format.upper() != "GENERAL":
            raise ValueError("Only GENERAL plate format is supported")
        self.plate_format = "GENERAL"
        if self.plate_regex_pattern is None:
            self.plate_regex_pattern = r"^[A-Z0-9]{3,12}$"
        self.min_plate_length = min(self.min_plate_length, 4)


def load_camera_from_json(
    json_path: Union[str, Path],
    camera_id: str,
    base_config: Optional[PipelineConfig] = None,
) -> PipelineConfig:
    """Loads optional per-camera settings from a user-provided JSON file.
    Supports env override: CAMERA_n_RTSP_URL, CAMERA_n_NAME, CAMERA_n_LOCATION (n=1..50).
    If env RTSP_URL is empty, camera is considered 'not configured'."""
    cfg = base_config or PipelineConfig(camera_id=camera_id)
    path = Path(json_path)
    if not path.exists():
        print(f"[CONFIG WARNING] Camera config not found: {path}. Using defaults.")
        return cfg

    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        matched = next((c for c in data.get("cameras", []) if c.get("camera_id") == camera_id), None)
        if not matched:
            print(f"[CONFIG WARNING] Camera ID '{camera_id}' not found in {path}. Using defaults.")
            return cfg

        # Extract camera number from ID (CAM-00001 -> 1)
        cam_num = None
        m = re.match(r"CAM-0*(\d+)", camera_id)
        if m:
            cam_num = int(m.group(1))

        # Load from JSON first
        cfg.camera_id = matched.get("camera_id", camera_id)
        cfg.camera_name = matched.get("name", cfg.camera_name)
        cfg.camera_location = matched.get("location", cfg.camera_location)
        cfg.rtsp_url = matched.get("rtsp_url", cfg.rtsp_url)
        if "plate_format" in matched:
            cfg.plate_format = matched["plate_format"]
        if "min_readable_vehicle_area" in matched:
            cfg.min_readable_vehicle_area = float(matched["min_readable_vehicle_area"])
        if matched.get("roi_polygon"):
            cfg.roi_polygon = matched["roi_polygon"]

        # Mark if not configured
        if not cfg.rtsp_url:
            print(f"[CONFIG] Camera {camera_id}: not configured (empty RTSP URL)")

        cfg.__post_init__()
        return cfg
    except Exception as e:
        print(f"[CONFIG ERROR] Failed to parse {path}: {e}. Using defaults.")
        return cfg
