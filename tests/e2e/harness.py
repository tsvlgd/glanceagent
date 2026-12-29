# What the end to end checks share: a remote control for the headless test shell
# that is running them, stand ins for agents, and the bookkeeping of results.
#
# The shell is found by AIMON_DEV_CONTROL (see scripts/dev-nested.sh), so nothing
# here can reach a real desktop session.
import json, os, shutil, signal, socket, subprocess, sys, time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DEV = os.path.join(os.environ["XDG_RUNTIME_DIR"], "aimon-dev")
WORK = os.environ.get("AIMON_E2E_DIR") or os.path.join(DEV, "e2e")
SPOOL = os.environ.get("AIMON_SPOOL_DIR") or os.path.join(WORK, "spool")
CONTROL = os.environ.setdefault("AIMON_DEV_CONTROL", os.path.join(DEV, "control"))
os.makedirs(SPOOL, mode=0o700, exist_ok=True)
failures = []


def ctl(*args):
    """The answer of the extension, or None while it is switched off."""
    r = subprocess.run([f"{ROOT}/scripts/devctl.sh", *map(str, args)], capture_output=True, text=True, timeout=10)
    try:
        return json.loads(r.stdout.strip().splitlines()[-1]).get("result")
    except (ValueError, IndexError):
        return None


def state():
    for _ in range(5):
        st = ctl("state")
        if st and "panel" in st:
            return st
        time.sleep(0.3)
    sys.exit("the extension does not answer")


def wait_for(ok, timeout=15):
    end = time.time() + timeout
    while time.time() < end:
        if ok(state()):
            return True
        time.sleep(0.15)
    return False


def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  -> {detail}"), flush=True)
    if not cond:
        failures.append(name)


def finish():
    print(f"\n{'ALL PASS' if not failures else 'FAILED: ' + ', '.join(failures)}")
    sys.exit(1 if failures else 0)


def emit(session, kind, provider="claude-code", ts=None, **extra):
    event = {"v": 1, "ts": round(ts or time.time(), 3), "provider": provider, "session": session,
             "kind": kind, "cwd": "/home/u/web-shop", **extra}
    with open(spool_file(session, provider), "a") as fh:
        fh.write(json.dumps(event) + "\n")


def spool_file(session, provider="claude-code"):
    return os.path.join(SPOOL, f"{provider}--{session}.jsonl")


def panel(st, provider="claude-code"):
    return next((p for p in st["panel"] if p["provider"] == provider), None)


def sessions(st):
    """{session: state} of everything shown."""
    return {s["id"]: s["state"] for g in st["groups"] for s in g["sessions"]}


def notes(st):
    """(title, first line of the text) of our notifications."""
    return sorted((t, (b or "").split("\n")[0]) for src in st["notifications"] if src["title"] == "GlanceAgent"
                  for t, b in zip(src["items"], src["bodies"]))


def program(name):
    """A copy of bash under another name, to stand in for an agent."""
    path = os.path.join(WORK, name)
    if not os.path.exists(path):
        shutil.copy(shutil.which("bash"), path)
    return path


def agent():
    """A process that stands for an agent and only waits."""
    return subprocess.Popen([program("claude"), "-c", "read"], stdin=subprocess.PIPE)


def shell_process():
    """(pid, environment) of the test shell."""
    for pid in filter(str.isdigit, os.listdir("/proc")):
        try:
            with open(f"/proc/{pid}/cmdline", "rb") as fh:
                argv = fh.read().split(b"\0")
            if os.path.basename(argv[0]) != b"gnome-shell" or b"--headless" not in argv:
                continue
            with open(f"/proc/{pid}/environ", "rb") as fh:
                env = dict(e.split("=", 1) for e in fh.read().decode("utf-8", "replace").split("\0") if "=" in e)
        except OSError:
            continue
        if env.get("AIMON_DEV_CONTROL") == CONTROL:
            return int(pid), env
    sys.exit("the test shell is not running")


def switch_extension(on):
    """What the switch in GNOME's Extensions app does."""
    uuid = "glanceagent@mehfooj.dev"
    _, env = shell_process()
    setting = ["org.gnome.shell", "enabled-extensions"]
    now = subprocess.run(["gsettings", "get", *setting], env=env, capture_output=True, text=True, check=True).stdout
    names = [n for n in now.replace("@as", "").strip(" []\n").replace("'", "").split(", ") if n and n != uuid]
    subprocess.run(["gsettings", "set", *setting, str(names + [uuid] * on)], env=env, check=True)
    end = time.time() + 20
    while time.time() < end:
        if bool(ctl("animations-on")) == on:
            return
        time.sleep(0.3)
    sys.exit(f"the extension did not go {'on' if on else 'off'}")


def restart_shell():
    """End the test shell and start it again the same way."""
    pid, env = shell_process()
    with open(f"/proc/{pid}/cmdline") as fh:
        argv = fh.read().split("\0")[:-1]
    os.kill(pid, signal.SIGTERM)
    for i in range(100):
        try:
            with open(f"/proc/{pid}/stat") as fh:
                if fh.read().rsplit(")", 1)[1].split()[0] == "Z":
                    break
        except OSError:
            break
        if i == 60:
            os.kill(pid, signal.SIGKILL)
        time.sleep(0.2)
    time.sleep(1)
    # The message bus ends with the shell when it was started only for it.
    bus = env["DBUS_SESSION_BUS_ADDRESS"].split("unix:path=")[-1].split(",")[0]
    try:
        with socket.socket(socket.AF_UNIX) as s:
            s.connect(bus)
    except OSError:
        del env["DBUS_SESSION_BUS_ADDRESS"]
        argv = ["dbus-run-session", "--", *argv]
    with open(os.path.join(WORK, "shell-restarted.log"), "w") as log:
        shell = subprocess.Popen(argv, env=env, stdout=log, stderr=log, stdin=subprocess.DEVNULL, start_new_session=True)
    # The caller started the first shell and has to end this one, also when it never
    # answers. Negative: the whole group, with the bus and what the shell started.
    with open(os.path.join(WORK, "shell.pid"), "w") as fh:
        fh.write(f"-{shell.pid}")
    end = time.time() + 90
    while time.time() < end:
        if (ctl("animations-on") or {}).get("enabled"):
            return
        time.sleep(1)
    sys.exit("the shell did not come back")
