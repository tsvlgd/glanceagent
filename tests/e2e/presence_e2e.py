# End to end check of "quiet while watching" in the headless nested shell.
#
#   W="$XDG_RUNTIME_DIR/aimon-dev/e2e"; mkdir -p -m 700 "$W/spool"
#   AIMON_HEADLESS=1 AIMON_SPOOL_DIR="$W/spool" scripts/dev-nested.sh 1600x900 &
#   python3 -I tests/e2e/presence_e2e.py <nested wayland display, e.g. wayland-1>
#
# The nested shell prints "Using Wayland display name '...'" on start. Two
# GTK test windows stand in for a terminal (two Claude tabs) and an editor.
import json, os, shutil, subprocess, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import shell_process, switch_extension

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
HERE = os.path.dirname(os.path.abspath(__file__))
WORK = os.environ.get("AIMON_E2E_DIR") or os.path.join(os.environ["XDG_RUNTIME_DIR"], "aimon-dev", "e2e")
SPOOL = os.environ.get("AIMON_SPOOL_DIR") or os.path.join(WORK, "spool")
STATE = os.path.join(WORK, "state")
os.makedirs(SPOOL, mode=0o700, exist_ok=True)
os.makedirs(STATE, exist_ok=True)
NESTED = sys.argv[1]
STAR, SPIN = "✳", "◐"
T1, T2 = "Fix the login page", "Add dark mode"
failures = []

def gtk_python():
    # The first python3 on PATH may be a pyenv or venv one without the GTK
    # bindings; the test windows then die at start, far from any clear error.
    for py in (sys.executable, "/usr/bin/python3"):
        if subprocess.run([py, "-I", "-c", "import gi"], capture_output=True).returncode == 0:
            return py
    sys.exit("no python3 with GTK bindings (python3-gi): the test windows cannot start")

PYTHON = gtk_python()

def ctl(*args):
    out = subprocess.run([f"{ROOT}/scripts/devctl.sh", *args], capture_output=True, text=True, timeout=10).stdout
    return json.loads(out.strip().splitlines()[-1])

def focus(title, timeout=20):
    # Windows appear later on slow (software rendered) shells: retry, and stop
    # the run if the window never shows up, since every check after depends on it.
    end = time.time() + timeout
    while time.time() < end:
        r = ctl("focus", *title.split(" "))
        if "focused" in r["result"]:
            # Activation is asynchronous: done only once the shell reports it.
            for _ in range(20):
                time.sleep(0.15)
                now = ctl("state")["focusAfter"] or ""
                if title in now:
                    return now
            print(f"     focus asked for {title!r}, shell reports {now!r}")
        time.sleep(0.3)
    sys.exit(f"window titled like {title!r} never appeared")

def state():
    return ctl("state")["result"]

def emit(session, kind, ts=None, **extra):
    ev = {"v": 1, "ts": round(ts or time.time(), 3), "provider": "claude-code", "session": session,
          "kind": kind, "cwd": "/home/u/web-shop", **extra}
    with open(os.path.join(SPOOL, f"claude-code--{session}.jsonl"), "a") as fh:
        fh.write(json.dumps(ev) + "\n")

def set_title(app, title):
    with open(os.path.join(STATE, f"{app}.title"), "w") as fh:
        fh.write(title)
    time.sleep(0.4)

def notes(st):
    return sum(src["count"] for src in st["notifications"] if src["title"] == "GlanceAgent")

def panel(st):
    return next((p for p in st["panel"] if p["provider"] == "claude-code"), None)

def check(name, cond, detail):
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  -> {detail}"))
    if not cond:
        failures.append(name)
        print("     groups:", json.dumps(state()["groups"]))

def session_state(st, session):
    for g in st["groups"]:
        for s in g["sessions"]:
            if s["id"] == session:
                return s["state"]
    return None  # not shown: idle (hidden by default) or gone

def settle(timeout=3):
    # The shell draws on its next idle after the store changed. Wait until two
    # reads in a row agree, instead of guessing how long a slow shell needs.
    # Positions and beat counts move while an icon animates, so compare only
    # what the checks read: session states, the kind of motion, notifications.
    key = lambda st: (json.dumps([[g["provider"], g["state"], g["acknowledged"], g["sessions"]] for g in st["groups"]], sort_keys=True),
                      [(p["provider"], p["motion"]) for p in st["panel"]], notes(st))
    prev, end = key(state()), time.time() + timeout
    while time.time() < end:
        time.sleep(0.15)
        cur = key(state())
        if cur == prev:
            return
        prev = cur

def wait_state(session, want, timeout=10):
    # An emitted line reaches the store through inotify and a 40 ms debounce;
    # on a slow (software rendered) shell that can take longer than any fixed
    # sleep. Poll until the session shows the state, then let the draw settle.
    end = time.time() + timeout
    while time.time() < end:
        if session_state(state(), session) == want:
            settle()
            return True
        time.sleep(0.1)
    print(f"     {session} never reached {want!r}; it shows {session_state(state(), session)!r}")
    return False

def wait_for(ok, timeout=15):
    end = time.time() + timeout
    while time.time() < end:
        if ok(state()):
            return True
        time.sleep(0.1)
    return False

def beats_past(n):
    # A beat takes 0.7 s; a slow shell may need longer.
    return wait_for(lambda st: panel(st)["motion"] == "ask" and panel(st)["beats"] >= n, 30)

def at_rest():
    # Still, and with nothing left running: no timer, no animation, no new beat.
    if not wait_for(lambda st: panel(st)["motion"] == "none" and not panel(st)["moving"]):
        return False
    beats = panel(state())["beats"]
    time.sleep(1.5)
    st = panel(state())
    return st["beats"] == beats and not st["moving"]

def shows(mark, words):
    # The mark is on screen (never with the state dot), the
    # desktop tile has the same one, and the icon's name says it in words.
    def ok(st):
        p = panel(st)
        on = {"sign": mark is not None, "dot": mark is None}
        t = next((t for t in st["tiles"] if t["provider"] == "claude-code"), p)
        return p["mark"] == t["mark"] == mark and p["shown"] == on and words in p["name"]
    return wait_for(ok, 6)

STATE_AFTER = {"turn_complete": "completed", "permission": "waiting", "input_needed": "waiting", "turn_error": "error"}

def turn(session, kind="turn_complete", **extra):
    now = time.time()
    emit(session, "prompt", ts=now - 20, detail="do the thing", pid=PID[session], title=TITLE[session])
    emit(session, kind, ts=now, title=TITLE[session], **extra)
    wait_state(session, STATE_AFTER[kind])

def resolve(session):
    emit(session, "tool_end", tool="Bash")
    emit(session, "turn_complete", title=TITLE[session])
    emit(session, "prompt", detail="next", pid=PID[session], title=TITLE[session])
    wait_state(session, "working")

# Two windows: a terminal (two Claude tabs inside) and an unrelated app.
for app in ("org.test.Terminal", "org.test.Editor"):
    for f in (f"{app}.pid", f"{app}.title"):
        try: os.unlink(os.path.join(STATE, f))
        except OSError: pass
    ctl("spawn", PYTHON, "-I", f"{HERE}/fake_window.py", app, "start", STATE, NESTED)
