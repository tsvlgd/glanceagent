#!/usr/bin/env python3
"""Record what an agent really sends, as a fixture for the conformance test.

  record_session.py claude   [folder]   signed in Claude Code, a short session with Haiku
  record_session.py opencode [folder]   OpenCode with a private server and a pretend model

Writes <folder>/<agent>-<version>.json (default: tests/fixtures). The session runs
in a temporary folder and this script answers every prompt itself. Claude Code
uses your account and keeps its usual history of the session; your settings,
hooks and plugins are not loaded. OpenCode gets a temporary home, so your own
server and settings are never touched.

A recording keeps the order, the structure and the few fields listed in KEEP.
Every other text is replaced by PRIVATE, ids are numbered, and paths are made up.
Read the file before you publish it.
"""
import base64
import fcntl
import getpass
import http.server
import json
import os
import pty
import re
import select
import shlex
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import termios
import threading
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PRIVATE = "PRIVATE"  # the conformance test looks for this word in what the adapters write
FOLDER = "/work/demo"
QUESTION = "Which snack for the trip?"

# Texts that stay as they are. Everything in them comes from the prompts below.
KEEP = {
    "claude-code": {"hook_event_name", "source", "reason", "via", "permission_mode", "tool_name", "notification_type",
                    "message", "error", "agent_type", "command", "description", "question", "header", "label",
                    "subagent_type", "status", "type"},
    "opencode": {"type", "name", "action", "resources", "save", "reply", "kind", "key", "title", "description", "label",
                 "value", "command", "question", "header", "path", "reason", "message", "source", "agent", "delivery", "status"},
}
IDS = {"session_id": "session", "agent_id": "agent", "agentId": "agent", "prompt_id": "prompt", "tool_use_id": "call",
       "sessionID": "session", "parentID": "session", "id": "id", "requestID": "id", "messageID": "message",
       "assistantMessageID": "message", "inboxID": "message", "shellID": "shell"}


class Scrubber:
    def __init__(self, agent, folder):
        self.keep, self.folder, self.ids, self.count = KEEP[agent], folder, {}, {}

    def id(self, key, value):
        if value not in self.ids:
            kind = IDS[key]
            self.count[kind] = self.count.get(kind, 0) + 1
            self.ids[value] = f"{kind}-{self.count[kind]}"
        return self.ids[value]

    def clean(self, value, key="", parent=""):
        if isinstance(value, dict):
            return {k: self.clean(v, k, key) for k, v in value.items()}
        if isinstance(value, list):
            return [self.clean(v, key, parent) for v in value]
        if not isinstance(value, str) or not value:
            return value
        if key in IDS:
            return self.id(key, value)
        if key in ("cwd", "directory", "file_path"):
            return value.replace(self.folder, FOLDER) if value.startswith(self.folder) else f"/{PRIVATE}"
        if key in ("prompt", "text"):  # text an agent submits by itself starts with a tag that names it
            tag = re.match(r"\s*<([a-z-]+)", value)
            if tag:
                return f"<{tag[1]}>{PRIVATE}</{tag[1]}>"
            return "A typed prompt" if (parent, key) in (("", "prompt"), ("payload", "text")) else PRIVATE
        if key not in self.keep:
            return PRIVATE
        value = re.sub(re.escape(os.path.dirname(self.folder)) + r"[^\s\]]*", f"/{PRIVATE}", value.replace(self.folder, FOLDER))
        value = re.sub(r"(?<![\w./~])~?/[\w.@+-][^\s\"'\]]*", lambda m: m[0] if m[0].startswith((FOLDER, f"/{PRIVATE}")) else f"/{PRIVATE}", value)
        return re.sub(r"[\w.+-]+@[\w-]+(\.[\w-]+)+|\b[a-z]+_[0-9A-Za-z]{16,}", PRIVATE, value)


