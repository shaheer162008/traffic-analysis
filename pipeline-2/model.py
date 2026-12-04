"""
model.py — load checkpoints once; expose models + class-label info.
"""

import os

import torch
import timm

import config

# Color classes (alphabetical order; checkpoint config merges "tan" -> "beige")
COLOR_CLASSES = [
    "beige", "black", "blue", "brown", "gold", "green", "grey",
    "orange", "pink", "purple", "red", "silver", "white", "yellow",
]

_make_model = None     # (net, device)
_color_model = None    # (net, device)
_damage_model = None   # ultralytics YOLO
_label_mappings = None  # list of {make, model, year}


def get_device():
    return torch.device("cuda" if torch.cuda.is_available() else "cpu")


def _require(path):
    if not os.path.isfile(path):
        raise FileNotFoundError(f"Model checkpoint not found: {path}")


def get_model():
    """Make/model model — return (net, device), loading once."""
    global _make_model, _label_mappings
    if _make_model is None:
        _require(config.MAKE_MODEL_PATH)
        device = get_device()
        ckpt = torch.load(config.MAKE_MODEL_PATH, map_location=device)
        _label_mappings = ckpt["label_mappings"]   # [{make, model, year}, ...]
        net = timm.create_model(ckpt["backbone"], pretrained=False,
                                num_classes=ckpt["num_classes"])
        net.load_state_dict(ckpt["model_state_dict"], strict=True)
        net.to(device).eval()
        _make_model = (net, device)
    return _make_model


def get_color_model():
    """Color model — return (net, device), loading once."""
    global _color_model
    if _color_model is None:
        _require(config.COLOR_MODEL_PATH)
        device = get_device()
        ckpt = torch.load(config.COLOR_MODEL_PATH, map_location=device)
        cfg = ckpt["config"]
        net = timm.create_model(cfg["model_name"], pretrained=False,
                                num_classes=cfg["num_classes"],
                                drop_rate=cfg.get("drop_rate", 0.0))
        net.load_state_dict(ckpt["model_state_dict"], strict=True)
        net.to(device).eval()
        _color_model = (net, device)
    return _color_model


def get_label_mappings():
    """Return [{make, model, year}, ...] for the 196 make/model classes."""
    get_model()
    return _label_mappings


def get_damage_model():
    """Damage detector (Ultralytics YOLO) — load once."""
    global _damage_model
    if _damage_model is None:
        _require(config.DAMAGE_MODEL_PATH)
        from ultralytics import YOLO
        _damage_model = YOLO(config.DAMAGE_MODEL_PATH)
    return _damage_model