for _ in range(150):
    if all(os.path.exists(os.path.join(STATE, f"{a}.pid")) for a in ("org.test.Terminal", "org.test.Editor")):
        break
    time.sleep(0.2)
time.sleep(1.5)
term_child = int(open(os.path.join(STATE, "org.test.Terminal.pid")).read())
set_title("org.test.Editor", "notes.txt - Editor")
set_title("org.test.Terminal", "Terminal")
# Both windows must be mapped before any scenario: a window that maps late
# takes focus and silently changes what the user "watches". Focusing each by
# title, confirmed by the shell, proves it is there.
focus("notes.txt")
focus("Terminal")
# Each session has its own agent in the same terminal process, like two gnome-terminal tabs.
second_child = int(open(os.path.join(STATE, "org.test.Terminal.pid2")).read())
RUN = str(int(time.time()))
S1, S2 = f"s1-{RUN}", f"s2-{RUN}"
PID = {S1: term_child, S2: second_child}
TITLE = {S1: T1, S2: T2}
for s in (S1, S2):
    emit(s, "session_start", pid=PID[s], title=TITLE[s])
time.sleep(0.6)

# W. An editor window that owns the session is in front, on its project. That does
# not prove that the user reads the session: the sign shows, and nothing else.
ED = f"ed-{RUN}"
PID[ED], TITLE[ED] = int(open(os.path.join(STATE, "org.test.Editor.pid")).read()), "Tidy the cart"

def quiet(st):
    return notes(st) == base and panel(st)["motion"] == "none" and not panel(st)["bubble"]

set_title("org.test.Editor", "cart.ts - web-shop - Editor")
focus("web-shop")
ctl("tray-clear"); time.sleep(0.2); base = notes(state())
emit(ED, "prompt", detail="x", pid=PID[ED], title=TITLE[ED]); wait_state(ED, "working")
check("W a new icon shows its dot", shows(None, "Streaming"), panel(state()))
for kind, mark, words in (("permission", "approval", "Needs your approval"), ("input_needed", "question", "Waiting for your input")):
    emit(ED, kind, detail="Approve: Bash", request=mark, title=TITLE[ED]); wait_state(ED, "waiting")
    check(f"W editor in front: {mark} shows its sign", shows(mark, words), panel(state()))
    check(f"W editor in front: {mark} brings no motion, bubble or notification", quiet(state()), [panel(state()), state()["notifications"]])
    check(f"W editor in front: {mark} needs no timer", not state()["attentionTimer"], state()["attentionTimer"])
    emit(ED, "permission_resolved", request=mark); wait_state(ED, "working")
    check(f"W {mark} answered: the dot is back", shows(None, "Streaming"), panel(state()))
for kind, mark, words in (("turn_complete", "done", "Completed"), ("turn_error", "error", "Stopped with an error")):
    began = time.time()
    turn(ED, kind)
    check(f"W editor in front: {mark} shows its sign", shows(mark, words), panel(state()))
    check(f"W editor in front: {mark} brings no motion, bubble or notification", quiet(state()), [panel(state()), state()["notifications"]])
    gone = wait_for(lambda st: panel(st)["mark"] is None, 20)
    check(f"W {mark}: the sign goes after 10 seconds, not before", gone and time.time() - began >= 10, (time.time() - began, panel(state())))
    check(f"W {mark}: the dot is back, and no timer is left", shows(None, words) and not state()["attentionTimer"], [panel(state()), state()["attentionTimer"]])
emit(ED, "session_end", reason="other")
wait_for(lambda st: panel(st) is None)
set_title("org.test.Editor", "notes.txt - Editor")

# A. Watching the session's own tab: only the sign.
set_title("org.test.Terminal", f"{STAR} {T1}")
focus(T1)
ctl("tray-clear"); time.sleep(0.2); base = notes(state())
turn(S1)
st = state()
check("A watching tab: no notification on completion", notes(st) == base, st["notifications"])
check("A watching tab: icon still", panel(st)["motion"] == "none", panel(st))
emit(S1, "prompt", detail="x", pid=PID[S1], title=T1); wait_state(S1, "working")
emit(S1, "permission", detail="Approve: Bash", title=T1); wait_state(S1, "waiting")
st = state()
check("A watching tab: no notification on approval", notes(st) == base, st["notifications"])
check("A watching tab: no bounce on approval", panel(st)["motion"] == "none", panel(st))
check("A watching tab: the padlock shows", shows("approval", "Needs your approval"), panel(state()))
resolve(S1)

# B. Other Claude tab active in the same window: notify and beat until it is seen.
set_title("org.test.Terminal", f"{STAR} {T2}")
ctl("tray-clear"); time.sleep(0.2); base = notes(state())
emit(S1, "permission", detail="Approve: Bash", title=T1)
wait_state(S1, "waiting")
st = state()
check("B other tab: approval notifies", notes(st) == base + 1, st["notifications"])
check("B other tab: asks with the endless beat", panel(st)["motion"] == "ask", panel(st))
check("B approval: the icon shows the padlock", shows("approval", "Needs your approval"), panel(state()))
check("B approval: still beating well after four", beats_past(8), panel(state()))

# C. Switching to the session's tab counts as seeing it: notification withdrawn.
set_title("org.test.Terminal", f"{SPIN} {T1}")
settle()
st = state()
check("C arrive at tab: notification withdrawn", notes(st) == base, st["notifications"])
check("C arrive at tab: icon still", at_rest(), panel(state()))
check("C arrive at tab: the padlock stays until the answer", shows("approval", "Needs your approval"), panel(state()))
resolve(S1)
check("C answered: no sign, the dot is back", shows(None, "Streaming"), panel(state()))

# D. Another app focused: notify and bounce.
focus("notes.txt")
time.sleep(0.5)
ctl("tray-clear"); time.sleep(0.2); base = notes(state())
narrow = panel(state())["rect"]["w"]
turn(S1)
st = state()
check("D other app: completion notifies", notes(st) == base + 1, st["notifications"])
check("D other app: bounces", panel(st)["motion"] == "attention", panel(st))
wait_for(lambda st: panel(st)["beats"] >= 4)
time.sleep(1.5)
check("D result: exactly 4 beats, then rest", panel(state())["beats"] == 4 and not panel(state())["moving"], panel(state()))
check("D result: the check is still there after the beats, the icon no wider", shows("done", "Completed") and panel(state())["rect"]["w"] == narrow, (narrow, panel(state())))
arrived = time.time()
focus(T1)  # back to the terminal, still on s1's tab: seen
settle()
st = state()
gone = wait_for(lambda st: panel(st)["mark"] is None)
check("D seen: the check goes after 2 seconds, not at once", gone and time.time() - arrived >= 2, (time.time() - arrived, panel(state())))
check("D seen: the dot is back", shows(None, "Completed"), panel(state()))
check("D back to window on that tab: withdrawn", notes(st) == base, st["notifications"])

