#!/usr/bin/env python3
"""What a model that is not green-code's own is sent, seen on the real engine.

A stand-in model server plays both green-code's own provider and a hosted one, so nothing leaves
the computer. Needs OpenCode 1.18.34 and node, and skips itself with exit 0 without them.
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
NOTES = "# Notes from Claude Code\n\nThe notes about the person are in this folder:\n\n/somewhere/private/notes\n"
RULES = "# Rules of the test\n\nKEEP-THIS-LINE-IN-EVERY-CHAT\n"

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
    """Answers every chat request with one short sentence and keeps what it was sent."""

    def __init__(self):
        self.requests = []
        model = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))))
                model.requests.append(body)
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


def text_of(message):
    content = message.get("content")
    if isinstance(content, list):
        return "\n".join(part.get("text", "") for part in content)
    return content or ""


def system_of(body):
    return "\n".join(text_of(message) for message in body["messages"] if message["role"] == "system")


def engine_version():
    if not shutil.which("opencode"):
        return ""
    return subprocess.run(["opencode", "--version"], capture_output=True, text=True, stdin=subprocess.DEVNULL).stdout.strip()


def main():
    found = engine_version()
    if found != VERSION or not shutil.which("node"):
        print(f"hosted checks: skipped, they need OpenCode {VERSION} (found {found or 'none'}) and node")
        return 0
    folder = Path(tempfile.mkdtemp(prefix="green-code-hosted-tests.")).resolve()
    try:
        model = Model()
        for name in ("kit", "project", "config", "data", "state", "cache"):
            (folder / name).mkdir()
        (folder / "kit/memory.md").write_text(NOTES)
        (folder / "rules.md").write_text(RULES)
        subprocess.run(["git", "init", "-q", str(folder / "project")], check=True, stdin=subprocess.DEVNULL)

        def provider(name):
            return {"name": name, "npm": "@ai-sdk/openai-compatible", "options": {"baseURL": model.address},
                    "models": {"stub": {"name": "Stub", "tool_call": True, "limit": {"context": 65536, "output": 8192}}}}

        (folder / "opencode.json").write_text(json.dumps({
            "$schema": "https://opencode.ai/config.json",
            "plugin": [str(REPO / "local-sampling.mjs")],
            # The kit's entry comes first, as it does after "green-code import".
            "instructions": [str(folder / "kit/memory.md"), "{env:GREEN_CODE_MEMORY}", str(folder / "rules.md")],
            "enabled_providers": ["ollama", "{env:GREEN_CODE_VENICE}"],
            "model": "ollama/stub", "small_model": "ollama/stub",
            "provider": {"ollama": provider("Own"), "hosted": provider("Hosted")},
        }))
        env = {
            "HOME": os.environ["HOME"], "PATH": os.environ["PATH"], "TERM": "dumb", "LANG": os.environ.get("LANG", "C.UTF-8"),
            "XDG_CONFIG_HOME": str(folder / "config"), "XDG_DATA_HOME": str(folder / "data"),
            "XDG_STATE_HOME": str(folder / "state"), "XDG_CACHE_HOME": str(folder / "cache"),
            "OPENCODE_DISABLE_AUTOUPDATE": "1", "OPENCODE_DISABLE_MODELS_FETCH": "1", "OPENCODE_DISABLE_CLAUDE_CODE": "1",
            "OPENCODE_CONFIG": str(folder / "opencode.json"), "OPENCODE_CONFIG_DIR": str(folder / "kit"),
        }

        def run(*words, **extra):
            model.requests.clear()
            done = subprocess.run(["opencode", "run", "--auto", *words, "say hello"], cwd=folder / "project", env={**env, **extra},
                                  capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=120)
            # The chat itself, not the request for its title.
            return [body for body in model.requests if body.get("tools")], done

        own, done = run()
        check("our own model answers", len(own) == 1 and "STUB DONE" in done.stdout, done.stdout + done.stderr)
        if own:
            check("our own model is told about the notes", NOTES.strip() in system_of(own[0]), system_of(own[0])[-600:])
            check("and gets the other instructions", "KEEP-THIS-LINE-IN-EVERY-CHAT" in system_of(own[0]))
            check("and our sampling settings", (own[0].get("temperature"), own[0].get("top_p")) == (0.7, 0.8), own[0].get("temperature"))

        other, done = run("--model", "hosted/stub")
        check("a provider the launcher did not name is not there", not other, [body.get("model") for body in other])

        other, done = run("--model", "hosted/stub", GREEN_CODE_VENICE="hosted")
        check("the named provider's model answers", len(other) == 1 and "STUB DONE" in done.stdout, done.stdout + done.stderr)
        if other:
            sent = json.dumps(other[0])
            check("it is not told about the notes", "Notes from Claude Code" not in sent and "/somewhere/private/notes" not in sent,
                  system_of(other[0])[-600:])
            check("nor where the kit's file is", "memory.md" not in sent)
            check("it gets the other instructions", "KEEP-THIS-LINE-IN-EVERY-CHAT" in system_of(other[0]))
            check("our sampling settings are not put on it", other[0].get("temperature") != 0.7 and other[0].get("top_p") != 0.8,
                  (other[0].get("temperature"), other[0].get("top_p")))

        index = folder / "index.md"
        index.write_text("- a line about a person THE-INDEX-LINE\n")
        other, done = run("--model", "hosted/stub", GREEN_CODE_VENICE="hosted", GREEN_CODE_MEMORY=str(index))
        check("an index that green-code names stays here too", len(other) == 1 and "THE-INDEX-LINE" not in json.dumps(other[0]),
              done.stdout + done.stderr)
        own, done = run(GREEN_CODE_MEMORY=str(index))
        check("and our own model still gets it", len(own) == 1 and "THE-INDEX-LINE" in system_of(own[0]), done.stdout + done.stderr)
        check(f"opencode is still {VERSION}", engine_version() == VERSION)
    finally:
        if os.environ.get("KEEP"):
            print(f"kept {folder}")
        else:
            shutil.rmtree(folder, ignore_errors=True)
    print(f"hosted checks: {passed} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
