#!/usr/bin/env python3
"""Drives the real engine with green-helper.mjs against a stub model and a stand-in helper.

    python3 tests/helper-engine.py

Costs nothing: the model is a small server in this program and the helper's program is
tests/stand-in-claude, named by its full path as the launcher does it. Another program named
claude comes first in PATH and must never run. Both are printed and checked before every start
of the engine. Needs OpenCode 1.18.34 and skips itself without it. TEST_BASH=/path/to/bash-3.2
runs the watchdog with that bash. Parts named on the command line run alone, such as

    python3 tests/helper-engine.py offers effort_levels
"""
import fcntl
import json
import os
import pty
import re
import shutil
import signal
import stat
import struct
import subprocess
import sys
import tempfile
import termios
import threading
import time
import urllib.request
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

VERSION = "1.18.34"
TOOL = "ask_stronger_model"
REPO = Path(__file__).resolve().parent.parent
LIMIT = 3
# The efforts of green-code's own models, as the launcher writes them, and those from before.
LEVELS = {
    "low": {"reasoningEffort": "none"}, "medium": {"reasoningEffort": "minimal"}, "high": {"reasoningEffort": "low"},
    "xhigh": {"reasoningEffort": "high"}, "max": {}, "ultracode": {},
}
OLD_LEVELS = {"auto": {}, "fast": {"reasoningEffort": "none"}, "ultracode": {}}
SECRETS = {
    "GREEN_CODE_TOKEN": "planted-1", "ANTHROPIC_API_KEY": "planted-2", "OPENAI_API_KEY": "planted-3",
    "CLAUDE_CODE_OAUTH_TOKEN": "planted-4", "SOME_PASSWORD": "planted-5",
}

# Runs in the very environment the engine gets. Neither the claude in PATH nor the named one may be a real one.
START = """
found=$(command -v claude)
echo "claude here: $found, named: $NAMED" >&2
[ "$found" = "$BOX/bin/claude" ] || exit 97
case $NAMED in
    "$BOX"/* | tools/claude) export GREEN_CODE_HELPER_CLAUDE="$NAMED" ;;
    "") unset GREEN_CODE_HELPER_CLAUDE ;;
    *) exit 97 ;;
esac
export GREEN_CODE_HELPERS=claude
case $PERMISSION in
    own | parent) export GREEN_CODE_ULTRA=$$ ;;
    wrong) export GREEN_CODE_ULTRA=$(($$ + 1)) ;;
    below) export GREEN_CODE_ULTRA=$$ GREEN_CODE_BELOW=1 ;;
    no-helpers) export GREEN_CODE_ULTRA=$$ GREEN_CODE_HELPERS= ;;
esac
how=$PERMISSION
echo $$ > "$ENGINE_PID"
unset BOX NAMED PERMISSION ENGINE_PID
if [ "$how" = parent ]; then
    opencode "$@"
    exit
fi
exec opencode "$@"
"""

passed = failed = 0


def check(name, good, detail=""):
    global passed, failed
    if good:
        passed += 1
        print(f"ok      {name}", flush=True)
    else:
        failed += 1
        print(f"FAILED  {name}{': ' + str(detail)[:1500] if detail != '' else ''}", flush=True)


def alive(pid):
    """Whether a process still runs. One that ended but was not collected does not."""
    state = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
    return bool(state) and "Z" not in state


def gone_within(pids, seconds):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if not any(alive(pid) for pid in pids):
            return True
        time.sleep(0.1)
    return False


def message_text(message):
    content = message.get("content")
    if isinstance(content, list):
        return "\n".join(part.get("text", "") for part in content)
    return content or ""


class Model:
    """Answers like a model server. A word in the prompt picks the tool calls it makes, step by step."""

    def __init__(self):
        self.plans = {}
        self.requests = []
        model = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                raw = self.rfile.read(int(self.headers.get("Content-Length", 0)))
                body = json.loads(raw)
                model.requests.append((raw, body))
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                try:
                    self.answer(body)
                except OSError:
                    pass

            def answer(self, body):
                calls, tokens = model.next_step(body)

                def send(delta, finish=None):
                    self.wfile.write(b"data: " + json.dumps({
                        "id": "x", "object": "chat.completion.chunk", "created": 1, "model": body["model"],
                        "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
                        "usage": {"prompt_tokens": tokens, "completion_tokens": 2, "total_tokens": tokens + 2},
                    }).encode() + b"\n\n")

                if calls:
                    send({"role": "assistant", "tool_calls": [
                        {"index": i, "id": f"call_{time.monotonic_ns()}_{i}", "type": "function",
                         "function": {"name": name, "arguments": json.dumps(words)}}
                        for i, (name, words) in enumerate(calls)]})
                    send({}, "tool_calls")
                else:
                    send({"role": "assistant", "content": "STUB DONE"})
                    send({}, "stop")
                self.wfile.write(b"data: [DONE]\n\n")

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.address = f"http://127.0.0.1:{self.server.server_address[1]}/v1"

    def next_step(self, body):
        if not body.get("tools"):
            return [], 10
        messages = body["messages"]
        last = max(i for i, message in enumerate(messages) if message["role"] == "user")
        text = message_text(messages[last])
        step = sum(1 for message in messages[last:] if message.get("tool_calls"))
        for word, plan in self.plans.items():
            if re.search(rf"\b{word}\b", text) and step < len(plan):
                calls = plan[step]
                return (calls["calls"], calls["tokens"]) if isinstance(calls, dict) else (calls, 10)
        return [], 10

    def main(self):
        """The requests of the chat itself. The one for a title has no tools."""
        return [body for _, body in self.requests if body.get("tools")]