# E. Watching s2's tab while s1 asks: s1 still notifies, s2 stays quiet.
resolve(S1)
set_title("org.test.Terminal", f"{STAR} {T2}")
ctl("tray-clear"); time.sleep(0.2); base = notes(state())
turn(S2)
st = state()
check("E s2 watched: no notification for s2", notes(st) == base, st["notifications"])
turn(S1, kind="permission", detail="Approve: Bash")
st = state()
check("E s1 not watched: s1 notifies", notes(st) == base + 1, st["notifications"])
check("E s1 not watched: asks", panel(st)["motion"] == "ask", panel(st))

# F. Shell tab (no agent glyph) active: notify.
emit(S1, "tool_end", tool="Bash"); emit(S1, "turn_complete", title=T1); wait_state(S1, "completed")
set_title("org.test.Terminal", "user@host: ~/Dev")
ctl("tray-clear"); time.sleep(0.2); base = notes(state())
turn(S1, kind="turn_error", detail="Stopped: rate limit")
st = state()
titles = [t for src in st["notifications"] for t in src["items"]]
check("F shell tab: the icon shows the error sign", shows("error", "Stopped with an error"), panel(state()))
check("F shell tab: error notifies", "Claude Code stopped with an error" in titles, st["notifications"])

# G. Resume: same session id, new process, while watching its tab: still quiet.
emit(S1, "session_end", reason="prompt_input_exit"); time.sleep(3.2)
set_title("org.test.Terminal", f"{STAR} {T1}")
focus(T1); time.sleep(0.4)
emit(S1, "session_start", reason="resume", pid=PID[S1], title=T1); time.sleep(0.5)
ctl("tray-clear"); time.sleep(0.2); base = notes(state())
turn(S1)
st = state()
check("G resumed session watched: no notification", notes(st) == base, st["notifications"])
check("G resumed session watched: icon still", panel(st)["motion"] == "none", panel(st))

# H. The top bar icon shows how many sessions an agent has, from two on.
def wait_count(want, timeout=10):
    end = time.time() + timeout
    while panel(state())["count"] != want and time.time() < end:
        time.sleep(0.1)
    return panel(state())["count"] == want

turn(S2)
check("H two sessions: the icon shows 2", wait_count("2"), panel(state()))
dot = lambda st: next(t for t in st["tiles"] if t["provider"] == "claude-code")["parts"]["dot"]
ctl("set", "show-on", "'always'")
check("H beside the number the dot on the desktop stays round", wait_for(lambda st: dot(st)["w"] == dot(st)["h"] > 0, 4), dot(state()))
ctl("set", "show-on", "'desktop'")
ctl("shot", os.path.join(WORK, "final.png"))
time.sleep(1)
emit(S2, "session_end", reason="other")
check("H one session left: no number", wait_count(None), panel(state()))

# I. A question nobody answers beats on; after a while its bubble comes back,
# but there is no second notification.
focus("notes.txt")
ctl("tray-clear"); time.sleep(0.2); base = notes(state())
emit(S1, "prompt", detail="x", pid=PID[S1], title=T1); wait_state(S1, "working")
emit(S1, "permission", detail="Approve: first", request="r1", title=T1); wait_state(S1, "waiting")
check("I bubble goes away after a few seconds", wait_for(lambda st: not panel(st)["bubble"]), panel(state()))
beats = panel(state())["beats"]
ctl("timing", "4", "20")
check("I reminder: the bubble is back", wait_for(lambda st: panel(st)["bubble"] == "need you!"), panel(state()))
check("I reminder: the beating went on", panel(state())["beats"] >= beats and beats_past(beats + 3), (beats, panel(state())))
check("I reminder: no second notification", notes(state()) == base + 1, state()["notifications"])
ctl("timing", "60", "20")
ctl("set", "animate-working", "false")
check("I motion switched off: icon still", at_rest(), panel(state()))
ctl("set", "animate-working", "true")
check("I motion switched on: beats again", beats_past(1), panel(state()))

# J. Two requests wait: the notification names the one that is open now.
def bodies(st):
    return [b for src in st["notifications"] if src["title"] == "GlanceAgent" for b in src["bodies"]]

emit(S1, "permission", detail="Approve: second", request="r2", title=T1)
check("J second request: notification names it", wait_for(lambda st: any("second" in b for b in bodies(st))), bodies(state()))
emit(S1, "permission_resolved", request="r2")
check("J second answered: notification names the first", wait_for(lambda st: any("first" in b for b in bodies(st))), bodies(state()))
check("J still one notification", notes(state()) == base + 1, state()["notifications"])
focus(T1)
check("J seen: the icon rests", at_rest(), panel(state()))
emit(S1, "permission_resolved", request="r1"); wait_state(S1, "working")

# M. An approval gets through a fullscreen window and Do Not Disturb; a result
# does not, and neither does an approval once the user has switched that off.
def banner(want, timeout=6):
    return wait_for(lambda st: (want in (st["banner"] or "")) if want else not st["banner"], timeout)

focus("notes.txt")
ctl("tray-clear")
for name, on, off in (("fullscreen", ("fullscreen",), ("fullscreen",)), ("Do Not Disturb", ("dnd", "on"), ("dnd", "off"))):
    ctl(*on); time.sleep(0.8)
    turn(S1)
    check(f"M {name}: a result stays quiet", not banner("finished", 2), state()["banner"])
    emit(S1, "prompt", detail="x", pid=PID[S1], title=T1); wait_state(S1, "working")
    emit(S1, "permission", detail="Approve: through", request=f"m-{name}", title=T1)
    check(f"M {name}: an approval is shown", banner("needs your approval"), state()["banner"])
    emit(S1, "permission_resolved", request=f"m-{name}"); wait_state(S1, "working")
    check(f"M {name}: gone once answered", banner(None), state()["banner"])
    ctl(*off); time.sleep(0.5)
ctl("set", "approvals-get-through", "false")
ctl("dnd", "on"); time.sleep(0.8)
emit(S1, "permission", detail="Approve: held", request="m-off", title=T1); wait_state(S1, "waiting")
check("M switched off: held back again", not banner("needs your approval", 2), state()["banner"])
ctl("dnd", "off"); ctl("set", "approvals-get-through", "true")
emit(S1, "permission_resolved", request="m-off"); wait_state(S1, "working")
emit(S1, "permission", detail="Approve: at once", request="m-next", title=T1)
check("M the next approval right after: shown", banner("needs your approval"), state()["banner"])
emit(S1, "permission_resolved", request="m-next"); wait_state(S1, "working")

# K. The other ways out of the beating: an answer, and Dismiss. The desktop
# tile does the same as the icon, and neither moves where nobody can see it.
def tile(st):
    return next((t for t in st["tiles"] if t["provider"] == "claude-code"), None)

