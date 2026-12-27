#!/usr/bin/env python3
"""Verify the fixed-width agent badges used in both terminal layouts."""
import json
import re
import sys
from pathlib import Path


def check(data):
    if not isinstance(data, dict):
        raise ValueError("expected a table of agent badges")
    required = {"claude", "codex", "gemini", "you", "agent"}
    if required - data.keys():
        raise ValueError(f"missing badges for {sorted(required - data.keys())}")
    seen = set()
    for name, mark in data.items():
        if not isinstance(mark, dict):
            raise ValueError(f"{name} needs a symbol and a colour")
        symbol = mark.get("symbol")
        if not isinstance(symbol, str) or not re.fullmatch(r"[ -~]{2}", symbol):
            raise ValueError(f"{name} needs exactly two printable ASCII characters")
        if not symbol.strip() or symbol.strip() in seen:
            raise ValueError(f"{name} needs a distinct, visible symbol")
        seen.add(symbol.strip())
        color = mark.get("color")
        if not isinstance(color, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
            raise ValueError(f"{name} needs a six-digit hex colour")


if __name__ == "__main__":
    try:
        marks = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
        check(marks)
    except (IndexError, OSError, ValueError) as exc:
        sys.exit(f"Bad agent badges: {exc}")
    print(f"marks ok: {len(marks)}")
