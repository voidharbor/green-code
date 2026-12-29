#!/usr/bin/env python3
"""What the real engine does with the limits and the efforts in opencode.json.

A stand-in model server answers from a script, so nothing leaves the computer.
Needs OpenCode 1.18.34, and skips itself with exit 0 without it.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
VERSION = "1.18.34"
NOTICE = ("The last answer was cut off at its size limit, so this run ended before the work was finished. "
          "Ask again for what is left, in smaller steps.")
ENGINE_MOST = 32000  # the engine asks for no more than this, whatever the config says

passed = failed = 0


def check(name, good, detail=""):
    global passed, failed
    if good:
        passed += 1
        print(f"ok      {name}", flush=True)
    else:
        failed += 1
        print(f"FAILED  {name}{': ' + str(detail)[:1500] if detail != '' else ''}", flush=True)


class Model:
    """Plays its script in order: (how the answer ends, tokens read, tokens written).

    "command, then cut" is an answer that holds a whole tool call and is cut after it.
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
                model.requests.append(body)
                # Only the chat itself follows the script, not its title or its summary.
                end, read, written = model.script.pop(0) if body.get("tools") and model.script else ("stop", 10, 2)
                delta = {"role": "assistant", "content": "STUB"}
                with_command = end in ("tool_calls", "command, then cut")
                end = "length" if end == "command, then cut" else end
                if with_command:
                    arguments = json.dumps({"command": "true", "description": "nothing"})
                    delta = {"role": "assistant", "content": "", "tool_calls": [
                        {"index": 0, "id": "call_1", "type": "function", "function": {"name": "bash", "arguments": arguments}}]}
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                for piece, finish in ((delta, None), ({}, end)):
                    self.wfile.write(b"data: " + json.dumps({
                        "id": "x", "object": "chat.completion.chunk", "created": 1, "model": body["model"],
                        "choices": [{"index": 0, "delta": piece, "finish_reason": finish}],
                        "usage": {"prompt_tokens": read, "completion_tokens": written, "total_tokens": read + written},
                    }).encode() + b"\n\n")
                self.wfile.write(b"data: [DONE]\n\n")

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.address = f"http://127.0.0.1:{self.server.server_address[1]}/v1"


def engine_version():
    if not shutil.which("opencode"):
        return ""
    return subprocess.run(["opencode", "--version"], capture_output=True, text=True, stdin=subprocess.DEVNULL).stdout.strip()