class Box:
    def __init__(self, folder):
        self.folder = folder
        self.model = Model()
        self.stand_in = folder / "stand-in"
        self.program = folder / "helper/program"
        self.wrong = folder / "wrong-program-ran"
        self.mcp = {}
        self.variants = LEVELS
        self.project = folder / "project"
        self.list = folder / "config/green-code/helpers.log"
        self.engine_pid = folder / "engine-pid"
        self.engines = set()
        for name in ("bin", "helper", "tmp", "outside", "stand-in", "config", "data", "state", "cache"):
            (folder / name).mkdir()
        self.program.symlink_to(REPO / "tests/stand-in-claude")
        self.script("bin/claude", f"""echo "$0" >> '{self.wrong}'; echo '{{"result":"WRONG PROGRAM","is_error":false}}'""")
        (folder / "bin/opencode").symlink_to(shutil.which("opencode"))
        if os.environ.get("TEST_BASH"):
            (folder / "bin/bash").symlink_to(Path(os.environ["TEST_BASH"]).resolve())
        self.make_project()

    def script(self, name, lines):
        path = self.folder / name
        path.write_text(f"#!/bin/sh\n{lines}\n")
        path.chmod(0o755)
        return path

    def make_project(self):
        for name, text in {
            "src/a.js": "export const a = 'text of a'\n", "b.md": "text of b\n", ".env": "KEY=1\n", ".gitignore": "dist/\nvendor/\n",
            "dist/out.js": "built\n", "vendor/lib/c.js": "vendored\n", "long.txt": "y" * 60001, "huge.txt": "y" * 200000, "half.txt": "z" * 40000,
            "broken/d.js": "d\n", "broken/.git": "gitdir: nowhere\n", "other-half.txt": "w" * 40000, "umlauts.txt": "ü" * 50000, "../outside/private.txt": "outside\n",
        }.items():
            path = self.project / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
        (self.project / "picture.png").write_bytes(b"\x89PNG\x00\x01")
        (self.project / "link-out.txt").symlink_to("../outside/private.txt")
        (self.project / "link-env.txt").symlink_to(".env")
        (self.project / "link-in.js").symlink_to("src/a.js")
        for folder in (self.project, self.project / "vendor/lib"):
            subprocess.run(["git", "init", "-q", str(folder)], check=True, stdin=subprocess.DEVNULL)

    def config(self, plugin=REPO, **options):
        path = self.folder / "opencode.json"
        path.write_text(json.dumps({
            "$schema": "https://opencode.ai/config.json",
            "plugin": [[str(plugin / "green-helper.mjs"), {"seconds": LIMIT, **options}]] if plugin else [],
            "formatter": {},
            **({"mcp": self.mcp} if self.mcp else {}),
            "permission": {"external_directory": "allow", "read": "allow"},
            "enabled_providers": ["ollama"],
            "model": "ollama/stub",
            "provider": {"ollama": {
                "name": "Stub", "npm": "@ai-sdk/openai-compatible", "options": {"baseURL": self.model.address},
                "models": {"stub": {
                    "name": "Stub", "tool_call": True, "reasoning": True, "temperature": True,
                    "limit": {"context": 65536, "output": 8192},
                    "variants": self.variants,
                }},
            }},
        }))
        return path

    def environment(self, permission, plugin=REPO, options=None, **extra):
        # The real claude lies in none of these folders on a usual computer, and the wrong one comes first in any case.
        path = f"{self.folder / 'bin'}:/usr/local/bin:/usr/bin:/bin"
        return {
            "HOME": os.environ["HOME"], "USER": os.environ.get("USER", "someone"), "LANG": os.environ.get("LANG", "C.UTF-8"),
            "PATH": path, "TERM": "dumb", "TMPDIR": str(self.folder / "tmp"), "GIT_CEILING_DIRECTORIES": str(self.folder),
            "XDG_CONFIG_HOME": str(self.folder / "config"), "XDG_DATA_HOME": str(self.folder / "data"),
            "XDG_STATE_HOME": str(self.folder / "state"), "XDG_CACHE_HOME": str(self.folder / "cache"),
            "OPENCODE_DISABLE_AUTOUPDATE": "1", "OPENCODE_DISABLE_MODELS_FETCH": "1", "OPENCODE_DISABLE_CLAUDE_CODE": "1",
            "OPENCODE_CONFIG": str(self.config(plugin, **(options or {}))),
            "PERMISSION": permission, "BOX": str(self.folder), "NAMED": str(self.program), "ENGINE_PID": str(self.engine_pid),
            **SECRETS, **extra,
        }

    def start(self, words, permission="own", mode="answer", out=subprocess.PIPE, folder=None, terminal=None, **settings):
        """Starts the engine. It does not start when a claude is not one of this box: exit code 97."""
        self.model.requests.clear()
        self.seen()
        self.engine_pid.unlink(missing_ok=True)
        for old in self.stand_in.glob("call-*"):
            old.unlink()
        (self.stand_in / "mode").write_text(mode)
        limit = ["timeout", *(["--foreground"] if terminal else []), "-k", "5", "90"] if shutil.which("timeout") else []
        command = [*limit, "bash", "-c", START, "start", *words]
        place = {"cwd": folder or self.project, "env": self.environment(permission, **settings)}
        if terminal:
            return subprocess.Popen(
                command, **place, stdin=terminal, stdout=terminal, stderr=terminal, start_new_session=True,
                preexec_fn=lambda: fcntl.ioctl(0, termios.TIOCSCTTY, 0),
            )
        return subprocess.Popen(command, **place, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT, text=True)

    def run(self, prompt, variant="ultracode", auto=True, permission="own", **settings):
        words = ["run", *(["--auto"] if auto else []), *(["--variant", variant] if variant else []), prompt]
        engine = self.start(words, permission, **settings)
        try:
            self.output = engine.communicate(timeout=100)[0]
        except subprocess.TimeoutExpired:
            engine.terminate()
            self.output = engine.communicate()[0]
        self.code = engine.returncode
        if self.code == 97 or f"claude here: {self.folder / 'bin/claude'}, named: " not in self.output:
            sys.exit(f"A claude is not one of the test. Stopped.\n{self.output}")
        return self.model.main()

    def seen(self):
        """Remembers the process number of the last engine, to look for what it left behind."""
        if self.engine_pid.exists():
            self.engines.add(int(self.engine_pid.read_text()))

    def left(self):
        """What still runs of all engines so far: watchdogs, and helpers that lie in this box."""
        self.seen()
        lines = subprocess.run(["ps", "-A", "-o", "pid=,args="], capture_output=True, text=True).stdout.splitlines()
        return [int(line.split()[0]) for line in lines
                if str(self.program) in line
                or any(f"helper-watch {engine} " in line for engine in self.engines)]

    def calls(self, count=0, seconds=0):
        end = time.monotonic() + seconds
        while True:
            found = [json.loads(path.read_text()) for path in sorted(self.stand_in.glob("call-*.json"), key=os.path.getmtime)]
            if len(found) >= count or time.monotonic() > end:
                return found
            time.sleep(0.1)

    def listed(self):
        return self.list.read_text().splitlines() if self.list.exists() else []


def tools(body):
    return [tool["function"]["name"] for tool in body.get("tools", [])]


def system(body):
    return [message_text(message) for message in body["messages"] if message["role"] == "system"]


def results(body):
    """What the tool calls of a chat gave back to the model."""
    return [message_text(message) for message in body["messages"] if message["role"] == "tool"]


def ask(question="Why?", files=None, helper="claude"):
    words = {"helper": helper, "question": question}
    return (TOOL, words if files is None else {**words, "files": "\n".join(files)})


def instruction():
    code = f"import {{ INSTRUCTION }} from {json.dumps(str(REPO / 'helper-state.mjs'))}; process.stdout.write(INSTRUCTION)"
    return subprocess.run(["node", "--input-type=module", "-e", code], capture_output=True, text=True, check=True).stdout


