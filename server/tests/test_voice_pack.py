"""Dashboard voice pack (#511): loaded from LTMS_VOICE_PACK, never fatal."""
import json

import pytest
from fastapi.testclient import TestClient

from server.main import create_app
from server.services import voice_pack
from server.tests.conftest import AdminClient


def test_no_pack_configured(admin):
    assert admin.get("/api/admin/voice-pack").json() == {"pack": None, "error": None}


def test_needs_admin(http):
    assert http.get("/api/admin/voice-pack").status_code == 401


@pytest.fixture
def pack_admin(config, tmp_path):
    path = tmp_path / "voice.json"
    clients = []

    def make(content):
        path.write_text(content if isinstance(content, str) else json.dumps(content), encoding="utf-8")
        http = TestClient(create_app(config.model_copy(update={"voice_pack_path": str(path)})),
                          base_url="http://testserver")
        http.__enter__()
        clients.append(http)
        client = AdminClient(http)
        assert client.login().status_code == 200
        return client
    yield make
    for http in clients:
        http.__exit__(None, None, None)


def test_pack_is_served(pack_admin):
    client = pack_admin({"villain": {"page.health": "  A line  ", "loading": ["one", "two"]}})
    body = client.get("/api/admin/voice-pack").json()
    assert body == {"pack": {"villain": {"page.health": "A line", "loading": ["one", "two"]}}, "error": None}


def test_bad_json_is_ignored(pack_admin):
    client = pack_admin("{not json")
    assert client.get("/api/admin/voice-pack").json() == {"pack": None, "error": "the voice pack is not valid JSON"}


def test_missing_file_is_ignored(tmp_path):
    out = voice_pack.load(str(tmp_path / "nope.json"))
    assert out == {"pack": None, "error": "the voice pack file can't be read"}


def test_validate_drops_unusable_entries():
    pack = voice_pack.validate({
        "villain": {"ok": "fine", "blank": "   ", "long": "x" * 500, "Bad Key": "no",
                    "pool": ["a", "", 3, "b"], "num": 7},
        "Not A Theme": {"x": "y"},
        "holo": "not an object",
    })
    assert pack == {"villain": {"ok": "fine", "pool": ["a", "b"]}}


def test_validate_rejects_empty_and_non_objects():
    with pytest.raises(TypeError):
        voice_pack.validate([])
    with pytest.raises(ValueError):
        voice_pack.validate({"villain": {"blank": ""}})


def test_pool_is_capped():
    pack = voice_pack.validate({"villain": {"pool": [f"line {i}" for i in range(80)]}})
    assert len(pack["villain"]["pool"]) == voice_pack.MAX_POOL


def test_non_object_pack_is_ignored(pack_admin):
    client = pack_admin(["not", "an", "object"])
    assert client.get("/api/admin/voice-pack").json() == {"pack": None,
                                                          "error": "a voice pack is a JSON object of themes"}
