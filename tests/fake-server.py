"""A stand-in for the model server, for tests/run.sh only.

Usage: fake-server.py CONTROL_DIR

CONTROL_DIR/port         written here once the server is listening
CONTROL_DIR/requests     one JSON line for each request, written before it is answered
CONTROL_DIR/password     the password of the user anna
CONTROL_DIR/models       what /gate/models answers
CONTROL_DIR/delay        if present, seconds to wait before each answer
CONTROL_DIR/expired      if present, no token is accepted
CONTROL_DIR/no-logout    if present, signing out fails with status 500
CONTROL_DIR/chat         JSON list of chat replies, consumed in order. Each can set
                         status, text ({code} copies the part code), and tokens.
"""
import json
import pathlib
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs

control = pathlib.Path(sys.argv[1])
passwords = {"anna": (control / "password").read_text()}
invites = {"newbie": "invite-1234"}
tokens = {}
lock = threading.Lock()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def answer(self, status, body, headers=()):
        if isinstance(body, str):
            body = (body + "\n").encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        for name, value in headers:
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def note(self, form):
        entry = {
            "request": f"{self.command} {self.path}",
            "type": self.headers.get("Content-Type"),
            "auth": self.headers.get("Authorization"),
            "form": form,
        }
        if self.path == "/v1/chat/completions":
            entry["agent"] = self.headers.get("X-Green-Code-Agent")
        with lock, open(control / "requests", "a") as log:
            log.write(json.dumps(entry) + "\n")
        delay = control / "delay"
        if delay.exists():
            time.sleep(float(delay.read_text()))

    def user(self):
        scheme, _, token = (self.headers.get("Authorization") or "").partition(" ")
        if scheme != "Bearer" or (control / "expired").exists():
            return None
        return tokens.get(token)

    def do_GET(self):
        if self.path.startswith("/hang-up/"):
            self.close_connection = True
            return
        self.note({})
        if self.path == "/gate/health":
            return self.answer(200, "ok")
        if self.path == "/api/version":
            return self.answer(200, '{"version":"0.0.0"}')
        if self.path not in ("/gate/whoami", "/gate/models"):
            return self.answer(404, "not found")
        if not self.user():
            return self.answer(401, "not signed in")
        if self.path == "/gate/whoami":
            return self.answer(200, self.user())
        self.answer(200, (control / "models").read_bytes())

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode()
        if self.path == "/v1/chat/completions":
            return self.chat(json.loads(body))
        form = {key: values[0] for key, values in parse_qs(body, keep_blank_values=True).items()}
        self.note(form)
        if self.path == "/gate/logout":
            if (control / "no-logout").exists():
                return self.answer(500, "broken")
            if not self.user():
                return self.answer(401, "not signed in")
            tokens.pop(self.headers["Authorization"].partition(" ")[2])
            return self.answer(200, "signed out")
        if self.path != "/gate/login":
            return self.answer(404, "not found")
        self.login(form)

    def chat(self, body):
        self.note(body)
        if self.headers.get("Authorization") and not self.user():
            return self.answer(401, "not signed in")
        script = control / "chat"
        replies = json.loads(script.read_text()) if script.exists() else []
        reply = replies.pop(0) if replies else {}
        script.write_text(json.dumps(replies))
        status = reply.get("status", 200)
        if status == 0:
            self.close_connection = True
            return
        if status != 200:
            return self.answer(status, reply.get("text", "failure"), [("Location", "/gate/elsewhere")])
        system = body["messages"][0]["content"]
        code = system.splitlines()[1].split()[-1] if "\nPART " in system else ""
        text = reply.get("text", "CODE: {code}\nNONE").replace("{code}", code)
        self.answer(200, json.dumps({
            "choices": [{"message": {"content": text}}],
            "usage": {"prompt_tokens": reply.get("tokens", 42)},
        }))

    def login(self, form):
        name, password = form.get("username", ""), form.get("password", "")
        if name == "locked":
            return self.answer(429, "too many attempts, try again in 5 minutes")
        if name == "odd":
            return self.answer(400, "that username has a \x1b[31mletter that is not allowed")
        if name == "moved":
            return self.answer(302, "moved", [("Location", "/gate/elsewhere")])
        if name == "strange":
            return self.answer(200, "<html>Welcome to the hotel wifi</html>")
        if password and invites.get(name) == password:
            chosen = form.get("new_password")
            if chosen is None:
                return self.answer(202, "set-password")
            if not 10 <= len(chosen) <= 200:
                return self.answer(400, "the password must be 10 to 200 characters")
            passwords[name] = chosen
            del invites[name]
        elif not password or passwords.get(name) != password:
            return self.answer(401, "wrong username or password")
        token = f"tok-{name}-{len(tokens) + 1}-{time.time_ns()}"
        tokens[token] = name
        self.answer(200, token)


server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
(control / "port.new").write_text(str(server.server_port))
(control / "port.new").rename(control / "port")
server.serve_forever()
