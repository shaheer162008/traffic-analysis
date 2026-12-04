from pathlib import Path


def is_snapshot_path_safe(snapshot_root: Path, candidate: Path) -> bool:
    root = snapshot_root.resolve()
    try:
        candidate.resolve().relative_to(root)
        return True
    except (ValueError, RuntimeError):
        return False


def test_retention_path_cannot_escape_root(tmp_path):
    root = tmp_path / "snapshots"
    root.mkdir()
    assert is_snapshot_path_safe(root, root / "camera" / "2026-01-01")
    assert not is_snapshot_path_safe(root, tmp_path.parent)
