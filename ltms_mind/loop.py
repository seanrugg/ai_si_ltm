"""One wake of the member mind (#338, #339).

    duties → (paused? stop) → mode → agenda → brain → gate → write → cycle event

- **Duties** (every wake, cheap): sign in, send anything left in the outbox, read
  the charter if it's unread, introduce myself once per swarm, report health
  when it changes, and acknowledge directives (#341: received, then accepted or
  declined with a reason; followed by default).
- **Mode**: *dreaming* when the brain can dream and the dream condition holds;
  otherwise *awake*. Awake wakes only answer what's addressed to me and check
  numeric predictions. Dreaming wakes open a ``DreamCycle`` (#240) and also
  verify, check other predictions, reflect and study.
- **Silence is the default.** With nothing on the agenda, or nothing past the
  gate, the only record is the cycle event (an awake ``mind_cycle`` event, or
  the dream cycle's start and end events, which carry the same counts).

One writer per key: the mind signs with the member's key over HTTPS. Don't run
it beside another process that signs with the same key (see docs/mind.md).
"""
from __future__ import annotations

import json
import logging
import os
import random
import re
import shutil
import time
from collections import Counter
from datetime import datetime, timedelta, timezone
from typing import Callable

from cli_agent.client import DreamCycle
from cli_agent.directives import Decision
from cli_agent.introductions import INTRO_TAG, Introducer

from ltms_mind import gate as gate_mod
from ltms_mind.agenda import Agenda, iso, parse_ts
from ltms_mind.brains.base import ALLOWED_KINDS, RECORD, Brain, Context, Proposal, Task
from ltms_mind.budget import Budget
from ltms_mind.config import MindConfig
from ltms_mind.directives import CLOSED_REPORTS, MindDirectives

log = logging.getLogger("ltms_mind")

CYCLE_TAG = "mind_cycle"
REJECTED_MAX = 10  # rejections listed per wake in the cycle event (#526)
BRAIN_ERROR = "brain_error"  # a ``rejected`` reason: the brain call itself failed
REFUSED = "refused"  # a ``rejected`` reason: the server refused a leader's directive (#550)
MIND_TAG = "mind"
DIRECTIVE_DAYS = 2  # a mind's directive lapses after this many days unless it says otherwise (#550)
# The ref a task's own subject must carry, by task kind: the brain can't point elsewhere.
TASK_REF = {"answer": "answers", "review": "reviews", "check": "checks"}


# ---------------------------------------------------------------------------- state
class State:
    """A small JSON file beside the key: last cycle, cursors, daily counts."""

    def __init__(self, path: str) -> None:
        self.path = path
        try:
            with open(path, encoding="utf-8") as f:
                self.data = json.load(f)
        except (OSError, ValueError):
            self.data = {}

    def get(self, k, default=None):
        return self.data.get(k, default)

    def __setitem__(self, k, v) -> None:
        self.data[k] = v

    def save(self) -> None:
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self.data, f)
        os.replace(tmp, self.path)


def save_outbox(path: str, outbox: list[dict]) -> None:
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(outbox, f)
    os.replace(tmp, path)


def load_outbox(path: str) -> list[dict]:
    try:
        with open(path, encoding="utf-8") as f:
            out = json.load(f)
        return out if isinstance(out, list) else []
    except (OSError, ValueError):
        return []


def continue_chain(saved: list[dict], seq: int, last_hash: str) -> list[dict]:
    """The saved records that still extend the server's head, in order. A record the
    server already has is dropped; a gap or a fork drops the rest (and is logged)."""
    out, want_seq, want_prev = [], seq + 1, last_hash
    for r in sorted(saved, key=lambda r: r.get("seq", 0)):
        if r.get("seq", 0) <= seq:
            continue
        if r.get("seq") != want_seq or r.get("prev_hash") != want_prev:
            log.warning("saved outbox doesn't continue the chain at seq %s; %d record(s) dropped",
                        r.get("seq"), len(saved) - len(out))
            break
        out.append(r)
        want_seq, want_prev = r["seq"] + 1, r["hash"]
    return out


# ---------------------------------------------------------------------------- health
def _level(value: float, warn: float, bad: float, higher_is_worse: bool = True) -> str:
    if higher_is_worse:
        return "bad" if value >= bad else "warn" if value >= warn else "ok"
    return "bad" if value <= bad else "warn" if value <= warn else "ok"


