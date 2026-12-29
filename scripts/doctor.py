#!/usr/bin/env python3
"""Say which link between the agents and the top bar is broken, and how to fix it.

  doctor.py [--json]

Walks the chain in order: GNOME, the extension, each agent's adapter, the
reports they write, and whether the extension is reading them. Read only. It
looks at names, times and version numbers in the report folder and never shows
anything else from it, so its output is safe to paste into a bug report. To test
an agent's hook it runs the command registered in the agent's settings, with a
made up event and a throwaway folder. Exit status 1 when something is broken.
Stdlib only.

Test hooks: AIMON_SPOOL_DIR (report folder) and AIMON_PROC_DIR (/proc).
"""

import functools
import json
import os
import re
import shlex
import shutil
import stat
import subprocess
import sys
import tempfile
import time

sys.dont_write_bytecode = True  # leave no __pycache__ beside an installed copy
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import claude_hooks  # noqa: E402
import session  # noqa: E402
from session import PROC, processes, started_at  # noqa: E402

UUID = "glanceagent@mehfooj.dev"
HERE = os.path.dirname(os.path.abspath(__file__))
HOME = os.path.expanduser("~")
CONFIG_HOME = os.environ.get("XDG_CONFIG_HOME") or os.path.join(HOME, ".config")
CLAUDE_DIR = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(HOME, ".claude")
PLUGIN = os.path.join(CONFIG_HOME, "opencode", "plugins", "glanceagent.js")
OLD_NAME = "ai-activity-monitor"  # what everything on disk was called before
# GNOME Shell's ExtensionState values.
ACTIVE, INACTIVE, ERROR, OUT_OF_DATE = 1, 2, 3, 4
RELOGIN = "Log out and back in."
DOWNLOAD = "Download the newest GlanceAgent from https://github.com/tsvlgd/glanceagent and run ./glanceagent install in its folder."
READ_MAX = 512 * 1024  # a report file is cut back at 256 KB
JSON_MAX = 16 * 1024 * 1024
REPORT_FILES_MAX = 200
SHIPPED = os.path.join(HERE, "..", "extension", UUID)  # the copy that comes with this file


def shown_command():
    """The glanceagent command as the user can type it, also with spaces in its path."""
    command = os.environ.get("GLANCEAGENT_CMD") or "./glanceagent"
    if HOME not in ("", "/") and command.startswith(HOME + "/"):
        return "~/" + shlex.quote(command[len(HOME) + 1:])
    return shlex.quote(command)


CMD = shown_command()
INSTALL = f"Run the installer again: {CMD} install"


def run(*cmd, timeout=10):
    """Output of a command, or None when it is missing, fails or hangs."""
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL,
                           env={**os.environ, "LC_ALL": "C"})
    except (OSError, subprocess.TimeoutExpired):
        return None
    return r.stdout.strip() if r.returncode == 0 else None


def tidy(text):
    return text.replace(HOME, "~") if HOME not in ("", "/") else text


def ago(seconds):
    seconds = max(0, int(seconds))
    for size, name in ((86400, "day"), (3600, "hour"), (60, "minute")):
        if seconds >= size:
            n = seconds // size
            return f"{n} {name}{'s' if n > 1 else ''} ago"
    return f"{seconds} second{'' if seconds == 1 else 's'} ago"


def read_regular(path, limit, end=False):
    """Up to limit bytes from the start or end of a regular file. OSError for anything else in its place.

    Opening a pipe or reading a device could block or never end. A link is
    followed, but not among the reports (end).
    """
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | (os.O_NOFOLLOW if end else 0))
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise OSError(f"not a regular file: {path}")
        with open(fd, "rb", closefd=False) as fh:
            fh.seek(max(0, st.st_size - limit) if end else 0)
            return fh.read(limit)
    finally:
        os.close(fd)


def read_json(path):
    """ValueError when the file does not hold JSON, or far more than belongs in it."""
    data = read_regular(path, JSON_MAX + 1)
    if len(data) > JSON_MAX:
        raise ValueError("too large")
    try:
        return json.loads(data.decode("utf-8")) if data.strip() else {}
    except RecursionError:
        raise ValueError("nested too deeply") from None