focus("notes.txt")
ctl("set", "show-on", "'always'")
emit(S1, "permission", detail="Approve: third", request="r3", title=T1); wait_state(S1, "waiting")
check("K tile and icon: both still beating well after four", beats_past(6) and wait_for(lambda st: tile(st)["beats"] >= 6), tile(state()))
def on_corner(st):
    area, logo, sign = (tile(st)["parts"][n] for n in ("area", "logo", "sign"))
    middle = lambda r: (r["x"] + r["w"] / 2, r["y"] + r["h"] / 2)
    same = all(abs(a - b) <= 1 for a, b in zip(middle(area), middle(logo)))
    # The sign is 12 of the 20 parts of its image, one from the top and the right.
    left, bottom = sign["x"] + sign["w"] * 0.35, sign["y"] + sign["h"] * 0.65
    size = 2 * int(st["barRect"]["h"] * 0.45 + 0.5)
    return (logo["w"] == size and area["w"] >= size * 1.4 and same and sign["visible"] and left > middle(logo)[0]
            and bottom < middle(logo)[1] and sign["x"] + sign["w"] > area["x"] + area["w"])
check("K desktop: the logo as large as in the bar, in the middle of its square, the sign on the corner", wait_for(on_corner, 6), (state()["barRect"], tile(state())["parts"]))
ctl("fullscreen")
check("K fullscreen: nothing runs unseen", wait_for(lambda st: not panel(st)["moving"] and not tile(st)["moving"]), [panel(state()), tile(state())])
paused = [panel(state())["beats"], tile(state())["beats"]]
time.sleep(2)
check("K fullscreen: both wait", [panel(state())["beats"], tile(state())["beats"]] == paused, (paused, panel(state()), tile(state())))
ctl("fullscreen")
check("K back from fullscreen: both beat again", wait_for(lambda st: panel(st)["beats"] > paused[0] and tile(st)["beats"] > paused[1]), [panel(state()), tile(state())])
emit(S1, "permission_resolved", request="r3"); wait_state(S1, "working")
check("K answered: back to the working motion", panel(state())["motion"] == tile(state())["motion"] == "work", panel(state()))
emit(S1, "permission", detail="Approve: fourth", request="r4", title=T1); wait_state(S1, "waiting")
check("K asked again: beats again", beats_past(2), panel(state()))
ctl("click", "claude-code"); time.sleep(0.4); ctl("action", "Dismiss")
check("K dismissed: the padlock goes on both", shows(None, "Needs your approval"), [panel(state()), tile(state())])
check("K dismissed: icon and tile still", at_rest() and tile(state())["motion"] == "none" and not tile(state())["moving"], [panel(state()), tile(state())])
ctl("set", "show-on", "'desktop'")
emit(S1, "permission_resolved", request="r4"); wait_state(S1, "working")
emit(S1, "input_needed", detail="Which one?", request="r5", title=T1); wait_state(S1, "waiting")
check("K a question: the icon shows the question mark", shows("question", "Waiting for your input"), panel(state()))
emit(S1, "permission_resolved", request="r5"); wait_state(S1, "working")
check("K working: no sign", shows(None, "Streaming"), panel(state()))

# T. The sign speaks of one session while another is the main one: the card opens
# on the session the sign is about, and Dismiss clears that sign.
def opens_on(session):
    opened = ctl("click", "claude-code")["result"]
    time.sleep(0.4)
    return opened["open"] and opened["selected"] == f"claude-code:{session}"

# The card hangs from the tile, so no window may cover it.
ctl("set", "show-on", "'always'")
turn(S2, detail="All pages work")
check("T one works, one is done: the check", shows("done", "Completed"), [panel(state()), tile(state())])
check("T the tile's name is all about the one that is done", "Completed" in tile(state())["name"] and "All pages work" in tile(state())["name"], tile(state()))
check("T the card opens on the one that is done", opens_on(S2), state()["preview"])
ctl("action", "Dismiss")
check("T dismissed: the check is gone", shows(None, "Streaming"), [panel(state()), tile(state())])
emit(S1, "permission", detail="Approve: fifth", request="r6", title=T1); wait_state(S1, "waiting")
check("T an approval: the card opens on it", opens_on(S1), state()["preview"])
ctl("action", "Dismiss")
turn(S2, "turn_error")
check("T approval dismissed, then an error: the error shows", shows("error", "Stopped with an error"), [panel(state()), tile(state())])
emit(S1, "permission_resolved", request="r6"); wait_state(S1, "working")
check("T approval answered: the sign is the error", shows("error", "Stopped with an error"), [panel(state()), tile(state())])
check("T the card opens on the error", opens_on(S2), state()["preview"])
ctl("click", "claude-code")
emit(S1, "permission", detail="Approve: sixth", request="r7", title=T1)
check("T a new approval comes before the error", shows("approval", "Needs your approval") and opens_on(S1), [panel(state()), state()["preview"]])
ctl("action", "Dismiss")
emit(S2, "session_end", reason="other")
emit(S1, "permission_resolved", request="r7"); wait_state(S1, "working")
ctl("set", "show-on", "'desktop'")

# U. Sizes in the bar: the logo follows its height, everything stays inside, the
# sign is whole on the corner of the logo, and the number stands free of both.
def misplaced(st):
    p, bar = panel(st)["parts"], st["barRect"]
    bad = [n for n, r in p.items() if r["y"] <= bar["y"] or r["y"] + r["h"] >= bar["y"] + bar["h"]]
    end = lambda n: p[n]["x"] + p[n]["w"]
    bad += [n + " under the count" for n in p if "count" in p and n != "count" and end(n) >= p["count"]["x"]]
    if "sign" in p and not (p["sign"]["x"] > p["logo"]["x"] + p["logo"]["w"] / 2 and end("sign") > end("logo")):
        bad.append("sign off the corner")
    return bad

def every_state():
    yield None
    for kind, mark in (("permission", "approval"), ("input_needed", "question"), ("turn_error", "error"), ("turn_complete", "done")):
        emit(S1, kind, detail="Approve: Bash", request="u", title=T1)
        wait_for(lambda st: panel(st)["mark"] == mark, 5)
        yield mark
        emit(S1, "permission_resolved", request="u"); emit(S1, "prompt", detail="x", title=T1)
        wait_state(S1, "working")

focus("notes.txt")
ctl("set", "animate-working", "false")  # a beat changes the size
ctl("set", "show-on", "'always'")  # a covered icon on the desktop gets no layout
for colour, height, logo, sign, scale in (("#f4f5f8", 40, 36, 22, 1), ("#131313", 40, 36, 22, 1), ("#f4f5f8", 48, 44, 26, 1),
                                          ("#131313", 32, 28, 18, 1), ("#f4f5f8", 24, 22, 14, 1), ("#131313", 32, 28, 18, 2)):
    ctl("scale", str(scale)); ctl("bar", colour, str(height)); time.sleep(0.5)
    for count in (1, 2):
        if count == 2:
            emit(S2, "prompt", detail="x", pid=PID[S2], title=T2); wait_count("2")
        for mark in every_state():
            want = {"logo", "sign" if mark else "dot"} | ({"count"} if count == 2 else set())
            ready = wait_for(lambda st: set(panel(st)["parts"]) == want and panel(st)["parts"]["logo"]["w"] == logo * scale
                             and (not mark or panel(st)["parts"]["sign"]["w"] == sign * scale), 5)
            seen = [state() for _ in range(5)]
            check(f"U bar {height} {colour} at {scale}x, {count} session(s), {mark or 'working'}: right size, whole, inside the bar",
                  ready and all(st["barRect"]["h"] == height * scale for st in seen) and not any(misplaced(st) for st in seen),
                  [(st["barRect"], panel(st)["parts"], misplaced(st)) for st in seen[:2]])
        emit(S2, "session_end", reason="other"); wait_count(None)
    # The desktop icon follows: the same logo.
    check(f"U bar {height} at {scale}x: the logo on the desktop has the same size", wait_for(lambda st: tile(st)["parts"]["logo"]["w"] == logo * scale, 4), tile(state())["parts"])