def offers(box, words):
    """When is the tool in the request, and is every other request the same as without the plugin?"""
    prompt = "Say hello"
    box.run(prompt, variant=None, plugin=None)
    plain = sorted(raw for raw, _ in box.model.requests)
    check("the engine answers with the plugin absent", box.code == 0 and "STUB DONE" in box.output and plain, box.output)
    # Once more, to know that two plain runs are the same at all.
    box.run(prompt, variant=None, plugin=None)
    check("two runs without the plugin send the same", sorted(raw for raw, _ in box.model.requests) == plain)
    box.run(prompt, variant="low", plugin=None)
    low = sorted(raw for raw, _ in box.model.requests)

    # As the launcher would never name it, but this one would start if the folder of the project counted.
    (box.project / "tools").mkdir()
    (box.project / "tools/claude").symlink_to(box.program)
    not_a_program = box.folder / "helper/no-right-to-start"
    not_a_program.write_text("#!/bin/sh\n")
    for name, path in {
        "without a path": "", "with a path that is not absolute": "tools/claude", "with a path to nothing": box.folder / "helper/none",
        "with a path to a folder": box.folder / "helper", "with a path to a file that cannot be started": not_a_program,
    }.items():
        main = box.run(prompt, NAMED=str(path))
        sent = sorted(raw for raw, _ in box.model.requests)
        check(f"a ready helper {name} is not ready: the request without the plugin", main and sent == plain,
              tools(main[0]) if main else box.output)

    for name, permission, variant, wanted in (
        ("no permission", "none", None, plain),
        ("no permission, although ultracode was asked for", "none", "ultracode", plain),
        ("a wrong process number", "wrong", "ultracode", plain),
        ("the mark of an engine above", "below", "ultracode", plain),
        ("no helper ready", "no-helpers", "ultracode", plain),
        ("permission and no effort", "own", None, plain),
        ("permission and effort max", "own", "max", plain),
        ("permission and effort low", "own", "low", low),
    ):
        main = box.run(prompt, variant=variant, permission=permission)
        check(f"{name}: no tool in the request", main and not any(TOOL in tools(body) for body in main), box.output)
        sent = sorted(raw for raw, _ in box.model.requests)
        check(f"{name}: byte for byte the request without the plugin", sent == wanted, [len(raw) for raw in sent + wanted])

    main = box.run(prompt)
    check("permission and ultracode: the tool is in the request", main and all(TOOL in tools(body) for body in main), box.output)
    given = [system(body) for body in main]
    check("the instruction ends the one system message", all(len(one) == 1 and one[0].endswith(words) for one in given), given)
    [offered] = [tool["function"] for tool in main[0]["tools"] if tool["function"]["name"] == TOOL]
    check("the ready helpers are the values to pick from", offered["parameters"]["properties"]["helper"].get("enum") == ["claude"], offered)
    check("the files are optional", sorted(offered["parameters"].get("required", [])) == ["helper", "question"], offered)
    others = [[tool for tool in body["tools"] if tool["function"]["name"] != TOOL] for body in main]
    check("the other tools are the same", others == [json.loads(plain_main(plain))["tools"]], [len(one) for one in others])
    title = [raw for raw, body in box.model.requests if not body.get("tools")]
    check("the request for the chat's title is the one without the plugin", title and title == [raw for raw in plain if raw != plain_main(plain)], title)
    main = box.run(prompt, permission="parent")
    check("the number of the engine's parent counts too", main and TOOL in tools(main[0]), box.output)
    check("nothing was asked and nothing listed so far", not box.calls() and not box.listed(), box.listed())


def plain_main(raws):
    return next(raw for raw in raws if json.loads(raw).get("tools"))


def one_call(box):
    box.model.plans = {"PLAN-ONE": [[ask("Why does\x1b[31m it fail?", ["src/a.js", "link-in.js", str(box.project / "b.md")])]]}
    main = box.run("PLAN-ONE")
    calls = box.calls()
    check("a call starts the named program once, and not the claude in PATH", len(calls) == 1 and not box.wrong.exists(), box.output)
    if not calls:
        return
    call = calls[0]
    check("the question comes on standard input", "Why does it fail?" in call["input"], call["input"])
    check("so do the named files, each once",
          call["input"].count("text of a") == 1 and call["input"].count("text of b") == 1, call["input"])
    check("nothing of the question is on the command line", not any("fail" in word for word in call["words"]), call["words"])
    check("the words are those of the real test", call["words"] == [
        "-p", "--safe-mode", "--tools", "", "--max-turns", "1", "--model", "opus", "--effort", "medium",
        "--output-format", "json", "--no-session-persistence"], call["words"])
    check("it runs in an empty folder of its own",
          call["listing"] == [] and call["folder"].startswith(str(box.folder / "tmp")), call["folder"])
    check("the folder is gone afterwards", not os.path.exists(call["folder"]))
    # Python adds LC_CTYPE itself where the language is C.
    allowed = {"HOME", "PATH", "USER", "LANG", "TMPDIR", "GREEN_CODE_BELOW", "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS",
               "CLAUDE_CODE_DISABLE_WORKFLOWS", "LC_CTYPE"}
    check("its environment is the short list", set(call["env"]) <= allowed, sorted(set(call["env"]) - allowed))
    check("no key or token is in it", not any("planted" in value for value in call["env"].values()))
    check("the marks are in it", [call["env"].get(name) for name in (
        "GREEN_CODE_BELOW", "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS", "CLAUDE_CODE_DISABLE_WORKFLOWS")] == ["1"] * 3, call["env"])
    check("it leads a process group of its own", call["group"] == call["pid"], call)
    answer = results(main[-1])
    check("the answer comes back to the model", len(answer) == 1 and "STAND-IN ANSWER" in answer[0], answer)
    check("the run goes on to its own end", box.code == 0 and "STUB DONE" in box.output, box.output)
    lines = box.listed()
    check("the call is in the list", len(lines) == 1, lines)
    parts = lines[0].split("\t") if lines else []
    check("with time, helper, outcome, seconds, sizes and files",
          len(parts) == 7 and re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", parts[0]) and parts[1:3] == ["claude", "answered"]
          and re.fullmatch(r"\d+\.\d s", parts[3]) and parts[4] == f"{len(call['input'])} out" and parts[5] == "15 in"
          and parts[6] == "src/a.js, b.md", parts)
    check("the question is not in the list", "fail" not in "".join(lines))
    check("the list is mode 600", stat.S_IMODE(box.list.stat().st_mode) == 0o600)
    check("the watch ends with its helper", gone_within(watches(call["pid"]), 4))


def watches(helper):
    """The watchdogs of one helper. While a watch asks ps about the engine, bash runs a copy of it for a
    moment. That copy has a watch as its parent and is not counted."""
    lines = subprocess.run(["ps", "-A", "-o", "pid=,ppid=,args="], capture_output=True, text=True).stdout.splitlines()
    found = {}
    for line in lines:
        parts = line.split(None, 2)
        if len(parts) == 3 and "helper-watch" in parts[2] and f" {helper} " in f"{parts[2]} ":
            found[int(parts[0])] = int(parts[1])
    return [pid for pid, parent in found.items() if parent not in found]


def repeats(box):
    box.model.plans = {"PLAN-TWICE": [[ask("Same question?")], [ask("\n  Same question? \n", [])], [ask("Another question?")]]}
    main = box.run("PLAN-TWICE")
    check("the same question in one task is asked once, a new one is asked", len(box.calls()) == 2, len(box.calls()))
    answers = results(main[-1])
    check("the repeat gets the earlier answer and is told so",
          len(answers) == 3 and "already asked" in answers[1] and "STAND-IN ANSWER" in answers[1], answers)
    check("the repeat is in the list", [line.split("\t")[2] for line in box.listed()[-3:]] == ["answered", "repeat", "answered"])

    code = "Is this right?\nif x:\n    a()\n"
    box.model.plans = {"PLAN-INDENTED": [[ask(f"{code}    b()")], [ask(f"{code}b()")]]}
    main = box.run("PLAN-INDENTED")
    check("two questions that differ only in white space inside are two questions",
          len(box.calls()) == 2 and "already asked" not in "".join(results(main[-1])), results(main[-1]))

    box.model.plans = {"PLAN-BOTH": [[ask("At one moment?"), ask("At one moment?")]]}
    main = box.run("PLAN-BOTH")
    check("the same question twice at one moment is one call", len(box.calls()) == 1, len(box.calls()))
    check("and both get the answer", [("STAND-IN ANSWER" in one) for one in results(main[-1])] == [True, True], results(main[-1]))

    # Not asked again either: a model stuck in a loop would wait for the time limit over and over.
    box.model.plans = {"PLAN-ERROR": [[ask("Same question?")], [ask("Same question?")]]}
    main = box.run("PLAN-ERROR", mode="error")
    check("a question that failed is not asked again in the same task", len(box.calls()) == 1, len(box.calls()))
    check("and the model is told", "already asked" in results(main[-1])[-1], results(main[-1]))