def read_metadata(folder):
    """An extension's metadata.json, with only values that are fit to be used and shown."""
    try:
        data = read_json(os.path.join(folder, "metadata.json"))
    except (OSError, ValueError):
        return {}
    if not isinstance(data, dict) or not data:
        return {}
    versions = data.get("shell-version")
    versions = [v for v in versions if isinstance(v, str) and re.fullmatch(r"[0-9]{1,3}(\.[0-9a-z]{1,8})?", v)] if isinstance(versions, list) else []
    return {**data, "version-name": safe_version(data.get("version-name")), "shell-version": versions}


def gsetting(key):
    out = run("gsettings", "get", "org.gnome.shell", key)
    return None if out is None else out.replace("@as ", "")


class Report:
    def __init__(self):
        self.checks = []
        self.versions = {}

    def add(self, check, status, text, fix=""):
        self.checks.append({"id": check, "status": status, "text": tidy(text), "fix": tidy(fix)})
        return status == "ok"

    def has(self, status):
        return any(c["status"] == status for c in self.checks)

    @property
    def ok(self):
        return all(c["status"] != "broken" for c in self.checks)


def spool_dir():
    base = os.environ.get("AIMON_SPOOL_DIR")
    if base:
        return base
    runtime = os.environ.get("XDG_RUNTIME_DIR") or f"/run/user/{os.getuid()}"
    return os.path.join(runtime, "glanceagent", "spool")


def installed_under_old_name():
    """Is any part still under the earlier name?

    The old hook file alone does not count: a stand in stays there after a move.
    """
    data = os.path.join(HOME, ".local", "share", OLD_NAME)
    parts = (os.path.join(data, "app"), os.path.join(data, "claude-settings"),
             os.path.join(os.path.dirname(PLUGIN), f"{OLD_NAME}.js"),
             os.path.join(HOME, ".local", "share", "gnome-shell", "extensions", f"{OLD_NAME}@local"))
    settings = [os.path.join(CLAUDE_DIR, "settings.json")]
    try:
        with open(os.path.join(HOME, ".local", "share", "glanceagent", "claude-settings"), encoding="utf-8") as fh:
            settings += fh.read().splitlines()
    except OSError:
        pass
    return any(map(os.path.lexists, parts)) or any(map(claude_hooks.outdated, settings))


def check_gnome(report, supported):
    out = run("gnome-shell", "--version")
    m = re.search(r"(\d+)(\.[\w.]+)?", out or "")
    if not m:
        return report.add("gnome", "broken", "GNOME Shell was not found.", "GlanceAgent needs the GNOME desktop, version 46 or newer.")
    version, major = m.group(0), m.group(1)
    report.versions["gnome"] = version
    if supported and major not in supported:
        return report.add("gnome", "broken", f"GNOME {version} is not supported.",
                          f"GlanceAgent works on GNOME {supported[0]} to {supported[-1]}.")
    return report.add("gnome", "ok", f"GNOME {version} is supported.")


def check_desktop(report):
    desktop = os.environ.get("XDG_CURRENT_DESKTOP", "")
    if desktop and "GNOME" not in desktop.upper().split(":"):
        report.add("desktop", "broken", f"You are in {desktop}. GlanceAgent only works in GNOME.",
                   "Log out, choose a GNOME session on the login screen, and log in again.")


def ask_gnome():
    """GNOME's own answer about the extension: None when it cannot be asked."""
    return run("gdbus", "call", "--session", "--dest", "org.gnome.Shell", "--object-path", "/org/gnome/Shell",
               "--method", "org.gnome.Shell.Extensions.GetExtensionInfo", UUID)


def answer_field(answer, field):
    m = re.search(rf"""'{field}': <(['"])(.*?)\1>""", answer or "")
    return m.group(2) if m else ""


def find_extension(answer):
    """(folder, is it where GNOME looks)"""
    loaded = answer_field(answer, "path")
    if loaded and os.path.isdir(loaded):
        return loaded, True
    for base in (session.extensions_dir(), "/usr/share/gnome-shell/extensions"):
        if os.path.isdir(os.path.join(base, UUID)):
            return os.path.join(base, UUID), True
    for base in (os.path.join(HOME, ".local", "share"), os.environ.get("XDG_DATA_HOME") or ""):
        path = os.path.join(base, "gnome-shell", "extensions", UUID)
        if base and os.path.isdir(path):
            return path, False
    return None, False


