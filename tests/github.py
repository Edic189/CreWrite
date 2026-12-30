"""A small stand-in for GitHub, to try the connection without the real one.

    python3 tests/github.py <folder> [port] [seconds that a token works]

Every bare repository in <folder>/<owner>/<name>.git is one that CreWrite may see. Then

    CREWRITE_GITHUB=http://127.0.0.1:<port> npm run tauri dev

Only a debug build of the app looks at that, and it forgets the account when it is closed.
On Android, "adb reverse tcp:<port> tcp:<port>" and "adb shell setprop debug.crewrite.github
http://127.0.0.1:<port>" do the same.
A code counts as typed once its page was opened.
"""

import base64, json, os, subprocess, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(sys.argv[1]).resolve()
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 8765
SECONDS = int(sys.argv[3]) if len(sys.argv) > 3 else 28800
WEB = f"http://127.0.0.1:{PORT}"
BACKEND = subprocess.check_output(["git", "--exec-path"], text=True).strip() + "/git-http-backend"
state = {"typed": False, "count": 0}


def token():
    return f"token-{state['count']}"


class GitHub(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def answer(self, status, body, kind="application/json", headers=()):
        body = body if isinstance(body, bytes) else (body if isinstance(body, str) else json.dumps(body)).encode()
        self.send_response(status)
        for name, value in (("Content-Type", kind), ("Content-Length", str(len(body))), *headers):
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def grant(self):
        state["count"] += 1
        self.answer(200, {"access_token": token(), "refresh_token": f"refresh-{state['count']}", "expires_in": SECONDS,
                          "refresh_token_expires_in": 15897600, "token_type": "bearer", "scope": ""})

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        fields = {name: values[0] for name, values in parse_qs(body.decode("latin1")).items()} if len(body) < 2000 else {}
        path = urlparse(self.path).path
        if path == "/login/device/code":
            state["typed"] = False
            self.answer(200, {"device_code": "device", "user_code": "WDJB-MJHT", "verification_uri": f"{WEB}/login/device",
                              "expires_in": 900, "interval": 1})
        elif path == "/login/oauth/access_token" and fields.get("grant_type") == "refresh_token":
            is_right = fields.get("refresh_token") == f"refresh-{state['count']}"
            self.grant() if is_right else self.answer(200, {"error": "bad_refresh_token"})
        elif path == "/login/oauth/access_token":
            self.grant() if state["typed"] else self.answer(200, {"error": "authorization_pending"})
        else:
            self.git(body)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/login/device":
            state["typed"] = True
            self.answer(200, "<h1>The code was typed.</h1>", "text/html")
        elif path.startswith("/api/"):
            if self.headers.get("Authorization") != f"Bearer {token()}":
                self.answer(401, {"message": "Bad credentials"})
            elif path == "/api/user":
                self.answer(200, {"login": "ana", "id": 7})
            elif path == "/api/user/installations":
                self.answer(200, {"total_count": 1, "installations": [{"id": 1}]})
            else:
                names = sorted(str(repo.relative_to(ROOT))[:-4] for repo in ROOT.glob("*/*.git"))
                self.answer(200, {"repositories": [{"full_name": name, "private": not name.endswith("public"),
                                                    "permissions": {"push": True}} for name in names]})
        elif path.startswith("/moved/"):
            self.answer(302, "", headers=[("Location", self.path.replace("/moved/", f"http://localhost:{PORT}/seen/"))])
        elif path.startswith("/seen/"):
            state["seen"] = self.headers.get("Authorization")
            self.answer(200, {"seen": state["seen"]})
        else:
            self.git(b"")

    def git(self, body):
        url = urlparse(self.path)
        login = base64.b64encode(f"x-access-token:{token()}".encode()).decode()
        if self.headers.get("Authorization") != f"Basic {login}":
            return self.answer(401, "", headers=[("WWW-Authenticate", 'Basic realm="GitHub"')])
        if not (ROOT / "/".join(url.path.split("/")[1:3])).is_dir():
            return self.answer(404, "Repository not found.", "text/plain")
        out = subprocess.run([BACKEND], input=body, stdout=subprocess.PIPE, env={
            **os.environ, "GIT_PROJECT_ROOT": str(ROOT), "GIT_HTTP_EXPORT_ALL": "1", "PATH_INFO": url.path,
            "QUERY_STRING": url.query, "REQUEST_METHOD": self.command, "REMOTE_USER": "ana",
            "CONTENT_TYPE": self.headers.get("Content-Type", ""), "CONTENT_LENGTH": str(len(body)),
            "GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "http.receivepack", "GIT_CONFIG_VALUE_0": "true",
        }).stdout
        head, _, rest = out.partition(b"\r\n\r\n")
        lines = dict(line.split(": ", 1) for line in head.decode().split("\r\n") if ": " in line)
        self.answer(int(lines.pop("Status", "200").split()[0]), rest, lines.pop("Content-Type", "text/plain"), lines.items())

    def log_message(self, *_):
        pass


print(f"GitHub stands at {WEB}", flush=True)
ThreadingHTTPServer(("127.0.0.1", PORT), GitHub).serve_forever()