def host_health(path: str = "/") -> dict:
    """Coarse levels (ok, warn, bad), so a report means a real change, not noise."""
    out = {}
    try:
        du = shutil.disk_usage(path)
        out["disk"] = _level(du.free / du.total * 100, 20, 10, higher_is_worse=False)
    except OSError:
        pass
    try:
        out["load"] = _level(os.getloadavg()[0] / (os.cpu_count() or 1), 1.0, 2.0)
    except (OSError, AttributeError):
        pass
    try:
        with open("/proc/meminfo", encoding="utf-8") as f:
            mem = {l.split(":")[0]: int(l.split()[1]) for l in f if l.split(":")[0] in ("MemTotal", "MemAvailable")}
        out["memory"] = _level(mem["MemAvailable"] / mem["MemTotal"] * 100, 20, 10, higher_is_worse=False)
    except (OSError, KeyError, ValueError, ZeroDivisionError):
        pass
    return out


# ---------------------------------------------------------------------------- dream cycle
_NAME = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")


def _lower(local: int, server) -> int:
    """The server's limit if it's a whole number below the device's own; else the device's."""
    if isinstance(server, int) and not isinstance(server, bool) and 0 <= server < local:
        return server
    return local


def normalize_refs(refs):
    """Rewrite the obvious ways a model writes a record key (#521): ``{"v3-c7r": "72120"}``
    or ``{"v3-c7r": 72120}`` becomes ``{"evidence": ["v3-c7r:72120"]}``. Anything else is
    left as it is, for the gate to judge."""
    if not isinstance(refs, dict):
        return refs
    out, extra = {}, []
    for k, v in refs.items():
        values = v if isinstance(v, list) else [v]
        if isinstance(k, str) and _NAME.match(k) and values and all(
                (isinstance(x, int) and not isinstance(x, bool) and x > 0)
                or (isinstance(x, str) and x.isdigit() and int(x) > 0) for x in values):
            extra += [f"{k}:{int(x)}" for x in values]
        else:
            out[k] = v
    if extra:
        ev = out.get("evidence")
        ev = list(ev) if isinstance(ev, list) else ([ev] if ev is not None else [])
        out["evidence"] = ev + [x for x in extra if x not in ev]
    return out


class MindDream(DreamCycle):
    """A dream cycle whose end event also carries the mind's counts, so a dreaming
    wake writes one start/end pair and no separate ``mind_cycle`` event. It doesn't
    flush on exit: the loop flushes and saves the outbox."""

    def __init__(self, client, counts: dict) -> None:
        super().__init__(client, jitter_s=0)
        self.counts = counts
        self.ended = False  # the end event is signed: the wake has its cycle record (#527)

    def __exit__(self, exc_type, exc, tb) -> bool:
        payload = {"cycle": self.id, "phase": "end", "items_read": self.items_read, "lessons": self.lessons,
                   "mind": self.counts}
        if exc_type is not None:
            payload["error"] = exc_type.__name__
        self.client.append("event", summary="Dream cycle ended", tags=[self.TAG, CYCLE_TAG], payload=payload)
        self.ended = True
        return False