class Claude:
    """What the user has in front of them after each hook event."""

    def __init__(self):
        self.state, self.waits, self.done = "idle", {}, False

    def see(self, e):
        name, who, given = e["hook_event_name"], e.get("agent_id", ""), e.get("tool_input") or {}
        if name == "UserPromptSubmit":
            self.done = False
        if name == "UserPromptSubmit" or (name == "PreToolUse" and not (who and self.done)):
            self.state = "working"  # what a subagent does after the main turn does not count
        if name == "PermissionRequest" or (name == "PreToolUse" and e["tool_name"] == "AskUserQuestion"):
            asked = (given.get("questions") or [{}])[0].get("question")
            self.waits[who] = asked or given.get("command") or os.path.basename(given.get("file_path", ""))
        elif name in ("PostToolUse", "PostToolUseFailure", "SubagentStop"):
            self.waits.pop(who, None)
        elif name in ("Stop", "Interrupt", "SessionEnd"):
            if not who and not (name == "Interrupt" and self.done):  # a subagent does not end the turn
                self.done = True
                self.state = {"Stop": "completed", "Interrupt": "idle", "SessionEnd": "ended"}[name]
            self.waits.pop(who, None)
        return e["session_id"]


class OpenCode:
    """The same for the events of one OpenCode session and its subagents."""

    def __init__(self):
        self.state, self.waits, self.tools, self.asked, self.done = "idle", {}, {}, {}, False

    def work(self, child):
        if not (child and self.done):  # what a subagent does after the main turn does not count
            self.state = "working"

    def see(self, e, child):
        d, name = e["data"], e["type"].removeprefix("session.")
        if name in ("execution.started", "step.started", "text.started", "tool.called") and not (child and name == "execution.started"):
            self.work(child)
        if name == "tool.input.started":
            self.tools[d["id"]] = d["name"]
        elif name == "tool.called" and self.tools.get(d["id"]) == "question":
            self.waits[d["id"]] = d["input"]["questions"][0]["question"]
        elif name == "permission.asked":
            self.asked[d["id"]] = d["source"]["id"]
            self.waits[d["source"]["id"]] = d["resources"][0]
        elif name == "form.created":
            form = d["form"]
            self.asked[form["id"]] = form["metadata"]["tool"]["id"]
            self.waits[self.asked[form["id"]]] = form["fields"][0]["description"]
        elif name in ("permission.replied", "form.replied", "form.cancelled"):
            self.work(child)
            self.waits.pop(self.asked.get(d.get("requestID") or d.get("id")), None)
        elif name in ("tool.success", "tool.failed"):
            self.waits.pop(d["id"], None)
        elif name == "deleted":
            self.state, self.waits = "ended", {}
        elif name.startswith("execution.") and not child:
            self.done = name != "execution.started"
            self.state = {"succeeded": "completed", "interrupted": "idle", "failed": "error"}.get(name.split(".")[1], self.state)


def step(at, session, truth, event):
    waits = list(truth.waits.values()) if truth.state != "ended" else []
    return {"at": round(at, 2), "session": session, "now": "waiting" if waits else truth.state, **({"waits": waits} if waits else {}), "event": event}


def save(agent, version, steps, folder, scrubber):
    head = {"agent": agent, "version": version, "recorded": time.strftime("%Y-%m-%d"),
            "about": "Made by scripts/record_session.py. now and waits: what the user has in front of them after the event."}
    text = json.dumps(head, indent=1)[:-2] + ',\n "steps": [\n  ' + ",\n  ".join(json.dumps(s, ensure_ascii=False) for s in steps) + "\n ]\n}\n"
    for private in {os.path.expanduser("~"), getpass.getuser(), socket.gethostname(), scrubber.folder, *(i for i in scrubber.ids if len(i) > 8)}:
        if private in text:
            where = text.index(private)
            sys.exit(f"The recording still holds private text: {text[max(0, where - 90):where + 60]}\nNothing was written.")
    path = os.path.join(folder, f"{agent}-{version}.json")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(text)
    print(f"{len(steps)} events in {path}. Read it before you publish it.")


# Claude Code: a real session in a pseudo terminal.

EVENTS = ("SessionStart UserPromptSubmit PreToolUse PostToolUse PostToolUseFailure PermissionRequest PermissionDenied Notification "
          "Stop StopFailure SubagentStart SubagentStop Interrupt PreCompact SessionEnd").split()