def changed_since_login(ext_dir):
    """The extension's files were written after the running GNOME Shell started.

    GNOME reads them once per login, so it may then still run older code. Only
    "may": an extension added for the first time is read right away.
    """
    starts = [s for s in map(started_at, processes("gnome-shell")) if s]
    newest = 0
    for base, _dirs, names in os.walk(ext_dir):
        for name in names:
            if name.endswith((".js", ".css")) or name == "metadata.json":
                try:
                    newest = max(newest, os.stat(os.path.join(base, name)).st_mtime)
                except OSError:
                    pass
    return bool(starts) and newest > max(starts) + 2


def check_extension(report, out, ext_dir, in_place, metadata):
    if not ext_dir:
        return report.add("installed", "broken", "The extension is not installed.", INSTALL)
    if not in_place:
        return report.add("installed", "broken",
                          f"The extension is in {ext_dir}, but GNOME looks in {session.extensions_dir()}.", INSTALL)
    if not metadata or not os.path.exists(os.path.join(ext_dir, "schemas", "gschemas.compiled")):
        return report.add("installed", "broken", "The installed extension is incomplete.", INSTALL)
    report.add("installed", "ok", "The extension is installed.")

    enabled = gsetting("enabled-extensions")
    if enabled is None:
        report.add("enabled", "unknown", "Could not read whether the extension is switched on.")
    elif gsetting("disable-user-extensions") == "true":
        return report.add("enabled", "broken", "All extensions are switched off on this computer.",
                          "Open Extension Manager (or the Extensions app) and turn on the main switch at the top.")
    elif UUID not in enabled or UUID in (gsetting("disabled-extensions") or ""):
        return report.add("enabled", "broken", "The extension is switched off.",
                          "Turn on GlanceAgent in Extension Manager (or the Extensions app). If it is not listed, log out and back in first.")
    else:
        report.add("enabled", "ok", "The extension is switched on.")

    if out is None:
        return report.add("running", "unknown", "Could not ask GNOME whether the extension is running.",
                          "Run this inside your GNOME session, not over SSH.")
    state = re.search(r"'state': <(\d+)", out)
    if not state:
        return report.add("running", "broken", "GNOME has not loaded the extension yet.", RELOGIN)
    state = int(state.group(1))
    if state == ACTIVE:
        # GNOME reads the files once per login; an upgrade waits for the next one.
        loaded, on_disk = safe_version(answer_field(out, "version-name")), metadata.get("version-name")
        if loaded != on_disk:
            report.versions["running"] = loaded or "an older copy"
            return report.add("running", "broken", "GNOME still runs the previous version of the extension.", RELOGIN)
        if not changed_since_login(ext_dir):
            return report.add("running", "ok", "The extension is running.")
        report.add("running", "waiting", "The extension is running, but it was installed again after you logged in, "
                   "so GNOME may still run the older copy.", RELOGIN)
        return True
    if state == OUT_OF_DATE:
        return report.add("running", "broken", "GNOME refuses the extension: this GNOME version is not in its list.", INSTALL)
    if state == ERROR:
        error = answer_field(out, "error")
        detail = f" GNOME says: {error}" if error else ""
        return report.add("running", "broken", f"The extension stopped with an error.{detail}",
                          f"{RELOGIN} If it happens again, report it with this output.")
    return report.add("running", "broken", "The extension is loaded but not running.", RELOGIN)


def hook_report(command):
    """The report the registered command writes when run the way Claude Code does, or None.

    It goes to a throwaway folder. A written report is the proof: the command
    also ends well when the hook file is missing, so that it never blocks the agent.
    """
    payload = json.dumps({"hook_event_name": "SessionStart", "session_id": "doctor", "cwd": "/"})
    with tempfile.TemporaryDirectory() as tmp:
        try:
            subprocess.run(["sh", "-c", command], input=payload, capture_output=True, text=True, timeout=10,
                           env={**os.environ, "AIMON_SPOOL_DIR": tmp})
        except (OSError, subprocess.TimeoutExpired):
            return None
        for name in os.listdir(tmp):
            if name.endswith(".jsonl"):
                return last_start(os.path.join(tmp, name)) or {}
    return None


def hook_files(command):
    """The hook files a registered command names."""
    try:
        words = shlex.split(command)
    except ValueError:
        return []
    return [w for w in words if w.endswith((claude_hooks.HOOK, claude_hooks.OLD_HOOK))]


