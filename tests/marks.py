#!/usr/bin/env python3
"""Check a marks file for the Attached section: python3 tests/marks.py agents.json

Prints "marks ok: N" and exits 0, or prints each problem on its own line and exits 1.
"""
import json
import sys

sys.dont_write_bytecode = True  # keeps the repo free of a tests/__pycache__ folder

from frames import check_frame, check_palette

MARKS = ("claude", "codex", "gemini", "you", "agent")
STATES = ("working", "in line", "attached", "done", "error")
# size: (fewest columns, most columns, rows)
SIZES = {"panel": (4, 4, 2), "strip": (1, 2, 1)}
# Not colours of their own: this agent's accent, and the surface behind the mark.
STAND_INS = {"A", "."}


def check_size(where, part, limits, colours):
    """Return the problems of one mark at one size and how many frames it holds."""
    if not isinstance(part, dict):
        return [f"{where}: missing"], 0
    fewest, most, rows = limits
    problems, count = [], 0
    cols = part.get("cols")
    if type(cols) is not int or not fewest <= cols <= most:
        wanted = fewest if fewest == most else f"{fewest} to {most}"
        problems.append(f"{where}: cols is {cols!r}, it must be {wanted}")
        cols = None
    if type(part.get("rows")) is not int or part["rows"] != rows:
        problems.append(f"{where}: rows is {part.get('rows')!r}, it must be {rows}")

    states = part.get("states")
    if not isinstance(states, dict):
        return problems + [f"{where}.states: missing"], 0
    problems += [f"{where}.states.{state}: missing" for state in STATES if state not in states]
    for state, frames in states.items():
        if not isinstance(frames, list) or not frames:
            problems.append(f"{where}.states.{state}: has no frames")
            continue
        for number, frame in enumerate(frames):
            problems += check_frame(f"{where}.states.{state}[{number}]", frame, cols, rows, colours)
        count += len(frames)
    return problems, count


def check(data):
    """Return every problem in the file and the number of frames."""
    if not isinstance(data, dict):
        return ["the file does not hold a marks object"], 0
    problems = check_palette(data.get("palette"))
    # Without a palette every colour key would be reported, which hides the real problem.
    palette = data["palette"] if isinstance(data.get("palette"), dict) else None
    colours = None if palette is None else STAND_INS | set(palette)
    accents = data.get("accents") if isinstance(data.get("accents"), dict) else {}
    marks = data.get("marks") if isinstance(data.get("marks"), dict) else {}
    total = 0
    for name in [*MARKS, *(name for name in marks if name not in MARKS)]:
        accent = accents.get(name)
        if not isinstance(accent, str) or (palette is not None and accent not in palette):
            problems.append(f"accents.{name}: {accent!r} is not in the palette")
        mark = marks.get(name)
        if not isinstance(mark, dict):
            problems.append(f"marks.{name}: missing")
            continue
        for size, limits in SIZES.items():
            found, count = check_size(f"{name}.{size}", mark.get(size), limits, colours)
            problems += found
            total += count
    return problems, total


def main():
    if len(sys.argv) != 2:
        print("usage: python3 tests/marks.py FILE")
        return 1
    try:
        with open(sys.argv[1], encoding="utf-8") as file:
            data = json.load(file)
    except (OSError, ValueError) as error:
        print(f"cannot read {sys.argv[1]}: {error}")
        return 1
    problems, total = check(data)
    if problems:
        print("\n".join(problems))
        return 1
    print(f"marks ok: {total}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
