# End to end check of what must survive: the extension switched off and on, the
# shell restarted, an agent killed. And one whole turn from the real Claude Code
# hook to the icon.
#
#   python3 -I tests/e2e/recovery_e2e.py      in the environment of presence_e2e.py
#
# AIMON_E2E_HOOK is the hook command to check, by default the one in this folder.
# The shell is a new process afterwards; its group is in $AIMON_E2E_DIR/shell.pid.
import json, os, subprocess, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import (ROOT, SPOOL, WORK, agent, check, ctl, emit, finish, notes, panel, program, restart_shell,
                     sessions, spool_file, state, switch_extension, wait_for)

RUN = str(int(time.time()))
APPROVAL, ENDED = "Claude Code needs your approval", "Claude Code session ended unexpectedly"
agents = {}


def start(name, seconds_ago=60):
    """A session with a live agent that is working."""
    agents[name] = agent()
    emit(f"{name}-{RUN}", "session_start", ts=time.time() - seconds_ago, pid=agents[name].pid)
    emit(f"{name}-{RUN}", "prompt", ts=time.time() - seconds_ago + 1, detail="do the thing", pid=agents[name].pid)


def shown(st):
    return {k.removesuffix(f"-{RUN}"): v for k, v in sessions(st).items()}


def settled(want_sessions, want_notes):
    """Reached, and still so after the next look at the processes (every 4 seconds)."""
    same = lambda st: shown(st) == want_sessions and notes(st) == want_notes
    if not wait_for(same):
        return False
    time.sleep(5)
    return same(state())


def now():
    return shown(state()), notes(state())


# presence_e2e.py ends with the icons taken out of the bar until the next login.
restart_shell()

# A. Switched off and on while sessions work and wait. What happened meanwhile
# shows in the icon; only questions that are still open are shown again.
for name in ("works", "asks", "answered", "killed", "finished"):
    start(name)
emit(f"asks-{RUN}", "permission", detail="Approve: one")
emit(f"answered-{RUN}", "permission", detail="Approve: two")
emit(f"finished-{RUN}", "turn_complete")
check("A before: everything is shown", wait_for(lambda st: shown(st) == {
    "works": "working", "asks": "waiting", "answered": "waiting", "killed": "working", "finished": "completed"}), now())
switch_extension(False)
emit(f"answered-{RUN}", "tool_end", tool="Bash")
start("meanwhile")
emit(f"meanwhile-{RUN}", "turn_complete")
start("asked")
emit(f"asked-{RUN}", "permission", detail="Approve: three")
agents["killed"].kill(); agents["killed"].wait()
switch_extension(True)
rebuilt = {"works": "working", "asks": "waiting", "answered": "working", "finished": "completed", "meanwhile": "completed", "asked": "waiting"}
check("A switched off and on: open approvals are back, nothing old is", settled(rebuilt, [(APPROVAL, "web-shop · Approve: one"), (APPROVAL, "web-shop · Approve: three")]), now())
check("A the icon asks and counts", panel(state())["motion"] == "ask" and panel(state())["count"] == "6", panel(state()))

# B. The same for a new shell.
emit(f"asked-{RUN}", "tool_end", tool="Bash")
wait_for(lambda st: shown(st)["asked"] == "working")
restart_shell()
rebuilt["asked"] = "working"
check("B shell restarted: open approval is back, nothing old is", settled(rebuilt, [(APPROVAL, "web-shop · Approve: one")]), now())
emit(f"asks-{RUN}", "tool_end", tool="Bash")
rebuilt["asks"] = "working"
check("B answered after that: its notification goes", settled(rebuilt, []), now())