# ---------------------------------------------------------------------------- the mind
class Mind:
    def __init__(self, cfg: MindConfig, client, brain: Brain, *, embedder=None,
                 now: Callable[[], datetime] | None = None, health: Callable[[], dict] | None = host_health,
                 monotonic: Callable[[], float] = time.monotonic) -> None:
        self.cfg, self.client, self.brain = cfg, client, brain
        self.embedder = embedder or gate_mod.make_embedder(cfg.embedder)
        self.now = now or (lambda: datetime.now(timezone.utc))
        self.health = health if cfg.health else None
        self.monotonic = monotonic
        self.state = State(cfg.state_path)
        # Where a wake is, and whether it has its cycle record yet (#527): a wake that
        # fails before that still signs one, so a failed or offline wake is never a gap.
        self.phase = "start"
        self._signed_in = self._cycle_signed = False
        self._dream: MindDream | None = None
        self._leads: dict | None = None  # the swarm I lead, from the last sign-in (#550)

    # ------------------------------------------------------------------ duties
    def _duties(self, tok: dict, counts: Counter, decide=None) -> tuple[dict | None, list[dict]]:
        status = tok.get("charter")
        if isinstance(status, dict) and status.get("read") is False:
            if self.client.read_charter() is not None:
                counts["charter_read"] += 1
        # Which swarm I lead, too (#550): swarm_info() has ``leads``; a client without it can't lead.
        view = None
        if callable(getattr(self.client, "swarm_info", None)):
            try:
                view = self.client.swarm_info()
            except Exception as exc:  # noqa: BLE001 - fall back to the plain read below
                log.warning("swarm_info failed: %s", exc)
        swarm = (view or {}).get("swarm") if view is not None else self.client.swarm()
        self._leads = (view or {}).get("leads") if isinstance(view, dict) else None
        if swarm:
            intro = Introducer(self.client.name, self.cfg.intro_path, self._send_intro, reply_policy="off")
            if intro.check(swarm) is not None:
                counts["introduced"] += 1
        if self.health is not None:
            levels = self.health()
            before = self.state.get("health")
            if levels and levels != before:
                changed = sorted(k for k in levels if (before or {}).get(k) != levels[k])
                text = ", ".join(f"{k} {levels[k]}" for k in changed) or "reported"
                self._append("perception", summary=f"Health: {text}"[:500], tags=["health", "internal"],
                             payload={"levels": levels, "previous": before})
                self.state["health"] = levels
                counts["health_reported"] += 1
        self._swarm_name = (swarm or {}).get("name")
        open_directives = []
        if decide is not None:
            open_directives = self._directives(decide).run(swarm, counts, self.now())
        return swarm, open_directives

    def _directives(self, decide) -> MindDirectives:
        return MindDirectives(self.client, self.state, self.cfg.state_path + ".directives", self._append, decide)

    def _decider(self, budget: Budget):
        """Directives are followed by default: the brain may decline with a reason, and
        no view, a failure or no budget left means follow."""
        has_view = type(self.brain).decide is not Brain.decide  # only a brain with a view costs a call

        def decide(stmt: dict) -> Decision:
            if not has_view or budget.can_call():
                return Decision(True)
            ctx = Context(member=self.client.name, swarm=getattr(self, "_swarm_name", None),
                          family=self.cfg.model_family, now=iso(self.now()), mode="awake")
            try:
                view = self.brain.decide(stmt, ctx)
            except Exception as exc:  # noqa: BLE001 - a broken brain never blocks a directive
                log.warning("brain couldn't decide on directive %s: %s", stmt.get("id"), exc)
                view = None
            budget.charge(getattr(self.brain, "last_tokens", 0))
            if not view:
                return Decision(True)
            accept, reason = view
            if accept or not (isinstance(reason, str) and reason.strip()):
                return Decision(True)
            return Decision.decline(reason.strip()[:500])
        return decide

    def _send_intro(self, text: str, payload: dict, reply_to: str | None) -> dict:
        header = {"summary": text, "tags": [INTRO_TAG]}
        if reply_to:
            header["refs"] = {"reply_to": reply_to}
        return self._append("communication", payload=payload, **header)

    def _append(self, type: str, **kw) -> dict:
        if self.cfg.place and "place" not in kw:
            kw["place"] = self.cfg.place
        return self.client.append(type, **kw)

    # ------------------------------------------------------------------ dreaming?
    def _dream_due(self, now: datetime) -> bool:
        cond = self.cfg.dream
        if not self.brain.can_dream or cond.mode == "never":
            return False
        if cond.mode == "always":
            return True
        if cond.mode == "window":
            local = now.astimezone()
            if cond.in_window(local.hour * 60 + local.minute):
                return True
            day = local.date().isoformat()
            done = self.state.get("day_dreams") or {}
            return done.get(day, 0) < self.cfg.day_dreams
        # idle: charging, or no decision/action of mine for idle_min minutes
        try:
            mine = self.client.records(agent=self.client.name, limit=50)
        except Exception as exc:  # noqa: BLE001
            log.warning("idle check failed: %s", exc)
            return False
        for r in mine:  # newest first
            if r.get("type") == "perception" and "telemetry" in (r.get("tags") or []):
                if (r.get("payload") or {}).get("charging") is True:
                    return True
                break
        busy = [parse_ts(r.get("ts")) for r in mine if r.get("type") in ("decision", "action")]
        busy = [t for t in busy if t is not None]
        return not busy or now - max(busy) >= timedelta(minutes=cond.idle_min)

    def _lead_due(self, now: datetime) -> bool:
        """A leader looks at its swarm at most every ``MIND_LEAD_EVERY`` (#550); never when
        it may not direct at all (``MIND_DIRECTIVES_PER_DAY=0``) or doesn't lead."""
        if not getattr(self, "_leads", None) or self.cfg.directives_per_day <= 0:
            return False
        last = parse_ts(self.state.get("last_lead"))
        return last is None or (now - last).total_seconds() >= self.cfg.lead_every

    def _issue(self, p: Proposal, cycle: MindDream | None) -> tuple[str | None, str | None]:
        """Issue a leader's directive through LTMS (#550). Returns (reason, detail) when it
        isn't issued; on success the proposal's payload carries the directive's id and status."""
        day = self.now().astimezone().date().isoformat()
        issued = (self.state.get("directives_issued") or {}).get(day, 0)
        if issued >= self.cfg.directives_per_day:
            return gate_mod.OVER_BUDGET, "today's directive cap is reached"
        days = (p.payload or {}).get("expires_in_days") or DIRECTIVE_DAYS
        evidence = sorted({k for v in (p.refs or {}).values() for k in (v if isinstance(v, list) else [v])})
        payload = {"evidence": evidence, **({"cycle": cycle.id} if cycle is not None else {})}
        try:
            d = self.client.issue_directive(p.summary, payload=payload, expires_in=float(days) * 86400)
        except Exception as exc:  # noqa: BLE001 - refused (not the leader, the cap) or offline: nothing written
            code = getattr(exc, "code", None) or type(exc).__name__
            return REFUSED, f"{code}: {getattr(exc, 'message', None) or exc}"[:200]
        self.state["directives_issued"] = {day: issued + 1}
        p.payload = {**(p.payload or {}), "expires_in_days": days, "directive": d.get("id"),
                     "status": d.get("status"), "expires_at": d.get("expires_at")}
        return None, None

    def _note_dream(self, now: datetime) -> None:
        cond = self.cfg.dream
        local = now.astimezone()
        if cond.mode == "window" and not cond.in_window(local.hour * 60 + local.minute):
            day = local.date().isoformat()
            done = self.state.get("day_dreams") or {}
            self.state["day_dreams"] = {day: done.get(day, 0) + 1}

    # ------------------------------------------------------------------ proposals → records
    def _write(self, task: Task, p: Proposal, cycle: MindDream | None) -> dict:
        rtype, kind_tags = RECORD[p.kind]
        tags = list(dict.fromkeys([MIND_TAG, *kind_tags, *p.tags]))[:16]
        payload = dict(p.payload or {})
        if p.sources:
            payload["sources"] = p.sources
        if self.cfg.model_family:
            payload.setdefault("model_family", self.cfg.model_family)
        payload["task"] = {"category": task.category, "key": task.key}
        header = {"summary": p.summary, "tags": tags}
        if p.refs:
            header["refs"] = p.refs
        if p.peers:
            header["peers"] = p.peers[:16]
        if cycle is not None:
            payload["cycle"] = cycle.id
            if rtype == "lesson":
                cycle.lessons += 1
        return self._append(rtype, payload=payload, **header)

    def _bind(self, task: Task, p: Proposal) -> Proposal:
        """Tie a proposal to its task: the task's subject goes in the ref its kind needs
        (a reflect lesson, question or prediction cites it in ``refs.evidence``), and an
        answer goes to whoever asked. Record keys written the obvious wrong way are fixed first."""
        p.refs = normalize_refs(p.refs)
        allowed = ALLOWED_KINDS.get(task.kind, ())
        ref = TASK_REF.get(task.kind)
        if ref and p.kind in allowed:
            p.refs = {**(p.refs or {}), ref: task.key}
        if task.kind == "reflect" and p.kind in allowed:
            # What it reflects on is its evidence (#525), whatever the brain wrote.
            ev = (p.refs or {}).get("evidence")
            ev = [x for x in (ev if isinstance(ev, list) else [ev]) if x is not None]
            if task.key not in ev:
                ev.insert(0, task.key)
            p.refs = {**(p.refs or {}), "evidence": ev}
        if p.kind == "answer" and task.inputs.get("asker"):
            p.peers = [task.inputs["asker"]]
        if task.kind == "directive":
            # Everything done for a directive points at my acceptance of it.
            p.refs = {**(p.refs or {}), "acts_on": task.inputs["ack"]}
            if p.kind == "report":
                p.payload = {**(p.payload or {}), "directive": task.key}
                issuer = task.inputs.get("issuer")
                p.peers = [issuer] if issuer else []
        return p

    @staticmethod
    def _reject(counts: dict, task: Task, kind, reason: str, detail: str | None) -> None:
        """List why a proposal (or a brain call) went nowhere: at most REJECTED_MAX per wake,
        the rest counted in ``rejected_more`` (#526). No model output goes on the chain."""
        listed = counts.setdefault("rejected", [])
        if len(listed) < REJECTED_MAX:
            listed.append({"task": {"category": task.category, "key": task.key},
                           "kind": str(kind)[:40] if kind is not None else None,
                           "reason": reason, "detail": (detail or "")[:200]})
        else:
            counts["rejected_more"] = counts.get("rejected_more", 0) + 1

    def _run_tasks(self, tasks: list[Task], ctx: Context, gate: gate_mod.Gate, budget: Budget,
                   counts: dict, cycle: MindDream | None) -> None:
        gated = counts.setdefault("gated", {})
        for i, task in enumerate(tasks):
            why = budget.can_call()
            if why:
                counts["stopped"] = f"budget_{why}"
                counts["skipped"] = len(tasks) - i
                return
            if task.kind == "study" and cycle is not None:
                try:
                    task.inputs["content"] = cycle.read(task.inputs["dataset"], task.inputs["item"],
                                                        version=task.inputs["version"])
                except Exception as exc:  # noqa: BLE001 - an unreadable item is skipped, not retried forever
                    log.warning("study read %s failed: %s", task.key, exc)
                read = set(self.state.get("read_items") or [])
                read.add(task.key)
                self.state["read_items"] = sorted(read)[-2000:]
            try:
                proposals = self.brain.propose(task, ctx) or []
            except Exception as exc:  # noqa: BLE001 - a brain failure drops this task only
                log.warning("brain failed on %s: %s", task.key, exc)
                budget.charge(getattr(self.brain, "last_tokens", 0))
                counts["brain_errors"] = counts.get("brain_errors", 0) + 1
                self._reject(counts, task, None, BRAIN_ERROR, f"{type(exc).__name__}: {exc}")
                continue
            budget.charge(getattr(self.brain, "last_tokens", 0))
            for p in proposals:
                counts["considered"] = counts.get("considered", 0) + 1
                if not isinstance(p, Proposal):
                    gated[gate_mod.BAD_PROPOSAL] = gated.get(gate_mod.BAD_PROPOSAL, 0) + 1
                    self._reject(counts, task, None, gate_mod.BAD_PROPOSAL, f"not a proposal: {type(p).__name__}")
                    continue
                reason = gate.check(self._bind(task, p), task.kind)
                detail = gate.detail
                if reason is None and not budget.can_write():
                    reason, detail = gate_mod.OVER_BUDGET, "today's write cap is reached"
                if reason is None and p.kind == "directive":
                    reason, detail = self._issue(p, cycle)
                if reason:
                    gated[reason] = gated.get(reason, 0) + 1
                    self._reject(counts, task, p.kind, reason, detail)
                    log.info("gated %s on %s (%s: %s): %s", p.kind, task.key, reason, detail, p.rationale[:200])
                    continue
                self._write(task, p, cycle)
                budget.wrote()
                if p.kind == "report" and (p.payload or {}).get("status") in CLOSED_REPORTS:
                    self._directives(None).close(task.key)
                counts["written"] = counts.get("written", 0) + 1

    def _corpus(self, swarm: dict | None) -> list[str]:
        roster = {m.get("name") for m in (swarm or {}).get("roster") or []}
        texts = []
        for params in ({"agent": self.client.name, "limit": self.cfg.corpus}, {"limit": self.cfg.corpus}):
            try:
                rows = self.client.records(include_payload=False, **params)
            except Exception as exc:  # noqa: BLE001
                log.warning("novelty corpus query failed: %s", exc)
                continue
            texts += [r.get("summary") or "" for r in rows
                      if "agent" in params or r.get("agent") in roster]
        return texts

    # ------------------------------------------------------------------ one wake
    def wake(self) -> dict:
        """One wake. A wake that raises still signs a ``mind_cycle`` event saying where it
        failed (``_failed``), then re-raises so the host logs the traceback."""
        now = self.now()
        counts: dict = {"mode": "awake", "brain": self.brain.name}
        self.phase, self._signed_in, self._cycle_signed, self._dream = "sign-in", False, False, None
        try:
            return self._wake(now, counts)
        except Exception as exc:
            self._failed(counts, exc)
            raise

    def _wake(self, now: datetime, counts: dict) -> dict:
        duty = Counter()
        self.client.auto_read_charter = False  # the duty reads it, and counts it
        try:
            tok = self.client.login()
        except Exception as exc:  # noqa: BLE001 - offline: the outbox waits for the next wake
            return self._offline(exc)
        self._signed_in = True
        self.phase = "duties"
        self.client.outbox = continue_chain(load_outbox(self.cfg.outbox_path), self.client.seq, self.client.last_hash)
        duty["outbox_restored"] = len(self.client.outbox)
        self._flush(duty)
        self.client.auto_read_charter = True
        paused = self.cfg.paused or bool((tok.get("mind") or {}).get("paused"))
        written_today = (self.state.get("writes") or {}).get(now.astimezone().date().isoformat(), 0)
        # The server can lower this mind's budget (#342), never raise it above the device's own caps.
        server = (tok.get("mind") or {}).get("budget") or {}
        budget = Budget(calls=_lower(self.cfg.brain_calls, server.get("calls_per_wake")),
                        tokens=_lower(self.cfg.tokens, server.get("tokens_per_wake")), seconds=self.cfg.seconds,
                        daily_writes=_lower(self.cfg.daily_writes, server.get("writes_per_day")),
                        written_today=written_today, clock=self.monotonic)
        if isinstance(server, dict) and server:
            counts["server_budget"] = {k: v for k, v in server.items() if isinstance(v, int)}
        # A paused mind leaves directives unacknowledged until it resumes, rather than
        # declining them for good.
        swarm, open_directives = self._duties(tok, duty, None if paused else self._decider(budget))
        counts["duties"] = {k: v for k, v in duty.items() if v}
        self.phase = "agenda"

        if paused:
            counts["paused"] = True
            self._cycle_event(counts)
            return self._finish(now, counts)

        dreaming = self._dream_due(now)
        agenda = Agenda(self.client, me=self.client.name, swarm=swarm, family=self.cfg.model_family, now=now,
                        since=parse_ts(self.state.get("last_cycle")), lookback_days=self.cfg.lookback_days,
                        corpus=self.cfg.corpus, study_query=self.cfg.study_query,
                        read_items=set(self.state.get("read_items") or []), directives=open_directives,
                        leads=self._leads if self._lead_due(now) else None)
        tasks = agenda.build(weights=self.cfg.weights, max_tasks=self.cfg.max_tasks, dreaming=dreaming)
        if any(t.kind == "lead" for t in tasks):
            self.state["last_lead"] = iso(now)
        counts["tasks"] = len(tasks)
        ctx = Context(member=self.client.name, swarm=(swarm or {}).get("name"), family=self.cfg.model_family,
                      now=iso(now), mode="dreaming" if dreaming else "awake")
        gate = gate_mod.Gate(self.embedder, self.cfg.novelty, self._corpus(swarm) if tasks else [])
        self.phase = "tasks"
        if dreaming:
            counts["mode"] = "dreaming"
            self._dream = MindDream(self.client, counts)
            with self._dream as cycle:
                self._run_tasks(tasks, ctx, gate, budget, counts, cycle)
                self._note_budget(counts, budget)
            self._note_dream(now)
        else:
            self._run_tasks(tasks, ctx, gate, budget, counts, None)
            self._note_budget(counts, budget)
            self._cycle_event(counts)
        self.phase = "finish"
        self.state["writes"] = {now.astimezone().date().isoformat(): budget.written_today}
        return self._finish(now, counts)

    # ------------------------------------------------------------------ offline or failed (#527)
    def _offline(self, exc: Exception) -> dict:
        """The server can't be reached. A mind that signs through its host's chain (which
        works offline) still records the wake: the host's outbox sends it later. A
        standalone mind doesn't know its chain head before sign-in, so it only logs."""
        err = _error(exc)
        log.warning("sign-in failed, nothing done this wake: %s", err)
        out = {"offline": True, "error": err}
        if getattr(self.client, "signs_offline", False):
            try:
                self._append("event", summary="Mind cycle (offline)", tags=[CYCLE_TAG],
                             payload={"mode": "offline", "brain": self.brain.name, "offline": True, "error": err})
                out["signed"] = True
            except Exception as exc2:  # noqa: BLE001 - nothing more to do this wake
                log.warning("couldn't sign the offline cycle record either: %s", _error(exc2))
        return out

    def _failed(self, counts: dict, exc: Exception) -> None:
        """Sign a ``mind_cycle`` event for a wake that raised, unless it already has one
        (an awake cycle event, or a dream's end event, which carries the error)."""
        if self._cycle_signed or (self._dream is not None and self._dream.ended):
            return
        offline_signer = getattr(self.client, "signs_offline", False)
        if not (self._signed_in or offline_signer):
            return  # a standalone mind before sign-in: no chain head to sign on
        payload = {**counts, "failed": _error(exc), "phase": self.phase}
        try:
            self._append("event", summary=f"Mind cycle (failed in {self.phase})", tags=[CYCLE_TAG],
                         payload=payload)
            if not offline_signer:  # the mind's own outbox: keep it, and send it if possible
                self._flush()
                save_outbox(self.cfg.outbox_path, self.client.outbox)
        except Exception as exc2:  # noqa: BLE001 - the original error is re-raised by wake()
            log.warning("couldn't sign the failed cycle record: %s", _error(exc2))

    def _note_budget(self, counts: dict, budget: Budget) -> None:
        counts["budget"] = budget.used()
        if getattr(self.brain, "tokens_estimated", False):
            counts["tokens_estimated"] = True  # the model server gave no usage (#340)
        take = getattr(self.brain, "take_usage", None)
        usage = take() if callable(take) else None
        if usage:
            counts["usage"] = usage  # prompt/completion split, truncated, context (#529)

    def _cycle_event(self, counts: dict) -> None:
        mode = "paused" if counts.get("paused") else counts["mode"]
        text = f"Mind cycle ({mode}): {counts.get('tasks', 0)} tasks, {counts.get('written', 0)} written"
        self._append("event", summary=text, tags=[CYCLE_TAG], payload=counts)
        self._cycle_signed = True

    def _flush(self, duty: Counter | None = None) -> None:
        if not self.client.outbox:
            return
        n = len(self.client.outbox)
        try:
            self.client.flush()
            if duty is not None:
                duty["outbox_flushed"] += n
        except Exception as exc:  # noqa: BLE001 - kept for the next wake
            log.warning("flush failed; %d record(s) kept for the next wake: %s", len(self.client.outbox), exc)

    def _finish(self, now: datetime, counts: dict) -> dict:
        self._flush()
        save_outbox(self.cfg.outbox_path, self.client.outbox)
        counts["unsent"] = len(self.client.outbox)
        self.state["last_cycle"] = iso(now)
        self.state.save()
        log.info("wake done: %s", json.dumps(counts, default=str))
        return counts


def _error(exc: BaseException) -> str:
    """``<ExceptionClass>: <message>``, at most 200 characters, for a record or a log."""
    return f"{type(exc).__name__}: {exc}"[:200]


def run_forever(mind_factory: Callable[[], Mind], every: float, jitter: float,
                sleep: Callable[[float], None] = time.sleep, wakes: int | None = None) -> None:
    """Wake now, then every ``every`` seconds plus a random 0..``jitter``."""
    n = 0
    while wakes is None or n < wakes:
        try:
            mind_factory().wake()
        except Exception:  # noqa: BLE001 - one bad wake must not end the loop
            log.exception("wake failed")
        n += 1
        if wakes is not None and n >= wakes:
            break
        sleep(every + random.uniform(0, jitter))
