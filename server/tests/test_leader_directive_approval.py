"""A leader's directives, held for the admin when a swarm asks for it (issue #548)."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, update

from cli_agent.client import LTMSError
from server.models import AuditLog, Directive
from server.services import directives, fleet_key
from server.tests.test_datasets_read import _get
from server.tests.test_downlink import _pull
from server.tests.test_leader_directives import _lead
from server.tests.test_swarms import Home


@pytest.fixture(autouse=True)
def fleet_key_file(app, tmp_path):
    app.state.config.fleet_key_path = str(tmp_path / "fleet-key.json")
    yield
    fleet_key._cache.clear()


@pytest.fixture
def swarm(mesh, admin, db_exec):
    home = Home(mesh, db_exec)
    hub, mac, z3 = mesh.member("jetson-hub", kind="relay"), mesh.member("m4-c2", kind="agent"), mesh.member("z3-r0")
    home.appoint(hub)
    home.add(mac)
    home.add(z3)
    _lead(admin, home, mac)
    return home, hub, mac, z3


def _approval(admin, on):
    return admin.patch("/api/admin/swarms/echo-base/settings", json={"leader_directives_need_approval": on})


def _for(member):
    return [d["id"] for d in _get(member, "/api/members/me/directives").json()["directives"] if d["kind"] == "directive"]


def _audit(db_exec, action):
    return [r.detail for r in db_exec(select(AuditLog).where(AuditLog.action == action)).scalars()]


def test_approval_is_off_by_default_and_directives_go_out_at_once(swarm, admin):
    _home, hub, mac, z3 = swarm
    assert admin.get("/api/admin/swarms/echo-base/settings").json()["settings"] == {
        "leader_directives_need_approval": False}
    d = mac.issue_directive("Report battery twice a day")
    assert d["status"] == "open" and d["released_at"]
    assert _for(z3) == [d["id"]]
    assert [i["directive"]["id"] for i in _pull(hub).json()["items"]] == [d["id"]]


def test_a_held_directive_goes_out_only_when_approved(swarm, admin, db_exec):
    _home, hub, mac, z3 = swarm
    assert _approval(admin, True).json()["settings"]["leader_directives_need_approval"] is True
    assert _audit(db_exec, "swarm_settings_change")[-1]["new"] == {"leader_directives_need_approval": True}
    held = mac.issue_directive("Dock before 22:00")
    assert held["status"] == "pending" and held["released_at"] is None
    assert _for(z3) == [] and _pull(hub).json()["items"] == []
    items = admin.get("/api/admin/attention").json()["items"]
    assert any(i["kind"] == "directive_pending" and "m4-c2" in i["title"] for i in items)

    # The hub's cursor moves past the held directive's issue time before it is approved.
    db_exec(update(Directive).where(Directive.id == directives.uuid.UUID(held["id"]))
            .values(issued_at=datetime.now(UTC).replace(microsecond=0) - timedelta(minutes=2)))
    fleet = admin.post("/api/admin/directives", json={"scope": {"swarm": "echo-base"}, "text": "fleet"}).json()
    first = _pull(hub).json()
    assert [i["directive"]["id"] for i in first["items"]] == [fleet["id"]]

    approved = admin.post(f"/api/admin/directives/{held['id']}/approve").json()
    assert approved["status"] == "open" and approved["released_at"] and approved["decided_by"].startswith("admin:")
    assert [i["directive"]["id"] for i in _pull(hub, first["cursor"]).json()["items"]] == [held["id"]]
    assert held["id"] in _for(z3)
    assert approved["statement"] == held["statement"] and approved["signature"] == held["signature"]  # not re-signed
    assert _audit(db_exec, "directive_approve")[-1]["directive"] == held["id"]
    assert not any(i["kind"] == "directive_pending" for i in admin.get("/api/admin/attention").json()["items"])


def test_a_rejected_directive_never_goes_out_and_the_leader_sees_why(swarm, admin, db_exec):
    _home, hub, mac, z3 = swarm
    _approval(admin, True)
    held = mac.issue_directive("Drive to the stairs")
    r = admin.post(f"/api/admin/directives/{held['id']}/reject", json={})
    assert r.status_code == 422 and r.json()["error"]["code"] == "reason_required"
    out = admin.post(f"/api/admin/directives/{held['id']}/reject", json={"reason": "Vector can't do stairs"}).json()
    assert out["status"] == "rejected" and out["decision_reason"] == "Vector can't do stairs"
    assert _for(z3) == [] and _pull(hub).json()["items"] == []
    mine = _get(mac, "/api/directives").json()["directives"]
    assert [(d["id"], d["status"], d["decision_reason"]) for d in mine] == [
        (held["id"], "rejected", "Vector can't do stairs")]
    assert admin.post(f"/api/admin/directives/{held['id']}/approve").json()["error"]["code"] == "not_pending"
    assert _audit(db_exec, "directive_reject")[-1]["reason"] == "Vector can't do stairs"


def test_held_ones_stay_held_when_approval_is_turned_off_and_lapse_when_they_expire(swarm, admin, db_exec):
    _home, _hub, mac, z3 = swarm
    _approval(admin, True)
    held = mac.issue_directive("Map the kitchen")
    _approval(admin, False)
    assert _get(mac, "/api/directives").json()["directives"][0]["status"] == "pending"
    assert mac.issue_directive("Map the hall")["status"] == "open"           # new ones go out again
    assert _for(z3) and held["id"] not in _for(z3)
    db_exec(update(Directive).where(Directive.id == directives.uuid.UUID(held["id"]))
            .values(expires_at=datetime.now(UTC) - timedelta(seconds=1)))
    row = next(d for d in admin.get("/api/admin/directives").json()["directives"] if d["id"] == held["id"])
    assert row["status"] == "expired"
    assert admin.post(f"/api/admin/directives/{held['id']}/approve").json()["error"]["code"] == "not_pending"


def test_a_leader_cancels_its_held_directive_without_telling_the_swarm(swarm, admin):
    _home, hub, mac, _z3 = swarm
    _approval(admin, True)
    held = mac.issue_directive("Never mind")
    mac.login()
    r = mac.http.post(f"/api/directives/{held['id']}/cancel", headers={"Authorization": f"Bearer {mac.token}"})
    assert r.status_code == 200 and r.json()["status"] == "cancelled" and r.json()["cancel"] is None
    assert _pull(hub).json()["items"] == []                                  # no cancel for something never sent


def test_only_admins_decide_and_change_the_setting(swarm, admin):
    _home, _hub, mac, z3 = swarm
    _approval(admin, True)
    held = mac.issue_directive("Hold")
    for member in (mac, z3):
        member.login()
        h = {"Authorization": f"Bearer {member.token}"}
        assert member.http.post(f"/api/admin/directives/{held['id']}/approve", headers=h).status_code in (401, 403)
        assert member.http.patch("/api/admin/swarms/echo-base/settings", headers=h,
                                 json={"leader_directives_need_approval": False}).status_code in (401, 403)
    for bad in ({}, {"leader_directives_need_approval": "yes"}, {"other": True}):
        assert admin.patch("/api/admin/swarms/echo-base/settings", json=bad).json()["error"]["code"] == "bad_swarm_settings"


def test_a_leader_has_at_most_ten_open_or_held_directives(swarm, admin):
    _home, _hub, mac, _z3 = swarm
    _approval(admin, True)
    for i in range(directives.LEADER_DIRECTIVES_MAX - 1):
        mac.issue_directive(f"held {i}")
    _approval(admin, False)
    mac.issue_directive("the tenth")
    with pytest.raises(LTMSError) as e:
        mac.issue_directive("one too many")
    assert e.value.status == 429 and e.value.code == "too_many_directives"


def test_fleet_directives_never_wait(swarm, admin):
    _home, _hub, _mac, z3 = swarm
    _approval(admin, True)
    d = admin.post("/api/admin/directives", json={"scope": {"swarm": "echo-base"}, "text": "fleet order"}).json()
    assert d["status"] == "open" and d["id"] in _for(z3)