def check_claude(report):
    """(connected, when the hook file was installed, a report it wrote)"""
    if not (shutil.which("claude") or os.path.isdir(CLAUDE_DIR)):
        report.add("claude", "skipped", "Claude Code was not found on this computer.")
        return None, None, None
    fix = f"Connect it: {CMD} install --claude"

    def broken(text, how=fix):
        report.add("claude", "broken", text, how)
        return False, None, None

    settings_path = os.path.join(CLAUDE_DIR, "settings.json")
    try:
        settings = read_json(settings_path) if os.path.exists(settings_path) else {}
        reason = claude_hooks.problem(settings)
    except (OSError, ValueError):
        reason = "unreadable"
    if reason:
        return broken(f"Claude Code's settings file cannot be read: {settings_path}",
                      "Repair the file (it must be valid JSON), then run this again.")
    registered = claude_hooks.registered(settings)
    wanted = claude_hooks.wanted_events(settings)
    connected = [e for e in wanted if e in registered]
    if not connected:
        return broken("Claude Code is not connected: its settings do not mention the hook.")
    if claude_hooks.unknown_events(settings):
        return broken("Claude Code is older than its GlanceAgent entries, so it may ask about them when it starts.",
                      f"Update Claude Code, or fit the entries to this version: {CMD} install --claude")
    missing = [e for e in wanted if e not in registered]
    if any(e in claude_hooks.EVENTS for e in missing):
        return broken(f"Claude Code is only partly connected ({len(connected)} of {len(wanted)} events).")
    if settings.get("disableAllHooks"):
        return broken("Claude Code has all hooks switched off.", f"Remove disableAllHooks from {settings_path}")
    commands = sorted({c for found in registered.values() for c in found})
    files = [f for c in commands for f in hook_files(c)]
    if any(not os.path.exists(f) for f in files):
        return broken("Claude Code is not connected: its settings name a hook file that is missing.")
    written = [hook_report(c) for c in commands]
    if None in written:
        return broken("The Claude Code hook does not run on this computer.",
                      "Check that python3 works: python3 --version (3.9 or newer)")
    if missing:
        report.add("claude", "waiting", "Claude Code is connected. It can also report when you interrupt it or refuse a subagent.",
                   f"Run install again to add that: {CMD} install --claude")
    else:
        report.add("claude", "ok", "Claude Code is connected, and a test report was written.")
    return True, max((os.stat(f).st_mtime for f in files), default=None), written[0]


def check_opencode(report):
    """(connected, when the plugin was installed)"""
    if not (shutil.which("opencode") or os.path.isdir(os.path.join(CONFIG_HOME, "opencode"))):
        report.add("opencode", "skipped", "OpenCode was not found on this computer.")
        return None, None
    version = agent_version("opencode")
    if version and int(version.split(".")[0]) < 2:
        report.add("opencode", "broken", f"OpenCode {version} is too old. GlanceAgent needs version 2 or newer.", "Update OpenCode.")
        return False, None
    if not os.path.exists(PLUGIN):
        report.add("opencode", "broken", "OpenCode is not connected: the plugin file is missing.",
                   f"Connect it: {CMD} install --opencode")
        return False, None
    report.add("opencode", "ok", "OpenCode has the plugin.")
    return True, os.stat(PLUGIN).st_mtime


@functools.lru_cache
def agent_version(name):
    """The version an agent prints, or None."""
    if not shutil.which(name):
        return None
    m = re.search(r"\d+(\.\d+)+", run(name, "--version") or "")
    return m.group(0) if m else None


def read_some(path, end=False):
    """Up to READ_MAX bytes from the start or end of a regular file, or b"" when it cannot be read."""
    try:
        return read_regular(path, READ_MAX, end)
    except OSError:
        return b""


def last_start(path):
    """The newest session_start report in a file, or None. Only for version numbers: never show its text."""
    data = read_some(path, end=True)
    at = len(data)
    for _ in range(20):  # the adapters write this only as a kind; do not let another file take long
        at = data.rfind(b'"session_start"', 0, at)
        if at < 0:
            break
        line_end = data.find(b"\n", at)
        try:
            row = json.loads(data[data.rfind(b"\n", 0, at) + 1:line_end if line_end >= 0 else None])
        except (ValueError, RecursionError):
            continue
        if isinstance(row, dict) and row.get("kind") == "session_start":
            return row
    return None


def safe_version(value):
    """A version that is fit to be shown, or None. Files can hold anything: long text, line breaks, terminal codes."""
    return value if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 ._+-]{0,31}", value) else None


