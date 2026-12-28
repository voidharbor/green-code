#!/usr/bin/env python3
"""What the real engine does with a model that runs in a circle, with green-code's guard.

A stand-in model server answers from a script, so nothing leaves the computer.
Needs OpenCode 1.18.34 and node, and skips itself with exit 0 without them.

All of it takes about five minutes, most of that for the steps. To run some groups only,
name them: same-result, same-command, steps, subagent, thinking.
"""
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
VERSION = "1.18.34"

passed = failed = 0


def check(name, good, detail=""):
    global passed, failed
    if good:
        passed += 1
        print(f"ok      {name}", flush=True)
    else:
        failed += 1
        print(f"FAILED  {name}{': ' + str(detail)[:1500] if detail != '' else ''}", flush=True)


def command(text):
    """A step of the model that asks for this shell command."""
    return {"tool": "bash", "args": {"command": text, "description": "nothing"}}


DONE = {"text": "DONE"}
# What green-code prints for an answer that was cut off. A stopped model must not get it too.
CUT_NOTICE = "The last answer was cut off at its size limit"


class Model:
    """Plays its script in order. A step asks for one command, or answers in text and so ends
    the request. Its thinking, when it has any, comes first and line by line. A step with "cut"
    is an answer that holds its whole command and is cut off after it.
    """

    def __init__(self):
        self.requests = []
        self.script = []
        model = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))))
                # Only the chat itself follows the script, not its title.
                step = DONE
                if body.get("tools"):
                    model.requests.append(body)
                    step = model.script.pop(0) if model.script else DONE
                pieces = [({"role": "assistant", "reasoning_content": line + "\n"}, None) for line in step.get("thinking", [])]
                if "tool" in step:
                    pieces.append(({"role": "assistant", "content": "", "tool_calls": [{
                        "index": 0, "id": f"call_{len(model.requests)}", "type": "function",
                        "function": {"name": step["tool"], "arguments": json.dumps(step["args"])}}]}, None))
                    pieces.append(({}, "length" if step.get("cut") else "tool_calls"))
                else:
                    pieces.append(({"role": "assistant", "content": step["text"]}, None))
                    pieces.append(({}, "stop"))
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                try:
                    for piece, finish in pieces:
                        self.wfile.write(b"data: " + json.dumps({
                            "id": "x", "object": "chat.completion.chunk", "created": 1, "model": body["model"],
                            "choices": [{"index": 0, "delta": piece, "finish_reason": finish}],
                            "usage": {"prompt_tokens": 100, "completion_tokens": 5, "total_tokens": 105},
                        }).encode() + b"\n\n")
                        self.wfile.flush()
                        if "thinking" in step:
                            time.sleep(0.05)
                    self.wfile.write(b"data: [DONE]\n\n")
                except (BrokenPipeError, ConnectionResetError):
                    pass  # the engine hung up: the request was stopped

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.address = f"http://127.0.0.1:{self.server.server_address[1]}/v1"


class Ran:
    """One finished run: what the model was handed for each command, and what was left behind."""

    def __init__(self, model, done, folder):
        self.folder = folder
        self.done = done
        self.code = done.returncode
        self.errors = done.stderr
        self.requests = len(model.requests)
        # The last request holds every result before it. A run that was stopped has none after
        # its last command, so that one is missing here, as it is for the model.
        last = model.requests[-1]["messages"] if model.requests else []
        self.results = [message["content"] for message in last if message.get("role") == "tool"]
        self.asked = [json.dumps(message["content"]) for message in last if message.get("role") == "user"]
        marks = folder / "project" / "ran"
        self.ran = len(marks.read_text().splitlines()) if marks.exists() else 0
        self.chat = []
        for database in (folder / "data" / "opencode").glob("*.db"):
            rows = sqlite3.connect(database)
            for (data,) in rows.execute(
                    "select part.data from part join message on message.id = part.message_id "
                    "where json_extract(message.data, '$.role') = 'user' order by part.id"):
                self.chat.append(json.loads(data).get("text"))
            rows.close()

    def said(self, line):
        return self.errors.count(line + "\n")

    def tail(self):
        return f"code {self.code}, {self.requests} requests, {self.ran} ran, errors: {self.errors[-500:]}"


