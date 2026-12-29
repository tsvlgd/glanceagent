#!/usr/bin/env python3
"""Hours of use in minutes: does the extension stay level?

  python3 -I tests/stress/long_run.py <minutes> [<shell log>]

Runs against a headless test shell, in the environment of tests/e2e. Four
Claude Code sessions and one OpenCode session work, ask, finish, fail, are
killed and grow until their file is compacted, about ten events a second, with
the real waits and timers of the extension. The card opens, sessions are
switched, the pointer passes over the icon.

After every round all sessions end. What is left then is compared with the same
moment after the first rounds:

  remembered  sessions the extension still knows                exactly 0
  actors      things on the screen                              at most 5 more
  files       open files                                        at most 5 more
  memory      private to the shell, last third against first    at most MEMORY_MB more
  idle        processor use with nothing to show                at most 5 points more

The size of the numbers means little: this shell draws in software, without a
screen to pace it. Growth means something. All rounds go to long-run.csv.
"""
import importlib.util, os, random, statistics, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "e2e"))
from harness import ROOT, SPOOL, WORK, agent, check, ctl, finish, panel, program, shell_process, spool_file, state, wait_for  # noqa: E402
import json, subprocess  # noqa: E402

MEMORY_MB = 25
BUSY_SECONDS, IDLE_SECONDS, WARM_UP = 75, 10, 2
minutes = float(sys.argv[1])
log = sys.argv[2] if len(sys.argv) > 2 else None
random.seed(1)
spec = importlib.util.spec_from_file_location("hook", os.path.join(ROOT, "adapters", "claude-code", "glanceagent_hook.py"))
hook = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hook)
PID = shell_process()[0]
events = 0


def ticks():
    with open(f"/proc/{PID}/stat") as fh:
        return sum(map(int, fh.read().rsplit(")", 1)[1].split()[11:13]))


def processor(seconds):
    """Percent of one core."""
    a, t = ticks(), time.time()
    time.sleep(seconds)
    return (ticks() - a) / os.sysconf("SC_CLK_TCK") / (time.time() - t) * 100


def memory():
    """Private memory in MB: what would be free again without this process."""
    with open(f"/proc/{PID}/smaps_rollup") as fh:
        return sum(int(line.split()[1]) for line in fh if line.startswith(("Private_", "Swap:"))) / 1024


class Session:
    def __init__(self, name, provider="claude-code"):
        self.name, self.provider, self.steps = name, provider, []
        folder = os.path.join(WORK, name.split("-")[0])
        os.makedirs(folder, exist_ok=True)
        self.folder = folder
        if provider == "opencode":
            self.process = subprocess.Popen([program("opencode"), "-c", "read"], cwd=folder, stdin=subprocess.PIPE)
        else:
            self.process = agent()
        self.write("session_start")

    def write(self, kind, ago=0, **extra):
        # Through the writer of the hook, which compacts large files.
        global events
        events += 1
        pid = os.getpid() if self.provider == "opencode" else self.process.pid
        event = {"v": 1, "ts": round(time.time() - ago, 3), "provider": self.provider, "session": self.name,
                 "kind": kind, "cwd": self.folder, "pid": pid, **extra}
        hook.append_line(spool_file(self.name, self.provider), json.dumps(event) + "\n")

    def step(self):
        """The next event of a believable turn."""
        if not self.steps:
            self.steps = [("prompt", {"ago": 20, "detail": f"change number {events}", "title": f"Task {events}"})]
            for i in range(random.randint(2, 12)):
                what = f"Editing file{random.randint(1, 999)}.ts"
                self.steps.append(("tool_start", {"tool": "Edit", "detail": what}))
                if random.random() < 0.15:
                    self.steps += [("permission", {"detail": f"Approve: {what}", "request": f"r{i}"})] + [None] * 8
                    self.steps.append(("permission_resolved", {"request": f"r{i}"}))
                self.steps.append(("tool_end", {"tool": "Edit"}))
            self.steps.append(random.choice([("turn_complete", {})] * 4 + [("turn_error", {"detail": "Stopped: rate limit"})]))
            self.steps += [None] * 6
        step = self.steps.pop(0)
        if step:
            self.write(step[0], **step[1])

    def end(self, killed=False):
        if not killed:
            self.write("session_end", reason="other")
        self.process.kill()
        self.process.wait()


def round_of_use(number):
    team = [Session(f"s{i}-{number}") for i in range(4)] + [Session(f"oc-{number}", "opencode")]
    long_one = team[0]
    end, look = time.time() + BUSY_SECONDS, time.time() + 10
    a, t = ticks(), time.time()
    while time.time() < end:
        random.choice(team).step()
        time.sleep(random.uniform(0.02, 0.18))
        if time.time() > look:
            look = time.time() + 15
            icon = panel(state())
            if icon:
                x, y = icon["rect"]["x"] + icon["rect"]["w"] // 2, icon["rect"]["h"] // 2
                ctl("pointer", "move", x, y); time.sleep(0.5)
                ctl("pointer", "click", x, y); time.sleep(0.5)
                ctl("pill", 1); time.sleep(0.5)
                ctl("pointer", "click", 700, 700)
            for _ in range(400):  # a long session: its file is compacted
                long_one.write("tool_start", tool="Bash", detail="Running the tests " + "x" * 80)
                long_one.write("tool_end", tool="Bash")
    busy = (ticks() - a) / os.sysconf("SC_CLK_TCK") / (time.time() - t) * 100
    team[1].end(killed=True)
    for s in team[2:] + team[:1]:
        s.end()
    ctl("pointer", "move", 700, 700)
    wait_for(lambda st: st["remembered"] == 0 and not panel(st), 20)
    ctl("tray-clear")
    time.sleep(5)  # bubbles and banners fade
    idle = processor(IDLE_SECONDS)
    actors = ctl("actors")["actors"]
    time.sleep(1)
    return {"minute": round((time.time() - began) / 60, 1), "events": events, "remembered": state()["remembered"], "actors": actors,
            "files": len(os.listdir(f"/proc/{PID}/fd")), "memory": round(memory(), 1), "idle": round(idle, 1), "busy": round(busy, 1)}


began = time.time()
rounds = []
with open(os.path.join(WORK, "long-run.csv"), "w") as csv:
    while time.time() - began < minutes * 60 or len(rounds) < WARM_UP + 3:
        r = round_of_use(len(rounds))
        if not rounds:
            print(*r, sep=",", file=csv)
        rounds.append(r)
        print(*r.values(), sep=",", file=csv, flush=True)
        print("  ".join(f"{k} {v}" for k, v in r.items()), flush=True)

warm = rounds[WARM_UP:]
third = max(1, len(warm) // 3)


def growth(key):
    return round(statistics.median(r[key] for r in warm[-third:]) - statistics.median(r[key] for r in warm[:third]), 1)


check("nothing is remembered of ended sessions", all(r["remembered"] == 0 for r in rounds), [r["remembered"] for r in rounds])
for key, most in (("actors", 5), ("files", 5), ("memory", MEMORY_MB), ("idle", 5)):
    check(f"{key}: {growth(key):+} (at most +{most})", growth(key) <= most, [r[key] for r in rounds])
if log:
    with open(log, errors="replace") as fh:
        bad = [line.strip() for line in fh if "set_viewport" in line or "JS ERROR" in line]
    check("the shell logged no error", not bad, (len(bad), bad[:3]))
check("the files of ended sessions are gone", not os.listdir(SPOOL), os.listdir(SPOOL))
finish()