def source_value(path, pattern):
    """What a line of an installed file says, or None."""
    m = re.search(pattern, read_some(path).decode("utf-8", "replace"), re.M)
    return m.group(1) if m else None


def schema_of(ext_dir):
    """The version of the report format an extension reads."""
    found = source_value(os.path.join(ext_dir or "", "lib", "core", "model.js"), r"^export const SCHEMA_VERSION = ([0-9]{1,9});")
    return int(found) if found else None


def plugin_part():
    """(report format, version) of the installed OpenCode plugin; None where it does not say."""
    schema = source_value(PLUGIN, r"^const SCHEMA_VERSION = ([0-9]{1,9});")
    return int(schema) if schema else None, safe_version(source_value(PLUGIN, r"^const VERSION = '([^']*)'"))


def running_plugins():
    """(report format, version) of the plugin in each running OpenCode that has reported.

    OpenCode keeps the plugin it started with. The newest first report of a
    session that a process wrote tells which one that is.
    """
    started = {pid: started_at(pid) or 0 for pid in processes("opencode", "opencode.exe")}
    if not started:
        return []
    files = []
    try:
        for entry in os.scandir(spool_dir()):
            if entry.name.startswith("opencode--") and entry.name.endswith(".jsonl") and entry.is_file(follow_symlinks=False):
                files.append((entry.stat(follow_symlinks=False).st_mtime, entry.path))
    except OSError:
        pass
    newest = {}
    # A file older than every running process cannot be theirs.
    recent = sorted((f for f in files if f[0] >= min(started.values()) - 1), reverse=True)
    for _, path in recent[:REPORT_FILES_MAX]:
        row = last_start(path) or {}
        pid, ts = row.get("pid"), row.get("ts")
        if type(pid) is not int or type(ts) not in (int, float):
            continue
        pid = str(pid)
        # Before the process started, its number belonged to another one.
        if pid in started and ts >= started[pid] - 1 and ts > newest.get(pid, (0,))[0]:
            newest[pid] = ts, part_of(row)
    return [part for _, part in newest.values()]


def part_of(row):
    """(report format, version) from a report."""
    schema = row.get("v")
    return schema if type(schema) is int else None, safe_version(row.get("adapter"))


def release_order(version):
    """A sort key, or None for a copy whose age its name does not tell: a source copy or a build between releases."""
    m = re.fullmatch(r"([0-9]+)\.([0-9]+)\.([0-9]+)(?:[ -](.+))?", version or "")
    if not m or (m.group(4) or "").startswith("dev"):
        return None
    before = [(0, int(p), "") if p.isdigit() else (1, 0, p) for p in re.findall(r"[0-9]+|[A-Za-z]+", m.group(4) or "")]
    return tuple(map(int, m.group(1, 2, 3))), not before, before


def not_older(version, other):
    """Is a version surely not older than another one?"""
    a, b = release_order(version), release_order(other)
    return version == other or (a is not None and b is not None and a >= b)


def check_versions(report, ext_dir, version, shipped, parts):
    """Do the hook and the plugin fit the extension? They are installed separately.

    version, shipped: of the extension and of the copy the installer has.
    parts: {name: (report format, version)}. Another format breaks the
    connection. Another version of the same format still works, so that is only
    worth an update. What a part does not say is not guessed.
    """
    schema, shipped_schema = schema_of(ext_dir), schema_of(SHIPPED)
    keeps_extension = not_older(shipped, version)  # the installer would not put an older one in its place
    told = {}  # the same thing about two parts is one line
    fits = 0
    for name, (part_schema, part_version) in parts.items():
        if None not in (schema, part_schema) and schema != part_schema:
            status, extension_older = "broken", part_schema > schema
            installer_helps = shipped_schema == max(schema, part_schema)
        elif not (version and part_version) or part_version == "source":
            continue
        elif version == part_version:
            fits += 1
            continue
        else:
            status, mine, its = "update", release_order(version), release_order(part_version)
            extension_older = None if mine is None or its is None or mine == its else its > mine
            installer_helps = not extension_older or not_older(shipped, part_version)
        told.setdefault((status, extension_older, keeps_extension and installer_helps), []).append((name, part_version))
    for (status, extension_older, installer_helps), found in told.items():
        known = version and all(v and v != "source" for _, v in found)
        extension = f"extension ({version})" if known else "extension"
        names = [f"the {n} ({v})" if known else f"the {n}" for n, v in found]
        their = "their" if len(found) > 1 else "its"
        if extension_older is None:
            text = f"{', '.join([f'The {extension}', *names[:-1]])} and {names[-1]} come from different builds."
        elif extension_older:
            text = f"The {extension} is older than {' and '.join(names)}"
            text += f" and cannot read {their} reports." if status == "broken" else "."
        else:
            text = f"T{' and '.join(names)[1:]} {'are' if len(found) > 1 else 'is'} older than the {extension}"
            text += f", which cannot read {their} reports." if status == "broken" else "."
        fix = f"{INSTALL}." if installer_helps else DOWNLOAD
        report.add("versions", status, text, fix if extension_older is False else f"{fix} Then log out and back in.")
    if parts and fits == len(parts):
        report.add("versions", "ok", "All installed parts have the same version.")