def engine_version():
    if not shutil.which("opencode"):
        return ""
    return subprocess.run(["opencode", "--version"], capture_output=True, text=True, stdin=subprocess.DEVNULL).stdout.strip()


def guard_values():
    """The guard's own numbers and lines, so that this file holds none of them."""
    script = f'import * as guard from {json.dumps((REPO / "loop-guard.mjs").as_uri())}\n' \
             "console.log(JSON.stringify({ limits: guard.limits, lines: guard.lines }))"
    out = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, stdin=subprocess.DEVNULL)
    return json.loads(out.stdout) if out.returncode == 0 else None


def main():
    found = engine_version()
    if found != VERSION or not shutil.which("node"):
        print(f"guard checks: skipped, they need node and OpenCode {VERSION} (found {found or 'none'})")
        return 0
    values = guard_values()
    if values is None:
        print("FAILED  loop-guard.mjs can be loaded")
        return 1
    limits, lines = values["limits"], values["lines"]
    same_result, same_command, steps, thinking = limits["sameResult"], limits["sameCommand"], limits["steps"], limits["thinking"]
    guard_lines = list(lines.values())
    model = Model()
    base = Path(tempfile.mkdtemp(prefix="green-code-guard-tests.")).resolve()
    count = [0]

    def run(script, as_run=True, after=None):
        """Play the script in a fresh home and project, or as the next request of the chat of an earlier run."""
        count[0] += 1
        folder = after.folder if after else base / str(count[0])
        if not after:
            for name in ("kit", "project", "config", "data", "state", "cache"):
                (folder / name).mkdir(parents=True)
            subprocess.run(["git", "init", "-q", str(folder / "project")], check=True, stdin=subprocess.DEVNULL)
        env = {
            "HOME": os.environ["HOME"], "PATH": os.environ["PATH"], "TERM": "dumb", "LANG": os.environ.get("LANG", "C.UTF-8"),
            "XDG_CONFIG_HOME": str(folder / "config"), "XDG_DATA_HOME": str(folder / "data"),
            "XDG_STATE_HOME": str(folder / "state"), "XDG_CACHE_HOME": str(folder / "cache"),
            "OPENCODE_DISABLE_AUTOUPDATE": "1", "OPENCODE_DISABLE_MODELS_FETCH": "1", "OPENCODE_DISABLE_CLAUDE_CODE": "1",
            "OPENCODE_CONFIG": str(folder / "opencode.json"), "OPENCODE_CONFIG_DIR": str(folder / "kit"),
        }
        (folder / "opencode.json").write_text(json.dumps({
            "$schema": "https://opencode.ai/config.json", "plugin": [str(REPO / "local-sampling.mjs")],
            "enabled_providers": ["ollama"], "model": "ollama/stub", "small_model": "ollama/stub",
            "provider": {"ollama": {"name": "Own", "npm": "@ai-sdk/openai-compatible", "options": {"baseURL": model.address},
                                    "models": {"stub": {"name": "Stub", "tool_call": True, "reasoning": True,
                                                        "limit": {"context": 65536, "input": 65536, "output": 32000}}}}},
        }))
        model.requests.clear()
        model.script = list(script)
        # The launcher hands the engine its own process number in this way, with exec.
        start = 'export GREEN_CODE_RUN=$$; exec "$@"' if as_run else 'export GREEN_CODE_RUN=1; exec "$@"'
        words = ["--continue", "go on"] if after else ["say hello"]
        done = subprocess.run(["sh", "-c", start, "sh", "opencode", "run", "--auto", "--format", "json", *words],
                              cwd=folder / "project", env=env, capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=600)
        return Ran(model, done, folder)

    def quiet(ran):
        return not any(line in ran.errors for line in guard_lines)

    # Every command leaves one line in the file "ran", so the file counts the ones that ran.
    same = command("echo x >> ran; echo 2 failed")

    def same_result_group():
        note, end = same_result["note"], same_result["end"]
        ran = run([same] * (end + 2) + [DONE])
        check(f"the same result: the model is told under result {note}",
              len(ran.results) == end - 1 and all("green-code" not in text for text in ran.results[:note - 1])
              and "green-code: this is the" in ran.results[note - 1] and ran.results[note - 1].startswith("2 failed"),
              ran.results[:note])
        check(f"the same result: from command {note + 1} it is not run", ran.ran == note and
              all(text.startswith("green-code did not run this command") for text in ran.results[note:]),
              f"{ran.tail()} {ran.results[note:]}")
        check(f"the same result: command {end} stops the model", ran.requests == end and ran.code != 0, ran.tail())
        check("the same result: the run says so in one line on the error output", ran.said(lines["sameResult"]) == 1 and
              sum(ran.said(line) for line in guard_lines) == 1, ran.errors[-600:])
        check("the same result: which leaves the output for programs as it was", lines["sameResult"] not in ran.done.stdout,
              ran.done.stdout[-300:])
        check("the same result: the chat holds the line too", ran.chat[-1:] == [lines["sameResult"]], ran.chat)
        ran = run([same, DONE], after=ran)
        check("the next request in that chat reads why the last one was stopped", any(lines["sameResult"] in text for text in ran.asked),
              ran.asked)
        check("and it starts its own count: the same command runs again", ran.ran == note + 1 and ran.code == 0 and quiet(ran) and
              ran.results[-1:] == ["2 failed\n"], f"{ran.tail()} {ran.results[-2:]}")

        ran = run([same] * (end - 2) + [{**same, "cut": True}] + [same] * 3 + [DONE])
        check("a model that is stopped after a cut answer gets the guard's line and not the notice of a cut answer",
              ran.said(lines["sameResult"]) == 1 and CUT_NOTICE not in ran.errors and ran.code != 0, ran.tail())

        ran = run([same] * note + [command("echo x >> ran; echo other")] + [same] * note + [DONE])
        check("a model that goes another way after the note finishes its run", ran.code == 0 and ran.ran == 2 * note + 1 and
              quiet(ran) and ran.chat == ['"say hello"'], f"{ran.tail()} {ran.chat}")

        ran = run([same] * (note + 1) + [DONE], as_run=False)
        check("a start that is not a run of ours is guarded too, and says nothing on the error output",
              ran.ran == note and ran.results[-1].startswith("green-code did not run this command") and quiet(ran) and ran.code == 0,
              ran.tail())

        # A file that is not there: the tool fails, and the engine hands the guard no result.
        missing = {"tool": "read", "args": {"filePath": str(base / "not-there.txt")}}
        ran = run([missing] * (note + 2) + [DONE])
        check("a command that fails the same way is left out like one with the same result", ran.code == 0 and
              [text.startswith("green-code did not run this command") for text in ran.results] == [False] * note + [True] * 2,
              f"{ran.tail()} {ran.results}")

    def same_command_group():
        # A command that prints something else every time: how many times it ran before.
        note, end = same_command["note"], same_command["end"]
        clock = command("wc -l < ran 2>/dev/null; echo x >> ran")
        ran = run([clock] * (end + 2) + [DONE])
        check("the same command: none is left out, whatever it gives", ran.ran == end - 1 and len(ran.results) == end - 1 and
              not any("did not run" in text for text in ran.results), f"{ran.tail()} {ran.results[-2:]}")
        check(f"the same command: the model is told from result {note}",
              all("green-code" not in text for text in ran.results[:note - 1]) and
              all(f"has now run {n} times in a row" in ran.results[n - 1] for n in range(note, end)), ran.results[note - 2:note + 1])
        check(f"the same command: command {end} stops the model, with its own line", ran.requests == end and ran.code != 0 and
              ran.said(lines["sameCommand"]) == 1 and sum(ran.said(line) for line in guard_lines) == 1 and
              ran.chat[-1:] == [lines["sameCommand"]], f"{ran.tail()} {ran.chat}")

    def steps_group():
        # Every command is another one, so only the count of steps is in play.
        note, most, grace = steps["note"], steps["most"], steps["grace"]
        ran = run([command(f"echo x >> ran; echo {n}") for n in range(1, most + 1)] + [DONE])
        told = [n for n, text in enumerate(ran.results, 1) if "green-code:" in text]
        check(f"steps: one note, under the result of step {note}", told == [note] and f"{note} of its {most} steps" in ran.results[note - 1],
              f"{told} {ran.tail()}")
        check(f"steps: the command of step {most} is not run, and the model is told to answer",
              ran.ran == most - 1 and len(ran.results) == most and ran.results[-1].startswith("green-code did not run this command") and
              f"its {most} steps" in ran.results[-1], f"{ran.tail()} {ran.results[-1:]}")
        check("steps: a model that then answers finishes its run, and the run has the line once", ran.code == 0 and
              ran.said(lines["steps"]) == 1 and sum(ran.said(line) for line in guard_lines) == 1 and ran.chat == ['"say hello"'],
              f"{ran.tail()} {ran.chat}")

        ran = run([command(f"echo x >> ran; echo {n}") for n in range(1, most + grace + 3)] + [DONE])
        check(f"steps: a model that still asks for commands at step {most + grace} is stopped", ran.ran == most - 1 and
              ran.requests == most + grace and ran.code != 0, ran.tail())
        check("steps: both lines are on the error output, once each", ran.said(lines["steps"]) == 1 and ran.said(lines["stepsOver"]) == 1 and
              sum(ran.said(line) for line in guard_lines) == 2 and ran.chat[-1:] == [lines["stepsOver"]], f"{ran.errors[-600:]} {ran.chat}")

    def subagent_group():
        # Its chat is stopped and the run goes on, without a line, as for a cut answer of a subagent.
        helper = {"tool": "task", "args": {"description": "look", "prompt": "run the tests", "subagent_type": "general"}}
        # The subagent takes the commands, and the answer after them is the main chat's.
        ran = run([helper] + [same] * same_result["end"] + [DONE])
        check("a subagent in a circle is stopped by itself, and the run finishes without a line", ran.ran == same_result["note"] and
              ran.requests == same_result["end"] + 2 and ran.code == 0 and quiet(ran) and lines["sameResult"] in ran.chat,
              f"{ran.tail()} {ran.chat} {ran.results[-1:]}")

    def thinking_group():
        # The lines come one by one, and the command after them is never asked for.
        thought = "Or maybe the problem is the other way round."
        circle = {**command("echo x >> ran"), "thinking": ["Let me look at the highlight code."] + [thought] * 40}
        ran = run([circle, DONE])
        check("thinking in a circle stops the model before its command", ran.ran == 0 and ran.requests == 1 and ran.code != 0, ran.tail())
        check("thinking in a circle: its own line, on the error output and in the chat", ran.said(lines["thinking"]) == 1 and
              sum(ran.said(line) for line in guard_lines) == 1 and ran.chat[-1:] == [lines["thinking"]], f"{ran.errors[-600:]} {ran.chat}")
        honest = {**command("echo x >> ran"), "thinking": ["Let me write the test."] + [thought] * (thinking["repeats"] - 1) + ["That is all of it."]}
        ran = run([honest, DONE])
        check(f"a line said {thinking['repeats'] - 1} times in a row is no circle", ran.ran == 1 and ran.code == 0 and quiet(ran) and
              ran.chat == ['"say hello"'], f"{ran.tail()} {ran.chat}")

    groups = {"same-result": same_result_group, "same-command": same_command_group, "steps": steps_group,
              "subagent": subagent_group, "thinking": thinking_group}
    wanted = [name for name in sys.argv[1:] if name in groups] or list(groups)
    try:
        for name in wanted:
            groups[name]()
    finally:
        shutil.rmtree(base, ignore_errors=True)
    print(f"{passed} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
