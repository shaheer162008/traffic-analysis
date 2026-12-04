from db import mask_database_url


def test_database_url_is_masked():
    masked = mask_database_url("postgresql://alice:secret@db.example.com:5432/vehicles")
    assert "secret" not in masked
    assert masked.startswith("postgresql://")
    assert "db.example.com" in masked