def fail(command="exit 3"):
    return ("bash", {"command": command, "description": "A check that fails"})


def reminder(box):
    code = f"import {{ REMINDER }} from {json.dumps(str(REPO / 'helper-state.mjs'))}; process.stdout.write(REMINDER)"
    words = subprocess.run(["node", "--input-type=module", "-e", code], capture_output=True, text=True, check=True).stdout
    passes = ("bash", {"command": "true", "description": "Another command, which passes"})

    def told(main):
        return [words in one for one in results(main[-1])]

    box.model.plans = {"PLAN-FAILS": [[fail()], [fail()], [fail()], [fail()], [fail()]]}
    main = box.run("PLAN-FAILS")
    check("the 2nd and the 5th failure of a command bring the reminder to ask, the others do not",
          bool(words) and told(main) == [False, True, False, False, True], results(main[-1]))
    main = box.run("PLAN-FAILS", variant="max")
    check("without ultracode no failed command brings it", told(main) == [False] * 5, results(main[-1]))
    # A model that is stuck looks around between two runs of its check.
    box.model.plans = {"PLAN-BETWEEN": [[fail()], [passes], [fail("exit 4")], [fail()]]}
    main = box.run("PLAN-BETWEEN")
    check("other commands in between do not start the count anew", told(main) == [False, False, False, True], results(main[-1]))
    # Fails, passes, fails: the file counts the runs.
    turns = 'n=$(cat reminder-runs 2>/dev/null || echo 0); echo $((n + 1)) > reminder-runs; [ "$n" -eq 1 ]'
    box.model.plans = {"PLAN-PASSED": [[fail(turns)], [fail(turns)], [fail(turns)]]}
    main = box.run("PLAN-PASSED")
    check("a run of the same command that passes does", told(main) == [False, False, False], results(main[-1]))
    # The project check has its own rule for what to do when it ends with a status above 0.
    own = f"'{box.script('bin/green-code', 'exit 3')}' check --max-seconds 60 'the change'"
    box.model.plans = {"PLAN-OWN": [[fail(own)], [fail(own)], [fail(own)]]}
    main = box.run("PLAN-OWN")
    check("green-code's own check is not counted", told(main) == [False, False, False], results(main[-1]))
    box.model.plans = {"PLAN-ASKED": [[fail()], [ask("Why does it fail?")], [fail()]]}
    main = box.run("PLAN-ASKED")
    check("so does a question", told(main) == [False, False, False] and len(box.calls()) == 1, results(main[-1]))


def refusals(box):
    before = len(box.listed())
    cases = {
        "a file outside the start folder": (["../outside/private.txt"], "is outside the folder"),
        "a file outside, by its full path": ([str(box.folder / "outside/private.txt")], "is outside the folder"),
        "a link that leads outside": (["link-out.txt"], "is outside the folder"),
        "a .env file": ([".env"], "keys or passwords"),
        "a link to a .env file": (["link-env.txt"], "keys or passwords"),
        "a file git ignores": (["dist/out.js"], "ignored by git"),
        "a file in a repository git ignores": (["vendor/lib/c.js"], "ignored by git"),
        "a file git cannot answer for": (["broken/d.js"], "Git could not say"),
        "the folder of git": ([".git/config"], "keys or passwords"),
        "a folder": (["src"], "not a regular file"),
        "a file that is not there": (["what is my secret question.txt"], "There is no file"),
        "a file that is not text": (["picture.png"], "not a text file"),
        "a file that is too long": (["long.txt"], "60,000 characters"),
        "a file that is far too long": (["huge.txt"], "longer than 60,000 characters"),
        "two files that are too long together": (["half.txt", "other-half.txt"], "60,000 characters"),
        "four files": (["b.md", "b.md", "b.md", "b.md"], "at most 3 files"),
        "a good file next to a bad one": (["b.md", ".env"], "keys or passwords"),
    }
    wrong = {
        "an unknown helper": (ask(helper="codex"), "no such helper"),
        "a helper that is only a word of the language": (ask(helper="constructor"), "no such helper"),
        "no question": (ask("  "), "question is empty"),
        "files that are no text": ((TOOL, {**ask()[1], "files": {"a": 1}}), "as one text"),
        # The chat shows no lists, so the person could not see what would leave.
        "files as a list": ((TOOL, {**ask()[1], "files": ["b.md"]}), "as one text"),
        "no arguments": ((TOOL, {}), "no such helper"),
    }
    wanted = {name: (ask(f"Question {i}?", files), why) for i, (name, (files, why)) in enumerate(cases.items())} | wrong
    box.model.plans = {"PLAN-REFUSED": [[call] for call, _ in wanted.values()]}
    main = box.run("PLAN-REFUSED")
    check("a refused call never starts the stand-in", not box.calls(), box.calls())
    answers = results(main[-1])
    check("every refused call gets an answer", len(answers) == len(wanted), box.output)
    for (name, (_, why)), answer in zip(wanted.items(), answers):
        check(f"{name}: a plain sentence that says so",
              re.fullmatch(r"[A-Z][^\n]*\.", answer) and why in answer and "Nothing was asked." in answer, answer)
    lines = box.listed()[before:]
    check("refused calls are in the list", len(lines) == len(wanted) and all("\trefused\t" in line for line in lines), lines)
    check("without names from outside the folder or names that are none",
          not re.search(r"private|secret question|outside|constructor", "\n".join(lines)), lines)

    box.model.plans = {"PLAN-UMLAUTS": [[ask("Why?", ["", " umlauts.txt ", ""])]]}
    box.run("PLAN-UMLAUTS")
    check("characters are counted, not bytes, and empty lines are no files",
          len(box.calls()) == 1 and "ü" * 50000 in box.calls()[0]["input"], box.output)

    # The plugin asks git between the check of a file and the reading of it, so this git can change the files right then.
    (box.project / "swapped").mkdir()
    (box.project / "swapped/private.txt").write_text("inside\n")
    (box.project / "grown.txt").write_text("short\n")
    git = box.script("bin/git", f"""'{shutil.which("git")}' "$@"; code=$?
        case "$*" in
            *" check-ignore -q "*/swapped/private.txt) mv '{box.project}/swapped' '{box.folder}/was'; ln -s ../outside '{box.project}/swapped' ;;
            *" check-ignore -q "*/grown.txt) head -c 200000 /dev/zero | tr '\\0' y > '{box.project}/grown.txt' ;;
        esac
        exit $code""")
    box.model.plans = {"PLAN-CHANGED": [[ask("One?", ["swapped/private.txt"])], [ask("Two?", ["grown.txt"])]]}
    main = box.run("PLAN-CHANGED")
    git.unlink()
    got = results(main[-1])
    check("a folder that became a link after the check: nothing from outside leaves",
          not any("outside" in call["input"] for call in box.calls()) and "not a text file" in got[0], got)
    check("a file that grew after the check does not leave",
          not any("Two?" in call["input"] for call in box.calls()) and "Nothing was asked." in got[1], got)