ctl("scale", "1"); ctl("bar", "#f4f5f8", "40"); time.sleep(0.5)
# The size in the settings, changed with the command, while the shell runs. The
# command gets the environment of the test shell, so it uses the settings of that.
SCHEMAS = os.path.join(ROOT, "extension", "glanceagent@mehfooj.dev", "schemas")
def config(*args):
    env = dict(shell_process()[1])
    if os.path.exists(os.path.join(SCHEMAS, "gschemas.compiled")):
        env["AIMON_SCHEMA_DIR"] = SCHEMAS
    r = subprocess.run(["python3", "-B", os.path.join(ROOT, "scripts", "config.py"), "config", *args], env=env, capture_output=True, text=True, timeout=30)
    return r.stdout + r.stderr
def logos(st):
    return panel(st)["parts"]["logo"]["w"], tile(st)["parts"]["logo"]["w"]
for size, want in (("24", (24, 24)), ("48", (36, 36))):
    said = config("set", "size", size)
    ok = wait_for(lambda st: logos(st) == want and st["barRect"]["h"] == 40, 8)
    st = state()
    check(f"U size {size} in the settings: top bar and desktop follow at once, the bar keeps its height", ok and not misplaced(st), [logos(st), st["barRect"], misplaced(st)])
check("U a size that does not fit: the command says what is used instead", "48 asked, 36 used" in said, said)
config("reset", "size")
check("U size back to the default: fits the bar again", wait_for(lambda st: logos(st) == (36, 36), 8), logos(state()))
# A size from before, for the desktop only, is taken over when the extension starts.
ctl("set", "icon-size", "24")
switch_extension(False); switch_extension(True)
check("U a size chosen under its earlier name is kept", wait_for(lambda st: panel(st) and tile(st) and logos(st) == (24, 24), 15), state()["panel"])
config("reset", "size")
check("U that size is taken over once", wait_for(lambda st: logos(st) == (36, 36), 8), logos(state()))
ctl("bar", "#f4f5f8", "40")
ctl("set", "show-on", "'desktop'")
ctl("set", "animate-working", "true")

# The motion can be seen at this size, and never leaves the bar.
emit(S1, "permission", detail="Approve: Bash", request="u", title=T1); wait_state(S1, "waiting")
seen, began = [], time.time()
while time.time() - began < 2 or (len({panel(st)["pose"]["scale"] for st in seen}) < 3 and time.time() - began < 10):
    seen.append(state()); time.sleep(0.07)
scales = [panel(st)["pose"]["scale"] for st in seen]
check("U needs you: the icon beats, by a fifth, and never gets larger than its place", min(scales) < 0.85 and max(scales) <= 1, scales)
check("U needs you: whole in the bar all the time, and the sign is always there", all("sign" in panel(st)["parts"] and not misplaced(st) for st in seen),
      [panel(st)["parts"] for st in seen if "sign" not in panel(st)["parts"] or misplaced(st)][:2])
emit(S1, "permission_resolved", request="u"); wait_state(S1, "working")
ctl("bar"); time.sleep(0.5)

# Beside the clock, on both sides of it: a sign moves nothing, and a number that
# makes the icon wider does not move the clock.
for side, index in (("before", 0), ("after", 9)):
    ctl("set", "panel-placement", "'" + json.dumps({"claude-code": {"box": "center", "index": index}}) + "'"); time.sleep(0.6)
    st = state()
    check(f"U the icon is {side} the clock", (panel(st)["rect"]["x"] < st["clockRect"]["x"]) == (side == "before"), (panel(st)["rect"], st["clockRect"]))
    narrow = panel(st)["rect"]["w"]
    ctl("clock")
    emit(S1, "permission", detail="Approve: Bash", request="u", title=T1); wait_state(S1, "waiting"); time.sleep(0.6)
    st, moved = state(), ctl("clock")["result"]
    middle = lambda r: r["x"] + r["w"] / 2
    check(f"U {side} the clock: the bubble is under the icon", panel(st)["bubble"] == "need you!" and abs(middle(panel(st)["bubbleRect"]) - middle(panel(st)["rect"])) <= 1, panel(st))
    check(f"U {side} the clock: a sign comes, nothing moves", panel(st)["rect"]["w"] == narrow and moved["to"] - moved["from"] <= 0.5, (panel(st)["rect"], narrow, moved))
    emit(S2, "prompt", detail="x", pid=PID[S2], title=T2); wait_count("2"); time.sleep(0.4)
    st, moved = state(), ctl("clock")["result"]
    check(f"U {side} the clock: a number comes, the clock does not move", panel(st)["rect"]["w"] > narrow and moved["to"] - moved["from"] <= 0.5, (panel(st)["rect"], narrow, moved))
    emit(S2, "session_end", reason="other"); wait_count(None)
    if side == "after":
        break
    emit(S1, "permission_resolved", request="u"); wait_state(S1, "working")
# The test pointer starts in the top left corner, which opens the overview in some
# versions. Away from there first, so that what is open afterwards is from the drag.
ctl("pointer", "move", "700", "500"); time.sleep(1)
print("     the pointer arrives:", state()["input"])
focus("notes.txt")
closed = wait_for(lambda st: not st["input"]["overview"] and st["input"]["modalCount"] == 0, 5)
check("U before the drag: nothing is open", closed, state()["input"])
r, clock = panel(state())["rect"], state()["clockRect"]
for action, x in (("move", r["x"] + 20), ("down", r["x"] + 20), ("move", clock["x"]), ("move", clock["x"] - 20), ("up", clock["x"] - 20)):
    ctl("pointer", action, str(x), "15"); time.sleep(0.15)
time.sleep(0.4); st = state()
check("U dragged with its sign to the other side of the clock", panel(st)["rect"]["x"] < st["clockRect"]["x"] and abs(st["clockRect"]["x"] - clock["x"]) <= r["w"], (panel(st)["rect"], st["clockRect"], clock))
ctl("pointer", "move", "700", "500")
time.sleep(0.5)
check("U the drag opened nothing and left the focus alone", not state()["input"]["dateMenuOpen"] and not state()["input"]["overview"] and state()["input"]["modalCount"] == 0
      and "notes.txt" in (ctl("state")["focusAfter"] or ""), [state()["input"], ctl("state")["focusAfter"]])
emit(S1, "permission_resolved", request="u"); wait_state(S1, "working")
ctl("set", "panel-placement", "'{}'")

