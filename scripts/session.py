#!/usr/bin/env python3
"""Facts about the running desktop session, shared by the installer and doctor.

  session.py --extensions-dir    print the folder GNOME loads user extensions from

Stdlib only. AIMON_PROC_DIR replaces /proc in tests.
"""

import os
import sys

HOME = os.path.expanduser("~")
PROC = os.environ.get("AIMON_PROC_DIR", "/proc")


def environment(pid):
    """A process's environment, or None where the system hides it."""
    try:
        with open(os.path.join(PROC, pid, "environ"), "rb") as fh:
            return dict(e.split("=", 1) for e in fh.read().decode("utf-8", "replace").split("\0") if "=" in e)
    except OSError:
        return None


def processes(*names):
    """Pids of this user's processes with one of these command names.

    Processes with another home folder are left out: they belong to a test or
    a sandbox, or this is one and they belong to the real desktop.
    """
    found = []
    try:
        entries = os.listdir(PROC)
    except OSError:
        return found
    for pid in entries:
        if not pid.isdigit():
            continue
        try:
            with open(os.path.join(PROC, pid, "comm"), encoding="utf-8", errors="replace") as fh:
                if fh.read().strip() not in names or os.stat(os.path.join(PROC, pid)).st_uid != os.getuid():
                    continue
        except OSError:
            continue
        if (environment(pid) or {}).get("HOME", HOME) == HOME:
            found.append(pid)
    return found


def started_at(pid):
    """When a process started, in seconds since 1970, or None."""
    try:
        with open(os.path.join(PROC, pid, "stat"), encoding="utf-8", errors="replace") as fh:
            ticks = int(fh.read().rsplit(")", 1)[1].split()[19])
        with open(os.path.join(PROC, "stat"), encoding="utf-8") as fh:
            boot = next(int(line.split()[1]) for line in fh if line.startswith("btime "))
    except (OSError, ValueError, IndexError, StopIteration):
        return None
    return boot + ticks / os.sysconf("SC_CLK_TCK")


def data_home():
    """XDG_DATA_HOME as GNOME Shell sees it.

    A terminal can carry its own value (some packaged editors set one), so the
    running shell is asked first.
    """
    default = os.path.join(HOME, ".local", "share")
    for pid in processes("gnome-shell"):
        env = environment(pid)
        if env:
            return env.get("XDG_DATA_HOME") or default
    return os.environ.get("XDG_DATA_HOME") or default


def extensions_dir():
    return os.path.join(data_home(), "gnome-shell", "extensions")


if __name__ == "__main__":
    if sys.argv[1:] != ["--extensions-dir"]:
        print(__doc__)
        sys.exit(2)
    print(extensions_dir())