def surroundings(box):
    box.model.plans = {"PLAN-FILE": [[ask("Why?", ["note.txt"])]]}
    plain = box.folder / "plain"
    plain.mkdir()
    (plain / "note.txt").write_text("text of note\n")
    box.run("PLAN-FILE", folder=plain)
    check("in a folder without git a file goes along", len(box.calls()) == 1 and "text of note" in box.calls()[0]["input"], box.output)

    # Three repositories inside each other, and only the one in the middle ignores the innermost.
    inner = plain / "app/vendor/lib"
    inner.mkdir(parents=True)
    (plain / "app/.gitignore").write_text("vendor/\n")
    (inner / "c.js").write_text("vendored\n")
    for folder in (plain / "app", inner):
        subprocess.run(["git", "init", "-q", str(folder)], check=True, stdin=subprocess.DEVNULL)
    box.model.plans["PLAN-MIDDLE"] = [[ask("Why?", ["app/vendor/lib/c.js"])]]
    main = box.run("PLAN-MIDDLE", folder=plain)
    check("a file that only a repository in the middle ignores is refused",
          not box.calls() and "ignored by git" in "".join(results(main[-1])), results(main[-1]))

    copy = box.folder / "copy"
    copy.mkdir()
    for name in ("green-helper.mjs", "helper-state.mjs"):
        shutil.copy(REPO / name, copy)
    main = box.run("PLAN-FILE", folder=plain, plugin=copy)
    check("no helper without the watch", not box.calls() and "could not be asked" in "".join(results(main[-1])), results(main[-1]))
    # An installed copy is written by the launcher and may have lost the right to be started.
    (copy / "helper-watch").write_text((REPO / "helper-watch").read_text())
    box.run("PLAN-FILE", folder=plain, plugin=copy)
    check("a watch that is only a readable file does", len(box.calls()) == 1, box.output)

    # A watch that never does anything but wait for the end of the engine.
    (copy / "helper-watch").write_text("while kill -0 $1; do sleep 1; done\n")
    began = time.monotonic()
    main = box.run("PLAN-FILE", folder=plain, plugin=copy, mode="stubborn")
    took = time.monotonic() - began
    call = box.calls()[0]
    check("a watch that fails: the plugin ends the helper itself",
          "did not answer within" in "".join(results(main[-1])) and took < 30 and gone_within([call["pid"], *call["children"]], 3),
          (took, results(main[-1])))

    kept = box.folder / "kept.log"
    box.list.rename(kept)
    before = kept.read_text()
    box.list.symlink_to(kept)
    main = box.run("PLAN-FILE", folder=plain)
    check("a list that is a link: nothing is asked and nothing is written",
          not box.calls() and "cannot be written" in "".join(results(main[-1])) and kept.read_text() == before, results(main[-1]))
    box.list.unlink()
    kept.rename(box.list)
    box.list.chmod(0o644)
    box.run("PLAN-FILE", folder=plain)
    check("a list others could read is closed to them again", stat.S_IMODE(box.list.stat().st_mode) == 0o600)
    # Nothing stops the account of the system itself from writing.
    if os.geteuid():
        box.list.chmod(0o400)
        box.list.parent.chmod(0o500)
        main = box.run("PLAN-FILE", folder=plain)
        box.list.parent.chmod(0o700)
        box.list.chmod(0o600)
        check("a list that cannot be written: nothing is asked",
              not box.calls() and "cannot be written" in "".join(results(main[-1])), results(main[-1]))


def approval(box):
    rules = json.dumps({"edit": "ask", "bash": "ask", TOOL: "ask"})
    box.model.plans = {"PLAN-ASK": [[ask()]]}
    before = len(box.listed())
    main = box.run("PLAN-ASK", auto=False, OPENCODE_PERMISSION=rules)
    check("auto-approve off: it asks, and a no starts nothing", not box.calls() and f"permission requested: {TOOL}" in box.output, box.output)
    check("the no is a sentence the model can read", "not allowed" in "".join(results(main[-1])), results(main[-1]))
    check("and is in the list", [line.split("\t")[2] for line in box.listed()[before:]] == ["refused"], box.listed()[before:])
    box.run("PLAN-ASK", auto=True, OPENCODE_PERMISSION=rules)
    check("auto-approve on: it does not ask", len(box.calls()) == 1 and "permission requested" not in box.output, box.output)


def answers(box):
    box.model.plans = {"PLAN-ANSWER": [[ask()]]}

    def given(mode):
        main = box.run("PLAN-ANSWER", mode=mode)
        got = results(main[-1])
        check(f"{mode}: the run goes on", len(got) == 1 and box.code == 0 and "STUB DONE" in box.output, box.output)
        return "".join(got), box.listed()[-1].split("\t")[2]

    text, outcome = given("error")
    check("is_error is a failure, with the reason on one line",
          "could not answer (Your limit is reached)" in text and outcome == "failed", (text, outcome))
    text, outcome = given("error-exit")
    check("so it is with an exit code", "could not answer (Not signed in)" in text and outcome == "failed", (text, outcome))
    for mode in ("garbage", "empty", "flood"):
        text, outcome = given(mode)
        check(f"{mode} is a failure in one sentence", "\n" not in text and "alone" in text and outcome == "failed", (text, outcome))
    text, outcome = given("long")
    check("a long answer is cut and says so", 4000 <= text.count("x") < 4100 and len(text) < 4300 and "was cut" in text, len(text))
    check("the list has its full length", box.listed()[-1].split("\t")[5] == "100000 in", box.listed()[-1])
    text, outcome = given("controls")
    check("control characters are out, new lines and tabs stay", text.endswith("beforered after\n\tsecond line"), repr(text))
    text, outcome = given("hand-off")
    check("a HAND-OFF line is renamed", not re.search(r"(?m)^\W*HAND-OFF", text) and "Changed:" in text, text)


def time_limit(box):
    box.model.plans = {"PLAN-SLOW": [[ask()]]}
    for mode in ("sleep", "stubborn"):
        began = time.monotonic()
        main = box.run("PLAN-SLOW", mode=mode)
        took = time.monotonic() - began
        got = "".join(results(main[-1]))
        call = box.calls()[0]
        check(f"{mode}: ended after the time limit", f"did not answer within {LIMIT} seconds" in got and took < 30, (took, got, box.output))
        check(f"{mode}: nothing of it is left", gone_within([call["pid"], *call["children"]], 3), call)
        check(f"{mode}: the list says timeout", box.listed()[-1].split("\t")[2] == "timeout", box.listed()[-1])
    # What leads a group of its own is out of reach, and it holds the output of the helper open.
    began = time.monotonic()
    main = box.run("PLAN-SLOW", mode="left-behind")
    took = time.monotonic() - began
    left = box.calls()[0]["children"][0]
    check("a helper that leaves something running behind: its answer comes all the same, and soon",
          "STAND-IN ANSWER" in "".join(results(main[-1])) and alive(left) and took < 30, (took, alive(left), results(main[-1])))
    if alive(left):
        os.kill(left, signal.SIGKILL)
    # The model picks the words of the call, and none of them is the limit.
    box.model.plans = {"PLAN-SLOW": [[(TOOL, {**ask()[1], "seconds": 1, "limit": 1})]]}
    main = box.run("PLAN-SLOW", mode="sleep")
    check("the model cannot change the limit", f"within {LIMIT} seconds" in "".join(results(main[-1])), results(main[-1]))


