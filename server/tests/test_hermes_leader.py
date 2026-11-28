"""Hermes leader tools and the card's directive lines (#548)."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

from ltms_contract import public_key_hex
from scripts.swarm_key import leader_appointment
from server.services import fleet_key
from server.tests.test_swarms import Home

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "integrations" / "hermes"))

from ltms_recorder import leader
from ltms_recorder.fleet import FleetCard, build_card


@pytest.fixture(autouse=True)
def fleet_key_file(app, tmp_path):
    app.state.config.fleet_key_path = str(tmp_path / "fleet-key.json")
    yield
    fleet_key._cache.clear()


@pytest.fixture
def fleet(mesh, admin, db_exec):
    home = Home(mesh, db_exec)
    hub, mac, z3 = mesh.member("jetson-hub", kind="relay"), mesh.member("m4-c2", kind="agent"), mesh.member("z3-r0")
    home.appoint(hub)
    home.add(mac)
    home.add(z3)
    appt = leader_appointment(home.root, home.id, mac.name, public_key_hex(mac.key))
    assert admin.post(f"/api/admin/swarms/{home.name}/leader", json=appt).status_code == 200
    return mac, z3


def _call(handler, **args):
    return json.loads(handler(args))


def test_the_leader_issues_lists_and_cancels_through_its_tools(fleet, admin):
    mac, _z3 = fleet
    card = FleetCard(lambda: mac, background=False)
    tools = leader.LeaderTools(card)
    out = _call(tools.issue, text="Report battery twice a day", expires_in_days=3)
    assert out["ok"] and out["status"] == "open" and out["message"] == "Issued to echo-base."
    assert admin.patch("/api/admin/swarms/echo-base/settings",
                       json={"leader_directives_need_approval": True}).status_code == 200
    held = _call(tools.issue, text="Dock before 22:00")
    assert held["status"] == "pending" and "approval" in held["message"]

    card.refresh()
    assert "1 of your directives wait for the admin's approval" in card.text
    admin.post(f"/api/admin/directives/{held['id']}/reject", json={"reason": "Too early"})
    card.refresh()
    assert 'Your directive "Dock before 22:00" was rejected: Too early' in card.text

    mine = {d["text"]: d for d in _call(tools.mine)["directives"]}   # issued in the same second: order is a tie
    assert {t: d["status"] for t, d in mine.items()} == {"Dock before 22:00": "rejected",
                                                         "Report battery twice a day": "open"}
    assert mine["Dock before 22:00"]["decision_reason"] == "Too early"
    gone = _call(tools.cancel, id=out["id"])
    assert gone["ok"] and gone["status"] == "cancelled" and gone["message"] == "Cancelled; members are told."
    assert [d["status"] for d in _call(tools.mine)["directives"]] == ["rejected"]


def test_a_member_that_doesnt_lead_is_told_so_and_bad_input_never_reaches_the_server(fleet):
    _mac, z3 = fleet
    tools = leader.LeaderTools(FleetCard(lambda: z3, background=False))
    out = _call(tools.issue, text="Obey me")
    assert out == {"ok": False, "error": "not_leader", "message": "this member doesn't lead a swarm"}
    for bad in ({"text": ""}, {"text": "x" * 2001}, {"text": "ok", "expires_in_days": 0},
                {"text": "ok", "expires_in_days": 91}, {"text": "ok", "expires_in_days": True}):
        assert _call(tools.issue, **bad)["error"] == "bad_directive", bad
    assert _call(tools.cancel)["error"] == "bad_request"


def test_tools_never_raise_when_the_server_is_gone():
    def broken():
        raise OSError("offline")
    tools = leader.LeaderTools(FleetCard(broken, background=False))
    for handler, args in ((tools.issue, {"text": "x"}), (tools.mine, {}), (tools.cancel, {"id": "d1"})):
        assert json.loads(handler(args))["error"] == "unreachable"


def test_the_tools_register_with_hermes_and_an_old_hermes_gets_none():
    class Ctx:
        def __init__(self):
            self.tools = {}

        def register_tool(self, name, toolset, schema, handler):
            self.tools[name] = (toolset, schema, handler)

    ctx = Ctx()
    names = leader.register_tools(ctx, FleetCard(lambda: None, background=False))
    assert names == ["fleet_issue_directive", "fleet_my_directives", "fleet_cancel_directive"]
    assert all(t[0] == "fltms_leader" and t[1]["name"] == n for n, t in ctx.tools.items())
    assert ctx.tools["fleet_issue_directive"][1]["parameters"]["required"] == ["text"]
    assert leader.register_tools(object(), None) == []


def test_the_card_counts_waiting_directives_and_shows_the_last_refusal():
    view = {"swarm": {"name": "echo-base", "role": "member", "roster": [], "leader": {"name": "m4-c2"}},
            "leads": {"name": "echo-base"}}
    own = [{"status": "pending", "text": "a"}, {"status": "pending", "text": "b"},
           {"status": "rejected", "text": "Drive\nto the stairs", "decision_reason": "Vector can't do stairs"},
           {"status": "open", "text": "c"}]
    card = build_card("m4-c2", view, own=own)
    assert "2 of your directives wait for the admin's approval" in card
    assert 'Your directive "Drive to the stairs" was rejected: Vector can\'t do stairs' in card
    assert "wait for the admin" not in build_card("m4-c2", view, own=[{"status": "open", "text": "c"}])