# C. An agent is killed: its session ends and says so once. The process is left
# unreaped at first, as by a parent that does not look.
agents["works"].kill()
del rebuilt["works"]
check("C killed while it works: ended, said once", settled(rebuilt, [(ENDED, "web-shop: the agent process exited without closing its session")]), now())
check("C its file is gone", not os.path.exists(spool_file(f"works-{RUN}")), os.listdir(SPOOL))
agents["works"].wait()
ctl("tray-clear")
emit(f"asks-{RUN}", "permission", detail="Approve: four")
wait_for(lambda st: notes(st) == [(APPROVAL, "web-shop · Approve: four")])
agents["asks"].kill(); agents["asks"].wait()
del rebuilt["asks"]
check("C killed while it asks: the question goes, the end is said once", settled(rebuilt, [(ENDED, "web-shop: the agent process exited without closing its session")]), now())
ctl("tray-clear")
# A process whose first thread ended while another goes on looks killed in the
# process list, and is not.
agents["halved"] = subprocess.Popen([sys.executable, "-c", "import ctypes, platform, threading, time; "
                                     "threading.Thread(target=time.sleep, args=(600,)).start(); "
                                     "ctypes.CDLL(None).syscall({'x86_64': 60}.get(platform.machine(), 93), 0)"])
time.sleep(1)
emit(f"halved-{RUN}", "prompt", detail="x", pid=agents["halved"].pid)
rebuilt["halved"] = "working"
check("C an agent that lost its first thread stays", settled(rebuilt, []), now())
for name in rebuilt:
    emit(f"{name}-{RUN}", "session_end", reason="other")
check("C all closed: the icon goes", wait_for(lambda st: not panel(st)), now())
ctl("tray-clear")

# D. One turn through the hook, started the way Claude Code starts it, by a
# process named claude.
HOOK = os.environ.get("AIMON_E2E_HOOK") or f"python3 '{ROOT}/adapters/claude-code/glanceagent_hook.py'"
claude = subprocess.Popen([program("claude"), "-c", 'while read -r event; do printf %s "$event" | sh -c "$HOOK"; echo "exit $?"; done'],
                          env={**os.environ, "HOOK": HOOK, "AIMON_SPOOL_DIR": SPOOL}, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
S = f"hook-{RUN}"
said = []


def hook(name, **fields):
    claude.stdin.write(json.dumps({"hook_event_name": name, "session_id": S, "cwd": WORK, **fields}) + "\n")
    claude.stdin.flush()
    said.append(claude.stdout.readline().strip())


def reaches(want, title=None):
    return wait_for(lambda st: sessions(st).get(S) == want and [t for t, _ in notes(st)] == ([title] if title else []))


BASH = {"tool_name": "Bash", "tool_input": {"command": "npm test", "description": "Run the tests"}}
ctl("set", "min-turn-seconds", "1")
hook("SessionStart", source="startup")
hook("UserPromptSubmit", prompt="fix the login page")
check("D prompt: working", reaches("working") and panel(state())["motion"] == "work", now())
hook("PreToolUse", **BASH)
hook("PermissionRequest", **BASH)
check("D approval: asks", reaches("waiting", APPROVAL) and panel(state())["motion"] == "ask", now())
check("D approval: says what for", "Run the tests" in notes(state())[0][1], notes(state()))
hook("PostToolUse", **BASH)
check("D approved: works on, nothing left over", reaches("working"), now())
time.sleep(1)
hook("Stop")
check("D turn ends: finished", reaches("completed", f"Claude Code finished in {os.path.basename(WORK)}"), now())
hook("UserPromptSubmit", prompt="and the logout page")
with open(spool_file(S)) as fh:
    pids = {json.loads(line).get("pid") for line in fh} - {None}
check("D the hook found the process of the agent", pids == {claude.pid}, (pids, claude.pid))
check("D the hook printed nothing and never failed", set(said) == {"exit 0"}, said)
reaches("working", f"Claude Code finished in {os.path.basename(WORK)}")
ctl("tray-clear")
claude.kill(); claude.wait()
check("D agent killed: ended", wait_for(lambda st: S not in sessions(st) and [t for t, _ in notes(st)] == [ENDED]), now())
check("D the icon goes", wait_for(lambda st: not panel(st)), now())
ctl("set", "min-turn-seconds", "15")
ctl("tray-clear")
for a in agents.values():
    a.kill()
    a.wait()
finish()