# N. With a second, smaller monitor: a tile saved where no monitor is, or across
# two of them, is fully visible on one, and its card opens on the same one.
def inside(r, m):
    return r["visible"] and m["x"] <= r["x"] and r["x"] + r["w"] <= m["x"] + m["w"] and m["y"] <= r["y"] and r["y"] + r["h"] <= m["y"] + m["h"]

if len(state()["monitors"]) > 1:
    first, second = state()["monitors"][:2]
    focus("notes.txt")
    ctl("set", "show-on", "'always'")
    for name, x, y in (("below the smaller monitor", second["x"] + 900, first["h"] - 60), ("across both monitors", second["x"] - 20, 300)):
        ctl("set", "tile-positions", "'" + json.dumps({"claude-code": {"x": x, "y": y}}) + "'")
        check(f"N tile {name}: fully visible on one", wait_for(lambda st: inside(tile(st)["rect"], second), 4), (tile(state())["rect"], second))
    r = tile(state())["rect"]
    ctl("pointer", "click", str(r["x"] + 22), str(r["y"] + 22))
    check("N its card: on the same monitor", wait_for(lambda st: st["preview"] and inside(st["previewRect"], second), 4), (state()["previewRect"], second))
    ctl("click", "claude-code"); time.sleep(0.4)
    ctl("set", "tile-positions", "'{}'"); ctl("set", "show-on", "'desktop'")
    focus("notes.txt")

# L. An OpenCode session asks, but no window shows it: it is set aside, and
# comes back when a client opens in its folder. A copy of `bash` named
# opencode stands in for the client.
def opencode(st):
    g = next((g for g in st["groups"] if g["provider"] == "opencode"), None)
    return [s["id"] for s in g["sessions"]] if g else []

def emit_oc(session, kind, cwd, **extra):
    with open(os.path.join(SPOOL, f"opencode--{session}.jsonl"), "a") as fh:
        fh.write(json.dumps({"v": 1, "ts": round(time.time(), 3), "provider": "opencode", "session": session,
                             "kind": kind, "cwd": cwd, "pid": os.getpid(), **extra}) + "\n")

def client_in(folder):
    os.makedirs(folder, exist_ok=True)
    return subprocess.Popen([os.path.join(WORK, "opencode"), "-c", "read"], cwd=folder, stdin=subprocess.PIPE)

shutil.copy(shutil.which("bash"), os.path.join(WORK, "opencode"))
others = []  # clients already running on this computer, each explained by a session
for pid in filter(str.isdigit, os.listdir("/proc")):
    try:
        if open(f"/proc/{pid}/comm").read().strip() == "opencode":
            others.append(os.readlink(f"/proc/{pid}/cwd"))
    except OSError:
        pass
A, B = os.path.join(WORK, "a"), os.path.join(WORK, "b")
one = client_in(A)
ctl("timing", "60", "600")
OA, OB = f"oa-{RUN}", f"ob-{RUN}"
# The logo follows the bar's own colour, at once and in both directions.
def oc_logo(name):
    return wait_for(lambda st: next((p for p in st["panel"] if p["provider"] == "opencode"), {}).get("logo") == name, 6)

for i, cwd in enumerate(others):
    emit_oc(f"other{i}-{RUN}", "prompt", cwd, detail="x")
emit_oc(OA, "prompt", A, detail="x")
for bar, logo in (("#131313", "opencode-dark.svg"), ("#f4f5f8", "opencode.svg"), ("#131313", "opencode-dark.svg")):
    ctl("bar", bar)
    check(f"L bar {bar}: the logo that can be seen on it", oc_logo(logo), state()["panel"])
# Through a see through bar only the text tells, and not every theme gives it to the buttons too.
ctl("bar", "transparent")
for text, logo in (("#f2f2f2", "opencode-dark.svg"), ("#1d1d1f", "opencode.svg"), ("#f2f2f2", "opencode-dark.svg")):
    ctl("labels", text)
    check(f"L see through bar, text {text}: the logo that can be seen with it", oc_logo(logo), state()["panel"])
ctl("labels"); ctl("bar", "#131313")
for i, cwd in enumerate(others):
    emit_oc(f"other{i}-{RUN}", "turn_complete", cwd)
emit_oc(OA, "turn_complete", A)
emit_oc(OB, "permission", B, detail="Approve: shell date", request="r1")
check("L asks: shown at first", wait_for(lambda st: OB in opencode(st)), opencode(state()))
check("L asks on a dark bar: the light logo", oc_logo("opencode-dark.svg"), state()["panel"])
check("L Claude Code: one logo for every bar", panel(state())["logo"] == "claude-code.svg", panel(state()))
ctl("timing", "60", "2")
check("L no window shows it: set aside", wait_for(lambda st: OB not in opencode(st) and OA in opencode(st), 20), opencode(state()))
check("L done on a dark bar: the light logo", oc_logo("opencode-dark.svg"), state()["panel"])
ctl("bar")
two = client_in(B)
check("L its window is back: asks again", wait_for(lambda st: OB in opencode(st), 20), opencode(state()))
elsewhere = client_in(os.path.join(WORK, "c"))
two.kill(); two.wait(); time.sleep(8)
check("L a client that may show it: kept", OB in opencode(state()), opencode(state()))
for p in (one, elsewhere):
    p.kill(); p.wait()
for s in (OA, OB, *(f"other{i}-{RUN}" for i in range(len(others)))):
    emit_oc(s, "session_end", WORK, reason="other")

# T. OpenCode cuts a long title in its tab. The user sits in that tab: quiet.
# When another session fits the same cut title, it is not sure: notify.
LONG, ALIKE = "React Router TanStack Start Next.js comparison", "React Router TanStack Start Next.js criticism"
CUT = f"OC | {LONG[:37]}…"
OT, OU = f"ot-{RUN}", f"ou-{RUN}"

# No client runs in this folder, so the agent's process counts: the terminal's child.
def emit_cut(session, kind, **extra):
    emit_oc(session, kind, os.path.join(WORK, "t"), pid=term_child, **extra)

ctl("timing", "60", "600")
set_title("org.test.Terminal", CUT)
focus("React Router")
ctl("tray-clear"); time.sleep(0.2); base = notes(state())
emit_cut(OT, "prompt", ts=round(time.time() - 20, 3), title=LONG, detail="x"); wait_state(OT, "working")
emit_cut(OT, "turn_complete", title=LONG)
check("T the tab with the cut title is in front: finished", wait_state(OT, "completed"), opencode(state()))
check("T the tab with the cut title is in front: no notification", notes(state()) == base, state()["notifications"])
emit_cut(OU, "prompt", title=ALIKE, detail="x"); wait_state(OU, "working")
emit_cut(OT, "permission", title=LONG, detail="Approve: shell date", request="r1"); wait_state(OT, "waiting")
check("T two sessions fit the cut title: notifies", notes(state()) == base + 1, state()["notifications"])
check("T its logo is on a light plate", [d for src in state()["notifications"] for d in src["drawn"]][-1:] == [True], state()["notifications"])
for s in (OT, OU):
    emit_cut(s, "session_end", reason="other")
