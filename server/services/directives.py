"""Directives (#303): signed instructions from the fleet to one swarm or all swarms.

The server signs ``ltms-directive-v1\\n`` + JCS({"v":1,"id","scope","text","payload",
"issued_by","issued_at","expires_at"}) with the fleet key. Cancelling adds a signed
cancel statement (``ltms-directive-cancel-v1\\n`` + JCS({"v":1,"id","cancelled_at"}));
the original statement never changes. Status ``expired`` is worked out on read.

A leader's directive may be **held** for the admin (#548): when its swarm's
``leader_directives_need_approval`` setting is on, it is stored ``pending`` and
goes out only when an admin approves it (``released_at`` is then set, and the
hub's downlink keys on it). A rejected one never goes out. Approval releases the
leader's signed statement as it is; nothing is re-signed. A leader has at most
``LEADER_DIRECTIVES_MAX`` open or pending directives per swarm.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select

from ltms_contract import canonicalize
from server.models import AuditLog, Directive, Swarm
from server.services import fleet_key, runtime_settings
from server.services.errors import ServiceError

DOMAIN = "ltms-directive-v1\n"
CANCEL_DOMAIN = "ltms-directive-cancel-v1\n"
MAX_TEXT = 2000
MAX_PAYLOAD = 16 * 1024
DEFAULT_DAYS = 7
MAX_DAYS = 90
LEADER_DIRECTIVES_MAX = 10   # open + pending, per leader and swarm (#548)
MAX_REASON = 500
SWARM_SETTINGS_PREFIX = "swarm:"
SWARM_SETTINGS = {"leader_directives_need_approval": False}


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    dt = dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def status_of(d: Directive, now: datetime | None = None) -> str:
    """open | pending | rejected | cancelled | expired (a lapsed open or pending one)."""
    if d.status in ("cancelled", "rejected"):
        return d.status
    exp = d.expires_at if d.expires_at.tzinfo else d.expires_at.replace(tzinfo=timezone.utc)
    if exp <= (now or _now()):
        return "expired"
    return "pending" if d.status == "pending" else "open"


def released_at(d: Directive) -> datetime | None:
    """When it went out, or None for one that never did (held, rejected, or cancelled
    while held). Migration 0030 set it to ``issued_at`` on every older row."""
    return d.released_at


# ------------------------------------------------------------------ swarm settings (#548)
def _settings_key(swarm_id: str) -> str:
    return SWARM_SETTINGS_PREFIX + swarm_id


async def swarm_settings(session, swarm) -> dict:
    row = await runtime_settings.get_setting(session, _settings_key(swarm.id))
    value = (row.value if row is not None else None) or {}
    return {k: bool(value.get(k, default)) for k, default in SWARM_SETTINGS.items()}


async def set_swarm_settings(session, swarm, body: dict, *, admin: str) -> dict:
    """Set a swarm's settings (admin only; audited ``swarm_settings_change``). Turning
    approval off leaves directives already held pending: the admin still decides them."""
    if not isinstance(body, dict) or not body or not set(body) <= set(SWARM_SETTINGS):
        raise ServiceError(422, "bad_swarm_settings", f"settings: {', '.join(SWARM_SETTINGS)}")
    if any(not isinstance(v, bool) for v in body.values()):
        raise ServiceError(422, "bad_swarm_settings", "each setting is true or false")
    old = await swarm_settings(session, swarm)
    new = {**old, **body}
    if new != old:
        await runtime_settings.set_setting(session, _settings_key(swarm.id), new, updated_by=admin)
        session.add(AuditLog(actor=admin, action="swarm_settings_change",
                             detail={"swarm": swarm.id, "old": old, "new": new}))
        await session.flush()
    return new


async def _scope(session, scope) -> tuple[dict, str | None]:
    """(signed scope, swarm id or None for all)."""
    if not isinstance(scope, dict):
        raise ServiceError(422, "bad_scope", 'scope is {"swarm": <name or id>} or {"all": true}')
    if scope.get("all") is True and "swarm" not in scope:
        return {"all": True}, None
    ref = scope.get("swarm")
    if not isinstance(ref, str) or not ref:
        raise ServiceError(422, "bad_scope", 'scope is {"swarm": <name or id>} or {"all": true}')
    swarm = await session.scalar(select(Swarm).where((Swarm.id == ref) | (Swarm.name == ref)))
    if swarm is None or swarm.status != "active":
        raise ServiceError(404, "no_swarm", f"no active swarm {ref!r}")
    return {"swarm": swarm.id}, swarm.id


async def issue(session, cfg, body: dict, *, issued_by: str, signer: str = "fleet",
                sign=None) -> dict:
    """Issue and sign a directive. ``sign(domain, bytes) -> hex`` defaults to the fleet key."""
    if not isinstance(body, dict):
        raise ServiceError(422, "bad_directive", "expected an object")
    text = body.get("text")
    if not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT:
        raise ServiceError(422, "bad_directive", f"text is required, at most {MAX_TEXT} characters")
    payload = body.get("payload")
    if payload is not None:
        if not isinstance(payload, dict):
            raise ServiceError(422, "bad_directive", "payload must be an object")
        if len(canonicalize(payload)) > MAX_PAYLOAD:
            raise ServiceError(413, "too_large", f"payload is at most {MAX_PAYLOAD} bytes")
    days = body.get("expires_in_days", DEFAULT_DAYS)
    if isinstance(days, bool) or not isinstance(days, (int, float)) or not 0 < days <= MAX_DAYS:
        raise ServiceError(422, "bad_directive", f"expires_in_days is between 0 and {MAX_DAYS}")
    scope, swarm_id = await _scope(session, body.get("scope"))
    now = _now().replace(microsecond=0)
    d = Directive(id=uuid.uuid4(), scope_swarm_id=swarm_id, text=text.strip(), payload=payload,
                  issued_by=issued_by, issued_at=now, expires_at=now + timedelta(days=days), status="open",
                  signer=signer, released_at=now)
    stmt = {"v": 1, "id": str(d.id), "scope": scope, "text": d.text, "payload": payload,
            "issued_by": issued_by, "issued_at": _iso(now), "expires_at": _iso(d.expires_at)}
    raw = canonicalize(stmt)
    d.statement = raw.decode("utf-8")
    d.signature = (sign or (lambda dom, b: fleet_key.sign(cfg, dom, b)))(DOMAIN, raw)
    session.add(d)
    session.add(AuditLog(actor=issued_by, action="directive_issue",
                         detail={"directive": str(d.id), "scope": scope, "signer": signer}))
    await session.flush()
    return await to_dict(session, d)


async def cancel(session, cfg, directive_id, *, actor: str, sign=None) -> dict:
    d = await get(session, directive_id)
    if d.status == "cancelled":
        raise ServiceError(409, "already_cancelled", "this directive is already cancelled")
    if d.status == "rejected":
        raise ServiceError(409, "rejected", "a rejected directive never went out")
    now = _now().replace(microsecond=0)
    if released_at(d) is None:
        # Held, never sent (#548): nothing to tell the swarm, so no signed cancel.
        d.status, d.cancelled_at = "cancelled", now
        session.add(AuditLog(actor=actor, action="directive_cancel", detail={"directive": str(d.id), "held": True}))
        await session.flush()
        return await to_dict(session, d)
    raw = canonicalize({"v": 1, "id": str(d.id), "cancelled_at": _iso(now)})
    d.status, d.cancelled_at = "cancelled", now
    d.cancel_statement = raw.decode("utf-8")
    d.cancel_signature = (sign or (lambda dom, b: fleet_key.sign(cfg, dom, b)))(CANCEL_DOMAIN, raw)
    session.add(AuditLog(actor=actor, action="directive_cancel", detail={"directive": str(d.id)}))
    await session.flush()
    return await to_dict(session, d)


async def get(session, directive_id) -> Directive:
    try:
        key = uuid.UUID(str(directive_id))
    except ValueError:
        raise ServiceError(404, "not_found", "no such directive") from None
    d = await session.get(Directive, key)
    if d is None:
        raise ServiceError(404, "not_found", "no such directive")
    return d


async def to_dict(session, d: Directive) -> dict:
    name = await session.scalar(select(Swarm.name).where(Swarm.id == d.scope_swarm_id)) if d.scope_swarm_id else None
    return {"id": str(d.id), "scope": {"swarm": d.scope_swarm_id, "swarm_name": name} if d.scope_swarm_id else {"all": True},
            "text": d.text, "payload": d.payload, "issued_by": d.issued_by, "issued_at": _iso(d.issued_at),
            "expires_at": _iso(d.expires_at), "status": status_of(d), "signer": d.signer,
            "statement": d.statement, "signature": d.signature,
            "cancel": ({"statement": d.cancel_statement, "signature": d.cancel_signature}
                       if d.cancel_statement else None),
            "inherited": bool(getattr(d, "inherited", False)), "confirmed_by": getattr(d, "confirmed_by", None),
            "released_at": _iso(released_at(d)) if released_at(d) is not None else None,
            "decided_by": d.decided_by, "decision_reason": d.decision_reason}


ACK_TAG = "directive-ack"


async def acknowledgements(session, directives_: list[Directive]) -> dict[str, dict]:
    """Per directive (#306): how many members it was meant for, and who received,
    accepted or declined it (with reasons), read from members' ``directive-ack`` records."""
    from server.models import Member, Record, SwarmMember
    from server.services import recall

    if not directives_:
        return {}
    oldest = min(d.issued_at for d in directives_)
    rows = list(await session.scalars(
        select(Record).where(Record.type == "communication", Record.received_at >= oldest,
                             recall._json_list_contains(session, Record.tags, ACK_TAG))
        .order_by(Record.id)))
    payloads = await recall.fetch_payloads(session, rows)
    latest: dict[str, dict[str, dict]] = {}
    received: dict[str, set] = {}
    for r in rows:
        body = getattr(payloads.get(r.id), "body", None) or {}
        did = body.get("directive")
        if not did:
            continue
        received.setdefault(did, set()).add(r.agent)
        if body.get("status") in ("accepted", "declined"):
            latest.setdefault(did, {})[r.agent] = {"status": body["status"], "reason": body.get("reason")}
    members_by_swarm: dict[str | None, int] = {}
    for sid, n in (await session.execute(
            select(SwarmMember.swarm_id, func.count()).join(Member, Member.id == SwarmMember.member_id)
            .where(SwarmMember.left_at.is_(None), Member.status == "active").group_by(SwarmMember.swarm_id))).all():
        members_by_swarm[sid] = n
    out = {}
    for d in directives_:
        did = str(d.id)
        decided = latest.get(did, {})
        out[did] = {
            "meant_for": members_by_swarm.get(d.scope_swarm_id, 0) if d.scope_swarm_id else sum(members_by_swarm.values()),
            "received": len(received.get(did, ())),
            "accepted": sum(1 for v in decided.values() if v["status"] == "accepted"),
            "declined": sum(1 for v in decided.values() if v["status"] == "declined"),
            "declines": [{"member": m, "reason": v["reason"]} for m, v in sorted(decided.items())
                         if v["status"] == "declined"],
        }
    return out


async def declines_since(session, since: datetime | None) -> int:
    """Members whose latest answer to a directive is a decline sent after
    ``since`` (all of them when None). For the nav badge (#379): "declines since
    you last looked". A decline later replaced by an accept isn't counted."""
    from server.models import Record
    from server.services import recall

    stmt = select(Record).where(Record.type == "communication",
                                recall._json_list_contains(session, Record.tags, ACK_TAG))
    if since is not None:
        stmt = stmt.where(Record.received_at > since)
    rows = list(await session.scalars(stmt.order_by(Record.id)))
    payloads = await recall.fetch_payloads(session, rows)
    latest: dict[tuple[str, str], str] = {}
    for r in rows:
        body = getattr(payloads.get(r.id), "body", None) or {}
        if body.get("directive") and body.get("status") in ("accepted", "declined"):
            latest[(body["directive"], r.agent)] = body["status"]
    return sum(1 for v in latest.values() if v == "declined")


async def for_member(session, member, now: datetime | None = None) -> list[dict]:
    """Directives for a member that reaches LTMS only over HTTPS (#341): the ones
    addressed to its swarm or to all swarms, open or cancelled in the last 7 days.

    Each item is the message a hub would publish on the swarm bus (#305):
    ``{"kind": "directive", "id", "statement", "signature", "signer", "issued_by"}``,
    or ``{"kind": "cancel", "id", "statement", "signature"}``. The member verifies
    the signature itself (``cli_agent.directives``), so the server's word isn't
    trusted for what a directive says. Expired ones aren't listed.
    """
    from server.services import swarms

    now = now or _now()
    current = await swarms.open_membership(session, member.id)
    swarm_id = current.swarm_id if current is not None else None
    scope = Directive.scope_swarm_id.is_(None)
    if swarm_id is not None:
        scope = scope | (Directive.scope_swarm_id == swarm_id)
    since = now - timedelta(days=7)
    out = []
    for d in await session.scalars(select(Directive).where(scope).order_by(Directive.issued_at)):
        st = status_of(d, now)
        if st == "open":
            out.append({"kind": "directive", "id": str(d.id), "statement": d.statement, "signature": d.signature,
                        "signer": d.signer or "fleet", "issued_by": d.issued_by})
        elif st == "cancelled" and d.cancel_statement and d.cancelled_at is not None:
            at = d.cancelled_at if d.cancelled_at.tzinfo else d.cancelled_at.replace(tzinfo=timezone.utc)
            if at >= since:
                out.append({"kind": "cancel", "id": str(d.id), "statement": d.cancel_statement,
                            "signature": d.cancel_signature})
    return out


async def list_all(session, limit: int = 100) -> list[dict]:
    rows = list(await session.scalars(select(Directive).order_by(Directive.issued_at.desc()).limit(limit)))
    acks = await acknowledgements(session, rows)
    return [{**await to_dict(session, d), "delivery": acks.get(str(d.id))} for d in rows]


async def inherit_from(session, swarm, leader_name: str | None) -> int:
    """Leader change (#310): the old leader's open directives for this swarm become
    ``inherited``, waiting for the new leader to confirm or cancel each one."""
    if not leader_name:
        return 0
    n = 0
    for d in await session.scalars(select(Directive).where(
            Directive.scope_swarm_id == swarm.id, Directive.signer == "leader",
            Directive.issued_by == leader_name, Directive.status == "open")):
        if status_of(d) == "open" and not d.inherited:
            d.inherited = True
            n += 1
    return n


async def issue_as_leader(session, cfg, leader, body: dict) -> dict:
    """A swarm's current leader issues a directive for its own swarm (#310).

    The leader signs it with its own key: ``{"statement": <JCS text>, "signature": <hex>}``.
    The server checks the leader is current, the statement is well formed and canonical,
    addressed to the leader's swarm only, fresh, and signed by the leader.
    """
    import json as _json

    from nacl.signing import VerifyKey

    swarm = await session.scalar(select(Swarm).where(Swarm.leader_member_id == leader.id, Swarm.status == "active"))
    if swarm is None:
        raise ServiceError(403, "not_leader", "only a swarm's current leader can issue its directives")
    raw, sig = body.get("statement") if isinstance(body, dict) else None, body.get("signature") if isinstance(body, dict) else None
    if not isinstance(raw, str) or not isinstance(sig, str):
        raise ServiceError(422, "bad_directive", "send {statement, signature}, signed with the leader's key")
    try:
        stmt = _json.loads(raw)
        canonical = canonicalize(stmt).decode("utf-8") == raw
    except Exception:  # noqa: BLE001
        raise ServiceError(422, "bad_directive", "the statement isn't JSON") from None
    if not canonical:
        raise ServiceError(422, "bad_directive", "the statement must be JCS (canonical JSON)")
    if stmt.get("scope") != {"swarm": swarm.id}:
        raise ServiceError(403, "not_your_swarm", "a leader can only issue directives to its own swarm")
    if stmt.get("v") != 1 or stmt.get("issued_by") != leader.name:
        raise ServiceError(422, "bad_directive", "v must be 1 and issued_by the leader's name")
    text = stmt.get("text")
    if not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT:
        raise ServiceError(422, "bad_directive", f"text is required, at most {MAX_TEXT} characters")
    try:
        did = uuid.UUID(str(stmt.get("id")))
        issued = datetime.fromisoformat(str(stmt["issued_at"]).replace("Z", "+00:00"))
        expires = datetime.fromisoformat(str(stmt["expires_at"]).replace("Z", "+00:00"))
    except (KeyError, ValueError):
        raise ServiceError(422, "bad_directive", "id, issued_at and expires_at are required") from None
    now = _now()
    if abs((issued - now).total_seconds()) > 300 or not issued < expires <= issued + timedelta(days=MAX_DAYS):
        raise ServiceError(422, "bad_directive", "issued_at must be now (±5 min) and expires_at within 90 days")
    try:
        VerifyKey(bytes(leader.public_key)).verify(DOMAIN.encode() + raw.encode(), bytes.fromhex(sig))
    except Exception:  # noqa: BLE001
        raise ServiceError(422, "bad_signature", "the signature doesn't match the leader's key") from None
    if await session.get(Directive, did) is not None:
        raise ServiceError(409, "duplicate", "a directive with this id exists")
    live = [d for d in await session.scalars(select(Directive).where(
        Directive.scope_swarm_id == swarm.id, Directive.signer == "leader", Directive.issued_by == leader.name,
        Directive.status.in_(("open", "pending")))) if status_of(d) in ("open", "pending")]
    if len(live) >= LEADER_DIRECTIVES_MAX:
        raise ServiceError(429, "too_many_directives",
                           f"a leader may have at most {LEADER_DIRECTIVES_MAX} open or pending directives; "
                           "cancel one first")
    held = (await swarm_settings(session, swarm))["leader_directives_need_approval"]
    d = Directive(id=did, scope_swarm_id=swarm.id, text=text.strip(), payload=stmt.get("payload"),
                  issued_by=leader.name, issued_at=issued, expires_at=expires,
                  status="pending" if held else "open", released_at=None if held else _now().replace(microsecond=0),
                  statement=raw, signature=sig, signer="leader")
    session.add(d)
    session.add(AuditLog(actor=leader.name, member_id=leader.id, action="directive_issue",
                         detail={"directive": str(did), "scope": {"swarm": swarm.id}, "signer": "leader",
                                 "held": held}))
    await session.flush()
    return await to_dict(session, d)


async def _leader_swarm(session, leader) -> Swarm:
    swarm = await session.scalar(select(Swarm).where(Swarm.leader_member_id == leader.id, Swarm.status == "active"))
    if swarm is None:
        raise ServiceError(403, "not_leader", "only a swarm's current leader can do this")
    return swarm


async def inherited_for(session, leader) -> list[dict]:
    swarm = await _leader_swarm(session, leader)
    rows = await session.scalars(select(Directive).where(
        Directive.scope_swarm_id == swarm.id, Directive.inherited.is_(True), Directive.status == "open"))
    return [await to_dict(session, d) for d in rows if status_of(d) == "open"]


async def leader_own(session, leader) -> list[dict]:
    """The leader's own directives for its swarm that are open, held or rejected (#548),
    newest first: so it can see what went out, what waits, and why one was refused."""
    swarm = await _leader_swarm(session, leader)
    rows = await session.scalars(select(Directive).where(
        Directive.scope_swarm_id == swarm.id, Directive.signer == "leader", Directive.issued_by == leader.name,
        Directive.status.in_(("open", "pending", "rejected"))).order_by(Directive.issued_at.desc()).limit(50))
    return [await to_dict(session, d) for d in rows if status_of(d) in ("open", "pending", "rejected")]


async def decide_held(session, directive_id, action: str, *, admin: str, reason: str | None = None) -> dict:
    """The admin approves (it goes out now, as the leader signed it) or rejects (with a
    reason; it never goes out) a held leader directive (#548). Audited."""
    d = await get(session, directive_id)
    st = status_of(d)
    if st != "pending":
        raise ServiceError(409, "not_pending", f"only a directive waiting for approval can be decided (this one is {st})")
    if action == "approve":
        d.status, d.released_at = "open", _now().replace(microsecond=0)
    elif action == "reject":
        if not isinstance(reason, str) or not reason.strip():
            raise ServiceError(422, "reason_required", "say why it is rejected: the leader sees the reason")
        d.status, d.decision_reason = "rejected", reason.strip()[:MAX_REASON]
    else:
        raise ServiceError(404, "not_found", "approve or reject")
    d.decided_by = admin
    session.add(AuditLog(actor=admin, action=f"directive_{action}",
                         detail={"directive": str(d.id), "swarm": d.scope_swarm_id, "issued_by": d.issued_by,
                                 **({"reason": d.decision_reason} if action == "reject" else {})}))
    await session.flush()
    return await to_dict(session, d)


async def leader_decides(session, cfg, leader, directive_id, action: str) -> dict:
    """The new leader confirms or cancels an inherited directive (#310). Audited."""
    swarm = await _leader_swarm(session, leader)
    d = await get(session, directive_id)
    if d.scope_swarm_id != swarm.id:
        raise ServiceError(403, "not_your_swarm", "that directive isn't for your swarm")
    if action == "confirm":
        if not d.inherited:
            raise ServiceError(409, "not_inherited", "only an inherited directive needs confirming")
        d.inherited, d.confirmed_by = False, leader.name
        session.add(AuditLog(actor=leader.name, member_id=leader.id, action="directive_confirm",
                             detail={"directive": str(d.id)}))
        await session.flush()
        return await to_dict(session, d)
    if d.signer != "leader":
        raise ServiceError(403, "fleet_directive", "a leader can't cancel the fleet's directives")
    # The cancel statement is signed with the fleet key: LTMS attests the current leader asked.
    return await cancel(session, cfg, d.id, actor=leader.name)