def hook(path):
    line = json.dumps({"at": time.time(), "event": json.load(sys.stdin)}) + "\n"
    with open(path, "a", encoding="utf-8") as fh:
        fh.write(line)


class Terminal:
    def __init__(self, folder, out):
        self.out, self.seen, self.text = out, 0, ""
        env = {k: v for k, v in os.environ.items() if not re.match("CLAUDE|ANTHROPIC_|AIMON_|GNOME_TERMINAL_|KITTY_", k)}
        env["TERM"] = "xterm-256color"
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            os.chdir(folder)
            os.execvpe("claude", ["claude", "--model", "haiku", "--permission-mode", "default", "--setting-sources", "project",
                                  "--strict-mcp-config"], env)
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", 45, 130, 0, 0))

    def watch(self, seconds):
        end = time.time() + seconds
        while time.time() < end:
            if select.select([self.fd], [], [], 0.1)[0]:
                try:
                    raw = os.read(self.fd, 65536).decode("utf-8", "replace")
                except OSError:  # it has exited
                    return
                self.text += re.sub(r"\x1b\[[0-9;?<>=]*[a-zA-Z]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b.", "", re.sub(r"\x1b\[\d*C", " ", raw))

    def press(self, keys, then=1.0):
        os.write(self.fd, keys.encode())
        self.watch(then)

    def say(self, text):
        self.press(text)
        self.press("\r")

    def choose(self, label):
        """Pick an answer by its words: the numbers differ between versions."""
        dialog = self.text[self.text.rindex("❯ 1. "):]
        self.press(re.search(rf"(\d)\. {label}(?=\s|$)", dialog)[1])  # never "Yes, and always"

    def wait(self, name, tool="", seconds=90):
        end = time.time() + seconds
        while time.time() < end:
            self.watch(0.3)
            events = recorded(self.out)
            for i in range(self.seen, len(events)):
                e = events[i]["event"]
                if e.get("permission_mode", "default") != "default":
                    sys.exit(f"The session went to the mode {e['permission_mode']}. Nothing was written.")
                if e["hook_event_name"] == name and tool in (e.get("tool_name") or e.get("notification_type") or ""):
                    self.seen = i + 1
                    print(f"  {name} {tool}", flush=True)
                    return
        sys.exit(f"Claude Code never sent {name} {tool}. The end of its screen:\n{self.text[-1500:]}")


def recorded(path):
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as fh:
        return [json.loads(line) for line in fh if line.endswith("\n")]


