#!/usr/bin/env python3
"""Check a frames file for the look: python3 tests/frames.py buddy.json

Prints "frames ok: N" and exits 0, or prints each problem on its own line and exits 1.
"""
import json
import re
import sys

FACE_STATES = ("idle", "thinking", "writing", "error", "done")
# part: (most columns, most rows, states that must exist)
PARTS = {
    "big": (20, 9, ("wake", "idle")),
    "phone": (10, 5, ("idle",)),
    "face": (6, 1, FACE_STATES),
}
LEAST_MS = 120  # keeps the animation under about 8 frames a second
MOST_REMARKS = 20
MOST_REMARK_LETTERS = 60


def allowed(char):
    """Only characters that are one column wide in every terminal we support."""
    code = ord(char)
    return (
        0x20 <= code <= 0x7E
        or 0x2500 <= code <= 0x259F  # box drawing and block elements
        or code in (0xB7, 0x2022, 0x2026)
    )


def is_count(value):
    # In Python True counts as the number 1, so it has to be ruled out by name.
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def is_text_list(value):
    return isinstance(value, list) and all(isinstance(item, str) for item in value)


def check_frame(where, frame, cols, rows, palette):
    if not isinstance(frame, dict):
        return [f"{where}: not a frame"]
    problems = []
    ms = frame.get("ms")
    if not isinstance(ms, (int, float)) or isinstance(ms, bool) or ms < LEAST_MS:
        problems.append(f"{where}: ms is {ms!r}, the least is {LEAST_MS}")
    for key in ("rows", "fg", "bg"):
        lines = frame.get(key)
        if not is_text_list(lines):
            problems.append(f"{where}: {key} is missing or not a list of strings")
            continue
        if rows is not None and len(lines) != rows:
            problems.append(f"{where}: {key} has {len(lines)} rows, expected {rows}")
        for number, line in enumerate(lines):
            spot = f"{where} {key}[{number}]"
            if cols is not None and len(line) != cols:
                problems.append(f"{spot}: {len(line)} characters, expected {cols}")
            for char in sorted(set(line)):
                if key == "rows" and not allowed(char):
                    problems.append(f"{spot}: character U+{ord(char):04X} is not allowed")
                if key != "rows" and palette is not None and char not in palette:
                    problems.append(f"{spot}: colour key {char!r} is not in the palette")
    return problems


def check_part(name, part, palette):
    """Return the problems of one part and how many frames it holds."""
    if not isinstance(part, dict):
        return [f"{name}: missing"], 0
    most_cols, most_rows, needed = PARTS[name]
    problems, count = [], 0
    cols = part.get("cols")
    if not is_count(cols) or cols > most_cols:
        problems.append(f"{name}: cols is {cols!r}, it must be 1 to {most_cols}")
    # The face has always one row, so its file does not have to say so.
    rows = part.get("rows", 1 if name == "face" else None)
    if not is_count(rows) or rows > most_rows:
        problems.append(f"{name}: rows is {rows!r}, it must be 1 to {most_rows}")
    cols = cols if is_count(cols) else None
    rows = rows if is_count(rows) else None

    states = part.get("states")
    if not isinstance(states, dict):
        return problems + [f"{name}.states: missing"], 0
    for state in needed:
        if state not in states:
            problems.append(f"{name}.states.{state}: missing")
    for state, frames in states.items():
        if not isinstance(frames, list) or not frames:
            problems.append(f"{name}.states.{state}: has no frames")
            continue
        for number, frame in enumerate(frames):
            where = f"{name}.states.{state}[{number}]"
            problems += check_frame(where, frame, cols, rows, palette)
            count += 1
    return problems, count


def check_palette(palette):
    if not isinstance(palette, dict) or not palette:
        return ["palette: missing"]
    problems = []
    for key, colour in palette.items():
        if len(key) != 1:
            problems.append(f"palette: key {key!r} must be one character")
        if not isinstance(colour, str) or not re.fullmatch(r"#[0-9A-Fa-f]{6}", colour):
            problems.append(f"palette: {key!r} is {colour!r}, expected a colour like #28FF78")
    return problems


def check_remarks(remarks):
    if not isinstance(remarks, list) or not 1 <= len(remarks) <= MOST_REMARKS:
        return [f"remarks: must be a list of 1 to {MOST_REMARKS} lines"]
    problems = []
    for number, remark in enumerate(remarks):
        if not isinstance(remark, str) or not remark.strip():
            problems.append(f"remarks[{number}]: must be a line of text")
            continue
        if len(remark) > MOST_REMARK_LETTERS:
            problems.append(f"remarks[{number}]: {len(remark)} characters, the most is {MOST_REMARK_LETTERS}")
        for char in sorted(set(remark)):
            if not allowed(char):
                problems.append(f"remarks[{number}]: character U+{ord(char):04X} is not allowed")
    return problems


def check(data):
    """Return every problem in the file and the number of frames."""
    if not isinstance(data, dict):
        return ["the file does not hold a frames object"], 0
    problems = check_palette(data.get("palette"))
    # Without a palette every colour key would be reported, which hides the real problem.
    palette = data["palette"] if isinstance(data.get("palette"), dict) else None
    total = 0
    for name in PARTS:
        found, count = check_part(name, data.get(name), palette)
        problems += found
        total += count
    return problems + check_remarks(data.get("remarks")), total


def main():
    if len(sys.argv) != 2:
        print("usage: python3 tests/frames.py FILE")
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
    print(f"frames ok: {total}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
