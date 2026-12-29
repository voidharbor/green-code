#!/usr/bin/env python3
"""The typing area of the look, seen on the real engine in a terminal of its own.

The look takes the engine's typing box apart and draws a cable around its text field. That
leans on how this version of the engine builds the box, so these checks start the real full
screen and read what it paints. The settings menu is measured here too: it has to cover the
engine's frame for dialogs to the row. So is the one screen for model, window and effort, which
reaches into the engine for the model in use. A stand-in model server answers, so nothing leaves
the computer.
Needs OpenCode 1.18.34 and node, and skips itself with exit 0 without them.
"""
import fcntl
import json
import os
import pty
import re
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
VERSION = "1.18.34"
CABLE = "╰──"
EXAMPLE = "What should we work on?"

passed = failed = 0


def check(name, good, detail=""):
    global passed, failed
    if good:
        passed += 1
        print(f"ok      {name}", flush=True)
    else:
        failed += 1
        print(f"FAILED  {name}{': ' + str(detail)[:3000] if detail != '' else ''}", flush=True)


class Model:
    """Holds every chat request until it is let go, then answers with one short sentence."""

    def __init__(self):
        self.go = threading.Event()
        self.asked = threading.Event()
        # More than none: the answer is that many words, a hundred a second, and says so in its count.
        self.words = 0
        # How fast the last such answer really went out, in words a second.
        self.rate = 0
        model = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))))
                # The chat itself, not the request for its title.
                if body.get("tools"):
                    model.asked.set()
                    model.go.wait(60)
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                words = model.words if body.get("tools") else 0
                pieces = [({"role": "assistant", "content": "word "}, None)] * words or [({"role": "assistant", "content": "STUB DONE"}, None)]
                usage = {"prompt_tokens": 5000, "completion_tokens": words, "total_tokens": 5000 + words} if words else \
                    {"prompt_tokens": 10, "completion_tokens": 2, "total_tokens": 12}
                began = time.monotonic()
                for delta, finish in (*pieces, ({}, "stop")):
                    if finish and words:
                        model.rate = words / (time.monotonic() - began)
                    self.wfile.write(b"data: " + json.dumps({
                        "id": "x", "object": "chat.completion.chunk", "created": 1, "model": body["model"],
                        "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
                        "usage": usage,
                    }).encode() + b"\n\n")
                    if words:
                        self.wfile.flush()
                        time.sleep(0.01)
                self.wfile.write(b"data: [DONE]\n\n")

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.address = f"http://127.0.0.1:{self.server.server_address[1]}/v1"


