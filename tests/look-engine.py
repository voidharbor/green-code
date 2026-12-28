#!/usr/bin/env python3
"""The typing area of the look, seen on the real engine in a terminal of its own.

The look takes the engine's typing box apart and draws a cable around its text field. That
leans on how this version of the engine builds the box, so these checks start the real full
screen and read what it paints. The settings menu is measured here too: it has to cover the
engine's frame for dialogs to the row. A stand-in model server answers, so nothing leaves the computer.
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
                for delta, finish in (({"role": "assistant", "content": "STUB DONE"}, None), ({}, "stop")):
                    self.wfile.write(b"data: " + json.dumps({
                        "id": "x", "object": "chat.completion.chunk", "created": 1, "model": body["model"],
                        "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
                        "usage": {"prompt_tokens": 10, "completion_tokens": 2, "total_tokens": 12},
                    }).encode() + b"\n\n")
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
            "tight": lambda: tight(folder, env), "menu": lambda: menu(folder, env),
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