focus("notes.txt")

# Q. Reports in a format this version cannot read: said until it was on the
# screen, then not again. The lock screen empties the list just as tray-clear does.
def unreadable(st):
    return [t for src in st["notifications"] for t in src["items"] if "cannot be shown" in t]

ctl("tray-clear"); time.sleep(0.2)
odd = f"odd-{RUN}"
ctl("dnd", "on"); time.sleep(0.8)
emit(odd, "prompt", v=2, provider="some-other-tool")
time.sleep(0.5)
check("Q another tool's file: ignored", not unreadable(state()), state()["notifications"])
emit(odd, "prompt", v=2)
check("Q under Do Not Disturb: only in the list", wait_for(lambda st: unreadable(st)) and not banner("cannot be shown", 2), state()["notifications"])
ctl("tray-clear"); time.sleep(0.2)
ctl("dnd", "off"); time.sleep(0.5)
emit(odd, "prompt", v=2)
check("Q nobody saw it: said again, with a banner", banner("cannot be shown"), state()["banner"])
check("Q unknown format: said in a notification", wait_for(lambda st: unreadable(st) == ["Claude Code sessions cannot be shown"]), state()["notifications"])
check("Q unknown format: says what to do", any("Log out and back in" in b and "glanceagent doctor" in b for b in bodies(state())), bodies(state()))
ctl("tray-clear"); time.sleep(0.2)
emit(odd, "turn_complete", v=2)
emit(S2, "prompt", detail="x", pid=PID[S2], title=T2)  # a line that is read shows that the one before was, too
wait_state(S2, "working"); time.sleep(0.5)
check("Q unknown format: said only once", not unreadable(state()), state()["notifications"])

# R. A question in such a report gets through every time, though not its text.
def held(st):
    return [b for b in bodies(st) if "The question cannot be shown here" in b]

ctl("tray-clear"); ctl("dnd", "on"); time.sleep(0.8)
emit(odd, "permission", v=2, detail="secret words")
check("R approval in an unknown format: shown under Do Not Disturb", banner("needs your approval"), state()["banner"])
check("R its text is not shown", len(held(state())) == 1 and "secret words" not in json.dumps(state()["notifications"]), bodies(state()))
odd2 = f"odd2-{RUN}"
emit(odd2, "input_needed", v=2)
check("R another question: replaces the first", banner("is waiting for input") and len(held(state())) == 1, bodies(state()))
emit(odd2, "tool_end", v=2); emit(odd, "tool_end", v=2)
check("R both answered: gone", wait_for(lambda st: not held(st) and not st["banner"]), state()["notifications"])
ctl("set", "approvals-get-through", "false")
emit(odd, "permission", v=2)
check("R setting off: held back", wait_for(lambda st: held(st)) and not banner("needs your approval", 2), state()["banner"])
emit(odd, "turn_complete", v=2)
ctl("set", "approvals-get-through", "true"); ctl("dnd", "off"); ctl("tray-clear")
for name in (odd, odd2):
    os.unlink(os.path.join(SPOOL, f"claude-code--{name}.jsonl"))

# O. The shell hangs for a moment while the icon and the tile move. They must
# carry on from where they were: an icon far away blanks the whole top bar.
ctl("set", "show-on", "'always'")
emit(S1, "prompt", detail="go on", title=T1); wait_state(S1, "working")
REST = {"angle": 0, "scale": 1, "y": 0}
def poses():
    st = state()
    return panel(st)["pose"], tile(st)["pose"]
seen = []
for i, ms in enumerate((100, 250, 400, 450, 500, 600, 700) * 3 + (1500,) * 3):
    ctl("stall", str(ms)); time.sleep(0.05 + i % 5 * 0.07)
    seen.append((ms, *poses()))
check("O after short and long hangs: icon and tile stay in their slots",
      all(p["y"] == 0 and p["scale"] == 1 and abs(p["angle"]) <= 12.01 for _, *both in seen for p in both) and state()["barFailures"] == 0, seen)
seen = []
def angles(n):
    return {round(p[n]["angle"]) for p in seen}
# At least a whole round of the steps, and longer when a slow computer sees few of them.
began = time.time()
while time.time() - began < 1.5 or (min(len(angles(0)), len(angles(1))) < 3 and time.time() - began < 10):
    seen.append(poses()); time.sleep(0.07)
check("O and both still tilt, to be seen", all(len(angles(n)) > 2 and max(angles(n)) - min(angles(n)) >= 12 for n in (0, 1)), seen)
check("O only in the known steps", all(a % 6 == 0 for n in (0, 1) for a in angles(n)), seen)

# Working may last for many minutes, so it must not keep the shell drawing. The
# quietest of a few spells counts: other things on the screen draw frames too.
def frames_a_second():
    rates = []
    for _ in range(4):
        n, t = ctl("frames")["result"]["frames"], time.time()
        time.sleep(2)
        rates.append((ctl("frames")["result"]["frames"] - n) / (time.time() - t))
    return rates

rates = frames_a_second()
check("O working: icon and tile share a few frames a second", 3 < sorted(rates)[-2] and min(rates) < 10, rates)
def no_steps():
    return at_rest() and wait_for(lambda st: not st["stepping"] and not tile(st)["moving"] and all(p == REST for p in poses()))
def both_step():
    return wait_for(lambda st: st["stepping"] and panel(st)["moving"] and tile(st)["moving"])
for name, off, on in (("GNOME's animations", ("reduced-motion", "on"), ("reduced-motion", "off")),
                      ("our own setting", ("set", "animate-working", "false"), ("set", "animate-working", "true"))):
    ctl(*off)
    check(f"O {name} switched off: still, and no timer", no_steps(), [state()["stepping"], panel(state()), tile(state())])
    ctl(*on)
    check(f"O {name} back on: both step", both_step(), [state()["stepping"], panel(state()), tile(state())])
ctl("fullscreen")
check("O hidden by a fullscreen window: no timer", wait_for(lambda st: not st["stepping"]), [ctl("state")["focusAfter"], state()["input"], state()["banner"], panel(state()), tile(state())])
ctl("fullscreen")
check("O back from fullscreen: both step", both_step(), [panel(state()), tile(state())])
# The turn ends at any point of a step: the icon beats and rests in its place.
for wait in (0, 0.25, 0.55):
    time.sleep(wait)
    turn(S2); turn(S1)
    check(f"O done {wait} s later: back in place, with its check", wait_for(lambda st: panel(st)["mark"] == "done" and panel(st)["beats"] >= 4 and not panel(st)["moving"])
          and all(p == REST for p in poses()) and not state()["stepping"], [state()["stepping"], panel(state()), tile(state())])
    for s in (S1, S2):
        emit(s, "prompt", detail="go on", title={S1: T1, S2: T2}[s]); wait_state(s, "working")
    check("O and at work again", both_step(), [panel(state()), tile(state())])
check("O the bar was never repaired", state()["barFailures"] == 0, state()["barFailures"])
ctl("set", "show-on", "'desktop'")