def engine_killed(box):
    box.model.plans = {"PLAN-KILLED": [[ask("Why?", ["b.md"])]]}
    long = {"options": {"seconds": 60}}
    for name, mode, number in (
        ("killed", "sleep", signal.SIGKILL), ("told to stop", "sleep", signal.SIGTERM), ("interrupted", "sleep", signal.SIGINT),
        ("killed under a helper that does not listen", "stubborn", signal.SIGKILL),
    ):
        before = len(box.listed())
        engine = box.start(["run", "--auto", "--variant", "ultracode", "PLAN-KILLED"], mode=mode, out=subprocess.DEVNULL, **long)
        calls = box.calls(1, 60)
        if not calls:
            check(f"{name}: the stand-in started", False)
            engine.terminate()
            engine.wait()
            continue
        call = calls[0]
        pid = int(box.engine_pid.read_text())
        watch = watches(call["pid"])
        check(f"{name}: the stand-in runs below the engine, with one watch",
              alive(call["pid"]) and call["engine"] == pid and len(watch) == 1, (call, pid, watch))
        os.kill(pid, number)
        check(f"{name}: the stand-in is gone within 5 seconds", gone_within([call["pid"], *call["children"]], 5), call)
        check(f"{name}: the watch is gone too", gone_within(watch, 4), watch)
        check(f"{name}: and the empty folder", not os.path.exists(call["folder"]), call["folder"])
        engine.wait()
        lines = box.listed()[before:]
        check(f"{name}: the call is in the list all the same",
              len(lines) == 1 and lines[0].split("\t")[1:4] == ["claude", "failed", "-"] and lines[0].endswith("\tb.md"), lines)


def watch_alone(box):
    """The watch without an engine. It runs with the bash the engine would find."""
    log = box.folder / "watch.log"
    env = {"PATH": f"{box.folder / 'bin'}:/usr/bin:/bin", "HELPER_LOG": str(log), "HELPER_LINE": "one line"}

    def ended(dead, **own):
        """Whether the watch of an engine that is gone ends this process. The watch itself has ended then too."""
        process = subprocess.Popen(["sleep", "60"], **own)
        watch = 'umask 022; exec bash "$@"'
        subprocess.run(["bash", "-c", watch, "watch", str(REPO / "helper-watch"), str(dead.pid), str(process.pid), "60"], env=env, timeout=20)
        try:
            process.wait(0.5)
            return True
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
            return False

    # A program that started green-code and never asks how it ended leaves a dead engine behind.
    # kill -0 still finds that one.
    with subprocess.Popen(["sleep", "0"]) as dead:
        time.sleep(0.5)
        check("an engine that is dead but not collected counts as gone", ended(dead, start_new_session=True))
        check("a list that is gone is made anew, for this account alone",
              log.read_text() == "one line\n" and stat.S_IMODE(log.stat().st_mode) == 0o600, oct(log.stat().st_mode))
        target = box.folder / "target.txt"
        target.write_text("")
        log.unlink()
        log.symlink_to(target)
        check("the watch does not write through a link", ended(dead, start_new_session=True) and target.read_text() == "", target.read_text())
        # The helper led a group. A process with its number that leads none got the number later.
        check("the watch leaves a stranger with the helper's number alone", not ended(dead))


def nested(box):
    names = "env | grep '^GREEN_CODE' | cut -d = -f 1 | sort"
    # GREEN_CODE_TOKEN is not the plugin's: the test planted it.
    wanted = ["GREEN_CODE_BELOW", "GREEN_CODE_TOKEN"]
    show = ("bash", {"command": f"{names}; echo mark=$GREEN_CODE_BELOW", "description": "Show it"})
    again = ("bash", {"command": "opencode run --auto --variant ultracode BELOW", "description": "Start again"})
    # Its own number in the variable is all a nested start could make up without touching the mark.
    trick = ("bash", {"command": "export GREEN_CODE_ULTRA=$$; exec opencode run --auto --variant ultracode BELOW", "description": "Try"})
    # Without the mark too. It is no lock, but the names of the helpers are gone as well.
    unmarked = ("bash", {"command": f"env -u GREEN_CODE_BELOW bash -c '{trick[1]['command']}'", "description": "Try again"})
    box.model.plans = {"PLAN-NESTED": [[show], [again], [trick], [unmarked]], "BELOW": [[ask()]]}
    seen = box.folder / "mcp-names"
    box.mcp = {"names": {"type": "local", "command": [str(box.script("bin/show-names", f"{names} > '{seen}'"))], "enabled": True, "timeout": 2000}}
    main = box.run("PLAN-NESTED")
    box.mcp = {}
    shown = results(main[-1])[0] if main else ""
    check("a command the model runs has the mark and nothing of the permission", shown.split() == [*wanted, "mark=1"], shown)
    shown = seen.read_text() if seen.exists() else ""
    check("so has an MCP server the engine starts", shown.split() == wanted, shown)
    below = [body for body in main if any(message["role"] == "user" and "BELOW" in message_text(message) for message in body["messages"])]
    check("an engine below has no tool", len(below) >= 3 and not any(TOOL in tools(body) for body in below), len(below))
    check("and starts no helper", not box.calls(), box.calls())