def check_running_plugin(report, ext_dir):
    """OpenCode may still run the plugin it had before an update."""
    schema, installed = schema_of(ext_dir), plugin_part()
    # A plugin that names no version is from before plugins did.
    others = [p for p in running_plugins() if (p[0] != installed[0] and None not in (p[0], installed[0])) or (installed[1] and p[1] != installed[1])]
    if not others:
        return
    dropped = any(None not in (schema, p[0]) and p[0] != schema == installed[0] for p in others)
    report.add("opencode-running", "broken" if dropped else "update",
               "OpenCode still runs another copy of the plugin than the installed one"
               + (", and the extension cannot read its reports." if dropped else "."),
               "Restart OpenCode and its background server.")


def check_reports(report, agents):
    folder = spool_dir()
    newest = {}
    try:
        for name in os.listdir(folder):
            if name.endswith(".jsonl") and "--" in name:
                provider = name.split("--", 1)[0]
                newest[provider] = max(newest.get(provider, 0), os.stat(os.path.join(folder, name)).st_mtime)
    except OSError:
        pass
    for agent in agents:
        if not agent["connected"]:
            continue
        name, check, last = agent["name"], f"reports-{agent['provider']}", newest.get(agent["provider"])
        starts = [started_at(p) for p in processes(*agent["commands"])]
        started = max((s for s in starts if s), default=None)
        since = f" It last reported {ago(time.time() - last)}." if last else ""
        if last and not (started and started > last + 1):
            report.add(check, "ok", f"{name} last reported {ago(time.time() - last)}.")
        elif not starts:
            report.add(check, "waiting", f"{name} has no open session to report.",
                       f"Start {name}, send it a message, then run this again.")
        elif last or not agent["silence_is_a_fault"](started):
            report.add(check, "waiting", f"{name} is open but has not reported yet.{since}",
                       "Send it a message, then run this again. If this stays, start a new session.")
        else:
            report.add(check, "broken", f"{name} is running but has not reported anything.", agent["restart"])
    return folder


def check_reading(report, folder, running):
    """The running shell holds a watch on the report folder; the kernel lists it."""
    if not running:
        return
    try:
        st = os.stat(folder)
    except OSError:
        report.add("reading", "broken", "The report folder does not exist although the extension is running.", RELOGIN)
        return
    device = (os.major(st.st_dev) << 20) | os.minor(st.st_dev)
    watch = re.compile(rf"^inotify .*\bino:{st.st_ino:x} sdev:{device:x} ", re.M)
    readable = False
    for pid in processes("gnome-shell"):
        fdinfo = os.path.join(PROC, pid, "fdinfo")
        try:
            names = os.listdir(fdinfo)
        except OSError:
            continue
        for fd in names:
            try:
                with open(os.path.join(fdinfo, fd), encoding="utf-8", errors="replace") as fh:
                    text = fh.read()
            except OSError:
                continue
            readable = True
            if watch.search(text):
                report.add("reading", "ok", "The extension is reading the reports.")
                return
    if readable:
        report.add("reading", "broken", "The extension is running but not reading the reports.",
                   f"Turn GlanceAgent off and on in Extension Manager. If that does not help: {RELOGIN.lower()}")
    else:
        report.add("reading", "unknown", "This computer does not let us see whether the extension is reading the reports.")