# S. The process of a session turned to another one more than a minute ago: the
# one it left goes, without a word. One that asks stays, whatever the process.
LEFT, ASKS, NEXT = f"left-{RUN}", f"asks-{RUN}", f"next-{RUN}"
focus("notes.txt")
ctl("tray-clear"); time.sleep(0.2)
ago = time.time() - 120
emit(LEFT, "prompt", ts=ago, detail="x", pid=PID[S2])
emit(ASKS, "prompt", ts=ago, detail="x", pid=PID[S2])
emit(ASKS, "permission", ts=ago + 1, detail="Approve: still open", agent="sub1", request="o1")
wait_state(LEFT, "working"); wait_state(ASKS, "waiting")
emit(NEXT, "session_start", ts=ago + 10, reason="resume", pid=PID[S2]); emit(NEXT, "prompt", detail="x", pid=PID[S2])
check("S a session its process has left goes", wait_for(lambda st: session_state(st, LEFT) is None and session_state(st, NEXT) == "working"), state()["groups"])
time.sleep(1)
st = state()
check("S one that asks stays, with its notification", session_state(st, ASKS) == "waiting" and notes(st) == 1, (st["groups"], st["notifications"]))
check("S the file of the first is gone", not os.path.exists(os.path.join(SPOOL, f"claude-code--{LEFT}.jsonl")), os.listdir(SPOOL))
for sid in (ASKS, NEXT):
    emit(sid, "session_end", reason="other")

# P. Should an animation break all the same, the bar repairs itself once and
# drops the icons the second time. The animation keeps running, as a real one
# would. Last: the icons stay out until the next login.
def break_icon():
    ctl("risky-motion", "claude-code"); time.sleep(0.5)
    ctl("stall", "1500")

emit(S1, "session_end", reason="other"); emit(S2, "session_end", reason="other")
wait_for(lambda st: panel(st) is None)
focus("notes.txt")
P1 = f"p1-{RUN}"
emit(P1, "prompt", pid=os.getpid()); emit(P1, "turn_complete")
check("P a still icon", wait_for(lambda st: panel(st) and not panel(st)["moving"]), panel(state()))
break_icon()
check("P broken once: noticed, back in its slot", wait_for(lambda st: st["barFailures"] == 1 and panel(st) and abs(panel(st)["pose"]["y"]) < 10, 10), (state()["barFailures"], panel(state())))
wait_for(lambda st: panel(st) and not panel(st)["moving"])
ctl("tray-clear"); time.sleep(0.2)
def titles(st):
    return [t for src in st["notifications"] for t in src["items"]]
OUT = "GlanceAgent took its icons out of the top bar"
break_icon()
check("P broken again: out of the bar", wait_for(lambda st: st["barFailures"] == 2 and not st["panel"], 10), (state()["barFailures"], state()["panel"]))
check("P one notification says so", titles(state()).count(OUT) == 1, state()["notifications"])
check("P the desktop tiles stay", tile(state()) is not None, state()["tiles"])

# Without icons an approval still reaches the user, and goes when answered.
ASKS = "Claude Code needs your approval"
emit(P1, "permission", detail="Approve: Bash", request="p1")
check("P without icons: an approval shows its banner", wait_for(lambda st: st["banner"] == ASKS), (state()["banner"], titles(state())))
check("P without icons: both notifications are there", sorted(titles(state())) == sorted([ASKS, OUT]), titles(state()))
emit(P1, "permission_resolved", request="p1")
check("P without icons: answered, withdrawn", wait_for(lambda st: titles(st) == [OUT]), titles(state()))
time.sleep(5)
check("P later: still out, not told again", not state()["panel"] and titles(state()) == [OUT], (state()["panel"], titles(state())))
# Locking the screen switches the extension off, and unlocking switches it on.
switch_extension(False); switch_extension(True)
check("P switched off and on: still out, and the list still says why", wait_for(lambda st: titles(st) == [OUT] and not st["panel"]), (state()["panel"], titles(state())))
check("P what to do comes first, and no banner", not banner("GlanceAgent took", 2) and bodies(state())[0].startswith("Log out and in"), (state()["banner"], bodies(state())))
emit(P1, "session_end", reason="other")

# Leave nothing behind for the next run: end sessions, close windows.
for sid in (S1, S2):
    emit(sid, "session_end", reason="other")
for app in ("org.test.Terminal", "org.test.Editor"):
    child = int(open(os.path.join(STATE, f"{app}.pid")).read())
    parent = int(open(f"/proc/{child}/stat").read().rsplit(")", 1)[1].split()[1])
    for pid in (child, int(open(os.path.join(STATE, f"{app}.pid2")).read()), parent):
        try: os.kill(pid, 15)
        except OSError: pass

# V. No window is open: the icon on the desktop floats. It floats on from where it is
# dropped; in a corner of the screen it stays, until a double click.
FLOAT = f"float-{RUN}"
def spot():
    r = tile(state())["parts"]["area"]
    return r["x"] + r["w"] / 2, r["y"] + r["h"] / 2
def away(a, b):
    return max(abs(a[0] - b[0]), abs(a[1] - b[1]))
def floats():
    at = spot()
    return wait_for(lambda st: away(spot(), at) > 15, 8)
def stays():
    at = spot()
    time.sleep(2.5)
    return away(spot(), at) <= 1
def drag(x, y):
    fx, fy = spot()
    ctl("pointer", "down", str(fx), str(fy)); time.sleep(0.15)
    for i in range(1, 5):
        ctl("pointer", "move", str(fx + (x - fx) * i / 4), str(fy + (y - fy) * i / 4))
    time.sleep(0.15)
    ctl("pointer", "up"); time.sleep(0.15)
    return spot()

ctl("set", "tile-positions", "'{}'")
ctl("pointer", "move", "700", "500")
emit(FLOAT, "prompt", pid=os.getpid(), detail="x")
check("V the empty desktop: the icon floats", wait_for(lambda st: tile(st) and tile(st)["shown"], 10) and floats(), state()["tiles"])
at = drag(800, 450)
check("V dropped in the middle: it is there", away(at, (800, 450)) < 80, at)
check("V dropped in the middle: it floats on", floats(), state()["tiles"])
screen = state()["monitors"][0]
corner = (screen["w"] - 60, screen["h"] - 60)
at = drag(*corner)
check("V dropped in a corner: it stays there", away(at, corner) < 40 and stays(), (at, spot()))
ctl("pointer", "double", *map(str, spot())); ctl("pointer", "move", "700", "500")
check("V double click: it floats again", floats(), (state()["tiles"], state()["preview"]))
ctl("set", "tile-positions", "'" + json.dumps({"claude-code": {"x": screen["w"] - 66, "y": 300}}) + "'")
check("V a place saved at the edge, not in a corner: it floats", floats(), state()["tiles"])
ctl("set", "tile-positions", "'{}'")
emit(FLOAT, "session_end", reason="other")

print(f"\n{'ALL PASS' if not failures else 'FAILED: ' + ', '.join(failures)}")
sys.exit(1 if failures else 0)