def main():
    found = engine_version()
    if found != VERSION:
        print(f"limit checks: skipped, they need OpenCode {VERSION} (found {found or 'none'})")
        return 0
    ours = json.loads((REPO / "opencode.json").read_text())
    reserve = ours["compaction"]["reserved"]
    limits = {}
    for entry in ours["provider"]["ollama"]["models"].values():
        limits.setdefault(entry["limit"]["context"], entry["limit"])
    folder = Path(tempfile.mkdtemp(prefix="green-code-limit-tests.")).resolve()
    try:
        model = Model()
        for name in ("kit", "project", "config", "data", "state", "cache"):
            (folder / name).mkdir()
        subprocess.run(["git", "init", "-q", str(folder / "project")], check=True, stdin=subprocess.DEVNULL)
        env = {
            "HOME": os.environ["HOME"], "PATH": os.environ["PATH"], "TERM": "dumb", "LANG": os.environ.get("LANG", "C.UTF-8"),
            "XDG_CONFIG_HOME": str(folder / "config"), "XDG_DATA_HOME": str(folder / "data"),
            "XDG_STATE_HOME": str(folder / "state"), "XDG_CACHE_HOME": str(folder / "cache"),
            "OPENCODE_DISABLE_AUTOUPDATE": "1", "OPENCODE_DISABLE_MODELS_FETCH": "1", "OPENCODE_DISABLE_CLAUDE_CODE": "1",
            "OPENCODE_CONFIG": str(folder / "opencode.json"), "OPENCODE_CONFIG_DIR": str(folder / "kit"),
        }

        def run(limit, script, as_run=True, window_of=None, efforts=None, effort=None, named="stub"):
            """The chat requests, the summary requests, how each step ended, and the finished run.

            With window_of, the model is an entry of green-code's own for a window of that model,
            and the start names it the way the launcher does for a window a person picked.
            With efforts, the model is called `named` and has them, and the run asks for `effort`.
            """
            models = {"stub": {"name": "Stub", "tool_call": True, "limit": limit}}
            if efforts:
                models[named] = {"name": "Stub", "tool_call": True, "reasoning": True, "limit": limit, "variants": efforts}
            started = dict(env)
            if window_of:
                models = {window_of: {"name": "Stub", "tool_call": True, "limit": {**limit, "context": 1, "input": 1}},
                          "stub": {"id": window_of, **models["stub"]}}
                started["OPENCODE_CONFIG_CONTENT"] = json.dumps({"enabled_providers": ["ollama"], "model": "ollama/stub"})
            (folder / "opencode.json").write_text(json.dumps({
                "$schema": "https://opencode.ai/config.json", "compaction": ours["compaction"],
                "plugin": [str(REPO / "local-sampling.mjs")],
                "enabled_providers": ["ollama"], "model": f"ollama/{window_of or (named if efforts else 'stub')}",
                "small_model": "ollama/stub",
                "provider": {"ollama": {"name": "Own", "npm": "@ai-sdk/openai-compatible", "options": {"baseURL": model.address},
                                        "models": models}},
            }))
            model.requests.clear()
            model.script = list(script)
            # The launcher hands the engine its own process number in this way, with exec.
            start = 'export GREEN_CODE_RUN=$$; exec "$@"' if as_run else 'export GREEN_CODE_RUN=1; exec "$@"'
            words = ["--variant", effort] if effort else []
            done = subprocess.run(["sh", "-c", start, "sh", "opencode", "run", "--auto", "--format", "json", *words, "say hello"],
                                  cwd=folder / "project", env=started, capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=180)
            chats = [body for body in model.requests if body.get("tools")]
            summaries = [body for body in model.requests if "Here is the conversation so far" in json.dumps(body["messages"][-1])]
            ends = [json.loads(line)["part"].get("reason") for line in done.stdout.splitlines() if '"step_finish"' in line]
            return chats, summaries, ends, done

        for window, limit in sorted(limits.items()):
            label = f"a window of {window}"
            check(f"{label}: the whole window may be read", limit.get("input") == window, limit)
            edge = window - reserve
            chats, summaries, ends, done = run(limit, [("tool_calls", edge - 51, 50), ("stop", 200, 5)])
            check(f"{label}: the engine asks for the answer limit", bool(chats) and
                  {body.get("max_tokens") for body in chats} == {min(limit["output"], ENGINE_MOST)},
                  [body.get("max_tokens") for body in chats])
            check(f"{label}: a chat one token under {edge} goes on as it is", ends == ["tool-calls", "stop"] and not summaries,
                  f"{ends} {len(summaries)} {done.stderr[-600:]}")
            chats, summaries, ends, done = run(limit, [("tool_calls", edge - 50, 50), ("stop", 200, 5), ("stop", 200, 5)])
            check(f"{label}: at {edge} it is shortened", len(summaries) == 1, f"{ends} {len(summaries)} {done.stderr[-600:]}")

        # A window of a model as an entry of green-code's own: the server is asked for the model
        # itself, so nothing is loaded there, and the chat is shortened by the entry's own window.
        entries = ours["provider"]["ollama"]["models"]
        for name, entry in sorted(entries.items()):
            if "id" not in entry:
                continue
            window = entry["limit"]["context"]
            edge = window - reserve
            check(f"{name}: it is a window of a model that the list holds", entry["id"] in entries and "id" not in entries[entry["id"]],
                  entry["id"])
            chats, summaries, ends, done = run(entry["limit"], [("tool_calls", edge - 51, 50), ("stop", 200, 5)], window_of=entry["id"])
            check(f"{name}: the server is asked for {entry['id']}", bool(chats) and {body.get("model") for body in chats} == {entry["id"]},
                  [body.get("model") for body in chats] + [done.stderr[-400:]])
            check(f"{name}: a chat one token under {edge} goes on as it is", ends == ["tool-calls", "stop"] and not summaries,
                  f"{ends} {len(summaries)} {done.stderr[-600:]}")
            chats, summaries, ends, done = run(entry["limit"], [("tool_calls", edge - 50, 50), ("stop", 200, 5), ("stop", 200, 5)],
                                               window_of=entry["id"])
            check(f"{name}: at {edge} it is shortened, by its own window and not the model's", len(summaries) == 1,
                  f"{ends} {len(summaries)} {done.stderr[-600:]}")

        # The efforts. Each name makes the engine send one value that the model server takes, or
        # nothing, which lets the model decide. The engine gives a model efforts of its own by its
        # name, and none to one called qwen: ours must count for both kinds.
        limit = next(iter(limits.values()))
        efforts = next(iter(entries.values()))["variants"]
        check("every model of the machine has the same efforts", all(entry["variants"] == efforts for entry in entries.values()),
              {name: entry["variants"] for name, entry in entries.items() if entry["variants"] != efforts})

        def sent_with(effort, named):
            chats, summaries, ends, done = run(limit, [("stop", 100, 5)], efforts=efforts, effort=effort, named=named)
            return [body.get("reasoning_effort") for body in chats], f"{ends} {done.returncode} {done.stderr[-400:]}"

        for named in ("stub", "qwen-stub"):
            for effort, options in efforts.items():
                sent, detail = sent_with(effort, named)
                value = options.get("reasoningEffort")
                check(f"{named}, effort {effort}: the server is sent {value or 'nothing'}", sent == [value], f"{sent} {detail}")
            sent, detail = sent_with(None, named)
            check(f"{named}, no effort picked: the server is sent nothing, as it always was", sent == [None], f"{sent} {detail}")
        # Why the launcher turns the old names into the new ones: the engine takes a name it
        # does not know without a word, and the model would think where the caller asked for none.
        for old in ("fast", "auto"):
            sent, detail = sent_with(old, "qwen-stub")
            check(f"the engine does not know the old name {old}, and sends nothing for it", sent == [None], f"{sent} {detail}")

        # Nothing here stops this. It is why the answer limit must be far above what an answer needs.
        chats, summaries, ends, done = run(limit, [("length", 100, limit["output"])])
        check("an answer cut at the limit ends the run as if it were finished", ends == ["length"] and done.returncode == 0,
              f"{ends} {done.returncode} {done.stderr[-600:]}")
        check("and the run says so in one line on the error output", done.stderr.count(NOTICE + "\n") == 1, done.stderr[-600:])
        check("which leaves the output for programs as it was", NOTICE not in done.stdout, done.stdout[-300:])
        chats, summaries, ends, done = run(limit, [("length", 100, limit["output"])], as_run=False)
        check("a start that is not a run of ours says nothing", ends == ["length"] and NOTICE not in done.stderr, done.stderr[-600:])
        chats, summaries, ends, done = run(limit, [("stop", 100, 50)])
        check("a finished answer gets no such line", ends == ["stop"] and NOTICE not in done.stderr, done.stderr[-600:])
        chats, summaries, ends, done = run(limit, [("tool_calls", 100, 50), ("stop", 200, 5)])
        check("and neither does a finished run with a command in it", ends == ["tool-calls", "stop"] and NOTICE not in done.stderr,
              f"{ends} {done.stderr[-600:]}")
        chats, summaries, ends, done = run(limit, [("command, then cut", 100, limit["output"]), ("stop", 200, 5)])
        check("a cut answer that holds a whole command does not end the run, so nothing is said",
              ends == ["length", "stop"] and NOTICE not in done.stderr, f"{ends} {done.stderr[-600:]}")
    finally:
        shutil.rmtree(folder, ignore_errors=True)
    print(f"{passed} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