def claude(work, folder):
    version = subprocess.run(["claude", "--version"], capture_output=True, text=True, check=True).stdout.split()[0]
    out, project = os.path.join(work, "events.jsonl"), os.path.join(work, "demo")
    os.makedirs(os.path.join(project, ".claude"))
    command = {"type": "command", "command": shlex.join([sys.executable, os.path.abspath(__file__), "hook", out]), "timeout": 5}
    with open(os.path.join(project, ".claude", "settings.json"), "w", encoding="utf-8") as fh:
        json.dump({"hooks": {e: [{"hooks": [command]}] for e in EVENTS}}, fh)
    t = Terminal(project, out)
    t.watch(7)
    t.press("\x1b[B")  # the trust prompt starts on "No"
    t.press("\r")
    t.wait("SessionStart")
    t.watch(4)

    t.say("Do these steps in order, one tool call at a time, nothing else. 1. Ask me with the AskUserQuestion tool: "
          f'"{QUESTION}" with the options Samosa, Momos, Chips. 2. Run exactly this with Bash: echo one > one.txt   '
          "3. Run exactly this with Bash: cat missing.txt   4. Create trip.md with the Write tool, one line about the snack. 5. Say Ready.")
    t.wait("PermissionRequest", "AskUserQuestion")
    t.wait("Notification", "permission_prompt")  # the reminder comes after about 6 seconds
    t.press("\r")
    t.wait("PostToolUse", "AskUserQuestion")
    t.wait("PermissionRequest", "Bash")
    t.wait("Notification", "permission_prompt")
    t.choose("Yes")
    t.wait("PostToolUseFailure", "Bash")
    t.wait("PermissionRequest", "Write")
    t.watch(1)
    t.choose("Yes")
    t.wait("Stop")
    t.watch(3)

    t.say("Run exactly this with Bash: echo two > two.txt")
    t.wait("PermissionRequest", "Bash")
    t.watch(2)
    t.choose("No")
    t.wait("Interrupt")
    t.watch(3)

    t.say("Run exactly this with Bash: sleep 60")
    t.wait("PreToolUse", "Bash")
    t.watch(4)
    t.press("\x1b")
    t.wait("Interrupt")
    t.watch(3)

    for number, answer in (("three", "Yes"), ("four", "No")):  # a subagent waits while the main agent ends its turn
        t.say("Do exactly this. First start one subagent with the Agent tool (general-purpose, in the background); its whole task: "
              f"run exactly this with Bash: echo {number} > {number}.txt   Then, without waiting for it, run exactly this yourself "
              "with Bash: sleep 15   Then say Started and end your turn.")
        t.wait("PermissionRequest", "Bash")
        t.wait("Stop")
        t.watch(8)
        t.choose(answer)
        t.wait("UserPromptSubmit")  # its result comes back as a prompt
        t.wait("Stop")
        t.watch(3)
    t.say("/exit")
    t.wait("SessionEnd")

    scrubber, truth, steps, events = Scrubber("claude-code", os.path.realpath(project)), Claude(), [], recorded(out)
    for e in events:
        event = scrubber.clean(e["event"])
        steps.append(step(e["at"] - events[0]["at"], truth.see(event), truth, event))
    save("claude-code", version, steps, folder, scrubber)


# OpenCode: its own server in a temporary home, and a model that says what the prompt names.

CALLS = {
    "SHELL": [("shell", {"command": "echo one > one.txt", "description": "Write one file"})],
    "TWO": [("shell", {"command": "echo two", "description": "Say two"}), ("shell", {"command": "echo three", "description": "Say three"})],
    "SLEEP": [("shell", {"command": "sleep 60", "description": "Wait a minute"})],
    "WRITE": [("write", {"path": "trip.md", "content": "A line about the snack\n"})],
    "MISSING": [("read", {"path": "missing.txt"})],
    "QUESTION": [("question", {"questions": [{"question": QUESTION, "header": "Snack", "options": [
        {"label": "Samosa", "description": "Fried"}, {"label": "Momos", "description": "Steamed"}]}]})],
    "AGENT": [("subagent", {"description": "Write one file", "prompt": "SHELL", "agent": "general"})],
}
RECORDER = """import fs from 'node:fs';
export default {id: 'recorder', async setup(ctx) {
    const c = new AbortController();
    (async () => { try { for await (const e of ctx.event.subscribe({signal: c.signal})) fs.appendFileSync(OUT, JSON.stringify(e) + '\\n'); } catch {} })();
    return () => c.abort();
}};
"""


class Model(http.server.BaseHTTPRequestHandler):
    calls = 0

    def log_message(self, *_args):
        pass

    def do_POST(self):
        asked = json.loads(self.rfile.read(int(self.headers["content-length"])))
        last = asked["messages"][-1]
        words = last["content"] if isinstance(last["content"], str) else " ".join(p.get("text", "") for p in last["content"] or [])
        key = re.search(rf"\b({'|'.join(CALLS)}|BROKEN)\b", words) if last["role"] == "user" and asked.get("tools") else None
        if key and key[1] == "BROKEN":
            self.send_response(400)
            self.end_headers()
            self.wfile.write(b'{"error":{"message":"The model is not available","type":"invalid_request_error"}}')
            return
        Model.calls += 1
        if key:
            calls = [{"index": i, "id": f"call_{Model.calls}_{i}", "type": "function", "function": {"name": n, "arguments": json.dumps(a)}}
                     for i, (n, a) in enumerate(CALLS[key[1]])]
            parts = [({"role": "assistant", "tool_calls": calls}, None), ({}, "tool_calls")]
        else:
            parts = [({"role": "assistant", "content": "Done."}, None), ({}, "stop")]
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.end_headers()
        for delta, end in parts:
            chunk = {"id": f"c{Model.calls}", "object": "chat.completion.chunk", "created": 1, "model": "pretend",
                     "choices": [{"index": 0, "delta": delta, "finish_reason": end}]}
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")