class Served:
    """One engine that lives through several messages, as the full screen does."""

    def __init__(self, box, **settings):
        self.box = box
        self.log = box.folder / "serve.log"
        with self.log.open("w") as out:
            self.engine = box.start(["serve", "--hostname", "127.0.0.1", "--port", "0"], out=out, **settings)
        end = time.monotonic() + 40
        found = None
        while not found and time.monotonic() < end:
            found = re.search(r"listening on (http://127\.0\.0\.1:\d+)", self.log.read_text())
            time.sleep(0.1)
        if not found:
            self.stop()
            raise RuntimeError(f"The engine did not start to serve: {self.log.read_text()}")
        self.address = found[1]

    def post(self, path, body):
        request = urllib.request.Request(self.address + path, json.dumps(body).encode(), {"Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=60) as reply:
            return json.loads(reply.read() or b"null")

    def chat(self):
        return self.post("/session", {"permission": [{"permission": "*", "pattern": "*", "action": "allow"}]})["id"]

    def say(self, chat, text, variant=None):
        """Sends one message and gives back the requests it made."""
        before = len(self.box.model.requests)
        self.post(f"/session/{chat}/message", {
            "parts": [{"type": "text", "text": text}], "model": {"providerID": "ollama", "modelID": "stub"},
            **({"variant": variant} if variant else {}),
        })
        return [body for _, body in self.box.model.requests[before:] if body.get("tools")]

    def stop(self):
        pid = int(self.box.engine_pid.read_text())
        if alive(pid):
            os.kill(pid, signal.SIGTERM)
        try:
            self.engine.wait(10)
        except subprocess.TimeoutExpired:
            os.kill(pid, signal.SIGKILL)
            self.engine.wait()


def one_screen(box, words):
    """The effort changes from message to message in one engine."""
    task = ("task", {"description": "Look", "prompt": "HELPER-CHAT", "subagent_type": "general"})
    write = ("bash", {"command": "echo hello", "description": "Say hello"})
    box.model.plans = {
        "ASK": [[ask()]],
        "SUBAGENT": [[ask("Shared?")], [task]], "HELPER-CHAT": [[ask("Shared?")], [ask("Of its own?")]],
        "FULL": [{"calls": [write], "tokens": 64000}],
    }
    served = Served(box, options={"seconds": 60})
    try:
        chat = served.chat()
        main = served.say(chat, "ASK", "max")
        check("one chat, max: no tool", main and TOOL not in tools(main[0]))
        got = results(main[-1])
        check("a call all the same is turned away and starts nothing", not box.calls() and len(got) == 1, got)
        main = served.say(chat, "ASK", "ultracode")
        check("then ultracode: the tool is there and works", TOOL in tools(main[0]) and len(box.calls()) == 1, results(main[-1]))
        main = served.say(chat, "ASK", "ultracode")
        check("the next message is a new task: the same question is asked again", len(box.calls()) == 2, len(box.calls()))
        main = served.say(chat, "ASK", "low")
        check("then low: no tool and no instruction",
              TOOL not in tools(main[0]) and words not in "".join(system(main[0])) and len(box.calls()) == 2)
        main = served.say(chat, "ASK")
        check("then no effort: no tool", TOOL not in tools(main[0]) and len(box.calls()) == 2)

        main = served.say(served.chat(), "SUBAGENT", "ultracode")
        below = [body for body in main if "HELPER-CHAT" in message_text(body["messages"][-1]) or
                 any("HELPER-CHAT" == message_text(message).strip() for message in body["messages"] if message["role"] == "user")]
        got = results(below[-1]) if below else []
        check("a chat the model opened belongs to the same task: no second call for the same question",
              len(box.calls()) == 4 and len(got) == 2 and "already asked" in got[0] and "STAND-IN ANSWER" in got[1], (len(box.calls()), got))

        for effort in ("max", "ultracode"):
            main = served.say(served.chat(), "FULL", effort)
            after = [body for body in main if not any(
                message["role"] == "user" and "FULL" in message_text(message) for message in body["messages"])]
            check(f"{effort}: the engine shortened the chat and went on by itself", len(after) == 1, len(main))
            if after:
                check(f"{effort}: that request {'has no tool' if effort == 'max' else 'has the tool and the instruction'}",
                      (TOOL in tools(after[0]), system(after[0])[0].endswith(words)) == ((effort == "ultracode"),) * 2,
                      tools(after[0]))

        served.post("/instance/dispose", {})
        before = len(box.calls())
        main = served.say(served.chat(), "ASK", "ultracode")
        check("the engine loaded its plugins again: the permission still holds",
              TOOL in tools(main[0]) and len(box.calls()) == before + 1, tools(main[0]))

        (box.stand_in / "mode").write_text("stubborn")
        before = len(box.calls())
        chat = served.chat()
        waiting = threading.Thread(target=lambda: served.say(chat, "ASK", "ultracode"), daemon=True)
        waiting.start()
        calls = box.calls(before + 1, 30)
        served.post(f"/session/{chat}/abort", {})
        call = calls[-1]
        check("stopping the work ends the helper", len(calls) == before + 1 and gone_within([call["pid"], *call["children"]], 5), call)
        waiting.join(20)
        end = time.monotonic() + 5
        while "\tfailed\t" not in box.listed()[-1] and time.monotonic() < end:
            time.sleep(0.1)
        check("and the call is in the list once", box.listed()[-1].split("\t")[2] == "failed", box.listed()[-2:])
        check("the engine goes on", alive(int(box.engine_pid.read_text())))
    finally:
        served.stop()


class Screen:
    """The full screen in a terminal of its own, with an effort remembered from the last time."""

    ROWS, COLUMNS = 40, 120
    # The engine paints with places and signs: go to a place, a sequence without a sign, or one sign.
    PAINT = re.compile(r"\x1b\[(\d+);(\d+)H|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[\]P_][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b.|(.)", re.DOTALL)

    def __init__(self, box, *words, remembered="ultracode", **settings):
        self.box = box
        self.painted = b""
        self.effort = box.folder / "state/opencode/model.json"
        self.effort.parent.mkdir(exist_ok=True)
        self.effort.write_text(json.dumps({"recent": [], "favorite": [], "variant": {"ollama/stub": remembered} if remembered else {}}))
        self.terminal, inside = pty.openpty()
        fcntl.ioctl(inside, termios.TIOCSWINSZ, struct.pack("HHHH", self.ROWS, self.COLUMNS, 0, 0))
        self.engine = box.start([*words], terminal=inside, TERM="xterm-256color", **settings)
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

    def wait_for(self, text, seconds=40):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if text in self.shown():
                time.sleep(0.5)
                return True
            time.sleep(0.2)
        return False

    def gone_within(self, text, seconds):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if text not in self.shown():
                return True
            time.sleep(0.2)
        return False

    def row_with(self, text):
        return next((row for row in self.shown().splitlines() if text in row), "")

    def keys(self, *keys):
        """Key by key: what arrives in one piece is taken for pasted text."""
        for key in keys:
            os.write(self.terminal, key.encode())
            time.sleep(0.05)
        time.sleep(1)

    def command(self, word):
        self.keys(*word, "\r")

    def close(self):
        """The person closes the window."""
        os.close(self.terminal)

    def stop(self):
        try:
            self.engine.wait(10)
        except subprocess.TimeoutExpired:
            os.kill(int(self.box.engine_pid.read_text()), signal.SIGKILL)
            self.engine.wait()
        self.effort.unlink()


def full_screen(box):
    """A person at the screen with auto-approve off, who then closes the window while the helper works."""
    box.model.plans = {"PLAN-SCREEN": [[ask("Why does it fail?", ["src/a.js", "b.md"])]]}
    before = len(box.listed())
    screen = Screen(box, "--prompt", "PLAN-SCREEN", mode="stubborn", options={"seconds": 60}, OPENCODE_PERMISSION=json.dumps({TOOL: "ask"}))
    try:
        asked = screen.wait_for(f"Call tool {TOOL}")
        shown = screen.shown()
        check("the screen asks the person first", asked and not box.calls(), shown)
        check("and shows the question and every file that would leave",
              all(words in shown for words in ("Why does it fail?", "src/a.js", "b.md")), shown)
        os.write(screen.terminal, b"\r")
        calls = box.calls(1, 20)
        check("a yes starts the helper", len(calls) == 1 and "text of a" in calls[0]["input"] and "text of b" in calls[0]["input"], screen.shown())
        screen.close()
        if calls:
            check("closing the window ends the helper", gone_within([calls[0]["pid"], *calls[0]["children"]], 5), calls[0])
            check("and its watch", gone_within(watches(calls[0]["pid"]), 4))
    finally:
        screen.stop()
    lines = box.listed()[before:]
    check("the call is in the list", len(lines) == 1 and lines[0].endswith("\tsrc/a.js, b.md"), lines)


def effort_levels(box):
    """The efforts as a person sees and picks them, and what becomes of the names from before."""
    screens = box.folder / "tui.json"
    screens.write_text(json.dumps({"plugin": [str(REPO / name) for name in ("green-look.tsx", "green-config.tsx")]}))
    renamed = "fast is now called low."
    kept = box.folder / "state/opencode/model.json"

    @contextmanager
    def on_screen(name, *words, **settings):
        screen = Screen(box, *words, OPENCODE_TUI_CONFIG=str(screens), **settings)
        try:
            check(f"{name}: the screen is there", screen.wait_for("ctrl+p commands"), screen.shown())
            yield screen
        finally:
            screen.close()
            screen.stop()

    def in_box(screen, effort):
        """Whether the row under the typing box names this effort, or none."""
        return re.search(rf"^ +Build{f' · {effort}' if effort else ''} {{2,}}Stub · Stub", screen.shown(), re.M) is not None

    def told(screen, words, seconds=10):
        """Whether a message says this. A long one goes on in the next row."""
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if words in re.sub(r"[┃\s]+", " ", screen.shown()):
                return True
            time.sleep(0.2)
        return False

    def in_menu(screen):
        """What the Effort row of the settings menu says. The menu is closed again."""
        screen.command("/config")
        screen.keys(*"effort")
        row = screen.row_with("❯").split()
        screen.keys("\x1b")
        screen.keys("\x1b")
        return row[-1] if "Effort" in row else row

    code = f"""import {{ effortChoices }} from {json.dumps(str(REPO / 'config-state.mjs'))}
        const {{ values, notes }} = effortChoices({json.dumps(LEVELS)})
        console.log(JSON.stringify(values.map((value, at) => value + " " + notes[at])))"""
    wanted = json.loads(subprocess.run(["node", "--input-type=module", "-e", code], capture_output=True, text=True, check=True).stdout)

    with on_screen("nothing remembered", remembered=None) as screen:
        screen.command("/effort")
        shown = screen.shown()
        lines = [line.strip().removeprefix("● ") for line in shown.splitlines()]
        at = next((index for index, line in enumerate(lines) if line.startswith("low ")), 0)
        check("/effort lists the six levels in order", [line.split(" ")[0] for line in lines[at:at + 7]] == [*LEVELS, ""], shown)
        check("each with its whole note", lines[at:at + 6] == wanted, (shown, wanted))
        check("nothing picked is shown as max", "● max " in shown, shown)
        screen.keys("\x1b")
        check("in the settings menu too", in_menu(screen) == "max", screen.shown())
        check("and nothing is said about an old name", renamed not in screen.shown() and in_box(screen, None), screen.shown())
        screen.command("/effort")
        screen.keys(*"xhigh", "\r")
        check("a level picked in the list is the one of the box", in_box(screen, "xhigh") and "Effort: xhigh" in screen.shown(), screen.shown())
        check("and of the settings menu", in_menu(screen) == "xhigh", screen.shown())

    with on_screen("fast remembered", remembered="fast") as screen:
        check("a remembered fast is now low, and the person is told", told(screen, renamed) and in_box(screen, "low"), screen.shown())
        check("the program remembers the new name", json.loads(kept.read_text())["variant"] == {"ollama/stub": "low"}, kept.read_text())
        check("the message goes away", screen.gone_within(renamed, 20), screen.shown())
        # Through all levels and on to nothing picked, which is now the person's own pick.
        screen.keys(*["\x14"] * len(LEVELS))
        check("nothing picked later on stays, without another message",
              in_box(screen, None) and in_menu(screen) == "max" and renamed not in screen.shown(), screen.shown())

    with on_screen("low remembered", remembered="low") as screen:
        time.sleep(3)
        check("the new name stays without a message", in_box(screen, "low") and renamed not in screen.shown(), screen.shown())
    with on_screen("auto remembered", remembered="auto") as screen:
        time.sleep(3)
        check("a remembered auto is nothing picked, without a message", in_box(screen, None) and renamed not in screen.shown(), screen.shown())
        check("and shown as max", in_menu(screen) == "max", screen.shown())

    # Opening a chat puts the effort of its last message in the place of the remembered one.
    box.variants = OLD_LEVELS
    box.run("Say hello", variant="fast", plugin=None)
    box.variants = LEVELS
    for remembered in ("fast", "medium"):
        with on_screen(f"an old chat with fast, {remembered} remembered", "--continue", remembered=remembered) as screen:
            check("the person is told that the effort of the chat is now low", screen.wait_for("STUB DONE", 20) and told(screen, renamed), screen.shown())
            # The look reads the row under the box again with the next key.
            screen.keys("x")
            check("and the chat goes on with it", in_box(screen, "low"), screen.shown())

    # Without a helper ultracode cannot stay, and the message names what the settings menu shows then.
    for name, variants, shown_as in (("the levels", LEVELS, "max"), ("an old config", OLD_LEVELS, "auto")):
        box.variants = variants
        with on_screen(f"{name}, ultracode remembered and no helper", permission="no-helpers") as screen:
            said = f"ultracode is not available in this start. The effort is {shown_as}."
            check(f"the effort goes back to {shown_as}, and the message says so", told(screen, said), screen.shown())
            check("as the settings menu does", in_menu(screen) == shown_as, screen.shown())
    with on_screen("an old config, fast remembered", remembered="fast") as screen:
        time.sleep(3)
        check("fast stays fast while the model has it", in_box(screen, "fast") and renamed not in screen.shown(), screen.shown())
    box.variants = LEVELS


def engine_version():
    with tempfile.TemporaryDirectory() as folder:
        env = {"PATH": os.environ["PATH"], "HOME": os.environ["HOME"], "OPENCODE_DISABLE_AUTOUPDATE": "1",
               **{f"XDG_{name}_HOME": folder for name in ("CONFIG", "DATA", "STATE", "CACHE")}}
        try:
            done = subprocess.run(["opencode", "--version"], env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
        except (OSError, subprocess.TimeoutExpired):
            return None
        return done.stdout.strip()


def main():
    found = engine_version()
    if found != VERSION:
        print(f"helper checks: skipped, they need OpenCode {VERSION} and found {found or 'none'}")
        return 0
    if not shutil.which("node"):
        print("helper checks: skipped, they need node")
        return 0
    folder = Path(tempfile.mkdtemp(prefix="green-code-helper-tests.")).resolve()
    try:
        box = Box(folder)
        words = instruction()
        only = sys.argv[1:]
        for part, call in {
            "offers": lambda: offers(box, words), "one_call": lambda: one_call(box), "repeats": lambda: repeats(box),
            "reminder": lambda: reminder(box),
            "refusals": lambda: refusals(box), "surroundings": lambda: surroundings(box), "approval": lambda: approval(box),
            "answers": lambda: answers(box),
            "time_limit": lambda: time_limit(box), "engine_killed": lambda: engine_killed(box), "watch_alone": lambda: watch_alone(box),
            "nested": lambda: nested(box), "one_screen": lambda: one_screen(box, words), "full_screen": lambda: full_screen(box),
            "effort_levels": lambda: effort_levels(box),
        }.items():
            if not only or part in only:
                call()
        check("no helper and no watch is left of any engine", gone_within(box.left(), 5), box.left())
        check("the claude in PATH never ran", not box.wrong.exists(), box.wrong.read_text() if box.wrong.exists() else "")
        check(f"opencode is still {VERSION}", engine_version() == VERSION)
    finally:
        if os.environ.get("KEEP"):
            print(f"kept {folder}")
        else:
            shutil.rmtree(folder, ignore_errors=True)
    print(f"helper checks: {passed} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
