#!/usr/bin/env python3
"""Add or remove GlanceAgent hook entries in a Claude Code settings file.

  claude_hooks.py check     <settings.json>
  claude_hooks.py install   <settings.json> <hook_script> [--dry-run]
  claude_hooks.py uninstall <settings.json> [--dry-run]
  claude_hooks.py status    <settings.json>
  claude_hooks.py outdated  < list of settings files, one per line

Only hooks whose command names our hook file are ever added or removed; every
other hook and setting keeps its meaning (the file is written again with 2
space indentation). A timestamped backup is written before any change, and
nothing is written when nothing changes. "check" says whether install would
succeed, without changing anything. "outdated" prints the listed files that
still name the hook by its earlier name.
"""

import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import time

HOOK = "glanceagent_hook.py"
OLD_HOOK = "aimon_hook.py"  # its name in earlier versions
EVENTS = [
    "SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure",
    "PermissionRequest", "Notification", "Stop", "StopFailure", "PreCompact", "SessionEnd",
]
# Events for newer versions only. A Claude Code that does not know an event in
# the settings (Interrupt) stops with a question at its start.
NEWER_EVENTS = {
    "SubagentStop": (2, 1, 311),  # older ones also sent it for subagents that still ran
    "Interrupt": (2, 1, 335),
}
TOOL_EVENTS = {"PreToolUse", "PostToolUse", "PostToolUseFailure", "PermissionRequest"}


def claude_version():
    """The installed Claude Code as (2, 1, 358), or None."""
    try:
        out = subprocess.run(["claude", "--version"], capture_output=True, encoding="utf-8", errors="replace",
                             timeout=10, stdin=subprocess.DEVNULL).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    m = re.search(r"^v?(\d+)\.(\d+)\.(\d+)", out, re.M)  # a warning may come first
    return tuple(map(int, m.groups())) if m else None


def wanted_events(settings):
    """What to register. When the version is unknown, a newer event stays as it is."""
    version, have = claude_version(), registered(settings)
    return EVENTS + [e for e, since in NEWER_EVENTS.items() if (version >= since if version else e in have)]


def unknown_events(settings):
    """Our registered events that the installed Claude Code is too old to know."""
    version, have = claude_version(), registered(settings)
    return [e for e, since in NEWER_EVENTS.items() if version and version < since and e in have]


def load(path):
    if not os.path.exists(path):
        return {}
    with open(path, encoding="utf-8") as fh:
        text = fh.read()
    return json.loads(text) if text.strip() else {}


def names_file(command, *files):
    """Does the command name one of these files? my_glanceagent_hook.py.sh is another file."""
    return re.search(rf"""(?:^|[\s/'"=])(?:{'|'.join(map(re.escape, files))})(?=$|[\s'";|&)<>])""", command) is not None


def is_ours(hook):
    """The user may have changed our command, for example to name another python3, so the file decides."""
    return isinstance(hook, dict) and names_file(str(hook.get("command", "")), HOOK, OLD_HOOK)


def problem(settings):
    """Why these settings cannot be edited safely, or None."""
    if not isinstance(settings, dict):
        return "it does not hold a settings object"
    hooks = settings.get("hooks")
    if hooks is None:
        return None
    if not isinstance(hooks, dict):
        return 'its "hooks" entry is not an object'
    for event, groups in hooks.items():
        if not isinstance(groups, list) or not all(isinstance(g, dict) and isinstance(g.get("hooks", []), list) for g in groups):
            return f'its "{event}" hooks are not in the form Claude Code uses'
    return None


def registered(settings):
    """{event: [command, ...]} of our hooks."""
    found = {}
    for event, groups in (settings.get("hooks") or {}).items():
        commands = [h["command"] for g in groups for h in g.get("hooks", []) if is_ours(h)]
        if commands:
            found[event] = commands
    return found


def preview(settings, done):
    """Print our entries only: the user's own are not touched, so they are not shown."""
    ours = {}
    for event, groups in (settings.get("hooks") or {}).items():
        mine = [{**g, "hooks": [h for h in g.get("hooks", []) if is_ours(h)]} for g in groups]
        mine = [g for g in mine if g["hooks"]]
        if mine:
            ours[event] = mine
    print(f"Only these entries are {done}. Everything else in the file stays as it is.")
    print(json.dumps(ours, indent=2, ensure_ascii=False))


def outdated(path):
    """Does this file still register the hook under its earlier name?

    A file that is not valid just now counts when it mentions that name: it can
    be repaired later. One that cannot be read is of no use to Claude Code either.
    """
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            text = fh.read()
    except OSError:
        return False
    try:
        settings = json.loads(text)
        if not problem(settings):
            return any(names_file(c, OLD_HOOK) for commands in registered(settings).values() for c in commands)
    except ValueError:
        pass
    return OLD_HOOK in text