def collect_versions(report, metadata):
    v = report.versions
    v["glanceagent"] = str((metadata or {}).get("version-name") or "source copy")
    try:
        with open("/etc/os-release", encoding="utf-8") as fh:
            m = re.search(r'^PRETTY_NAME="?([^"\n]*)', fh.read(), re.M)
        v["system"] = m.group(1) if m else "unknown"
    except OSError:
        v["system"] = "unknown"
    v["session"] = os.environ.get("XDG_SESSION_TYPE", "unknown")
    v["python"] = ".".join(map(str, sys.version_info[:3]))
    for name in ("claude", "opencode"):
        if shutil.which(name):
            v[name] = agent_version(name) or "unknown"


def diagnose():
    report = Report()
    answer = ask_gnome()
    ext_dir, in_place = find_extension(answer)
    installed, shipped = read_metadata(ext_dir) if ext_dir else {}, read_metadata(SHIPPED)
    check_desktop(report)
    check_gnome(report, installed.get("shell-version") or shipped.get("shell-version"))
    if installed_under_old_name():
        # The parts look for each other under the new name: one cause, one line.
        report.add("earlier-name", "broken", f"GlanceAgent is installed under its earlier name, {OLD_NAME}, or was only partly moved from it.",
                   f"Move it: {CMD} install")
        collect_versions(report, installed)
        return report
    running = check_extension(report, answer, ext_dir, in_place, installed)
    claude, hook_since, hook_wrote = check_claude(report)
    opencode, plugin_since = check_opencode(report)
    parts = {}
    if claude:
        parts["Claude Code hook"] = part_of(hook_wrote)
    if opencode:
        parts["OpenCode plugin"] = plugin_part()
    check_versions(report, ext_dir, installed.get("version-name"), shipped.get("version-name"), parts)
    if opencode:
        check_running_plugin(report, ext_dir)
    if claude is None and opencode is None:
        report.add("agents", "broken", "No supported agent was found.", f"Install Claude Code or OpenCode, then: {CMD} install")
    folder = check_reports(report, [
        # Claude Code reports when a session starts, so a session younger than
        # the hook that stayed silent is a fault; an older one was just idle.
        {"provider": "claude-code", "name": "Claude Code", "commands": ("claude",), "connected": claude,
         "silence_is_a_fault": lambda start: not (start and hook_since and start < hook_since),
         "restart": "Send a message in Claude Code, then run this again. If this stays, start a new session."},
        # OpenCode reports only once a session does something, and loads its
        # plugin at start: one older than the plugin cannot have it.
        {"provider": "opencode", "name": "OpenCode", "commands": ("opencode", "opencode.exe"), "connected": opencode,
         "silence_is_a_fault": lambda start: bool(start and plugin_since and start < plugin_since),
         "restart": "It started before the plugin was installed. Restart OpenCode and its background server."},
    ])
    check_reading(report, folder, running)
    collect_versions(report, installed)
    return report


LABEL = {"ok": "ok", "broken": "BROKEN", "update": "update", "waiting": "waiting", "unknown": "unknown", "skipped": "skipped"}


def main(argv):
    if any(a in ("-h", "--help") for a in argv[1:]):
        print(__doc__)
        return 0
    unknown = [a for a in argv[1:] if a != "--json"]
    if unknown:
        print(f"unknown option {unknown[0]}", file=sys.stderr)
        return 2
    report = diagnose()
    if "--json" in argv:
        print(json.dumps({"ok": report.ok, "complete": not report.has("unknown"), "checks": report.checks, "versions": report.versions}, indent=2))
        return 0 if report.ok else 1
    for c in report.checks:
        print(f"{LABEL[c['status']]:<8} {c['text']}")
        if c["fix"] and c["status"] != "ok":
            print(f"         -> {c['fix']}")
    print()
    print("Versions: " + ", ".join(f"{k} {v}" for k, v in report.versions.items()))
    broken = [c for c in report.checks if c["status"] == "broken"]
    reporting = any(c["id"].startswith("reports-") and c["status"] == "ok" for c in report.checks)
    if broken:
        print(f"{len(broken)} thing{'s' if len(broken) > 1 else ''} to fix. Start with the first one.")
    elif any(c["id"] == "running" and c["status"] == "waiting" for c in report.checks):
        print("Nothing broken was found. Log out and back in to be sure that the newest version runs.")
    elif report.has("update"):
        print("Nothing broken was found, but not all parts have the same version. See the line marked update.")
    elif report.has("unknown"):
        print("Nothing broken was found, but not everything could be checked. See the lines marked unknown.")
    elif reporting:
        print("No problem found.")
    else:
        print("No problem found. Start an agent session to see it in the top bar.")
    return 0 if report.ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
