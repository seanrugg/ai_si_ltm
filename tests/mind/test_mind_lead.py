"""The leader's mind leads (#550): a lead task in its dreams that can issue directives."""
from __future__ import annotations

from datetime import timedelta

from cli_agent.client import LTMSError
from ltms_contract import generate_key
from ltms_mind import config
from ltms_mind.brains.local import proposals_schema
from ltms_mind.config import DreamCondition
from ltms_mind.gate import DUPLICATE, NO_EVIDENCE, OVER_BUDGET, WRONG_KIND
from ltms_mind.loop import REFUSED

from .conftest import NOW, FakeClient, ScriptedBrain, ts

SWARM = {"id": "s1", "topic_id": "sw-1", "name": "echo-base", "role": "member", "leader": {"name": "me"},
         "roster": [{"name": "me", "role": "member", "kind": "agent", "summary": "Mac Studio · gemma4:31b"},
                    {"name": "jetson-hub", "role": "hub", "kind": "relay", "summary": "Jetson · Ollama"},
                    {"name": "v3-c7r", "role": "member", "kind": "robot", "summary": "Vector · qwen2.5:1.5b"},
                    {"name": "q3-u3", "role": "member", "kind": "robot", "summary": "UNO Q"}]}


class LeaderClient(FakeClient):
    """A member that leads its swarm: swarm_info has ``leads``; directives are issued here."""

    def __init__(self, server, leads=True):
        super().__init__(server)
        self.leads = {"id": "s1", "name": "echo-base"} if leads else None
        self.issued, self.mine, self.refuse, self.held = [], [], None, False

    def swarm_info(self):
        return {"swarm": self.server.swarm, "leads": self.leads}

    def leader_directives(self):
        return list(self.mine)

    def issue_directive(self, text, payload=None, expires_in=None):
        if self.refuse:
            raise self.refuse
        d = {"id": f"d{len(self.issued) + 1}", "text": text, "status": "pending" if self.held else "open",
             "expires_at": "2026-11-26T03:00:00Z"}
        self.issued.append({"text": text, "payload": payload, "expires_in": expires_in})
        self.mine.insert(0, d)
        return d


def setup(server, make_mind, leads=True):
    server.swarm = SWARM
    k_v, k_q, k_h = generate_key(), generate_key(), generate_key()
    fail = server.other(k_v, "v3-c7r", "action", at="2026-11-23T20:00:00Z", summary="Drive home",
                        outcome="failed")
    server.other(k_v, "v3-c7r", "communication", at="2026-11-23T21:00:00Z", summary="I need my charger.",
                 tags=["question", "energy", "help"])
    server.other(k_h, "jetson-hub", "event", at="2026-11-23T22:00:00Z", summary="relay ok")
    server.other(k_q, "q3-u3", "event", at=ts(20), summary="old news")             # outside the 24 h window
    client = LeaderClient(server, leads=leads)
    make_mind.client = client
    return client, fail


def lead_tasks(brain):
    return [t for t, _ in brain.seen if t.kind == "lead"]


def test_a_leader_looks_at_its_swarm_once_per_dream_with_what_the_records_show(server, make_mind):
    client, fail = setup(server, make_mind)
    client.mine = [{"id": "d0", "text": "Report battery twice a day", "status": "open", "issued_at": ts(22)}]
    server.other(generate_key(), "jetson-hub", "communication", at=ts(23), summary="Declined",
                 tags=["directive-ack"], payload={"directive": "d0", "status": "declined", "reason": "I have no battery"})
    brain = ScriptedBrain()
    make_mind(brain=brain).wake()
    (task,) = lead_tasks(brain)
    assert task.category == "lead" and task.key == "swarm:echo-base"
    i = task.inputs
    by = {m["name"]: m for m in i["members"]}
    assert set(by) == {"jetson-hub", "v3-c7r", "q3-u3"}                          # not me
    assert by["v3-c7r"]["failures"] == [{"key": f"v3-c7r:{fail['seq']}", "outcome": "failed",
                                         "ts": fail["ts"], "summary": "Drive home"}]
    assert by["v3-c7r"]["help"] == ["v3-c7r:2: I need my charger."]
    assert by["v3-c7r"]["records_24h"] == 2 and by["v3-c7r"]["last_heard"] == "2026-11-23T21:00:00Z"
    assert i["silent"] == ["q3-u3"] and by["q3-u3"]["last_heard"] is None
    assert i["my_directives"][0]["text"] == "Report battery twice a day"
    assert i["declines"] == [{"member": "jetson-hub", "directive": "Report battery twice a day",
                              "reason": "I have no battery"}]


def test_only_a_leader_of_its_own_swarm_leads_and_only_while_dreaming(server, make_mind, tmp_path):
    setup(server, make_mind, leads=False)
    brain = ScriptedBrain()
    make_mind(brain=brain).wake()
    assert lead_tasks(brain) == []
    client, _ = setup(server, make_mind)
    client.leads = {"id": "s9", "name": "rogue-one"}                              # leads another swarm
    brain = ScriptedBrain()
    make_mind(brain=brain, state_path=str(tmp_path / "b.json")).wake()
    assert lead_tasks(brain) == []
    setup(server, make_mind)
    brain = ScriptedBrain()
    make_mind(brain=brain, state_path=str(tmp_path / "c.json"), dream=DreamCondition("never")).wake()
    assert lead_tasks(brain) == []
    brain = ScriptedBrain()
    make_mind(brain=brain, state_path=str(tmp_path / "d.json"), directives_per_day=0).wake()
    assert lead_tasks(brain) == []                                               # 0: it never directs