def strip(settings):
    """Remove our hooks, one by one: a user's hook in the same group stays."""
    hooks = settings.get("hooks")
    if not hooks:
        return settings, 0
    removed = 0
    for event in list(hooks):
        kept, touched = [], 0
        for group in hooks[event]:
            theirs = [h for h in group.get("hooks", []) if not is_ours(h)]
            ours = len(group.get("hooks", [])) - len(theirs)
            touched += ours
            if not ours:
                kept.append(group)
            elif theirs:
                kept.append({**group, "hooks": theirs})
        removed += touched
        if touched:
            hooks[event] = kept
            if not kept:
                del hooks[event]
    if removed and not hooks:
        del settings["hooks"]
    return settings, removed


def command_for(hook_script):
    """Claude Code treats a hook that cannot start as "block this prompt".

    python3 exits with that status when the file is gone, so look first: a
    leftover entry must never get in the way of the agent.
    """
    path = shlex.quote(hook_script)
    return f"[ ! -f {path} ] || python3 {path}"


def add(settings, hook_script):
    events = wanted_events(settings)
    settings, _ = strip(settings)
    if settings.get("hooks") is None:
        settings["hooks"] = {}
    command = {"type": "command", "command": command_for(hook_script), "timeout": 5}
    for event in events:
        group = {"hooks": [dict(command)]}
        if event in TOOL_EVENTS:
            group = {"matcher": "*", "hooks": [dict(command)]}
        settings["hooks"].setdefault(event, []).append(group)
    return settings


def write_private(path, data, like=None):
    """Create path readable by the owner only, then give it the mode of like."""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        if like:
            shutil.copymode(like, path)
    except OSError:
        os.unlink(path)
        raise


def write(path, settings):
    path = os.path.realpath(path)  # a settings file linked from a dotfiles folder stays a link
    old = path if os.path.exists(path) else None
    if old:
        with open(path, "rb") as fh:
            data = fh.read()
        base = f"{path}.glanceagent-backup-{time.strftime('%Y%m%d-%H%M%S')}"
        backup, n = base, 1
        while os.path.exists(backup):  # never overwrite an earlier backup
            backup = f"{base}.{n}"
            n += 1
        write_private(backup, data, like=path)
        print(f"backup: {backup}")
    tmp = f"{path}.glanceagent-tmp"
    if os.path.lexists(tmp):
        os.unlink(tmp)
    write_private(tmp, (json.dumps(settings, indent=2, ensure_ascii=False) + "\n").encode("utf-8"), like=old)
    os.replace(tmp, path)


def not_writable(path):
    path = os.path.realpath(path)
    # Replacing it through its folder would work, but who made it read only meant it.
    if os.path.exists(path) and not os.access(path, os.W_OK):
        return "the file is read only"
    folder = os.path.dirname(path)
    while not os.path.exists(folder):
        folder = os.path.dirname(folder)
    return None if os.access(folder, os.W_OK | os.X_OK) else f"the folder {folder} cannot be written to"


def main(argv):
    if argv[1:] == ["outdated"]:
        for path in sys.stdin.read().splitlines():
            if outdated(path):
                print(path)
        return 0
    if len(argv) < 3 or argv[1] not in ("check", "install", "uninstall", "status") or (argv[1] == "install" and len(argv) < 4):
        print(__doc__)
        return 2
    action, path = argv[1], argv[2]
    dry = "--dry-run" in argv
    try:
        settings = load(path)
        reason = problem(settings)
        if not reason and action != "status" and not dry:
            reason = not_writable(path)
    except ValueError as exc:
        reason = f"it is not valid JSON: {exc}"
    except OSError as exc:
        reason = exc.strerror or str(exc)
    if reason:
        print(f"Claude Code's settings file cannot be changed: {path} ({reason}).", file=sys.stderr)
        return 1
    if action == "check":
        return 0
    if action == "status":
        print(f"{sum(map(len, registered(settings).values()))} GlanceAgent hook entries in {path}")
        return 0
    before = json.dumps(settings)
    if dry:
        if action == "install":
            settings = add(settings, argv[3])
        if json.dumps(settings) == before if action == "install" else not registered(settings):
            print(f"Nothing would change in {path}.")
        else:
            preview(settings, "added" if action == "install" else "removed")
        return 0
    try:
        if action == "install":
            settings = add(settings, argv[3])
            if json.dumps(settings) != before:
                write(path, settings)
            print(f"installed {len(registered(settings))} hook events into {path}")
        else:
            settings, removed = strip(settings)
            if removed:
                write(path, settings)
            print(f"removed {removed} hook entries from {path}")
    except OSError as exc:
        print(f"Claude Code's settings file could not be written: {path} ({exc.strerror or exc}).", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