class Server:
    def __init__(self, program, env, project, log):
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            self.port = s.getsockname()[1]
        self.project, self.log = project, log
        with open(log, "w", encoding="utf-8") as fh:
            self.process = subprocess.Popen([program, "serve", "--hostname", "127.0.0.1", "--port", str(self.port)],
                                            env=env, cwd=project, stdout=fh, stderr=fh, stdin=subprocess.DEVNULL)
        self.password = self.until(lambda: re.search(r"server password (\S+)", self.output()), "start")[1]

    def output(self):
        with open(self.log, encoding="utf-8") as fh:
            return fh.read()

    def until(self, check, what):
        for _ in range(120):
            found = check()
            if found:
                return found
            time.sleep(0.25)
        sys.exit(f"OpenCode did not {what}.\n{self.output()[-1500:]}")

    def call(self, method, path, body=None):
        login = base64.b64encode(f"opencode:{self.password}".encode()).decode()
        request = urllib.request.Request(f"http://127.0.0.1:{self.port}/api{path}", method=method,
                                         data=None if body is None else json.dumps(body).encode(),
                                         headers={"authorization": f"Basic {login}", "content-type": "application/json",
                                                  "x-opencode-directory": self.project})
        try:
            with urllib.request.urlopen(request, timeout=30) as r:
                text = r.read()
        except urllib.error.HTTPError as err:
            sys.exit(f"OpenCode refused {method} {path}: {err.code} {err.read()[:300]}")
        return json.loads(text).get("data") if text else None