def test_the_look_comes_at_most_every_lead_every(server, make_mind):
    setup(server, make_mind)
    seen = []
    for hours in (0, 2, 7):
        brain = ScriptedBrain()
        make_mind(brain=brain, now=NOW + timedelta(hours=hours)).wake()
        seen.append(len(lead_tasks(brain)))
    assert seen == [1, 0, 1]


def test_a_directive_with_evidence_is_issued_and_recorded_with_its_id(server, make_mind):
    client, fail = setup(server, make_mind)
    key = f"v3-c7r:{fail['seq']}"

    def script(task):
        if task.kind != "lead":
            return []
        return [{"kind": "directive", "summary": "v3-c7r: dock before your battery reads 3.6 V, through Sunday",
                 "refs": {"evidence": [key]}, "payload": {"expires_in_days": 3}}]

    out = make_mind(brain=ScriptedBrain(script)).wake()
    assert out["gated"] == {} and out["written"] >= 1
    (sent,) = client.issued
    assert sent["text"].startswith("v3-c7r: dock") and sent["expires_in"] == 3 * 86400
    assert sent["payload"]["evidence"] == [key] and "cycle" in sent["payload"]
    (rec,) = [r for r in server.records if "leader-directive" in (r.get("tags") or [])]
    assert rec["type"] == "communication" and rec["refs"] == {"evidence": [key]}
    assert rec["payload"]["directive"] == "d1" and rec["payload"]["status"] == "open"
    assert rec["payload"]["task"] == {"category": "lead", "key": "swarm:echo-base"}


def test_held_directives_are_recorded_as_pending(server, make_mind):
    client, fail = setup(server, make_mind)
    client.held = True
    make_mind(brain=ScriptedBrain(lambda t: [{"kind": "directive", "summary": "q3-u3: report in by noon",
                                              "refs": {"evidence": [f"v3-c7r:{fail['seq']}"]}}]
                                  if t.kind == "lead" else [])).wake()
    (rec,) = [r for r in server.records if "leader-directive" in (r.get("tags") or [])]
    assert rec["payload"]["status"] == "pending" and rec["payload"]["expires_in_days"] == 2   # the default
    assert client.issued[0]["expires_in"] == 2 * 86400


def test_the_gate_and_the_caps_hold_for_directives(server, make_mind, tmp_path):
    client, fail = setup(server, make_mind)
    key = f"v3-c7r:{fail['seq']}"
    server.other(generate_key(), "me", "communication", at=ts(23), summary="v3-c7r: dock before 3.6 V",
                 tags=["mind", "leader-directive"])

    def script(task):
        if task.kind != "lead":
            return []
        return [{"kind": "directive", "summary": "Everyone: be more careful"},                     # no evidence
                {"kind": "lesson", "summary": "Docking matters", "refs": {"evidence": [key]}},      # wrong kind
                {"kind": "directive", "summary": "v3-c7r: dock before 3.6 V!", "refs": {"evidence": [key]}},
                {"kind": "directive", "summary": "q3-u3: send a heartbeat every hour today",
                 "refs": {"evidence": [key]}, "payload": {"expires_in_days": 30}},                  # too long
                {"kind": "directive", "summary": "jetson-hub: restart the relay at 02:00 tonight",
                 "refs": {"evidence": [key]}},
                {"kind": "directive", "summary": "q3-u3: post your battery level every hour today",
                 "refs": {"evidence": [key]}}]                                                     # over the cap

    out = make_mind(brain=ScriptedBrain(script), directives_per_day=1).wake()
    reasons = [(r["kind"], r["reason"]) for r in out["rejected"]]
    assert reasons == [("directive", NO_EVIDENCE), ("lesson", WRONG_KIND), ("directive", DUPLICATE),
                       ("directive", "bad_proposal"), ("directive", OVER_BUDGET)]
    assert out["rejected"][-1]["detail"] == "today's directive cap is reached"
    assert [d["text"] for d in client.issued] == ["jetson-hub: restart the relay at 02:00 tonight"]


def test_a_server_refusal_writes_nothing_and_says_why(server, make_mind):
    client, fail = setup(server, make_mind)
    client.refuse = LTMSError(429, "too_many_directives", "a leader may have at most 10 open or pending directives")
    out = make_mind(brain=ScriptedBrain(lambda t: [{"kind": "directive", "summary": "v3-c7r: dock now",
                                                    "refs": {"evidence": [f"v3-c7r:{fail['seq']}"]}}]
                                        if t.kind == "lead" else [])).wake()
    (r,) = out["rejected"]
    assert r["reason"] == REFUSED and r["detail"].startswith("too_many_directives: a leader may have at most 10")
    assert out["gated"] == {REFUSED: 1}
    assert not [x for x in server.records if "leader-directive" in (x.get("tags") or [])]


def test_the_local_brain_may_only_lead_with_directives_or_questions():
    item = proposals_schema("lead")["properties"]["proposals"]["items"]
    assert item["properties"]["kind"]["enum"] == ["directive", "question"]


def test_lead_settings(tmp_path):
    env = {"LTMS_SERVER": "https://x", "LTMS_KEY_PATH": str(tmp_path / "k.json")}
    cfg = config.load(env)
    assert cfg.lead_every == 6 * 3600 and cfg.directives_per_day == 2 and cfg.weights["lead"] == 1
    cfg = config.load({**env, "MIND_LEAD_EVERY": "12h", "MIND_DIRECTIVES_PER_DAY": ""})
    assert cfg.lead_every == 12 * 3600 and cfg.directives_per_day == 2               # empty keeps the default
    assert config.load({**env, "MIND_DIRECTIVES_PER_DAY": "0"}).directives_per_day == 0
    assert config.load({**env, "MIND_WEIGHTS": "lead=0"}).weights["lead"] == 0
