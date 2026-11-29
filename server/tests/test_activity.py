"""Activity aggregate endpoint (issue #73)."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from server.tests.test_swarms import Home, sign


@pytest.fixture
def home(mesh, db_exec):
    return Home(mesh, db_exec)


def _setup(mesh, db_exec, home):
    hub, z3 = mesh.member("jetson-hub", kind="relay"), mesh.member("z3-r0")
    home.add(z3)
    home.appoint(hub)
    hub.relay(sign(z3, 2))
    free = mesh.member("free-agent")
    free.append("event", summary="free")
    free.flush()
    return hub, z3, free


def _activity(mesh, admin, **params):
    r = admin.get("/api/admin/activity", params=params)
    assert r.status_code == 200, r.text
    return {g["key"]: g for g in r.json()["groups"]}


def test_group_by_swarm(mesh, admin, db_exec, home):
    _setup(mesh, db_exec, home)
    groups = _activity(mesh, admin, group="swarm")
    assert set(groups) == {"echo-base", None}
    echo = groups["echo-base"]
    assert echo["total"] == 2
    assert echo["by_type"] == {"event": 2}
    assert sum(echo["series"]) == 2
    assert len(echo["series"]) == 24
    free = groups[None]
    assert free["total"] == 1
    assert free["by_type"] == {"event": 1}
    assert sum(free["series"]) == 1
    assert len(free["series"]) == 24


def test_telemetry_counted(mesh, admin, db_exec, home):
    _hub, z3, _free = _setup(mesh, db_exec, home)
    z3.append("event", summary="telemetry", tags=["telemetry"])
    z3.flush()
    groups = _activity(mesh, admin, group="swarm")
    echo = groups["echo-base"]
    assert echo["total"] == 3
    assert echo["telemetry"] == 1
    assert echo["by_type"] == {"event": 3}
    assert len(echo["telemetry_series"]) == 24
    assert sum(echo["telemetry_series"]) == echo["telemetry"]
    for i in range(24):
        assert echo["telemetry_series"][i] <= echo["series"][i]


def test_group_by_member_swarm_filter(mesh, admin, db_exec, home):
    _setup(mesh, db_exec, home)
    groups = _activity(mesh, admin, group="member", swarm="echo-base")
    assert set(groups) == {"z3-r0"}
    assert groups["z3-r0"]["total"] == 2

    groups = _activity(mesh, admin, group="member", swarm="none")
    assert set(groups) == {"free-agent"}
    assert groups["free-agent"]["total"] == 1


def test_previous_total(mesh, admin, db_exec, home):
    _hub, z3, _free = _setup(mesh, db_exec, home)
    old = datetime.now(timezone.utc) - timedelta(hours=30)
    z3.append("event", summary="old", ts=old.isoformat())
    z3.flush()
    r = admin.get("/api/admin/activity", params={"group": "swarm", "hours": 24})
    assert r.status_code == 200
    groups = {g["key"]: g for g in r.json()["groups"]}
    echo = groups["echo-base"]
    assert echo["total"] == 2
    assert echo["previous_total"] == 1


def test_validation(mesh, admin, db_exec, home):
    _setup(mesh, db_exec, home)
    assert admin.get("/api/admin/activity", params={"hours": 0}).status_code == 422
    assert admin.get("/api/admin/activity", params={"hours": 721}).status_code == 422
    assert admin.get("/api/admin/activity", params={"group": "foo"}).status_code == 422


# --- /admin/activity/breakdown (issue #502) ---------------------------------

def _breakdown(admin, **params):
    r = admin.get("/api/admin/activity/breakdown", params=params)
    assert r.status_code == 200, r.text
    return r.json()


def _perceptions(z3):
    """Five echo-base perceptions: multi-tag, convention tags, untagged."""
    z3.append("perception", summary="saw a face", tags=["vision", "audio"], sw="sidecar/0.4")
    z3.append("perception", summary="saw the dock", tags=["vision"], sw="sidecar/0.4")
    z3.append("perception", summary="battery 41%", tags=["telemetry", "battery"])
    z3.append("perception", summary="internal note", tags=["internal"])
    z3.append("perception", summary="plain")
    z3.flush()


def test_breakdown_tags(mesh, admin, db_exec, home):
    _hub, z3, _free = _setup(mesh, db_exec, home)
    _perceptions(z3)
    b = _breakdown(admin, type="perception", swarm="echo-base")
    assert b["type"] == "perception"
    assert b["total"] == 5
    assert b["streams"][0] == {"tag": "vision", "n": 2}
    assert {s["tag"]: s["n"] for s in b["streams"]} == {"vision": 2, "audio": 1, "battery": 1}
    assert b["flags"] == {"telemetry": 1, "internal": 1}
    assert b["untagged"] == 2  # ["internal"] and no tags
    assert b["members"] == [{"agent": "z3-r0", "n": 5}]
    assert len(b["series"]) == 24 and sum(b["series"]) == 5
    assert sum(s["n"] for s in b["sources"]) == 5
    assert {"sw": "sidecar/0.4", "n": 2} in b["sources"]
    assert [r["summary"] for r in b["latest"]] == ["plain", "internal note", "battery 41%"]
    assert all({"agent", "seq", "ts", "summary"} <= set(r) for r in b["latest"])
    assert b["sampled"] is False


def test_breakdown_without_telemetry(mesh, admin, db_exec, home):
    _hub, z3, _free = _setup(mesh, db_exec, home)
    _perceptions(z3)
    b = _breakdown(admin, type="perception", swarm="echo-base", include_telemetry="false")
    assert b["total"] == 4
    assert b["flags"]["telemetry"] == 0
    assert "battery" not in {s["tag"] for s in b["streams"]}


def test_breakdown_swarm_and_member_filters(mesh, admin, db_exec, home):
    _hub, z3, free = _setup(mesh, db_exec, home)
    _perceptions(z3)
    free.append("perception", summary="free sight", tags=["vision"])
    free.flush()
    assert _breakdown(admin, type="perception")["total"] == 6
    assert _breakdown(admin, type="perception", swarm="echo-base")["total"] == 5
    none = _breakdown(admin, type="perception", swarm="none")
    assert none["total"] == 1 and none["members"] == [{"agent": "free-agent", "n": 1}]
    assert _breakdown(admin, type="perception", member="free-agent")["total"] == 1
    assert _breakdown(admin, type="perception", member="z3-r0")["total"] == 5
    assert _breakdown(admin, type="perception", swarm="echo-base", member="free-agent")["total"] == 0
    for params in ({"swarm": "no-such-swarm"}, {"member": "nobody"}):
        b = _breakdown(admin, type="perception", **params)
        assert b["total"] == 0 and b["members"] == [] and b["latest"] == []


def test_breakdown_empty_window(mesh, admin, db_exec, home):
    _setup(mesh, db_exec, home)
    b = _breakdown(admin, type="thought")
    assert b["total"] == 0
    assert b["series"] == [0] * 24
    assert b["streams"] == [] and b["members"] == [] and b["sources"] == [] and b["latest"] == []
    assert b["flags"] == {"telemetry": 0, "internal": 0} and b["untagged"] == 0


def test_breakdown_window_excludes_old(mesh, admin, db_exec, home):
    _hub, z3, _free = _setup(mesh, db_exec, home)
    old = datetime.now(timezone.utc) - timedelta(hours=30)
    z3.append("event", summary="old", ts=old.isoformat())
    z3.flush()
    assert _breakdown(admin, type="event", swarm="echo-base", hours=24)["total"] == 2
    assert _breakdown(admin, type="event", swarm="echo-base", hours=48)["total"] == 3


def test_breakdown_sampled(mesh, admin, db_exec, home, monkeypatch):
    from server.api import admin as admin_api
    _hub, z3, _free = _setup(mesh, db_exec, home)
    _perceptions(z3)
    monkeypatch.setattr(admin_api, "BREAKDOWN_ROW_CAP", 2)
    b = _breakdown(admin, type="perception", swarm="echo-base")
    assert b["total"] == 5 and b["sampled"] is True
    assert sum(s["n"] for s in b["streams"]) + b["untagged"] <= 3  # only 2 rows' tags counted


def test_breakdown_validation(mesh, admin, db_exec, home):
    _setup(mesh, db_exec, home)
    assert admin.get("/api/admin/activity/breakdown").status_code == 422
    assert admin.get("/api/admin/activity/breakdown", params={"type": "nonsense"}).status_code == 422
    assert admin.get("/api/admin/activity/breakdown", params={"type": "event", "hours": 0}).status_code == 422
    assert admin.get("/api/admin/activity/breakdown", params={"type": "event", "hours": 721}).status_code == 422


def test_breakdown_needs_admin(mesh, http):
    assert http.get("/api/admin/activity/breakdown", params={"type": "event"}).status_code in (401, 403)