class Screen:
    """The full screen in a terminal of its own."""

    ROWS, COLUMNS = 40, 120
    # The engine paints with places and signs: go to a place, a sequence without a sign, or one sign.
    PAINT = re.compile(r"\x1b\[(\d+);(\d+)H|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[\]P_][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b.|(.)", re.DOTALL)

    def __init__(self, folder, env, saved, rows=None, columns=None):
        self.ROWS, self.COLUMNS = rows or self.ROWS, columns or self.COLUMNS
        self.painted = b""
        kept = folder / "state/opencode/kv.json"
        kept.parent.mkdir(exist_ok=True)
        kept.write_text(json.dumps(saved))
        self.terminal, inside = pty.openpty()
        fcntl.ioctl(inside, termios.TIOCSWINSZ, struct.pack("HHHH", self.ROWS, self.COLUMNS, 0, 0))

        def own_terminal():
            os.setsid()
            fcntl.ioctl(0, termios.TIOCSCTTY, 0)

        self.engine = subprocess.Popen(["opencode"], cwd=folder / "project", env=env, stdin=inside, stdout=inside,
                                       stderr=inside, preexec_fn=own_terminal)
        os.close(inside)
        threading.Thread(target=self.read, daemon=True).start()

    def read(self):
        try:
            while part := os.read(self.terminal, 65536):
                self.painted += part
        except OSError:
            pass

    def shown(self):
        rows = [[" "] * self.COLUMNS for _ in range(self.ROWS)]
        row = column = 0
        for down, right, sign in self.PAINT.findall(self.painted.decode(errors="replace")):
            if down:
                row, column = int(down) - 1, int(right) - 1
            elif sign.isprintable() and sign:
                if row < self.ROWS and column < self.COLUMNS:
                    rows[row][column] = sign
                column += 1
        return "\n".join("".join(line).rstrip() for line in rows)

    def row_with(self, text):
        return next((line for line in self.shown().splitlines() if text in line), "")

    def wait_for(self, text, seconds=40):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if text in self.shown():
                time.sleep(0.5)
                return True
            time.sleep(0.2)
        return False

    def gone_within(self, text, seconds=20):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if text not in self.shown():
                return True
            time.sleep(0.2)
        return False

    def ended_within(self, seconds):
        try:
            self.engine.wait(seconds)
        except subprocess.TimeoutExpired:
            return False
        return True

    def after_screen(self):
        """What is left in the terminal once the full screen is gone, without its colours."""
        text = self.painted.decode(errors="replace")
        at = text.rfind("\x1b[?1049l")
        return re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b[\]P_][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b.", "", text[at:]) if at >= 0 else ""

    def type(self, text):
        # Key by key: what arrives in one piece is taken for pasted text.
        for key in text.encode():
            os.write(self.terminal, bytes([key]))
            time.sleep(0.05)
        time.sleep(1)

    def stop(self):
        self.engine.terminate()
        try:
            self.engine.wait(10)
        except subprocess.TimeoutExpired:
            self.engine.send_signal(signal.SIGKILL)
            self.engine.wait()
        os.close(self.terminal)


def whole(screen):
    """The cable is right under the row of the words, and nothing of the engine's box is around them."""
    rows = screen.shown().splitlines()
    at = next((index for index, row in enumerate(rows) if "╮" in row), -1)
    # The thick cells are the signal of a running answer.
    return at >= 0 and re.search(r"▝▘  ▝▘ ╰[─━]+$", rows[at + 1]) is not None and "┃" not in rows[at] and "╹" not in rows[at + 1]


def cable(folder, env, model):
    screen = Screen(folder, env, {})
    try:
        check("the cable is drawn", screen.wait_for(CABLE), screen.shown())
        shown = screen.shown()
        run = screen.row_with(CABLE)
        check("it leaves the mascot's feet and runs on, with nothing at its end", re.search(r"▝▘  ▝▘ ╰─+$", run), run)
        check("the engine's bar and its own words around the example are gone", "┃" not in shown and "Ask anything" not in shown, shown)
        first = screen.row_with("╮")
        check("the mascot's face is on the row of the words", re.search(r"▐╡.{4}╞█╮ +" + re.escape(EXAMPLE), first), first)
        status = screen.row_with("Build")
        check("the row under the cable names the agent, the model and where it runs", re.search(r"Build .*Stub · Stand-in", status), status)
        check("and it is there once", shown.count("Stand-in") == 2 and shown.count("Build") == 1, shown)
        keys = screen.row_with("commands")
        check("the keys are under it, the agents on the left", re.search(r"tab agents +ctrl\+p commands", keys), keys)

        # The engine gives its bar a new colour with each of these, which once brought the bar back.
        os.write(screen.terminal, b"\t")
        check("the key for the agents picks the next one", screen.wait_for("Plan"), screen.shown())
        check("and the typing area stays whole", whole(screen), screen.shown())
        os.write(screen.terminal, b"\t")
        check("and back", screen.wait_for("Build") and "Plan" not in screen.shown() and whole(screen), screen.shown())
        screen.type("!")
        check("an exclamation mark starts a command for the shell", screen.wait_for("exit shell mode"), screen.shown())
        status = screen.row_with("Shell")
        check("the row names it and keeps the model", re.search(r"Shell .*Stub · Stand-in", status), status)
        check("and the typing area stays whole", whole(screen) and "A command for the shell" in screen.row_with("╮"), screen.shown())
        os.write(screen.terminal, b"\x1b")
        check("escape leaves it", screen.wait_for("tab agents") and whole(screen), screen.shown())

        screen.type("/themes")
        os.write(screen.terminal, b"\r")
        check("the list of themes opens", screen.wait_for("Themes"), screen.shown())
        screen.type("stand")
        shown = screen.shown()
        check("the engine's own theme is in it as standard", screen.row_with("standard").strip().endswith("standard"), shown)
        check("and the engine's name is not in the list", "opencode" not in shown.lower(), shown)
        os.write(screen.terminal, b"\x1b")
        check("escape closes the list and the typing area is whole", screen.gone_within("Themes") and whole(screen), screen.shown())

        screen.type("hello cable")
        first = screen.row_with("╮")
        check("what is typed lands beside the mascot", "hello cable" in first and EXAMPLE not in screen.shown(), first)

        os.write(screen.terminal, b"\r")
        check("the model is asked", model.asked.wait(30), screen.shown())
        check("a running answer shows the key that stops it", screen.wait_for("esc interrupt"), screen.shown())
        keys = screen.row_with("esc interrupt")
        check("on the left, with the commands on the right", re.search(r"esc interrupt .*ctrl\+p commands", keys), keys)
        end = time.monotonic() + 10
        signal_seen = False
        while time.monotonic() < end and not signal_seen:
            signal_seen = "━━" in screen.row_with(CABLE)
            time.sleep(0.1)
        check("and a signal runs along the cable", signal_seen, screen.row_with(CABLE))
        shown = screen.shown()
        check("the chat has the cable too and no bar under it", "┃" not in shown.split("▗▄▄▄▄▖")[-1] and whole(screen), shown)
        model.go.set()
        check("the answer arrives", screen.wait_for("STUB DONE"), screen.shown())
        check("and the key that stops it goes away", screen.gone_within("esc interrupt"), screen.shown())
        time.sleep(1)
        run = screen.row_with(CABLE)
        check("and the signal with it", re.search(r"╰─+$", run) and whole(screen), screen.shown())

        screen.type("/exit")
        os.write(screen.terminal, b"\r")
        check("the command to leave ends the program", screen.ended_within(20), screen.shown())
        time.sleep(0.5)
        said = screen.after_screen()
        check("its goodbye names this product's command for the chat", re.search(r"Continue +green-code -s ses_\w+", said), repr(said))
        check("and neither the engine's name nor its big letters", "opencode" not in said.lower() and "█" not in said and "▀" not in said, repr(said))
    finally:
        model.go.set()
        screen.stop()


def classic(folder, env):
    screen = Screen(folder, env, {"green_code_typing": "stock"})
    try:
        check("classic: the engine's own box is back", screen.wait_for("Ask anything"), screen.shown())
        shown = screen.shown()
        check("classic: with its bar and without the cable", "┃" in shown and "╰" not in shown, shown)
        status = screen.row_with("Build")
        check("classic: the face is at the right end of its row", re.search(r"Build .*Stub.*╡.{4}╞", status), status)
        screen.type("hello box")
        check("classic: typing works", "hello box" in screen.shown(), screen.shown())
    finally:
        screen.stop()


def no_face(folder, env):
    screen = Screen(folder, env, {"green_code_face": False})
    try:
        check("without the face: the cable is drawn", screen.wait_for(CABLE), screen.shown())
        shown = screen.shown()
        first = screen.row_with("╮")
        check("without the face: it starts at a socket", re.search(r" █╮ +" + re.escape(EXAMPLE), first) and "╡" not in first, first)
        check("without the face: no small mascot", "▗▄▄▄▄▖" not in shown and "▝▘  ▝▘" not in shown, shown)
        run = screen.row_with(CABLE)
        check("without the face: the cable runs on the same way", re.search(r" ╰─+$", run), run)
    finally:
        screen.stop()


def tight(folder, env):
    """Agent and model keep apart when the two just fill the row under the cable."""
    config = json.loads((folder / "opencode.json").read_text())
    config["provider"]["standin"]["name"] = "Stand-in with a long name"
    (folder / "opencode-tight.json").write_text(json.dumps(config))
    # "Build" and "Stub · Stand-in with a long name" are 37 cells, and the row loses 6 at its sides:
    # at 43 columns the two fill it to the last cell and once stood there as one word.
    for columns in (43, 44, 45):
        screen = Screen(folder, {**env, "OPENCODE_CONFIG": str(folder / "opencode-tight.json")}, {}, columns=columns)
        try:
            screen.wait_for(CABLE)
            screen.wait_for("Build", 10)
            shown = screen.shown()
            status = screen.row_with("Build")
            apart = "Stub" not in status or re.search(r"Build {2,}Stub", status)
            check(f"{columns} columns: the agent and the model keep apart", apart, shown)
            check(f"{columns} columns: and the model's row is whole", "Stub · Stand-in with a long name" in shown, shown)
        finally:
            screen.stop()


def menu(folder, env):
    """The settings menu covers the screen from its first row to its last."""
    (folder / "tui-menu.json").write_text(json.dumps({
        "$schema": "https://opencode.ai/tui.json", "theme": "phosphor",
        "plugin": [str(REPO / "green-look.tsx"), str(REPO / "green-config.tsx")],
        "plugin_enabled": {"internal:home-tips": False},
    }))
    # A quarter of 38 rows ends on half a row, which once put the menu one row down and its keys off the screen.
    for rows in (38, 40):
        screen = Screen(folder, {**env, "OPENCODE_TUI_CONFIG": str(folder / "tui-menu.json")}, {}, rows=rows)
        try:
            screen.wait_for(CABLE)
            screen.type("/config")
            screen.type("\r")
            check(f"{rows} rows: the settings menu opens", screen.wait_for("Search settings"), screen.shown())
            os.write(screen.terminal, b"\x1b[B")
            screen.wait_for("enter to change", 10)
            lines = screen.shown().splitlines()
            check(f"{rows} rows: it starts on the first row", "▔" in lines[0], screen.shown())
            check(f"{rows} rows: and its keys are on the last", "enter to change" in lines[-1], screen.shown())
        finally:
            screen.stop()


KEYS = {"up": b"\x1b[A", "down": b"\x1b[B", "right": b"\x1b[C", "left": b"\x1b[D", "tab": b"\t", "enter": b"\r", "esc": b"\x1b",
        "end": b"\x1b[F", "home": b"\x1b[H"}


def press(screen, name, times=1):
    # In one piece each: the engine takes the first sign of an arrow alone for the escape key.
    for _ in range(times):
        os.write(screen.terminal, KEYS[name])
        time.sleep(0.4)


def command(screen, word):
    screen.type(word)
    press(screen, "enter")


def boxed(screen, title):
    """What the picker's box shows, without the screen around it: from its title to its keys."""
    rows = screen.shown().splitlines()
    top = next((at for at, row in enumerate(rows) if title in row), None)
    if top is None:
        return ""
    end = next((at for at in range(len(rows) - 1, top, -1) if re.search(r"enter to use|one moment", rows[at])), len(rows) - 1)
    left = max(0, rows[top].find(title) - 2)
    return "\n".join(row[left:left + 88].rstrip() for row in rows[top:end + 1])


def settled(screen):
    """The start screen is drawn and done with starting. On a busy computer keys typed before that are lost."""
    screen.wait_for(CABLE)
    screen.gone_within("startup", 30)
    time.sleep(0.5)


def pick(folder, env):
    """Model, window and effort on one screen, and the old lists beside it."""
    title = "Model, window and effort"
    efforts = {"low": {"reasoningEffort": "none"}, "medium": {"reasoningEffort": "minimal"}, "high": {"reasoningEffort": "low"},
               "xhigh": {"reasoningEffort": "high"}, "max": {}, "ultracode": {}}
    levels = r"low +medium +high +xhigh"
    config = json.loads((folder / "opencode.json").read_text())
    address = config["provider"]["standin"]["options"]["baseURL"]

    def entry(name, context, **more):
        return {"name": name, "tool_call": True, "limit": {"context": context, "output": 8192}, **more}

    # One name is longer than its column: a paid service has names that differ only at the end.
    crowd = {f"crowd-{number}": entry(f"crowd-{number}", 131072) for number in range(1, 41)}
    long_name = "crowd-38 with a name longer than the column"
    crowd["crowd-38"]["name"] = long_name

    # Named like green-code's own provider, or every pick would bring the word about a hosted model.
    (folder / "opencode-pick.json").write_text(json.dumps({
        "$schema": "https://opencode.ai/config.json", "enabled_providers": ["deepthought", "elsewhere", "crowd"], "model": "deepthought/qwen4-2bit",
        "small_model": "deepthought/qwen4-2bit", "share": "disabled", "autoupdate": False,
        "provider": {"deepthought": {
            "name": "Stand-in", "npm": "@ai-sdk/openai-compatible", "options": {"baseURL": address, "apiKey": "none"},
            "models": {
                "qwen4-2bit": entry("qwen4-2bit", 131072, variants=efforts),
                "ornith-2bit": entry("ornith-2bit", 65536, variants=efforts),
                "bare": entry("bare", 32768),
                # A model the notes file says something about: no level changes anything on it.
                "nemotron-bolt": entry("nemotron-bolt", 65536, variants=efforts),
                "qwen4-2bit-64k": entry("qwen4-2bit 64k", 65536, id="qwen4-2bit", variants=efforts),
            },
        }, "elsewhere": {
            # A place that is not green-code's own: its models leave the computer and are paid.
            "name": "Far Away", "npm": "@ai-sdk/openai-compatible", "options": {"baseURL": address, "apiKey": "none"},
            "models": {"far": entry("far", 200000)},
        }, "crowd": {
            # A service with a long list, of the kind that once filled a whole screen.
            "name": "Crowd", "npm": "@ai-sdk/openai-compatible", "options": {"baseURL": address, "apiKey": "none"},
            "models": crowd,
        }},
    }))
    (folder / "tui-pick.json").write_text(json.dumps({
        "$schema": "https://opencode.ai/tui.json", "theme": "phosphor",
        "plugin": [str(REPO / name) for name in ("green-look.tsx", "green-config.tsx", "green-context.tsx")],
        "plugin_enabled": {"internal:home-tips": False},
    }))
    notes = json.loads((REPO / "model-notes.json").read_text())
    saved = folder / "config/green-code/context"
    saved.unlink(missing_ok=True)
    own = {**env, "OPENCODE_CONFIG": str(folder / "opencode-pick.json"), "OPENCODE_TUI_CONFIG": str(folder / "tui-pick.json"),
           "GREEN_CODE_HELPERS": "claude"}
    screen = Screen(folder, own, {})
    try:
        settled(screen)
        command(screen, "/models")
        check("pick: the word for the model list opens the one screen", screen.wait_for(title), screen.shown())
        shown = boxed(screen, title)
        first = screen.row_with("❯ ● qwen4-2bit")
        check("pick: the model green-code starts on is first, in use and starred", re.search(r"❯ ● qwen4-2bit +★ ", first), shown)
        title_row = screen.row_with(title)
        check("pick: the screen is a box in the middle, not the whole screen",
              "▔" not in shown and len(title_row) - len(title_row.lstrip()) >= 10 and "● in use  ★ recommended" in title_row, shown)
        check("pick: with what it is for", notes["qwen4-2bit"]["note"] in first, first)
        check("pick: a window is no row of the list", not re.search(r"qwen4-2bit 64k|qwen4-2bit-64k", shown), shown)
        check("pick: a model without a note shows its window", re.search(r"bare +32K window", shown), shown)
        rows = shown.splitlines()
        near, far = (next((at for at, row in enumerate(rows) if row.strip() == head), -1)
                     for head in ("Stand-in · on your sign-in server, free", "Far Away · paid, the chat is sent there"))
        check("pick: green-code's own models are a section that says where they run", near >= 0 and "qwen4-2bit" in rows[near + 1], shown)
        check("pick: another place's models are a section after it, named as paid and sent there",
              far > near >= 0 and re.search(r"far +200K window", rows[far + 1]), shown)
        check("pick: before any pick there are no recent models", "Recent" not in shown, shown)
        crowd = next((at for at, row in enumerate(rows) if row.strip() == "Crowd · paid, the chat is sent there"), -1)
        check("pick: a paid place with many models lists them, and the list says that there are more below",
              crowd >= 0 and re.search(r"crowd-1 +128K window", rows[crowd + 1]) and re.search(r"↓ \d+ more", shown)
              and "crowd-40" not in shown, shown)
        check("pick: the two rows of choices are under the list all the same",
              re.search(r"↓ \d+ more\n\n *Window ", shown), shown)
        press(screen, "end")
        shown = boxed(screen, title)
        check("pick: the end key goes to the last model, and the list moves with the pointer",
              re.search(r"❯ +crowd-40 +128K window", shown) and re.search(r"↑ \d+ more", shown) and not re.search(r"↓ \d+ more", shown), shown)
        check("pick: a long name is whole when its row has the room", re.search(long_name + r" +128K window", shown), shown)
        check("pick: and the choices have not moved away", re.search(r"crowd-40 .*\n\n *Window +\[★ 128K\]", shown), shown)
        press(screen, "home")
        shown = boxed(screen, title)
        check("pick: the home key goes back to the first", re.search(r"❯ ● qwen4-2bit +★ ", shown), shown)
        check("pick: the window row has both windows, the model's own picked and starred", re.search(r"Window +64K +\[★ 128K\]", shown), shown)
        check("pick: the effort row has the levels, the default picked and starred", re.search(rf"Effort +{levels} +\[★ max\] +ultracode", shown), shown)
        check("pick: and under it what the picked level means", re.search(r"Effort .*\n +The default, used in every test", shown), shown)

        press(screen, "down")
        shown = boxed(screen, title)
        check("pick: another model brings its own window", re.search(r"❯ +ornith-2bit", shown) and re.search(r"Window +\[★ 64K\]", shown), shown)
        check("pick: and the row under it says how large it is", re.search(r"Window +\[★ 64K\]\n +65,536 tokens", shown), shown)
        press(screen, "enter")
        check("pick: enter closes the screen", screen.gone_within(title), screen.shown())
        check("pick: and says what is in use", screen.wait_for("ornith-2bit · 64K · max.", 10), screen.shown())
        status = screen.row_with("Build")
        check("pick: the typing area shows the model and the effort", re.search(r"Build · max +ornith-2bit · Stand-in", status), status)

        # The engine registers its own commands again after a pick. Its list once came back here.
        command(screen, "/models")
        check("pick: the screen opens again after a pick", screen.wait_for(title) and "Select model" not in screen.shown(), screen.shown())
        check("pick: the pointer is on the model in use", re.search(r"❯ ● ornith-2bit", screen.shown()), screen.shown())
        rows = boxed(screen, title).splitlines()
        recent = next((at for at, row in enumerate(rows) if row.strip() == "Recent"), -1)
        check("pick: the model used last is first, under its own heading, and its line says where it runs",
              recent >= 0 and re.search(r"❯ ● ornith-2bit +Stand-in$", rows[recent + 1])
              and recent < next(at for at, row in enumerate(rows) if "on your sign-in server, free" in row), screen.shown())
        press(screen, "down")
        press(screen, "left")
        # From max the levels go on to ultracode and then round to low.
        press(screen, "tab", 2)
        shown = boxed(screen, title)
        check("pick: left and right change the window", re.search(r"Window +\[64K\] +★ 128K", shown), shown)
        check("pick: tab changes the effort", re.search(r"Effort +\[low\] +medium +high +xhigh +★ max +ultracode", shown), shown)
        press(screen, "enter")
        # The message is as wide as its box allows, so its second sentence may go on in the next row.
        check("pick: all three are taken at once", screen.wait_for("qwen4-2bit · 64K · low.", 10) and "New chats start" in screen.shown(), screen.shown())
        status = screen.row_with("Build")
        check("pick: the chat runs in that window with that effort", re.search(r"Build · low +qwen4-2bit 64k · Stand-in", status), status)
        check("pick: the window is kept for new chats, the way /context keeps it",
              saved.exists() and saved.read_text() == "64k\n", saved.read_text() if saved.exists() else "no file")

        command(screen, "/models")
        screen.wait_for(title)
        check("pick: the window in use is the one picked", re.search(r"Window +\[64K\] +★ 128K", screen.shown()), screen.shown())
        screen.type("orn")
        shown = boxed(screen, title)
        check("pick: typing narrows the list", "ornith-2bit" in shown and "bare" not in shown and "qwen4-2bit" not in shown, shown)
        check("pick: a model that is searched for is found once, under its place", "Recent" not in shown and "on your sign-in server, free" in shown, shown)
        press(screen, "esc")
        check("pick: escape clears what was typed", "bare" in screen.shown() and title in screen.shown(), screen.shown())
        screen.type("far")
        shown = boxed(screen, title)
        check("pick: the search finds a model of another place, under that place",
              re.search(r"❯ +far +200K window", shown) and "paid, the chat is sent there" in shown and "sign-in server" not in shown, shown)
        check("pick: and the window row says that the chat is sent there and paid there",
              "the chat is sent to Far Away and paid there" in shown, shown)
        press(screen, "esc")
        screen.type("crowd-37")
        shown = boxed(screen, title)
        check("pick: a model far down the list is found by typing its name",
              re.search(r"❯ +crowd-37 +128K window", shown) and "crowd-1 " not in shown, shown)
        press(screen, "esc")
        screen.type("nemotron")
        shown = boxed(screen, title)
        check("pick: a model on which no level changes anything says so under the levels",
              re.search(r"Effort .*\n +This model does not think: the effort changes nothing on it\.", shown), shown)
        press(screen, "esc")
        screen.type("orn")
        press(screen, "esc")
        # Ultracode together with another model: the guard once took it for an effort the model remembered.
        check("pick: the pointer stays on the model that was found", re.search(r"❯ +ornith-2bit", screen.shown()), screen.shown())
        press(screen, "tab")
        check("pick: ultracode is shown for the other model", re.search(rf"Effort +{levels} +★ max +\[ultracode\]", screen.shown()), screen.shown())
        press(screen, "enter")
        check("pick: ultracode picked with another model says that it is on", screen.wait_for("ultracode is on", 10), screen.shown())
        time.sleep(3)
        status = screen.row_with("Build")
        check("pick: and it stays on", re.search(r"Build · ultracode.*ornith-2bit", status), status)

        command(screen, "/modellist")
        check("pick: the plain list is one command away", screen.wait_for("Select model", 10), screen.shown())
        press(screen, "esc")
        screen.gone_within("Select model")
        command(screen, "/models")
        check("pick: and the one screen is back after it", screen.wait_for(title), screen.shown())
        press(screen, "esc")
        screen.gone_within(title)
        command(screen, "/themes")
        check("pick: the theme list is still green-code's after a pick", screen.wait_for("standard", 10) and "opencode" not in screen.shown(), screen.shown())
        press(screen, "esc")
        command(screen, "/context")
        check("pick: /context still opens its list", screen.wait_for("Project check", 10), screen.shown())
        press(screen, "esc")
        command(screen, "/effort")
        check("pick: /effort still opens its list", screen.wait_for("The answer starts at once", 10), screen.shown())
    finally:
        screen.stop()

    saved.unlink(missing_ok=True)
    screen = Screen(folder, own, {}, rows=28, columns=46)
    try:
        settled(screen)
        command(screen, "/models")
        check("pick, narrow: the screen opens", screen.wait_for(title), screen.shown())
        shown = boxed(screen, title)
        check("pick, narrow: every model is listed", all(name in shown for name in ("qwen4-2bit", "ornith-2bit", "bare")), shown)
        note = notes["qwen4-2bit"]["note"]
        check("pick, narrow: what the model is for is under the list, whole",
              note in re.sub(r"\s+", " ", shown) and "…" not in screen.row_with(note.split()[-1]), shown)
        check("pick, narrow: the keys have two rows",
              re.search(r"^ +↑↓ model · ←→ window · tab effort$", shown, re.M) and re.search(r"^ +enter to use · esc to go back$", shown, re.M), shown)
    finally:
        screen.stop()

    # A very large screen: the list once filled all of it, a wall of small letters.
    screen = Screen(folder, own, {}, rows=60, columns=200)
    try:
        settled(screen)
        command(screen, "/models")
        check("pick, large: the screen opens", screen.wait_for(title), screen.shown())
        rows = boxed(screen, title).splitlines()
        whole = screen.shown().splitlines()
        at = next(index for index, row in enumerate(whole) if title in row)
        keys = next(index for index, row in enumerate(whole) if "↑↓ model" in row)
        left = whole[at].find(title)
        marks = "● in use  ★ recommended"
        check("pick, large: the box is in the middle and no wider than the engine's lists",
              left >= 50 and whole[keys].find("↑↓ model") == left and whole[at].find(marks) + len(marks) <= left + 84, whole[at])
        check("pick, large: it starts where the engine's lists start and is no taller than a box", 12 <= at <= 16 and keys - at <= 34, f"title on row {at}, keys on row {keys}")
        check("pick, large: the choices are right under the list",
              next(index for index, row in enumerate(rows) if re.search(r"Window +64K", row)) == len(rows) - 6, "\n".join(rows))
    finally:
        screen.stop()


def status(folder, env, model):
    """The status line under the typing area: what the request does, the window, the speed, git, the time."""
    project = folder / "project"
    branch = subprocess.run(["git", "-C", str(project), "symbolic-ref", "--short", "HEAD"], capture_output=True, text=True,
                            stdin=subprocess.DEVNULL).stdout.strip()
    clock = r"\d\d:\d\d"
    mark = project / "changed-by-the-check"
    mark.unlink(missing_ok=True)
    model.go.clear()
    model.asked.clear()
    model.words = 400
    screen = Screen(folder, env, {})
    try:
        screen.wait_for(CABLE)
        check("status: the start screen has the branch, clean, and the time", screen.wait_for(f"{branch} ✓", 15), screen.shown())
        row = screen.row_with(f"{branch} ✓")
        check("status: and nothing about a chat or the folder", re.fullmatch(rf" *{re.escape(branch)} ✓ · {clock}", row), row)
        keys = screen.row_with("commands")
        check("status: it is right under the keys, and starts where they start",
              len(row) - len(row.lstrip()) == keys.index("tab agents") and screen.shown().index(keys) < screen.shown().index(row), screen.shown())

        screen.type("count for me")
        press(screen, "enter")
        check("status: a request that waits says so", model.asked.wait(30) and screen.wait_for("waiting for the model", 15), screen.shown())
        check("status: and for how long", screen.wait_for("waiting for the model · ", 10)
              and re.search(r"waiting for the model · \d+ s · ", screen.shown()), screen.shown())
        model.go.set()
        check("status: after the answer the row has the window, the speed and the tokens", screen.wait_for("tok/s", 30), screen.shown())
        time.sleep(1)
        row = screen.row_with("tok/s")
        found = re.fullmatch(rf" *ctx (\d+)% · (\d+) tok/s · 400 out · {re.escape(branch)} [✓●] · {clock} · project", row)
        check("status: in their order, with the branch, the time and the folder", found, row)
        # 5,400 tokens of a 65,536 window.
        check("status: the window share is the answer's tokens against the model's window", found and found.group(1) == "8", row)
        # Four seconds of words at the stand-in's own pace, which it measured itself.
        check("status: the speed is what the stand-in sent, within a tenth",
              found and model.rate and abs(int(found.group(2)) - model.rate) <= model.rate / 10, f"{row.strip()} against {model.rate:.1f}")
        keys = screen.row_with("commands")
        check("status: the keys above it do not repeat the window or the folder", "%" not in keys and "/" not in keys.replace("ctrl+p", ""), keys)
        check("status: and the key for the agents is back", re.search(r"tab agents +ctrl\+p commands", keys), keys)
        check("status: nothing is waited for any more", "waiting for the model" not in screen.shown() and "writing" not in row, screen.shown())

        mark.write_text("x")
        check("status: a changed file marks the branch", screen.wait_for(f"{branch} ●", 20), screen.shown())
    finally:
        mark.unlink(missing_ok=True)
        model.words = 0
        model.go.set()
        screen.stop()

    screen = Screen(folder, env, {"green_code_status": False})
    try:
        screen.wait_for(CABLE)
        time.sleep(4)
        check("status, switched off: no row", not re.search(rf"[✓●] · {clock}", screen.shown()), screen.shown())
    finally:
        screen.stop()

    screen = Screen(folder, env, {"green_code_typing": "stock"})
    try:
        screen.wait_for("Ask anything")
        check("status, classic: the row is under the engine's box", screen.wait_for(f"{branch} ✓", 15)
              and screen.shown().index("commands") < screen.shown().index(f"{branch} ✓"), screen.shown())
    finally:
        screen.stop()

    model.go.clear()
    model.asked.clear()
    screen = Screen(folder, env, {}, rows=28, columns=46)
    try:
        screen.wait_for(CABLE)
        screen.wait_for(f"{branch} ✓", 15)
        screen.type("again")
        press(screen, "enter")
        model.asked.wait(30)
        counted = r"waiting for the model · \d+ s"
        end = time.monotonic() + 15
        while time.monotonic() < end and not re.search(counted, screen.shown()):
            time.sleep(0.3)
        row = screen.row_with("waiting for the model")
        check("status, narrow: what the request does stays whole", re.search(counted, row), row)
        check("status, narrow: the folder gives way first", "project" not in row and branch in row, row)
        check("status, narrow: the row stays inside the screen", len(row) <= 46, row)
    finally:
        model.go.set()
        screen.stop()


def engine_version():
    if not shutil.which("opencode"):
        return ""
    return subprocess.run(["opencode", "--version"], capture_output=True, text=True, stdin=subprocess.DEVNULL,
                          env={**os.environ, "OPENCODE_DISABLE_AUTOUPDATE": "1"}).stdout.strip()


def main():
    found = engine_version()
    if found != VERSION or not shutil.which("node"):
        print(f"look checks: skipped, they need OpenCode {VERSION} (found {found or 'none'}) and node")
        return 0
    folder = Path(tempfile.mkdtemp(prefix="green-code-look-tests.")).resolve()
    try:
        model = Model()
        for name in ("project", "config", "data", "state", "cache"):
            (folder / name).mkdir()
        subprocess.run(["git", "init", "-q", str(folder / "project")], check=True, stdin=subprocess.DEVNULL)
        (folder / "opencode.json").write_text(json.dumps({
            "$schema": "https://opencode.ai/config.json",
            "enabled_providers": ["standin"], "model": "standin/stub", "small_model": "standin/stub",
            "share": "disabled", "autoupdate": False,
            "provider": {"standin": {
                "name": "Stand-in", "npm": "@ai-sdk/openai-compatible", "options": {"baseURL": model.address, "apiKey": "none"},
                "models": {"stub": {"name": "Stub", "tool_call": True, "limit": {"context": 65536, "output": 8192}}},
            }},
        }))
        # Only the look, and no drawing beside the greeting: the checks read the typing area.
        (folder / "tui.json").write_text(json.dumps({
            "$schema": "https://opencode.ai/tui.json", "theme": "phosphor", "plugin": [str(REPO / "green-look.tsx")],
            "plugin_enabled": {"internal:home-tips": False},
        }))
        env = {
            "HOME": os.environ["HOME"], "PATH": os.environ["PATH"], "TERM": "xterm-256color", "COLORTERM": "truecolor",
            "LANG": os.environ.get("LANG", "C.UTF-8"),
            "XDG_CONFIG_HOME": str(folder / "config"), "XDG_DATA_HOME": str(folder / "data"),
            "XDG_STATE_HOME": str(folder / "state"), "XDG_CACHE_HOME": str(folder / "cache"),
            "OPENCODE_DISABLE_AUTOUPDATE": "1", "OPENCODE_DISABLE_MODELS_FETCH": "1", "OPENCODE_DISABLE_CLAUDE_CODE": "1",
            "OPENCODE_DISABLE_LSP_DOWNLOAD": "1",
            "OPENCODE_CONFIG": str(folder / "opencode.json"), "OPENCODE_TUI_CONFIG": str(folder / "tui.json"),
            "GREEN_CODE_HOME": str(REPO), "GREEN_CODE_USER": "anna",
        }
        only = sys.argv[1:]
        for part, call in {
            "cable": lambda: cable(folder, env, model), "classic": lambda: classic(folder, env), "no_face": lambda: no_face(folder, env),
            "tight": lambda: tight(folder, env), "menu": lambda: menu(folder, env), "pick": lambda: pick(folder, env),
            "status": lambda: status(folder, env, model),
        }.items():
            if not only or part in only:
                call()
        check(f"opencode is still {VERSION}", engine_version() == VERSION)
    finally:
        if os.environ.get("KEEP"):
            print(f"kept {folder}")
        else:
            shutil.rmtree(folder, ignore_errors=True)
    print(f"look checks: {passed} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
