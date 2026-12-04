"""
inference.py — preprocess images, run all models, return predictions.
"""

import logging
import os

import torch
import torch.nn.functional as F
from PIL import Image
from torchvision import transforms

import config
import model as M

log = logging.getLogger(__name__)

SUPPORTED = {".jpg", ".jpeg", ".png"}

_imagenet_norm = transforms.Normalize(mean=[0.485, 0.456, 0.406],
                                      std=[0.229, 0.224, 0.225])

_make_transform = transforms.Compose([
    transforms.Resize((config.MAKE_IMAGE_SIZE, config.MAKE_IMAGE_SIZE)),
    transforms.ToTensor(),
    _imagenet_norm,
])

_color_transform = transforms.Compose([
    transforms.Resize((config.COLOR_IMAGE_SIZE, config.COLOR_IMAGE_SIZE)),
    transforms.ToTensor(),
    _imagenet_norm,
])


def _load_image(image_path):
    ext = os.path.splitext(image_path)[1].lower()
    if not os.path.isfile(image_path) or ext not in SUPPORTED:
        return None
    try:
        return Image.open(image_path).convert("RGB")
    except Exception as exc:
        log.warning("Could not read image %s: %s", image_path, exc)
        return None


def _softmax_probs(net, device, tensor):
    with torch.no_grad():
        logits = net(tensor.unsqueeze(0).to(device))
    return F.softmax(logits, dim=1)[0]


def predict_color(image_path: str) -> dict:
    """Return {"color": str|None, "color_confidence": float|None}."""
    img = _load_image(image_path)
    if img is None:
        return {"color": None, "color_confidence": None}

    net, device = M.get_color_model()
    probs = _softmax_probs(net, device, _color_transform(img))
    idx = int(torch.argmax(probs).item())
    return {"color": M.COLOR_CLASSES[idx],
            "color_confidence": round(float(probs[idx]), 4)}


def predict(image_path: str) -> dict:
    """Return make/model (no year) with confidences."""
    img = _load_image(image_path)
    if img is None:
        return {"make": None, "make_confidence": None,
                "model": None, "model_confidence": None}

    net, device = M.get_model()
    probs = _softmax_probs(net, device, _make_transform(img))
    idx = int(torch.argmax(probs).item())

    mappings = M.get_label_mappings()
    make = mappings[idx].get("make") or None
    # make confidence = sum of probs of every class sharing the predicted make
    make_conf = sum(float(probs[i]) for i, m in enumerate(mappings)
                    if m.get("make") == make)
    return {"make": make,
            "make_confidence": round(make_conf, 4),
            "model": mappings[idx].get("model") or None,
            "model_confidence": round(float(probs[idx]), 4)}


def predict_damage(image_path: str) -> dict:
    """Return the top-1 damage (Ultralytics YOLO). No damage -> nulls."""
    if _load_image(image_path) is None:
        return {"damage": None, "damage_confidence": None}

    net = M.get_damage_model()
    result = net.predict(image_path, conf=config.DAMAGE_CONF, verbose=False)[0]
    if len(result.boxes) == 0:
        return {"damage": None, "damage_confidence": None}

    best = max(result.boxes, key=lambda b: float(b.conf))
    return {"damage": net.names[int(best.cls)],
            "damage_confidence": round(float(best.conf), 4)}
