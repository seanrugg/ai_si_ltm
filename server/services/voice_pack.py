"""Dashboard voice pack (#511).

A deployment may add lines to a dashboard theme's voice from a JSON file
(``LTMS_VOICE_PACK``)::

    {"villain": {"page.health": "A line", "loading": ["more", "lines"]}}

The generic product ships only its own original lines; a pack is how one
deployment adds its own. The file is read on each request (it is small), so an
edit shows up on the next dashboard load without a restart.

A missing, unreadable or malformed pack never breaks the dashboard: the answer
is ``{"pack": null, "error": "<why>"}`` and the themes keep their built-in lines.
"""
from __future__ import annotations

import json
import logging
import re
from pathlib import Path

log = logging.getLogger(__name__)

MAX_BYTES = 64 * 1024
MAX_LINE = 160
MAX_POOL = 50
_NAME = re.compile(r"^[a-z][a-z0-9_.-]{0,63}$")


def _clean_lines(value) -> str | list[str] | None:
    """A line, or a list of lines; None when the value has no usable line."""
    def ok(line) -> bool:
        return isinstance(line, str) and 0 < len(line.strip()) <= MAX_LINE

    if isinstance(value, str):
        return value.strip() if ok(value) else None
    if isinstance(value, list):
        lines = [v.strip() for v in value if ok(v)][:MAX_POOL]
        return lines or None
    return None


def validate(data) -> dict:
    """The usable part of a parsed pack. Raises TypeError or ValueError if nothing in it is usable."""
    if not isinstance(data, dict):
        raise TypeError("a voice pack is a JSON object of themes")
    pack: dict[str, dict] = {}
    for theme, voice in data.items():
        if not (isinstance(theme, str) and _NAME.match(theme) and isinstance(voice, dict)):
            continue
        lines = {}
        for key, value in voice.items():
            if isinstance(key, str) and _NAME.match(key):
                cleaned = _clean_lines(value)
                if cleaned is not None:
                    lines[key] = cleaned
        if lines:
            pack[theme] = lines
    if not pack:
        raise ValueError("the voice pack has no usable lines")
    return pack


def load(path: str | None) -> dict:
    """{"pack": {...} | None, "error": str | None}."""
    if not path:
        return {"pack": None, "error": None}
    try:
        p = Path(path)
        if p.stat().st_size > MAX_BYTES:
            raise ValueError(f"the voice pack is larger than {MAX_BYTES // 1024} KB")
        pack = validate(json.loads(p.read_text(encoding="utf-8")))
    except (OSError, TypeError, ValueError) as exc:  # JSONDecodeError is a ValueError
        reason = "the voice pack file can't be read" if isinstance(exc, OSError) else str(exc)
        if isinstance(exc, json.JSONDecodeError):
            reason = "the voice pack is not valid JSON"
        log.warning("voice pack %s ignored: %s", path, exc)
        return {"pack": None, "error": reason}
    return {"pack": pack, "error": None}
