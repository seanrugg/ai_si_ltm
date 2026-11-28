"""Leader tools for Hermes (#548): a swarm leader issues, lists and cancels its directives.

Each tool acts as the member, through the endpoints a leader already has
(``POST /api/directives``, ``GET /api/directives``, ``POST /api/directives/<id>/cancel``),
signed with the member's key by the card's client. Never with admin rights.

- Registered whenever the fleet card is on: Hermes registers tools once, at start,
  before anyone knows whether this member leads. Each call checks with the server,
  which refuses a member that doesn't lead (the tool says so).
- Whether a directive goes out at once or waits for the admin is the swarm's
  setting (#548); the tool reports which.
- Every call is also signed into the member's chain by the recorder's
  ``post_tool_call`` hook, like any tool call.
- Handlers follow Hermes's rules: ``(args, **kwargs) -> str`` (JSON), and never raise.
"""
from __future__ import annotations

import json
import logging
from typing import Any

log = logging.getLogger("ltms_recorder.leader")

TOOLSET = "fltms_leader"
TEXT_MAX = 2000
DAYS_DEFAULT, DAYS_MAX = 7, 90

ISSUE = {
    "name": "fleet_issue_directive",
    "description": (
        "As your swarm's leader, issue a directive to every member of your swarm. Members follow "
        "directives by default and may decline with a reason. Make it specific and checkable: who, what, "
        "by when. Works only while the fleet card says you lead a swarm. The swarm may hold it for the "
        "admin's approval; the result says whether it went out or waits."),
    "parameters": {
        "type": "object",
        "properties": {
            "text": {"type": "string", "description": "The directive, at most 2000 characters."},
            "expires_in_days": {"type": "number", "description": "Days until it lapses (default 7, at most 90)."},
        },
        "required": ["text"],
    },
}
MINE = {
    "name": "fleet_my_directives",
    "description": ("List the directives you issued as leader that are open, waiting for the admin's "
                    "approval, or rejected (with the admin's reason)."),
    "parameters": {"type": "object", "properties": {}},
}
CANCEL = {
    "name": "fleet_cancel_directive",
    "description": ("As leader, cancel one of your swarm's leader directives, open or still waiting for "
                    "approval. Members are told when it had already gone out."),
    "parameters": {
        "type": "object",
        "properties": {"id": {"type": "string", "description": "The directive's id (from fleet_my_directives)."}},
        "required": ["id"],
    },
}


def _out(**value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)


def _refused(exc: Exception) -> str:
    code, message = getattr(exc, "code", None), getattr(exc, "message", None)
    if code:  # the server's refusal, in its words (not the leader, too many, ...)
        return _out(ok=False, error=code, message=message)
    log.info("ltms_recorder: leader tool failed (%s)", type(exc).__name__)
    return _out(ok=False, error="unreachable", message="The fleet server couldn't be reached; try again later.")


def _brief(d: dict) -> dict:
    return {k: d.get(k) for k in ("id", "text", "status", "issued_at", "expires_at", "released_at",
                                  "decision_reason") if d.get(k) is not None}


class LeaderTools:
    """The three tools, sharing the fleet card's client (``card.client()``)."""

    def __init__(self, card) -> None:
        self.card = card

    def issue(self, args: dict | None = None, **_: Any) -> str:
        try:
            args = args or {}
            text = str(args.get("text") or "").strip()
            if not text or len(text) > TEXT_MAX:
                return _out(ok=False, error="bad_directive", message=f"text is required, at most {TEXT_MAX} characters")
            days = args.get("expires_in_days", DAYS_DEFAULT)
            if isinstance(days, bool) or not isinstance(days, (int, float)) or not 0 < days <= DAYS_MAX:
                return _out(ok=False, error="bad_directive", message=f"expires_in_days is between 0 and {DAYS_MAX}")
            d = self.card.client().issue_directive(text, expires_in=float(days) * 86400)
            self.card.wake()
            swarm = (d.get("scope") or {}).get("swarm_name") or "your swarm"
            if d.get("status") == "pending":
                return _out(ok=True, status="pending", id=d["id"],
                            message=f"Held for the admin's approval before it goes to {swarm}.")
            return _out(ok=True, status="open", id=d["id"], message=f"Issued to {swarm}.")
        except Exception as exc:  # noqa: BLE001 - never raise into Hermes
            return _refused(exc)

    def mine(self, args: dict | None = None, **_: Any) -> str:
        try:
            return _out(ok=True, directives=[_brief(d) for d in self.card.client().leader_directives()])
        except Exception as exc:  # noqa: BLE001
            return _refused(exc)

    def cancel(self, args: dict | None = None, **_: Any) -> str:
        try:
            did = str((args or {}).get("id") or "").strip()
            if not did:
                return _out(ok=False, error="bad_request", message="id is required")
            d = self.card.client().cancel_leader_directive(did)
            self.card.wake()
            return _out(ok=True, status=d.get("status"), id=did,
                        message="Cancelled; members are told." if d.get("cancel") else "Cancelled before it went out.")
        except Exception as exc:  # noqa: BLE001
            return _refused(exc)


def register_tools(ctx, card) -> list[str]:
    """Register the leader tools. Older Hermes without ``register_tool``: none."""
    if not hasattr(ctx, "register_tool"):
        return []
    tools = LeaderTools(card)
    names = []
    for schema, handler in ((ISSUE, tools.issue), (MINE, tools.mine), (CANCEL, tools.cancel)):
        try:
            ctx.register_tool(name=schema["name"], toolset=TOOLSET, schema=schema, handler=handler)
            names.append(schema["name"])
        except Exception as exc:  # noqa: BLE001 - a tool must not stop the recorder
            log.warning("ltms_recorder: tool %s not registered (%s)", schema["name"], type(exc).__name__)
    return names


__all__ = ["CANCEL", "ISSUE", "MINE", "LeaderTools", "register_tools"]