def opencode(work, folder):
    program = shutil.which("opencode")
    out, project, home = os.path.join(work, "events.jsonl"), os.path.join(work, "demo"), os.path.join(work, "home")
    config = os.path.join(home, ".config", "opencode")
    for d in (project, os.path.join(config, "plugins"), os.path.join(work, "run")):
        os.makedirs(d, mode=0o700)
    subprocess.run(["git", "init", "-q", project], check=True)
    model = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Model)
    threading.Thread(target=model.serve_forever, daemon=True).start()
    with open(os.path.join(config, "opencode.json"), "w", encoding="utf-8") as fh:
        json.dump({"update": "disable", "share": "disabled", "model": "pretend/pretend",
                   "providers": {"pretend": {"name": "Pretend", "package": "@opencode/ai/providers/openai-compatible",
                                             "settings": {"baseURL": f"http://127.0.0.1:{model.server_port}/v1", "apiKey": "none"},
                                             "models": {"pretend": {"name": "Pretend"}}}},
                   "permissions": [{"action": "*", "resource": "*", "effect": "allow"}, {"action": "shell", "resource": "*", "effect": "ask"},
                                   {"action": "edit", "resource": "*", "effect": "ask"}]}, fh)
    with open(os.path.join(config, "plugins", "recorder.js"), "w", encoding="utf-8") as fh:
        fh.write(RECORDER.replace("OUT", json.dumps(out)))
    env = {"PATH": f"{os.path.dirname(shutil.which('node') or '/usr/bin/node')}:/usr/bin:/bin", "HOME": home, "LANG": "C.UTF-8", "TERM": "dumb",
           "XDG_RUNTIME_DIR": os.path.join(work, "run"), "TMPDIR": work, "DBUS_SESSION_BUS_ADDRESS": f"unix:path={work}/none"}
    version = subprocess.run([program, "--version"], env=env, capture_output=True, text=True, check=True).stdout.split()[-1].lstrip("v")
    server = Server(program, env, project, os.path.join(work, "server.log"))
    lines = []

    def events():
        with open(out, encoding="utf-8") as fh:
            lines[:] = [json.loads(line) for line in fh if line.endswith("\n")]
        return lines

    def start(title, words):
        sid = server.call("POST", "/session", {"location": {"directory": project}, "title": title})["id"]
        server.call("POST", f"/session/{sid}/prompt", {"text": words})
        return sid

    def seen(sid, *types):
        name = f"{types[0]} for {title}"
        server.until(lambda: any(e["type"] in types and e["data"].get("sessionID") == sid for e in events()), f"send {name}")
        time.sleep(0.5)

    def waiting(kind, n=1):
        where = f"?location%5Bdirectory%5D={urllib.request.quote(project, safe='')}"
        return server.until(lambda: (lambda r: r if len(r) >= n else None)(server.call("GET", f"/{kind}/request{where}") or []), f"ask ({kind})")

    def answer(request, decision):
        server.call("POST", f"/session/{request['sessionID']}/permission/{request['id']}/reply", {"decision": decision})
        time.sleep(0.8)

    def form(sid):
        return server.until(lambda: server.call("GET", f"/session/{sid}/form"), "ask a question")[0]

    done = ("session.execution.succeeded", "session.execution.interrupted", "session.execution.failed")
    try:
        for title, words, act in [
            ("Approve a command", "SHELL", lambda s: answer(waiting("permission")[0], "once")),
            ("Refuse a command", "SHELL", lambda s: answer(waiting("permission")[0], "reject")),
            ("Approve an edit", "WRITE", lambda s: answer(waiting("permission")[0], "once")),
            ("Two commands at once", "TWO", lambda s: [answer(r, "once") for r in waiting("permission", 2)]),
            ("Interrupt an approval", "SHELL", lambda s: (waiting("permission"), server.call("POST", f"/session/{s}/interrupt"))),
            ("Interrupt a command", "SLEEP", lambda s: (answer(waiting("permission")[0], "once"), server.call("POST", f"/session/{s}/interrupt"))),
            ("Answer a question", "QUESTION", lambda s: server.call("POST", f"/session/{s}/form/{form(s)['id']}/reply", {"answer": {"q0": "Samosa"}})),
            ("Dismiss a question", "QUESTION", lambda s: server.call("DELETE", f"/session/{s}/form/{form(s)['id']}")),
            ("A tool that fails", "MISSING", lambda s: None),
            ("A model that fails", "BROKEN", lambda s: None),
            ("A subagent asks", "AGENT", lambda s: (seen(s, *done), answer(waiting("permission")[0], "once"), time.sleep(2))),
        ]:
            print(f"  {title}", flush=True)
            sid = start(title, words)
            act(sid)
            seen(sid, *done)
            server.call("DELETE", f"/session/{sid}")
            seen(sid, "session.deleted")
    finally:
        server.process.terminate()
        server.process.wait(20)
        model.shutdown()

    scrubber, truths, parent, steps = Scrubber("opencode", project), {}, {}, []
    for e in events():
        d = e.get("data") or {}
        sid = d.get("sessionID") or (d.get("form") or {}).get("sessionID")
        if not sid:
            continue
        if d.get("parentID"):
            parent[sid] = d["parentID"]
        root = parent.get(sid, sid)
        truth = truths.setdefault(root, OpenCode())
        truth.see(e, sid in parent)
        event = scrubber.clean({k: e[k] for k in ("type", "location", "data") if k in e})
        steps.append(step((e["created"] - lines[0]["created"]) / 1000, scrubber.id("sessionID", root), truth, event))
    save("opencode", version, steps, folder, scrubber)


def main(argv):
    if len(argv) == 3 and argv[1] == "hook":
        hook(argv[2])
        return
    if len(argv) not in (2, 3) or argv[1] not in ("claude", "opencode"):
        sys.exit(__doc__)
    folder = os.path.abspath(argv[2] if len(argv) == 3 else os.path.join(ROOT, "tests", "fixtures"))
    with tempfile.TemporaryDirectory(prefix="record-", ignore_cleanup_errors=True) as work:
        {"claude": claude, "opencode": opencode}[argv[1]](os.path.realpath(work), folder)


if __name__ == "__main__":
    main(sys.argv)
